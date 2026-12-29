/**
 * Save a file that is written piece by piece. A large one goes straight to the place the user picks (Chrome, Edge), so it never has to
 * fit in memory; everywhere else, and for small files, it is an ordinary download gathered in Blobs the browser may keep on disk.
 */
import { download } from "./utils";

export interface SaveTarget { write(chunk: Uint8Array): Promise<void>; finish(): Promise<void>; /** Leave no file behind (an existing one stays as it was). */ abort(): Promise<void> }
export class SaveCancelled extends Error { constructor() { super("Export cancelled. No file was saved."); this.name = "SaveCancelled"; } }

type Picker = (o: { suggestedName: string }) => Promise<{ createWritable(): Promise<{ write(c: Uint8Array): Promise<void>; close(): Promise<void>; abort(): Promise<void> }> }>;
/** From this size on, the user is asked where to save; below it one click is enough and memory is no concern. */
export const ASK_ABOVE = 64 * 1024 * 1024;
const FOLD = 8 * 1024 * 1024;

/** Call this first in a click handler: the browser only shows its save dialog shortly after a click. An unknown size counts as large. */
export async function openSaveTarget(name: string, type: string, expected?: number): Promise<SaveTarget> {
  const pick = (globalThis as { showSaveFilePicker?: Picker }).showSaveFilePicker;
  if (pick && (expected === undefined || expected > ASK_ABOVE)) {
    try {
      const w = await (await pick.call(globalThis, { suggestedName: name })).createWritable();
      return { write: (c) => w.write(c), finish: () => w.close(), abort: () => w.abort().catch(() => undefined) };
    } catch (e) { if ((e as Error).name === "AbortError") throw new SaveCancelled(); /* no dialog possible here: download instead */ }
  }
  let folded: Blob[] = []; let parts: Uint8Array[] = []; let size = 0;
  const fold = () => { folded.push(new Blob(parts as BlobPart[])); parts = []; size = 0; };
  return {
    async write(c) { parts.push(c); size += c.length; if (size >= FOLD) fold(); },
    async finish() { fold(); download(name, new Blob(folded, { type }), type); folded = []; },
    async abort() { folded = []; parts = []; },
  };
}

/** Write everything and finish the file, or leave none. Returns its size. */
export async function saveChunks(target: SaveTarget, chunks: AsyncIterable<Uint8Array>): Promise<number> {
  let size = 0;
  try { for await (const c of chunks) { await target.write(c); size += c.length; } await target.finish(); return size; }
  catch (e) { await target.abort(); throw e; }
}
