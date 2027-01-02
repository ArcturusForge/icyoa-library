// Playing a downloaded ICYOA. Picks are saved as they are made, and come back the next time.
import { isIncomplete, keepBuild } from "./builds.js";
import { applyFont, fontName, fontSheet } from "./fonts.js";
import * as library from "./library.js";
import { ago, ask, closeLayer, copy, h, icon, iconButton, openLayer, share, sheet, toast } from "./ui.js";

const MAX_UNDO = 40;
const plain = (html) => new DOMParser().parseFromString(html ?? "", "text/html").body.textContent.replace(/\s+/g, " ").trim();
// The same, but with its line breaks
const prose = (html) =>
  (html ?? "").split(/<br\s*\/?>|<\/(?:p|div|li|h\d)>|\n/i).map(plain).join("\n").replace(/\n{3,}/g, "\n\n").trim();

// Starts where the user left off, or with `build`
export async function play(game, build) {
  const startWith = build?.code;
  const frame = h("iframe", { title: game.title });
  const state = h("small", {}, "Opening");
  const undoButton = iconButton("undo", "Undo the last pick", () => undo(), { disabled: true });
  const root = h(
    "div",
    { className: "layer play" },
    h(
      "div",
      { className: "controls" },
      iconButton("back", "Back", () => close()),
      h("p", {}, game.title, state),
      undoButton,
      iconButton("builds", "Builds", () => showBuilds()),
      iconButton("more", "More", () => showMenu()),
    ),
    frame,
    h("button", { className: "icon leave", ariaLabel: "Show the buttons", onclick: () => root.classList.remove("full") }, icon("shrink")),
  );

  const saved = await library.autoBuild(game);
  let code = startWith ?? saved?.code ?? "";
  let history = startWith === undefined ? (saved?.history ?? []) : [...(saved?.history ?? []), saved?.code ?? ""];
  let ready = false;

  const inside = () => frame.contentWindow;
  const closed = () => !root.isConnected;

  function look() {
    const page = frame.contentDocument;
    if (!page?.documentElement) return;
    page.documentElement.style.zoom = game.zoom ?? 1;
    page.getElementById("library-style")?.remove();
    if (game.noPictures) {
      const style = page.createElement("style");
      style.id = "library-style";
      style.textContent = "#app img{display:none!important}#app *{background-image:none!important}";
      page.head.append(style);
    }
    applyFont(page, game);
  }

  async function start() {
    ready = false;
    state.textContent = "Opening";
    const loaded = new Promise((resolve) => frame.addEventListener("load", resolve, { once: true }));
    // Setting `src` can add a step to the history, and then swiping back once would do nothing
    inside().location.replace(new URL(`play/${game.id}/`, location.href));
    await loaded;
    // The viewer removes this when everything is in place
    for (let i = 0; i < 1200 && !closed(); i++) {
      if (inside()?.cyoaPlayer && !frame.contentDocument.getElementById("indicator")) break;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    if (closed()) return;
    look();
    if (!(inside().debugApp?.rows?.length > 0)) {
      state.textContent = "Couldn't open this project";
      toast("The player can't read this ICYOA", () => open(game.url, "_blank"), game.url ? "Open online" : "");
      return;
    }
    if (code) {
      try {
        await inside().cyoaPlayer.load(code);
      } catch (error) {
        console.warn("Couldn't load the build", error);
        toast("Some saved picks don't exist in this version");
      }
      // Picks can set off others after a moment
      await new Promise((resolve) => setTimeout(resolve, 400));
    }
    code = read() ?? code;
    ready = true;
    state.textContent = code ? "Picks restored" : "Picks save by themselves";
    // A build from before it kept its contents, or from a pasted code
    if (build && !build.auto && (await isIncomplete(build, picks()))) await keepBuild(game, build, picks(), library.coverOf(game));
    build = undefined;
    undoButton.disabled = history.length === 0;
  }

  function read() {
    try {
      return String(inside().cyoaPlayer.code());
    } catch {
      return undefined;
    }
  }

  async function keep() {
    if (!ready) return;
    const now = read();
    if (now === undefined || now === code) return;
    history = [...history, code].slice(-MAX_UNDO);
    code = now;
    undoButton.disabled = false;
    await library.saveBuild(game, {
      id: `auto-${game.id}`, auto: true, name: "Where you left off", code, history, points: points(), picks: countPicks(),
    });
    state.textContent = "Saved";
  }

  async function undo() {
    await keep();
    if (!ready || history.length === 0) return;
    await restart(history.at(-1), history.slice(0, -1));
  }

  async function restart(next, before) {
    await keep();
    code = next;
    history = before ?? [...history, read() ?? ""].slice(-MAX_UNDO);
    const top = inside().scrollY;
    await library.saveBuild(game, { id: `auto-${game.id}`, auto: true, name: "Where you left off", code, history });
    await start();
    setTimeout(() => inside()?.scrollTo(0, top), 100);
  }

  const points = () =>
    (inside().debugApp?.pointTypes ?? [])
      .filter((type) => !type.activatedId)
      .map((type) => `${plain(type.name || type.beforeText || "Points")}: ${type.startingSum}`)
      .slice(0, 6)
      .join(", ");

  function picks() {
    const list = [];
    for (const row of [...(inside().debugApp?.rows ?? [])]) {
      if (row.isResultRow || row.isInfoRow) continue;
      const chosen = [];
      const add = (thing) =>
        chosen.push({
          title: plain(thing.title) || "Untitled",
          text: prose(thing.text).slice(0, 6000),
          times: thing.multipleUseVariable > 1 ? thing.multipleUseVariable : 1,
          image: thing.image || undefined,
        });
      for (const choice of row.objects ?? []) {
        if (choice.isActive || choice.multipleUseVariable > 0) add(choice);
        for (const addon of choice.addons ?? []) if (addon.isSelectable && addon.isActive) add(addon);
      }
      if (chosen.length > 0) list.push({ title: plain(row.title) || "Picks", picks: chosen });
    }
    return list;
  }

  const countPicks = () => picks().reduce((sum, row) => sum + row.picks.length, 0);

  const summary = () =>
    [game.title, game.author && `by ${game.author}`, "", ...picks().map(({ title, picks: list }) => `${title}\n${list.map((p) => `• ${p.title}${p.times > 1 ? ` ×${p.times}` : ""}`).join("\n")}\n`), points()]
      .filter((line) => line !== undefined && line !== false)
      .join("\n")
      .trim();

  async function showBuilds() {
    await keep();
    await buildsSheet(game, {
      current: () => ({ code: read() ?? code, points: points(), picks: countPicks() }),
      rows: picks,
      onload: (chosen) => ((build = chosen), restart(chosen.code)),
    });
  }

  function showMenu() {
    sheet("Options", (closeSheet, draw) => {
      const types = [...(inside().debugApp?.pointTypes ?? [])];
      const zoom = (change) => {
        library.save(game, { zoom: Math.min(2, Math.max(0.5, Math.round(((game.zoom ?? 1) + change) * 10) / 10)) });
        look();
        draw();
      };
      return [
        h(
          "div",
          { className: "row" },
          h("button", { className: "button", disabled: !ready, onclick: () => share(summary(), game.title) }, "Share picks"),
          h("button", { className: "button", disabled: !ready, onclick: () => copy(read() ?? "", "Build code copied") }, "Copy code"),
        ),
        h(
          "div",
          { className: "list" },
          h(
            "div",
            { className: "item" },
            h("span", { className: "grow" }, "Size"),
            h("button", { className: "chip", ariaLabel: "Smaller", onclick: () => zoom(-0.1) }, "A−"),
            h("span", {}, `${Math.round((game.zoom ?? 1) * 100)}%`),
            h("button", { className: "chip", ariaLabel: "Bigger", onclick: () => zoom(0.1) }, "A+"),
          ),
          h("button", { className: "item", onclick: () => fontSheet(game, () => (look(), draw())) }, h("span", { className: "grow" }, "Font"), h("span", { className: "sub" }, fontName(game))),
          h(
            "label",
            { className: "item" },
            h("span", { className: "grow" }, "Hide pictures"),
            h("input", { type: "checkbox", className: "switch", checked: Boolean(game.noPictures), onchange: async (e) => (await library.save(game, { noPictures: e.target.checked }), look()) }),
          ),
          h("button", { className: "item", onclick: () => (closeSheet(), root.classList.add("full")) }, "Hide the bar at the top"),
          h(
            "button",
            {
              className: "item",
              onclick: async () => {
                if (await ask("Start over?", "Your current picks are cleared. Undo brings them back.", "Start over")) {
                  closeSheet();
                  restart("");
                }
              },
            },
            "Start over",
          ),
        ),
        types.length > 0 && h("h3", {}, "Change points"),
        types.length > 0 &&
          h(
            "div",
            { className: "list" },
            types.map((type) =>
              h(
                "label",
                { className: "item" },
                h("span", { className: "grow" }, plain(type.name || type.beforeText) || "Points"),
                h("input", { className: "field", type: "number", step: "any", value: type.startingSum, onchange: (e) => (type.startingSum = Number(e.target.value) || 0) }),
              ),
            ),
          ),
        types.length > 0 && h("p", { className: "sub" }, "Changed points last until you close this ICYOA."),
      ];
    });
  }

  const onHide = () => document.hidden && keep();
  const timer = setInterval(keep, 1500);
  document.addEventListener("visibilitychange", onHide);
  addEventListener("pagehide", keep);
  const close = openLayer(root, () => {
    keep();
    clearInterval(timer);
    document.removeEventListener("visibilitychange", onHide);
    removeEventListener("pagehide", keep);
    library.changed(game.id);
  });
  library.save(game, { opened: Date.now(), status: game.status === "plan" ? "playing" : game.status });
  await start();
}

export async function buildsSheet(game, live) {
  let list = await library.builds(game);
  const view = sheet("Builds", (close, draw) => {
    const reload = async () => ((list = await library.builds(game)), draw());
    const name = h("input", { className: "field", placeholder: "Name of this build", ariaLabel: "Name of this build" });
    const pasted = h("input", { className: "field", placeholder: "Paste a build code", ariaLabel: "Build code" });
    return [
      live &&
        h(
          "form",
          {
            className: "row",
            onsubmit: async (e) => {
              e.preventDefault();
              const now = live.current();
              if (!now.code) return toast("Nothing is picked yet");
              const label = name.value.trim() || `Build ${list.filter((b) => !b.auto).length + 1}`;
              await keepBuild(game, { ...now, name: label }, live.rows(), library.coverOf(game));
              library.changed();
              toast("Saved to your builds");
              return reload();
            },
          },
          name,
          h("button", { className: "button main", style: "flex:none" }, "Save"),
        ),
      list.length === 0 && h("p", { className: "sub" }, "No builds yet."),
      list.map((build) =>
        h(
          "div",
          { className: "notice", style: "margin:0" },
          h("h2", {}, build.name),
          h("p", { className: "sub" }, [ago(build.at), build.points].filter(Boolean).join(" · ")),
          build.notes && h("p", {}, build.notes),
          h(
            "div",
            { className: "chips" },
            live
              ? !build.auto && h("button", { className: "chip on", onclick: () => (close(), live.onload(build)) }, "Load")
              : library.isReady(game) && h("button", { className: "chip on", onclick: () => (close(), play(game, build.auto ? undefined : build)) }, "Play"),
            h("button", { className: "chip", onclick: () => copy(build.code, "Build code copied") }, "Copy code"),
            !build.auto &&
              h(
                "button",
                {
                  className: "chip",
                  onclick: () =>
                    sheet("Edit build", (closeEdit) => {
                      const title = h("input", { className: "field", value: build.name, ariaLabel: "Name" });
                      const notes = h("textarea", { className: "field", value: build.notes ?? "", placeholder: "Notes", ariaLabel: "Notes" });
                      return [title, notes, h("button", { className: "button main", onclick: async () => {
                        await library.saveBuild(game, { ...build, name: title.value.trim() || build.name, notes: notes.value.trim() });
                        closeEdit();
                        reload();
                      } }, "Save")];
                    }),
                },
                "Edit",
              ),
            !build.auto &&
              h("button", { className: "chip", onclick: async () => {
                if (await ask("Delete this build?", `"${build.name}" can't be brought back.`, "Delete")) {
                  await library.removeBuild(build);
                  reload();
                }
              } }, "Delete"),
          ),
        ),
      ),
      h("h3", {}, "From another device or site"),
      h(
        "form",
        {
          className: "row",
          onsubmit: async (e) => {
            e.preventDefault();
            if (!pasted.value.trim()) return;
            await library.saveBuild(game, { code: pasted.value.trim(), name: "Pasted build" });
            reload();
          },
        },
        pasted,
        h("button", { className: "button", style: "flex:none" }, "Add"),
      ),
    ];
  });
  return view;
}

// Image CYOAs are pages to scroll through
export function readPages(game) {
  const pages = h("div", { className: "pages" });
  const size = () => (pages.style.cssText = `--w:${(game.zoom ?? 1) * 100}%`);
  game.pages.forEach((_, i) => pages.append(h("img", { src: `play/${game.id}/p/${i}`, alt: `Page ${i + 1}`, loading: "lazy", style: "width:var(--w)" })));
  size();
  const zoom = (change) => {
    const middle = (pages.scrollTop + pages.clientHeight / 2) / pages.scrollHeight;
    library.save(game, { zoom: Math.min(5, Math.max(1, (game.zoom ?? 1) + change)) });
    size();
    pages.scrollTop = middle * pages.scrollHeight - pages.clientHeight / 2;
  };
  let timer;
  pages.addEventListener("scroll", () => {
    clearTimeout(timer);
    timer = setTimeout(() => library.save(game, { place: pages.scrollTop / pages.scrollHeight }), 400);
  });
  const root = h(
    "div",
    { className: "layer play" },
    h(
      "div",
      { className: "controls" },
      iconButton("back", "Back", () => closeLayer()),
      h("p", {}, game.title),
      h("button", { className: "icon", ariaLabel: "Zoom out", onclick: () => zoom(-0.5) }, "A−"),
      h("button", { className: "icon", ariaLabel: "Zoom in", onclick: () => zoom(0.5) }, "A+"),
      iconButton("full", "Hide the bar at the top", () => root.classList.add("full")),
    ),
    pages,
    h("button", { className: "icon leave", ariaLabel: "Show the buttons", onclick: () => root.classList.remove("full") }, icon("shrink")),
  );
  openLayer(root, () => clearTimeout(timer));
  library.save(game, { opened: Date.now(), status: game.status === "plan" ? "playing" : game.status });
  if (game.place) {
    const first = Promise.all([...pages.children].slice(0, 3).map((image) => image.decode().catch(() => {})));
    first.then(() => (pages.scrollTop = game.place * pages.scrollHeight));
  }
}
