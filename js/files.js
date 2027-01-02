// Bringing in files from the device, and backups.
import * as db from "./db.js";
import { storeProject } from "./download.js";
import * as library from "./library.js";
import { HttpError, load } from "./net.js";
import { findInScript, findProject, parseProject, titleOf } from "./project.js";
import { ZipWriter, readZip } from "./zip.js";
import { LOCAL, findInZip, typeOf } from "./zipped.js";

const PICTURE = /\.(png|jpe?g|webp|gif|avif)$/i;
const plainName = (name) => name.split("/").at(-1).replace(/\.\w+$/, "").replace(/[_-]+/g, " ").trim();
const inOrder = (a, b) => a.localeCompare(b, undefined, { numeric: true });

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
  const base = LOCAL;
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
  if (url.startsWith(LOCAL)) throw new HttpError(404, url);
  return load(url);
};

class NeedFile extends Error {
  constructor(url) {
    super(`Needs ${url}`);
    this.url = url;
  }
}

// For an ICYOA whose site doesn't allow downloads. `handed` has the text of the files that the user
// got, or nothing for those that don't exist. Gives the address of the next one it needs, if any.
// The pictures can still be fetched from the site.
export async function takeHanded(game, handed) {
  const readText = async (url) => {
    if (!handed.has(url)) throw new NeedFile(url);
    return handed.get(url);
  };
  let found;
  try {
    found = await findProject(game.url, { readText });
  } catch (error) {
    if (error instanceof NeedFile) return error.url;
    throw error;
  }
  await keep(game, (cache) => storeProject(game, cache, found, load), false);
  await library.save(game, { fromFile: true });
  return undefined;
}

async function addZip(file) {
  const files = await readZip(file);
  if (files.has("icyoa-library.json")) return restoreBackup(files);
  const found = await findInZip(files);
  if (found) return addProject(found.data, file.name, found.read, found.size);
  const names = [...files.keys()];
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

// `only` limits it to some ICYOAs
export async function makeBackup({ downloads, settings, onProgress, only }) {
  const zip = new ZipWriter();
  const wanted = ({ id }) => !only || only.has(id);
  const games = (await db.all("games")).filter(wanted);
  const builds = (await db.all("builds")).filter((build) => wanted({ id: build.game }));
  const ids = new Set(builds.map(({ id }) => id));
  const snapshots = (await db.all("snapshots")).filter(({ id }) => ids.has(id));
  const data = { version: 1, at: Date.now(), settings, games, builds, snapshots };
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
  for (const { id, big = 0 } of snapshots) {
    for (let i = 0; i < big; i++) {
      const picture = await (await library.bigPictures()).match(library.bigPicture(id, i));
      if (picture) await zip.add(`builds/${id}/${i}`, await picture.blob());
    }
  }
  return zip.finish();
}

// Only SVG needs its type, browsers recognize the others
const typeOfPicture = async (blob) => (/<svg|<\?xml/i.test(await blob.slice(0, 300).text()) ? "image/svg+xml" : "image/jpeg");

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
  const snapshots = new Map((data.snapshots ?? []).map((snapshot) => [snapshot.id, snapshot]));
  for (const build of data.builds) {
    const game = ids.get(build.game) ?? (build.auto ? undefined : build.game);
    const id = build.auto ? `auto-${game}` : build.id;
    const mine = await db.get("builds", id);
    if (!game || mine?.at >= build.at) continue;
    await db.put("builds", { ...build, id, game });
    const snapshot = snapshots.get(build.id);
    if (!snapshot) continue;
    await db.put("snapshots", { ...snapshot, id });
    for (let i = 0; i < (snapshot.big ?? 0); i++) {
      const picture = await files.get(`builds/${build.id}/${i}`)?.();
      const type = picture && (await typeOfPicture(picture));
      if (picture) await (await library.bigPictures()).put(library.bigPicture(id, i), new Response(picture, { headers: { "content-type": type } }));
    }
  }
  // Categories that exist here keep their own name
  const settings = (await db.getValue("settings")) ?? {};
  const known = new Set((settings.categories ?? []).map(({ id }) => id));
  const more = (data.settings?.categories ?? []).filter(({ id }) => !known.has(id));
  if (more.length > 0) await db.setValue("settings", { ...settings, categories: [...(settings.categories ?? []), ...more] });
  library.changed();
  return undefined;
}
