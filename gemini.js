/* Geminiに聞く部分。鍵を設定したときだけ使います。 */
(function (root) {
  "use strict";
  const KEY = "word-notebook-gemini-key", MODEL = "word-notebook-gemini-model", DEFAULT_MODEL = "gemini-3.5-flash-lite";
  const BACKUP = ["gemini-3.5-flash-lite", "gemini-3.1-flash-lite"];   // 混雑や上限のときに順に試す
  const WAIT_MS = 12000;
  const get = k => { try { return localStorage.getItem(k) || ""; } catch { return ""; } };
  const put = (k, v) => { v ? localStorage.setItem(k, v) : localStorage.removeItem(k); };

  function prompt({ text, ctx, book, asIs, hint }) {
    return [
      "あなたは英語学習者向けの辞書です。次の英語表現を調べてください。",
      "表現: " + text,
      ctx ? "本の中の文（この文脈での意味を優先してください）: " + ctx : "",
      book ? "読んでいる本: " + book : "",
      hint ? "参考にする英和辞書の記述（この中から文脈に合う意味を選び、合うものがなければ補ってください）: " + hint : "",
      "kindは、1語なら「単語」、字面から意味が分からない慣用句なら「イディオム」、句動詞や決まった組み合わせなら「熟語」。",
      asIs
        ? "入力を原形やスペルに直さず、入力されたとおりの形で意味と発音を調べてください。lemmaは入力と同じ、changeは「なし」にしてください。meaningには、どの語の何の活用形かも添えてください。"
        : "入力にスペルミスや活用（過去形・複数形など）がある場合、lemmaには正しいスペルの原形を入れ、meaning・pron・noteはその原形について書いてください。別の単語として辞書に載っている語（例 reluctantly）は変えないでください。",
      'JSONオブジェクトだけを返してください。形式: {"lemma":"正しいスペルの原形。入力がすでに原形なら入力と同じ。熟語は辞書の見出しの形","change":"なし か スペルミス か 過去形 か 過去分詞 か 複数形 か 三人称単数 か 進行形 か 比較級・最上級 か その他の活用 のどれか","kind":"単語","meaning":"日本語の意味。簡潔に。複数ある場合は文脈に合うものを先頭に","pron":"アメリカ英語の発音記号(IPA)。スラッシュで囲む。例 /rɪˈlʌktənt/","note":"品詞や使い方を30字程度で"' + (ctx ? ',"ctx_ja":"本の中の文全体の自然な日本語訳。直訳より読みやすさを優先"' : "") + "}"
    ].filter(Boolean).join("\n");
  }

  async function ask(q) {
    const models = [api.model(), ...BACKUP.filter(m => m !== api.model())];
    let first = null;
    for (const m of models) {
      try { return await askModel(q, m); }
      catch (e) {
        first = first || e;
        if (e?.code === "key" || e?.code === "network") break;   // 別のモデルにしても同じ
      }
    }
    throw first;
  }

  async function askModel(q, model) {
    const ctl = new AbortController(), timer = setTimeout(() => ctl.abort(), WAIT_MS);
    let res, data;
    try {
      res = await fetch("https://generativelanguage.googleapis.com/v1beta/models/" + encodeURIComponent(model) + ":generateContent", {
        method: "POST", signal: ctl.signal,
        headers: { "Content-Type": "application/json", "x-goog-api-key": get(KEY) },
        body: JSON.stringify({ contents: [{ role: "user", parts: [{ text: prompt(q) }] }], generationConfig: { responseMimeType: "application/json" } })
      });
      data = await res.json().catch(() => null);
    } catch { throw { code: ctl.signal.aborted ? "busy" : "network" }; }
    finally { clearTimeout(timer); }
    if (!res.ok) {
      const m = JSON.stringify(data || "");
      throw { code: res.status === 429 ? "limit" : res.status === 404 ? "model" : res.status === 401 || res.status === 403 || /API[ _]key/i.test(m) ? "key" : res.status >= 500 ? "busy" : "bad" };
    }
    const str = v => typeof v === "string" ? v.trim() : "";
    let r;
    try {
      const t = data.candidates[0].content.parts.filter(p => !p.thought).map(p => p.text || "").join("");
      r = JSON.parse(t.replace(/^\s*```(?:json)?|```\s*$/g, ""));
      if (Array.isArray(r)) r = r[0];
    } catch { throw { code: "bad" }; }
    if (!str(r?.meaning)) throw { code: "bad" };
    return { lemma: str(r.lemma) || q.text, change: str(r.change) || "なし", kind: str(r.kind), meaning: str(r.meaning), pron: str(r.pron), note: str(r.note), ctxJa: str(r.ctx_ja) };
  }

  const api = {
    ask,
    key: () => get(KEY), hasKey: () => !!get(KEY), model: () => get(MODEL) || DEFAULT_MODEL,
    save(key, model) { put(KEY, key.trim()); model = model.trim(); put(MODEL, model === DEFAULT_MODEL ? "" : model); },
    errorText: c => ({
      limit: "Geminiの利用上限に達しました。", model: "Geminiのモデルが見つかりません。設定のモデル名を確認してください。",
      key: "Geminiの鍵が使えませんでした。設定を確認してください。", busy: "Geminiが混み合っていて、答えが返ってきませんでした。", network: "Geminiにつながりませんでした。"
    })[c] || "Geminiの答えを読み取れませんでした。"
  };
  root.Gemini = api;
})(window);
