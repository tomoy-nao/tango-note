/* 辞書を引く部分。AIは使わず、dict-data.js の中だけを探します。 */
(function (root) {
  "use strict";
  let map = null, heads = [], phrases = new Map();

  // 1行 = 見出し語 \t 訳 \t 発音記号
  function load(data) {
    map = new Map(); heads = [];
    for (const line of data.split("\n")) {
      const [head, body, ipa] = line.split("\t");
      if (!body) continue;
      const e = { head, body, ipa: ipa || "" };
      const k = head.toLowerCase();
      if (!map.has(k)) { map.set(k, [e]); heads.push(k); } else map.get(k).push(e);
    }
  }
  // 熟語（phrases.js）: 1行 = 見出し \t 品詞|意味 \t 品詞|意味 …
  function loadPhrases(data) {
    phrases = new Map();
    for (const line of data.split("\n")) {
      const [head, ...rest] = line.split("\t");
      if (rest.length) phrases.set(head.toLowerCase(), { head, phrase: true, ipa: "", body: rest.map(x => x.replace(/^[^|]*\|/, "")).join(" / "),
        senses: rest.map(x => { const i = x.indexOf("|"); return { pos: x.slice(0, i), text: x.slice(i + 1), key: false }; }) });
    }
  }
  const norm = s => String(s || "").trim().replace(/[’‘]/g, "'").replace(/\s+/g, " ");
  function find(text) {
    const t = norm(text), k = t.toLowerCase(), list = map.get(k);
    if (phrases.has(k)) return phrases.get(k);
    return list ? list.find(e => e.head === t) || list.find(e => e.head === t.toLowerCase()) || list[0] : null;
  }

  const POS = { "C":"名詞","U":"名詞","名":"名詞","固":"固有名詞","他":"動詞","自":"動詞","動":"動詞","形":"形容詞","副":"副詞","前":"前置詞","接":"接続詞","間":"間投詞","助":"助動詞","代":"代名詞","冠":"冠詞","略":"略語","接頭":"接頭辞","接尾":"接尾辞","縮":"短縮形" };
  function parse(body) {
    const out = [];
    let last = "";
    for (const seg of body.split(" / ")) {
      let pos = "";
      const text = seg
        .replace(/【[^】]*】/g, "")
        .replace(/《\+[^》]*》/g, "")
        .replace(/《([^》]*)》/g, (m, t) => { if (POS[t]) { pos = pos || POS[t]; return ""; } return "(" + t + ")"; })
        .replace(/[『』〈〉]/g, "")
        .replace(/([^\x00-\x7f)\]]|[)\]]),\s*/g, "$1、")
        .replace(/;\s*/g, "；")
        .replace(/\s+/g, " ").trim()
        .replace(/(\S)\([a-z][a-z ,'-]*\)(?=[、；]|$)/g, "$1");   // 末尾の英語の言いかえ（speech）などは省く
      if (pos) last = pos;
      if (text) out.push({ pos: pos || last, text, key: seg.replace(/《[^》]*》/g, "").includes("『") }); // 『』は重要な訳の印
    }
    return out;
  }
  function entryInfo(e) {
    if (e.phrase) return { head: e.head, ref: "", senses: e.senses, pron: "", body: e.body, src: "wiktionary" };
    let src = e, ref = "";
    for (let i = 0; i < 3; i++) {               // 「=anteroom」のような参照をたどる
      const m = /^=\s*([A-Za-z][A-Za-z' .-]*)/.exec(src.body);
      const next = m && find(m[1]);
      if (!next || next === src) break;
      ref = next.head; src = next;
    }
    const senses = parse(src.body);
    let pron = e.ipa;
    if (!pron) {
      const m = /【([^】]+)】/.exec(e.body);
      if (m) {
        const p = m[1].split(/ \| |;/)[0].trim().replace(/^[A-Za-z'-]+ (?=\S)/, "");
        if (p) pron = "/" + p + "/";
      }
    }
    return { head: e.head, ref, senses, pron, body: src.body, src: "ejdict" };
  }

  // ---- 活用形 → 原形 ----
  const FORM = /^([A-Za-z][A-Za-z'-]*) ?の(過去・過去分詞|過去,過去分詞|過去分詞|過去|複数形|現在分詞|三人称・?単数|比較級|最上級)/;
  const FORM_NAME = { "過去・過去分詞":"過去形・過去分詞","過去,過去分詞":"過去形・過去分詞","過去":"過去形","現在分詞":"進行形","三人称単数":"三人称単数","三人称・単数":"三人称単数" };
  function statedLemma(e) {
    if (e.phrase) return null;
    const s = parse(e.body);
    const m = s.length && FORM.exec(s[0].text.replace(/、/g, ","));
    if (!m) return null;
    const b = find(m[1]);
    return b && b.head.toLowerCase() !== e.head.toLowerCase()
      ? { lemma: b.head, change: FORM_NAME[m[2]] || m[2], only: s.length === 1 } : null;
  }
  const VOWEL = /[aeiou]/;
  function posOf(e) { return new Set(entryInfo(e).senses.map(s => s.pos)); }
  function ruleLemmas(word) {
    const w = word.toLowerCase(), out = [];
    if (!/^[a-z][a-z'-]{2,}$/.test(w)) return out;
    const add = (stem, change, want) => {
      const e = stem.length >= 2 && find(stem);
      if (!e || e.head.toLowerCase() === w || out.some(o => o.lemma === e.head)) return;
      const p = posOf(e);
      if (want.some(x => p.has(x))) out.push({ lemma: e.head, change: typeof change === "function" ? change(p) : change });
    };
    const undouble = s => /([b-df-hj-np-tv-z])\1$/.test(s) ? s.slice(0, -1) : "";
    const V = ["動詞"], A = ["形容詞", "副詞"];
    const strip = (n, change, want) => {        // -ed / -ing / -er / -est
      const s = w.slice(0, -n);
      if (!VOWEL.test(s) && !/y/.test(s)) return;
      const u = undouble(s);
      // hoping→hope / stopping→stop / walking→walk
      if (u && !/(ll|ss|ff|zz)$/.test(s)) add(u, change, want);
      if (/[^aeiou][aeiou][^aeiouwxy]$/.test(s) || /[cgsuvz]$/.test(s)) { add(s + "e", change, want); add(s, change, want); }
      else { add(s, change, want); add(s + "e", change, want); }
      if (u) add(u, change, want);
    };
    if (/ied$/.test(w)) add(w.slice(0, -3) + "y", "過去形・過去分詞", V);
    if (/ed$/.test(w)) strip(2, "過去形・過去分詞", V);
    if (/ying$/.test(w)) add(w.slice(0, -4) + "ie", "進行形", V);
    if (/ing$/.test(w)) strip(3, "進行形", V);
    const plural = p => p.has("名詞") && p.has("動詞") ? "複数形または三人称単数" : p.has("動詞") ? "三人称単数" : "複数形";
    const NV = ["名詞", "動詞"];
    if (/ies$/.test(w)) add(w.slice(0, -3) + "y", plural, NV);
    if (/ves$/.test(w)) { add(w.slice(0, -3) + "f", "複数形", ["名詞"]); add(w.slice(0, -3) + "fe", "複数形", ["名詞"]); }
    if (/s$/.test(w) && !/(ss|us|is)$/.test(w)) { add(w.slice(0, -1), plural, NV); if (/(s|x|z|ch|sh|o)es$/.test(w)) add(w.slice(0, -2), plural, NV); }
    if (/ier$/.test(w)) add(w.slice(0, -3) + "y", "比較級", A);
    if (/iest$/.test(w)) add(w.slice(0, -4) + "y", "最上級", A);
    if (/er$/.test(w)) strip(2, "比較級", A);
    if (/est$/.test(w)) strip(3, "最上級", A);
    return out;
  }

  // ---- 熟語: 「took it for granted」→「take for granted」、「made up his mind」→「make up one's mind」 ----
  const BE = /^(is|am|are|was|were|been|being|'s|'re|'m)$/, OBJ = /^(it|them|him|her|me|us|you|this|that|something|someone|somebody|sth|sb)$/;
  const POSS = /^(my|your|his|her|its|our|their|[a-z]+'s)$/, SELF = /^(myself|yourself|himself|herself|itself|ourselves|yourselves|themselves)$/;
  function bases(w) {                           // 1語の、ありうる原形
    const out = [w]; if (BE.test(w)) out.push("be");
    const e = find(w), st = e && !e.phrase && statedLemma(e);
    if (st) out.push(st.lemma.toLowerCase());
    for (const r of ruleLemmas(w)) out.push(r.lemma.toLowerCase());
    return [...new Set(out)];
  }
  function phraseLemmas(text) {
    const w = norm(text).toLowerCase().split(" ");
    if (w.length < 2 || w.length > 9) return [];
    const forms = [w];
    if (/^(to|be|is|was|were|are|am|been)$/.test(w[0]) && w.length > 2) forms.push(w.slice(1));
    for (let i = 1; i < w.length; i++) if (OBJ.test(w[i]) && w.length > 2) forms.push(w.filter((_, j) => j !== i));
    const out = [];
    for (const f of forms) {
      const slots = f.map((x, i) => {
        const o = i === 0 || (i === 1 && f.length > 2) ? bases(x) : [x, ...bases(x).slice(1, 2)];
        if (POSS.test(x)) o.push("one's", "someone's"); if (SELF.test(x)) o.push("oneself");
        return o;
      });
      let all = [""];
      for (const o of slots) { all = all.flatMap(a => o.map(x => a ? a + " " + x : x)); if (all.length > 400) break; }
      for (const c of all) {
        const e = phrases.get(c) || (map.has(c) ? find(c) : null);
        if (e && !out.some(o => o.lemma === e.head)) out.push({ lemma: e.head, change: "活用などで変化した形" });
      }
      if (out.length) break;
    }
    return out.slice(0, 3);
  }

  // ---- 文の中での品詞（だいたいの見当。わからなければ空） ----
  const DET = /^(a|an|the|my|your|his|her|its|our|their|this|that|these|those|some|any|no|every|each|another|such|[a-z]+'s)$/;
  const PRE = /^(of|in|on|at|with|by|for|from|into|without|under|over|through|about|between|against|toward|towards|upon)$/;
  const AUX = /^(will|would|can|could|may|might|must|shall|should|do|does|did|don't|doesn't|didn't|won't|wouldn't|can't|cannot|couldn't|shouldn't|i|you|we|they|he|she|it|who|let's|let|i'll|you'll|he'll|she'll|we'll|they'll|it'll|i'd|he'd|she'd|we'd|they'd|please|never|always|often)$/;
  const LINK = /^(is|am|are|was|were|be|been|being|very|so|too|quite|more|most|rather|seem|seems|seemed|look|looks|looked|feel|feels|felt|become|became|remained|i'm|he's|she's|it's|they're|we're|you're)$/;
  const GO = /^(go|goes|went|gone|going|come|came|back|return|returned|get|got|walk|walked|drove|from|due|thanks|close|next)$/;
  const FUNC = /^(and|or|but|is|are|was|were|will|would|had|has|have|that|which|who|when|while|as|if|than|to|of|in|on|at|with|by|for|from|into|he|she|they|we|you|i|it)$/;
  function guessPos(ctx, head, typed) {
    if (!ctx || !map || /\s/.test(head)) return "";
    const e = find(head); if (!e) return "";
    const has = posOf(e), pick = p => has.has(p) ? p : "";
    if (has.size < 2) return "";
    const w = norm(ctx).toLowerCase().replace(/[.,;:!?"“”()—–]+/g, " | ").trim().split(/\s+/);
    const h = head.toLowerCase(), t = String(typed || head).toLowerCase();
    let i = w.indexOf(t); if (i < 0) i = w.indexOf(h);
    if (i < 0) i = w.findIndex(x => x !== "|" && x[0] === h[0] && bases(x).includes(h));
    if (i < 0) i = w.findIndex(x => x !== "|" && !FUNC.test(x) && bases(x).includes(h));
    if (i < 0) return "";
    const x = w[i], a = w[i - 1] || "|", b = w[i - 2] || "|", n = w[i + 1] || "|";
    const afterDet = DET.test(a), objNext = DET.test(n) || /^(me|him|them|us|it|her|you)$/.test(n);
    if (x !== h) {
      const st = find(x) && statedLemma(find(x)), ch = (st && st.lemma.toLowerCase() === h ? st.change : (ruleLemmas(x).find(r => r.lemma.toLowerCase() === h) || {}).change) || "";
      if (/過去|進行/.test(ch)) return pick("動詞");
      if (/比較|最上/.test(ch)) return pick("形容詞") || pick("副詞");
      if (ch === "複数形") return pick("名詞");
      if (/三人称/.test(ch)) return afterDet || PRE.test(a) || !/^(he|she|it|who|which|that)$/.test(a) && !objNext ? pick("名詞") : pick("動詞");
    }
    if (afterDet) {
      const nounNext = n !== "|" && !FUNC.test(n) && !DET.test(n) && !/ly$/.test(n) && find(n) && posOf(find(n)).has("名詞");
      return nounNext && has.has("形容詞") ? "形容詞" : pick("名詞");
    }
    if (a === "to") return GO.test(b) && !objNext ? pick("名詞") : pick("動詞");
    if (AUX.test(a)) return pick("動詞");
    if (LINK.test(a)) return pick("形容詞") || pick("副詞");
    if (PRE.test(a)) return pick("名詞");
    if (DET.test(b) && a !== "|" && !FUNC.test(a) && !objNext && find(a) && posOf(find(a)).has("形容詞")) return pick("名詞");
    if (objNext) return pick("動詞");
    return "";
  }

  // ---- つづりが近い語 ----
  function distance(a, b, max) {                // 隣どうしの入れ替えも1回と数える
    const n = a.length, m = b.length;
    let p2 = null, p1 = Array.from({ length: m + 1 }, (_, j) => j);
    for (let i = 1; i <= n; i++) {
      const cur = [i]; let best = i;
      for (let j = 1; j <= m; j++) {
        let v = Math.min(p1[j] + 1, cur[j - 1] + 1, p1[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
        if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) v = Math.min(v, p2[j - 2] + 1);
        cur[j] = v; if (v < best) best = v;
      }
      if (best > max) return max + 1;
      p2 = p1; p1 = cur;
    }
    return p1[m];
  }
  function similar(text) {
    const w = norm(text).toLowerCase();
    if (/ /.test(w)) {                           // 熟語どうしで比べる。どの語も正しいつづりなら、打ちまちがいとはみなさない
      if (w.length < 6 || w.split(" ").every(x => find(x) || ruleLemmas(x).length)) return [];
      const hit = [];
      for (const h of phrases.keys()) if (Math.abs(h.length - w.length) <= 2) { const d = distance(w, h, 2); if (d <= 2 && h[0] === w[0]) hit.push({ h, d }); }
      hit.sort((a, b) => a.d - b.d);
      return hit.filter(x => x.d === hit[0].d).slice(0, 3).map(x => ({ lemma: phrases.get(x.h).head, change: "スペルミス" }));
    }
    if (!/^[a-z][a-z'-]{3,}$/.test(w)) return [];
    const max = w.length <= 5 ? 1 : 2, hits = [], sorted = [...w].sort().join();
    for (const h of heads) {
      if (Math.abs(h.length - w.length) > max || !/^[a-z][a-z'-]+$/.test(h)) continue;
      const d = distance(w, h, max);
      if (d <= max) hits.push({ h, d: d + (h[0] === w[0] ? 0 : 0.6) - ([...h].sort().join() === sorted ? 0.3 : 0), len: find(h).body.length });
    }
    hits.sort((a, b) => a.d - b.d || b.len - a.len);
    // 近い語が見つかったら、それより遠い語は出さない
    return hits.filter(x => x.d < hits[0].d + 1).slice(0, 3).map(x => ({ lemma: find(x.h).head, change: "スペルミス" }));
  }

  /* 結果: found（そのまま載っている）/ inflected（活用形らしい）/ typo / none */
  function lookup(text) {
    const e = find(text);
    if (e) {
      const st = statedLemma(e);
      if (!st) return { status: "found", entry: entryInfo(e) };
      const cands = [st];
      if (st.only) for (const r of ruleLemmas(e.head)) if (!cands.some(c => c.lemma === r.lemma)) cands.push(r);
      return { status: "inflected", entry: entryInfo(e), cands: cands.slice(0, 3) };
    }
    if (!map) return { status: "none" };
    const ph = phraseLemmas(text);
    if (ph.length) return { status: "inflected", entry: null, cands: ph };
    const r = ruleLemmas(norm(text));
    if (r.length) return { status: "inflected", entry: null, cands: r.slice(0, 3) };
    const s = similar(text);
    return s.length ? { status: "typo", entry: null, cands: s } : { status: "none" };
  }

  const DEFAULT_SENSES = 3;
  // 意味が2つ以上なら、品詞ごとに番号つきで1行ずつ並べる
  function joinSenses(list) {
    if (list.length < 2) return list.map(s => s.text).join("");
    const groups = new Map();
    for (const s of list) groups.set(s.pos, [...(groups.get(s.pos) || []), s.text]);
    return [...groups].map(([pos, t]) => (pos ? "【" + pos + "】\n" : "") + (t.length > 1 ? t.map((x, i) => (i + 1) + ". " + x).join("\n") : t[0])).join("\n");
  }
  // 最初に入れる意味。文から品詞の見当がつけばその品詞を、次に重要の印がある訳を優先し、並びは辞書の順のまま
  function defaultSenses(info, pos) {
    const same = pos ? info.senses.filter(x => x.pos === pos) : [], from = same.length ? same : info.senses;
    const take = new Set([...from.filter(x => x.key), ...from.filter(x => !x.key)].slice(0, DEFAULT_SENSES));
    return info.senses.filter(x => take.has(x));
  }
  function toRecord(info, picked, pos) {
    const list = picked || defaultSenses(info, pos);
    const p = [...new Set(list.map(s => s.pos).filter(Boolean))].join("・");
    return {
      kind: info.head.includes(" ") ? "熟語" : "単語",
      meaning: joinSenses(list),
      pron: info.pron,
      note: [list.length < 2 ? p : "", info.ref ? "＝" + info.ref : ""].filter(Boolean).join("　"),
      on: list.map(x => info.senses.indexOf(x))
    };
  }
  const api = { load, loadPhrases, guessPos, lookup, find: t => { const e = map && find(t); return e ? entryInfo(e) : null; }, toRecord, defaultSenses, joinSenses, DEFAULT_SENSES, get ready() { return !!map; } };
  if (typeof module !== "undefined") module.exports = api; else root.Dict = api;
})(typeof window !== "undefined" ? window : globalThis);
