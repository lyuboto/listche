// Offline support: app shell + data network-first, page images and the Firebase SDK cache-first.
const SHELL = "shell-v9";
const IMAGES = "images-v2";
const SDK = "firebase-sdk-v1"; // versioned URLs never change, so cache-first is safe
const FILES = ["./", "index.html", "app.js", "sync.js", "style.css", "manifest.webmanifest", "icon.svg"];

self.addEventListener("install", (e) => e.waitUntil(caches.open(SHELL).then((c) => c.addAll(FILES)).then(() => self.skipWaiting())));
self.addEventListener("activate", (e) =>
  e.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== SHELL && k !== IMAGES && k !== SDK).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  ),
);

self.addEventListener("fetch", (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== "GET") return;
  const sdk = url.origin === "https://www.gstatic.com" && url.pathname.startsWith("/firebasejs/");
  if (url.origin !== location.origin && !sdk) return;
  if (sdk || url.pathname.includes("/data/img/")) {
    e.respondWith(
      caches.open(sdk ? SDK : IMAGES).then(
        async (c) =>
          (await c.match(e.request)) ||
          fetch(e.request).then((r) => {
            if (r.ok) c.put(e.request, r.clone());
            return r;
          }),
      ),
    );
    return;
  }
  e.respondWith(
    fetch(e.request)
      .then((r) => {
        if (r.ok) {
          const copy = r.clone();
          caches.open(SHELL).then((c) => c.put(e.request, copy));
        }
        return r;
      })
      .catch(() => caches.match(e.request)),
  );
});
