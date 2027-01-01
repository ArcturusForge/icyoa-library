// IndexedDB: `games` is the library, `builds` holds saved picks, `snapshots` what those picks look
// like, and `kv` everything else.
let opened;

function open() {
  opened ??= new Promise((resolve, reject) => {
    const request = indexedDB.open("icyoa-library", 2);
    request.onupgradeneeded = ({ oldVersion }) => {
      const db = request.result;
      if (oldVersion < 1) {
        db.createObjectStore("games", { keyPath: "id" });
        db.createObjectStore("builds", { keyPath: "id" }).createIndex("game", "game");
        db.createObjectStore("kv");
      }
      if (oldVersion < 2) db.createObjectStore("snapshots", { keyPath: "id" });
    };
    request.onsuccess = () => {
      // iOS can close the connection of an app in the background
      request.result.onclose = () => (opened = undefined);
      request.result.onversionchange = () => request.result.close();
      resolve(request.result);
    };
    request.onerror = () => {
      opened = undefined;
      reject(request.error);
    };
  });
  return opened;
}

async function run(store, mode, action, again = true) {
  try {
    const db = await open();
    return await new Promise((resolve, reject) => {
      const transaction = db.transaction(store, mode);
      const request = action(transaction.objectStore(store));
      transaction.oncomplete = () => resolve(request?.result);
      transaction.onerror = transaction.onabort = () => reject(transaction.error);
    });
  } catch (error) {
    if (!again || error?.name !== "InvalidStateError") throw error;
    opened = undefined;
    return run(store, mode, action, false);
  }
}

export const all = (store) => run(store, "readonly", (s) => s.getAll());
export const get = (store, id) => run(store, "readonly", (s) => s.get(id));
export const put = (store, value) => run(store, "readwrite", (s) => s.put(value));
export const remove = (store, id) => run(store, "readwrite", (s) => s.delete(id));
export const buildsOf = (game) => run("builds", "readonly", (s) => s.index("game").getAll(game));
export const getValue = (key) => run("kv", "readonly", (s) => s.get(key));
export const setValue = (key, value) => run("kv", "readwrite", (s) => s.put(value, key));
