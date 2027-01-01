// Downloads, one ICYOA at a time and several files at once. Everything that arrived is kept, so an
// interrupted download goes on where it stopped.
import { savedCopy } from "./catalog.js";
import * as library from "./library.js";
import { BlockedError, ConnectionError, HttpError, OfflineError, canRead, isConnectionError, load, loadPicture } from "./net.js";
import { eachFile, extensionOf, findProject, folderOf } from "./project.js";
import { readZip } from "./zip.js";
import { findInZip } from "./zipped.js";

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
              : isConnectionError(error)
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

  let result;
  if (game.kind === "images") result = await storePages(game, cache, signal);
  else {
    const found = await findWithFallback(game, cache, signal);
    result = await storeProject(game, cache, found, found.read ?? ((url) => load(url, { signal })), signal);
    result.copyFrom = found.copyFrom;
    await forgetParts(game, cache);
  }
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

// Tries the site itself, then its other address, then the copy on the Internet Archive
async function findWithFallback(game, cache, signal) {
  const onProgress = (text) => report(game, { text });
  const copy = savedCopy(game.url, game.original);
  let failure;
  for (const address of new Set([game.url, game.original].filter(Boolean))) {
    if (copy && !canRead(address)) continue;
    report(game, { text: "Getting the project" });
    try {
      return await findProject(address, { signal, onProgress });
    } catch (error) {
      signal.throwIfAborted();
      if (error instanceof OfflineError) throw error;
      failure ??= error;
    }
  }
  if (!copy) throw failure ?? new Error("This ICYOA has no address to download it from");
  return readCopy(game, cache, copy, signal);
}

const PART = 2_000_000;
const partKey = (game, i) => library.fileKey(game, `zip/${i}`);

async function forgetParts(game, cache) {
  for (let i = 0; await cache.delete(partKey(game, i)); i++);
}

// Big files go straight to storage in parts, which saves memory. When the connection breaks or the
// app gets closed, the download goes on from the last part.
async function fetchInParts(game, cache, url, signal) {
  const parts = [];
  let whole = 0; // its size, once known
  for (let part; (part = await cache.match(partKey(game, parts.length))); ) {
    whole = Number(part.headers.get("x-whole"));
    parts.push(await part.blob());
  }
  const stored = () => parts.reduce((sum, { size }) => sum + size, 0);
  const keep = async (chunks) => {
    const key = partKey(game, parts.length);
    await cache.put(key, new Response(new Blob(chunks), { headers: { "x-whole": whole } }));
    parts.push(await (await cache.match(key)).blob());
  };

  if (whole > 0 && stored() === whole) return new Blob(parts);
  for (let failures = 0; ; ) {
    const from = stored();
    let waiting = [];
    let size = 0;
    try {
      report(game, { text: "Waiting for the Internet Archive" });
      let response;
      try {
        response = await load(url, { signal, ...(from > 0 && { headers: { range: `bytes=${from}-` } }) });
      } catch (error) {
        if (from > 0 && error instanceof HttpError && error.status === 416) return new Blob(parts);
        throw error;
      }
      if (from > 0 && response.status !== 206) {
        // It starts from the beginning again
        await forgetParts(game, cache);
        parts.length = 0;
      }
      const start = stored();
      const total = start + Number(response.headers.get("content-length"));
      const known = total > start;
      whole = known ? total : 0;
      const reader = response.body.getReader();
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        waiting.push(value);
        size += value.byteLength;
        const have = stored() + size;
        const text = known
          ? `${Math.min(99, Math.floor((have / total) * 100))}% of ${Math.ceil(total / 1e6)} MB`
          : `${Math.ceil(have / 1e6)} MB`;
        report(game, { text: `Getting the saved copy, ${text}`, share: known ? have / total : undefined });
        if (size >= PART) {
          await keep(waiting);
          waiting = [];
          size = 0;
        }
      }
      if (size > 0) await keep(waiting);
      if (known && stored() < total) throw new ConnectionError("The download stopped halfway");
      return new Blob(parts);
    } catch (error) {
      signal.throwIfAborted();
      if (!isConnectionError(error)) throw error;
      if (size > 0) await keep(waiting);
      failures = stored() > from ? 0 : failures + 1;
      if (failures >= 4) throw error;
      await new Promise((resolve) => setTimeout(resolve, 1000 * 2 ** failures));
      signal.throwIfAborted();
    }
  }
}

async function readCopy(game, cache, { zip, date }, signal) {
  const blob = await fetchInParts(game, cache, zip, signal);
  report(game, { text: "Unpacking", share: undefined });
  const files = await readZip(blob).catch(async (error) => {
    await forgetParts(game, cache);
    throw error;
  });
  const found = await findInZip(files, folderOf(game.url), signal);
  if (!found) throw new Error("The saved copy has no ICC project. It can still be played online.");
  return { ...found, copyFrom: date };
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
  if (!game.hasCover) await pickCover(game, cache, [...local.values()]);
  const project = new Blob([JSON.stringify(data)], { type: "application/json" });
  await cache.put(library.fileKey(game, "project.json"), new Response(project));
  return { files: local.size, bytes: bytes + project.size, missing, source: found.source, size };
}

// Without a cover of its own, an ICYOA gets its first real picture
async function pickCover(game, cache, paths) {
  for (const path of paths.slice(0, 40)) {
    const response = await cache.match(library.fileKey(game, path));
    if (!response || response.type === "opaque") continue;
    const blob = await response.blob();
    if (blob.size > 12_000 && /^image\/(png|jpe?g|webp|gif|avif)/.test(blob.type)) return library.keepCover(game, blob);
  }
  return undefined;
}

// Looks for changes of everything that came from a link. Returns how many there are.
export async function checkUpdates(catalog, { onProgress, games = library.games.values() } = {}) {
  const list = [...games].filter((game) => game.cache && game.url && game.dl?.state !== "active");
  let found = 0;
  for (const [i, game] of list.entries()) {
    onProgress?.(i + 1, list.length);
    const item = game.cafe && catalog.find(game.cafe);
    let update = Boolean(item?.version && item.version > (game.version ?? ""));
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
      const fields = item ? { ...library.catalogFields(item), nextVersion: item.version } : {};
      await library.save(game, { ...fields, update: true });
    }
  }
  return found;
}
