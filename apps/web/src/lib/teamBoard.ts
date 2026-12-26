/** What the Agent Teams board says about a run (pure): elapsed time, the summary line, and what "Retry unfinished" runs. */
import type { AgentRun, TeamRunState, TeamTask } from "@omniforge/core";

/** "8s", "1m 05s", "1h 02m" since a task started; empty when it has not started. */
export function elapsedText(startedAt?: string, finishedAt?: string, now = Date.now()): string {
  if (!startedAt) return "";
  const s = Math.max(0, Math.floor(((finishedAt ? Date.parse(finishedAt) : now) - Date.parse(startedAt)) / 1000));
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  return m < 60 ? `${m}m ${String(s % 60).padStart(2, "0")}s` : `${Math.floor(m / 60)}h ${String(m % 60).padStart(2, "0")}m`;
}

/** One line that changes only when a member's status changes, so a screen reader hears progress and not every token. */
export function runSummary(run: Pick<TeamRunState, "status">, agents: Pick<AgentRun, "agentName" | "status">[]): string {
  const names = (...st: AgentRun["status"][]) => agents.filter((a) => st.includes(a.status)).map((a) => a.agentName);
  const parts = [`${names("done").length} of ${agents.length} finished`];
  const say = (label: string, n: string[]) => { if (n.length) parts.push(`${label}: ${n.join(", ")}`); };
  if (run.status === "running") say("working", names("running"));
  say("failed", names("failed")); say("blocked", names("blocked")); say("stopped", names("stopped")); say("not started", run.status === "running" ? [] : names("skipped"));
  return parts.join(" · ");
}

/** The tasks that did not finish, ready to run again: finished ones are not repeated, and their results are handed on. */
export function retryPlan(agents: AgentRun[], tasks: TeamTask[]): TeamTask[] {
  const byId = new Map(agents.map((a) => [a.taskId, a]));
  const left = tasks.filter((t) => byId.get(t.id)?.status !== "done");
  const ids = new Set(left.map((t) => t.id));
  return left.map((t) => {
    const have = t.dependsOn.filter((d) => !ids.has(d)).flatMap((d) => byId.get(d) ?? []).filter((d) => d.output);
    const results = have.map((d) => `## ${d.agentName} (finished earlier)\n${d.output!.slice(0, 4_000)}${d.files.length ? `\nFiles: ${d.files.join(", ")}` : ""}`).join("\n\n");
    return { ...t, dependsOn: t.dependsOn.filter((d) => ids.has(d)), objective: results ? `${t.objective}\n\nRESULTS FROM AGENTS THAT ALREADY FINISHED\n${results}` : t.objective };
  });
}
