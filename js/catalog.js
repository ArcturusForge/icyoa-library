// The catalogue of cyoa.cafe. It is small enough to keep whole, which makes search instant and lets
// it work offline.
import { getValue, setValue } from "./db.js";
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
export const pageUrl = (item) => `${SITE}/game/${item.slug || item.id}`;

async function getAll(collection, query) {
  const rows = [];
  for (let page = 1; ; page++) {
    const url = `${SITE}/api/collections/${collection}/records?perPage=500&page=${page}&${query}`;
    const data = await (await load(url)).json();
    rows.push(...data.items);
    if (page >= data.totalPages || data.items.length === 0) return rows;
  }
}

function use(saved) {
  items = saved.items;
  loadedAt = saved.at;
  byId.clear();
  for (const item of items) {
    byId.set(item.id, item);
    item.search = `${item.title} ${item.aliases} ${item.author} ${item.tags.join(" ")}`.toLowerCase();
  }
}

export async function restore() {
  const saved = await getValue("catalog");
  if (saved) use(saved);
}

export const isOld = () => Date.now() - loadedAt > DAY;

let running;
export function refresh() {
  running ??= (async () => {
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
    use(saved);
  })().finally(() => (running = undefined));
  return running;
}

const SORTS = {
  new: (a, b) => b.created.localeCompare(a.created),
  updated: (a, b) => (b.changed || b.created).localeCompare(a.changed || a.created),
  likes: (a, b) => b.likes - a.likes,
  title: (a, b) => a.title.localeCompare(b.title),
};

let shuffled = new Map();
export const shuffle = () => (shuffled = new Map(items.map(({ id }) => [id, Math.random()])));

export function search({ text = "", kind, rating, sort, tags = {}, length, hidden }) {
  const words = text.toLowerCase().split(/\s+/).filter(Boolean);
  const wanted = Object.entries(tags);
  const found = items.filter(
    (item) =>
      (kind === "all" || item.kind === kind) &&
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
