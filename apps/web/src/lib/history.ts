/**
 * History actions over the run journal: restore one file version, rewind the whole workspace to any point, branch a chat
 * from any point of an answer. Every action is itself recorded as a run, so it can be undone the same way.
 */
import { rewindPlan, textAt, uid, type FileEventRef, type Project, type TraceEvent, type TraceRun } from "@omniforge/core";
import { flushJournal, journal, withActor } from "./trace";
import { useApp } from "./store";

/** Every recorded file change in a project, across all runs (AI runs, your own edits, earlier rewinds). */
export async function projectFileEvents(projectId: string): Promise<FileEventRef[]> {
  await flushJournal();
  const out: FileEventRef[] = [];
  for (const r of await journal.list()) {
    if (r.projectId !== projectId || !r.files) continue;
    for (const e of await journal.events(r.id)) if (e.type === "file" && e.path) out.push({ g: e.g, runId: r.id, path: e.path, before: e.before ?? null, after: e.after ?? null });
  }
  return out.sort((a, b) => a.g - b.g);
}

export interface RewindPreview { changes: { path: string; to: string | null; current?: string; same: boolean }[]; missing: string[] }

/** What rewinding the active project to point `g` would change (files already in that state are marked `same`). */
export async function previewRewind(projectId: string, g: number): Promise<RewindPreview> {
  const plan = rewindPlan(await projectFileEvents(projectId), g);
  const files = useApp.getState().project?.workspace.files ?? {};
  const changes: RewindPreview["changes"] = []; const missing: string[] = [];
  for (const [path, hash] of plan) {
    if (hash === null) { changes.push({ path, to: null, current: files[path], same: !(path in files) }); continue; }
    const c = await journal.blob(hash);
    if (c === undefined) { missing.push(path); continue; }
    changes.push({ path, to: c, current: files[path], same: files[path] === c });
  }
  return { changes, missing };
}

/** Apply file contents (null = delete) to the active project as a recorded run; returns the run id. */
function applyFiles(o: { kind: "rewind" | "restore"; title: string; projectId: string; detail: string; files: Map<string, string | null> }): string {
  const run = journal.start({ kind: o.kind, title: o.title, scope: `history:${o.kind}`, route: "/history", projectId: o.projectId, detail: o.detail });
  withActor(run, () => useApp.getState().mutate((p) => {
    const files = { ...p.workspace.files };
    for (const [path, c] of o.files) c === null ? delete files[path] : (files[path] = c);
    return { ...p, workspace: { ...p.workspace, files } };
  }));
  journal.end(run, "done", `${o.files.size} file${o.files.size === 1 ? "" : "s"}`);
  return run;
}

/** The user can switch project while a plan is being read: one project's versions must never land in another. */
function assertStillOpen(id: string) { if (useApp.getState().project?.id !== id) throw new Error("Another project was opened meanwhile, so nothing was changed. Try again."); }

/** Put the active project's workspace back as it was at point `g`. Returns the rewind's run id (undo = rewind to just before it). */
export async function rewindWorkspace(g: number, label: string): Promise<{ runId: string; changed: number; missing: string[] }> {
  const project = useApp.getState().project; if (!project) throw new Error("No project is open.");
  const { changes, missing } = await previewRewind(project.id, g);
  assertStillOpen(project.id);
  const todo = new Map(changes.filter((c) => !c.same).map((c) => [c.path, c.to] as const));
  const runId = applyFiles({ kind: "rewind", title: `Rewound the workspace to ${label}`, projectId: project.id, detail: `point ${g}`, files: todo });
  await journal.flush();
  return { runId, changed: todo.size, missing };
}

/** The point just before a run started (to undo a rewind or restore, or see the workspace before a run). */
export async function pointBefore(runId: string): Promise<number | undefined> {
  const first = (await journal.events(runId))[0];
  return first ? first.g - 1 : undefined;
}

/** Restore one file to a recorded version (hash), or delete it (null). */
export async function restoreFile(path: string, hash: string | null): Promise<string> {
  const project = useApp.getState().project; if (!project) throw new Error("No project is open.");
  let content: string | null = null;
  if (hash !== null) { const c = await journal.blob(hash); if (c === undefined) throw new Error("That version is no longer stored (history was pruned)."); content = c; }
  assertStillOpen(project.id);
  const runId = applyFiles({ kind: "restore", title: `${content === null ? "Removed" : "Restored"} ${path}`, projectId: project.id, detail: path, files: new Map([[path, content]]) });
  await journal.flush();
  return runId;
}

type ChatMsg = { id: string; role: string; content: string; at: string; runId?: string; contRuns?: string[]; model?: string };
type ChatConv = { id: string; title: string; messages: ChatMsg[]; mode?: string };

/**
 * A new chat holding the conversation up to this run's answer, with the answer as it was after `upto` events. The original
 * chat is left as it is. Returns the new chat's id, or undefined when the run's chat is not in the open project.
 */
export function branchChat(run: TraceRun, events: readonly TraceEvent[], upto: number, project: Project): { project: Project; chatId: string } | undefined {
  const convs = project.conversations as unknown as ChatConv[];
  const conv = convs.find((c) => c.id === run.scope); if (!conv) return undefined;
  const i = conv.messages.findIndex((m) => m.runId === run.id || m.contRuns?.includes(run.id));
  const question = events.find((e) => e.type === "start")?.detail ?? "";
  const before = i >= 0 ? conv.messages.slice(0, i) : [...conv.messages];
  const at = new Date().toISOString();
  const answer: ChatMsg = { id: uid("m"), role: "assistant", content: textAt(events, upto), at, model: run.model };
  const lastUser = [...before].reverse().find((m) => m.role === "user");
  const needsQuestion = i < 0 && !!question && !(lastUser && lastUser.content.startsWith(question));
  const chatId = `aichat:${uid("c")}`;
  const branch: ChatConv = { id: chatId, title: `Branch: ${conv.title}`.slice(0, 80), mode: conv.mode, messages: [...before.map((m) => ({ ...m, id: uid("m") })), ...(needsQuestion ? [{ id: uid("m"), role: "user", content: question, at }] : []), ...(answer.content ? [answer] : [])] };
  return { project: { ...project, conversations: [...convs, branch] as unknown as Project["conversations"] }, chatId };
}
