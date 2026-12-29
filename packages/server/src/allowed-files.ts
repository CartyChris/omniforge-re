/**
 * The files on disk that the MCP tool analyze_file may read: regular files inside the folders given with `--allow-files`, nothing else.
 *
 * The caller is an agent that may be following text it read somewhere, so every refusal about a path says the same thing. A different
 * answer for "outside", "missing" and "link to something outside" would tell it what exists on the rest of the disk.
 */
import { constants } from "node:fs";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { FsError, Roots, SECRET_FILE } from "./bridge/fsx.js";

/** Largest file analyze_file reads. */
export const MAX_ALLOWED_FILE = 400_000_000;

/** `--allow-files <folder>`, any number of times. */
export function allowFilesArgs(argv: string[]): string[] {
  const out: string[] = [];
  for (let i = 0; i < argv.length; i++) if (argv[i] === "--allow-files") {
    const folder = argv[++i]; if (!folder || folder.startsWith("--")) throw new FsError(400, "--allow-files needs a folder, for example --allow-files /Users/you/Downloads");
    out.push(folder);
  }
  return out;
}

const within = (folder: string, p: string) => p.startsWith(folder + path.sep);
/** File names can hold line breaks and other control characters; the name is shown outside the untrusted block. */
const plainName = (p: string) => path.basename(p).replace(/\p{C}/gu, "_").slice(-120);

export class AllowedFiles {
  private constructor(private readonly folders: { typed: string; real: string }[], private readonly maxBytes: number) {}

  /** Throws when a folder does not exist, or is the whole disk, the home folder or a folder above it. */
  static async open(folders: string[], o: { maxBytes?: number; home?: string } = {}): Promise<AllowedFiles> {
    const roots = new Roots(), out: { typed: string; real: string }[] = []; const home = await fs.realpath(o.home ?? os.homedir()).catch(() => "");
    for (const f of folders) {
      const { path: real } = await roots.add(f);
      if (home && (home === real || within(real, home))) throw new FsError(400, `--allow-files ${f}: choose a folder inside your home directory, not the whole of it.`);
      out.push({ typed: path.resolve(f), real });
    }
    return new AllowedFiles(out, o.maxBytes ?? MAX_ALLOWED_FILE);
  }

  /** One file's bytes. What was checked is what is read: the opened file is compared with the checked path before a byte is used. */
  async read(input: string): Promise<{ name: string; data: Uint8Array }> {
    const no = () => new FsError(404, `No file to analyse at that path. Give the absolute path of a regular file inside an allowed folder: ${this.folders.map((f) => f.typed).join(", ")}`);
    if (typeof input !== "string" || input.length > 4096 || input.includes("\0") || !path.isAbsolute(input)) throw no();
    const typed = path.resolve(input);
    if (!this.folders.some((f) => within(f.typed, typed) || within(f.real, typed))) throw no(); // decided on the text alone, so the rest of the disk is not even looked at
    if (process.platform === "win32" && typed.slice(2).includes(":")) throw no(); // "file.txt:stream"
    const real = await fs.realpath(typed).catch(() => ""); if (!this.folders.some((f) => within(f.real, real))) throw no();
    if ([typed, real].some((p) => SECRET_FILE.test(p.split(path.sep).join("/")))) throw new FsError(403, "Files that hold keys or passwords (.env, private keys, .npmrc and the like) are not read.");
    const before = await fs.lstat(real).catch(() => null); if (!before?.isFile()) throw no(); // opening a device can already do something
    const file = await fs.open(real, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0)).catch(() => { throw no(); });
    try {
      const st = await file.stat({ bigint: true });
      // a folder on the way may have been swapped for a link since the check: the path must still lead to the same place, and that place must be the opened file
      const same = async () => (await fs.realpath(typed).catch(() => "")) === real;
      const first = await same(), now = await fs.lstat(real, { bigint: true }).catch(() => null), last = await same();
      if (!st.isFile() || !first || !last || !now || now.dev !== st.dev || now.ino !== st.ino) throw no();
      if (st.size > BigInt(this.maxBytes)) throw new FsError(413, `The file is larger than ${this.maxBytes >= 1e6 ? `${Math.floor(this.maxBytes / 1e6)} MB` : `${this.maxBytes} bytes`}.`);
      const data = new Uint8Array(Number(st.size)); let n = 0; // the size that was checked, also when the file is still growing
      while (n < data.length) { const { bytesRead } = await file.read(data, n, data.length - n, n); if (!bytesRead) break; n += bytesRead; }
      return { name: plainName(real), data: data.subarray(0, n) };
    } finally { await file.close(); }
  }
}
