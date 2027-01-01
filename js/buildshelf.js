// The Builds tab: every saved build, also of ICYOAs that are gone.
import { allBuilds, asPictures, asText, bigPictureOf, contents, gameOf } from "./builds.js";
import { isVisible } from "./categories.js";
import * as library from "./library.js";
import { ago, ask, copy, h, icon, iconButton, keyed, openLayer, saveFiles, share, sheet, toast } from "./ui.js";

const SORTS = {
  new: ["Newest", (a, b) => b.at - a.at],
  name: ["Name", (a, b) => a.name.localeCompare(b.name)],
  icyoa: ["ICYOA", (a, b) => titleOf(a).localeCompare(titleOf(b)) || b.at - a.at],
};
const fromOf = (build) => ({ ...gameOf(build), ...build.from });
const titleOf = (build) => fromOf(build).title ?? "Unknown ICYOA";
const coverOf = (build) => build.from?.cover ?? (gameOf(build) ? library.coverOf(gameOf(build)) : "");
const search = { text: "" };

export function screen({ settings, set, cover, select, eye, playBuild, findAgain }) {
  const grid = h("div", { className: "grid" });
  const empty = h("div", { className: "empty", hidden: true }, h("h2", {}, "No builds"), h("p", {}, "While you play, tap the bookmark at the top and save your build. It then stays here with its picks and pictures, even if you delete the ICYOA."));
  let list = [];
  const show = () => {
    const words = search.text.toLowerCase().split(/\s+/).filter(Boolean);
    const found = list
      .filter((build) => !gameOf(build) || isVisible(gameOf(build)))
      .filter((build) => words.every((word) => `${build.name} ${titleOf(build)} ${build.notes ?? ""}`.toLowerCase().includes(word)))
      .sort((SORTS[settings.buildSort] ?? SORTS.new)[1]);
    keyed(
      grid,
      found,
      (build) => JSON.stringify([build.name, build.at, titleOf(build), coverOf(build), build.picks, settings.blur]),
      (build) =>
        h(
          "button",
          { className: "tile", onclick: () => openBuild(build, { cover, playBuild, findAgain }) },
          cover({ title: build.name, rating: fromOf(build).rating ?? "SFW" }, coverOf(build), build.picks > 0 && h("div", { className: "mark" }, h("span", {}, `${build.picks} ${build.picks === 1 ? "pick" : "picks"}`))),
          h("h2", {}, build.name),
          h("p", { className: "sub" }, titleOf(build)),
        ),
    );
    empty.hidden = found.length > 0;
  };
  const update = async () => {
    list = await allBuilds();
    show();
  };
  update();
  return {
    screen: [
      h("div", { className: "head" }, h("h1", {}, "Builds"), eye()),
      h("input", { className: "field", type: "search", placeholder: "Search your builds", ariaLabel: "Search your builds", value: search.text, oninput: (e) => ((search.text = e.target.value), show()) }),
      h("div", { className: "bar" }, select(Object.entries(SORTS).map(([id, [name]]) => [id, name]), settings.buildSort, "Sort by", async (v) => (await set({ buildSort: v }), show()))),
      grid,
      empty,
    ],
    update,
  };
}

