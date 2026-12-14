/**
 * After a reload, crash or closed tab: put each interrupted AI Chat answer back into its conversation, with the text and
 * steps it had so far and a Continue button, instead of losing it. Other kinds of run (plans, teams) stay in the run
 * journal as "interrupted"; their sections and the History page offer to resume or inspect them.
 */
import { stitchContinuation, uid, type Project, type TraceEvent, type TraceRun } from "@omniforge/core";
import { db } from "./storage";
import type { RunStep } from "./runs";

export const INTERRUPTED_NOTE = "_(interrupted: the page was closed or reloaded while this was being written. Use Continue to finish it.)_";
/** A trailing status note added to a partial answer: stopped, steered, an error, or interrupted. */
export const STATUS_NOTE = /\n*_\((?:stopped|steered|error: [^\n]*|interrupted: [^\n]*)\)_\s*$/u;
export const stripStatusNote = (s: string) => s.replace(STATUS_NOTE, "");

type ChatMsg = { id: string; role: string; content: string; at: string; model?: string; runId?: string; contRuns?: string[]; interrupted?: boolean; trace?: RunStep[]; mode?: string };
type ChatConv = { id: string; title: string; messages: ChatMsg[]; mode?: string };
export type Interrupted = TraceRun & { text: string; lastEvents: TraceEvent[] };

/** The steps a run had reached, rebuilt from its journal events (anything still running counts as failed: it was cut off). */
export function stepsFromEvents(events: readonly TraceEvent[]): RunStep[] {
  const steps: RunStep[] = [];
  const find = (kind: RunStep["kind"], id?: string, agent?: string) => steps.findIndex((s) => s.kind === kind && s.id === id && (s.agent ?? "") === (agent ?? ""));
  for (const e of events) {
    if (e.type === "tool" && e.id) steps.push({ kind: "tool", id: e.id, label: e.name ?? "tool", agent: e.agent, status: "running", detail: e.args?.slice(0, 120) });
    else if (e.type === "tool_result" && e.id) { const i = find("tool", e.id, e.agent); const detail = e.output?.split("\n").find((l) => l.trim())?.slice(0, 160); if (i >= 0) steps[i] = { ...steps[i]!, status: e.ok === false ? "failed" : "ok", detail: detail ?? steps[i]!.detail }; }
    else if (e.type === "agent" && e.id) {
      const status: RunStep["status"] = e.status === "ok" || e.status === "done" ? "ok" : e.status === "failed" ? "failed" : "running";
      const i = find("subagent", e.id, e.agent);
      if (i >= 0) steps[i] = { ...steps[i]!, status, detail: e.detail?.slice(0, 160) ?? steps[i]!.detail };
      else steps.push({ kind: "subagent", id: e.id, label: e.name ?? e.id, agent: e.agent, status, detail: e.detail?.slice(0, 160) });
    }
  }
  return steps.map((s) => (s.status === "running" ? { ...s, status: "failed" as const, detail: `${s.detail ? `${s.detail} — ` : ""}interrupted` } : s));
}

/** The note a saved answer ends with, by how its run ended. */
const endNote = (r: TraceRun): string => (r.status === "interrupted" ? INTERRUPTED_NOTE : r.status === "stopped" ? "_(stopped)_" : r.status === "error" ? `_(error: ${(r.error ?? "the run failed").replace(/\n/g, " ").slice(0, 200)})_` : "");
const withNote = (text: string, note: string) => (note ? `${text}${text ? "\n\n" : ""}${note}` : text);

/** Add a run's answer to its chat (creating the chat, or its question, if the page died before they were saved). An interrupted
 *  run is marked so and offers Continue; a finished one (whose project save was lost) goes back as it ended. */
