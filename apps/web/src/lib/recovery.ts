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

/** Add an interrupted run's answer to its chat (creating the chat, or its question, if the page died before they were saved). */
export function addInterruptedAnswer(p: Project, r: Interrupted): Project {
  const convs = p.conversations as unknown as ChatConv[];
  if (convs.some((c) => c.messages.some((m) => m.runId === r.id || m.contRuns?.includes(r.id)))) return p; // already there (finished, or recovered before)
  const continues = typeof r.data?.continues === "string" ? r.data.continues : undefined;
  if (continues) {
    // a run that was continuing an earlier cut-off answer: add what it wrote to that answer, not as a new message
    const chat = convs.find((c) => c.id === r.scope && c.messages.some((m) => m.id === continues));
    if (chat) return { ...p, conversations: convs.map((c) => (c !== chat ? c : { ...c, messages: c.messages.map((m) => (m.id !== continues ? m : { ...m, content: `${stitchContinuation(stripStatusNote(m.content), r.text)}\n\n${INTERRUPTED_NOTE}`, trace: [...(m.trace ?? []), ...stepsFromEvents(r.lastEvents)], interrupted: true, contRuns: [...(m.contRuns ?? []), r.id] })) })) as unknown as Project["conversations"] };
  }
  const question = r.lastEvents.find((e) => e.type === "start")?.detail ?? "";
  const at = new Date(r.endedAt ?? r.startedAt).toISOString();
  const answer: ChatMsg = { id: uid("m"), role: "assistant", content: `${r.text}${r.text ? "\n\n" : ""}${INTERRUPTED_NOTE}`, model: r.model, at, trace: stepsFromEvents(r.lastEvents), mode: typeof r.data?.mode === "string" ? r.data.mode : undefined, interrupted: true, runId: r.id };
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

/** Recover chat runs into their projects: the active project in memory (returned), other projects in storage. */
export async function recoverInterrupted(active: Project, runs: Interrupted[]): Promise<Project> {
  let out = active;
  const chats = runs.filter((r) => r.kind === "chat" && r.scope.startsWith("aichat:") && r.projectId);
  const byProject = new Map<string, Interrupted[]>();
  for (const r of chats) byProject.set(r.projectId!, [...(byProject.get(r.projectId!) ?? []), r]);
  for (const [pid, rs] of byProject) {
    let p = pid === active.id ? out : await db.get<Project>(`project:${pid}`);
    if (!p) continue;
    for (const r of rs.sort((a, b) => a.startedAt - b.startedAt)) p = addInterruptedAnswer(p, r);
    await db.set(`project:${pid}`, p);
    if (pid === active.id) out = p;
  }
  return out;
}