async function openBuild(build, { cover, playBuild, findAgain }) {
  const snapshot = await contents(build);
  const rows = snapshot?.rows ?? [];
  let details = false;
  sheet(build.name, (close, draw) => {
    const from = fromOf(build);
    const game = gameOf(build);
    const ready = game && library.isReady(game);
    const text = (pick) => details && pick.text && h("p", { className: "sub", style: "white-space:normal" }, pick.text.length > 700 ? `${pick.text.slice(0, 700)}…` : pick.text);
    return [
      h(
        "div",
        { className: "detail" },
        cover({ title: build.name, rating: from.rating ?? "SFW" }, coverOf(build)),
        h(
          "div",
          {},
          h("p", {}, titleOf(build)),
          from.author && h("p", { className: "sub" }, from.author),
          h("p", { className: "sub" }, `Saved ${ago(build.at)}`),
          build.points && h("p", { className: "sub" }, build.points),
        ),
      ),
      h(
        "div",
        { className: "row" },
        rows.length > 0 && h("button", { className: "button main", onclick: () => exportSheet(build, rows) }, "Save as picture"),
        ready
          ? h("button", { className: `button ${rows.length ? "" : "main"}`, onclick: () => (close(), playBuild(game, build)) }, "Play")
          : (game || from.cafe || from.url) && h("button", { className: "button", onclick: () => findAgain(build, game) }, "Get the ICYOA"),
      ),
      h(
        "div",
        { className: "chips" },
        h("button", { className: "chip", onclick: () => share(asText(build, rows), build.name) }, "Share as text"),
        build.code && h("button", { className: "chip", onclick: () => copy(build.code, "Build code copied") }, "Copy code"),
        h("button", { className: "chip", onclick: () => edit(build, () => (close(), openBuild(build, { cover, playBuild, findAgain }))) }, "Edit"),
        h("button", { className: "chip", onclick: async () => {
          if (!(await ask("Delete this build?", `"${build.name}" can't be brought back.`, "Delete"))) return;
          await library.removeBuild(build);
          library.changed();
          close();
        } }, "Delete"),
      ),
      build.notes && h("p", { className: "about" }, build.notes),
      rows.length === 0 && h("p", { className: "notice", style: "margin:0" }, "This build only has its code so far. Open it in its ICYOA once, and its picks are kept here too."),
      rows.some((row) => row.picks.some((pick) => pick.text)) &&
        h("label", { className: "row" }, h("span", { className: "grow" }, "Show descriptions"), h("input", { type: "checkbox", className: "switch", checked: details, onchange: () => ((details = !details), draw()) })),
      rows.map((row) => [
        h("h3", {}, row.title),
        h(
          "div",
          { className: details ? "picks long" : "picks" },
          row.picks.map((pick) =>
            h("button", { className: "pick", onclick: () => look(build, rows, pick) }, pick.image && h("img", { src: pick.image, alt: "", loading: "lazy" }), h("div", {}, h("p", {}, pick.title, pick.times > 1 && ` ×${pick.times}`), text(pick))),
          ),
        ),
      ]),
    ];
  });
}

