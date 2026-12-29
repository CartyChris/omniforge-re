/**
 * Project persistence: the same on-disk/exported shape is used by the web app
 * (IndexedDB/server) and the macOS app (filesystem), so a project begun in one
 * continues in the other.
 */
import { strFromU8, strToU8, unzipSync, zipSync } from "fflate";
import { ProjectFileSchema, SCHEMA_VERSION } from "../schema.js";
import type { Investigation, Project, Snapshot } from "../schema.js";
import { safeEntryPath } from "../analyze/archive.js";
import { now, uid } from "../util/index.js";

export class ProjectImportError extends Error {}

export function createProject(name: string, o: { description?: string; localOnly?: boolean } = {}): Project {
  const t = now();
  return {
    schemaVersion: SCHEMA_VERSION,
    id: uid("prj"),
    name: name.trim().slice(0, 120) || "Untitled project",
    description: o.description ?? "",
    createdAt: t,
    updatedAt: t,
    localOnly: o.localOnly ?? false,
    investigations: [],
    workspace: { files: {}, open: [] },
    snapshots: [],
    conversations: [],
    tasks: [],
    builds: [],
    deployments: [],
    featureLibrary: [],
  };
}

export const touch = <T extends Project>(p: T): T => ({ ...p, updatedAt: now() });

export function upsertInvestigation(p: Project, inv: Investigation): Project {
  const i = p.investigations.findIndex((x) => x.id === inv.id);
  const investigations = i >= 0 ? p.investigations.map((x, j) => (j === i ? inv : x)) : [...p.investigations, inv];
  return touch({ ...p, investigations });
}

export function writeFile(p: Project, path: string, content: string): Project {
  const safe = safeEntryPath(path);
  if (!safe) throw new Error(`Unsafe workspace path: ${path}`);
  return touch({ ...p, workspace: { ...p.workspace, files: { ...p.workspace.files, [safe]: content } } });
}

/** A path typed by a person, made safe for a workspace: forward slashes, no "..", no drive letter, no empty parts. */
export function workspacePath(input: string): string {
  const raw = input.trim().replace(/\\/g, "/").replace(/^\/+/, "");
  const safe = safeEntryPath(raw);
  if (!safe || safe.length > 500) throw new Error("Use a relative path like src/app.ts");
  return safe;
}

/** Why a file can't be created at `path`, or null. Names that differ only by case are one file on a Mac or Windows disk. */
export function pathClash(paths: Iterable<string>, path: string, moving?: string): string | null {
  const key = path.toLowerCase();
  for (const p of paths) {
    if (p === moving) continue;
    if (p === path) return "That file already exists";
    const k = p.toLowerCase();
    if (k === key) return `${p} already exists. Names that differ only in capital letters are the same file on a Mac`;
    if (k.startsWith(`${key}/`)) return `${path} is already a folder`;
    if (key.startsWith(`${k}/`)) return `${p} is a file, so it can't contain other files`;
  }
  return null;
}

/** Deletes that must reach the disk before the writes: after renaming app.ts to App.ts, deleting "app.ts" last would remove the new file on a Mac. */
export function deletesBeforeWrites(edits: ReadonlyMap<string, string | null>): string[] {
  const written = new Set([...edits].filter(([, c]) => c !== null).map(([p]) => p.toLowerCase()));
  return [...edits].filter(([p, c]) => c === null && written.has(p.toLowerCase())).map(([p]) => p);
}

export interface TextMatch { path: string; line: number; text: string }

