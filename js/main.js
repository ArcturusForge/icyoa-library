import * as buildshelf from "./buildshelf.js";
import * as catalog from "./catalog.js";
import * as categories from "./categories.js";
import * as db from "./db.js";
import * as downloads from "./download.js";
import { attachFile, importFiles, makeBackup } from "./files.js";
import * as library from "./library.js";
import { canRead, isOpen, setRelay, tryRelay } from "./net.js";
import { buildsSheet, play, readPages } from "./player.js";
import * as selecting from "./selecting.js";
import { ago, ask, bytes, copy, h, icon, iconButton, keepImages, keyed, saveFile, sheet, toast } from "./ui.js";

const view = document.getElementById("view");
const settings = {
  rating: "sfw", adult: false, blur: true, relay: "", librarySort: "opened", libraryShow: "all", shelf: "all", categories: [], buildSort: "new",
  kind: "interactive", sort: "new", tab: "library", hinted: false, hideOwned: false, source: "all", savable: false,
};
const browse = { text: "", tags: {}, length: "", shown: 40 };
const shelf = { text: "" };

async function set(patch) {
  Object.assign(settings, patch);
  await db.setValue("settings", settings);
}

const ratingOf = () => (settings.adult ? settings.rating : "sfw");
const openOnline = (url) => window.open(url, "_blank", "noopener");

// Parts that several screens use
function cover(thing, source, extra) {
  const picture =
    source && h("img", { src: source, alt: "", loading: "lazy", decoding: "async", referrerPolicy: "no-referrer", onerror: (e) => e.target.remove() });
  return h(
    "div",
    { className: `cover ${settings.blur && thing.rating !== "SFW" ? "blur" : ""}` },
    h("span", { className: "letter" }, (thing.title.match(/[\p{L}\p{N}]/u)?.[0] ?? "?").toUpperCase()),
    picture,
    extra,
  );
}

function percent(game) {
  const { done = 0, total = 0, share } = downloads.progress.get(game.id) ?? {};
  if (share !== undefined) return share * 100;
  return total > 0 ? (done / total) * 100 : 3;
}

function stateText(game) {
  const { state, error, bytes: size, missing, files } = game.dl ?? {};
  if (state === "queued") return "In line";
  if (state === "active") {
    const now = downloads.progress.get(game.id);
    return now?.total ? `${now.done} of ${now.total} files, ${bytes(now.bytes ?? 0)}` : (now?.text ?? "Starting");
  }
  if (state === "waiting") return "Goes on when you're online";
  if (state === "error") return error;
  if (state === "partial") return `${bytes(size)}, ${missing.length} of ${files + missing.length} files missing`;
  if (state === "done") return `${bytes(size)} on this device`;
  return "Not downloaded";
}

// Progress changes many times a second, so it is written into what is on the screen already
function showProgress(root, game) {
  for (const element of root.querySelectorAll(`[data-text="${game.id}"]`)) element.textContent = stateText(game);
  for (const element of root.querySelectorAll(`[data-bar="${game.id}"]`)) element.style.width = `${percent(game)}%`;
}
const stateLine = (game) => h("p", { className: "sub", "data-text": game.id }, stateText(game));
const progressBar = (game) => h("div", { className: "load" }, h("i", { "data-bar": game.id, style: `width:${percent(game)}%` }));

const tileLook = (game) =>
  JSON.stringify([
    game.title, game.author, game.favourite, game.rating, settings.blur, library.coverOf(game), game.update, library.isReady(game),
    game.dl?.state, selecting.chosen ? selecting.chosen.has(game.id) : undefined,
  ]);

// Holding a tile starts selecting
function holdable(tile, onhold) {
  let timer;
  let held = false;
  let from;
  const cancel = () => clearTimeout(timer);
  tile.addEventListener("pointerdown", (e) => {
    held = false;
    from = e;
    cancel();
    timer = setTimeout(() => {
      held = true;
      onhold();
    }, 480);
  });
  tile.addEventListener("pointermove", (e) => Math.hypot(e.clientX - from?.clientX, e.clientY - from?.clientY) > 9 && cancel());
  for (const name of ["pointerup", "pointercancel", "pointerleave"]) tile.addEventListener(name, cancel);
  tile.addEventListener("contextmenu", (e) => e.preventDefault());
  tile.addEventListener("click", (e) => held && (e.stopImmediatePropagation(), (held = false)), { capture: true });
  return tile;
}

function gameTile(game) {
  const { state } = game.dl ?? {};
  const on = selecting.isOn();
  const tile = h(
    "button",
    {
      className: `tile ${on && selecting.chosen.has(game.id) ? "chosen" : ""}`,
      "aria-pressed": on ? String(selecting.chosen.has(game.id)) : undefined,
      onclick: () => (selecting.isOn() ? selecting.toggle(game) : showGame(game)),
    },
    cover(game, library.coverOf(game), [
      h(
        "div",
        { className: "mark" },
        game.update && h("span", { className: "new" }, "Update"),
        library.isReady(game) && h("span", { className: "ok" }, "Offline"),
        state === "error" && h("span", {}, "Failed"),
        ["queued", "waiting"].includes(state) && h("span", {}, state === "queued" ? "In line" : "Waiting"),
      ),
      state === "active" && progressBar(game),
      on && h("div", { className: "tick" }, selecting.chosen.has(game.id) && icon("check")),
    ]),
    h("h2", {}, game.favourite && "♥ ", game.title),
    h("p", { className: "sub" }, game.author || " "),
  );
  return holdable(tile, () => !selecting.isOn() && selectGames(game));
}

const selectGames = (first) => selecting.start({ list: shelfList, first, draw: () => settings.tab === "library" && screen.update() });

