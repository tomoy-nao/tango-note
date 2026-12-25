/* クラウド保存。自分のGitHubの非公開リポジトリに words.json を1つ置き、端末どうしの記録を合わせます。 */
(function (root) {
  "use strict";
  const FILE = "words.json", KEEP_DELETED_MS = 365 * 86400e3;
  const upd = w => Number(w.updatedAt) || Number(w.createdAt) || 0;
  const low = s => String(s || "").trim().toLowerCase();

  // 2つの記録を1つに合わせる。同じ記録は新しいほうを採り、消した記録は復活させない。
  function merge(a, b, now = Date.now()) {
    const deleted = {};
    for (const src of [a, b]) for (const [id, t] of Object.entries(src.deleted || {}))
      if (now - t < KEEP_DELETED_MS) deleted[id] = Math.max(deleted[id] || 0, t);
    const newer = (x, y) => upd(x) !== upd(y) ? upd(x) > upd(y) : JSON.stringify(x) >= JSON.stringify(y);
    const byId = new Map();
    for (const w of [...(a.words || []), ...(b.words || [])]) {
      if (!w || !w.id || !w.text) continue;
      const old = byId.get(w.id);
      byId.set(w.id, !old || newer(w, old) ? w : old);
    }
    const byText = new Map();
    for (const w of byId.values()) {
      if ((deleted[w.id] || 0) >= upd(w) && deleted[w.id]) continue;
      const k = low(w.text), other = byText.get(k);
      if (!other) { byText.set(k, w); continue; }
      // 別々の端末で同じ表現を登録していたとき
      const first = (w.createdAt || 0) - (other.createdAt || 0) || (w.id < other.id ? -1 : 1);
      const keep = first < 0 ? w : other, drop = first < 0 ? other : w;
      const top = newer(w, other) ? w : other, sub = top === w ? other : w;
      const m = { ...sub };
      for (const [f, v] of Object.entries(top)) if (v !== "" && v != null) m[f] = v;
      m.id = keep.id; m.createdAt = keep.createdAt; m.updatedAt = upd(top); m.learned = !!top.learned;
      const n = Math.max(w.lookupCount || 0, other.lookupCount || 0); if (n) m.lookupCount = n;
      const ctx = [...(top.contexts || []), ...(sub.contexts || [])];
      if (sub.example && low(sub.example) !== low(m.example)) ctx.push({ example: sub.example, exampleJa: sub.exampleJa || "", meaning: sub.meaning || "", book: sub.book || "", page: sub.page || "", at: sub.createdAt || 0 });
      const seen = new Set([low(m.example)]);
      const uniq = ctx.filter(c => !seen.has(low(c.example)) && seen.add(low(c.example)));
      if (uniq.length) m.contexts = uniq;
      deleted[drop.id] = Math.max(deleted[drop.id] || 0, upd(drop), 1);
      byText.set(k, m);
    }
    return { words: [...byText.values()], deleted };
  }
  // 並びの違いを無視して比べるための文字列
  function canon(d) {
    const sorted = o => Object.fromEntries(Object.keys(o).sort().map(k => [k, o[k]]));
    return JSON.stringify([[...(d.words || [])].sort((x, y) => x.id < y.id ? -1 : 1).map(sorted), sorted(d.deleted || {})]);
  }

  const b64 = s => { const u = new TextEncoder().encode(s); let r = ""; for (let i = 0; i < u.length; i += 8192) r += String.fromCharCode(...u.subarray(i, i + 8192)); return btoa(r); };
  const unb64 = s => new TextDecoder().decode(Uint8Array.from(atob(s.replace(/\s/g, "")), c => c.charCodeAt(0)));

  function client({ repo, token }) {
    const base = "https://api.github.com/repos/" + repo.split("/").map(encodeURIComponent).join("/");
    async function call(path, opt = {}, accept = "application/vnd.github+json") {
      const ctl = new AbortController(), timer = setTimeout(() => ctl.abort(), 25000);
      try {
        return await fetch(base + path, { cache: "no-store", ...opt, signal: ctl.signal, headers: { Accept: accept, Authorization: "Bearer " + token, "X-GitHub-Api-Version": "2022-11-28" } });
      } catch { throw { code: "network" }; } finally { clearTimeout(timer); }
    }
    const fail = r => { throw { code: r.status === 401 ? "token" : r.status === 404 ? "repo" : r.status === 403 || r.status === 429 ? "denied" : "server" }; };
    return {
      async check() {
        const r = await call(""); if (!r.ok) fail(r);
        const j = await r.json();
        if (j.private !== true) throw { code: "public" };
      },
      async load() {
        const r = await call("/contents/" + FILE);
        if (r.status === 404) return { sha: null, data: { words: [], deleted: {} } };
        if (!r.ok) fail(r);
        const j = await r.json();
        let text;
        if (j.content) text = unb64(j.content);
        else {                                     // 1MBを超えると中身は別に取る
          const raw = await call("/git/blobs/" + j.sha, {}, "application/vnd.github.raw+json"); if (!raw.ok) fail(raw);
          text = await raw.text();
        }
        let data; try { data = JSON.parse(text); } catch { throw { code: "broken" }; }
        if (!Array.isArray(data?.words)) throw { code: "broken" };
        return { sha: j.sha, data };
      },
      async save(data, sha) {
        const r = await call("/contents/" + FILE, { method: "PUT", body: JSON.stringify({ message: "単語ノートの保存（" + data.words.length + "件）", content: b64(JSON.stringify(data)), ...(sha ? { sha } : {}) }) });
        if (r.status === 409 || (r.status === 422 && !sha)) return false;   // 他の端末が先に保存した
        if (!r.ok) fail(r);
        return true;
      }
    };
  }

  const CONF = "word-notebook-cloud";
  const conf = () => { try { const c = JSON.parse(localStorage.getItem(CONF) || "null"); return c && c.repo && c.token ? c : null; } catch { return null; } };
  let store = null, onState = () => {}, running = null, again = false, timer = null;

  async function once(c) {
    const api = client(c);
    if (!c.checked) { await api.check(); c.checked = true; }
    for (let i = 0; i < 4; i++) {
      const { sha, data } = await api.load();
      const local = store.snapshot(), m = merge(local, data);
      if (canon(m) !== canon(local)) store.replace(m);
      if (canon(m) === canon(data)) return;
      if (await api.save(m, sha)) return;
    }
    throw { code: "server" };
  }
  function run() {
    const c = conf(); if (!c || !store) return Promise.resolve();
    clearTimeout(timer);
    if (running) { again = true; return running; }
    onState("busy");
    running = once(c).then(() => onState("ok"), e => onState("error", errorText(e?.code), e?.code))
      .finally(() => { running = null; if (again) { again = false; soon(); } });
    return running;
  }
  function soon() { if (!conf()) return; clearTimeout(timer); timer = setTimeout(run, 2500); }
  function errorText(c) {
    return ({
      network: "通信できませんでした。つながったら自動で保存します。", token: "GitHubの鍵が使えません（期限切れの可能性があります）。",
      repo: "保存場所が見つかりません。名前と、鍵の対象を確認してください。", denied: "鍵に書き込みの許可がないか、回数の上限です。",
      public: "その保存場所は公開になっています。Private（非公開）にしてください。", broken: "クラウドの記録を読み取れません。上書きせずに止めました。"
    })[c] || "クラウドに保存できませんでした。";
  }
  const api = {
    merge, canon, conf, run, soon, errorText,
    start(s, fn) {
      store = s; onState = fn;
      if (!conf()) return;
      run();
    },
    watch() {
      addEventListener("online", run);
      document.addEventListener("visibilitychange", () => { if (!document.hidden || timer) run(); });
    },
    async connect(repo, token) {
      repo = repo.trim().replace(/^https?:\/\/github\.com\//, "").replace(/(\.git)?\/*$/, ""); token = token.trim();
      if (!repo && !token) { localStorage.removeItem(CONF); return false; }
      if (!/^[\w.-]+\/[\w.-]+$/.test(repo)) throw { message: "保存場所は「ユーザー名/リポジトリ名」の形で入れてください。" };
      if (!/^[\x21-\x7e]+$/.test(token)) throw { message: "GitHubの鍵を貼り付けてください。" };
      try { await client({ repo, token }).check(); } catch (e) { throw { message: errorText(e?.code) }; }
      localStorage.setItem(CONF, JSON.stringify({ repo, token }));
      return true;
    }
  };
  if (typeof module !== "undefined") module.exports = api; else root.Cloud = api;
})(typeof window !== "undefined" ? window : globalThis);
