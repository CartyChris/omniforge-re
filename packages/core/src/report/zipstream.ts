/**
 * A ZIP written as it is read: only the piece being compressed is in memory, so an export can be larger than the memory a tab may use.
 * Plain ZIP only: an archive that would need ZIP64 (over 4 GB, or more than 65,535 entries) is refused with a clear message, because
 * a file cut off at the limit would look complete and not open.
 */
import { Zip, ZipDeflate, ZipPassThrough, strToU8 } from "fflate";
import type { Project } from "../schema.js";
import { safeEntryPath } from "../analyze/archive.js";
import { importWarning } from "../project/project.js";

export interface ZipEntry { path: string; data: Uint8Array | AsyncIterable<Uint8Array>; /** Keep the bytes as they are (already compressed). */ store?: boolean; /** Characters or bytes to expect, when known. */ size?: number; /** What the person exporting should know about this entry. */ warning?: string }
export interface ZipStreamOptions { level?: 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9; /** Lower limits, for tests. */ maxBytes?: number; maxEntries?: number }
export class ZipLimitError extends Error { constructor(m: string) { super(m); this.name = "ZipLimitError"; } }

const MAX_BYTES = 0xffff_ffff, MAX_ENTRIES = 0xffff;
/** How much of one entry is compressed at a time. */
const PIECE = 1 << 20;

/** The archive's bytes, piece by piece. For consumers that can't iterate a ReadableStream (Safari). */
export async function* zipChunks(entries: AsyncIterable<ZipEntry> | Iterable<ZipEntry>, o: ZipStreamOptions = {}): AsyncGenerator<Uint8Array, void, undefined> {
  const maxBytes = Math.min(o.maxBytes ?? MAX_BYTES, MAX_BYTES), maxEntries = Math.min(o.maxEntries ?? MAX_ENTRIES, MAX_ENTRIES);
  let out: Uint8Array[] = []; let failed: Error | null = null; let written = 0; let directory = 22; // the end record
  const zip = new Zip((err, chunk) => { if (err) failed = err; else if (chunk.length) out.push(chunk); });
  const take = () => {
    if (failed) throw failed;
    const now = out; out = [];
    for (const c of now) written += c.length;
    // the list of entries at the end counts too: it must still fit
    if (written + directory > maxBytes) throw new ZipLimitError(`This export is larger than a ZIP file can be (${Math.round(maxBytes / 1e9)} GB). Export the projects one at a time.`);
    return now;
  };
  const seen = new Set<string>();
  for await (const e of entries) {
    if (seen.size >= maxEntries) throw new ZipLimitError(`This export has more files than a ZIP file can hold (${maxEntries.toLocaleString("en")}). Export the projects one at a time.`);
    if (seen.has(e.path)) throw new Error(`Two files in the export have the same name: ${e.path}`);
    seen.add(e.path); directory += 46 + strToU8(e.path).length;
    const file = e.store ? new ZipPassThrough(e.path) : new ZipDeflate(e.path, { level: o.level ?? 6 });
    zip.add(file); yield* take();
    let size = 0;
    const whole = e.data instanceof Uint8Array ? [e.data] : e.data;
    for await (const part of whole) {
      size += part.length;
      if (size > maxBytes) throw new ZipLimitError(`${e.path} is too large for a ZIP file.`);
      for (let i = 0; i < part.length; i += PIECE) { file.push(part.subarray(i, i + PIECE)); yield* take(); }
    }
    file.push(new Uint8Array(0), true); yield* take();
  }
  zip.end();
  if (failed) throw failed;
  yield* out;
}

/** The same archive as a stream that is only filled as fast as it is written out. */
export function zipStream(entries: AsyncIterable<ZipEntry> | Iterable<ZipEntry>, o: ZipStreamOptions = {}): ReadableStream<Uint8Array> {
  const it = zipChunks(entries, o);
  return new ReadableStream<Uint8Array>({
    async pull(c) { try { const r = await it.next(); if (r.done) c.close(); else c.enqueue(r.value); } catch (e) { c.error(e); } },
    async cancel() { await it.return(); },
  });
}

/** Text as UTF-8, a slice at a time. A slice never ends between the two halves of one character: each half alone would become "�". */
export async function* textChunks(s: string, size = PIECE): AsyncGenerator<Uint8Array, void, undefined> {
  for (let i = 0; i < s.length;) {
    let end = Math.min(s.length, i + size); const last = s.charCodeAt(end - 1);
    if (end < s.length && last >= 0xd800 && last <= 0xdbff) end = end - 1 > i ? end - 1 : end + 1;
    yield strToU8(s.slice(i, end)); i = end;
  }
}

/**
 * What exportProject puts in a project's ZIP, ready to be streamed. project.json is turned into text here, before the first byte
 * is written, so a project that can't be exported fails now and not halfway through an archive.
 */
export function projectZipEntries(p: Project): ZipEntry[] {
  const json = JSON.stringify(p, null, 2);
  const files = new Map<string, string>();
  for (const [path, content] of Object.entries(p.workspace.files)) { const safe = safeEntryPath(path); if (safe) files.set(`files/${safe}`, content); }
  const warning = importWarning(json, files.size);
  return [{ path: "project.json", data: textChunks(json), size: json.length, ...(warning ? { warning } : {}) }, ...[...files].map(([path, content]) => ({ path, data: textChunks(content), size: content.length }))];
}