const eye = () =>
  categories.hasHidden() &&
  iconButton(categories.showHidden ? "eye" : "hidden", categories.showHidden ? "Hide the hidden categories" : "Show the hidden categories", () => {
    categories.toggleHidden();
    draw();
  }, { className: `icon ${categories.showHidden ? "on" : ""}` });

function start(game) {
  if (game.kind === "images") return readPages(game);
  return play(game);
}

async function download(game, options) {
  askToKeep();
  await downloads.enqueue(game, options);
}

// Without this the system may clear what was downloaded when space runs low
let asked = false;
async function askToKeep() {
  if (asked) return;
  asked = true;
  await navigator.storage?.persist?.().catch(() => false);
}

// Library
const STATUS = { plan: "Want to play", playing: "Playing", done: "Finished" };
const SHELF_SORTS = {
  opened: ["Last played", (a, b) => (b.opened || b.added) - (a.opened || a.added)],
  added: ["Last added", (a, b) => b.added - a.added],
  title: ["Title", (a, b) => a.title.localeCompare(b.title)],
  stars: ["Your rating", (a, b) => b.stars - a.stars || a.title.localeCompare(b.title)],
};
const SHOWS = {
  all: ["Any status", () => true],
  offline: ["Offline", library.isReady],
  playing: ["Playing", (g) => g.status === "playing"],
  plan: ["Want to play", (g) => g.status === "plan"],
  done: ["Finished", (g) => g.status === "done"],
  favourite: ["Favourites", (g) => g.favourite],
  update: ["Updates", (g) => g.update],
};

// What the chosen category holds
function shelfGames() {
  const { shelf: place } = settings;
  return [...library.games.values()]
    .filter(categories.isVisible)
    .filter((g) => place === "all" || (place === "none" ? categories.hasNone(g) : g.categories?.includes(place)));
}

function shelfList() {
  const words = shelf.text.toLowerCase().split(/\s+/).filter(Boolean);
  return shelfGames()
    .filter(SHOWS[settings.libraryShow][1])
    .filter((g) => {
      const text = `${g.title} ${g.author} ${g.tags.join(" ")} ${g.notes}`.toLowerCase();
      return words.every((word) => text.includes(word));
    })
    .sort(SHELF_SORTS[settings.librarySort][1]);
}

const installed = () => matchMedia("(display-mode: standalone)").matches || navigator.standalone === true;

function libraryScreen() {
  const grid = h("div", { className: "grid" });
  const fill = () => {
    const list = shelfList();
    keyed(grid, list, tileLook, gameTile);
    for (const game of list) if (game.dl?.state === "active") showProgress(grid, game);
    empty.hidden = list.length > 0;
  };
  const shelves = categories.categories().filter(({ hidden }) => !hidden || categories.showHidden);
  if (settings.shelf !== "all" && settings.shelf !== "none" && !shelves.some(({ id }) => id === settings.shelf)) settings.shelf = "all";
  const shelfChip = (id, name) => h("button", { className: `chip ${settings.shelf === id ? "on" : ""}`, onclick: async () => (await set({ shelf: id }), draw()) }, name);
  const none = library.games.size === 0;
  const empty = h(
    "div",
    { className: "empty", hidden: true },
    h("h2", {}, none ? "Nothing here yet" : "No matches"),
    h("p", {}, none ? "Find something to play, or add a link or file with the plus button." : "Try another search or filter."),
    none && h("button", { className: "button main", onclick: () => go("browse") }, "Browse ICYOAs"),
  );
  const screen = [
    h(
      "div",
      { className: "head" },
      h("h1", {}, "Library"),
      !none && iconButton("dice", "Pick one for me", () => {
        const list = shelfList();
        if (list.length > 0) showGame(list[Math.floor(Math.random() * list.length)]);
      }),
      eye(),
      !none && iconButton("select", "Select several", () => selectGames()),
      iconButton("plus", "Add an ICYOA", addSheet),
    ),
    !installed() && !settings.hinted && /iP(hone|ad|od)/.test(navigator.userAgent) &&
      h(
        "div",
        { className: "notice" },
        h("p", {}, "Put this on your Home Screen before you add anything: tap Share, then Add to Home Screen. The app there has its own library, separate from Safari."),
        h("button", { className: "chip", style: "justify-self:start", onclick: async () => (await set({ hinted: true }), draw()) }, "Got it"),
      ),
    !none && h("input", { className: "field", type: "search", placeholder: "Search your library", ariaLabel: "Search your library", value: shelf.text, oninput: (e) => ((shelf.text = e.target.value), fill()) }),
    !none && categories.categories().length > 0 &&
      h(
        "div",
        { className: "bar shelves" },
        shelfChip("all", "All"),
        shelves.map(({ id, name }) => shelfChip(id, name)),
        [...library.games.values()].some((g) => categories.isVisible(g) && categories.hasNone(g)) && shelfChip("none", "Uncategorised"),
        h("button", { className: "chip", onclick: () => categories.manage(draw) }, "Edit"),
      ),
    !none &&
      h(
        "div",
        { className: "bar" },
        categories.categories().length === 0 && h("button", { className: "chip", onclick: () => categories.manage(draw) }, "+ Categories"),
        Object.entries(SHOWS)
          .filter(([id, [, test]]) => id === "all" || id === settings.libraryShow || shelfGames().some(test))
          .map(([id, [name]]) => h("button", { className: `chip ${settings.libraryShow === id ? "on" : ""}`, onclick: async () => (await set({ libraryShow: id }), draw()) }, name)),
        select(Object.entries(SHELF_SORTS).map(([id, [name]]) => [id, name]), settings.librarySort, "Sort by", async (v) => (await set({ librarySort: v }), draw())),
      ),
    grid,
    empty,
  ];
  fill();
  return { screen, update: fill };
}

