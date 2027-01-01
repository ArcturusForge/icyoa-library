// The library: what is in it, saved picks, and the files that are kept for offline use.
import * as db from "./db.js";
import { fileUrl } from "./catalog.js";

export const games = new Map();
const events = new EventTarget();
export const onChange = (action) => {
  events.addEventListener("change", action);
  return () => events.removeEventListener("change", action);
};
export const changed = (id) => events.dispatchEvent(new CustomEvent("change", { detail: id }));

export async function open() {
  for (const game of await db.all("games")) games.set(game.id, game);
}

export async function save(game, patch = {}) {
  Object.assign(game, patch);
  games.set(game.id, game);
  await db.put("games", game);
  changed(game.id);
  return game;
}

export const newId = () =>
  Date.now().toString(36) + Math.random().toString(36).slice(2, 7);

export const isReady = (game) => ["done", "partial"].includes(game.dl?.state) || Boolean(game.cache);

export async function create(fields) {
  const game = await save({
    id: newId(), title: "Untitled", author: "", about: "", tags: [], rating: "SFW", kind: "interactive",
    url: "", status: "plan", favourite: false, stars: 0, notes: "", added: Date.now(), opened: 0, dl: {},
    ...fields,
  });
  await adoptBuilds(game);
  return game;
}

// Builds outlive their ICYOA, and belong to it again when it comes back
async function adoptBuilds(game) {
  for (const build of await db.all("builds")) {
    const same = build.from && ((game.cafe && build.from.cafe === game.cafe) || (game.url && build.from.url === game.url));
    if (same && !games.has(build.game)) await db.put("builds", { ...build, game: game.id });
  }
}

export const fromCatalog = (item) => [...games.values()].find(({ cafe }) => cafe === item.id);

export const catalogFields = (item) => ({
  cafe: item.id,
  title: item.title,
  author: item.author,
  about: item.about,
  tags: item.tags,
  rating: item.rating,
  kind: item.kind,
  url: item.url,
  original: item.original,
  cover: item.image ? fileUrl(item, item.image) : "",
  pages: item.pages.map((name) => fileUrl(item, name)),
});

export const addFromCatalog = async (item) =>
  fromCatalog(item) ?? create({ ...catalogFields(item), version: item.version });

// Downloads live in caches, and this one says which cache belongs to an ICYOA. An update is put
// into a new cache, so the old version keeps working until the new one is complete.
const pointers = () => caches.open("pointers");
const pointer = (id) => new URL(`pointer/${id}`, location.href).href;

export async function useCache(game, name) {
  await (await pointers()).put(pointer(game.id), new Response(name));
  const old = game.cache;
  await save(game, { cache: name });
  if (old && old !== name) await caches.delete(old);
}

export async function removeDownload(game) {
  for (const name of [game.cache, game.dl?.cache]) if (name) await caches.delete(name);
  await (await pointers()).delete(pointer(game.id));
  await save(game, { cache: undefined, dl: {}, update: false });
}

export const fileKey = (game, path) => new URL(`play/${game.id}/${path}`, location.href).href;

export async function remove(game) {
  for (const name of [game.cache, game.dl?.cache]) if (name) await caches.delete(name);
  await (await pointers()).delete(pointer(game.id));
  await (await caches.open("covers")).delete(new URL(`cover/${game.id}`, location.href).href);
  for (const build of await db.buildsOf(game.id)) {
    if (build.auto) await db.remove("builds", build.id);
    else if (!build.from) await db.put("builds", { ...build, from: { title: game.title, author: game.author, rating: game.rating, cafe: game.cafe, url: game.url } });
  }
  await db.remove("games", game.id);
  games.delete(game.id);
  changed(game.id);
}

export async function keepCover(game, blob) {
  const key = new URL(`cover/${game.id}`, location.href).href;
  await (await caches.open("covers")).put(key, new Response(blob, { headers: { "content-type": blob.type } }));
  await save(game, { hasCover: Date.now() });
}

export const coverOf = (game) =>
  game.hasCover ? `cover/${game.id}?${game.hasCover}` : game.cover;

// Builds
export async function builds(game) {
  const list = await db.buildsOf(game.id);
  return list.sort((a, b) => (b.auto ?? false) - (a.auto ?? false) || b.at - a.at);
}
export const autoBuild = async (game) => db.get("builds", `auto-${game.id}`);
export const saveBuild = async (game, build) => {
  const full = { id: newId(), game: game.id, at: Date.now(), name: "Build", code: "", ...build };
  await db.put("builds", full);
  return full;
};
export async function removeBuild(build) {
  await db.remove("builds", build.id);
  const big = (await db.get("snapshots", build.id))?.big ?? 0;
  await db.remove("snapshots", build.id);
  for (let i = 0; i < big; i++) await (await bigPictures()).delete(bigPicture(build.id, i));
}

export const bigPictures = () => caches.open("builds");
export const bigPicture = (id, n) => new URL(`build/${encodeURIComponent(id)}/${n}`, location.href).href;
