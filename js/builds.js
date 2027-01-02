// Builds that can be looked at without their ICYOA. Each one keeps its own text, small pictures for
// the overview, and big ones for looking at a single pick.
import * as db from "./db.js";
import { bigPictures, bigPicture, games, newId, saveBuild } from "./library.js";

const loadImage = (src) =>
  new Promise((resolve, reject) => {
    const image = new Image();
    image.onload = () => resolve(image);
    image.onerror = reject;
    image.src = src;
  });

async function shrink(src, width, tallest = width * 2, encode = (canvas) => canvas.toDataURL("image/jpeg", 0.8)) {
  try {
    const image = await loadImage(src);
    if (!image.naturalWidth) return undefined;
    const scale = Math.min(1, width / image.naturalWidth);
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(image.naturalWidth * scale));
    // Very tall pictures only keep their top
    canvas.height = Math.max(1, Math.min(Math.round(image.naturalHeight * scale), tallest));
    const context = canvas.getContext("2d");
    context.fillStyle = "#221c2f";
    context.fillRect(0, 0, canvas.width, canvas.height);
    context.drawImage(image, 0, 0, canvas.width, image.naturalHeight * scale);
    return await encode(canvas);
  } catch {
    // Gone, or from a site that doesn't let apps copy its pictures
    return undefined;
  }
}

const LIGHT = 700_000;
const BIG = 1024;

