/**
 * IndexedDB key/value with an in-memory fallback (private windows, blocked storage).
 *
 * A failed write is never silent: when the browser refuses a write (storage full, or IndexedDB broke), the value is kept in
 * memory so this tab keeps working, and a "storage problem" event tells the app to warn the user and offer an export.
 * A quota error does not switch the app to memory-only for good: the next write tries IndexedDB again, so freeing space
 * (exporting and pruning) recovers without a reload.
 */
import { createStore, del as idel, get as iget, keys as ikeys, set as iset, update as iupdate, type UseStore } from "idb-keyval";

let store: UseStore | undefined;
/** values the browser refused to store (or everything, when IndexedDB is unavailable); reads prefer these */
const mem = new Map<string, unknown>();
let broken = false;
try { if (typeof indexedDB !== "undefined") store = createStore("omniforge", "kv"); } catch { broken = true; }

export type StorageProblem = { kind: "full" | "broken" | "unavailable"; key?: string; message: string; at: number };
const listeners = new Set<(p: StorageProblem) => void>();
let lastProblem: StorageProblem | null = !store || broken
  ? { kind: "unavailable", message: "This browser isn't saving data for this site (a private window, or storage is blocked). Your work stays in this tab only, so export it before you close the tab.", at: Date.now() }
  : null;
/** Subscribe to storage problems (writes the browser refused). Returns an unsubscribe function. */
export function onStorageProblem(fn: (p: StorageProblem) => void): () => void { listeners.add(fn); return () => listeners.delete(fn); }
export const storageProblem = () => lastProblem;
export function reportStorageProblem(p: Omit<StorageProblem, "at">) {
  lastProblem = { ...p, at: Date.now() };
  for (const fn of listeners) { try { fn(lastProblem); } catch { /* a listener's bug must not break saving */ } }
}
/** QuotaExceededError (all browsers) and Firefox's older NS_ERROR_DOM_QUOTA_REACHED. */
export const isQuotaError = (e: unknown) => {
  const n = (e as { name?: string })?.name ?? ""; const m = (e as { message?: string })?.message ?? "";
  return n === "QuotaExceededError" || n === "NS_ERROR_DOM_QUOTA_REACHED" || /quota/i.test(m);
};
/** Values held only in memory because the browser would not store them (they are lost if this tab closes). */
export const unsavedKeys = () => (store && !broken ? [...mem.keys()] : []);

/** The value itself can't be stored (e.g. it holds a function): storage still works for everything else. */
const isBadValue = (e: unknown) => (e as { name?: string })?.name === "DataCloneError";
/** Run an operation; if the browser dropped the connection (Safari does after sleep), reconnect and try once more. */
async function attempt<T>(op: (s: UseStore) => Promise<T>): Promise<T> {
  try { return await op(store!); }
  catch (e) { if (isQuotaError(e) || isBadValue(e)) throw e; store = createStore("omniforge", "kv"); return op(store); }
}

export const db = {
  persistent: () => !!store && !broken,
  async get<T>(k: string): Promise<T | undefined> {
    if (mem.has(k)) return mem.get(k) as T;
    if (store && !broken) { try { return await attempt((s) => iget<T>(k, s)); } catch (e) { broken = true; reportStorageProblem({ kind: "broken", message: `The browser stopped reading saved data (${(e as Error).message}). Changes now stay in this tab only — export your work.` }); } }
    return undefined;
  },
  /** What the browser has stored, ignoring a newer value this tab only holds in memory (another tab may have written it). */
  async stored<T>(k: string): Promise<T | undefined> { return store && !broken ? attempt((s) => iget<T>(k, s)) : undefined; },
  /** Keep a value for this tab without touching what is stored (listed in unsavedKeys until a later save succeeds). */
  hold(k: string, v: unknown) { mem.set(k, v); },
  async set(k: string, v: unknown) {
    if (store && !broken) {
      try { await attempt((s) => iset(k, v, s)); mem.delete(k); return; }
      catch (e) {
        mem.set(k, v);
        if (isQuotaError(e)) { reportStorageProblem({ kind: "full", key: k, message: "Browser storage is full, so the latest changes are only kept in this tab. Export everything, then free space (Settings → Storage)." }); return; }
        if (!isBadValue(e)) broken = true;
        reportStorageProblem({ kind: "broken", key: k, message: `The browser refused to save (${(e as Error).message}). Changes now stay in this tab only — export your work.` });
        return;
      }
    }
    mem.set(k, v);
  },
  /** Read, change and write one value in a single transaction, so two open tabs never overwrite each other's change. */
  async update<T>(k: string, fn: (cur: T | undefined) => T): Promise<T> {
    let next: T | undefined; let ran = false;
    if (store && !broken && !mem.has(k)) {
      try { await attempt((s) => iupdate<T>(k, (cur) => { next = fn(cur); ran = true; return next; }, s)); return next as T; }
      catch { /* set() below stores it or reports why not */ }
    }
    const v = ran ? (next as T) : fn(await db.get<T>(k));
    await db.set(k, v); return v;
  },
  async del(k: string) { mem.delete(k); if (store && !broken) { try { return await attempt((s) => idel(k, s)); } catch (e) { if (!isQuotaError(e)) broken = true; } } },
  async keys(): Promise<string[]> {
    let ks: string[] = [];
    if (store && !broken) { try { ks = (await attempt((s) => ikeys(s))) as string[]; } catch { broken = true; } }
    return [...new Set([...ks, ...mem.keys()])];
  },
};

export const ls = {
  get<T>(k: string, d: T): T { try { const v = localStorage.getItem(k); return v ? (JSON.parse(v) as T) : d; } catch { return d; } },
  /** Returns false (and reports the problem) when the browser refused the write. */
  set(k: string, v: unknown): boolean {
    try { localStorage.setItem(k, JSON.stringify(v)); return true; }
    catch (e) { if (typeof localStorage !== "undefined" && isQuotaError(e)) reportStorageProblem({ kind: "full", key: k, message: "Browser storage is full: a setting could not be saved. Export everything, then free space (Settings → Storage)." }); return false; }
  },
  raw(k: string) { try { return localStorage.getItem(k); } catch { return null; } },
  setRaw(k: string, v: string): boolean { try { localStorage.setItem(k, v); return true; } catch (e) { if (typeof localStorage !== "undefined" && isQuotaError(e)) reportStorageProblem({ kind: "full", key: k, message: "Browser storage is full: a setting could not be saved." }); return false; } },
};
