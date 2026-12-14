/**
 * IndexedDB key/value with an in-memory fallback (private windows, blocked storage).
 *
 * A failed write is never silent: when the browser refuses a write (storage full, or IndexedDB broke), the value is kept in
 * memory so this tab keeps working, and a "storage problem" event tells the app to warn the user and offer an export.
 * A quota error does not switch the app to memory-only for good: the next write tries IndexedDB again, so freeing space
 * (exporting and pruning) recovers without a reload.
 */
import { createStore, del as idel, get as iget, keys as ikeys, set as iset, type UseStore } from "idb-keyval";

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

export const db = {
  persistent: () => !!store && !broken,
  async get<T>(k: string): Promise<T | undefined> {
    if (mem.has(k)) return mem.get(k) as T;
    if (store && !broken) { try { return await iget<T>(k, store); } catch (e) { broken = true; reportStorageProblem({ kind: "broken", message: `The browser stopped reading saved data (${(e as Error).message}). Changes now stay in this tab only — export your work.` }); } }
    return undefined;
  },
  async set(k: string, v: unknown) {
    if (store && !broken) {
      try { await iset(k, v, store); mem.delete(k); return; }
      catch (e) {
        mem.set(k, v);
        if (isQuotaError(e)) { reportStorageProblem({ kind: "full", key: k, message: "Browser storage is full, so the latest changes are only kept in this tab. Export everything, then free space (Settings → Storage)." }); return; }
        broken = true;
        reportStorageProblem({ kind: "broken", key: k, message: `The browser refused to save (${(e as Error).message}). Changes now stay in this tab only — export your work.` });
        return;
      }
    }
    mem.set(k, v);
  },
  async del(k: string) { mem.delete(k); if (store && !broken) { try { return await idel(k, store); } catch (e) { if (!isQuotaError(e)) broken = true; } } },
  async keys(): Promise<string[]> {
    let ks: string[] = [];
    if (store && !broken) { try { ks = (await ikeys(store)) as string[]; } catch { broken = true; } }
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
