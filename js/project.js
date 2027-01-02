// Finding the project in an ICYOA, and the files that it uses.
import { BlockedError, ConnectionError, HttpError, loadText } from "./net.js";

export const isProject = (data) =>
  Boolean(data) && typeof data === "object" && Array.isArray(data.rows) && data.rows.length > 0;

export function parseProject(text) {
  try {
    const data = JSON.parse(text.replace(/^\uFEFF/, ""));
    return isProject(data) ? data : undefined;
  } catch {
    return undefined;
  }
}

// Some ICYOAs have their project inside a script. Finds the end of the object that starts at `from`.
function readObject(text, from) {
  let depth = 0;
  let quoted = false;
  for (let i = from; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c === "\\") i++;
      else if (c === '"') quoted = false;
    } else if (c === '"') quoted = true;
    else if (c === "{") depth++;
    else if (c === "}" && --depth === 0) return text.slice(from, i + 1);
  }
  return undefined;
}

export function findInScript(text) {
  let best;
  for (const { index } of text.matchAll(/\{\s*"(?:isEditModeOn|version|rows|backpack)[^"]*"\s*:/g)) {
    const json = readObject(text, index);
    const data = json && parseProject(json);
    if (data && (!best || data.rows.length > best.rows.length)) best = data;
    if (best) break;
  }
  return best;
}

export function folderOf(address) {
  const url = new URL(address);
  url.hash = url.search = "";
  if (!url.pathname.endsWith("/")) {
    const last = url.pathname.split("/").at(-1);
    url.pathname = last.includes(".") ? url.pathname.slice(0, -last.length) : `${url.pathname}/`;
  }
  return url.href;
}

// `readText` is for files that come from somewhere else. It gives nothing for a file that isn't there.
export async function findProject(address, { signal, onProgress, readText = (url) => loadText(url, { signal }) } = {}) {
  const tried = new Set();
  let failure;

  const read = async (url) => {
    if (tried.has(url)) return undefined;
    tried.add(url);
    try {
      return await readText(url);
    } catch (error) {
      if (error instanceof HttpError && error.status >= 400 && error.status < 500) return undefined;
      if (error instanceof BlockedError || error instanceof ConnectionError) failure ??= error;
      else if (!(error instanceof TypeError)) throw error;
      return undefined;
    }
  };
  const readProject = async (url) => {
    const text = await read(url);
    const data = text && parseProject(text);
    return data ? { data, base: folderOf(url), source: url, size: text.length } : undefined;
  };
  // Names of .json files, the likely ones first
  const jsonFiles = (text, base) =>
    [...text.matchAll(/["'`(=]([^"'`()\s<>]{1,300}?\.json)(?:\?[^"'`)\s]*)?["'`)]/gi)]
      .map(([, name]) => {
        try {
          return new URL(name, base).href;
        } catch {
          return undefined;
        }
      })
      .filter((url) => url && !/manifest|package|tsconfig|lang|locale/i.test(url))
      .sort((a, b) => /project/i.test(b) - /project/i.test(a))
      .slice(0, 6);

  const base = folderOf(address);
  if (/\.json$/i.test(new URL(address).pathname)) {
    const found = await readProject(address);
    if (found) return found;
  }
  const found = await readProject(`${base}project.json`);
  if (found) return found;
  if (failure) throw failure;

  onProgress?.("Looking for the project in the page");
  const pages = [address.split("#")[0]];
  for (let p = 0; p < pages.length && p < 3; p++) {
    const html = await read(pages[p]);
    if (!html) continue;
    for (const url of jsonFiles(html, pages[p])) {
      const project = await readProject(url);
      if (project) return project;
    }
    const inPage = findInScript(html);
    if (inPage) return { data: inPage, base: folderOf(pages[p]), source: pages[p], size: html.length };

    const page = new DOMParser().parseFromString(html, "text/html");
    const resolve = (elements, name) =>
      [...elements].map((e) => new URL(e.getAttribute(name), pages[p]).href);
    const scripts = resolve(page.querySelectorAll("script[src]"), "src")
      .concat(resolve(page.querySelectorAll('link[href$=".js"]'), "href"))
      .filter((url) => !/vendor|polyfill|jquery|bootstrap|analytics|gtag|cheat/i.test(url))
      .sort((a, b) => /app|main|index/i.test(b) - /app|main|index/i.test(a));
    for (const url of [...new Set(scripts)].slice(0, 6)) {
      const script = await read(url);
      if (!script) continue;
      const inScript = findInScript(script);
      if (inScript) return { data: inScript, base: folderOf(pages[p]), source: url, size: script.length };
      for (const file of jsonFiles(script, pages[p])) {
        const project = await readProject(file);
        if (project) return project;
      }
    }
    // A page that only shows the ICYOA in a frame
    pages.push(...resolve(page.querySelectorAll("iframe[src]"), "src").filter((u) => u.startsWith("http")));
  }
  if (failure) throw failure;
  throw new Error("No ICC project found. This one is probably custom made, so it only works online.");
}

const MEDIA = /\.(png|jpe?g|jfif|gif|webp|avif|svg|bmp|mp3|ogg|opus|wav|m4a|aac|flac|mp4|webm)([?#].*)?$/i;
const MEDIA_KEY = /(image|img|picture|icon|audio|sound)$/i;
const IN_TEXT = /(\ssrc\s*=\s*)(["'])([^"']+)\2|url\(\s*(["']?)([^"')]+)\4\s*\)/gi;
const EMBEDDED = /^data:((?:image|audio|video)\/[\w.+-]+);base64,/i;

function isFile(value, key) {
  if (value.length > 2000 || /[\n<>{}]/.test(value)) return false;
  if (MEDIA.test(value)) return !/\s{2}|, /.test(value);
  return MEDIA_KEY.test(key) && /^(https?:)?\/\/\S+$/i.test(value);
}

// Calls `replace(address)` for every file in the project, and puts its answer in place of the address
export function eachFile(project, replace) {
  const visit = (value, key) => {
    if (typeof value === "string") {
      if (value.length < 5) return value;
      if (EMBEDDED.test(value) || isFile(value.trim(), key)) return replace(value.trim()) ?? value;
      if (value.length < 500_000 && (value.includes("src") || value.includes("url("))) {
        return value.replace(IN_TEXT, (all, before, quote, src, mark = "", url) => {
          const address = (src ?? url).trim();
          if (/^(data|blob|about|javascript):|^#|youtube|youtu\.be/i.test(address)) return all;
          if (src !== undefined && /^https?:\/\/[^/]+\/embed/i.test(address)) return all;
          const found = replace(address.replaceAll("&amp;", "&"));
          if (!found) return all;
          return src !== undefined ? `${before}${quote}${found}${quote}` : `url(${mark}${found}${mark})`;
        });
      }
      return value;
    }
    if (Array.isArray(value)) {
      for (let i = 0; i < value.length; i++) value[i] = visit(value[i], key);
    } else if (value && typeof value === "object") {
      for (const name of Object.keys(value)) value[name] = visit(value[name], name);
    }
    return value;
  };
  visit(project, "");
}

export function titleOf(project) {
  for (const row of project.rows ?? []) {
    const title = new DOMParser().parseFromString(row.title ?? "", "text/html").body.textContent.trim();
    if (title && title !== "Row") return title.slice(0, 120);
  }
  return undefined;
}

export const extensionOf = (type) =>
  ({ jpeg: "jpg", "svg+xml": "svg", mpeg: "mp3", "x-icon": "ico" })[type.split("/")[1]] ??
  type.split("/")[1]?.replace(/\W.*/, "") ?? "bin";