const select = (options, value, label, onpick) =>
  h(
    "select",
    { className: "chip", ariaLabel: label, onchange: (e) => onpick(e.target.value) },
    options.map(([id, name]) => h("option", { value: id, selected: id === value }, name)),
  );

// Browse
const canSave = (item) => item.source === "cafe" || Boolean(item.copy) || (item.icc && isOpen(item.url));
const mightSave = (item) => canSave(item) || (item.icc && canRead(item.url));
const LENGTHS = ["1min", "5min", "15min", "30min", "60+min"];

function itemTile(item) {
  const game = library.fromCatalog(item);
  return h(
    "button",
    { className: "tile", onclick: () => showItem(item) },
    cover(item, item.image && catalog.fileUrl(item, item.image), h("div", { className: "mark" }, game
      ? h("span", { className: "ok" }, library.isReady(game) ? "Offline" : "In library")
      : !mightSave(item) && h("span", {}, item.icc ? "By hand" : "Online only"))),
    h("h2", {}, item.title),
    h("p", { className: "sub" }, [item.source === "cafe" && `♥ ${item.likes}`, item.author].filter(Boolean).join(" · ")),
  );
}

let refreshError = "";
async function refreshCatalog(loud) {
  refreshError = "";
  try {
    const missing = await catalog.refresh();
    if (missing.length > 0) toast(`Couldn't reach ${missing[0]}`);
    else if (loud) toast("Catalogue updated");
  } catch (error) {
    console.warn(error);
    refreshError = navigator.onLine ? "The catalogues can't be reached right now." : "You're offline.";
    if (loud || catalog.items.length === 0) toast(refreshError);
  }
  if (settings.tab === "browse") draw();
}

function browseScreen() {
  const grid = h("div", { className: "grid" });
  const count = h("p", { className: "sub", style: "margin:0 0 12px" });
  const end = h("div", { style: "height:1px" });
  const fill = () => {
    const hidden = settings.hideOwned ? new Set([...library.games.values()].map((g) => g.cafe)) : undefined;
    const list = catalog.search({ ...browse, source: settings.source, only: settings.savable && canSave, kind: settings.kind, rating: ratingOf(), sort: settings.sort, hidden });
    grid.replaceChildren(...list.slice(0, browse.shown).map(itemTile));
    count.textContent = catalog.items.length === 0 ? "" : `${list.length} found`;
    more.list = list;
  };
  const more = { list: [] };
  const observer = new IntersectionObserver(
    ([entry]) => {
      if (!entry.isIntersecting || browse.shown >= more.list.length) return;
      grid.append(...more.list.slice(browse.shown, browse.shown + 40).map(itemTile));
      browse.shown += 40;
      observer.unobserve(end);
      observer.observe(end);
    },
    { root: view, rootMargin: "900px" },
  );
  observer.observe(end);
  const again = () => ((browse.shown = 40), draw());
  const active = Object.keys(browse.tags).length;
  const screen = [
    h(
      "div",
      { className: "head" },
      h("h1", {}, "Browse"),
      iconButton("refresh", "Refresh the catalogue", () => (toast("Updating the catalogue"), refreshCatalog(true))),
      iconButton("plus", "Add an ICYOA", addSheet),
    ),
    h("input", { className: "field", type: "search", placeholder: "Title, author or tag", ariaLabel: "Search the catalogue", value: browse.text, oninput: (e) => ((browse.text = e.target.value), (browse.shown = 40), fill()) }),
    h(
      "div",
      { className: "bar" },
      h("button", { className: `chip ${active ? "on" : ""}`, onclick: () => tagSheet(again) }, active ? `Tags (${active})` : "Tags"),
      select([["all", "All sources"], ["cafe", "cyoa.cafe"], ["index", "Neocities and more"]], settings.source, "Source", async (v) => (await set({ source: v }), again())),
      h("button", { className: `chip ${settings.savable ? "on" : ""}`, onclick: async () => (await set({ savable: !settings.savable }), again()) }, "Downloadable"),
      select([["interactive", "Interactive"], ["images", "Image CYOAs"], ["all", "All types"]], settings.kind, "Type", async (v) => (await set({ kind: v }), again())),
      select([["new", "Newest"], ["updated", "Updated"], ["likes", "Most liked"], ["title", "Title"], ["random", "Random"]], settings.sort, "Sort by", async (v) => {
        if (v === "random") catalog.shuffle();
        await set({ sort: v });
        again();
      }),
      select([["", "Any length"], ...LENGTHS.map((l) => [l, l.replace("min", " min")])], browse.length, "Length", (v) => ((browse.length = v), again())),
      settings.adult && select([["sfw", "SFW"], ["all", "All ratings"], ["adult", "18+ only"]], settings.rating, "Rating", async (v) => (await set({ rating: v }), again())),
      h("button", { className: `chip ${settings.hideOwned ? "on" : ""}`, onclick: async () => (await set({ hideOwned: !settings.hideOwned }), again()) }, "Hide what I have"),
    ),
    catalog.items.length === 0 &&
      h(
        "div",
        { className: "empty" },
        h("h2", {}, refreshError ? "The catalogue didn't load" : "Getting the catalogue"),
        h("p", {}, refreshError || "This takes a moment the first time. After that it also works offline."),
        refreshError && h("button", { className: "button main", onclick: () => ((refreshError = ""), draw(), refreshCatalog()) }, "Try again"),
      ),
    count,
    grid,
    end,
    catalog.items.length > 0 && h("p", { className: "sub", style: "margin-top:20px" }, `From cyoa.cafe and the Interactive CYOA index, updated ${ago(catalog.loadedAt)}`),
  ];
  fill();
  return { screen, update: () => {}, leave: () => observer.disconnect() };
}

