import { describe, expect, it } from "vitest";
import type { AgentRun, TeamTask } from "@omniforge/core";
import { elapsedText, retryPlan, runSummary } from "./teamBoard";

const agent = (taskId: string, agentName: string, status: AgentRun["status"], extra: Partial<AgentRun> = {}): AgentRun => ({ taskId, agentId: agentName, agentName, objective: "", dependsOn: [], status, step: 0, maxSteps: 5, tokens: { input: 0, output: 0 }, files: [], violations: [], transcript: [], ...extra });
const task = (id: string, dependsOn: string[] = []): TeamTask => ({ id, agentId: id, objective: `do ${id}`, dependsOn, acceptance: ["writes_files"] });

describe("team board", () => {
  it("shows elapsed time, counting on until the member finishes", () => {
    const at = (s: number) => new Date(s * 1000).toISOString();
    expect(elapsedText(undefined)).toBe("");
    expect(elapsedText(at(0), undefined, 8_900)).toBe("8s");
    expect(elapsedText(at(0), at(65), 999_999_000)).toBe("1m 05s"); // stopped at the finish, not at "now"
    expect(elapsedText(at(0), at(3_725))).toBe("1h 02m");
    expect(elapsedText(at(10), undefined, 0)).toBe("0s"); // a clock that went back never shows a negative time
  });
  it("names who failed and who never started", () => {
    expect(runSummary({ status: "running" }, [agent("1", "Coder", "done"), agent("2", "QA", "running"), agent("3", "Docs", "queued")])).toBe("1 of 3 finished · working: QA");
    expect(runSummary({ status: "failed" }, [agent("1", "Coder", "done"), agent("2", "QA", "failed"), agent("3", "Docs", "blocked"), agent("4", "Ops", "skipped")])).toBe("1 of 4 finished · failed: QA · blocked: Docs · not started: Ops");
  });
  it("retries only what did not finish and hands on the finished results", () => {
    const plan = retryPlan([agent("a", "Coder", "done", { output: "Wrote the API", files: ["api.js"] }), agent("b", "QA", "failed", { output: "boom" }), agent("c", "Docs", "blocked")], [task("a"), task("b", ["a"]), task("c", ["b"])]);
    expect(plan.map((t) => [t.id, t.dependsOn])).toEqual([["b", []], ["c", ["b"]]]);
    expect(plan[0]!.objective).toContain("do b"); expect(plan[0]!.objective).toContain("Wrote the API"); expect(plan[0]!.objective).toContain("Files: api.js");
    expect(plan[1]!.objective).toBe("do c"); // the failed output is not passed off as a result
    expect(plan[0]!.acceptance).toEqual(["writes_files"]);
  });
});
