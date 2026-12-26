/**
 * Plan runs (Remake, Repo Rip, Build Studio) on the run registry: the run belongs to the app, not the page. Leave the
 * page and it keeps going (the top bar lists it, with Stop); come back and the plan shows live; every task, file and
 * result is in the run journal (History) to replay or rewind.
 */
import type { AgentTask } from "@omniforge/core";
import { runPlan } from "./ai";
import { finishRun, runByScope, runData, runNote, runSteps, startRun, useRunByScope, stopRun, type RunStep } from "./runs";
import { setKept } from "./kept";
import { useApp } from "./store";

type PlanOptions = Omit<Parameters<typeof runPlan>[1], "onUpdate" | "signal">;

const stepOf = (t: AgentTask): RunStep => ({ kind: "subagent", id: t.id, label: t.objective.slice(0, 160), agent: t.role, status: t.status === "done" ? "ok" : t.status === "failed" || t.status === "blocked" ? "failed" : "running", detail: t.status, output: t.output?.slice(0, 4000) });
const started = (t: AgentTask) => t.status !== "pending" && t.status !== "skipped";

/** A task the Stop button cut off before it started (a task the user chose to skip says so in its output). */
export const wasCancelled = (t: AgentTask) => t.status === "skipped" && t.output === "Cancelled";

/** The plan ready to run (again): finished and user-skipped tasks stay as they are; everything a failure or Stop left behind is queued, because only pending tasks run. */
export const resumeTasks = (tasks: AgentTask[]): AgentTask[] => tasks.map((t) => (t.status === "done" || t.status === "pending" || (t.status === "skipped" && !wasCancelled(t)) ? t : { ...t, status: "pending", logs: [], output: undefined, tests: undefined, finishedAt: undefined }));

/** Run a plan as a tracked run (again after a failure or Stop: it continues with what is not finished). `tasksKey` is the kept-state key the page shows the tasks from (useKept). */
export async function runTrackedPlan(o: { scope: string; title: string; route: string; tasksKey: string; tasks: AgentTask[]; options?: PlanOptions }): Promise<AgentTask[]> {
  if (runByScope(o.scope)) throw new Error("This plan is already running. Stop it first.");
  const tasks = resumeTasks(o.tasks);
  const run = startRun({ scope: o.scope, kind: "plan", title: o.title, route: o.route, projectId: useApp.getState().project?.id, data: { tasks }, detail: o.options?.brief?.slice(0, 4000), persist: { plan: tasks.map((t) => ({ id: t.id, role: t.role, objective: t.objective })) } });
  const update = (t: AgentTask[]) => { setKept(o.tasksKey, t); runData(run.id, { tasks: t }); runSteps(run.id, () => t.filter(started).map(stepOf)); };
  try {
    const done = await runPlan(tasks, { ...o.options, runId: run.id, signal: run.abort.signal, onUpdate: update });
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