function tagSheet(done) {
  let text = "";
  const counts = catalog.tagCounts(ratingOf());
  sheet(
    "Tags",
    (close, draw) => {
      const box = h("div", { className: "chips" });
      const fill = () => {
        const chosen = Object.keys(browse.tags);
        const found = counts.filter(([tag]) => !chosen.includes(tag) && tag.toLowerCase().includes(text.toLowerCase())).slice(0, 90);
        box.replaceChildren(
          ...[...chosen.map((tag) => [tag]), ...found].map(([tag, count]) =>
            h(
              "button",
              {
                className: `chip ${browse.tags[tag] === true ? "on" : browse.tags[tag] === false ? "no" : ""}`,
                onclick: () => {
                  if (browse.tags[tag] === undefined) browse.tags[tag] = true;
                  else if (browse.tags[tag]) browse.tags[tag] = false;
                  else delete browse.tags[tag];
                  fill();
                },
              },
              count ? `${tag} ${count}` : tag,
            ),
          ),
        );
      };
      fill();
      return [
        h("p", { className: "sub" }, "Tap once to include, twice to leave out."),
        h("input", { className: "field", type: "search", placeholder: "Find a tag", ariaLabel: "Find a tag", value: text, oninput: (e) => ((text = e.target.value), fill()) }),
        box,
        h(
          "div",
          { className: "row" },
          h("button", { className: "button", onclick: () => ((browse.tags = {}), draw()) }, "Clear"),
          h("button", { className: "button main", onclick: () => close() }, "Show results"),
        ),
      ];
    },
    done,
  );
}

function about(text) {
  if (!text) return undefined;
  const p = h("p", { className: "about short" }, text);
  p.addEventListener("click", () => p.classList.toggle("short"));
  return p;
}

function tagChips(tags, close) {
  return h(
    "div",
    { className: "chips" },
    tags.slice(0, 30).map((tag) =>
      h("button", { className: "chip", onclick: () => {
        close();
        Object.assign(browse, { tags: { [tag]: true }, text: "", shown: 40 });
        go("browse");
      } }, tag),
    ),
  );
}

const day = (date) => new Date(date).toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" });
const copyText = (date, changed) =>
  !date ? "Downloads a saved copy" : `Downloads a copy from ${day(date)}${changed?.slice(0, 10) > date ? `. The one online is from ${day(changed)}` : ""}`;

// One entry of the catalogue
function showItem(item) {
  const owned = library.fromCatalog(item);
  if (owned) return showGame(owned);
  const like = catalog.similar(item, ratingOf());
  return sheet(item.title, (close) => [
    h(
      "div",
      { className: "detail" },
      cover(item, item.image && catalog.fileUrl(item, item.image)),
      h(
        "div",
        {},
        h("p", {}, item.author || "Unknown author"),
        h("p", { className: "sub" }, [item.rating, item.source === "cafe" && `♥ ${item.likes}`, item.released.slice(0, 4)].filter(Boolean).join(" · ")),
        h("p", { className: "sub" }, item.kind === "images" ? `${item.pages.length} pages` : "Interactive"),
        item.copy && !isOpen(item.url) && h("p", { className: "sub" }, copyText(item.copy.date, item.changed)),
      ),
    ),
    h(
      "div",
      { className: "row" },
      mightSave(item) && h("button", { className: `button ${canSave(item) ? "main" : ""}`, onclick: async () => {
        const game = await library.addFromCatalog(item);
        await download(game);
        close();
        showGame(game);
      } }, icon("download"), "Download"),
      !mightSave(item) && item.icc && h("button", { className: "button main", onclick: async () => {
        const game = await library.addFromCatalog(item);
        close();
        showGame(game);
        sheet("Download by hand", (closeGuide) => byHand(game, closeGuide));
      } }, icon("download"), "Get by hand"),
      h("button", { className: "button", onclick: async () => {
        await library.addFromCatalog(item);
        toast("Added to your library");
        close();
      } }, icon("plus"), "Library"),
    ),
    about(item.about),
    tagChips(item.tags, close),
    mightSave(item) && !canSave(item) && h("p", { className: "sub" }, "This one is on a site of its own, which may not allow downloads."),
    !mightSave(item) && h("p", { className: "sub" }, item.icc ? "This site doesn't let apps download, and there is no saved copy. You can hand over its file yourself, which takes a few taps." : "This one is custom made, so it can only be played online."),
    h("button", { className: `button ${canSave(item) || (item.icc && !mightSave(item)) ? "" : "main"}`, onclick: () => openOnline(item.kind === "images" ? catalog.pageUrl(item) : item.url || catalog.pageUrl(item)) }, "Play online"),
    (item.source === "cafe" || item.post) && h("button", { className: "button", onclick: () => openOnline(catalog.pageUrl(item)) }, item.source === "cafe" ? "Comments on cyoa.cafe" : "Original post"),
    like.length > 0 && h("h3", {}, "Similar"),
    like.length > 0 && h("div", { className: "strip" }, like.map(itemTile)),
  ]);
}

