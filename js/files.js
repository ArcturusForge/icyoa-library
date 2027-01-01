// Bringing in files from the device, and backups.
import * as db from "./db.js";
import { storeProject } from "./download.js";
import * as library from "./library.js";
import { HttpError, load } from "./net.js";
import { findInScript, folderOf, parseProject, titleOf } from "./project.js";
import { ZipWriter, readZip } from "./zip.js";

const PICTURE = /\.(png|jpe?g|webp|gif|avif)$/i;
const plainName = (name) => name.split("/").at(-1).replace(/\.\w+$/, "").replace(/[_-]+/g, " ").trim();
const inOrder = (a, b) => a.localeCompare(b, undefined, { numeric: true });

const typeOf = (name) =>
  ({ jpg: "image/jpeg", jpeg: "image/jpeg", svg: "image/svg+xml", mp3: "audio/mpeg" })[
    name.split(".").at(-1).toLowerCase()
  ] ?? `image/${name.split(".").at(-1).toLowerCase()}`;

async function keep(game, store, isNew = true) {
  const name = `dl-${game.id}-${Date.now()}`;
  const cache = await caches.open(name);
  try {
    const result = await store(cache);
    await library.useCache(game, name);
    await library.save(game, {
      dl: { state: result.missing.length > 0 ? "partial" : "done", at: Date.now(), ...result },
    });
    return game;
  } catch (error) {
    await caches.delete(name);
    if (isNew) await library.remove(game);
    throw error;
  }
}

async function addProject(data, fileName, read, size) {
  const base = "https://file.invalid/";
  const title = /^(project|index|app)$/i.test(plainName(fileName)) ? undefined : plainName(fileName);
  const game = await library.create({ title: title ?? titleOf(data) ?? "Imported ICYOA", fromFile: true });
  return keep(game, (cache) => storeProject(game, cache, { data, base, size }, read));
}

async function addPictures(names, read, title) {
  const game = await library.create({ title, kind: "images", fromFile: true, pages: names });
  return keep(game, async (cache) => {
    let bytes = 0;
    for (const [i, name] of names.entries()) {
      const blob = await read(name);
      bytes += blob.size;
      await cache.put(
        library.fileKey(game, `p/${i}`),
        new Response(blob, { headers: { "content-type": blob.type || typeOf(name) } }),
      );
      if (i === 0) await library.keepCover(game, new Blob([blob], { type: blob.type || typeOf(name) }));
    }
    return { files: names.length, bytes, missing: [] };
  });
}

const fromWeb = (url) => {
  if (url.startsWith("https://file.invalid/")) throw new HttpError(404, url);
  return load(url);
};

// For an ICYOA whose site doesn't allow downloads. Its pictures can still be fetched from there.
export async function attachFile(game, file) {
  const text = await file.text();
  const data = parseProject(text) ?? findInScript(text);
  if (!data) throw new Error(`${file.name}: this isn't an ICC project`);
  const found = { data, base: folderOf(game.url), size: text.length };
  await keep(game, (cache) => storeProject(game, cache, found, load), false);
  return library.save(game, { fromFile: true });
}

async function addZip(file) {
  const files = await readZip(file);
  if (files.has("icyoa-library.json")) return restoreBackup(files);
  const names = [...files.keys()];
  const text = async (name) => (await files.get(name)()).text();

  const readFrom = (folder) => async (url) => {
    if (!url.startsWith("https://file.invalid/")) return load(url);
    const path = folder + decodeURIComponent(new URL(url).pathname.slice(1));
    const name = files.has(path) ? path : names.find((n) => n.toLowerCase() === path.toLowerCase());
    if (!name) throw new HttpError(404, url);
    return new Response(await files.get(name)(), { headers: { "content-type": typeOf(name) } });
  };
  const depth = (name) => name.split("/").length;
  const candidates = names
    .filter((name) => /\.(json|js|html?)$/i.test(name) && !/vendor|manifest|package/i.test(name))
    .sort(
      (a, b) =>
        /project\.json$/i.test(b) - /project\.json$/i.test(a) ||
        /\.json$/i.test(b) - /\.json$/i.test(a) ||
        depth(a) - depth(b),
    );
  for (const name of candidates.slice(0, 30)) {
    const content = await text(name);
    const data = /\.json$/i.test(name) ? parseProject(content) : findInScript(content);
    if (!data) continue;
    let folder = name.slice(0, name.lastIndexOf("/") + 1);
    if (/\.js$/i.test(name)) folder = folder.replace(/(js|assets|scripts)\/$/i, "");
    return addProject(data, file.name, readFrom(folder), content.length);
  }
  const pictures = names.filter((name) => PICTURE.test(name)).sort(inOrder);
  if (pictures.length === 0) throw new Error(`${file.name}: no ICYOA found in this zip file`);
  return addPictures(pictures, (name) => files.get(name)(), plainName(file.name));
}

