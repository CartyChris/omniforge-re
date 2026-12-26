import { describe, expect, it, vi } from "vitest";
import type { ModelInfo } from "@omniforge/core";

// The operator's tool runner talks to the machine module; here the machine is a stand-in so the routing is tested alone.
const calls: string[] = [];
const state = { on: true };
vi.mock("./machine", () => {
  const sess = { send: (d: string) => calls.push(`send:${JSON.stringify(d)}`), screenText: () => "$ screen" };
  return {
    machine: () => (state.on ? {} : null),
    aiSession: async () => sess,
    runInTerminal: async (_s: unknown, cmd: string) => { calls.push(`run:${cmd}`); return cmd === "sleep 999" ? { output: "", exitCode: null, timedOut: true, ms: 1 } : { output: "hi", exitCode: cmd === "false" ? 1 : 0, timedOut: false, ms: 1 }; },
    pressGuestKey: async (k: string) => { calls.push(`evdev:${k}`); return k !== "nope"; },
    screenshotPng: () => null,
    downloadGuestFile: async (p: string) => (p === "/bin/x" ? new Uint8Array([0x7f, 0x45, 0, 1]) : new TextEncoder().encode(`content of ${p}`)),
    uploadFile: async (dir: string, name: string, b: Uint8Array) => { calls.push(`upload:${dir}|${name}|${b.length}`); return `${dir}/${name}`; },
    execCommand: vi.fn(), guestFetch: vi.fn(), guestConnect: vi.fn(),
    useComputer: { getState: () => ({ input: { keyboard: true }, booted: { distro: "base", network: false } }) },
  };
});
type Turn = Partial<{ text: string; calls: { id: string; name: string; args: Record<string, unknown> }[]; finish: string; during: () => void }>;
let turns: Turn[] = []; const asked: { messages: { role: string; content: unknown }[] }[] = [];
vi.mock("../ai", () => ({ loadProviders: async () => ({ providers: [{ id: "p", chat: async function* (r: { messages: [] }) {
  asked.push({ messages: [...r.messages] }); const t = turns.shift() ?? {}; t.during?.();
  if (t.text) yield { type: "text", text: t.text };
  for (const call of t.calls ?? []) yield { type: "tool_call", call };
  yield { type: "done", finish: t.finish ?? "stop" };
} }] }) }));

const { LAST_OPERATOR_KEY, OPERATOR_TOOLS, operatorModels, runOperatorTool, startOperator } = await import("./operator");
const { getKept, setKept } = await import("../kept");
const { stopRun } = await import("../runs");