// One ICYOA of the library
function showGame(game) {
  let stop;
  const page = sheet(
    game.title,
    (close, draw) => {
      const { state, missing = [], blocked } = game.dl ?? {};
      const busy = ["queued", "active", "waiting"].includes(state);
      const ready = library.isReady(game);
      return [
        h(
          "div",
          { className: "detail" },
          cover(game, library.coverOf(game)),
          h(
            "div",
            {},
            h("p", {}, game.author || "Unknown author"),
            h("p", { className: "sub" }, game.opened ? `Played ${ago(game.opened)}` : "Not played yet"),
            stateLine(game),
            ready && game.dl.copyFrom && h("p", { className: "sub" }, `Saved copy from ${day(game.dl.copyFrom)}`),
            h(
              "div",
              { className: "stars", role: "group", ariaLabel: "Your rating", style: "margin-left:-7px" },
              [1, 2, 3, 4, 5].map((n) => h("button", { className: n <= game.stars ? "on" : "", ariaLabel: `${n} of 5`, onclick: () => library.save(game, { stars: game.stars === n ? 0 : n }) }, "★")),
            ),
          ),
        ),
        state === "active" && h("div", { className: "flat" }, progressBar(game)),
        h(
          "div",
          { className: "row" },
          ready
            ? h("button", { className: "button main", onclick: () => (close(), start(game)) }, "Play")
            : game.url || game.pages?.length
              ? !busy && h("button", { className: "button main", onclick: () => download(game) }, icon("download"), state === "error" ? "Try again" : "Download")
              : h("p", { className: "sub" }, "The file of this ICYOA is gone. Import it again to play."),
          busy && h("button", { className: "button", onclick: () => downloads.cancel(game) }, "Cancel download"),
          iconButton("heart", game.favourite ? "Remove from favourites" : "Add to favourites", () => library.save(game, { favourite: !game.favourite }), { filled: game.favourite, className: `icon ${game.favourite ? "on" : ""}` }),
        ),
        ready && game.update && !busy && h("button", { className: "button main", onclick: () => download(game, { update: true }) }, "Download the update"),
        blocked && state === "error" && blockedHelp(game),
        state === "partial" && !busy &&
          h(
            "div",
            { className: "notice" },
            h("p", {}, missing.length === 1 ? "1 file is missing. It may be gone from the site, or need a connection to show." : `${missing.length} files are missing. They may be gone from the site, or need a connection to show.`),
            h("button", { className: "chip", style: "justify-self:start", onclick: () => download(game, { update: true }) }, "Try them again"),
          ),
        game.kind !== "images" && h("button", { className: "button", onclick: () => buildsSheet(game) }, icon("builds"), "Builds"),
        game.url && h("button", { className: "button", onclick: () => openOnline(game.url) }, "Play online"),
        h("div", { className: "chips" }, Object.entries(STATUS).map(([id, name]) => h("button", { className: `chip ${game.status === id ? "on" : ""}`, onclick: () => library.save(game, { status: id }) }, name))),
        h("button", { className: "button", onclick: () => categories.assign([game]) }, icon("folder"), categories.categories().filter(({ id }) => game.categories?.includes(id)).map(({ name }) => name).join(", ") || "Add to a category"),
        h("textarea", { className: "field", placeholder: "Notes", ariaLabel: "Notes", value: game.notes, onchange: (e) => db.put("games", Object.assign(game, { notes: e.target.value })) }),
        about(game.about),
        game.tags.length > 0 && tagChips(game.tags, close),
        h(
          "div",
          { className: "list" },
          h("button", { className: "item", onclick: () => editSheet(game) }, "Edit details"),
          ready && game.url && !busy && h("button", { className: "item", onclick: () => download(game, { update: true }) }, "Download again"),
          ready && !game.fromFile && h("button", { className: "item", onclick: async () => (await ask("Remove the download?", "Your builds and notes stay. You can download it again later.", "Remove")) && library.removeDownload(game) }, "Remove download"),
          h("button", { className: "item", style: "color:var(--bad)", onclick: async () => {
            if (!(await ask("Delete from your library?", "Its download, notes and unsaved picks go too. Saved builds stay in Builds.", "Delete"))) return;
            await downloads.cancel(game);
            await library.remove(game);
            close();
          } }, "Delete from library"),
        ),
      ];
    },
    () => stop(),
  );
  let look = JSON.stringify(game);
  stop = library.onChange(({ detail }) => {
    if (detail !== game.id || !library.games.has(game.id)) return;
    const now = JSON.stringify(game);
    // Typing in the notes shouldn't be interrupted by a download
    if (now === look || document.activeElement?.tagName === "TEXTAREA") return showProgress(page.body, game);
    look = now;
    page.draw();
  });
}

// The file that holds a whole ICYOA, for most of them
function projectAddress(game) {
  const url = new URL(game.url);
  url.hash = url.search = "";
  if (/\.json$/i.test(url.pathname)) return url.href;
  if (!url.pathname.endsWith("/") && !/\.\w+$/.test(url.pathname)) url.pathname += "/";
  return new URL("project.json", url).href;
}

const byHand = (game, done) => [
  h("p", {}, "This site only shows its files to people, not to apps. So open the file yourself and hand it over. The pictures are then fetched for you."),
  h("ol", { className: "steps" },
    h("li", {}, h("a", { className: "chip on", href: projectAddress(game), target: "_blank", rel: "noopener" }, "Open project.json"), h("p", { className: "sub" }, "A page full of text opens. Big ones take a moment.")),
    h("li", {}, h("p", {}, "Tap Share, then Save to Files"), h("p", { className: "sub" }, "Or hold the button above and choose Download Linked File, if your device offers that.")),
    h("li", {}, h("button", { className: "chip on", onclick: () => pickFiles(game, done) }, "Choose the saved file")),
  ),
  h("p", { className: "sub" }, "Page not found? Then this one keeps its project somewhere else, and only a relay can get it."),
  h("button", { className: "chip", style: "justify-self:start", onclick: relaySheet }, "Set up a relay, so this goes by itself"),
];

const blockedHelp = (game) => h("div", { className: "notice" }, ...byHand(game));

