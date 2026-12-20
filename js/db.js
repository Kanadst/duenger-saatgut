// Speicher auf dem Handy (IndexedDB). Keine Daten verlassen das Gerät.
const DB_NAME = 'duenger-saatgut';
const DB_VERSION = 1;
let dbPromise;

function openDb() {
  if (!dbPromise) {
    dbPromise = new Promise((resolve, reject) => {
      const req = indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains('kv')) db.createObjectStore('kv');
        if (!db.objectStoreNames.contains('photos')) db.createObjectStore('photos', { keyPath: 'id' });
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  }
  return dbPromise;
}

function run(store, mode, fn) {
  return openDb().then(db => new Promise((resolve, reject) => {
    const t = db.transaction(store, mode);
    const s = t.objectStore(store);
    let result;
    const r = fn(s);
    if (r) r.onsuccess = () => { result = r.result; };
    t.oncomplete = () => resolve(result);
    t.onerror = () => reject(t.error);
    t.onabort = () => reject(t.error);
  }));
}

export const kvGet = key => run('kv', 'readonly', s => s.get(key));
export const kvSet = (key, val) => run('kv', 'readwrite', s => s.put(val, key));
export const photoPut = p => run('photos', 'readwrite', s => s.put(p));
export const photoGet = id => run('photos', 'readonly', s => s.get(id));
export const photoDel = id => run('photos', 'readwrite', s => s.delete(id));
export const photoAll = () => run('photos', 'readonly', s => s.getAll());
export const photoClear = () => run('photos', 'readwrite', s => s.clear());
