/** Programs the user added, their files and their saved games. Kept in a database of their own: a disk image can be larger than everything else in the app together. */
import { useEffect, useState } from "react";
import { createStore, del, get, keys, set, update } from "idb-keyval";
import { sha256Hex, type LaunchSaves, type LaunchSettings, type LaunchWay } from "@omniforge/core";
import { reportStorageProblem } from "@/lib/storage";

export interface LaunchItem { id: string; name: string; size: number; title: string; way: LaunchWay; settings: LaunchSettings; addedAt: number; playedAt: number; /** A program that comes with an engine: nothing is stored for it but its saves. */ preset?: string; /** What is saved, so the list need not read the saves themselves. */ saved?: { at: number; state: boolean; game: boolean } }
export interface Hand { item: LaunchItem; /** Only when the library has no copy of it. */ file?: Blob; discs?: { media: "cdrom" | "disk" | "floppy"; name: string; file: Blob }[]; fresh?: boolean; /** The Wine download, which the single-file version keeps only while it is open. */ wineZip?: File; at?: number }
const store = createStore("omniforge-launch", "kv");
const ITEMS = "items", FIRMWARE = "firmware";
const listeners = new Set<() => void>(); const changed = () => listeners.forEach((f) => f());

async function guarded<T>(key: string, job: () => Promise<T>): Promise<T> {
  try { return await job(); }
  catch (e) { const full = (e as Error).name === "QuotaExceededError"; reportStorageProblem({ kind: full ? "full" : "broken", key: `launch.${key}`, message: full ? "This browser has no room left for the program or its saved game. Remove a program from the Launch library, or download your save." : `The launch library could not be saved: ${(e as Error).message}` }); throw e; }
}
/** The same file gives the same id, so its saves are found again when it is added a second time. */
export async function programId(file: Blob, name: string): Promise<string> {
  if (file.size <= 64 * 1048576) return (await sha256Hex(new Uint8Array(await file.arrayBuffer()))).slice(0, 32);
  const ends = new Uint8Array(await new Blob([file.slice(0, 1048576), file.slice(-1048576), `${file.size}:${name}`]).arrayBuffer()); return (await sha256Hex(ends)).slice(0, 32);
}
export const library = {
  list: async () => ((await get<LaunchItem[]>(ITEMS, store)) ?? []).sort((a, b) => b.playedAt - a.playedAt),
  async put(item: LaunchItem, file?: Blob) {
    // the file first: a library entry without its file would be a promise the app cannot keep
    if (file) await guarded("file", () => set(`file.${item.id}`, file, store));
    await guarded("items", () => update<LaunchItem[]>(ITEMS, (cur = []) => { const old = cur.find((x) => x.id === item.id); return [{ ...item, saved: item.saved ?? old?.saved, addedAt: old?.addedAt ?? item.addedAt }, ...cur.filter((x) => x.id !== item.id)]; }, store)); changed();
  },
  patch: async (id: string, p: Partial<LaunchItem>) => { await guarded("items", () => update<LaunchItem[]>(ITEMS, (cur = []) => cur.map((x) => (x.id === id ? { ...x, ...p } : x)), store)); changed(); },
  file: (id: string) => get<Blob>(`file.${id}`, store),
  saves: async (id: string): Promise<LaunchSaves> => (await get<LaunchSaves>(`save.${id}`, store)) ?? {},
  /** Adds to what is saved: an autosave of the game's own files must not drop an earlier machine state. */
  async save(id: string, s: LaunchSaves) {
    if (!Object.values(s).some(Boolean)) return; let next: LaunchSaves = {};
    await guarded("save", () => update<LaunchSaves>(`save.${id}`, (cur = {}) => (next = { ...cur, ...s }), store));
    await library.patch(id, { saved: { at: Date.now(), state: !!next.state, game: !!(next.sram || next.files || next.webStore) } });
  },
  async dropState(id: string) { await update<LaunchSaves>(`save.${id}`, (cur = {}) => { const { state: _old, ...rest } = cur; return rest; }, store); },
  async remove(id: string) { await guarded("items", () => update<LaunchItem[]>(ITEMS, (cur = []) => cur.filter((x) => x.id !== id), store)); await del(`file.${id}`, store); await del(`save.${id}`, store); changed(); },
  /** Leaves a program for the page that is being opened for it. One that nobody came for is dropped the next time. */
  async hand(token: string, h: Hand) {
    for (const k of await keys<string>(store)) if (String(k).startsWith("hand.")) { const old = await get<Hand>(k, store); if (!old?.at || Date.now() - old.at > 600_000) await del(k, store); }
    const file = h.file && !(await get<Blob>(`file.${h.item.id}`, store)) ? h.file : undefined; await guarded("hand", () => set(`hand.${token}`, { ...h, file, at: Date.now() }, store));
  },
  async take(token: string): Promise<Hand | null> { const h = await get<Hand>(`hand.${token}`, store); if (!h) return null; await del(`hand.${token}`, store); return { ...h, file: h.file ?? (await get<Blob>(`file.${h.item.id}`, store)) }; },
  firmware: async (): Promise<Record<string, Blob>> => (await get<Record<string, Blob>>(FIRMWARE, store)) ?? {},
  async addFirmware(name: string, file: Blob) { await guarded("firmware", () => update<Record<string, Blob>>(FIRMWARE, (cur = {}) => ({ ...cur, [name]: file }), store)); changed(); },
  async removeFirmware(name: string) { await update<Record<string, Blob>>(FIRMWARE, (cur = {}) => { const { [name]: _gone, ...rest } = cur; return rest; }, store); changed(); },
};
export function useLibrary() {
  const [items, setItems] = useState<LaunchItem[] | null>(null); const [firmware, setFirmware] = useState<string[]>([]);
  useEffect(() => { let on = true; const load = () => { void library.list().then((x) => on && setItems(x), () => on && setItems([])); void library.firmware().then((f) => on && setFirmware(Object.keys(f)), () => {}); }; load(); listeners.add(load); window.addEventListener("focus", load); return () => { on = false; listeners.delete(load); window.removeEventListener("focus", load); }; }, []);
  return { items, firmware };
}
