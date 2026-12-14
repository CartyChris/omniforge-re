/**
 * Plan runs (Remake, Repo Rip, Build Studio) on the run registry: the run belongs to the app, not the page. Leave the
 * page and it keeps going (the top bar lists it, with Stop); come back and the plan shows live; every task, file and
 * result is in the run journal (History) to replay or rewind.
 */
import type { AgentTask } from "@omniforge/core";
import { runPlan } from "./ai";
import { finishRun, runData, runNote, runSteps, startRun, useRunByScope, stopRun, type RunStep } from "./runs";
import { setKept } from "./kept";
import { useApp } from "./store";

type PlanOptions = Omit<Parameters<typeof runPlan>[1], "onUpdate" | "signal">;

const stepOf = (t: AgentTask): RunStep => ({ kind: "subagent", id: t.id, label: t.objective.slice(0, 160), agent: t.role, status: t.status === "done" ? "ok" : t.status === "failed" || t.status === "blocked" ? "failed" : "running", detail: t.status, output: t.output?.slice(0, 4000) });
const started = (t: AgentTask) => t.status !== "pending" && t.status !== "skipped";

/** Run a plan as a tracked run. `tasksKey` is the kept-state key the page shows the tasks from (useKept). */
export async function runTrackedPlan(o: { scope: string; title: string; route: string; tasksKey: string; tasks: AgentTask[]; options?: PlanOptions }): Promise<AgentTask[]> {
  const run = startRun({ scope: o.scope, kind: "plan", title: o.title, route: o.route, projectId: useApp.getState().project?.id, data: { tasks: o.tasks }, detail: o.options?.brief?.slice(0, 4000), persist: { plan: o.tasks.map((t) => ({ id: t.id, role: t.role, objective: t.objective })) } });
  const update = (t: AgentTask[]) => { setKept(o.tasksKey, t); runData(run.id, { tasks: t }); runSteps(run.id, () => t.filter(started).map(stepOf)); };
  try {
    const done = await runPlan(o.tasks, { ...o.options, runId: run.id, signal: run.abort.signal, onUpdate: update });
    update(done);
    const bad = done.filter((t) => t.status === "failed" || t.status === "blocked").length;
    if (bad) runNote(run.id, `${bad} task(s) need attention`);
    finishRun(run.id, run.abort.signal.aborted ? "stopped" : bad ? "error" : "done", bad ? `${bad} task(s) need attention` : undefined);
    return done;
  } catch (e) {
    finishRun(run.id, (e as Error).name === "AbortError" || run.abort.signal.aborted ? "stopped" : "error", (e as Error).message);
    throw e;
  }
}

/** Is this section's plan running (even if it was started before the page was opened)? */
export function usePlanRun(scope: string) {
  const run = useRunByScope(scope);
  return { running: !!run, stop: () => { if (run) stopRun(run.id); }, run };
}
