// The catalogue of cyoa.cafe, together with the index in index.js. They are small enough to keep
// whole, which makes search instant and lets it work offline.
import { getValue, setValue } from "./db.js";
import { addressKey, loadIndex } from "./index.js";
import { load } from "./net.js";

const SITE = "https://cyoa.cafe";
const DAY = 86_400_000;
const FIELDS = [
  "id", "collectionId", "title", "slug", "aliases", "description:excerpt(600,true)", "image", "tags",
  "img_or_link", "iframe_url", "original_link", "cyoa_pages", "upvotes_count", "comments_count",
  "created", "release_date", "game_updated_at", "latest_version_date", "expand.authors.name",
].join();

export const RATINGS = ["SFW", "Ecchi", "NSFW", "Extreme"];
// Left out of the app entirely
const EXCLUDED = /^(loli|lolicon|shota|shotacon)$/i;

export let items = [];
export let loadedAt = 0;
const byId = new Map();
export const find = (id) => byId.get(id);

export const fileUrl = (item, name) => `${SITE}/api/files/${item.collection}/${item.id}/${name}`;
export const pageUrl = (item) => (item.source === "index" ? item.post || item.url : `${SITE}/game/${item.slug || item.id}`);

async function getAll(collection, query) {
  const rows = [];
  for (let page = 1; ; page++) {
    const url = `${SITE}/api/collections/${collection}/records?perPage=500&page=${page}&${query}`;
    const data = await (await load(url)).json();
    rows.push(...data.items);
    if (page >= data.totalPages || data.items.length === 0) return rows;
  }
}

const parts = { cafe: undefined, index: undefined };
const plain = (text) => text.toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");

// A copy of an ICYOA on the Internet Archive, if there is one: { zip, date }
export const savedCopy = (...addresses) =>
  addresses.map((address) => address && parts.index?.saved?.[addressKey(address)]).find(Boolean);

function combine() {
  const cafe = parts.cafe?.items ?? [];
  const known = new Set();
  const spelling = new Map();
  for (const item of cafe) {
    item.source = "cafe";
    item.version = item.changed;
    for (const address of [item.url, item.original]) if (address) known.add(addressKey(address));
    known.add(`${plain(item.title)} by ${plain(item.author)}`);
    for (const tag of item.tags) spelling.set(tag.toLowerCase(), tag);
  }
  // cyoa.cafe has covers and newer files, so its entry wins
  const others = (parts.index?.items ?? []).filter(
    (item) =>
      !known.has(addressKey(item.url)) &&
      !known.has(addressKey(item.original) || "-") &&
      !known.has(`${plain(item.title)} by ${plain(item.author)}`),
  );
  for (const item of others) {
    item.tags = [...new Set(item.tags.map((tag) => spelling.get(tag.toLowerCase()) ?? tag))];
    item.copy = savedCopy(item.url, item.original);
    item.version = item.copy?.date ?? "";
  }
  items = [...cafe, ...others];
  loadedAt = Math.min(parts.cafe?.at ?? Infinity, parts.index?.at ?? Infinity);
  if (loadedAt === Infinity) loadedAt = 0;
  byId.clear();
  for (const item of items) {
    byId.set(item.id, item);
    item.search = `${item.title} ${item.aliases} ${item.author} ${item.tags.join(" ")}`.toLowerCase();
  }
}

export async function restore() {
  parts.cafe = await getValue("catalog");
  parts.index = await getValue("catalog-index");
  combine();
}

export const isOld = () => !parts.cafe || !parts.index || Date.now() - loadedAt > DAY;

let running;
// Says which of the two couldn't be loaded. One of them is enough to go on.
export function refresh() {
  running ??= (async () => {
    const [cafe, index] = await Promise.allSettled([refreshCafe(), refreshIndex()]);
    combine();
    for (const { reason } of [cafe, index]) if (reason) console.warn(reason);
    if (cafe.reason && index.reason) throw cafe.reason;
    return [cafe.reason && "cyoa.cafe", index.reason && "the Neocities index"].filter(Boolean);
  })().finally(() => (running = undefined));
  return running;
}