export async function importFiles(list) {
  const files = [...list];
  const added = [];
  const failed = [];
  const pictures = files.filter(({ name, type }) => PICTURE.test(name) || type.startsWith("image/"));
  for (const file of files) {
    if (pictures.includes(file)) continue;
    try {
      const start = new Uint8Array(await file.slice(0, 2).arrayBuffer());
      if (start[0] === 0x50 && start[1] === 0x4b) {
        added.push(await addZip(file));
        continue;
      }
      const text = await file.text();
      const data = parseProject(text) ?? findInScript(text);
      if (!data) throw new Error(`${file.name}: this isn't an ICC project`);
      added.push(await addProject(data, file.name, fromWeb, text.length));
    } catch (error) {
      failed.push(error.message);
    }
  }
  if (pictures.length > 0) {
    const byName = new Map(pictures.map((file) => [file.name, file]));
    const names = [...byName.keys()].sort(inOrder);
    added.push(await addPictures(names, (name) => byName.get(name), plainName(names[0]) || "Image CYOA"));
  }
  return { added: added.filter(Boolean), failed };
}

export async function makeBackup({ downloads, settings, onProgress }) {
  const zip = new ZipWriter();
  const games = await db.all("games");
  const data = { version: 1, at: Date.now(), settings, games, builds: await db.all("builds") };
  await zip.add("icyoa-library.json", new Blob([JSON.stringify(data)]));
  const covers = await caches.open("covers");
  for (const [i, game] of games.entries()) {
    onProgress?.(i + 1, games.length);
    // Files that were imported can't be downloaded again, so they always go along
    if (game.cache && (downloads || game.fromFile)) {
      const cache = await caches.open(game.cache);
      const start = library.fileKey(game, "");
      for (const request of await cache.keys()) {
        const response = await cache.match(request);
        if (response.type === "opaque") continue;
        await zip.add(`files/${game.id}/${request.url.slice(start.length)}`, await response.blob());
      }
    }
    const cover = game.hasCover && (await covers.match(library.fileKey(game, "").replace("/play/", "/cover/").slice(0, -1)));
    if (cover) await zip.add(`covers/${game.id}`, await cover.blob());
  }
  return zip.finish();
}

async function restoreBackup(files) {
  const data = JSON.parse(await (await files.get("icyoa-library.json")()).text());
  const have = new Map([...library.games.values()].map((game) => [game.cafe ?? game.url ?? game.id, game]));
  const ids = new Map();
  for (const saved of data.games) {
    const mine = library.games.get(saved.id) ?? ((saved.cafe || saved.url) && have.get(saved.cafe ?? saved.url));
    if (mine) {
      ids.set(saved.id, mine.id);
      continue;
    }
    const game = { ...saved, cache: undefined, dl: {}, hasCover: undefined, update: false };
    await library.save(game);
    ids.set(saved.id, game.id);
    const cover = files.get(`covers/${saved.id}`);
    if (cover) await library.keepCover(game, new Blob([await cover()], { type: "image/webp" }));
    const start = `files/${saved.id}/`;
    const paths = [...files.keys()].filter((name) => name.startsWith(start));
    if (paths.length === 0) continue;
    const name = `dl-${game.id}-${Date.now()}`;
    const cache = await caches.open(name);
    for (const path of paths) {
      const own = path.slice(start.length);
      const type = own === "project.json" ? "application/json" : own.startsWith("p/") ? "image/webp" : typeOf(own);
      await cache.put(
        library.fileKey(game, own),
        new Response(await files.get(path)(), { headers: { "content-type": type } }),
      );
    }
    await library.useCache(game, name);
    const missing = saved.dl?.missing ?? [];
    await library.save(game, { dl: { ...saved.dl, cache: undefined, before: undefined, missing, state: missing.length ? "partial" : "done" } });
  }
  for (const build of data.builds) {
    const game = ids.get(build.game);
    const id = build.auto ? `auto-${game}` : build.id;
    const mine = await db.get("builds", id);
    if (game && (!mine || mine.at < build.at)) await db.put("builds", { ...build, id, game });
  }
  library.changed();
  return undefined;
}
