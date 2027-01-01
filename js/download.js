// Downloads, one ICYOA at a time and several files at once. Everything that arrived is kept, so an
// interrupted download goes on where it stopped.
import * as library from "./library.js";
import { BlockedError, HttpError, OfflineError, load, loadPicture } from "./net.js";
import { eachFile, extensionOf, findProject } from "./project.js";

const AT_ONCE = 6;
const PICTURE = /\.(png|jpe?g|jfif|gif|webp|avif|svg|bmp)([?#].*)?$/i;

const queue = [];
let current;
export const progress = new Map();
export const isBusy = () => Boolean(current) || queue.length > 0;

async function hash(text) {
  const bytes = await crypto.subtle.digest("SHA-1", new TextEncoder().encode(text));
  return [...new Uint8Array(bytes, 0, 10)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

function report(game, value) {
  progress.set(game.id, { ...progress.get(game.id), ...value });
  library.changed(game.id);
}

export async function enqueue(game, { update = false, quiet = false } = {}) {
  if (current?.game === game || queue.includes(game)) return;
  if (!update && game.cache && game.dl.state === "done") return;
  await library.save(game, { dl: { ...game.dl, state: "queued", error: undefined, quiet } });
  queue.push(game);
  next();
}

export async function cancel(game) {
  const index = queue.indexOf(game);
  if (index >= 0) queue.splice(index, 1);
  if (current?.game === game) current.controller.abort();
  const { cache, before } = game.dl;
  if (cache && cache !== game.cache) await caches.delete(cache);
  progress.delete(game.id);
  await library.save(game, { dl: game.cache ? { ...before, cache: undefined, state: before?.state ?? "done" } : {} });
}

// Downloads that the app was closed on
export function resume() {
  for (const game of library.games.values()) {
    if (["queued", "active", "waiting"].includes(game.dl?.state)) enqueue(game);
  }
}

async function next() {
  if (current || queue.length === 0) return;
  const game = queue.shift();
  current = { game, controller: new AbortController() };
  const { signal } = current.controller;
  let lock;
  try {
    lock = await navigator.wakeLock?.request("screen").catch(() => undefined);
    await download(game, signal);
  } catch (error) {
    if (!signal.aborted) {
      console.warn("Download failed:", game.title, error);
      const offline = error instanceof OfflineError || !navigator.onLine || document.hidden;
      const full = error?.name === "QuotaExceededError";
      await library.save(game, {
        dl: {
          ...game.dl,
          state: offline ? "waiting" : "error",
          blocked: error instanceof BlockedError,
          error: offline
            ? "Waiting for a connection"
            : full
              ? "Your device has no space left for this"
              : error instanceof TypeError
                ? "Couldn't reach the site"
                : error.message,
        },
      });
    }
  } finally {
    lock?.release?.();
    progress.delete(game.id);
    current = undefined;
    library.changed(game.id);
    next();
  }
}

const isImageResponse = (response) => !/^text\/html/i.test(response.headers.get("content-type") ?? "");

async function download(game, signal) {
  const fresh = game.dl.cache && game.dl.cache !== game.cache ? game.dl.cache : `dl-${game.id}-${Date.now()}`;
  await library.save(game, {
    dl: { state: "active", cache: fresh, before: game.cache ? { ...game.dl, before: undefined } : undefined },
  });
  report(game, { text: "Getting ready", done: 0, total: 0, bytes: 0 });
  const cache = await caches.open(fresh);

  if (!game.hasCover && game.cover) {
    try {
      await library.keepCover(game, await (await load(game.cover, { signal })).blob());
    } catch {
      signal.throwIfAborted();
    }
  }

  const result =
    game.kind === "images"
      ? await storePages(game, cache, signal)
      : await storeProject(game, cache, await findWithFallback(game, signal), (url) => load(url, { signal }), signal);
  signal.throwIfAborted();
  if (result.source?.endsWith(".json")) {
    // Asked separately, because the length of a compressed answer isn't the one of the file
    result.length = await load(result.source, { method: "HEAD", signal })
      .then((response) => Number(response.headers.get("content-length")) || undefined)
      .catch(() => undefined);
  }
  await library.useCache(game, fresh);
  await library.save(game, {
    dl: { state: result.missing.length > 0 ? "partial" : "done", at: Date.now(), ...result },
    update: false,
    version: game.nextVersion ?? game.version,
    nextVersion: undefined,
  });
}

async function findWithFallback(game, signal) {
  const onProgress = (text) => report(game, { text });
  report(game, { text: "Getting the project" });
  try {
    return await findProject(game.url, { signal, onProgress });
  } catch (error) {
    signal.throwIfAborted();
    if (error instanceof OfflineError || !game.original || game.original === game.url) throw error;
    try {
      return await findProject(game.original, { signal, onProgress });
    } catch {
      throw error;
    }
  }
}

async function runAll(jobs, work, signal) {
  const list = jobs[Symbol.iterator]();
  await Promise.all(
    Array.from({ length: AT_ONCE }, async () => {
      for (const job of list) {
        signal.throwIfAborted();
        await work(job);
      }
    }),
  );
}

async function storePages(game, cache, signal) {
  const missing = [];
  let done = 0;
  let bytes = 0;
  report(game, { text: "Downloading pages", total: game.pages.length });
  await runAll(
    game.pages.entries(),
    async ([i, url]) => {
      const key = library.fileKey(game, `p/${i}`);
      let blob = await (await cache.match(key))?.blob();
      if (!blob) {
        try {
          blob = await (await load(url, { signal })).blob();
          await cache.put(key, new Response(blob, { headers: { "content-type": blob.type } }));
        } catch (error) {
          if (!(error instanceof HttpError)) throw error;
          missing.push(url);
        }
      }
      bytes += blob?.size ?? 0;
      report(game, { done: ++done, bytes });
    },
    signal,
  );
  if (missing.length === game.pages.length) throw new Error("None of the pages could be downloaded");
  return { files: game.pages.length, bytes, missing };
}

export async function storeProject(game, cache, found, read, signal) {
  const { data, base, size } = found;
  const addresses = new Map(); // address in the project → address on the web, or embedded data
  eachFile(data, (address) => {
    if (addresses.has(address)) return undefined;
    try {
      addresses.set(address, address.startsWith("data:") ? address : new URL(address, base).href);
    } catch {
      // Not an address after all
    }
    return undefined;
  });

  const local = new Map();
  const missing = [];
  let bytes = 0;
  let done = 0;
  report(game, { text: "Downloading pictures", total: addresses.size });
  await runAll(
    addresses,
    async ([address, url]) => {
      const embedded = address.startsWith("data:");
      const type = embedded ? address.slice(5, address.indexOf(";")) : "";
      const extension = embedded ? extensionOf(type) : (new URL(url).pathname.match(/\.(\w{2,5})$/)?.[1] ?? "bin");
      const path = `a/${await hash(embedded ? address : url)}.${extension}`;
      const key = library.fileKey(game, path);
      let response = await cache.match(key);
      if (!response) {
        try {
          // Pictures inside the project use a lot of memory, which can crash the page on a phone
          response = embedded ? await fetch(address) : await read(url);
          if (!isImageResponse(response)) throw new HttpError(404, url);
        } catch (error) {
          signal?.throwIfAborted();
          if (error instanceof OfflineError) throw error;
          response = undefined;
          if (!embedded && !(error instanceof HttpError) && PICTURE.test(url)) {
            response = await loadPicture(url, signal).catch(() => undefined);
            signal?.throwIfAborted();
          }
        }
        if (response) {
          const blob = response.type === "opaque" ? undefined : await response.blob();
          const headers = { "content-type": blob?.type || type || "application/octet-stream" };
          await cache.put(key, blob ? new Response(blob, { headers }) : response);
          bytes += blob?.size ?? 0;
        }
      } else if (response.type !== "opaque") {
        bytes += (await response.blob()).size;
      }
      if (response) local.set(address, path);
      else missing.push(url);
      report(game, { done: ++done, bytes });
    },
    signal ?? new AbortController().signal,
  );

  // What is missing keeps its full address, and still shows when there is a connection
  eachFile(data, (address) => local.get(address) ?? addresses.get(address));
  const project = new Blob([JSON.stringify(data)], { type: "application/json" });
  await cache.put(library.fileKey(game, "project.json"), new Response(project));
  return { files: local.size, bytes: bytes + project.size, missing, source: found.source, size };
}

// Looks for changes of everything that came from a link. Returns how many there are.
export async function checkUpdates(catalog, onProgress) {
  const list = [...library.games.values()].filter((game) => game.cache && game.url && game.dl?.state !== "active");
  let found = 0;
  for (const [i, game] of list.entries()) {
    onProgress?.(i + 1, list.length);
    const item = game.cafe && catalog.find(game.cafe);
    let update = Boolean(item?.changed && item.changed > (game.version ?? ""));
    if (!update && game.dl.source?.endsWith(".json") && game.dl.length) {
      try {
        const response = await load(game.dl.source, { method: "HEAD", cache: "no-store" });
        const length = Number(response.headers.get("content-length"));
        update = length > 0 && length !== game.dl.length;
      } catch (error) {
        if (error instanceof OfflineError) throw error;
      }
    }
    if (update) {
      found++;
      const fields = item ? { ...library.catalogFields(item), nextVersion: item.changed } : {};
      await library.save(game, { ...fields, update: true });
    }
  }
  return found;
}
