import { readFileSync } from "node:fs";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("./audit", () => ({ audit: vi.fn(async () => {}) }));
import { requestApproval, useApprovals } from "./approvals";

const ask = (signal?: AbortSignal) => requestApproval({ kind: "command", title: "Run this command?", detail: "", command: "make" }, signal);

describe("approvals of a stopped run", () => {
  beforeEach(() => useApprovals.setState({ queue: [] }));
  it("are withdrawn as a no, so nothing can be allowed afterwards", async () => {
    const c = new AbortController(); const answer = ask(c.signal);
    const id = useApprovals.getState().queue[0]!.id;
    c.abort();
    expect(useApprovals.getState().queue).toEqual([]);
    useApprovals.getState().settle(id, true); // a click that arrives late
    expect(await answer).toBe(false);
  });
  it("are never asked when the run already stopped", async () => {
    expect(await ask(AbortSignal.abort())).toBe(false);
    expect(useApprovals.getState().queue).toEqual([]);
  });
  it("a plan's command approvals carry the plan's stop signal", () => {
    // runPlan needs providers and a project to run; what matters here is that the signal is passed on
    expect(readFileSync(new URL("./ai.ts", import.meta.url), "utf8")).toMatch(/approve: \(cmd\) => requestApproval\(\{.*\}, o\.signal\)/);
  });
});