export function addInterruptedAnswer(p: Project, r: Interrupted): Project {
  const convs = p.conversations as unknown as ChatConv[];
  if (convs.some((c) => c.messages.some((m) => m.runId === r.id || m.contRuns?.includes(r.id)))) return p; // already there (finished, or recovered before)
  const cut = r.status === "interrupted" || r.status === "running";
  const note = endNote(cut ? { ...r, status: "interrupted" } : r);
  const continues = typeof r.data?.continues === "string" ? r.data.continues : undefined;
  if (continues) {
    // a run that was continuing an earlier cut-off answer: add what it wrote to that answer, not as a new message
    const chat = convs.find((c) => c.id === r.scope && c.messages.some((m) => m.id === continues));
    if (chat) return { ...p, conversations: convs.map((c) => (c !== chat ? c : { ...c, messages: c.messages.map((m) => (m.id !== continues ? m : { ...m, content: withNote(stitchContinuation(stripStatusNote(m.content), r.text), note), trace: [...(m.trace ?? []), ...stepsFromEvents(r.lastEvents)], interrupted: cut, contRuns: [...(m.contRuns ?? []), r.id] })) })) as unknown as Project["conversations"] };
  }
  const question = r.lastEvents.find((e) => e.type === "start")?.detail ?? "";
  const at = new Date(r.endedAt ?? r.startedAt).toISOString();
  const answer: ChatMsg = { id: uid("m"), role: "assistant", content: withNote(r.text, note) || "(no answer)", model: r.model, at, trace: stepsFromEvents(r.lastEvents), mode: typeof r.data?.mode === "string" ? r.data.mode : undefined, ...(cut ? { interrupted: true } : {}), runId: r.id };
  const chat = convs.find((c) => c.id === r.scope);
  const userMsg = (): ChatMsg => ({ id: uid("m"), role: "user", content: question, at: new Date(r.startedAt).toISOString() });
  if (!chat) {
    const created: ChatConv = { id: r.scope, title: r.title || question.slice(0, 60) || "Recovered chat", messages: [...(question ? [userMsg()] : []), answer], mode: answer.mode };
    return { ...p, conversations: [...convs, created] as unknown as Project["conversations"] };
  }
  const lastUser = [...chat.messages].reverse().find((m) => m.role === "user");
  const needsQuestion = !!question && !(lastUser && lastUser.content.startsWith(question));
  return { ...p, conversations: convs.map((c) => (c.id === r.scope ? { ...c, messages: [...c.messages, ...(needsQuestion ? [userMsg()] : []), answer] } : c)) as unknown as Project["conversations"] };
}

const chatRuns = (runs: Interrupted[]) => runs.filter((r) => r.kind === "chat" && r.scope.startsWith("aichat:") && r.projectId).sort((a, b) => a.startedAt - b.startedAt);

/** Put a project's interrupted chat answers back into it (pure). */
export const applyRecovered = (p: Project, runs: Interrupted[]): Project => chatRuns(runs).filter((r) => r.projectId === p.id).reduce(addInterruptedAnswer, p);

/** Finished chat runs a project is missing because its last save was lost: only runs that ended after the project was last
 *  saved count, so an answer the user deleted afterwards is not brought back. */
export const missingFinished = (p: Project, runs: Interrupted[]): Interrupted[] => { const saved = Date.parse(p.updatedAt) || 0; return runs.filter((r) => r.projectId === p.id && (r.endedAt ?? 0) > saved); };

/** Put back finished answers whose project save was lost: the active project in memory (returned, and saved), others in storage. */
export async function reconcileFinished(active: Project, runs: Interrupted[]): Promise<Project> {
  if (!runs.length) return active;
  for (const pid of new Set(chatRuns(runs).map((r) => r.projectId!))) {
    if (pid === active.id) continue;
    const p = await db.get<Project>(`project:${pid}`); if (!p) continue;
    const next = applyRecovered(p, missingFinished(p, runs));
    if (next !== p) await db.set(`project:${pid}`, next);
  }
  const out = applyRecovered(active, missingFinished(active, runs));
  if (out !== active) await db.set(`project:${active.id}`, out);
  return out;
}

/** Recover chat runs into projects other than `activeId`, in storage. */
export async function recoverStored(activeId: string | undefined, runs: Interrupted[]): Promise<void> {
  for (const pid of new Set(chatRuns(runs).map((r) => r.projectId!))) {
    if (pid === activeId) continue;
    const p = await db.get<Project>(`project:${pid}`); if (!p) continue;
    const next = applyRecovered(p, runs);
    if (next !== p) await db.set(`project:${pid}`, next);
  }
}

/** Recover chat runs into their projects: the active project in memory (returned, and saved), other projects in storage. */
export async function recoverInterrupted(active: Project, runs: Interrupted[]): Promise<Project> {
  await recoverStored(active.id, runs);
  const out = applyRecovered(active, runs);
  if (out !== active) await db.set(`project:${active.id}`, out);
  return out;
}