// The picture as it is, unless it's heavy or wider than it needs to be
async function keepBig(address, src) {
  try {
    const response = await fetch(src);
    let blob = response.ok ? await response.blob() : undefined;
    if (!blob?.size || /^text\//.test(blob.type)) return false;
    if (!/gif|svg/.test(blob.type)) {
      const own = URL.createObjectURL(blob);
      const toBlob = (canvas) => new Promise((resolve) => canvas.toBlob(resolve, "image/jpeg", 0.85));
      const wide = await loadImage(own).then((image) => image.naturalWidth > BIG, () => false);
      const smaller = (wide || blob.size > LIGHT) && (await shrink(own, BIG, 8000, toBlob));
      URL.revokeObjectURL(own);
      if (smaller && smaller.size < blob.size) blob = smaller;
    }
    await (await bigPictures()).put(address, new Response(blob, { headers: { "content-type": blob.type } }));
    return true;
  } catch {
    return false;
  }
}

const origin = (game) => ({
  title: game.title, author: game.author, rating: game.rating, cafe: game.cafe, url: game.url,
});

// `rows` is what the player sees: [{ title, picks: [{ title, text, times, image }] }]
export async function keepBuild(game, build, rows, coverSource) {
  const id = build.id ?? newId();
  const full = await saveBuild(game, { ...build, id, from: { ...build.from, ...origin(game) } });
  const sources = new Map();
  const folder = new URL(`play/${game.id}/`, location.href);
  const list = rows.map((row) => ({
    title: row.title,
    picks: row.picks.map((pick) => {
      const image = pick.image ? new URL(pick.image, folder).href : undefined;
      if (image) sources.set(image, undefined);
      return { ...pick, image };
    }),
  }));
  const before = await db.get("snapshots", id);
  if (!before) await db.put("snapshots", { id, rows: list.map((row) => ({ ...row, picks: row.picks.map((p) => ({ ...p, image: undefined })) })) });
  let n = 0;
  for (const source of sources.keys()) {
    const big = (await keepBig(bigPicture(id, n), source)) ? n : undefined;
    sources.set(source, { image: await shrink(source, 360), big });
    n++;
  }
  const cover = coverSource && (await shrink(new URL(coverSource, location.href).href, 200));
  // Deleted or renamed in the meantime
  const now = await db.get("builds", id);
  if (!now) {
    for (let i = 0; i < n; i++) await (await bigPictures()).delete(bigPicture(id, i));
    return full;
  }
  for (const row of list) for (const pick of row.picks) Object.assign(pick, { image: undefined, ...sources.get(pick.image) });
  await db.put("snapshots", { id, rows: list, big: n });
  const done = { ...now, from: { ...now.from, cover } };
  await db.put("builds", done);
  return done;
}

export const contents = (build) => db.get("snapshots", build.id);

// Without contents, or from before the big pictures were kept. Something that looks different now,
// because the ICYOA changed, stays as it was.
export async function isIncomplete(build, rows) {
  const snapshot = await contents(build);
  const names = (list) => JSON.stringify(list.map((row) => row.picks.map(({ title }) => title)));
  return !snapshot || (snapshot.big === undefined && names(snapshot.rows) === names(rows));
}

export async function bigPictureOf(build, pick) {
  const found = pick.big !== undefined && (await (await bigPictures()).match(bigPicture(build.id, pick.big)));
  return found ? found.blob() : undefined;
}

export async function allBuilds() {
  return (await db.all("builds")).filter((build) => !build.auto);
}

export const gameOf = (build) => games.get(build.game);

export function asText(build, rows) {
  const from = build.from ?? gameOf(build) ?? {};
  return [
    build.name,
    [from.title, from.author && `by ${from.author}`].filter(Boolean).join(" "),
    build.points,
    ...(rows ?? []).map(({ title, picks }) => `\n${title}\n${picks.map((p) => `• ${p.title}${p.times > 1 ? ` ×${p.times}` : ""}`).join("\n")}`),
    build.notes && `\n${build.notes}`,
    build.code && `\nBuild code: ${build.code}`,
  ].filter(Boolean).join("\n");
}

// Draws a build as one or more pictures. Phones can't make very tall ones.
const WIDTH = 1080;
const EDGE = 48;
const TALLEST = 11_000;
const FONT = "system-ui, -apple-system, sans-serif";

export async function asPictures(build, rows, { details = false } = {}) {
  const ruler = document.createElement("canvas").getContext("2d");
  const wrap = (text, font, width, most = Infinity) => {
    ruler.font = font;
    const lines = [];
    for (const part of String(text).split("\n")) {
      let line = "";
      for (const word of part.split(/\s+/)) {
        const longer = line ? `${line} ${word}` : word;
        if (ruler.measureText(longer).width <= width) {
          line = longer;
          continue;
        }
        if (line) lines.push(line);
        line = word;
        // Words without spaces, such as Korean or Chinese text
        while (ruler.measureText(line).width > width) {
          let end = line.length - 1;
          while (end > 1 && ruler.measureText(line.slice(0, end)).width > width) end--;
          lines.push(line.slice(0, end));
          line = line.slice(end);
        }
      }
      if (line) lines.push(line);
    }
    if (lines.length > most) {
      lines.length = most;
      lines[most - 1] = `${lines[most - 1].slice(0, -1)}…`;
    }
    return lines;
  };

  const blocks = []; // { height, draw(context, y) }
  const words = (text, size, { weight = 400, color = "#f3eef9", after = 0, most } = {}) => {
    const font = `${weight} ${size}px ${FONT}`;
    for (const [i, line] of wrap(text, font, WIDTH - EDGE * 2, most).entries()) {
      blocks.push({ height: size * 1.35, draw: (c, y) => ((c.font = font), (c.fillStyle = color), c.fillText(line, EDGE, y + size)), glue: i >= 0 });
    }
    if (after) blocks.push({ height: after, draw: () => {} });
  };
  const from = build.from ?? gameOf(build) ?? {};
  words(build.name, 54, { weight: 700, after: 4, most: 4 });
  words([from.title, from.author && `by ${from.author}`].filter(Boolean).join(" "), 30, { color: "#ab9fc0", most: 3 });
  if (build.points) words(build.points, 30, { weight: 600, color: "#ffb13d", most: 4 });
  if (build.notes) words(build.notes, 28, { most: 12 });

  const pictures = new Map();
  for (const row of rows) for (const pick of row.picks) {
    if (pick.image && !pictures.has(pick.image)) pictures.set(pick.image, await loadImage(pick.image).catch(() => undefined));
  }
  const fitted = (c, image, x, y, w, height) => {
    const scale = Math.max(w / image.naturalWidth, height / image.naturalHeight);
    const sw = w / scale;
    const sh = height / scale;
    c.save();
    c.beginPath();
    c.roundRect ? c.roundRect(x, y, w, height, 14) : c.rect(x, y, w, height);
    c.clip();
    c.drawImage(image, (image.naturalWidth - sw) / 2, Math.max(0, (image.naturalHeight - sh) / 4), sw, sh, x, y, w, height);
    c.restore();
  };
  const box = (c, x, y, w, height) => {
    c.fillStyle = "#2e2640";
    c.beginPath();
    c.roundRect ? c.roundRect(x, y, w, height, 18) : c.rect(x, y, w, height);
    c.fill();
  };

  for (const row of rows) {
    blocks.push({ height: 34, draw: () => {} });
    words(row.title, 34, { weight: 700, after: 12, most: 2 });
    const nameOf = (pick) => `${pick.title}${pick.times > 1 ? ` ×${pick.times}` : ""}`;
    if (details) {
      for (const pick of row.picks) {
        const image = pictures.get(pick.image);
        const left = image ? 250 : 0;
        const width = WIDTH - EDGE * 2 - 48 - left;
        const title = wrap(nameOf(pick), `600 28px ${FONT}`, width, 3);
        const text = wrap(pick.text ?? "", `400 23px ${FONT}`, width, 14);
        const height = Math.max(image ? 218 : 0, 44 + title.length * 37 + text.length * 31);
        blocks.push({
          height: height + 16,
          draw: (c, y) => {
            box(c, EDGE, y, WIDTH - EDGE * 2, height);
            if (image) fitted(c, image, EDGE + 18, y + 18, 220, 182);
            c.fillStyle = "#f3eef9";
            c.font = `600 28px ${FONT}`;
            title.forEach((line, i) => c.fillText(line, EDGE + 24 + left, y + 46 + i * 37));
            c.fillStyle = "#cfc5de";
            c.font = `400 23px ${FONT}`;
            text.forEach((line, i) => c.fillText(line, EDGE + 24 + left, y + 42 + title.length * 37 + i * 31));
          },
        });
      }
    } else {
      const COLUMNS = 3;
      const width = (WIDTH - EDGE * 2 - 16 * (COLUMNS - 1)) / COLUMNS;
      for (let i = 0; i < row.picks.length; i += COLUMNS) {
        const cards = row.picks.slice(i, i + COLUMNS).map((pick) => ({
          image: pictures.get(pick.image),
          title: wrap(nameOf(pick), `600 25px ${FONT}`, width - 32, 4),
        }));
        const top = cards.some(({ image }) => image) ? 200 : 0;
        const height = top + 34 + Math.max(...cards.map(({ title }) => title.length)) * 32;
        blocks.push({
          height: height + 16,
          draw: (c, y) =>
            cards.forEach((card, n) => {
              const x = EDGE + n * (width + 16);
              box(c, x, y, width, height);
              if (card.image) fitted(c, card.image, x + 8, y + 8, width - 16, top - 8);
              c.fillStyle = "#f3eef9";
              c.font = `600 25px ${FONT}`;
              card.title.forEach((line, l) => c.fillText(line, x + 16, y + top + 38 + l * 32));
            }),
        });
      }
    }
  }

  const pages = [[]];
  let height = 0;
  for (const block of blocks) {
    if (height + block.height > TALLEST && pages.at(-1).length > 0) {
      pages.push([]);
      height = 0;
    }
    pages.at(-1).push(block);
    height += block.height;
  }
  const result = [];
  for (const page of pages) {
    const canvas = document.createElement("canvas");
    canvas.width = WIDTH;
    canvas.height = Math.ceil(page.reduce((sum, block) => sum + block.height, EDGE * 2));
    const context = canvas.getContext("2d");
    context.fillStyle = "#171320";
    context.fillRect(0, 0, canvas.width, canvas.height);
    let y = EDGE;
    for (const block of page) {
      block.draw(context, y);
      y += block.height;
    }
    result.push(await new Promise((resolve, reject) => canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error("The picture is too big for this device"))), "image/png")));
    // Phones hold on to the memory of a canvas until it is emptied
    canvas.width = canvas.height = 0;
  }
  return result;
}
