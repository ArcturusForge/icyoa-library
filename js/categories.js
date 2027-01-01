// Categories of the library. A hidden one takes its ICYOAs out of sight until the eye is tapped.
import * as library from "./library.js";
import { ask, h, iconButton, newIdOf, sheet, toast } from "./ui.js";

let settings;
let save;
export let showHidden = false;
export function setUp(own, set) {
  settings = own;
  save = (categories) => set({ categories });
}
export const categories = () => settings.categories ?? [];
export const toggleHidden = () => (showHidden = !showHidden);
export const hasHidden = () => categories().some(({ hidden }) => hidden);
export const isHidden = (game) =>
  Boolean(game?.categories?.length) && categories().some(({ id, hidden }) => hidden && game.categories.includes(id));
export const isVisible = (game) => showHidden || !isHidden(game);
export const hasNone = (game) => !categories().some(({ id }) => game.categories?.includes(id));

async function add(name) {
  const clean = name.trim();
  if (!clean) return undefined;
  const same = categories().find((category) => category.name.toLowerCase() === clean.toLowerCase());
  if (same) {
    toast("That category already exists");
    return same;
  }
  const category = { id: newIdOf("c"), name: clean, hidden: false };
  await save([...categories(), category]);
  return category;
}

function newField(done) {
  const input = h("input", { className: "field", placeholder: "New category", ariaLabel: "New category" });
  return h(
    "form",
    { className: "row", onsubmit: async (e) => (e.preventDefault(), done(await add(input.value))) },
    input,
    h("button", { className: "button", style: "flex:none" }, "Add"),
  );
}

export function manage(done) {
  sheet("Categories", (close, draw) => {
    const list = categories();
    const update = (category, patch) => save(list.map((c) => (c === category ? { ...c, ...patch } : c))).then(draw);
    return [
      newField((category) => category && draw()),
      list.length === 0 && h("p", { className: "sub" }, "For example Favourites, Long ones, or Private. An ICYOA can be in several."),
      list.length > 0 &&
        h(
          "div",
          { className: "list" },
          list.map((category, i) =>
            h(
              "div",
              { className: "item", style: "gap:2px;padding:6px 6px 6px 12px" },
              h("input", {
                className: "field grow", value: category.name, ariaLabel: "Name of the category",
                onchange: (e) => update(category, { name: e.target.value.trim() || category.name }),
              }),
              iconButton("up", `Move ${category.name} up`, () => {
                const next = [...list];
                [next[i - 1], next[i]] = [next[i], next[i - 1]];
                save(next).then(draw);
              }, { disabled: i === 0 }),
              iconButton(category.hidden ? "hidden" : "eye", category.hidden ? `Stop hiding ${category.name}` : `Hide ${category.name}`, () => update(category, { hidden: !category.hidden }), { className: `icon ${category.hidden ? "on" : ""}` }),
              iconButton("trash", `Delete ${category.name}`, async () => {
                if (!(await ask(`Delete ${category.name}?`, "Its ICYOAs stay in your library.", "Delete"))) return;
                for (const game of library.games.values()) {
                  if (game.categories?.includes(category.id)) await library.save(game, { categories: game.categories.filter((id) => id !== category.id) });
                }
                await save(list.filter((c) => c !== category));
                draw();
              }),
            ),
          ),
        ),
      list.length > 0 && h("p", { className: "sub" }, "The eye hides a category and everything in it from Library, Builds and Downloads. An eye at the top of those screens shows them again until you close the app."),
    ];
  }, done);
}

export function assign(games, done) {
  sheet(games.length === 1 ? "Categories" : `Categories for ${games.length}`, (close, draw) => [
    categories().length > 0 &&
      h(
        "div",
        { className: "list" },
        categories().map((category) => {
          const count = games.filter((game) => game.categories?.includes(category.id)).length;
          const all = count === games.length;
          return h(
            "label",
            { className: "item" },
            h("div", { className: "grow" }, h("p", {}, category.name), !all && count > 0 && h("p", { className: "sub" }, `${count} of ${games.length}`)),
            h("input", {
              type: "checkbox", className: "switch", checked: all,
              onchange: async () => {
                for (const game of games) {
                  const rest = (game.categories ?? []).filter((id) => id !== category.id);
                  await library.save(game, { categories: all ? rest : [...rest, category.id] });
                }
                draw();
              },
            }),
          );
        }),
      ),
    newField(async (category) => {
      if (!category) return;
      for (const game of games) {
        if (!game.categories?.includes(category.id)) await library.save(game, { categories: [...(game.categories ?? []), category.id] });
      }
      draw();
    }),
    h("button", { className: "button main", onclick: () => close() }, "Done"),
  ], done);
}
