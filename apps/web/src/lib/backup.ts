/**
 * "Export everything": every project, plus the run history (traces and the file versions they refer to), in one ZIP.
 * Credentials are never included. Restore takes the same ZIP (Settings → Data), also in the macOS app.
 */
import { strFromU8, strToU8, unzipSync } from "fflate";
import { toast } from "sonner";
import { importProject, projectZipEntries, zipChunks, type Project, type ZipEntry } from "@omniforge/core";
import { requestApproval } from "./approvals";
import { useApp, type ProjectIndexItem } from "./store";
import { db, ls, unsavedKeys } from "./storage";
import { flushJournal, journal } from "./trace";
import { openSaveTarget, saveChunks } from "./saveFile";

const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "") || "project";

/** What a backup being written holds so far, and what could not be read for it. */
interface Written { projects: number; runs: number; missing: string[]; /** projects not reached yet */ left: string[]; /** in the file, but an import would not take all of them */ large: string[] }

/** The backup's entries. Projects and runs are read from storage one at a time, each only when the one before it is written. */
async function* backupEntries(w: Written, o: { history?: boolean; onProgress?: (message: string) => void }): AsyncGenerator<ZipEntry> {
  const { projects: listed, project } = useApp.getState();
  // the stored list also has projects another open tab added
  const stored = (await db.get<ProjectIndexItem[]>("projects:index")) ?? [];
  const projects = [...listed, ...stored.filter((i) => !listed.some((l) => l.id === i.id))];
  w.left = projects.map((p) => p.name);
  await flushJournal();
  const names = new Set<string>();
  for (const [k, i] of projects.entries()) {
    o.onProgress?.(`Exporting project ${k + 1} of ${projects.length}…`);
    try {
      const p = i.id === project?.id ? project : await db.get<Project>(`project:${i.id}`); if (!p) throw new Error("not stored");
      const entries = projectZipEntries(p); // a project that can't be written fails here, before its entry is begun
      let name = `${slug(p.name)}-${p.id.slice(-6)}.omniforge.zip`; if (names.has(name)) name = `${slug(p.name)}-${slug(p.id)}.omniforge.zip`;
      names.add(name);
      yield { path: name, data: zipChunks(entries), store: true };
      w.projects++; if (entries[0]?.warning) w.large.push(`${p.name}: ${entries[0].warning}`);
    } catch { w.missing.push(i.name); }
    w.left.shift();
  }
  if (o.history !== false) {
    const runs = await journal.list().catch(() => { w.missing.push("the run history"); return []; });
    for (const [k, r] of runs.entries()) {
      if (k % 20 === 0) o.onProgress?.(`Exporting recorded run ${k + 1} of ${runs.length}…`);
      let json: string | undefined;
      try { const x = await journal.exportRun(r.id); json = x && JSON.stringify(x); } catch { w.missing.push(`run "${r.title}"`); }
      if (json) { yield { path: `history/${r.id}.json`, data: strToU8(json) }; w.runs++; }
    }
  }
  yield { path: "BACKUP.txt", data: strToU8(`OmniForge RE backup — ${new Date().toISOString()}\n${w.projects} project(s) and ${w.runs} recorded run(s) (History).${w.missing.length ? `\nNOT INCLUDED (could not be read): ${w.missing.join(", ")}` : ""}${w.large.length ? `\nCAN'T BE RESTORED WHOLE: ${w.large.join(" ")}` : ""}\nRestore from Settings → Data → Restore backup. Credentials are never included.\n`) };
}
const nothingYet = (): Written => ({ projects: 0, runs: 0, missing: [], left: [], large: [] });

/** The whole backup in memory (tests, and callers that need the bytes). `exportEverything` writes the same archive as it goes. */
export async function buildBackup(o: { history?: boolean } = {}): Promise<{ bytes: Uint8Array; projects: number; runs: number; missing: string[] }> {
  const w = nothingYet(); const parts: Uint8Array[] = [];
  for await (const c of zipChunks(backupEntries(w, o), { level: 1 })) parts.push(c);
  return { bytes: new Uint8Array(await new Blob(parts as BlobPart[]).arrayBuffer()), projects: w.projects, runs: w.runs, missing: w.missing };
}

const some = (xs: string[]) => `${xs.slice(0, 5).join(", ")}${xs.length > 5 ? ` and ${xs.length - 5} more` : ""}`;

/** Write the backup to a file, one project at a time. Throws when anything is not in the file, saying what. */
export async function exportEverything(): Promise<{ projects: number; runs: number; missing: string[]; size: number }> {
  const w = nothingYet(); const id = "export-everything";
  // what this app stores, without downloaded engines and models; only the browsers that can ask where to save report it
  const used = await globalThis.navigator?.storage?.estimate?.().then((e) => (e as { usageDetails?: { indexedDB?: number } }).usageDetails?.indexedDB, () => undefined);
  const target = await openSaveTarget(`omniforge-backup-${new Date().toISOString().slice(0, 10)}.zip`, "application/zip", used ?? 0);
  let size: number;
  try { size = await saveChunks(target, zipChunks(backupEntries(w, { onProgress: (m) => toast.loading(m, { id }) }), { level: 1 })); }
  catch (e) {
    throw new Error(`The export stopped and no file was saved: ${(e as Error).message.replace(/\.$/, "")}.${w.left.length ? ` Not exported: ${some(w.left)}.` : ""} Nothing in this browser was changed.`);
  } finally { toast.dismiss(id); }
  if (w.large.length) toast.warning(some(w.large), { duration: Infinity });
  if (w.missing.length) throw new Error(`Exported ${w.projects} project(s) and ${w.runs} recorded run(s), but these could not be read and are not in the file: ${w.missing.join(", ")}.`);
  return { projects: w.projects, runs: w.runs, missing: w.missing, size };
}

type RunItem = Awaited<ReturnType<typeof journal.exportRun>> & object;
export interface BackupContents { projects: { project: Project; bytes: Uint8Array }[]; runs: RunItem[]; /** entries that are damaged or from a newer version */ unreadable: string[] }

/** Read a whole backup without changing anything, so a damaged one is known before the first write. */
export function readBackup(bytes: Uint8Array): BackupContents {
  let z: Record<string, Uint8Array>;
  try { z = unzipSync(bytes); } catch { throw new Error("This file can't be read: it is damaged, incomplete or not a ZIP. Nothing was changed."); }
  const out: BackupContents = { projects: [], runs: [], unreadable: [] };
  for (const [k, v] of Object.entries(z)) {
    if (k.endsWith(".omniforge.zip")) { try { out.projects.push({ project: importProject(v), bytes: v }); } catch { out.unreadable.push(k); } }
    else if (k.startsWith("history/") && k.endsWith(".json")) {
      try { const r = JSON.parse(strFromU8(v)) as RunItem; if (typeof r?.run?.id !== "string" || !Array.isArray(r.events)) throw new Error("not a run"); out.runs.push(r); } catch { out.unreadable.push(k); }
    }
  }
  if (!out.projects.length && !out.runs.length && !out.unreadable.length) throw new Error("That isn't an OmniForge backup (no projects or history inside).");
  return out;
}

/** The copy of a project in this browser; the open one can hold edits newer than the stored list. */
const localCopy = (id: string, index: ProjectIndexItem[]) => { const open = useApp.getState().project; return open?.id === id ? open : index.find((i) => i.id === id); };
const upToDate = (have: { updatedAt: string } | undefined, p: Project) => !!have && Date.parse(have.updatedAt) >= Date.parse(p.updatedAt);

export interface BackupCheck { projects: { id: string; name: string; updatedAt: string; files: number; state: "new" | "newer" | "here" }[]; runs: number; newRuns: number; unreadable: string[] }

/** Backups whose check, damaged items included, was already shown: restoring one does not ask about them again. */
const reviewed = new WeakSet<Uint8Array>();

/** What restoring this backup would do, without changing anything. */
export async function checkBackup(bytes: Uint8Array): Promise<BackupCheck> {
  const b = readBackup(bytes); reviewed.add(bytes);
  const index = (await db.get<ProjectIndexItem[]>("projects:index")) ?? [];
  const known = new Set((await journal.list()).map((r) => r.id));
  return {
    projects: b.projects.map(({ project: p }) => { const have = localCopy(p.id, index); return { id: p.id, name: p.name, updatedAt: p.updatedAt, files: Object.keys(p.workspace.files).length, state: !have ? "new" : upToDate(have, p) ? "here" : "newer" }; }),
    runs: b.runs.length, newRuns: b.runs.filter((r) => !known.has(r.run.id)).length, unreadable: b.unreadable,
  };
}

/** How much an undo put back. `kept` names projects changed after the restore: they are left alone, so that work is not lost. */
export interface UndoResult { projects: number; runs: number; kept: string[] }
export class RestoreError extends Error {
  /** Set when something was written: puts projects and history back as they were before the restore. */
  constructor(message: string, readonly undo?: () => Promise<UndoResult>) { super(message); this.name = "RestoreError"; }
}

/** The store notes here which save of a project is the latest (see store.ts); an undo puts the note back too. */
const markKey = (id: string) => `omniforge.saved:${id}`;
const ACTIVE = "omniforge.activeProject";
const setRaw = (k: string, v: string | null) => { if (v !== null) ls.setRaw(k, v); else { try { localStorage.removeItem(k); } catch { /* storage blocked */ } } };

/** Notes what a restore is about to change, so all of it can be put back. */
async function restoreJournal() {
  const app = useApp.getState();
  await app.openProject(""); // no such project: this only finishes a save still on its way
  const index = (await db.get<ProjectIndexItem[]>("projects:index")) ?? []; const openId = useApp.getState().project?.id; const active = ls.raw(ACTIVE);
  const touched = new Map<string, { before?: Project; mark: string | null; restored: string }>(); const copies = new Map<string, string>(); const runs = new Map<string, RunItem>();
  let undone = false;
  return {
    index,
    async project(p: Project, write: () => Promise<void>) {
      const before = await db.get<Project>(`project:${p.id}`); const had = new Set((await db.get<ProjectIndexItem[]>("projects:index"))?.map((i) => i.id));
      const first = touched.get(p.id); touched.set(p.id, first ? { ...first, restored: p.updatedAt } : { before, mark: ls.raw(markKey(p.id)), restored: p.updatedAt });
      try { await write(); }
      finally { if (before) for (const i of (await db.get<ProjectIndexItem[]>("projects:index")) ?? []) if (!had.has(i.id) && i.id !== p.id && i.updatedAt === before.updatedAt && i.name.startsWith(before.name.slice(0, 90))) copies.set(i.id, i.updatedAt); }
    },
    run(r: RunItem) { runs.set(r.run.id, r); },
    changed: () => touched.size + runs.size > 0,
    async undo(): Promise<UndoResult> {
      if (undone) throw new Error("This restore was already undone."); undone = true;
      await useApp.getState().openProject("");
      const back = new Set<string>(); const kept: string[] = []; const stuck: string[] = []; const gone = new Set<string>();
      for (const [id, t] of touched) {
        const now = await db.get<Project>(`project:${id}`);
        if (now && now.updatedAt !== t.restored && now.updatedAt !== t.before?.updatedAt) { kept.push(now.name); continue; }
        if (t.before) { await db.set(`project:${id}`, t.before); if (unsavedKeys().includes(`project:${id}`)) stuck.push(t.before.name); } else await db.del(`project:${id}`);
        setRaw(markKey(id), t.mark); back.add(id);
      }
      // the copies made of replaced versions are not needed once the originals are back, unless one was changed or an original is not safely stored
      if (!kept.length && !stuck.length) for (const [id, at] of copies) if ((await db.get<Project>(`project:${id}`))?.updatedAt === at) { await db.del(`project:${id}`); setRaw(markKey(id), null); gone.add(id); }
      const old = new Set(index.map((i) => i.id));
      const projects = await db.update<ProjectIndexItem[]>("projects:index", (cur) => {
        const now = new Map((cur ?? []).map((i) => [i.id, i]));
        return [...[...now.values()].filter((i) => !old.has(i.id) && !back.has(i.id) && !gone.has(i.id)), ...index.flatMap((i) => (back.has(i.id) ? [i] : now.has(i.id) ? [now.get(i.id)!] : []))];
      });
      useApp.setState({ projects });
      const open = useApp.getState().project?.id;
      if (open && (back.has(open) || gone.has(open))) {
        if (openId) await useApp.getState().openProject(openId); else { useApp.setState({ project: null }); setRaw(ACTIVE, active); }
      }
      // a run cut off half-way has parts but no record, and only runs with a record can be removed
      for (const r of runs.values()) await journal.importRuns([{ ...r, events: [], blobs: {} }]).catch(() => 0);
      if (runs.size) await journal.remove([...runs.keys()]);
      if (stuck.length) throw new Error(`The browser has no room to store ${some(stuck)}. The earlier version is open in this tab only, and as a copy in your projects: export everything now.`);
      return { projects: back.size, runs: runs.size, kept };
    },
  };
}

/** Say that a restore is incomplete, with one click to take it back. Stays until it is answered. */
function offerUndo(undo: () => Promise<UndoResult>) {
  toast.warning("The backup was only partly restored. What was restored is kept unless you undo it.", {
    id: "restore-undo", duration: Infinity, cancel: { label: "Keep", onClick: () => undefined },
    action: { label: "Undo this restore", onClick: () => void undo().then((r) => toast.success(`Your projects and history are as they were before the restore.${r.kept.length ? ` Left alone because you changed them since: ${some(r.kept)}.` : ""}`), (e) => toast.error(`The restore could not be undone completely: ${(e as Error).message}`)) },
  });
}

const askAboutDamage = (b: BackupContents) => typeof window === "undefined" ? Promise.resolve(true) : requestApproval({
  kind: "write", title: "Restore the readable part of this backup?",
  detail: `${b.unreadable.length} item(s) in it are damaged or from a newer version and can't be restored: ${some(b.unreadable)}. ${b.projects.length} project(s) and ${b.runs.length} recorded run(s) can be read. Nothing has been changed yet.`,
});

/**
 * Restore a backup made by exportEverything (or the older project-only backup). The whole file is read first, and damaged items are
 * shown before anything is written. Projects with the same id are replaced only when the backup's copy is newer (the replaced version
 * stays as a project of its own); recorded runs already present are kept. Everything readable is restored; if any part was not, this
 * throws a RestoreError with what was restored and what was not. When a write failed, it also offers to undo the restore.
 */
export async function restoreBackup(bytes: Uint8Array, o: { confirmDamaged?: (b: BackupContents) => Promise<boolean> } = {}): Promise<{ projects: number; skipped: number; runs: number; undo: () => Promise<UndoResult> }> {
  const b = readBackup(bytes);
  if (b.unreadable.length) {
    if (!b.projects.length && !b.runs.length) throw new Error(`Everything in this backup is damaged or from a newer version: ${some(b.unreadable)}. Nothing was changed.`);
    if (!reviewed.has(bytes) && !(await (o.confirmDamaged ?? askAboutDamage)(b))) throw new Error("Restore cancelled. Nothing was changed.");
  }
  let projects = 0; let skipped = 0; let runs = 0; const failed: string[] = [];
  const undo = await restoreJournal();
  for (const { project: p, bytes: v } of b.projects) {
    if (upToDate(localCopy(p.id, undo.index), p)) { skipped++; continue; }
    try {
      await undo.project(p, () => useApp.getState().importProjectFile(v));
      if (unsavedKeys().includes(`project:${p.id}`)) failed.push(`${p.name} is only kept in this tab (the browser refused to store it)`); else projects++;
    } catch (e) { failed.push(`${p.name}: ${(e as Error).message}`); }
  }
  try {
    const known = new Set((await journal.list()).map((r) => r.id));
    for (const r of b.runs) if (!known.has(r.run.id)) { undo.run(r); runs += await journal.importRuns([r]); known.add(r.run.id); }
  } catch (e) { failed.push(`run history: ${(e as Error).message}`); }
  const problems = [...(b.unreadable.length ? [`${b.unreadable.length} damaged or newer-version item(s) in the file: ${some(b.unreadable)}`] : []), ...failed];
  if (problems.length) {
    const back = failed.length && undo.changed() ? undo.undo : undefined; if (back) offerUndo(back);
    throw new RestoreError(`Restored ${projects} project(s) and ${runs} recorded run(s)${skipped ? ` (${skipped} already up to date)` : ""}. Not restored: ${problems.join("; ")}.`, back);
  }
  return { projects, skipped, runs, undo: undo.undo };
}
