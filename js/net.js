// Reading files of other sites. Browsers only allow that when a site agrees to it: cyoa.cafe and
// GitHub Pages do, Neocities doesn't. For the others the user can set up a relay (see /relay).
let relay = "";
export const setRelay = (url) => (relay = url.trim());

export class BlockedError extends Error {}
export class OfflineError extends Error {}
export class ConnectionError extends TypeError {}
// Connections that break halfway only differ from other errors in their words
export const isConnectionError = (error) =>
  error instanceof ConnectionError ||
  (error instanceof TypeError && /network|load failed|failed to fetch|connection/i.test(error.message));
export class HttpError extends Error {
  constructor(status, url) {
    super(status === 404 ? "File not found" : `The site answered with error ${status}`);
    this.status = status;
    this.url = url;
  }
}

const NEVER_DIRECT = /(^|\.)(neocities\.org|itch\.io|itch\.zone)$/;
// These agree, so a failed connection is just that
const ALWAYS_OPEN = /(^|\.)(cyoa\.cafe|archive\.org|docs\.google\.com|raw\.githubusercontent\.com)$/;
const blockedHosts = new Set();
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function attempt(address, options) {
  for (let tries = 0; ; tries++) {
    let response;
    try {
      response = await fetch(address, { credentials: "omit", referrerPolicy: "no-referrer", ...options });
    } catch (error) {
      if (error.name === "AbortError") throw error;
      if (!navigator.onLine) throw new OfflineError("You're offline");
      if (tries >= 1) throw new ConnectionError(error.message);
    }
    if (response?.ok) return response;
    if (response && response.status < 500 && response.status !== 429) {
      throw new HttpError(response.status, address);
    }
    if (tries >= 3) throw new HttpError(response?.status ?? 0, address);
    const seconds = Number(response?.headers.get("retry-after")) || 2 ** tries;
    await wait(Math.min(seconds, 20) * 1000);
  }
}

// Whether a site is known to agree. Of most others that only shows when trying.
const KNOWN_OPEN = /(^|\.)(cyoa\.cafe|github\.io|archive\.org)$/;
export const isOpen = (url) => Boolean(relay) || KNOWN_OPEN.test(new URL(url).host);
export const canRead = (url) => Boolean(relay) || !NEVER_DIRECT.test(new URL(url).host);

export async function load(url, options = {}) {
  const { host } = new URL(url);
  if (!NEVER_DIRECT.test(host) && !blockedHosts.has(host)) {
    try {
      return await attempt(url, options);
    } catch (error) {
      // A site that doesn't agree looks like a failed connection
      if (!(error instanceof TypeError) || ALWAYS_OPEN.test(host)) throw error;
      blockedHosts.add(host);
      setTimeout(() => blockedHosts.delete(host), 60_000);
    }
  }
  if (!relay) throw new BlockedError(`${host} doesn't let other apps download its files`);
  const address = new URL(relay);
  address.searchParams.set("url", url);
  return attempt(address.href, options);
}

// Whether a relay answers and can read Neocities. Gives the reason when it can't.
export async function tryRelay(address) {
  const test = new URL(address);
  test.searchParams.set("url", "https://neocities.org/");
  let response;
  try {
    response = await fetch(test, { credentials: "omit", referrerPolicy: "no-referrer" });
  } catch {
    return "Nothing answers at that address, or it isn't set up for this app";
  }
  if (response.ok) return undefined;
  const reason = (await response.text().catch(() => "")).slice(0, 80);
  if (reason === "Wrong key") return "The relay has a different key";
  return `The relay answered with error ${response.status}${/^[\w ']+$/.test(reason) ? `: ${reason}` : ""}`;
}

export async function loadText(url, options) {
  return (await load(url, options)).text();
}

// Pictures of sites that don't agree can still be shown, so they can be kept without being read
export async function loadPicture(url, signal) {
  await new Promise((resolve, reject) => {
    const image = new Image();
    image.referrerPolicy = "no-referrer";
    image.onload = resolve;
    image.onerror = () => reject(new Error("Picture not found"));
    image.src = url;
  });
  return fetch(url, { mode: "no-cors", credentials: "omit", referrerPolicy: "no-referrer", signal });
}