function editSheet(game) {
  sheet("Edit details", (close) => {
    const title = h("input", { className: "field", value: game.title });
    const author = h("input", { className: "field", value: game.author });
    const url = h("input", { className: "field", type: "url", value: game.url });
    const tags = h("input", { className: "field", value: game.tags.join(", ") });
    const adult = h("input", { type: "checkbox", className: "switch", checked: game.rating !== "SFW" });
    const picture = h("input", { type: "file", accept: "image/*", hidden: true, onchange: async (e) => {
      if (e.target.files[0]) await library.keepCover(game, e.target.files[0]);
      toast("Cover changed");
    } });
    const label = (text, input) => h("label", {}, h("h3", {}, text), input);
    return [
      label("Title", title), label("Author", author), label("Link", url), label("Tags, with commas between", tags),
      h("label", { className: "row" }, h("span", { className: "grow" }, "18+"), adult),
      picture,
      h("button", { className: "button", onclick: () => picture.click() }, "Choose a cover"),
      h("button", { className: "button main", onclick: async () => {
        await library.save(game, {
          title: title.value.trim() || game.title,
          author: author.value.trim(),
          url: url.value.trim(),
          tags: tags.value.split(",").map((t) => t.trim()).filter(Boolean),
          rating: adult.checked ? (game.rating === "SFW" ? "NSFW" : game.rating) : "SFW",
        });
        close();
      } }, "Save"),
    ];
  });
}

// Adding by link or file
function pickFiles(game, done) {
  const input = h("input", { type: "file", multiple: !game, hidden: true, onchange: async () => {
    input.remove();
    if (input.files.length === 0) return;
    askToKeep();
    toast("Importing");
    try {
      if (game && !/\.zip$/i.test(input.files[0].name)) {
        await attachFile(game, input.files[0]);
        done?.();
        return toast("Ready to play");
      }
      const { added, failed } = await importFiles(input.files);
      await loadSettings();
      for (const text of failed) toast(text);
      if (added.length > 0) toast(added.length === 1 ? `Added ${added[0].title}` : `Added ${added.length} ICYOAs`);
      else if (failed.length === 0) toast("Backup restored");
    } catch (error) {
      console.warn(error);
      toast(error?.name === "QuotaExceededError" ? "Your device has no space left for this" : error.message);
    }
    draw();
  } });
  document.body.append(input);
  input.click();
}

