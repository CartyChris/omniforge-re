/** Recoverable record of every modification the bridge makes to the user's machine/config. */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { HttpError } from "../http.js";
import type { Roots } from "./fsx.js";

const home = () => process.env.OMNIFORGE_HOME ?? path.join(os.homedir(), ".omniforge");

export interface Change { id: string; at: string; action: string; detail: string; backup?: string; files?: string[] }

export function record(c: Omit<Change, "id" | "at">): Change {
  const full: Change = { id: Math.random().toString(36).slice(2, 10), at: new Date().toISOString(), ...c };
  fs.mkdirSync(home(), { recursive: true });
  fs.appendFileSync(path.join(home(), "changes.jsonl"), JSON.stringify(full) + "\n", { mode: 0o600 });
  return full;
}

export function readChanges(): Change[] {
  try { return fs.readFileSync(path.join(home(), "changes.jsonl"), "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l)).reverse(); } catch { return []; }
}

const savedAs = (file: string) => file.replace(/^\/+/, "").replace(/[/\\]/g, "__");

/** Copy existing files into a timestamped backup dir (never overwrites, preserves originals). */
export function backupFiles(files: string[]): { dir: string; saved: string[] } {
  const dir = path.join(home(), "backups", new Date().toISOString().replace(/[:.]/g, "-"));
  const saved: string[] = [];
  for (const f of files) {
    if (!fs.existsSync(f) || !fs.statSync(f).isFile()) continue;
    const dest = path.join(dir, savedAs(f));
    fs.mkdirSync(dir, { recursive: true });
    fs.copyFileSync(f, dest);
    fs.writeFileSync(dest + ".origin", f);
    saved.push(f);
  }
  return { dir, saved };
}

/** The settings files an installer's own plan names, and the home folder they are in. */
export interface PlannedConfigs { home: string; files: string[] }

/** May this copy go back to one of the planned files? Only from the backup made of that very file, and only when no link leads elsewhere. */
function checkConfig(dir: string, name: string, origin: string, { home: userHome, files }: PlannedConfigs): void {
  const recorded = readChanges().some((c) => c.action === "backup" && c.backup === dir && c.files?.includes(origin));
  if (!files.includes(origin) || !recorded || name !== `${savedAs(origin)}.origin` || !fs.lstatSync(path.join(dir, savedAs(origin)), { throwIfNoEntry: false })?.isFile()) throw new HttpError(403, `${origin} is not in a folder approved for writing, and it is not one of the agent settings files backed up before an install, so nothing was restored. Approve its folder first, or copy the file back yourself from ${dir}.`);
  for (let p = origin, top = path.resolve(userHome).length; p.length > top; p = path.dirname(p)) if (fs.lstatSync(p, { throwIfNoEntry: false })?.isSymbolicLink()) throw new HttpError(403, `${p} is a link, so nothing was restored: the copy would land where it points. Copy the file back yourself from ${dir}.`);
}

/**
 * Throws unless `dir` is a backup OmniForge recorded and every file in it goes back into a folder that is approved for writing now,
 * or is one of the `configs` (agent settings in the home folder, which can never be an approved folder).
 * The path must be the recorded one, letter for letter, so "..", a link or a folder somebody else filled never gets as far as being read.
 */
export async function checkRestore(dir: string, roots: Pick<Roots, "list" | "resolve">, configs: PlannedConfigs = { home: "", files: [] }): Promise<void> {
  const known = readChanges().some((c) => c.backup === dir && !c.action.startsWith("restore")); // a restore's own record proves nothing
  if (!known || path.dirname(dir) !== path.join(home(), "backups") || !fs.lstatSync(dir, { throwIfNoEntry: false })?.isDirectory()) throw new HttpError(403, "That is not a backup OmniForge recorded, so nothing was restored.");
  for (const name of fs.readdirSync(dir).filter((n) => n.endsWith(".origin"))) {
    const origin = fs.readFileSync(path.join(dir, name), "utf8");
    const root = roots.list().find((r) => r.writable && path.isAbsolute(origin) && path.normalize(origin) === origin && origin.startsWith(r.path + path.sep));
    if (!root) { checkConfig(dir, name, origin, configs); continue; }
    await roots.resolve(root.id, path.relative(root.path, origin)); // refuses a link that leads out of the folder
  }
}

/**
 * Restore a backup directory's files to their original locations: all of them, or none. What is there now is set aside first, and
 * put back when one copy fails; either way the change is recorded.
 */
export function restoreBackup(dir: string): string[] {
  const files = fs.readdirSync(dir).filter((n) => n.endsWith(".origin")).sort().map((f) => ({ origin: fs.readFileSync(path.join(dir, f), "utf8"), src: path.join(dir, f.replace(/\.origin$/, "")) })).filter((f) => fs.existsSync(f.src));
  fs.mkdirSync(home(), { recursive: true });
  const aside = fs.mkdtempSync(path.join(home(), "restore-"));
  const undo: (() => void)[] = []; let stuck = false;
  try {
    files.forEach(({ origin }, i) => { if (fs.existsSync(origin)) fs.copyFileSync(origin, path.join(aside, String(i))); });
    files.forEach(({ origin, src }, i) => {
      const made = fs.mkdirSync(path.dirname(origin), { recursive: true });
      if (made) undo.push(() => { for (let d = path.dirname(origin); d.length >= made.length; d = path.dirname(d)) fs.rmdirSync(d); });
      const was = path.join(aside, String(i));
      undo.push(() => (fs.existsSync(was) ? fs.copyFileSync(was, origin) : fs.rmSync(origin, { force: true }))); // before the copy: one that fails can leave half a file
      fs.copyFileSync(src, origin);
    });
    const restored = files.map((f) => f.origin);
    record({ action: "restore", detail: `Restored ${restored.length} file(s) from ${dir}`, backup: dir, files: restored });
    return restored;
  } catch (e) {
    const left: string[] = [];
    for (const u of undo.reverse()) { try { u(); } catch (x) { left.push((x as Error).message); } }
    stuck = left.length > 0;
    const detail = `Restore from ${dir} failed: ${(e as Error).message}. ${stuck ? `Some files could not be put back (${left.join("; ")}); their previous versions are in ${aside}.` : "Every file is as it was before."}`;
    try { record({ action: "restore failed", detail, backup: dir, files: files.map((f) => f.origin) }); } catch { /* the disk is full or read-only: the error below still says it */ }
    throw new Error(detail);
  } finally { if (!stuck) fs.rmSync(aside, { recursive: true, force: true }); }
}

export function listBackups(): { dir: string; at: string; files: number }[] {
  const root = path.join(home(), "backups");
  try { return fs.readdirSync(root).sort().reverse().map((d) => ({ dir: path.join(root, d), at: d, files: fs.readdirSync(path.join(root, d)).filter((n) => n.endsWith(".origin")).length })); } catch { return []; }
}
export const omniforgeHome = home;
