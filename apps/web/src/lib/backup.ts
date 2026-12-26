/**
 * "Export everything": every project, plus the run history (traces and the file versions they refer to), in one ZIP.
 * Credentials are never included. Restore takes the same ZIP (Settings → Data), also in the macOS app.
 */
import { strFromU8, strToU8, unzipSync, zipSync } from "fflate";
import { exportProject, importProject, type Project } from "@omniforge/core";
import { useApp, type ProjectIndexItem } from "./store";
import { db, unsavedKeys } from "./storage";
import { flushJournal, journal } from "./trace";
import { download } from "./utils";

const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "") || "project";

export async function buildBackup(o: { history?: boolean } = {}): Promise<{ bytes: Uint8Array; projects: number; runs: number; missing: string[] }> {
  const { projects: listed, project } = useApp.getState();
  // the stored list also has projects another open tab added
  const stored = (await db.get<ProjectIndexItem[]>("projects:index")) ?? [];
  const projects = [...listed, ...stored.filter((i) => !listed.some((l) => l.id === i.id))];
  await flushJournal();
  const files: Record<string, Uint8Array> = {};
  let n = 0; const missing: string[] = [];
  for (const i of projects) {
    const p = i.id === project?.id ? project : await db.get<Project>(`project:${i.id}`);
    const name = p && `${slug(p.name)}-${p.id.slice(-6)}.omniforge.zip`;
    if (p) { files[name! in files ? `${slug(p.name)}-${slug(p.id)}.omniforge.zip` : name!] = exportProject(p); n++; } else missing.push(i.name);
  }
  let runs = 0;
  if (o.history !== false) {
    for (const r of await journal.list()) {
      const x = await journal.exportRun(r.id);
      if (x) { files[`history/${r.id}.json`] = strToU8(JSON.stringify(x)); runs++; }
    }
  }
  files["BACKUP.txt"] = strToU8(`OmniForge RE backup — ${new Date().toISOString()}\n${n} project(s) and ${runs} recorded run(s) (History).${missing.length ? `\nNOT INCLUDED (could not be read): ${missing.join(", ")}` : ""}\nRestore from Settings → Data → Restore backup. Credentials are never included.\n`);
  return { bytes: zipSync(files, { level: 1 }), projects: n, runs, missing };
}

/** Build the backup and hand it to the browser as a download. */
export async function exportEverything() {
  const b = await buildBackup();
  download(`omniforge-backup-${new Date().toISOString().slice(0, 10)}.zip`, b.bytes, "application/zip");
  if (b.missing.length) throw new Error(`Exported ${b.projects} project(s) and ${b.runs} recorded run(s), but these could not be read and are not in the file: ${b.missing.join(", ")}.`);
  return b;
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

/** What restoring this backup would do, without changing anything. */
export async function checkBackup(bytes: Uint8Array): Promise<BackupCheck> {
  const b = readBackup(bytes);
  const index = (await db.get<ProjectIndexItem[]>("projects:index")) ?? [];
  const known = new Set((await journal.list()).map((r) => r.id));
  return {
    projects: b.projects.map(({ project: p }) => { const have = localCopy(p.id, index); return { id: p.id, name: p.name, updatedAt: p.updatedAt, files: Object.keys(p.workspace.files).length, state: !have ? "new" : upToDate(have, p) ? "here" : "newer" }; }),
    runs: b.runs.length, newRuns: b.runs.filter((r) => !known.has(r.run.id)).length, unreadable: b.unreadable,
  };
}

/**
 * Restore a backup made by exportEverything (or the older project-only backup). Projects with the same id are replaced
 * only when the backup's copy is newer (the replaced version stays as a project of its own); recorded runs already present are kept. Everything readable is restored; if any
 * part was not, this throws with what was restored and what was not.
 */
export async function restoreBackup(bytes: Uint8Array): Promise<{ projects: number; skipped: number; runs: number }> {
  const b = readBackup(bytes);
  let projects = 0; let skipped = 0; let runs = 0;
  const problems = b.unreadable.length ? [`${b.unreadable.length} damaged or newer-version item(s) in the file: ${b.unreadable.slice(0, 5).join(", ")}${b.unreadable.length > 5 ? "…" : ""}`] : [];
  const index = (await db.get<ProjectIndexItem[]>("projects:index")) ?? [];
  for (const { project: p, bytes: v } of b.projects) {
    if (upToDate(localCopy(p.id, index), p)) { skipped++; continue; }
    try {
      await useApp.getState().importProjectFile(v);
      if (unsavedKeys().includes(`project:${p.id}`)) problems.push(`${p.name} is only kept in this tab (the browser refused to store it)`); else projects++;
    } catch (e) { problems.push(`${p.name}: ${(e as Error).message}`); }
  }
  try { runs = await journal.importRuns(b.runs); } catch (e) { problems.push(`run history: ${(e as Error).message}`); }
  if (problems.length) throw new Error(`Restored ${projects} project(s) and ${runs} recorded run(s)${skipped ? ` (${skipped} already up to date)` : ""}. Not restored: ${problems.join("; ")}.`);
  return { projects, skipped, runs };
}
