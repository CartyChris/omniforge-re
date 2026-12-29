/** Electron's ASAR archive: a JSON header (sizes as numbers, offsets as strings) followed by the files, uncompressed. */
import { ArchiveError, safeEntryPath, type ArchiveEntry } from "../archive.js";
import { textOf } from "./shared.js";

export interface AsarEntry { path: string; size: number; offset: number; unpacked?: boolean }

const MAX_HEADER = 64_000_000, MAX_ENTRIES = 200_000, MAX_DEPTH = 64;

export function isAsar(b: Uint8Array): boolean {
  if (b.length < 17 || b[16] !== 0x7b) return false;
  const dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
  return dv.getUint32(0, true) === 4 && dv.getUint32(8, true) > 0;
}

/** The file list as the header states it. Paths are not checked here: `readAsarFiles` does that before it hands anything on. */
export function parseAsar(b: Uint8Array): { entries: AsarEntry[]; dataStart: number } {
  if (b.length < 17) throw new ArchiveError("Not an ASAR archive");
  const dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
  const jsonSize = dv.getUint32(12, true), dataStart = 8 + dv.getUint32(4, true);
  if (jsonSize > MAX_HEADER || 16 + jsonSize > b.length || dataStart > b.length) throw new ArchiveError("ASAR header is truncated or too large");
  let root: unknown;
  try { root = JSON.parse(textOf(b.subarray(16, 16 + jsonSize), MAX_HEADER)); } catch { throw new ArchiveError("ASAR header is not valid JSON"); }
  const entries: AsarEntry[] = [];
  const walk = (node: any, prefix: string, depth: number) => {
    if (depth > MAX_DEPTH || !node?.files || typeof node.files !== "object") return;
    for (const [n, v] of Object.entries<any>(node.files)) {
      if (entries.length >= MAX_ENTRIES) return;
      const p = prefix ? `${prefix}/${n}` : n;
      if (v?.files) walk(v, p, depth + 1);
      else if (v && typeof v === "object" && v.link === undefined) entries.push({ path: p, size: Number(v.size), offset: Number(v.offset ?? 0), unpacked: !!v.unpacked });
    }
  };
  walk(root, "", 0);
  return { entries, dataStart };
}

const whole = (n: number) => Number.isSafeInteger(n) && n >= 0;

export function readAsarFiles(b: Uint8Array, o: { maxFileBytes?: number; maxFiles?: number; maxTotal?: number; want?: (path: string) => boolean } = {}): { files: ArchiveEntry[]; skipped: string[] } {
  const { entries, dataStart } = parseAsar(b);
  const files: ArchiveEntry[] = []; const skipped: string[] = []; let total = 0;
  for (const e of entries) {
    if (o.want && !o.want(e.path)) continue;
    if (e.unpacked) { skipped.push(`${e.path} (unpacked; lives next to the .asar)`); continue; }
    if (!whole(e.size) || !whole(e.offset)) { skipped.push(`${e.path} (bad size or offset)`); continue; }
    if (e.size > (o.maxFileBytes ?? 8_000_000) || files.length >= (o.maxFiles ?? 20_000) || total + e.size > (o.maxTotal ?? 300_000_000)) { skipped.push(`${e.path} (limit)`); continue; }
    const path = safeEntryPath(e.path);
    if (!path) { skipped.push(`${e.path} (unsafe path)`); continue; }
    const start = dataStart + e.offset;
    if (start + e.size > b.length) { skipped.push(`${e.path} (truncated)`); continue; }
    total += e.size; files.push({ path, bytes: e.size, data: b.subarray(start, start + e.size) });
  }
  return { files, skipped };
}
