/**
 * Tiny IndexedDB wrapper for this device's offline data (browser only).
 * Stores: queue (offline Quick Capture ops), library (titles you chose to keep offline),
 * posters (their artwork as blobs), meta (device id, last sync).
 */
const DB_NAME = "specular-device";
const DB_VERSION = 1;
export type StoreName = "queue" | "library" | "posters" | "meta";

let opening: Promise<IDBDatabase> | null = null;

export function idbAvailable(): boolean {
  return typeof indexedDB !== "undefined";
}

export function openDevice(): Promise<IDBDatabase> {
  if (opening) return opening;
  opening = new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains("queue")) db.createObjectStore("queue", { keyPath: "opId" });
      if (!db.objectStoreNames.contains("library")) db.createObjectStore("library", { keyPath: "id" });
      if (!db.objectStoreNames.contains("posters")) db.createObjectStore("posters");
      if (!db.objectStoreNames.contains("meta")) db.createObjectStore("meta");
    };
    req.onsuccess = () => {
      const db = req.result;
      db.onversionchange = () => {
        db.close();
        opening = null;
      };
      resolve(db);
    };
    req.onerror = () => {
      opening = null;
      reject(req.error);
    };
  });
  return opening;
}

function tx<T>(store: StoreName, mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest<T> | void): Promise<T | undefined> {
  return openDevice().then(
    (db) =>
      new Promise<T | undefined>((resolve, reject) => {
        const t = db.transaction(store, mode);
        const r = fn(t.objectStore(store));
        let out: T | undefined;
        if (r) r.onsuccess = () => (out = r.result);
        t.oncomplete = () => resolve(out);
        t.onerror = () => reject(t.error);
        t.onabort = () => reject(t.error);
      }),
  );
}

export const idb = {
  get: <T>(store: StoreName, key: IDBValidKey) => tx<T>(store, "readonly", (s) => s.get(key) as IDBRequest<T>),
  all: <T>(store: StoreName) => tx<T[]>(store, "readonly", (s) => s.getAll() as IDBRequest<T[]>).then((v) => v ?? []),
  put: (store: StoreName, value: unknown, key?: IDBValidKey) => tx(store, "readwrite", (s) => (key === undefined ? s.put(value) : s.put(value, key))).then(() => undefined),
  del: (store: StoreName, key: IDBValidKey) => tx(store, "readwrite", (s) => s.delete(key)).then(() => undefined),
  clear: (store: StoreName) => tx(store, "readwrite", (s) => s.clear()).then(() => undefined),
};

/** Random url-safe id (ops, device). */
export function randomId(bytes = 16): string {
  const a = new Uint8Array(bytes);
  crypto.getRandomValues(a);
  return btoa(String.fromCharCode(...a)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export async function deviceId(): Promise<string> {
  const have = await idb.get<string>("meta", "deviceId");
  if (have) return have;
  const id = randomId(12);
  await idb.put("meta", id, "deviceId");
  return id;
}
