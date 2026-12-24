/* 辞書を引く部分。AIは使わず、dict-data.js の中だけを探します。 */
(function (root) {
  "use strict";
  let map = null, heads = [];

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
  const norm = s => String(s || "").trim().replace(/[’‘]/g, "'").replace(/\s+/g, " ");
  function find(text) {
    const t = norm(text), list = map.get(t.toLowerCase());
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
        .replace(/\s+/g, " ").trim();
      if (pos) last = pos;
      if (text) out.push({ pos: pos || last, text, key: seg.replace(/《[^》]*》/g, "").includes("『") }); // 『』は重要な訳の印
    }
    return out;
  }
  function entryInfo(e) {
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
    return { head: e.head, ref, senses, pron, body: src.body };
  }

  // ---- 活用形 → 原形 ----
  const FORM = /^([A-Za-z][A-Za-z'-]*) ?の(過去・過去分詞|過去,過去分詞|過去分詞|過去|複数形|現在分詞|三人称・?単数|比較級|最上級)/;
  const FORM_NAME = { "過去・過去分詞":"過去形・過去分詞","過去,過去分詞":"過去形・過去分詞","過去":"過去形","現在分詞":"進行形","三人称単数":"三人称単数","三人称・単数":"三人称単数" };
  function statedLemma(e) {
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
    const r = ruleLemmas(norm(text));
    if (r.length) return { status: "inflected", entry: null, cands: r.slice(0, 3) };
    const s = similar(text);
    return s.length ? { status: "typo", entry: null, cands: s } : { status: "none" };
  }

  const DEFAULT_SENSES = 3;
  const joinSenses = list => list.map(s => s.text).join(" / ");
  // 最初に入れる意味。重要の印がある訳を優先し、並びは辞書の順のまま
  function defaultSenses(info) {
    const key = info.senses.filter(x => x.key);
    const take = new Set([...key, ...info.senses.filter(x => !x.key)].slice(0, DEFAULT_SENSES));
    return info.senses.filter(x => take.has(x));
  }
  function toRecord(info, picked) {
    const list = picked || defaultSenses(info);
    const pos = [...new Set(list.map(s => s.pos).filter(Boolean))].join("・");
    return {
      kind: info.head.includes(" ") ? "熟語" : "単語",
      meaning: joinSenses(list),
      pron: info.pron,
      note: [pos, info.ref ? "＝" + info.ref : ""].filter(Boolean).join("　")
    };
  }
  const api = { load, lookup, find: t => { const e = map && find(t); return e ? entryInfo(e) : null; }, toRecord, defaultSenses, joinSenses, DEFAULT_SENSES, get ready() { return !!map; } };
  if (typeof module !== "undefined") module.exports = api; else root.Dict = api;
})(typeof window !== "undefined" ? window : globalThis);
