// Selecting several ICYOAs in the library and doing something with all of them.
import * as catalog from "./catalog.js";
import { assign } from "./categories.js";
import * as downloads from "./download.js";
import { makeBackup } from "./files.js";
import * as library from "./library.js";
import { ask, bytes, h, icon, iconButton, openOver, saveFile, sheet, toast } from "./ui.js";

export let chosen; // undefined while nothing is being selected
let redraw;
let shown;
let bar;
let stop;

export const isOn = () => Boolean(chosen);

export function start({ list, draw, first }) {
  if (chosen) return;
  chosen = new Set(first ? [first.id] : []);
  redraw = draw;
  shown = list;
  bar = h("div", { className: "selectbar", role: "toolbar", ariaLabel: "Selected ICYOAs" });
  stop = openOver(bar, () => {
    chosen = undefined;
    document.body.classList.remove("selecting");
    redraw();
  });
  document.body.classList.add("selecting");
  fill();
  redraw();
}

export function toggle(game) {
  if (!chosen.delete(game.id)) chosen.add(game.id);
  fill();
  redraw();
}

const games = () => [...chosen].map((id) => library.games.get(id)).filter(Boolean);
const done = () => stop?.();

function fill() {
  const count = games().length;
  const visible = shown().map(({ id }) => id);
  const all = visible.length > 0 && visible.every((id) => chosen.has(id));
  const action = (name, label, onclick) => h("button", { disabled: count === 0, onclick }, icon(name), label);
  bar.replaceChildren(
    h(
      "div",
      { className: "row" },
      iconButton("close", "Stop selecting", done),
      h("p", { className: "grow" }, count === 0 ? "Tap to select" : `${count} selected`),
      h("button", { className: "chip", onclick: () => (visible.forEach((id) => (all ? chosen.delete(id) : chosen.add(id))), fill(), redraw()) }, all ? "Select none" : "Select all"),
      h("button", { className: "chip", onclick: () => (visible.forEach((id) => chosen.delete(id) || chosen.add(id)), fill(), redraw()) }, "Invert"),
    ),
    h(
      "div",
      { className: "actions" },
      action("download", "Download", download),
      action("check", "Mark", mark),
      action("folder", "Categories", () => assign(games(), () => fill())),
      action("more", "More", more),
    ),
  );
}

async function saveAll(patch, text) {
  const list = games();
  for (const game of list) await library.save(game, patch);
  toast(`${text}: ${list.length}`);
  done();
}

async function download() {
  const list = games().filter((game) => game.url || game.pages?.length);
  const wanted = list.filter((game) => !library.isReady(game) || game.update);
  if (wanted.length === 0) return toast(list.length ? "These are downloaded already" : "These have no link to download from");
  navigator.storage?.persist?.().catch(() => {});
  for (const game of wanted) await downloads.enqueue(game, { update: Boolean(game.update) });
  toast(`Downloading ${wanted.length}`);
  return done();
}

function mark() {
  const choose = (close, patch, text) => () => (close(), saveAll(patch, text));
  sheet(`Mark ${games().length}`, (close) => [
    h(
      "div",
      { className: "list" },
      [["plan", "Want to play"], ["playing", "Playing"], ["done", "Finished"]].map(([status, name]) => h("button", { className: "item", onclick: choose(close, { status }, name) }, name)),
    ),
    h(
      "div",
      { className: "list" },
      h("button", { className: "item", onclick: choose(close, { favourite: true }, "Added to favourites") }, "Add to favourites"),
      h("button", { className: "item", onclick: choose(close, { favourite: false }, "Removed from favourites") }, "Remove from favourites"),
    ),
    h("h3", {}, "Your rating"),
    h("div", { className: "chips" }, [0, 1, 2, 3, 4, 5].map((stars) => h("button", { className: "chip", onclick: choose(close, { stars }, "Rated") }, stars ? "★".repeat(stars) : "None"))),
  ]);
}

function more() {
  const list = games();
  const kept = list.filter((game) => library.isReady(game) && !game.fromFile);
  const size = kept.reduce((sum, game) => sum + (game.dl?.bytes ?? 0), 0);
  sheet(`${list.length} selected`, (close) => [
    h(
      "div",
      { className: "list" },
      h("button", { className: "item", onclick: async () => {
        close();
        toast("Checking for updates");
        try {
          await catalog.refresh();
          const found = await downloads.checkUpdates(catalog, { games: list });
          toast(found ? `${found} ${found === 1 ? "update" : "updates"} found` : "Everything is up to date");
        } catch {
          toast(navigator.onLine ? "The catalogues can't be reached right now" : "You're offline");
        }
      } }, "Check for updates"),
      h("button", { className: "item", onclick: async () => {
        close();
        const again = list.filter((game) => library.isReady(game) && game.url);
        for (const game of again) await downloads.enqueue(game, { update: true });
        toast(`Downloading ${again.length}`);
        done();
      } }, "Download again"),
      h("button", { className: "item", onclick: () => backup(list, close) }, "Back up these, with downloads"),
      h("button", { className: "item", onclick: () => {
        close();
        for (const game of list) if (["queued", "active", "waiting"].includes(game.dl?.state)) downloads.cancel(game);
      } }, "Cancel their downloads"),
    ),
    h(
      "div",
      { className: "list" },
      kept.length > 0 && h("button", { className: "item", style: "color:var(--bad)", onclick: async () => {
        if (!(await ask(`Remove ${kept.length} ${kept.length === 1 ? "download" : "downloads"}?`, `This frees about ${bytes(size)}. Builds and notes stay.`, "Remove"))) return;
        close();
        for (const game of kept) await library.removeDownload(game);
        done();
      } }, "Remove downloads"),
      h("button", { className: "item", style: "color:var(--bad)", onclick: async () => {
        if (!(await ask(`Delete ${list.length} from your library?`, "Their downloads, notes and unsaved picks go too. Saved builds stay in Builds.", "Delete"))) return;
        close();
        for (const game of list) {
          await downloads.cancel(game);
          await library.remove(game);
        }
        done();
      } }, "Delete from library"),
    ),
  ]);
}

async function backup(list, close) {
  close();
  toast("Making the backup");
  try {
    const blob = await makeBackup({ downloads: true, settings: {}, only: new Set(list.map(({ id }) => id)) });
    const name = `icyoa-${list.length}-${new Date().toISOString().slice(0, 10)}.zip`;
    sheet("Backup ready", (closeThis) => [h("p", {}, `${name}, ${bytes(blob.size)}`), h("button", { className: "button main", onclick: () => (closeThis(), saveFile(blob, name)) }, "Save it")]);
  } catch (error) {
    toast(error.message);
  }
}
