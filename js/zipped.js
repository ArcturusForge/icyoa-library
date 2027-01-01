// Finding an ICYOA inside a zip file.
import { HttpError, load } from "./net.js";
import { findInScript, parseProject } from "./project.js";

export const LOCAL = "https://file.invalid/";

export const typeOf = (name) =>
  ({ jpg: "image/jpeg", jpeg: "image/jpeg", svg: "image/svg+xml", mp3: "audio/mpeg" })[
    name.split(".").at(-1).toLowerCase()
  ] ?? `image/${name.split(".").at(-1).toLowerCase()}`;

// `base` is where the ICYOA is on the web. Files that the zip lacks are read from there.
export async function findInZip(files, base = LOCAL, signal) {
  const names = [...files.keys()];
  const depth = (name) => name.split("/").length;
  const candidates = names
    .filter((name) => /\.(json|js|html?)$/i.test(name) && !/vendor|manifest|package/i.test(name))
    .sort(
      (a, b) =>
        /project\.json$/i.test(b) - /project\.json$/i.test(a) ||
        /\.json$/i.test(b) - /\.json$/i.test(a) ||
        depth(a) - depth(b),
    );
  let failure;
  for (const name of candidates.slice(0, 30)) {
    const content = await files
      .get(name)()
      .then((file) => file.text())
      .catch((error) => void (failure ??= error));
    if (content === undefined) continue;
    const data = /\.json$/i.test(name) ? parseProject(content) : findInScript(content);
    if (!data) continue;
    let folder = name.slice(0, name.lastIndexOf("/") + 1);
    if (/\.js$/i.test(name)) folder = folder.replace(/(js|assets|scripts)\/$/i, "");
    const read = async (url) => {
      if (url.startsWith(base)) {
        const path = folder + decodeURIComponent(url.slice(base.length).replace(/[?#].*$/, ""));
        const found = files.has(path) ? path : names.find((n) => n.toLowerCase() === path.toLowerCase());
        if (found) return new Response(await files.get(found)(), { headers: { "content-type": typeOf(found) } });
        if (base === LOCAL) throw new HttpError(404, url);
      }
      return load(url, { signal });
    };
    return { data, base, size: content.length, read };
  }
  if (failure) throw failure;
  return undefined;
}
