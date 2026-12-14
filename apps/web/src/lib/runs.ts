/**
 * Live AI runs, kept outside the page components.
 *
 * A run started in AI Chat, Build Studio, Remake, Repo Rip, Agent Teams or the Workspace AI keeps going when you switch
 * sections. When you come back it shows live again, with Stop and Steer. The top bar lists every run that is still going.
 * Everything a run does is also written to the run journal (lib/trace.ts): after a reload or crash the run shows as
 * "interrupted" with its text and steps so far, ready to continue, and History can replay it.
 */
import { create } from "zustand";
import { journal, withActor, type RunKind, type RunStatus } from "./trace";

export interface RunStep {
  kind: "tool" | "subagent";
  id: string;
  label: string;
  agent?: string;
  status: "running" | "ok" | "failed";
  detail?: string;
  /** kept in the journal (History), not shown in the live list */
  args?: string;
  output?: string;
}

export interface LiveRun {
  id: string;
  scope: string;
  kind: RunKind;
  title: string;
  /** where the run is shown, e.g. "/chat?c=aichat:…" */
  route: string;
  startedAt: number;
  model?: string;
  text: string;
  steps: RunStep[];
  abort: AbortController;
  /** a steering note: the run stops and continues with it */
  steer: { text: string; items: unknown[] } | null;
  /** section-specific live state (chat mode, a plan's tasks, …) */
  data: Record<string, unknown>;
}

export const useRuns = create<{ runs: Record<string, LiveRun> }>(() => ({ runs: {} }));

const patch = (id: string, f: (r: LiveRun) => Partial<LiveRun>) => useRuns.setState((s) => (s.runs[id] ? { runs: { ...s.runs, [id]: { ...s.runs[id]!, ...f(s.runs[id]!) } } } : s));

export function startRun(o: { scope: string; kind: RunKind; title: string; route: string; model?: string; projectId?: string; data?: Record<string, unknown>; detail?: string; persist?: Record<string, unknown> }): LiveRun {
  const id = journal.start({ kind: o.kind, title: o.title, scope: o.scope, route: o.route, projectId: o.projectId, model: o.model, detail: o.detail, data: o.persist });
  const run: LiveRun = { id, scope: o.scope, kind: o.kind, title: o.title, route: o.route, startedAt: Date.now(), model: o.model, text: "", steps: [], abort: new AbortController(), steer: null, data: o.data ?? {} };
  useRuns.setState((s) => ({ runs: { ...s.runs, [id]: run } }));
  return run;
}

/** The run's full text so far (the journal stores only what changed). */
export function runText(id: string, text: string) {
  const r = useRuns.getState().runs[id]; if (!r || r.text === text) return;
  journal.text(id, text);
  patch(id, () => ({ text }));
}

const stepKey = (s: RunStep) => `${s.kind}:${s.agent ?? ""}:${s.id}`;
/** Update the run's steps; new and finished steps are written to the journal. */
export function runSteps(id: string, f: (s: RunStep[]) => RunStep[]) {
  const r = useRuns.getState().runs[id]; if (!r) return;
  const next = f(r.steps);
  const before = new Map(r.steps.map((s) => [stepKey(s), s] as const));
  for (const s of next) {
    const was = before.get(stepKey(s));
    if (!was) journal.event(id, s.kind === "tool" ? { type: "tool", id: s.id, name: s.label, agent: s.agent, args: s.args ?? s.detail } : { type: "agent", id: s.id, name: s.label, agent: s.agent, status: s.status, detail: s.detail });
    if ((!was && s.status !== "running") || (was && was.status !== s.status)) journal.event(id, s.kind === "tool" ? { type: "tool_result", id: s.id, name: s.label, agent: s.agent, ok: s.status === "ok", output: s.output ?? s.detail } : { type: "agent", id: s.id, name: s.label, agent: s.agent, status: s.status, detail: s.output ?? s.detail });
  }
  patch(id, () => ({ steps: next }));
}

/** Live-only state (not journaled), e.g. a plan's task list for the page that shows it. */
export function runData(id: string, d: Record<string, unknown>, o: { persist?: Record<string, unknown> } = {}) {
  patch(id, (r) => ({ data: { ...r.data, ...d } }));
  if (o.persist) journal.data(id, o.persist);
}

export function runNote(id: string, detail: string) { journal.event(id, { type: "note", detail }); }

export function finishRun(id: string, status: Exclude<RunStatus, "running" | "interrupted">, detail?: string) {
  const r = useRuns.getState().runs[id]; if (!r) return;
  journal.end(id, status, detail);
  useRuns.setState((s) => { const { [id]: _, ...rest } = s.runs; return { runs: rest }; });
  finished.forEach((fn) => fn(r, status));
}

export function stopRun(id: string) { useRuns.getState().runs[id]?.abort.abort(); }
/** Stop the run and continue with this note (the section that owns the run does the continuing). */
export function steerRun(id: string, note: { text: string; items: unknown[] }) { patch(id, () => ({ steer: note })); useRuns.getState().runs[id]?.abort.abort(); }

export const runByScope = (scope: string): LiveRun | undefined => Object.values(useRuns.getState().runs).find((r) => r.scope === scope);
export const useRunByScope = (scope: string | undefined): LiveRun | undefined => useRuns((s) => (scope ? Object.values(s.runs).find((r) => r.scope === scope) : undefined));

/** Do workspace changes on behalf of a run, so History attributes them to it. */
export const asRun = withActor;

const finished = new Set<(r: LiveRun, status: RunStatus) => void>();
/** Hear about runs that end (the shell tells you when a run you left behind is done). */
export function onRunFinished(fn: (r: LiveRun, status: RunStatus) => void): () => void { finished.add(fn); return () => { finished.delete(fn); }; }

if (typeof window !== "undefined") {
  // leaving the page stops every live run: ask first (browsers show their own wording)
  window.addEventListener("beforeunload", (e) => { if (Object.keys(useRuns.getState().runs).length) { e.preventDefault(); e.returnValue = ""; } });
}