// One pick on the whole screen. Swiping goes to the next one.
function look(build, rows, first) {
  const picks = rows.flatMap((row) => row.picks.map((pick) => ({ pick, row: row.title })));
  const addresses = [];
  let open = true;
  const count = h("p", { className: "sub grow" });
  const strip = h("div", { className: "reel" }, picks.map(({ pick, row }) => {
    const image = pick.image && h("img", { src: pick.image, alt: pick.title });
    const stage = h("div", { className: "stage" }, image);
    const slide = h(
      "section",
      { className: image ? "slide" : "slide plain" },
      image && stage,
      h("div", { className: "words" }, h("h3", {}, row), h("h2", {}, pick.title, pick.times > 1 && ` ×${pick.times}`), pick.text && h("p", { className: "about" }, pick.text)),
    );
    // Tapping shows the picture alone and bigger, around the place that was tapped
    image?.addEventListener("click", (event) => {
      const box = image.getBoundingClientRect();
      const x = (event.clientX - box.left) / box.width;
      const y = (event.clientY - box.top) / box.height;
      if (slide.classList.toggle("near")) {
        const shape = image.naturalWidth / image.naturalHeight;
        const fitted = Math.min(stage.clientWidth, stage.clientHeight * shape);
        image.style.width = `${Math.max(stage.clientWidth, fitted * 2)}px`;
        stage.scrollTo(x * image.offsetWidth - stage.clientWidth / 2, y * image.offsetHeight - stage.clientHeight / 2);
      } else image.style.width = "";
    });
    return slide;
  }));
  const fetched = new Set();
  const sharpen = async (i) => {
    if (!picks[i] || fetched.has(i)) return;
    fetched.add(i);
    const blob = await bigPictureOf(build, picks[i].pick).catch(() => undefined);
    if (!blob || !open) return;
    const address = URL.createObjectURL(blob);
    addresses.push(address);
    // Swapped when it's ready, so nothing flashes
    const ready = h("img", { src: address });
    await ready.decode().catch(() => {});
    const image = strip.children[i].querySelector("img");
    if (image && ready.naturalWidth) image.src = address;
  };
  let at = -1;
  const arrive = () => {
    const now = Math.round(strip.scrollLeft / (strip.clientWidth || 1));
    if (now === at) return;
    at = now;
    count.textContent = `${now + 1} of ${picks.length}`;
    earlier.disabled = now === 0;
    later.disabled = now === picks.length - 1;
    for (const i of [now, now + 1, now - 1]) sharpen(i);
  };
  const go = (step) => strip.scrollTo({ left: (at + step) * strip.clientWidth, behavior: "smooth" });
  const earlier = iconButton("back", "Previous pick", () => go(-1));
  const later = iconButton("next", "Next pick", () => go(1));
  const onKey = ({ key }) => {
    if (key === "ArrowLeft") go(-1);
    if (key === "ArrowRight") go(1);
    if (key === "Escape") close();
  };
  const onTurn = () => strip.scrollTo(at * strip.clientWidth, 0);
  strip.addEventListener("scroll", arrive, { passive: true });
  addEventListener("keydown", onKey);
  addEventListener("resize", onTurn);
  const close = openLayer(
    h("div", { className: "look", role: "dialog", ariaLabel: "Pick" }, h("div", { className: "row" }, count, picks.length > 1 && [earlier, later], iconButton("close", "Close", () => close())), strip),
    () => {
      open = false;
      removeEventListener("keydown", onKey);
      removeEventListener("resize", onTurn);
      addresses.forEach((address) => URL.revokeObjectURL(address));
    },
  );
  strip.scrollTo(picks.findIndex(({ pick }) => pick === first) * strip.clientWidth, 0);
  arrive();
}

function edit(build, done) {
  sheet("Edit build", (close) => {
    const name = h("input", { className: "field", value: build.name, ariaLabel: "Name" });
    const notes = h("textarea", { className: "field", value: build.notes ?? "", placeholder: "Notes", ariaLabel: "Notes" });
    return [name, notes, h("button", { className: "button main", onclick: async () => {
      Object.assign(build, { name: name.value.trim() || build.name, notes: notes.value.trim() });
      await library.saveBuild({ id: build.game }, build);
      library.changed();
      close();
      done();
    } }, "Save")];
  });
}

function exportSheet(build, rows) {
  let details = false;
  let pictures;
  let addresses = [];
  const forget = () => addresses.forEach((address) => URL.revokeObjectURL(address));
  const view = sheet("Save as picture", (close, draw) => [
    h("label", { className: "row" }, h("span", { className: "grow" }, "With descriptions"), h("input", { type: "checkbox", className: "switch", checked: details, disabled: !pictures, onchange: () => ((details = !details), make(draw)) })),
    pictures
      ? h("button", { className: "button main", onclick: () => {
          const name = build.name.replace(/[^\p{L}\p{N} _-]+/gu, "").trim().slice(0, 60) || "Build";
          saveFiles(pictures.map((blob, i) => [blob, pictures.length > 1 ? `${name} ${i + 1}.png` : `${name}.png`]));
        } }, icon("download"), pictures.length > 1 ? `Save ${pictures.length} pictures` : "Save")
      : h("p", { className: "sub" }, "Drawing"),
    addresses.map((address, i) => h("img", { src: address, alt: `Picture ${i + 1}`, className: "preview" })),
  ], forget);
  const make = async (draw) => {
    pictures = undefined;
    draw();
    try {
      const made = await asPictures(build, rows, { details });
      forget();
      pictures = made;
      addresses = made.map((blob) => URL.createObjectURL(blob));
      draw();
    } catch (error) {
      console.warn(error);
      toast("This build couldn't be drawn. Share it as text instead.");
      view.close();
    }
  };
  make(view.draw);
}
