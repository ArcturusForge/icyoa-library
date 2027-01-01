// Small helpers for building the screens.
export function h(tag, props = {}, ...children) {
  const element = document.createElement(tag);
  for (const [name, value] of Object.entries(props ?? {})) {
    if (value === undefined || value === null || value === false) continue;
    if (name.startsWith("on")) element.addEventListener(name.slice(2), value);
    else if (name in element && !["list", "width", "height"].includes(name)) element[name] = value;
    else element.setAttribute(name, value === true ? "" : value);
  }
  element.append(...children.flat(Infinity).filter((child) => child || child === 0));
  return element;
}

const PATHS = {
  library: "M5 4v16M9 4v16M13 4.5l5.5 15",
  browse: "M10.5 17a6.5 6.5 0 1 0 0-13 6.5 6.5 0 0 0 0 13ZM15.5 15.5 21 21",
  download: "M12 4v11M7 11l5 5 5-5M5 20h14",
  settings: "M4 7h9M17 7h3M4 17h3M11 17h9M15 9.5v-5M9 19.5v-5",
  close: "M6 6l12 12M18 6 6 18",
  back: "M14.5 5 8 12l6.5 7",
  next: "M9.5 5 16 12l-6.5 7",
  plus: "M12 5v14M5 12h14",
  more: "M5 12h.01M12 12h.01M19 12h.01",
  undo: "M9 5 4.5 9.5 9 14M5 9.5h9a5 5 0 0 1 0 10h-3",
  builds: "M6 4h12v16l-6-4-6 4Z",
  full: "M9 4H4v5M15 4h5v5M9 20H4v-5M15 20h5v-5",
  shrink: "M4 9h5V4M20 9h-5V4M4 15h5v5M20 15h-5v5",
  heart: "M12 20S4 15 4 9.2A4.2 4.2 0 0 1 12 7a4.2 4.2 0 0 1 8 2.2C20 15 12 20 12 20Z",
  dice: "M5 5h14v14H5ZM9 9h.01M15 9h.01M9 15h.01M15 15h.01",
  filter: "M4 6h16M7 12h10M10 18h4",
  refresh: "M19 8a8 8 0 1 0 1 5M20 4v5h-5",
  check: "M5 12.5 10 17.5 19 7",
  select: "M4 12a8 8 0 1 0 16 0 8 8 0 0 0-16 0M8.5 12.2l2.5 2.5 4.5-5",
  eye: "M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12ZM9.5 12a2.5 2.5 0 1 0 5 0 2.5 2.5 0 0 0-5 0",
  hidden: "M4 4l16 16M9.5 6a9 9 0 0 1 2.5-.5c6 0 9.5 6.5 9.5 6.5a17 17 0 0 1-3 3.7M6 8a17 17 0 0 0-3.5 4S6 18.5 12 18.5a9 9 0 0 0 3.5-.7",
  folder: "M3.5 6.5h6l2 2.5h9v10h-17Z",
  up: "M12 19V6M6.5 11 12 5.5 17.5 11",
  trash: "M5 7h14M10 7V4.5h4V7M7 7l1 12.5h8L17 7",
  tag: "M4 4h8l8 8-8 8-8-8ZM8.5 8.5h.01",
};
export function icon(name, filled) {
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  for (const [key, value] of Object.entries({
    viewBox: "0 0 24 24", width: 24, height: 24, fill: filled ? "currentColor" : "none", stroke: "currentColor",
    "stroke-width": name === "more" ? 3 : 2, "stroke-linecap": "round", "stroke-linejoin": "round", "aria-hidden": "true",
  })) svg.setAttribute(key, value);
  const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
  path.setAttribute("d", PATHS[name]);
  svg.append(path);
  return svg;
}
export const iconButton = (name, label, onclick, props = {}) =>
  h("button", { className: "icon", title: label, ariaLabel: label, onclick, ...props }, icon(name, props.filled));

// Swiping back closes what is open, and only that. One extra step in the history is enough for it.
const layers = [];
let guarded = false;
function guard() {
  if (!guarded) history.pushState({}, "");
  guarded = true;
}
export const newIdOf = (start) => start + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);

// Like a layer, but what is below can still be used
export const openOver = (element, onclose) => openLayer(element, onclose);

export function openLayer(element, onclose) {
  const layer = { element, onclose };
  layers.push(layer);
  document.getElementById("layers").append(element);
  guard();
  return () => closeLayer(layer);
}
export function closeLayer(layer = layers.at(-1)) {
  while (layers.includes(layer)) {
    const top = layers.pop();
    top.onclose?.();
    top.element.remove();
  }
}
addEventListener("popstate", () => {
  guarded = false;
  closeLayer();
  if (layers.length > 0) guard();
});

