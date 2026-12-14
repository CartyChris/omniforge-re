/**
 * "Export everything": every project, plus the run history (traces and the file versions they refer to), in one ZIP.
 * Credentials are never included. Restore takes the same ZIP (Settings → Data), also in the macOS app.
 */
import { strFromU8, strToU8, unzipSync, zipSync } from "fflate";
import { exportProject, importProject, type Project } from "@omniforge/core";
import { useApp, type ProjectIndexItem } from "./store";
import { db } from "./storage";
import { flushJournal, journal } from "./trace";
import { download } from "./utils";

const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "") || "project";

export async function buildBackup(o: { history?: boolean } = {}): Promise<{ bytes: Uint8Array; projects: number; runs: number }> {
  const { projects, project } = useApp.getState();
  await flushJournal();
  const files: Record<string, Uint8Array> = {};
  let n = 0;
  for (const i of projects) {
    const p = i.id === project?.id ? project : await db.get<Project>(`project:${i.id}`);
    if (p) { files[`${slug(p.name)}-${p.id.slice(-6)}.omniforge.zip`] = exportProject(p); n++; }
  }
  let runs = 0;
  if (o.history !== false) {
    for (const r of await journal.list()) {
      const x = await journal.exportRun(r.id);
      if (x) { files[`history/${r.id}.json`] = strToU8(JSON.stringify(x)); runs++; }
    }
  }
  files["BACKUP.txt"] = strToU8(`OmniForge RE backup — ${new Date().toISOString()}\n${n} project(s) and ${runs} recorded run(s) (History).\nRestore from Settings → Data → Restore backup. Credentials are never included.\n`);
  return { bytes: zipSync(files, { level: 1 }), projects: n, runs };
}

/** Build the backup and hand it to the browser as a download. */
export async function exportEverything() {
  const b = await buildBackup();
  download(`omniforge-backup-${new Date().toISOString().slice(0, 10)}.zip`, b.bytes, "application/zip");
  return b;
}

/**
 * Restore a backup made by exportEverything (or the older project-only backup). Projects with the same id are replaced
 * only when the backup's copy is newer; recorded runs already present are kept.
 */
export async function restoreBackup(bytes: Uint8Array): Promise<{ projects: number; skipped: number; runs: number }> {
  const z = unzipSync(bytes);
  let projects = 0; let skipped = 0;
  const index = (await db.get<ProjectIndexItem[]>("projects:index")) ?? [];
  for (const [k, v] of Object.entries(z)) {
    if (!k.endsWith(".omniforge.zip")) continue;
    const p = importProject(v);
    const have = index.find((i) => i.id === p.id);
    if (have && have.updatedAt >= p.updatedAt) { skipped++; continue; }
    await useApp.getState().importProjectFile(v);
    projects++;
  }
  const items = Object.entries(z).filter(([k]) => k.startsWith("history/") && k.endsWith(".json")).map(([, v]) => { try { return JSON.parse(strFromU8(v)); } catch { return null; } }).filter(Boolean);
  const runs = await journal.importRuns(items);
  if (!projects && !skipped && !runs) throw new Error("That isn't an OmniForge backup (no projects or history inside).");
  return { projects, skipped, runs };
}
