/** A repository's files, read and analysed in the browser. Kept out of lib/analyze, which every page loads: this brings the source parsers. */
import { parseRepoRef, snapshotFromFiles, type InputFile, type RepoSnapshot } from "@omniforge/core";
import { useApp } from "./store";
import { readNDJSON } from "./bridge";
import { apiBase, tokenForService, withheldNote } from "./assets";

/** Download a repo's files (streamed NDJSON) into a snapshot usable by the Repo Rip engine. */
export async function fetchRepoSnapshot(url: string, o: { token?: string; onProgress?: (n: number, total: number) => void; signal?: AbortSignal } = {}): Promise<RepoSnapshot> {
  const { bridge, settings } = useApp.getState();
  const useBridge = !!bridge && settings.preferBridge;
  const res = useBridge ? await bridge!.raw("POST", "/bridge/repo/files", { url, token: o.token }, o.signal) : await fetch(`${apiBase()}/api/repo/files`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ url, token: tokenForService(o.token) }), signal: o.signal });
  if (!res.ok) { const j = await res.json().catch(() => ({})); throw new Error((j.error ?? `HTTP ${res.status}`) + (useBridge ? "" : withheldNote(o.token))); }
  let header: any = null; const files: InputFile[] = [];
  await readNDJSON(res, (l) => { if (l.header) header = l.header; else { const bin = atob(l.b64); const u8 = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) u8[i] = bin.charCodeAt(i); files.push({ path: l.path, data: u8 }); o.onProgress?.(files.length, header?.count ?? 0); } });
  const ref = header?.ref ?? parseRepoRef(url);
  const snap = await snapshotFromFiles(ref, files, { method: header?.method ?? "tarball", sha: header?.sha, defaultBranch: header?.defaultBranch, description: header?.description, stars: header?.stars }, { subdir: undefined });
  snap.skipped.push(...(header?.skipped ?? []));
  return snap;
}
