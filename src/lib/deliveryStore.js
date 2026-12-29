/**
 * What the delivery checklist keeps on the phone (#2012), so it survives a lost signal and a closed
 * browser: the queue of changes not yet sent (localStorage, one list per person and check), the last
 * check read (localStorage, per person and SOR) and photos waiting to go (IndexedDB).
 */
const QUEUE = "delivery-queue:";
const SNAPSHOT = "delivery-snapshot:";

const queueKey = (userId, checkId) => `${QUEUE}${userId}:${checkId}`;

function readJson(key, fallback) {
  try {
    return JSON.parse(window.localStorage.getItem(key)) ?? fallback;
  } catch {
    return fallback;
  }
}

export const readQueue = (userId, checkId) => readJson(queueKey(userId, checkId), []);

/** Throws when the phone won't keep it, so the screen can say so. */
export function writeQueue(userId, checkId, ops) {
  if (ops.length === 0) window.localStorage.removeItem(queueKey(userId, checkId));
  else window.localStorage.setItem(queueKey(userId, checkId), JSON.stringify(ops));
}

/** The checks this person still has changes waiting for, on any SOR. */
export function queuedCheckIds(userId) {
  const prefix = queueKey(userId, "");
  const ids = [];
  for (let i = 0; i < window.localStorage.length; i++) {
    const key = window.localStorage.key(i);
    if (key?.startsWith(prefix)) ids.push(key.slice(prefix.length));
  }
  return ids;
}

export const readSnapshot = (userId, opportunityId) => readJson(`${SNAPSHOT}${userId}:${opportunityId}`, null);

export function writeSnapshot(userId, opportunityId, data) {
  try {
    if (data) window.localStorage.setItem(`${SNAPSHOT}${userId}:${opportunityId}`, JSON.stringify(data));
    else window.localStorage.removeItem(`${SNAPSHOT}${userId}:${opportunityId}`);
  } catch {
    // A full phone only loses the offline copy of the list; queued changes are written separately.
  }
}

// Photos. Without IndexedDB (a private window) they are held in memory until the page closes.
const memory = new Map();
const DB_NAME = "delivery-photos";
const STORE = "waiting";

function withStore(mode, work) {
  return new Promise((resolve, reject) => {
    const open = window.indexedDB.open(DB_NAME, 1);
    open.onupgradeneeded = () => open.result.createObjectStore(STORE);
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
      const db = open.result;
      const tx = db.transaction(STORE, mode);
      const request = work(tx.objectStore(STORE));
      tx.oncomplete = () => {
        db.close();
        resolve(request.result);
      };
      tx.onerror = tx.onabort = () => {
        db.close();
        reject(tx.error);
      };
    };
  });
}

export async function putPhoto(id, blob) {
  if (!window.indexedDB) return void memory.set(id, blob);
  await withStore("readwrite", (store) => store.put(blob, id));
}

export async function getPhoto(id) {
  if (!window.indexedDB) return memory.get(id) ?? null;
  return (await withStore("readonly", (store) => store.get(id))) ?? null;
}

export async function deletePhoto(id) {
  if (!window.indexedDB) return void memory.delete(id);
  await withStore("readwrite", (store) => store.delete(id));
}