describe("operator tools", () => {
  it("declares the six tools with JSON schemas", () => {
    expect(OPERATOR_TOOLS.map((t) => t.name)).toEqual(["run_command", "type_text", "press_key", "screenshot", "read_file", "write_file"]);
    for (const t of OPERATOR_TOOLS) expect(t.parameters.type).toBe("object");
  });
  it("routes each tool to the machine and reports exit codes", async () => {
    calls.length = 0;
    expect(await runOperatorTool({ name: "run_command", args: { command: "echo hi" } }, { vision: false })).toEqual({ ok: true, text: "exit code: 0\nhi" });
    expect((await runOperatorTool({ name: "run_command", args: { command: "false" } }, { vision: false })).ok).toBe(false);
    expect((await runOperatorTool({ name: "run_command", args: { command: "sleep 999", timeout_seconds: 2 } }, { vision: false })).text).toMatch(/Still running after 2 s/);
    expect((await runOperatorTool({ name: "press_key", args: { key: "ctrl+c" } }, { vision: false })).text).toMatch(/Pressed ctrl\+c/);
    expect((await runOperatorTool({ name: "press_key", args: { key: "enter", target: "screen" } }, { vision: false })).ok).toBe(true);
    expect((await runOperatorTool({ name: "type_text", args: { text: "ls" } }, { vision: false })).text).toContain("$ screen");
    expect((await runOperatorTool({ name: "read_file", args: { path: "/etc/x" } }, { vision: false })).text).toBe("content of /etc/x");
    expect((await runOperatorTool({ name: "read_file", args: { path: "/bin/x" } }, { vision: false })).text).toMatch(/binary file of 4 bytes/);
    expect((await runOperatorTool({ name: "write_file", args: { path: "/tmp/a/b.txt", content: "xyz" } }, { vision: false })).text).toBe("Wrote 3 bytes to /tmp/a/b.txt.");
    expect((await runOperatorTool({ name: "screenshot", args: {} }, { vision: true })).text).toMatch(/no program is drawing/);
    expect(calls).toEqual(["run:echo hi", "run:false", "run:sleep 999", 'send:"\\u0003"', "evdev:enter", 'send:"ls"', "upload:/tmp/a|b.txt|3"]);
  });
  it("turns bad input into a result the model can read, not an exception", async () => {
    expect(await runOperatorTool({ name: "run_command", args: {} }, { vision: false })).toEqual({ ok: false, text: 'Error: "command" must be a string.' });
    expect((await runOperatorTool({ name: "press_key", args: { key: "hyper+q" } }, { vision: false })).ok).toBe(false);
    expect((await runOperatorTool({ name: "rm_rf", args: {} }, { vision: false })).text).toMatch(/no tool called rm_rf/);
    expect((await runOperatorTool({ name: "write_file", args: { path: "rel.txt", content: "" } }, { vision: false })).ok).toBe(false);
  });
  it("offers only tool-calling chat models, honouring local-only mode, never CLI agents", () => {
    const m = (id: string, provider: string, caps: string[], local = false) => ({ id, provider, capabilities: caps, local, capabilitySource: "manual" }) as ModelInfo;
    const all = [m("a", "p", ["chat", "tools"]), m("b", "p", ["chat"]), m("c", "cli:claude", ["chat", "tools"]), m("d", "o", ["chat", "tools"], true)];
    expect(operatorModels(all, false).map((x) => x.id)).toEqual(["a", "d"]);
    expect(operatorModels(all, true).map((x) => x.id)).toEqual(["d"]);
  });
});

describe("operator loop", () => {
  const model = { id: "m", provider: "p", capabilities: ["chat", "tools"], local: false, capabilitySource: "manual" } as ModelInfo;
  const cmd = (command: string, id = "c1") => ({ id, name: "run_command", args: { command } });
  const run = async (t: Turn[], maxSteps?: number, started?: (id: string) => void) => {
    turns = t; asked.length = 0; calls.length = 0; state.on = true; setKept(LAST_OPERATOR_KEY, null);
    const id = startOperator({ goal: "g", model, maxSteps }); started?.(id);
    await vi.waitFor(() => expect(getKept(LAST_OPERATOR_KEY)).toBeTruthy());
    return getKept(LAST_OPERATOR_KEY) as { status: string; detail?: string; steps: unknown[]; text: string };
  };
  it("reports an empty reply as an error, not as finished work", async () => {
    expect(await run([{}])).toMatchObject({ status: "error", detail: expect.stringMatching(/empty reply/) });
    expect(await run([{ text: "done: 42" }])).toMatchObject({ status: "done", text: "done: 42" });
  });
  it("tells the model its arguments were not JSON and runs nothing", async () => {
    await run([{ calls: [{ id: "c", name: "run_command", args: { _raw: '{"command": "rm -' } }] }, { text: "ok" }]);
    expect(calls).toEqual([]);
    expect(asked[1]!.messages.at(-1)!.content).toMatch(/not valid JSON/);
  });
  it("Stop prevents the calls that were still waiting", async () => {
    let id = "";
    const r = await run([{ calls: [cmd("one"), cmd("two", "c2")], during: () => queueMicrotask(() => stopRun(id)) }], undefined, (x) => { id = x; });
    expect(r.status).toBe("stopped"); expect(calls).not.toContain("run:two");
  });
  it("stops at the step limit and when the machine is powered off", async () => {
    expect(await run([{ calls: [cmd("one"), cmd("two", "c2")] }, { calls: [cmd("three")] }], 1)).toMatchObject({ status: "stopped", detail: "Stopped at the step limit (1 tool calls)." });
    expect(calls).toEqual(["run:one"]);
    expect(await run([{ calls: [cmd("one")], during: () => { state.on = false; } }])).toMatchObject({ status: "error", detail: expect.stringMatching(/powered off/) });
    expect(calls).toEqual([]);
  });
});
