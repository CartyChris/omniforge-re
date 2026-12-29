/**
 * Export any single piece of work: a chat, a recorded run (with every file version it wrote), a workspace folder or file,
 * a snapshot, the agent task board, or one project. The builders are pure (they return the file to save), so they are
 * unit-tested; `saveExport` hands one to the browser. `importWork` takes any of them back where that makes sense.
 * Credentials are never part of a project, so none of these can contain them.
 */
import { strFromU8, strToU8, unzipSync, zipSync } from "fflate";
import { describeEvent, exportProject, textAt, type AgentTask, type Conversation, type Project, type Snapshot, type TraceEvent, type TraceRun } from "@omniforge/core";
import { projectZipEntries, zipChunks } from "../../../../packages/core/src/report/zipstream";
import { openSaveTarget, saveChunks } from "./saveFile";
import { download } from "./utils";

export interface ExportFile { name: string; data: string | Uint8Array; type: string }
export interface RunExport { run: TraceRun; events: TraceEvent[]; blobs: Record<string, string> }

export const slug = (s: string, fallback = "export") => s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 60) || fallback;
const stamp = (t: number | string) => new Date(t).toISOString().replace("T", " ").slice(0, 19);
const fence = (s: string) => { const n = Math.max(3, ...[...s.matchAll(/`{3,}/g)].map((m) => m[0].length + 1)); return "`".repeat(n); };

/* ---- chat ---- */
export function chatMarkdown(c: Conversation): string {
  const out = [`# ${c.title || "Chat"}`, "", `${c.messages.length} message(s)${c.agent ? ` · agent ${c.agent}` : ""}`, ""];
  for (const m of c.messages) {
    out.push(`## ${m.role === "user" ? "You" : m.role === "assistant" ? `Assistant${m.model ? ` (${m.model})` : ""}` : m.role} · ${stamp(m.at)}`, "", m.content, "");
  }
  return out.join("\n");
}
export function exportChat(c: Conversation, fmt: "md" | "json"): ExportFile {
  const base = `chat-${slug(c.title, "chat")}`;
  return fmt === "md" ? { name: `${base}.md`, data: chatMarkdown(c), type: "text/markdown" }
    : { name: `${base}.json`, data: JSON.stringify({ kind: "omniforge.chat", version: 1, conversation: c }, null, 2), type: "application/json" };
}

/* ---- a recorded run ---- */
export function runMarkdown(x: RunExport): string {
  const { run, events } = x;
  const out = [`# ${run.title}`, "", `- Kind: ${run.kind}`, `- Status: ${run.status}${run.error ? ` (${run.error})` : ""}`, `- Started: ${stamp(run.startedAt)}${run.endedAt ? ` · ended ${stamp(run.endedAt)}` : ""}`];
  if (run.model) out.push(`- Model: ${run.model}`);
  out.push(`- ${run.tools} tool call(s), ${run.files} file write(s), ${events.length} event(s)`, "", "## Timeline", "");
  for (const e of events) if (e.type !== "text") out.push(`- ${stamp(e.t)} — ${describeEvent(e).replace(/\n/g, " ")}`);
  const text = textAt(events);
  if (text) out.push("", "## Final text", "", text);
  return out.join("\n") + "\n";
}
/** The files a run left behind: each path's last version it wrote (deleted paths are left out). */
export function runFinalFiles(x: RunExport): Record<string, string> {
  const last = new Map<string, string | null>();
  for (const e of x.events) if (e.type === "file" && e.path) last.set(e.path, e.after ?? null);
  const out: Record<string, string> = {};
  for (const [p, h] of last) if (h && x.blobs[h] !== undefined) out[p] = x.blobs[h]!;
  return out;
}
/** run.json (re-importable in History), transcript.md, and files/ with what the run wrote. */
export function exportRunZip(x: RunExport): ExportFile {
  const files: Record<string, Uint8Array> = { "run.json": strToU8(JSON.stringify({ kind: "omniforge.run", version: 1, ...x })), "transcript.md": strToU8(runMarkdown(x)) };
  for (const [p, c] of Object.entries(runFinalFiles(x))) files[`files/${safeZipPath(p)}`] = strToU8(c);
  return { name: `run-${slug(x.run.title, "run")}-${x.run.id.slice(-6)}.zip`, data: zipSync(files, { level: 6 }), type: "application/zip" };
}

/* ---- workspace ---- */
export function safeZipPath(p: string): string {
  return p.replace(/\\/g, "/").split("/").filter((s) => s && s !== "." && s !== "..").join("/") || "file";
}
/** Every workspace file under `folder` (the folder name is kept as the top directory). An empty folder string means the whole workspace. */
export function folderFiles(files: Record<string, string>, folder: string): Record<string, string> {
  const pre = folder.replace(/\/+$/, ""); const out: Record<string, string> = {};
  for (const [p, c] of Object.entries(files)) if (!pre || p === pre || p.startsWith(`${pre}/`)) out[p] = c;
  return out;
}
export function exportFolder(files: Record<string, string>, folder: string, projectName = "workspace"): ExportFile {
  const picked = folderFiles(files, folder);
  if (!Object.keys(picked).length) throw new Error(folder ? `Nothing in ${folder} to export.` : "The workspace is empty.");
  const pre = folder.replace(/\/+$/, ""); const cut = pre.includes("/") ? pre.slice(0, pre.lastIndexOf("/") + 1) : "";
  const z: Record<string, Uint8Array> = {};
  for (const [p, c] of Object.entries(picked)) z[safeZipPath(cut && p.startsWith(cut) ? p.slice(cut.length) : p)] = strToU8(c);
  return { name: `${slug(pre ? pre.split("/").pop()! : projectName, "workspace")}.zip`, data: zipSync(z, { level: 6 }), type: "application/zip" };
}
export function exportFile(path: string, content: string): ExportFile {
  return { name: path.split("/").pop() || "file.txt", data: content, type: "text/plain" };
}
export function exportSnapshot(s: Snapshot): ExportFile {
  const z: Record<string, Uint8Array> = {};
  for (const [p, c] of Object.entries(s.files)) z[safeZipPath(p)] = strToU8(c);
  return { name: `snapshot-${slug(s.label, "snapshot")}.zip`, data: zipSync(z, { level: 6 }), type: "application/zip" };
}

/* ---- agent tasks (plans, teams, missions) ---- */
export function tasksMarkdown(tasks: AgentTask[], title = "Agent tasks"): string {
  const out = [`# ${title}`, "", `${tasks.length} task(s): ${tasks.filter((t) => t.status === "done").length} done, ${tasks.filter((t) => t.status === "failed").length} failed`, ""];
  for (const t of tasks) {
    out.push(`## ${t.objective}`, "", `- Role: ${t.role} · status: ${t.status}${t.model ? ` · ${t.model}` : ""}`);
    if (t.dependsOn.length) out.push(`- Depends on: ${t.dependsOn.join(", ")}`);
    if (t.acceptance.length) out.push("- Acceptance:", ...t.acceptance.map((a) => `  - ${a}`));
    if (t.files?.length) out.push(`- Files: ${t.files.join(", ")}`);
    if (t.tests?.length) out.push("- Tests:", ...t.tests.map((x) => `  - ${x.pass ? "pass" : "FAIL"} ${x.name}${x.detail ? ` — ${x.detail}` : ""}`));
    if (t.output) { const f = fence(t.output); out.push("", f, t.output, f); }
    out.push("");
  }
  return out.join("\n");
}
export function exportTasks(tasks: AgentTask[], fmt: "md" | "json", title = "Agent tasks"): ExportFile {
  return fmt === "md" ? { name: `${slug(title, "tasks")}.md`, data: tasksMarkdown(tasks, title), type: "text/markdown" }
    : { name: `${slug(title, "tasks")}.json`, data: JSON.stringify({ kind: "omniforge.tasks", version: 1, tasks }, null, 2), type: "application/json" };
}

/* ---- one project ---- */
export function exportOneProject(p: Project): ExportFile {
  return { name: `${slug(p.name, "project")}-${p.id.slice(-6)}.omniforge.zip`, data: exportProject(p), type: "application/zip" };
}

/** The same file, written while it is built: use this for saving, so a very large project does not have to fit in memory twice. */
export async function saveOneProject(p: Project): Promise<{ name: string; size: number }> {
  const name = `${slug(p.name, "project")}-${p.id.slice(-6)}.omniforge.zip`;
  const entries = projectZipEntries(p);
  const expected = entries.reduce((n, e) => n + (e.size ?? 0), 0);
  return { name, size: await saveChunks(await openSaveTarget(name, "application/zip", expected), zipChunks(entries)) };
}

/** Save a built export as a download. */
export function saveExport(f: ExportFile) { download(f.name, f.data, f.type); return f; }

/* ---- importing a single exported piece ---- */
export type ImportedWork =
  | { kind: "chat"; conversation: Conversation }
  | { kind: "run"; runs: RunExport[] }
  | { kind: "tasks"; tasks: AgentTask[] }
  | { kind: "project"; bytes: Uint8Array };

/** Recognise a file made by the exports above (a chat, run, task list or project). Throws on anything else. */
export function readWork(name: string, bytes: Uint8Array): ImportedWork {
  if (name.endsWith(".omniforge.zip")) return { kind: "project", bytes };
  if (bytes[0] === 0x50 && bytes[1] === 0x4b) {
    const z = unzipSync(bytes);
    if (z["run.json"]) return readWork("run.json", z["run.json"]);
    if (z["project.json"]) return { kind: "project", bytes };
    throw new Error("That ZIP isn't an OmniForge run or project export.");
  }
  let j: any; try { j = JSON.parse(strFromU8(bytes)); } catch { throw new Error("That file isn't an OmniForge export (not JSON or ZIP)."); }
  if (j?.kind === "omniforge.chat" && Array.isArray(j.conversation?.messages)) return { kind: "chat", conversation: j.conversation };
  if (j?.kind === "omniforge.run" && j.run?.id && Array.isArray(j.events)) return { kind: "run", runs: [{ run: j.run, events: j.events, blobs: j.blobs ?? {} }] };
  if (j?.run?.id && Array.isArray(j.events)) return { kind: "run", runs: [{ run: j.run, events: j.events, blobs: j.blobs ?? {} }] }; // a backup's history/<id>.json
  if (j?.kind === "omniforge.tasks" && Array.isArray(j.tasks)) return { kind: "tasks", tasks: j.tasks };
  throw new Error("That file isn't an OmniForge export this app can import.");
}