// Pictures that are already there are used again, or they would flash
export function keepImages(before, after) {
  const old = new Map([...before.querySelectorAll("img")].map((image) => [image.getAttribute("src"), image]));
  for (const part of after) {
    for (const image of part.querySelectorAll?.("img") ?? []) {
      const same = old.get(image.getAttribute("src"));
      if (!same?.complete || !same.naturalWidth) continue;
      old.delete(image.getAttribute("src"));
      image.replaceWith(same);
    }
  }
}

// Shows a list and only touches what changed. `looks` says everything that an entry's element shows.
export function keyed(box, list, looks, make) {
  const before = (box.entries ??= new Map());
  const now = new Map();
  for (const entry of list) {
    const look = looks(entry);
    const old = before.get(entry.id);
    let element = old?.element;
    if (old?.look !== look) {
      element = make(entry);
      if (old) keepImages(old.element, [element]);
      if (old?.element.isConnected) old.element.replaceWith(element);
    }
    now.set(entry.id, { look, element });
  }
  box.entries = now;
  const elements = [...now.values()].map(({ element }) => element);
  if (elements.length !== box.children.length || elements.some((element, i) => box.children[i] !== element)) box.replaceChildren(...elements);
}

export function sheet(title, fill, onclose) {
  const body = h("div", { className: "sheet", role: "dialog", ariaLabel: title });
  let close;
  const draw = () => {
    const top = body.scrollTop;
    const parts = [fill(() => close(), draw)].flat(Infinity).filter(Boolean);
    keepImages(body, parts);
    body.replaceChildren(
      h("div", { className: "top" }, h("h2", {}, title), iconButton("close", "Close", () => close())),
      ...parts,
    );
    body.scrollTop = top;
  };
  close = openLayer(
    h("div", { className: "layer" }, h("button", { className: "shade", ariaLabel: "Close", tabIndex: -1, onclick: () => close() }), body),
    onclose,
  );
  draw();
  return { close, draw, body };
}

export function toast(text, action, label) {
  const element = h(
    "div",
    { className: "toast" },
    h("span", {}, text),
    action && h("button", { onclick: () => (element.remove(), action()) }, label),
  );
  const box = document.getElementById("toasts");
  while (box.children.length > 2) box.firstChild.remove();
  box.append(element);
  setTimeout(() => element.remove(), action ? 9000 : 3500);
}

export const ask = (title, text, yes, danger = true) =>
  new Promise((resolve) => {
    let answer = false;
    sheet(
      title,
      (close) => [
        h("p", {}, text),
        h(
          "div",
          { className: "row" },
          h("button", { className: "button", onclick: () => close() }, "Cancel"),
          h("button", { className: `button ${danger ? "danger" : "main"}`, onclick: () => ((answer = true), close()) }, yes),
        ),
      ],
      () => resolve(answer),
    );
  });

export const bytes = (size) =>
  size > 1e9 ? `${(size / 1e9).toFixed(1)} GB` : size > 1e6 ? `${(size / 1e6).toFixed(size > 1e7 ? 0 : 1)} MB` : `${Math.ceil(size / 1000)} KB`;

export const ago = (time) => {
  const minutes = Math.round((Date.now() - time) / 60_000);
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${minutes} min ago`;
  if (minutes < 1440) return `${Math.round(minutes / 60)} h ago`;
  if (minutes < 43_200) return `${Math.round(minutes / 1440)} d ago`;
  return new Date(time).toLocaleDateString();
};

export async function share(text, title) {
  try {
    if (navigator.share) return await navigator.share({ title, text });
  } catch (error) {
    if (error.name === "AbortError") return undefined;
  }
  return copy(text);
}
export async function copy(text, done = "Copied") {
  try {
    await navigator.clipboard.writeText(text);
    toast(done);
  } catch {
    sheet("Copy this", () => h("textarea", { className: "field", value: text, readOnly: true, onfocus: (e) => e.target.select() }));
  }
}
export function saveFile(blob, name) {
  return saveFiles([[blob, name]]);
}
export function saveFiles(list) {
  const files = list.map(([blob, name]) => new File([blob], name, { type: blob.type }));
  const links = files.map((file) => h("a", { href: URL.createObjectURL(file), download: file.name }));
  const save = () => links.forEach((link) => link.click());
  // The share menu of iOS can save to Files, which a link in an installed app can't always do
  if (/iP(hone|ad)|Macintosh/.test(navigator.userAgent) && navigator.maxTouchPoints > 1 && navigator.canShare?.({ files })) {
    return navigator.share({ files }).catch((error) => {
      if (error.name !== "AbortError") save();
    });
  }
  save();
  setTimeout(() => links.forEach((link) => URL.revokeObjectURL(link.href)), 60_000);
  return undefined;
}
