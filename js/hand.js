// Getting an ICYOA from a site that doesn't let apps read its files, such as Neocities. The user
// fetches the files it asks for, through the share menu, by copying, or with a shortcut.
import { takeHanded } from "./files.js";
import { findInScript, folderOf, parseProject } from "./project.js";
import { copy, h, sheet, toast } from "./ui.js";

const NAME = "ICYOA";
const TEST = new URL("shortcut-test.json", location.href).href;
const PENDING = "handing";
const isApple = /iPhone|iPad|Macintosh/.test(navigator.userAgent);
const runShortcut = (address) => `shortcuts://run-shortcut?name=${NAME}&input=text&text=${encodeURIComponent(address)}`;
// A link always opens the Shortcuts app. From the share sheet the shortcut runs on top of this one.
const canShare = typeof navigator.share === "function";
const shareAddress = (address) =>
  navigator.share({ url: address }).catch((error) => {
    if (error.name !== "AbortError") toast("The share sheet didn't open");
  });
const nameOf = (address) => decodeURIComponent(new URL(address).pathname.split("/").at(-1)) || "the page";
const projectOf = (game) =>
  /\.json$/i.test(new URL(game.url).pathname) ? game.url.replace(/[?#].*$/, "") : `${folderOf(game.url)}project.json`;
const isPage = (text) => /^\s*(<!--[\s\S]*?-->\s*)?<(!doctype|html|head)/i.test(text);

// Safari asks for permission with a small bubble, and only gives text. Copy in the share menu copies
// a file, which at most arrives by pasting in a box. What gets pasted is never shown, because drawing
// that much text is slow.
async function everythingCopied() {
  if (!navigator.clipboard.read) return navigator.clipboard.readText();
  const texts = [];
  for (const item of await navigator.clipboard.read()) {
    // Plain text first. Anything else is only of use when it is text as well, like a copied JSON file.
    for (const type of [...item.types].sort((a, b) => (b === "text/plain") - (a === "text/plain"))) {
      if (/^image\//.test(type) || type === "text/uri-list") continue;
      const text = await item.getType(type).then((blob) => blob.text()).catch(() => "");
      if (text.trim()) texts.push(text);
    }
  }
  return texts.find((text) => parseProject(text)) ?? texts[0] ?? "";
}

async function readClipboard() {
  let hint = "Hold in the box and choose Paste.";
  try {
    const text = await everythingCopied();
    if (text.trim()) return text;
    hint = "You copied a file, and your device doesn't hand those to web apps. Use Save to Files instead of Copy, or the copy shortcut. You can also try holding in this box and choosing Paste.";
  } catch {
    // Not allowed, or not possible here
  }
  return new Promise((resolve) => {
    const box = h("div", { className: "field pastebox", contentEditable: "true", role: "textbox", ariaLabel: "Paste here" });
    const { close } = sheet("Paste", () => [h("p", {}, hint), box], () => resolve(undefined));
    box.addEventListener("beforeinput", (event) => event.preventDefault());
    box.addEventListener("paste", (event) => {
      event.preventDefault();
      const [file] = event.clipboardData.files;
      resolve(file ? file.text() : event.clipboardData.getData("text/plain"));
      close();
    });
    box.focus();
  });
}

const chosenFile = () =>
  new Promise((resolve) => {
    const input = h("input", { type: "file", hidden: true, onchange: () => (input.remove(), resolve(input.files[0])) });
    document.body.append(input);
    input.click();
  });

function remember(value) {
  try {
    if (value) localStorage.setItem(PENDING, JSON.stringify({ ...value, at: Date.now() }));
    else localStorage.removeItem(PENDING);
  } catch {
    // Only a convenience
  }
}

// Phones may close the app while the user is fetching a file
export function unfinished() {
  try {
    const saved = JSON.parse(localStorage.getItem(PENDING));
    remember();
    return saved && Date.now() - saved.at < 20 * 60_000 ? saved : undefined;
  } catch {
    return undefined;
  }
}

export function handOver(game, { settings, set, skipped = [] }) {
  const handed = new Map(skipped.map((address) => [address, undefined]));
  const first = projectOf(game);
  let wanted = first;
  let byShare = !settings.shortcut;
  let busy = false;
  const keepPlace = () => remember({ id: game.id, skipped: [...handed].filter(([, text]) => text === undefined).map(([address]) => address) });

  const view = sheet("Get by hand", (close, draw) => {
    const next = async () => {
      busy = true;
      draw();
      try {
        const address = await takeHanded(game, handed);
        busy = false;
        if (!address) {
          close();
          return toast("Ready to play");
        }
        wanted = address;
        keepPlace();
        draw();
        return toast(`Not in there. Now get ${nameOf(wanted)}`);
      } catch (error) {
        console.warn(error);
        busy = false;
        handed.clear();
        wanted = first;
        draw();
        return toast(error?.name === "QuotaExceededError" ? "Your device has no space left for this" : error.message);
      }
    };
    const give = (text) => {
      if (text === undefined) return undefined;
      if (!text.trim()) return toast("No text was copied. Try copying it again.");
      if (parseProject(text)) handed.set(first, text);
      else if (/\.(json|js)$/i.test(new URL(wanted).pathname) && isPage(text)) handed.set(wanted, undefined); // its "not found" page
      else if (/\.json$/i.test(new URL(wanted).pathname)) {
        if (!findInScript(text)) return toast(/^\s*\{/.test(text) ? "Only a part of the file was copied. Try again, or save it as a file." : `That isn't ${nameOf(wanted)}. Copy it again.`);
        handed.set(wanted, undefined);
        handed.set(first, JSON.stringify(findInScript(text)));
      } else if (!/\.js$/i.test(new URL(wanted).pathname) && !isPage(text)) return toast("That has only the words of the page, not its code. This one can't be fetched by hand.");
      else handed.set(wanted, text);
      return next();
    };
    const paste = async () => give(await readClipboard());
    const choose = async () => {
      const file = await chosenFile();
      if (file) await give(await file.text());
    };
    if (busy) return h("p", { className: "sub" }, "Looking through it and fetching the pictures. This can take a moment.");

    const isFirst = wanted === first;
    const name = nameOf(wanted);
    const notThere = h("button", { className: "chip", onclick: () => (handed.set(wanted, undefined), next()) }, "It says not found");
    // A browser shows a page, but not its code
    const needsShortcut = !/\.(json|js)$/i.test(new URL(wanted).pathname);
    if (needsShortcut && !settings.shortcut) {
      return [
        h("p", {}, "This one keeps its project inside the page, where the share menu can't get it. The copy shortcut may be able to."),
        isApple && h("button", { className: "button main", onclick: () => shortcutSheet({ settings, set, done: () => ((byShare = false), draw()) }) }, "Set up the shortcut"),
      ];
    }
    if (!byShare || needsShortcut) {
      return [
        h("p", {}, isFirst ? "Copy the file, come back, and paste it here. The pictures are then fetched for you." : `This one keeps its project somewhere else. Do the same for ${name}.`),
        h("ol", { className: "steps" },
          settings.shortcutStays && canShare
            ? h("li", {}, h("button", { className: "button main", onclick: () => (keepPlace(), shareAddress(wanted)) }, `Copy ${name}`), h("p", { className: "sub" }, `Pick ${NAME} in the list that opens. Wait until it's done.`))
            : h("li", {}, h("a", { className: "button main", href: runShortcut(wanted), onclick: keepPlace }, `Copy ${name}`), h("p", { className: "sub" }, "Your shortcut opens and gets it. When it's done, tap the small arrow at the top left to come back.")),
          h("li", {}, h("button", { className: "button main", onclick: paste }, "Paste")),
        ),
        h("div", { className: "chips" },
          !needsShortcut && notThere,
          !needsShortcut && h("button", { className: "chip", onclick: () => ((byShare = true), draw()) }, "Save as a file instead"),
          canShare && h("button", { className: "chip", onclick: () => staySheet({ settings, set, done: draw }) }, settings.shortcutStays ? "Not in the list?" : "Stay in this app"),
          h("button", { className: "chip", onclick: () => shortcutSheet({ settings, set, done: draw }) }, "Fix the shortcut")),
      ];
    }
    return [
      h("p", {}, isFirst ? "This site only shows its files to people, not to apps. So get the file yourself and hand it over. The pictures are then fetched for you." : `This one keeps its project somewhere else. Do the same for ${name}.`),
      h("ol", { className: "steps" },
        h("li", {}, h("a", { className: "button main", href: wanted, target: "_blank", rel: "noopener", onclick: keepPlace }, `Open ${name}`), h("p", { className: "sub" }, "When you see its text, tap Share, then Save to Files. Not Copy, which copies it as a file. Then close it to come back here.")),
        h("li", {}, h("button", { className: "button main", onclick: choose }, "Choose the saved file")),
      ),
      h("div", { className: "chips" }, notThere, h("button", { className: "chip", onclick: paste }, "Paste instead")),
      isApple && (settings.shortcut
        ? h("button", { className: "chip", style: "justify-self:start", onclick: () => ((byShare = false), draw()) }, "Use the shortcut")
        : h("div", { className: "notice", style: "margin:0" }, h("p", {}, "Copy and paste is quicker: a shortcut can copy the file for you, without the share menu or Files."), h("button", { className: "chip on", style: "justify-self:start", onclick: () => shortcutSheet({ settings, set, done: () => ((byShare = false), draw()) }) }, "Set it up once"))),
    ];
  }, () => remember());
  return view;
}

function staySheet({ settings, set, done }) {
  const choose = async (close, shortcutStays) => {
    await set({ shortcutStays });
    close();
    done();
  };
  return sheet("Stay in this app", (close) => [
    h("p", {}, "From the share sheet, the shortcut runs without opening the Shortcuts app. Switch that on once:"),
    h("ol", { className: "steps" },
      h("li", {}, h("a", { className: "chip on", href: `shortcuts://open-shortcut?name=${NAME}` }, "Open the shortcut")),
      h("li", {}, h("p", {}, "Tap the ⓘ button for its details, and turn on Show in Share Sheet"), h("p", { className: "sub" }, "Then tap Done and come back.")),
      h("li", {}, h("button", { className: "chip on", onclick: () => choose(close, true) }, settings.shortcutStays ? "It's on" : "Use the share sheet")),
    ),
    h("p", { className: "sub" }, `If ${NAME} isn't in the list, scroll down to Edit Actions and add it. There you can also move it to the top.`),
    settings.shortcutStays && h("button", { className: "chip", style: "justify-self:start", onclick: () => choose(close, false) }, "Go back to opening Shortcuts"),
  ]);
}

export function shortcutSheet({ settings, set, done }) {
  const check = async (close) => {
    const text = await readClipboard();
    if (text === undefined) return undefined;
    if (!/"icyoaShortcut"/.test(text)) {
      return toast(text.trim() ? "That's something else. Run the test first, then paste." : "No text was copied. Check that Get Text from Input comes before Copy to Clipboard.");
    }
    await set({ shortcut: true });
    close();
    toast("The shortcut works");
    return done?.();
  };
  return sheet("Copy shortcut", (close) => [
    h("p", {}, "A shortcut can get files that this app can't. You make it once, and then it takes two taps per ICYOA."),
    h("ol", { className: "steps" },
      h("li", {}, h("a", { className: "chip on", href: "shortcuts://create-shortcut" }, "Create a shortcut"), h("p", { className: "sub" }, "This opens the Shortcuts app with an empty one.")),
      h("li", {}, h("p", {}, "Add these three actions, in this order"), h("p", { className: "sub" }, "Type each name in the search box."),
        h("ul", { className: "names" }, ["Get Contents of URL", "Get Text from Input", "Copy to Clipboard"].map((name) => h("li", {}, name)))),
      h("li", {}, h("p", {}, "In the first one, tap the blue URL and pick Shortcut Input"), h("p", { className: "sub" }, "It's above the keyboard. The other two fill themselves in.")),
      h("li", {}, h("p", {}, `Tap the name at the top, choose Rename, and call it ${NAME}`), h("button", { className: "chip", onclick: () => copy(NAME, "Name copied") }, "Copy the name")),
      h("li", {}, h("a", { className: "chip on", href: runShortcut(TEST) }, "Test it"), h("p", { className: "sub" }, "Allow what it asks. Then come back and paste.")),
      h("li", {}, h("button", { className: "chip on", onclick: () => check(close) }, "Paste to check")),
    ),
    settings.shortcut && h("button", { className: "chip", style: "justify-self:start", onclick: async () => (await set({ shortcut: false }), close(), done?.()) }, "Stop using the shortcut"),
  ]);
}
