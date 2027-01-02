// Writes the list of files and a version into sw.js. Run it after every change: node tools/stamp.mjs
// With --check it only says whether that was forgotten.
import { createHash } from "node:crypto";
import { readFileSync, readdirSync, writeFileSync } from "node:fs";

const root = new URL("../", import.meta.url);
const list = ["index.html", "app.css", "manifest.webmanifest"];
for (const folder of ["js", "icons", "fonts", "player"]) {
  for (const entry of readdirSync(new URL(folder, root), { recursive: true, withFileTypes: true })) {
    const path = `${entry.parentPath ?? entry.path}/${entry.name}`.replaceAll("\\", "/").split(root.pathname).at(-1);
    // Browsers that need the legacy files are too old for the app itself
    if (entry.isFile() && !/legacy|\.md$|\.txt$|licenses/.test(path)) list.push(path);
  }
}
list.sort();
const hash = createHash("sha256");
for (const path of list) hash.update(path).update(readFileSync(new URL(path, root)));

const file = new URL("sw.js", root);
const before = readFileSync(file, "utf8");
const rest = before
  .replace(/const VERSION = .*;/, "")
  .replace(/const FILES = \[[^\]]*\];/, "");
const version = hash.update(rest).digest("hex").slice(0, 10);
const after = before
  .replace(/const VERSION = .*;/, `const VERSION = "${version}";`)
  .replace(/const FILES = \[[^\]]*\];/, `const FILES = ${JSON.stringify(list, null, 2).replace(/\n\]/, ",\n]")};`);
if (process.argv.includes("--check")) {
  if (after !== before) {
    console.error("sw.js is out of date. Run: node tools/stamp.mjs");
    process.exit(1);
  }
} else {
  writeFileSync(file, after);
  console.log(version, list.length, "files");
}
