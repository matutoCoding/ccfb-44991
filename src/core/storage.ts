/**
 * IndexedDB persistence for schemes. Stores plain JSON records, so the schema
 * can evolve without migrations; `version` guards against incompatible data.
 */
import type { WiperScheme } from './types';

const DB_NAME = 'wiperscope';
const DB_VERSION = 1;
const STORE = 'schemes';

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE)) {
        const store = db.createObjectStore(STORE, { keyPath: 'id' });
        store.createIndex('updatedAt', 'updatedAt');
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

function tx<T>(mode: IDBTransactionMode, fn: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  return openDb().then(
    (db) =>
      new Promise<T>((resolve, reject) => {
        const t = db.transaction(STORE, mode);
        const req = fn(t.objectStore(STORE));
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
        t.oncomplete = () => db.close();
      }),
  );
}

export async function listSchemes(): Promise<WiperScheme[]> {
  const all = await tx<WiperScheme[]>('readonly', (s) => s.getAll() as IDBRequest<WiperScheme[]>);
  return all.sort((a, b) => b.updatedAt - a.updatedAt);
}

export async function getScheme(id: string): Promise<WiperScheme | undefined> {
  return tx<WiperScheme | undefined>('readonly', (s) => s.get(id) as IDBRequest<WiperScheme | undefined>);
}

export async function putScheme(scheme: WiperScheme): Promise<void> {
  await tx('readwrite', (s) => s.put(scheme));
}

export async function deleteScheme(id: string): Promise<void> {
  await tx('readwrite', (s) => s.delete(id));
}

export async function countSchemes(): Promise<number> {
  return tx<number>('readonly', (s) => s.count());
}

/** Seed the store with the demo schemes the first time it is opened. */
export async function seedIfEmpty(seed: WiperScheme[]): Promise<void> {
  if ((await countSchemes()) > 0) return;
  for (const s of seed) await putScheme(s);
}

export async function duplicateScheme(id: string, newId: string, name: string): Promise<WiperScheme | undefined> {
  const src = await getScheme(id);
  if (!src) return undefined;
  const copy: WiperScheme = {
    ...structuredClone(src),
    id: newId,
    name,
    createdAt: Date.now(),
    updatedAt: Date.now(),
  };
  await putScheme(copy);
  return copy;
}