/** Plain, case-insensitive text search over workspace files, one result per line, capped so one common letter can't flood the page. */
export function searchFiles(paths: readonly string[], get: (p: string) => string | undefined, query: string, limit = 200): { matches: TextMatch[]; more: boolean } {
  const q = query.toLowerCase(); const matches: TextMatch[] = [];
  if (!q.trim()) return { matches, more: false };
  for (const path of paths) {
    const content = get(path);
    if (!content || !content.toLowerCase().includes(q)) continue;
    const lines = content.split(/\r\n|\r|\n/);
    for (let i = 0; i < lines.length; i++) {
      const at = lines[i]!.toLowerCase().indexOf(q);
      if (at < 0) continue;
      if (matches.length >= limit) return { matches, more: true };
      const from = Math.max(0, at - 40); // keep the match in view on long (minified) lines
      matches.push({ path, line: i + 1, text: `${from ? "…" : ""}${lines[i]!.slice(from, from + 160).trim()}` });
    }
  }
  return { matches, more: false };
}

export function deleteFile(p: Project, path: string): Project {
  const files = { ...p.workspace.files };
  delete files[path];
  return touch({ ...p, workspace: { ...p.workspace, files, open: p.workspace.open.filter((x) => x !== path), active: p.workspace.active === path ? undefined : p.workspace.active } });
}

export function createSnapshot(p: Project, label: string): { project: Project; snapshot: Snapshot } {
  const snapshot: Snapshot = { id: uid("snap"), label: label.slice(0, 120), at: now(), files: { ...p.workspace.files } };
  return { project: touch({ ...p, snapshots: [snapshot, ...p.snapshots].slice(0, 50) }), snapshot };
}

/** Restoring first takes an automatic snapshot, so a restore is itself undoable. */
export function restoreSnapshot(p: Project, id: string): Project {
  const s = p.snapshots.find((x) => x.id === id);
  if (!s) throw new Error("Snapshot not found");
  const { project } = createSnapshot(p, `Auto-backup before restoring “${s.label}”`);
  return touch({ ...project, workspace: { ...project.workspace, files: { ...s.files }, open: project.workspace.open.filter((f) => f in s.files) } });
}

export function diffSnapshots(a: Record<string, string>, b: Record<string, string>) {
  const added = Object.keys(b).filter((k) => !(k in a));
  const removed = Object.keys(a).filter((k) => !(k in b));
  const changed = Object.keys(b).filter((k) => k in a && a[k] !== b[k]);
  return { added, removed, changed };
}

/**
 * What an import accepts, checked at export too so nobody finds out later. 400 MB: browsers hold a text of about 512 MB at most, and
 * reading a project needs its size several times over. Above `ratioFrom`, a file that was squeezed further than `ratio` is a bomb, not a project.
 */
export const PROJECT_LIMITS = { files: 5000, totalBytes: 400_000_000, ratio: 200, ratioFrom: 100_000_000 };
const mb = (n: number) => `${Math.ceil(n / 1e6).toLocaleString("en")} MB`;

/** Size as UTF-8, without making the bytes. */
function utf8Bytes(s: string): number {
  let n = s.length;
  for (let i = 0; i < s.length; i++) { const c = s.charCodeAt(i); if (c > 0x7f) n += c > 0x7ff && (c < 0xd800 || c > 0xdfff) ? 2 : 1; } // each half of a surrogate pair: 2 of its 4 bytes
  return n;
}

/** Why an export with this project.json could not be imported whole, or null. */
export function importWarning(json: string, files: number, limits: Partial<typeof PROJECT_LIMITS> = {}): string | null {
  const o = { ...PROJECT_LIMITS, ...limits };
  const bytes = json.length * 3 <= o.totalBytes ? 0 : utf8Bytes(json); // a character is at most 3 bytes per unit: most projects need no count
  if (bytes > o.totalBytes) return `This project is ${mb(bytes)}, and OmniForge can import at most ${mb(o.totalBytes)}. The file holds everything, but it can't be imported again. Delete old checkpoints or large files and export once more.`;
  if (files > o.files) return `This project has ${files.toLocaleString("en")} files, and an import keeps only the first ${o.files.toLocaleString("en")}. The exported file holds all of them.`;
  return null;
}