async function addLink(text) {
  let url;
  try {
    url = new URL(/^https?:\/\//i.test(text) ? text : `https://${text}`);
    if (!url.hostname.includes(".")) throw new Error();
  } catch {
    return toast("That isn't a link");
  }
  if (/^(www\.)?cyoa\.cafe$/.test(url.hostname)) {
    const name = decodeURIComponent(url.pathname.split("/").filter(Boolean).at(-1) ?? "");
    if (catalog.items.length === 0) await refreshCatalog();
    const item = catalog.items.find(({ id, slug }) => id === name || (slug && slug === name));
    return item ? showItem(item) : toast("That one isn't in the catalogue");
  }
  const same = (a) => a && a.replace(/(index\.html)?[?#].*|index\.html$|\/$/g, "").toLowerCase();
  const item = catalog.items.find((i) => i.url && (same(i.url) === same(url.href) || same(i.original) === same(url.href)));
  if (item) return showItem(item);
  const mine = [...library.games.values()].find((g) => same(g.url) === same(url.href));
  if (mine) return showGame(mine);
  const last = url.pathname.split("/").filter((part) => part && !/\.\w+$/.test(part)).at(-1);
  const title = decodeURIComponent(last ?? url.hostname.split(".")[0]).replace(/[-_]+/g, " ");
  const game = await library.create({ title, url: url.href, author: /neocities|github\.io|itch\.io/.test(url.hostname) ? url.hostname.split(".")[0] : "" });
  await download(game);
  return showGame(game);
}

function addSheet() {
  sheet("Add an ICYOA", (close) => {
    const link = h("input", { className: "field", type: "url", placeholder: "https://", ariaLabel: "Link", autocapitalize: "off", autocomplete: "off" });
    return [
      h("h3", {}, "Link"),
      h("form", { className: "row", noValidate: true, onsubmit: (e) => {
        e.preventDefault();
        if (!link.value.trim()) return;
        close();
        addLink(link.value.trim());
      } }, link, h("button", { className: "button main", style: "flex:none" }, "Add")),
      h("h3", {}, "File"),
      h("p", { className: "sub" }, "A project.json, a zip with an ICYOA, the pictures of an image CYOA, or a backup of this app."),
      h("button", { className: "button", onclick: () => (close(), pickFiles()) }, "Choose files"),
    ];
  });
}

// Downloads
function downloadsScreen() {
  const body = h("div");
  const line = (game) => {
    const { state } = game.dl;
    return h(
      "div",
      { className: "item" },
      h("button", { className: "row grow", onclick: () => showGame(game) },
        cover(game, library.coverOf(game)),
        h("div", { className: "grow" }, h("p", {}, game.title), stateLine(game),
          state === "active" && progressBar(game)),
      ),
      ["queued", "active", "waiting"].includes(state) && iconButton("close", "Cancel", () => downloads.cancel(game)),
      state === "error" && iconButton("refresh", "Try again", () => download(game, { update: true })),
    );
  };
  let look;
  const fill = () => {
    const games = [...library.games.values()];
    const now = JSON.stringify(games.map((g) => [g.id, g.title, g.dl, library.coverOf(g), categories.isVisible(g)]));
    if (now === look) {
      for (const game of games) if (game.dl?.state === "active") showProgress(body, game);
      return;
    }
    look = now;
    const busy = games.filter((g) => ["active", "queued", "waiting"].includes(g.dl?.state)).sort((a, b) => (b.dl.state === "active") - (a.dl.state === "active"));
    const failed = games.filter((g) => g.dl?.state === "error");
    const kept = games.filter((g) => library.isReady(g) && categories.isVisible(g) && !busy.includes(g) && !failed.includes(g)).sort((a, b) => (b.dl.bytes ?? 0) - (a.dl.bytes ?? 0));
    const part = (title, list) => list.length > 0 && [h("h3", {}, title), h("div", { className: "list" }, list.map(line))];
    const parts = [
        part("Now", busy),
        part("Didn't work", failed),
        part(`On this device, ${bytes(kept.reduce((sum, g) => sum + (g.dl.bytes ?? 0), 0))}`, kept),
        busy.length > 0 && h("p", { className: "sub" }, "Keep the app open while it downloads. If you leave, it goes on when you come back."),
        games.every((g) => !g.dl?.state) && h("div", { className: "empty" }, h("h2", {}, "No downloads"), h("p", {}, "Downloaded ICYOAs work without a connection.")),
    ].flat(Infinity).filter(Boolean);
    keepImages(body, parts);
    body.replaceChildren(...parts);
  };
  fill();
  return { screen: [h("div", { className: "head" }, h("h1", {}, "Downloads"), eye()), body], update: fill };
}

// Settings
const SETUP = "https://deploy.workers.cloudflare.com/?url=https://github.com/ArcturusForge/icyoa-library/tree/main/relay";

async function relaySheet() {
  // Kept, so it's still the same after setting up the relay in another app
  const known = /[?&]key=([^&]+)/.exec(settings.relay)?.[1];
  if (known && known !== settings.relayKey) await set({ relayKey: decodeURIComponent(known) });
  if (!settings.relayKey) await set({ relayKey: [...crypto.getRandomValues(new Uint8Array(20))].map((n) => n.toString(36).padStart(2, "0")).join("") });
  sheet("Relay", (close) => {
    const input = h("input", { className: "field", type: "url", placeholder: "https://icyoa-relay.name.workers.dev", ariaLabel: "Relay address", value: settings.relay.replace(/[?&]key=.*$/, ""), autocapitalize: "off" });
    const save = h("button", { className: "button main", onclick: async () => {
      let value = input.value.trim();
      if (value) {
        try {
          const url = new URL(/^https?:\/\//i.test(value) ? value : `https://${value}`);
          if (url.protocol !== "https:") return toast("The address has to start with https://");
          if (!url.searchParams.get("key")) url.searchParams.set("key", settings.relayKey);
          value = url.href;
        } catch {
          return toast("That isn't an address");
        }
        save.disabled = true;
        const problem = await tryRelay(value);
        save.disabled = false;
        if (problem) return toast(problem);
      }
      await set({ relay: value });
      setRelay(value);
      toast(value ? "The relay works" : "Relay removed");
      close();
      return draw();
    } }, "Test and save");
    return [
      h("p", {}, "With a relay, ICYOAs on Neocities and other closed sites download by themselves. It is a tiny server of your own that fetches their files for this app."),
      h("p", { className: "sub" }, "It takes a few minutes, once. You need a free Cloudflare account and a GitHub account."),
      h("ol", { className: "steps" },
        h("li", {}, h("button", { className: "chip on", onclick: () => copy(settings.relayKey, "Key copied") }, "Copy your key"), h("p", { className: "sub" }, "It keeps others from using your relay.")),
        h("li", {}, h("a", { className: "chip on", href: SETUP, target: "_blank", rel: "noopener" }, "Set up on Cloudflare"), h("p", { className: "sub" }, "Paste the key where it asks for KEY, and leave the rest as it is.")),
        h("li", {}, h("p", {}, "Paste the address it gives you"), input),
      ),
      save,
    ];
  });
}

function settingsScreen() {
  const toggle = (title, text, value, onchange) =>
    h("label", { className: "item" }, h("div", { className: "grow" }, h("p", {}, title), text && h("p", { className: "sub" }, text)), h("input", { type: "checkbox", className: "switch", checked: value, onchange }));
  const line = (title, text, onclick) => h("button", { className: "item", onclick }, h("div", { className: "grow" }, h("p", {}, title), text && h("p", { className: "sub" }, text)));
  const space = h("p", { className: "sub" }, "…");
  navigator.storage?.estimate?.().then(async ({ usage = 0, quota = 0 }) => {
    const kept = await navigator.storage.persisted?.();
    space.textContent = `${bytes(usage)} used of ${bytes(quota)} allowed.${kept ? "" : " The system may clear it if your device runs out of space, so keep a backup."}`;
  });
  const backup = (withDownloads) => async () => {
    toast("Making the backup");
    try {
      const blob = await makeBackup({ downloads: withDownloads, settings });
      const name = `icyoa-library-${new Date().toISOString().slice(0, 10)}.zip`;
      // Browsers only open the share menu right after a tap
      sheet("Backup ready", (close) => [h("p", {}, `${name}, ${bytes(blob.size)}`), h("button", { className: "button main", onclick: () => (close(), saveFile(blob, name)) }, "Save it")]);
    } catch (error) {
      toast(error.message);
    }
  };
  return {
    screen: [
      h("div", { className: "head" }, h("h1", {}, "Settings")),
      h("h3", {}, "Content"),
      h(
        "div",
        { className: "list" },
        toggle("Show 18+ ICYOAs", "For adults. Browse then has a rating filter.", settings.adult, async (e) => {
          const on = e.target.checked;
          const sure = !on || (await ask("Are you 18 or older?", "This shows ICYOAs with sexual or extreme content in Browse.", "Yes, I am", false));
          await set({ adult: on && sure, rating: on && sure ? "all" : "sfw" });
          draw();
        }),
        toggle("Blur 18+ covers", "", settings.blur, async (e) => (await set({ blur: e.target.checked }), draw())),
      ),
      h("h3", {}, "Downloads"),
      h(
        "div",
        { className: "list" },
        line("Check for updates", "Looks for new versions of what you downloaded", async () => {
          toast("Checking for updates");
          try {
            await catalog.refresh();
            const found = await downloads.checkUpdates(catalog);
            toast(found === 0 ? "Everything is up to date" : `${found} ${found === 1 ? "update" : "updates"} found`, found > 0 && (async () => {
              for (const game of library.games.values()) if (game.update) await download(game, { update: true });
              go("downloads");
            }), "Download all");
          } catch {
            toast(navigator.onLine ? "The catalogues can't be reached right now" : "You're offline");
          }
        }),
        line("Download the whole library", "Everything that isn't on this device yet", async () => {
          const list = [...library.games.values()].filter((g) => !library.isReady(g) && (g.url || g.pages?.length));
          if (list.length === 0) return toast("Everything is downloaded");
          for (const game of list) await download(game);
          return go("downloads");
        }),
        line("Relay for blocked sites", settings.relay ? "On" : "Off", relaySheet),
      ),
      h("h3", {}, "Backup"),
      h(
        "div",
        { className: "list" },
        line("Back up library and builds", "Small. Downloads are fetched again after restoring.", backup(false)),
        line("Back up with downloads", "Big. Also works for ICYOAs that disappeared.", backup(true)),
        line("Restore or import", "Nothing you have now is removed", () => pickFiles()),
      ),
      h("h3", {}, "Storage"),
      h("div", { className: "list" }, h("div", { className: "item" }, space)),
      h("p", { className: "sub" }, "The catalogue comes from cyoa.cafe and the community's Interactive CYOA index, with saved copies on the Internet Archive listed by CYOA Manager. The player is ICC Plus by wahaha303. This app isn't connected to any of them."),
    ],
    update: () => {},
  };
}

const buildsScreen = () => buildshelf.screen({ settings, set, cover, select, eye, playBuild: play, findAgain: async (build, game) => {
  if (game) return showGame(game);
  const item = build.from.cafe && catalog.find(build.from.cafe);
  return item ? showItem(item) : build.from.url ? addLink(build.from.url) : toast("This ICYOA isn't in the catalogue any more");
} });

// Tabs
const TABS = { library: ["Library", libraryScreen], browse: ["Browse", browseScreen], builds: ["Builds", buildsScreen], downloads: ["Downloads", downloadsScreen], settings: ["Settings", settingsScreen] };
const ICONS = { downloads: "download" };
let screen;
const places = {};

let tabsLook;
function drawTabs() {
  const busy = [...library.games.values()].filter((g) => ["active", "queued", "waiting"].includes(g.dl?.state)).length;
  if (tabsLook === `${settings.tab} ${busy}`) return;
  tabsLook = `${settings.tab} ${busy}`;
  document.getElementById("tabs").replaceChildren(
    ...Object.entries(TABS).map(([id, [name]]) =>
      h("button", { onclick: () => (settings.tab === id ? view.scrollTo({ top: 0, behavior: "smooth" }) : go(id)), "aria-current": settings.tab === id ? "page" : undefined },
        icon(ICONS[id] ?? id), name, id === "downloads" && busy > 0 && h("span", { className: "badge" }, busy)),
    ),
  );
}

function draw() {
  const top = view.scrollTop;
  screen?.leave?.();
  screen = TABS[settings.tab][1]();
  const parts = screen.screen.flat(Infinity).filter(Boolean);
  keepImages(view, parts);
  view.replaceChildren(...parts);
  view.scrollTop = top;
  drawTabs();
}

function go(tab) {
  places[settings.tab] = view.scrollTop;
  set({ tab });
  draw();
  view.scrollTop = places[tab] ?? 0;
  if (tab === "browse" && catalog.isOld()) refreshCatalog();
}

async function loadSettings() {
  Object.assign(settings, await db.getValue("settings"));
  setRelay(settings.relay);
}

async function setUpOffline() {
  if (!("serviceWorker" in navigator)) return;
  const registration = await navigator.serviceWorker.register("sw.js", { updateViaCache: "none" });
  const offer = (worker) =>
    toast("A new version of the app is ready", () => {
      navigator.serviceWorker.addEventListener("controllerchange", () => location.reload(), { once: true });
      worker.postMessage("update");
    }, "Update");
  if (registration.waiting && navigator.serviceWorker.controller) offer(registration.waiting);
  registration.addEventListener("updatefound", () => {
    const worker = registration.installing;
    worker.addEventListener("statechange", () => worker.state === "installed" && navigator.serviceWorker.controller && offer(worker));
  });
  document.addEventListener("visibilitychange", () => !document.hidden && registration.update().catch(() => {}));
}

async function main() {
  await Promise.all([loadSettings(), library.open(), catalog.restore()]);
  categories.setUp(settings, set);
  if (!TABS[settings.tab]) settings.tab = "library";
  let waiting = false;
  library.onChange(() => {
    if (waiting) return;
    waiting = true;
    // Many files arrive at once
    setTimeout(() => {
      waiting = false;
      screen.update();
      drawTabs();
    }, 150);
  });
  draw();
  setUpOffline().catch((error) => console.warn("Offline use isn't available", error));
  downloads.resume();
  const again = () => !document.hidden && downloads.resume();
  addEventListener("online", again);
  document.addEventListener("visibilitychange", again);
  if (settings.tab === "browse" && catalog.isOld()) refreshCatalog();
}

main().catch((error) => {
  console.error(error);
  view.replaceChildren(h("div", { className: "empty" }, h("h2", {}, "The app couldn't start"), h("p", {}, `${error.message}. Private browsing doesn't allow saving, so open it in a normal tab.`)));
});
