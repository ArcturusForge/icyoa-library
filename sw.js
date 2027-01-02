// Serves the app and the downloaded ICYOAs, also without a connection.
const VERSION = "d2bcc1aeb9";
const FILES = [
  "app.css",
  "fonts/OpenDyslexic-Bold-Italic.woff2",
  "fonts/OpenDyslexic-Bold.woff2",
  "fonts/OpenDyslexic-Italic.woff2",
  "fonts/OpenDyslexic-Regular.woff2",
  "icons/180.png",
  "icons/192.png",
  "icons/512.png",
  "index.html",
  "js/builds.js",
  "js/buildshelf.js",
  "js/catalog.js",
  "js/categories.js",
  "js/db.js",
  "js/download.js",
  "js/files.js",
  "js/fonts.js",
  "js/hand.js",
  "js/index.js",
  "js/library.js",
  "js/main.js",
  "js/net.js",
  "js/player.js",
  "js/project.js",
  "js/selecting.js",
  "js/ui.js",
  "js/zip.js",
  "js/zipped.js",
  "manifest.webmanifest",
  "player/css/app.BZo1GyIM.css",
  "player/css/bootstrap.min.css",
  "player/css/chunk-vendors.B3opANa1.css",
  "player/css/loading.css",
  "player/css/material-icons.css",
  "player/css/roboto.css",
  "player/css/smui-dark.css",
  "player/css/smui.css",
  "player/fonts/mdi-subset.ttf",
  "player/fonts/mdi-subset.woff",
  "player/fonts/mdi-subset.woff2",
  "player/index.html",
  "player/js/app.DDzuB6SX.js",
  "player/js/chunk-vendors.DAhfNZD-.js",
  "player/js/core.js",
  "player/js/polyfills.js",
  "player/js/rolldown-runtime.DcNxTHDL.js",
];
const SHELL = `app-${VERSION}`;
const ROOT = new URL("./", self.location.href);

self.addEventListener("install", (event) => {
  event.waitUntil(
    (async () => {
      const cache = await caches.open(SHELL);
      await cache.addAll(FILES.map((path) => new Request(new URL(path, ROOT), { cache: "reload" })));
      // The first time there is nothing to wait for. Later the app asks before it changes.
      if (!self.registration.active) await self.skipWaiting();
    })(),
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    (async () => {
      for (const name of await caches.keys()) {
        if (name.startsWith("app-") && name !== SHELL) await caches.delete(name);
      }
      await self.clients.claim();
    })(),
  );
});

self.addEventListener("message", ({ data }) => data === "update" && self.skipWaiting());

const notFound = () => new Response("Not found", { status: 404 });

async function shell(path) {
  const url = new URL(path, ROOT);
  return (await (await caches.open(SHELL)).match(url)) ?? fetch(url);
}

// Safari only plays sound when it can ask for a part of the file
async function part(request, response) {
  const range = request.headers.get("range")?.match(/bytes=(\d+)-(\d*)/);
  if (!range || response.type === "opaque") return response;
  const blob = await response.blob();
  const from = Number(range[1]);
  const to = range[2] ? Math.min(Number(range[2]), blob.size - 1) : blob.size - 1;
  return new Response(blob.slice(from, to + 1), {
    status: 206,
    headers: {
      "content-type": response.headers.get("content-type") ?? "",
      "content-range": `bytes ${from}-${to}/${blob.size}`,
      "content-length": String(to - from + 1),
      "accept-ranges": "bytes",
    },
  });
}

async function play(request, id, path) {
  if (path === "" || path === "index.html") return shell("player/index.html");
  if (/^(css|js|fonts)\//.test(path)) return shell(`player/${path}`);
  const pointer = await (await caches.open("pointers")).match(new URL(`pointer/${id}`, ROOT));
  if (!pointer) return notFound();
  const response = await (await caches.open(await pointer.text())).match(new URL(`play/${id}/${path}`, ROOT));
  return response ? part(request, response) : notFound();
}

self.addEventListener("fetch", (event) => {
  const { request } = event;
  const url = new URL(request.url);
  if (request.method !== "GET" || url.origin !== ROOT.origin || !url.pathname.startsWith(ROOT.pathname)) return;
  const path = url.pathname.slice(ROOT.pathname.length);
  const game = path.match(/^play\/([\w-]+)\/(.*)$/);
  if (game) return event.respondWith(play(request, game[1], game[2]));
  if (path.startsWith("cover/")) {
    return event.respondWith(
      caches.open("covers").then((cache) => cache.match(url.href.split("?")[0])).then((r) => r ?? notFound()),
    );
  }
  event.respondWith(shell(path === "" ? "index.html" : path));
});
