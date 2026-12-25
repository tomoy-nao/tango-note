// 一度開いたあとは、通信なしでもすぐ開けるようにする
const SHELL = "notebook-shell-7ec2e87c93", DICT = "notebook-dict-041c9a36a0", FONTS = "notebook-fonts";
self.addEventListener("install", ev => ev.waitUntil((async () => {
  const c = await caches.open(SHELL);
  await c.addAll(["index.html", "dict.js", "phrases.js", "gemini.js", "sync.js", "manifest.webmanifest", "icon-180.png"].map(u => new Request(u, { cache: "reload" })));
  const d = await caches.open(DICT);
  if (!(await d.match("dict-data.js"))) await d.add(new Request("dict-data.js", { cache: "reload" }));
  await self.skipWaiting();
})()));
self.addEventListener("activate", ev => ev.waitUntil((async () => {
  for (const k of await caches.keys()) if (k.startsWith("notebook-") && ![SHELL, DICT, FONTS].includes(k)) await caches.delete(k);
  await self.clients.claim();
})()));
self.addEventListener("fetch", ev => {
  const r = ev.request, u = new URL(r.url);
  if (r.method !== "GET") return;
  if (/^fonts\.(googleapis|gstatic)\.com$/.test(u.hostname)){
    ev.respondWith(caches.open(FONTS).then(async c => (await c.match(r)) || fetch(r).then(x => { if (x.ok || x.type === "opaque") c.put(r, x.clone()); return x; })));
  } else if (u.origin === location.origin){
    ev.respondWith(caches.match(r.mode === "navigate" ? "index.html" : r, { ignoreSearch: true }).then(x => x || fetch(r)));
  }
});