async function refreshIndex() {
  const { items: list, saved } = await loadIndex();
  const next = { at: Date.now(), items: list, saved: saved ?? parts.index?.saved };
  await setValue("catalog-index", next);
  parts.index = next;
}

async function refreshCafe() {
  const [tags, games] = [
    await getAll("tags", "fields=id,name&sort=id"),
    await getAll("games", `fields=${FIELDS}&expand=authors&sort=-created,id`),
  ];
  const names = new Map(tags.map(({ id, name }) => [id, name]));
  const list = [];
  for (const game of games) {
    const own = (game.tags ?? []).map((id) => names.get(id)).filter(Boolean);
    if (own.some((name) => EXCLUDED.test(name))) continue;
    list.push({
      id: game.id,
      collection: game.collectionId,
      slug: game.slug,
      title: game.title.trim(),
      aliases: game.aliases ?? "",
      author: (game.expand?.authors ?? []).map(({ name }) => name).join(", "),
      about: game.description ?? "",
      image: game.image,
      // No rating counts as not safe
      rating: RATINGS.findLast((rating) => own.includes(rating)) ?? "NSFW",
      tags: own.filter((name) => !RATINGS.includes(name)),
      kind: game.img_or_link === "img" ? "images" : "interactive",
      url: game.iframe_url ?? "",
      original: game.original_link ?? "",
      pages: game.img_or_link === "img" ? (game.cyoa_pages ?? []) : [],
      likes: game.upvotes_count ?? 0,
      created: game.created,
      released: game.release_date || game.created,
      changed: [game.game_updated_at, game.latest_version_date].filter(Boolean).sort().at(-1) ?? "",
    });
  }
  const unique = [...new Map(list.map((item) => [item.id, item])).values()];
  const saved = { at: Date.now(), items: unique };
  await setValue("catalog", saved);
  parts.cafe = saved;
}

const SORTS = {
  new: (a, b) => b.created.localeCompare(a.created),
  updated: (a, b) => (b.changed || b.created).localeCompare(a.changed || a.created),
  likes: (a, b) => b.likes - a.likes,
  title: (a, b) => a.title.localeCompare(b.title),
};

let shuffled = new Map();
export const shuffle = () => (shuffled = new Map(items.map(({ id }) => [id, Math.random()])));

export function search({ text = "", source = "all", kind, rating, sort, tags = {}, length, hidden, only }) {
  const words = text.toLowerCase().split(/\s+/).filter(Boolean);
  const wanted = Object.entries(tags);
  const found = items.filter(
    (item) =>
      (source === "all" || item.source === source) &&
      (kind === "all" || item.kind === kind) &&
      (!only || only(item)) &&
      (rating === "all" || (rating === "sfw") === (item.rating === "SFW")) &&
      (!length || item.tags.includes(length)) &&
      wanted.every(([tag, include]) => item.tags.includes(tag) === include) &&
      words.every((word) => item.search.includes(word)) &&
      !hidden?.has(item.id),
  );
  if (sort === "random" && shuffled.size === 0) shuffle();
  return found.sort(
    SORTS[sort] ?? ((a, b) => (shuffled.get(a.id) ?? 0) - (shuffled.get(b.id) ?? 0)),
  );
}

export function tagCounts(rating) {
  const counts = new Map();
  for (const item of items) {
    if (rating === "sfw" && item.rating !== "SFW") continue;
    for (const tag of item.tags) counts.set(tag, (counts.get(tag) ?? 0) + 1);
  }
  return [...counts].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
}

// Rare tags say more about a story than common ones
export function similar(item, rating) {
  const counts = new Map(tagCounts("all"));
  return items
    .filter((other) => other.id !== item.id && (rating !== "sfw" || other.rating === "SFW"))
    .map((other) => ({
      other,
      score:
        other.tags.reduce((sum, tag) => sum + (item.tags.includes(tag) ? 1 / Math.log2(2 + counts.get(tag)) : 0), 0) +
        (item.author && other.author === item.author ? 0.5 : 0),
    }))
    .sort((a, b) => b.score - a.score || b.other.likes - a.other.likes)
    .slice(0, 8)
    .map(({ other }) => other);
}
