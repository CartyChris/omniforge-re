import { describe, expect, it, vi } from "vitest";
import type { AgentTask } from "@omniforge/core";

const h = vi.hoisted(() => ({ gate: undefined as Promise<void> | undefined, started: [] as string[] }));
vi.mock("./store", () => ({ useApp: { getState: () => ({ project: { id: "p" } }) } }));
vi.mock("./kept", () => ({ setKept: () => {} }));
vi.mock("./runs", () => {
  const runs = new Map<string, { id: string; scope: string; abort: AbortController }>();
  return { startRun: (o: { scope: string }) => { const r = { id: o.scope, scope: o.scope, abort: new AbortController() }; runs.set(r.id, r); return r; }, finishRun: (id: string) => runs.delete(id), runByScope: (s: string) => runs.get(s), runData: () => {}, runNote: () => {}, runSteps: () => {}, stopRun: () => {}, useRunByScope: () => undefined };
});
// the real scheduler with a stand-in for the model
vi.mock("./ai", async () => {
  const { executeGraph } = await import("@omniforge/core");
  return { runPlan: async (tasks: AgentTask[], o: { signal?: AbortSignal; skip?: Set<string> }) => { await h.gate; return executeGraph(tasks, {} as never, { ...o, runner: async (t) => { h.started.push(t.id); return { ...t, status: "done", output: "ok" }; } }); } };
});
import { resumeTasks, runTrackedPlan } from "./planRun";

const task = (id: string, status: AgentTask["status"], extra: Partial<AgentTask> = {}): AgentTask => ({ id, role: "frontend", objective: id, inputs: [], tools: [], dependsOn: [], acceptance: [], logs: [], status, ...extra } as AgentTask);
const opts = (tasks: AgentTask[]) => ({ scope: "build", title: "t", route: "/", tasksKey: "k", tasks });

describe("plan runs", () => {
  it("Resume runs the failed, blocked and cancelled tasks, and not the finished or skipped ones", async () => {
    h.started.length = 0;
    const done = await runTrackedPlan(opts([task("a", "done", { output: "kept" }), task("b", "failed", { dependsOn: ["a"] }), task("c", "blocked", { dependsOn: ["b"] }), task("d", "skipped", { output: "Cancelled" }), task("e", "skipped", { output: "Skipped by user" })]));
    expect(h.started.sort()).toEqual(["b", "c", "d"]);
    expect(done.map((t) => t.status)).toEqual(["done", "done", "done", "done", "skipped"]);
    expect(done[0]!.output).toBe("kept");
  });
  it("clears what the failed attempt left on a task", () => {
    expect(resumeTasks([task("b", "failed", { output: "boom", logs: ["x"], tests: [{ name: "n", pass: false }] })])[0]).toMatchObject({ status: "pending", output: undefined, logs: [], tests: undefined });
  });
  it("refuses a second start of a plan that is still running", async () => {
    let open!: () => void; h.gate = new Promise<void>((r) => { open = r; });
    const first = runTrackedPlan(opts([task("a", "pending")]));
    await expect(runTrackedPlan(opts([task("a", "pending")]))).rejects.toThrow(/already running/);
    open(); expect((await first)[0]!.status).toBe("done"); h.gate = undefined;
  });
});
