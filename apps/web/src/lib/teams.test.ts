import { afterEach, describe, expect, it, vi } from "vitest";
import type { ChatEvent, Provider, TeamTask } from "@omniforge/core";

const h = vi.hoisted(() => ({ ran: [] as string[], chats: 0 }));
vi.mock("./audit", () => ({ audit: async () => {} }));
vi.mock("./qaPreview", () => ({ qaPreviewHost: {} }));
vi.mock("./specialists", () => ({ jevJudge: async () => undefined, juiceGenerate: async () => ({}), specialistFetch: () => undefined, useSpecialists: { getState: () => ({ jev: { threshold: 0.6 } }) } }));
vi.mock("./store", () => ({ useApp: { getState: () => ({ models: [{ id: "m", provider: "fake", capabilities: ["chat", "tools"], capabilitySource: "manual", local: true }], settings: { localOnly: false, optimise: "quality", assignments: {} }, project: { id: "p1", name: "P" } }) } }));
vi.mock("./ai", async () => {
  const { memoryFS } = await import("@omniforge/core");
  // first reply: ask to run a command; after that: finish
  const provider = { id: "fake", kind: "openai-compat", label: "Fake", local: true, listModels: async () => [], health: async () => ({ ok: true, latencyMs: 0 }), async *chat(req): AsyncGenerator<ChatEvent> {
    h.chats++;
    const asked = req.messages.some((m) => m.role === "tool");
    yield { type: "tool_call", call: asked ? { id: "2", name: "finish", args: { summary: "ok" } } : { id: "1", name: "run_command", args: { command: "npm test" } } };
    yield { type: "done", finish: "tool_calls" };
  } } as Provider;
  return { loadProviders: async () => ({ providers: [provider] }), projectFS: () => Object.assign(memoryFS(), { flush: async () => {} }), bridgeRunner: () => ({ run: async (c: string) => { h.ran.push(c); return { code: 0, output: "" }; } }) };
});
import { useApprovals } from "./approvals";
import { newAgentSpec, useTeams } from "./teams";

const team = { id: "t", name: "T", description: "", agents: [newAgentSpec({ id: "a", name: "Ops", tools: ["run_command"], model: "fake::m" })] };
const tasks: TeamTask[] = [{ id: "k", agentId: "a", objective: "test it", dependsOn: [], acceptance: [] }];
const go = () => useTeams.getState().launch({ team, goal: "g", tasks, rootId: "r" });
const asked = () => vi.waitFor(() => expect(useApprovals.getState().queue).toHaveLength(1));

afterEach(() => { useTeams.getState().ctl?.stop(); h.ran.length = 0; h.chats = 0; });

describe("launching a team", () => {
  it("starts once when launched twice in the same moment", async () => {
    const first = go(); await expect(go()).rejects.toThrow(/already running/);
    await asked(); expect(h.chats).toBe(1);
    useApprovals.getState().settle(useApprovals.getState().queue[0]!.id, true);
    expect((await first).status).toBe("done"); expect(h.ran).toEqual(["npm test"]);
    expect(useTeams.getState().starting).toBe(false);
  });
  it("ends when stopped while a command waits for approval, and the command can no longer be allowed", async () => {
    for (const stop of [() => useTeams.getState().ctl!.stop(), () => useTeams.getState().ctl!.stop("k")]) {
      const run = go(); await asked();
      const stale = useApprovals.getState().queue[0]!;
      stop();
      expect(useApprovals.getState().queue).toHaveLength(0);
      stale.resolve(true); // a click that arrives late
      expect((await run).agents[0]!.status).toBe("stopped"); expect(h.ran).toEqual([]);
    }
  });
  it("can be launched again after a launch that failed", async () => {
    await expect(useTeams.getState().launch({ team, goal: "g", tasks: [{ ...tasks[0]!, agentId: "nobody" }] })).rejects.toThrow();
    expect(useTeams.getState().starting).toBe(false);
  });
  it("keeps unsaved edits in the store until they are saved", () => {
    const s = useTeams.getState(); s.edit({ ...team, name: "Renamed" });
    expect(useTeams.getState().edits.t!.name).toBe("Renamed"); expect(useTeams.getState().teams.some((x) => x.name === "Renamed")).toBe(false);
    s.save({ ...team, name: "Renamed" });
    expect(useTeams.getState().edits.t).toBeUndefined(); expect(useTeams.getState().teams.some((x) => x.name === "Renamed")).toBe(true);
  });
});
