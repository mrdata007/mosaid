// The phone's own drawer (IndexedDB `mosaid-offline`): saved copies of what the screens read, work not sent yet, and who they
// belong to. With lib/prefs.ts the only file that touches browser storage. Never a PIN, a token, a price, a pay or an ID number
// (offline/policy.ts decides what enters; no-token-storage.test.ts).
export type Drawer = 'copies' | 'outbox' | 'meta';
const DRAWERS: Drawer[] = ['copies', 'outbox', 'meta'];

export interface OfflineStore {
  get<T>(drawer: Drawer, key: string): Promise<T | undefined>;
  all<T>(drawer: Drawer): Promise<T[]>;
  put(drawer: Drawer, key: string, value: unknown): Promise<void>;
  del(drawer: Drawer, key: string): Promise<void>;
  clear(drawer: Drawer): Promise<void>;
}

const DB_NAME = 'mosaid-offline';

function done<T>(r: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error ?? new Error('storage'));
  });
}

export async function openStore(): Promise<OfflineStore> {
  const request = indexedDB.open(DB_NAME, 1);
  request.onupgradeneeded = () => {
    for (const d of DRAWERS) if (!request.result.objectStoreNames.contains(d)) request.result.createObjectStore(d);
  };
  const db = await done(request);
  // another tab wants a newer version: let it through
  db.onversionchange = () => db.close();
  const read = (d: Drawer) => db.transaction(d, 'readonly').objectStore(d);
  // resolves once the transaction is on disk, not when the request is accepted: "gardé" must be true
  const write = (d: Drawer, act: (s: IDBObjectStore) => void) =>
    new Promise<void>((resolve, reject) => {
      const tx = db.transaction(d, 'readwrite', { durability: 'strict' });
      tx.oncomplete = () => resolve();
      tx.onabort = tx.onerror = () => reject(tx.error ?? new Error('storage'));
      act(tx.objectStore(d));
    });
  return {
    get: (d, key) => done(read(d).get(key)),
    all: (d) => done(read(d).getAll()),
    put: (d, key, value) => write(d, (s) => void s.put(value, key)),
    del: (d, key) => write(d, (s) => void s.delete(key)),
    clear: (d) => write(d, (s) => void s.clear()),
  };
}

/** Tests and a browser that refuses storage (the engine then keeps nothing). */
export function memoryStore(): OfflineStore {
  const maps = Object.fromEntries(DRAWERS.map((d) => [d, new Map<string, unknown>()])) as Record<Drawer, Map<string, unknown>>;
  return {
    get: async (d, key) => structuredClone(maps[d].get(key)) as never,
    all: async (d) => structuredClone([...maps[d].values()]) as never,
    put: async (d, key, value) => void maps[d].set(key, structuredClone(value)),
    del: async (d, key) => void maps[d].delete(key),
    clear: async (d) => maps[d].clear(),
  };
}
