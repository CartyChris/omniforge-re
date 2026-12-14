/** Framework reference packs saved on this device (IndexedDB), attachable to any Remake/build as grounding. */
import { create } from "zustand";
import { fetchFrameworkPack, type FrameworkPack } from "@omniforge/core";
import { db } from "./storage";
import { ghToken } from "./github";
import { smartFetch } from "./net";
import { useApp } from "./store";
import { audit } from "./audit";

const KEY = "packs:v1";
interface S { packs: FrameworkPack[]; loaded: boolean; busy: string | null; load(): Promise<void>; add(repo: string, o?: { useToken?: boolean; onProgress?: (m: string) => void; signal?: AbortSignal }): Promise<FrameworkPack>; remove(id: string): Promise<void> }

export const usePacks = create<S>((set, get) => ({
  packs: [], loaded: false, busy: null,
  async load() { if (get().loaded) return; const packs = (await db.get<FrameworkPack[]>(KEY)) ?? []; set({ packs, loaded: true }); },
  async add(repo, o = {}) {
    await get().load();
    set({ busy: repo });
    try {
      // GitHub's REST API and raw.githubusercontent.com both allow browser CORS; the token (if any) is sent only to GitHub hosts
      const token = o.useToken ? await ghToken() : undefined;
      const pack = await fetchFrameworkPack(repo, { fetch: smartFetch(() => useApp.getState().bridge), token, onProgress: o.onProgress, signal: o.signal });
      if (!pack.files.length) throw new Error(`No readable files were found in ${pack.repo}.`);
      const packs = [pack, ...get().packs.filter((p) => p.id !== pack.id)];
      await db.set(KEY, packs); set({ packs });
      void audit("framework pack built", `${pack.repo}${pack.version ? `@${pack.version}` : ""} (${pack.files.length} files)`);
      return pack;
    } finally { set({ busy: null }); }
  },
  async remove(id) { const packs = get().packs.filter((p) => p.id !== id); await db.set(KEY, packs); set({ packs }); },
}));
