// The Interactive CYOA index, a public spreadsheet that its community keeps. Most of its entries are
// on Neocities, which doesn't let apps download anything. Many have a saved copy on the Internet
// Archive, and the list of those copies comes from CYOA Manager.
import { load } from "./net.js";

const SHEET = "https://docs.google.com/spreadsheets/d/1jxBbWB08myhD8YXePPifsWQG3JH2qZtBs9Y5yYcqE7g";
const COPIES = "https://raw.githubusercontent.com/alexncode/CYOA-Manager/HEAD/public/zip_link_catalog_data.js";
export const INDEX_PAGE = SHEET;

const EXCLUDED = /(^|[^a-z])(loli|shota)(s|con)?([^a-z]|$)/i;
const LENGTHS = { "very short": "5min", short: "15min", medium: "30min", "medium-to-long": "30min", long: "60+min", "very long": "60+min" };
const VIEWS = { male: "Male POV", female: "Female POV", choice: "Custom POV", anypov: "Custom POV", neutral: "" };

// The same address is written in many ways
export const addressKey = (address) =>
  (address ?? "")
    .trim()
    .replace(/^https?:\/\/(www\.)?/i, "")
    .replace(/[?#].*$/, "")
    .replace(/\/index\.html?$/i, "")
    .replace(/\/+$/, "")
    .toLowerCase();

export function parseCsv(text) {
  const rows = [[]];
  let cell = "";
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c !== '"') cell += c;
      else if (text[i + 1] === '"') cell += text[++i];
      else quoted = false;
    } else if (c === '"') quoted = true;
    else if (c === ",") (rows.at(-1).push(cell.trim()), (cell = ""));
    else if (c === "\n") (rows.at(-1).push(cell.trim()), (cell = ""), rows.push([]));
    else if (c !== "\r") cell += c;
  }
  rows.at(-1).push(cell.trim());
  return rows.filter((row) => row.some(Boolean));
}

const list = (text) => text.split(",").map((part) => part.trim()).filter(Boolean);
const webAddress = (text) => (/^https?:\/\/\S+$/i.test(text) ? text : "");

function toItem(row) {
  const url = webAddress(row.Interactive);
  if (!url || !row.Title || /catalog|meta/i.test(row.Status)) return undefined;
  const universe = /^(original|oc|\?*|none|n\/a)$/i.test(row.Universe) ? "" : row.Universe;
  const tags = [
    ...list(row["Content Tags"]),
    ...list(row["Design Tags"]),
    ...list(universe),
    ...list(row.Warnings),
    LENGTHS[row.Length.toLowerCase()],
    VIEWS[row.POV.toLowerCase()] ?? row.POV,
    /wip/i.test(row.Status) && "WIP",
    /mod/i.test(row.Status) && "Mod",
  ].filter((tag) => tag && tag.length < 40);
  const added = row.Added || row.Posted || row.Updated;
  return {
    id: `index-${addressKey(url)}`,
    source: "index",
    title: row.Title,
    aliases: `${row.Alias} ${row.Importer}`.trim(),
    author: row.Author,
    about: row.Description,
    image: "",
    // Only a clear SFW counts as safe
    rating: /^sfw$/i.test(row.Type) ? "SFW" : "NSFW",
    tags: [...new Set(tags)],
    kind: "interactive",
    icc: /^icc/i.test(row.Engine),
    url,
    original: webAddress(row["Interactive Alt"]),
    post: webAddress(row.Post),
    pages: [],
    likes: 0,
    created: added,
    released: row.Posted || added,
    changed: row.Updated || added,
  };
}

export async function loadIndex() {
  const [sheet, copies] = await Promise.all([
    load(`${SHEET}/gviz/tq?tqx=out:csv&headers=1&sheet=${encodeURIComponent("Beta Index")}`).then((r) => r.text()),
    load(COPIES)
      .then((r) => r.text())
      .then((text) => JSON.parse(text.slice(text.indexOf("["), text.lastIndexOf("]") + 1)))
      // Without the list, the index is still good for playing online
      .catch((error) => (console.warn("No list of saved copies", error), undefined)),
  ]);
  const [names, ...rows] = parseCsv(sheet);
  if (!names?.includes("Title") || !names.includes("Interactive")) throw new Error("The index has changed its layout");

  const excluded = new Set();
  const items = new Map();
  for (const cells of rows) {
    const row = new Proxy(Object.fromEntries(names.map((name, i) => [name, cells[i] ?? ""])), {
      get: (target, name) => target[name] ?? "",
    });
    if (EXCLUDED.test([row.Title, row.Alias, row["Content Tags"], row["Design Tags"], row.Description, row.Warnings, row.Comments].join(" "))) {
      excluded.add(addressKey(row.Interactive)).add(addressKey(row["Interactive Alt"]));
      continue;
    }
    const item = toItem(row);
    if (item && !(items.get(item.id)?.changed > item.changed)) items.set(item.id, item);
  }
  for (const key of excluded) items.delete(`index-${key}`);

  let saved;
  if (copies) {
    saved = {};
    for (const { website, link, date, name } of copies) {
      const key = addressKey(website);
      if (excluded.has(key) || EXCLUDED.test(name) || !/^https:\/\/archive\.org\/download\//.test(link)) continue;
      // The same file, at the address that other web apps may read
      if (!(saved[key]?.date > date)) saved[key] = { zip: link.replace("/download/", "/cors/"), date };
    }
  }
  return { items: [...items.values()], saved };
}
