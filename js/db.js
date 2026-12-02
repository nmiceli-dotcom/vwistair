// IndexedDB storage — everything lives on the device first.
// Photos are stored as compressed JPEG Blobs (not base64 in localStorage),
// so hundreds of photos fit without hitting browser quota.

const DB_NAME = 'vwi-stair-inspect';
const DB_VERSION = 1;
let dbPromise = null;

function open() {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains('properties')) db.createObjectStore('properties', { keyPath: 'id' });
      if (!db.objectStoreNames.contains('staircases')) {
        const s = db.createObjectStore('staircases', { keyPath: 'id' });
        s.createIndex('propertyId', 'propertyId');
      }
      if (!db.objectStoreNames.contains('photos')) {
        const p = db.createObjectStore('photos', { keyPath: 'id' });
        p.createIndex('staircaseId', 'staircaseId');
      }
      if (!db.objectStoreNames.contains('meta')) db.createObjectStore('meta', { keyPath: 'key' });
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
    req.onblocked = () => reject(new Error('Database blocked — close other tabs of this app.'));
  });
  return dbPromise;
}

function wrap(req) {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function tx(storeName, mode, fn) {
  const db = await open();
  return new Promise((resolve, reject) => {
    const t = db.transaction(storeName, mode);
    const store = t.objectStore(storeName);
    let result;
    Promise.resolve(fn(store)).then(r => { result = r; }, reject);
    t.oncomplete = () => resolve(result);
    t.onerror = () => reject(t.error);
    t.onabort = () => reject(t.error || new Error('Transaction aborted'));
  });
}

export const db = {
  get: (store, key) => tx(store, 'readonly', s => wrap(s.get(key))),
  all: (store) => tx(store, 'readonly', s => wrap(s.getAll())),
  byIndex: (store, index, value) => tx(store, 'readonly', s => wrap(s.index(index).getAll(value))),
  put: (store, value) => tx(store, 'readwrite', s => wrap(s.put(value))),
  del: (store, key) => tx(store, 'readwrite', s => wrap(s.delete(key))),
  async getMeta(key, fallback = null) {
    const row = await this.get('meta', key);
    return row ? row.value : fallback;
  },
  setMeta(key, value) { return this.put('meta', { key, value }); },
};

export function uid(prefix = '') {
  const rand = crypto.getRandomValues(new Uint32Array(2));
  return prefix + Date.now().toString(36) + rand[0].toString(36) + rand[1].toString(36).slice(0, 4);
}

// Ask the browser not to evict our data when storage runs low.
export async function requestPersistence() {
  try {
    if (navigator.storage && navigator.storage.persist) {
      const already = await navigator.storage.persisted();
      return already || await navigator.storage.persist();
    }
  } catch (e) { /* not supported */ }
  return false;
}

export async function storageEstimate() {
  try {
    if (navigator.storage && navigator.storage.estimate) return await navigator.storage.estimate();
  } catch (e) { /* ignore */ }
  return null;
}
