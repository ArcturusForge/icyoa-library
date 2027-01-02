// The font that ICYOAs are shown in, instead of their own. One for all of them, and another one where
// the user wants that. Font files of the user stay in the "fonts" cache.
import * as library from "./library.js";
import { ask, h, newIdOf, sheet, toast } from "./ui.js";

const OWN = "";
const BUILT_IN = [
  [OWN, "Its own fonts", ""],
  ["system", "System", "-apple-system, system-ui, sans-serif"],
  ["rounded", "Rounded", "ui-rounded, 'SF Pro Rounded', 'Arial Rounded MT Bold', system-ui, sans-serif"],
  ["dyslexic", "OpenDyslexic", "'library-dyslexic', system-ui, sans-serif"],
  ["verdana", "Verdana", "Verdana, 'DejaVu Sans', sans-serif"],
  ["avenir", "Avenir Next", "'Avenir Next', Avenir, 'Segoe UI', sans-serif"],
  ["serif", "Book", "ui-serif, 'New York', 'Iowan Old Style', Georgia, serif"],
  ["georgia", "Georgia", "Georgia, 'DejaVu Serif', serif"],
  ["typewriter", "Typewriter", "'American Typewriter', 'Courier New', monospace"],
  ["mono", "Monospace", "ui-monospace, Menlo, Consolas, monospace"],
];

// Comes with the app, see the fonts folder
const DYSLEXIC = [
  ["Regular", { weight: "400" }],
  ["Italic", { weight: "400", style: "italic" }],
  ["Bold", { weight: "700" }],
  ["Bold-Italic", { weight: "700", style: "italic" }],
];

let settings;
let set;
export function setUp(own, save) {
  settings = own;
  set = save;
}

const added = () => settings.fonts ?? [];
const address = (id) => new URL(`font/${id}`, location.href).href;
const familyOf = (id) => `library-${id}`;
const all = () => [...BUILT_IN, ...added().map(({ id, name }) => [id, name, `'${familyOf(id)}', system-ui, sans-serif`])];
const find = (id) => all().find(([known]) => known === id) ?? BUILT_IN[0];
const idFor = (game) => game?.font ?? settings.font ?? OWN;
export const fontName = (game) => find(idFor(game))[1];

// The files of a font that isn't on the device already
async function filesOf(id) {
  if (id === "dyslexic") {
    return Promise.all(DYSLEXIC.map(async ([name, look]) => {
      const response = await fetch(new URL(`fonts/OpenDyslexic-${name}.woff2`, location.href));
      if (!response.ok) throw new Error(`No ${name}`);
      return [await response.arrayBuffer(), look];
    }));
  }
  const file = added().some((font) => font.id === id) && (await (await caches.open("fonts")).match(address(id)));
  return file ? [[await file.arrayBuffer(), {}]] : [];
}

// Makes a font available in a page
async function provide(page, id) {
  const family = familyOf(id);
  const isThere = () => [...page.fonts].some((font) => font.family.replace(/["']/g, "") === family);
  if (isThere()) return;
  const files = await filesOf(id);
  const fonts = await Promise.all(files.map(([data, look]) => new page.defaultView.FontFace(family, data, look).load()));
  if (!isThere()) fonts.forEach((font) => page.fonts.add(font));
}

// Icons are drawn with a font as well, those keep theirs
export function applyFont(page, game) {
  page.getElementById("library-font")?.remove();
  const [id, , family] = find(idFor(game));
  if (!family) return;
  const style = page.createElement("style");
  style.id = "library-font";
  style.textContent = `body, body *:not(.mdi-set):not(.mdi) { font-family: ${family} !important; }`;
  page.head.append(style);
  provide(page, id).catch((error) => console.warn("Couldn't load the font", error));
}

async function addFont() {
  const file = await new Promise((resolve) => {
    const input = h("input", { type: "file", hidden: true, onchange: () => (input.remove(), resolve(input.files[0])) });
    document.body.append(input);
    input.click();
  });
  if (!file) return undefined;
  const data = await file.arrayBuffer();
  try {
    await new FontFace("library-test", data.slice(0)).load();
  } catch {
    toast("That isn't a font this device can use. TTF, OTF and WOFF files work.");
    return undefined;
  }
  const font = { id: newIdOf("f"), name: file.name.replace(/\.\w+$/, "").replace(/[-_]+/g, " ").trim() || "My font" };
  await (await caches.open("fonts")).put(address(font.id), new Response(data));
  await set({ fonts: [...added(), font] });
  return font.id;
}

async function removeFont(id) {
  await (await caches.open("fonts")).delete(address(id));
  await set({ fonts: added().filter((font) => font.id !== id), ...(settings.font === id && { font: OWN }) });
  for (const game of library.games.values()) if (game.font === id) await library.save(game, { font: undefined });
}

// For one ICYOA, or for all of them without `game`
export function fontSheet(game, changed) {
  return sheet("Font", (close, draw) => {
    const choose = async (id) => {
      if (game) await library.save(game, { font: id });
      else await set({ font: id });
      draw();
      changed?.();
    };
    const line = (id, name, family, chosen) => {
      const own = added().some((font) => font.id === id);
      if (own || id === "dyslexic") provide(document, id).catch(() => {});
      return h("div", { className: "item" },
        h("button", { className: "grow fontname", style: family && `font-family:${family}`, ariaPressed: String(chosen), onclick: () => choose(id) }, name),
        chosen && h("span", { className: "chosen", ariaHidden: "true" }, "✓"),
        own && h("button", { className: "chip", ariaLabel: `Remove ${name}`, onclick: async () => {
          if (!(await ask(`Remove ${name}?`, "ICYOAs that use it go back to the font for all.", "Remove"))) return;
          await removeFont(id);
          draw();
          changed?.();
        } }, "Remove"));
    };
    const here = game ? game.font : (settings.font ?? OWN);
    return [
      h("div", { className: "list", style: "margin:0" },
        game && line(undefined, `Same as all ICYOAs (${find(settings.font ?? OWN)[1]})`, "", here === undefined),
        all().map(([id, name, family]) => line(id, name, family, here === id))),
      h("div", { className: "chips" },
        h("button", { className: "chip", onclick: async () => {
          const id = await addFont();
          if (id) await choose(id);
        } }, "Add a font file"),
        game && here !== undefined && h("button", { className: "chip", onclick: async () => {
          await set({ font: here });
          await library.save(game, { font: undefined });
          draw();
          changed?.();
          toast("All ICYOAs use this font now");
        } }, "Use for all ICYOAs")),
      h("p", { className: "sub" }, "Words that are part of a picture can't change, and this only works for downloaded ICYOAs."),
    ];
  });
}