/** Export as a ZIP: project.json (authoritative) + files/ for human access. */
export function exportProject(p: Project): Uint8Array {
  const out: Record<string, Uint8Array> = { "project.json": strToU8(JSON.stringify(p, null, 2)) };
  for (const [path, content] of Object.entries(p.workspace.files)) {
    const safe = safeEntryPath(path);
    if (safe) out[`files/${safe}`] = strToU8(content);
  }
  return zipSync(out, { level: 6 });
}

/** Import an untrusted project file (.zip export or raw project.json). */
export function importProject(input: Uint8Array | string, limits: Partial<typeof PROJECT_LIMITS> = {}): Project {
  const o = { ...PROJECT_LIMITS, ...limits }; let json: string;
  const tooLarge = (n: number) => new ProjectImportError(`Project file too large: ${mb(n)}, and the limit is ${mb(o.totalBytes)}`);
  if (typeof input === "string") json = input;
  else if (input[0] === 0x50 && input[1] === 0x4b) {
    let entries: Record<string, Uint8Array>; let found = false;
    try {
      // sizes are what the archive claims; fflate never writes more than that, so checking the claim bounds the memory
      entries = unzipSync(input, { filter: (f) => {
        if (f.name !== "project.json" || found) return false; // a second one of that name would only cost memory
        found = true;
        if (f.originalSize > o.totalBytes) throw tooLarge(f.originalSize);
        if (f.originalSize > o.ratioFrom && f.originalSize > f.size * o.ratio) throw new ProjectImportError(`project.json would unpack to ${mb(f.originalSize)} from ${mb(f.size)}, which looks like a ZIP bomb`);
        return true;
      } });
    } catch (e) {
      if (e instanceof ProjectImportError) throw e;
      throw new ProjectImportError(`Invalid project archive: ${(e as Error).message}`);
    }
    if (!entries["project.json"]) throw new ProjectImportError("Archive has no project.json");
    json = strFromU8(entries["project.json"]);
  } else { if (input.length > o.totalBytes) throw tooLarge(input.length); json = strFromU8(input); }
  if (json.length > o.totalBytes) throw tooLarge(json.length);
  let raw: unknown;
  try {
    raw = JSON.parse(json);
  } catch (e) {
    throw new ProjectImportError(`Not valid JSON: ${(e as Error).message}`);
  }
  const parsed = ProjectFileSchema.safeParse(raw);
  if (!parsed.success) throw new ProjectImportError(`Not a valid OmniForge project: ${parsed.error.issues.slice(0, 3).map((i) => `${i.path.join(".")}: ${i.message}`).join("; ")}`);
  const p = parsed.data as unknown as Project;
  // sanitise workspace paths: imported projects may be hostile
  const files: Record<string, string> = {};
  let n = 0;
  for (const [path, content] of Object.entries(p.workspace.files)) {
    const safe = safeEntryPath(path);
    if (!safe || ++n > o.files) continue;
    files[safe] = content;
  }
  return {
    ...p,
    id: p.id, // keep identity so re-import replaces rather than duplicates
    workspace: { ...p.workspace, files, open: p.workspace.open.filter((x) => x in files), active: p.workspace.active && p.workspace.active in files ? p.workspace.active : undefined },
    snapshots: (p.snapshots as Snapshot[]).map((s) => ({ ...s, files: Object.fromEntries(Object.entries(s.files ?? {}).flatMap(([k, v]) => { const sk = safeEntryPath(k); return sk ? [[sk, v]] : []; })) })),
  };
}

/** Which headline numbers a project card shows. */
export function projectStats(p: Project) {
  const inv = p.investigations;
  return {
    investigations: inv.length,
    pages: inv.reduce((n, i) => n + i.pages.length, 0),
    features: inv.reduce((n, i) => n + i.features.length, 0),
    files: Object.keys(p.workspace.files).length,
    snapshots: p.snapshots.length,
    deployments: p.deployments.length,
  };
}
