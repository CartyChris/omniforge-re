import { describe, expect, it } from "vitest";
import { defaultPlan, FileLedger, globToRegExp, inScope, keywordRoute, memoryFS, newAgentSpec, scopedFS, scopesOverlap, startTeamRun, TEAM_TEMPLATES, teamFromTemplate, validatePlan, validateTeam, type AgentSpec, type ChatEvent, type ChatRequest, type ModelInfo, type Provider, type TeamJudge, type TeamSpec, type TeamTask } from "../src/index";

const model = (id: string, extra: Partial<ModelInfo> = {}): ModelInfo => ({ id, provider: "fake", capabilities: ["chat", "tools", "code"], capabilitySource: "manual", local: true, ...extra });
type Step = { text?: string; calls?: { name: string; args: Record<string, unknown> }[]; usage?: number };
/** A scripted provider: `script(agentName, req, n)` decides each reply. Records every request. */
function fakeProvider(script: (agent: string, req: ChatRequest, n: number) => Step | Promise<Step>) {
  const counts = new Map<string, number>(); const seen: ChatRequest[] = [];
  const p: Provider = {
    id: "fake", kind: "openai-compat", label: "Fake", local: true,
    listModels: async () => [], health: async () => ({ ok: true, latencyMs: 0 }),
    async *chat(req): AsyncGenerator<ChatEvent> {
      seen.push({ ...req, messages: [...req.messages] });
      if (req.signal?.aborted) throw new DOMException("Aborted", "AbortError");
      const agent = /You are (.+?), one agent/.exec(req.system ?? "")?.[1] ?? "?";
      const n = (counts.get(agent) ?? 0) + 1; counts.set(agent, n);
      const s = await script(agent, req, n);
      if (s.text) yield { type: "text", text: s.text };
      for (const [i, c] of (s.calls ?? []).entries()) yield { type: "tool_call", call: { id: `${agent}-${n}-${i}`, name: c.name, args: c.args } };
      yield { type: "usage", input: s.usage ?? 100, output: 10 };
      yield { type: "done", finish: s.calls?.length ? "tool_calls" : "stop" };
    },
  };
  return { p, seen };
}
const team = (agents: Partial<AgentSpec>[]): TeamSpec => ({ id: "t", name: "Test team", description: "", agents: agents.map((a, i) => newAgentSpec({ id: `a${i}`, name: `Agent${i}`, tools: ["read_file", "write_file", "edit_file", "list_files"], model: "fake::m1", ...a })) });
const run = (t: TeamSpec, tasks: TeamTask[], prov: Provider, extra: Partial<Parameters<typeof startTeamRun>[0]> = {}) => startTeamRun({ team: t, tasks, goal: "goal", fs: extra.fs ?? memoryFS(), models: [model("m1", { pricePerMTok: { input: 1, output: 2 } })], providerFor: () => prov, prefs: { privacy: "any", optimise: "quality" }, ...extra });
const last = (req: ChatRequest) => String(req.messages.filter((m) => m.role === "tool").at(-1)?.content ?? "");

describe("file scope globs", () => {
  it("matches **, *, ?, braces, trailing slash and negation", () => {
    expect(globToRegExp("web/**")!.test("web/a/b.js")).toBe(true);
    expect(globToRegExp("web/**")!.test("web")).toBe(false);
    expect(globToRegExp("**/*.css")!.test("a/b/c.css")).toBe(true);
    expect(globToRegExp("**/*.css")!.test("c.css")).toBe(true);
    expect(globToRegExp("src/*.ts")!.test("src/a/b.ts")).toBe(false);
    expect(globToRegExp("img?.png")!.test("img1.png")).toBe(true);
    expect(globToRegExp("{web,server}/**")!.test("server/x.js")).toBe(true);
    expect(inScope("docs/a.md", ["docs/"])).toBe(true);
    expect(inScope("web/secret.env", ["web/**", "!web/*.env"])).toBe(false);
    expect(inScope("../etc/passwd", ["**"])).toBe(false);
    expect(globToRegExp("../x")).toBeNull();
    expect(globToRegExp("a/{b")).toBeNull();
  });
  it("scoped filesystem refuses writes and deletes outside the globs and reports them", () => {
    const base = memoryFS({ "server/app.js": "x" }); const v: string[] = [];
    const fs = scopedFS(base, ["web/**"], { agent: "Frontend", onViolation: (p, op) => v.push(`${op}:${p}`) });
    fs.write("web/index.html", "<p>ok</p>");
    expect(() => fs.write("server/app.js", "pwned")).toThrow(/outside Frontend's write scope/);
    expect(() => fs.remove("server/app.js")).toThrow();
    expect(base.files["server/app.js"]).toBe("x"); expect(base.files["web/index.html"]).toBe("<p>ok</p>");
    expect(v).toEqual(["write:server/app.js", "delete:server/app.js"]);
    expect(() => scopedFS(base, [], { agent: "Reviewer" }).write("a.md", "x")).toThrow(/read-only agent/);
  });
  it("flags overlapping scopes", () => {
    expect(scopesOverlap("web/**", "web/**/*.css")).toBe(true);
    expect(scopesOverlap("web/**", "server/**")).toBe(false);
    expect(scopesOverlap("docs/**", "docs/a.md")).toBe(true);
    expect(validateTeam(teamFromTemplate("fullstack")).warnings.some((w) => /Frontend coder and Designer/.test(w))).toBe(true);
  });
});

describe("team specs", () => {
  it("ships three valid templates with the requested roles", () => {
    expect(TEAM_TEMPLATES.map((t) => t.id)).toEqual(["fullstack", "game", "reverse"]);
    expect(TEAM_TEMPLATES[0]!.agents.map((a) => a.name)).toEqual(["Researcher", "Architect", "Frontend coder", "Backend coder", "Designer", "QA tester", "DevSecOps engineer", "Reviewer"]);
    for (const t of TEAM_TEMPLATES) { const v = validateTeam(teamFromTemplate(t.id)); expect(v.errors).toEqual([]); expect(validatePlan(teamFromTemplate(t.id), defaultPlan(teamFromTemplate(t.id), "g"))).toEqual([]); }
  });
  it("rejects unknown tools, bad globs and cyclic dependencies", () => {
    const t = team([{ tools: ["nope"] }, { scope: ["a/{b"] }]);
    expect(validateTeam(t).errors.join()).toMatch(/unknown tool nope.*invalid scope glob/);
    const c = team([{ id: "x", after: ["y"] }, { id: "y", after: ["x"] }]);
    expect(validateTeam(c).errors.join()).toMatch(/cycle/);
    expect(() => run(c, defaultPlan(c, "g"), fakeProvider(() => ({})).p)).toThrow(/cycle/);
  });
  it("keyword router picks the agent whose role matches", () => {
    const t = teamFromTemplate("fullstack");
    expect(keywordRoute("scan dependencies for vulnerabilities and secrets, write sbom", t.agents)!.agentId).toBe("devsecops");
  });
});

describe("team scheduler", () => {
  it("runs independent agents in parallel, honours dependencies, passes upstream results and records tokens/cost", async () => {
    let active = 0; let peak = 0; const order: string[] = [];
    const { p, seen } = fakeProvider(async (agent, req, n) => {
      if (n === 1) { active++; peak = Math.max(peak, active); order.push(`start:${agent}`); await new Promise((r) => setTimeout(r, 20)); active--; return { calls: [{ name: "write_file", args: { path: `${agent.toLowerCase()}/out.txt`, content: agent } }] }; }
      order.push(`end:${agent}`); return { calls: [{ name: "finish", args: { summary: `${agent} wrote its file` } }] };
    });
    const t = team([{ id: "a", name: "A", scope: ["a/**"] }, { id: "b", name: "B", scope: ["b/**"] }, { id: "c", name: "C", scope: ["c/**"], after: ["a", "b"] }]);
    const fs = memoryFS();
    const s = await run(t, defaultPlan(t, "build it"), p, { fs }).done;
    expect(s.status).toBe("done");
    expect(peak).toBe(2); // A and B together, C after both
    expect(order.indexOf("start:C")).toBeGreaterThan(Math.max(order.indexOf("end:A"), order.indexOf("end:B")));
    expect(fs.files).toEqual({ "a/out.txt": "A", "b/out.txt": "B", "c/out.txt": "C" });
    const cReq = seen.find((r) => /You are C,/.test(r.system ?? ""))!;
    expect(String(cReq.messages[0]!.content)).toContain("A wrote its file");
    const c = s.agents.find((x) => x.agentId === "c")!;
    expect(c.tokens).toEqual({ input: 200, output: 20 }); expect(c.costUsd).toBeCloseTo((200 * 1 + 20 * 2) / 1e6);
    expect(s.tokens.input).toBe(600); expect(c.files).toEqual(["c/out.txt"]);
  });

  it("enforces file scope in the tool layer: the out-of-scope write is refused, reported to the model and on the board", async () => {
    const { p, seen } = fakeProvider((_a, req, n) => n === 1 ? { calls: [{ name: "write_file", args: { path: "web/index.html", content: "<h1>hi</h1>" } }, { name: "write_file", args: { path: "server/app.js", content: "evil()" } }, { name: "delete_file", args: { path: "server/keep.js" } }] } : { calls: [{ name: "finish", args: { summary: "done" } }] });
    const t = team([{ name: "Frontend", scope: ["web/**"], tools: ["write_file", "delete_file"] }]);
    const fs = memoryFS({ "server/keep.js": "keep" });
    const s = await run(t, defaultPlan(t, "g"), p, { fs }).done;
    expect(fs.files["web/index.html"]).toBe("<h1>hi</h1>"); expect(fs.files["server/app.js"]).toBeUndefined(); expect(fs.files["server/keep.js"]).toBe("keep");
    const toolMsgs = seen[1]!.messages.filter((m) => m.role === "tool").map((m) => String(m.content));
    expect(toolMsgs[1]).toMatch(/^Error: server\/app\.js is outside Frontend's write scope \(web\/\*\*\)/);
    expect(toolMsgs[2]).toMatch(/^Error: server\/keep\.js is outside/);
    const r = s.agents[0]!; expect(r.violations).toEqual(["write server/app.js", "delete server/keep.js"]); expect(r.files).toEqual(["web/index.html"]);
    expect(r.transcript.some((e) => e.kind === "note" && /Blocked: write of server\/app.js/.test(e.text))).toBe(true);
  });

  it("refuses tools the agent was not given", async () => {
    const { p, seen } = fakeProvider((_a, _r, n) => n === 1 ? { calls: [{ name: "run_command", args: { command: "ls" } }] } : { calls: [{ name: "finish", args: { summary: "ok" } }] });
    const t = team([{ tools: ["read_file"] }]);
    await run(t, defaultPlan(t, "g"), p).done;
    expect(last(seen[1]!)).toMatch(/run_command is not one of Agent0's tools/);
    expect(seen[0]!.tools!.map((x) => x.name)).toEqual(["read_file", "finish"]);
  });

  it("detects conflicts: two agents changing one file, and a stale overwrite that is refused", async () => {
    const { p } = fakeProvider((agent, req, n) => {
      if (agent === "A") return n === 1 ? { calls: [{ name: "write_file", args: { path: "shared/x.txt", content: "from A" } }] } : { calls: [{ name: "finish", args: { summary: "A" } }] };
      // B: blind overwrite (refused), then reads and writes properly
      if (n === 1) return { calls: [{ name: "write_file", args: { path: "shared/x.txt", content: "blind B" } }] };
      if (n === 2) return { calls: [{ name: "read_file", args: { path: "shared/x.txt" } }] };
      if (n === 3) return { calls: [{ name: "write_file", args: { path: "shared/x.txt", content: "merged A+B" } }] };
      return { calls: [{ name: "finish", args: { summary: "B" } }] };
    });
    const t = team([{ id: "a", name: "A", scope: ["shared/**"] }, { id: "b", name: "B", scope: ["shared/**"], after: ["a"] }]);
    const fs = memoryFS();
    const s = await run(t, defaultPlan(t, "g"), p, { fs }).done;
    expect(fs.files["shared/x.txt"]).toBe("merged A+B");
    expect(s.conflicts.map((c) => c.kind).sort()).toEqual(["overlap", "stale-write"]);
    expect(s.conflicts.find((c) => c.kind === "stale-write")!.detail).toMatch(/B tried to overwrite shared\/x.txt without reading the latest version \(changed by A\)/);
    expect(s.conflicts.find((c) => c.kind === "overlap")!.agents).toEqual(["A", "B"]);
  });

  it("ledger: one agent rewriting its own file is not a conflict", () => {
    const l = new FileLedger(); l.record("a", "x"); l.record("a", "x"); expect(l.conflicts).toEqual([]); l.record("a", "y"); expect(l.conflicts).toHaveLength(1);
  });

  it("stops at the step budget and blocks dependents", async () => {
    const { p } = fakeProvider(() => ({ calls: [{ name: "list_files", args: {} }] }));
    const t = team([{ id: "a", maxSteps: 3 }, { id: "b", after: ["a"] }]);
    const s = await run(t, defaultPlan(t, "g"), p).done;
    expect(s.agents[0]!.status).toBe("failed"); expect(s.agents[0]!.output).toMatch(/after 3 steps/); expect(s.agents[0]!.step).toBe(3);
    expect(s.agents[1]!.status).toBe("blocked"); expect(s.status).toBe("failed");
  });

  it("stops the team when the token budget is reached", async () => {
    const { p } = fakeProvider(() => ({ calls: [{ name: "list_files", args: {} }], usage: 1000 }));
    const t = team([{ id: "a", maxSteps: 50 }, { id: "b", after: ["a"] }]);
    const s = await run(t, defaultPlan(t, "g"), p, { budget: { maxTokens: 2500 } }).done;
    expect(s.status).toBe("stopped"); expect(s.stoppedReason).toMatch(/token budget reached/);
    expect(s.agents[0]!.step).toBe(3); expect(s.agents[1]!.status).toBe("skipped");
  });

  it("stops one agent or the whole team; delivers queued messages", async () => {
    let release!: () => void; const gate = new Promise<void>((r) => (release = r));
    const { p, seen } = fakeProvider(async (agent, req, n) => {
      if (agent === "Slow") { await new Promise((r) => setTimeout(r, 5)); return { calls: [{ name: "list_files", args: {} }] }; }
      if (n === 1) { await gate; return { calls: [{ name: "list_files", args: {} }] }; }
      return { calls: [{ name: "finish", args: { summary: "talked" } }] };
    });
    const t = team([{ id: "s", name: "Slow", maxSteps: 200 }, { id: "m", name: "Talker" }]);
    const ctl = run(t, defaultPlan(t, "g"), p);
    await new Promise((r) => setTimeout(r, 30));
    expect(ctl.message("task-m", "use blue")).toBe(true);
    release();
    await new Promise((r) => setTimeout(r, 30));
    ctl.stop("task-s");
    const s = await ctl.done;
    expect(s.agents.find((x) => x.agentId === "s")!.status).toBe("stopped");
    expect(s.agents.find((x) => x.agentId === "m")!.status).toBe("done");
    const talk = seen.filter((r) => /You are Talker/.test(r.system ?? "")).at(-1)!;
    expect(talk.messages.some((m) => m.role === "user" && m.content === "Message from the user (trusted): use blue")).toBe(true);
    expect(ctl.message("task-m", "too late")).toBe(false);

    const { p: p2 } = fakeProvider(async () => { await new Promise((r) => setTimeout(r, 5)); return { calls: [{ name: "list_files", args: {} }] }; });
    const c2 = run(team([{ id: "x", maxSteps: 500 }, { id: "y", after: ["x"] }]), defaultPlan(team([{ id: "x" }, { id: "y", after: ["x"] }]), "g"), p2);
    setTimeout(() => c2.stop(), 20);
    const s2 = await c2.done;
    expect(s2.status).toBe("stopped"); expect(s2.agents[0]!.status).toBe("stopped"); expect(s2.agents[1]!.status).toBe("skipped");
  });

  it("blocks an agent whose chosen model is not enabled, and one in local-only mode on a cloud model", async () => {
    const { p } = fakeProvider(() => ({}));
    const s = await run(team([{ model: "fake::gone" }]), defaultPlan(team([{ model: "fake::gone" }]), "g"), p).done;
    expect(s.agents[0]!.status).toBe("blocked"); expect(s.agents[0]!.output).toMatch(/fake::gone is not available/);
    const s2 = await startTeamRun({ team: team([{}]), tasks: defaultPlan(team([{}]), "g"), goal: "g", fs: memoryFS(), models: [model("m1", { local: false })], providerFor: () => p, prefs: { privacy: "local-only", optimise: "quality" } }).done;
    expect(s2.agents[0]!.output).toMatch(/local-only mode is on/);
  });

  it("machine-checkable acceptance criteria and stubs fail the task", async () => {
    const { p } = fakeProvider((_a, _r, n) => n === 1 ? { calls: [{ name: "write_file", args: { path: "a.js", content: "// TODO implement\n" } }] } : { calls: [{ name: "finish", args: { summary: "done" } }] });
    const t = team([{ scope: ["**"] }]);
    const tasks = defaultPlan(t, "g").map((x) => ({ ...x, acceptance: ["file_exists:b.js"] }));
    const s = await run(t, tasks, p).done;
    expect(s.agents[0]!.status).toBe("failed"); expect(s.agents[0]!.checks!.map((c) => c.name)).toEqual(["file_exists:b.js", "no stubs in a.js"]);
  });
});

describe("judges", () => {
  it("completion gate sends the agent back once, then passes; the verdict is on the board", async () => {
    const verdicts = [0.2, 0.9]; const asked: string[] = [];
    const judge: TeamJudge = { label: "Jev", completion: async (i) => { asked.push(i.summary); const p = verdicts.shift()!; return { p, passed: p >= 0.5, detail: `p=${p}` }; } };
    const { p, seen } = fakeProvider((_a, _r, n) => n === 1 ? { calls: [{ name: "finish", args: { summary: "first try" } }] } : n === 2 ? { calls: [{ name: "write_file", args: { path: "x.md", content: "work" } }] } : { calls: [{ name: "finish", args: { summary: "second try" } }] });
    const t = team([{ scope: ["**"] }]);
    const s = await run(t, defaultPlan(t, "g"), p, { judge }).done;
    expect(asked).toEqual(["first try", "second try"]);
    expect(last(seen[1]!)).toMatch(/^Not accepted yet: p=0.2/);
    expect(s.agents[0]!.status).toBe("done"); expect(s.agents[0]!.gate).toMatchObject({ p: 0.9, passed: true });
  });

  it("command risk: a dangerous command is refused before approval; a safe one still needs approval", async () => {
    const approvals: string[] = [];
    const judge: TeamJudge = { label: "Jev", commandRisk: async (i) => /rm -rf/.test(i.command) ? { risk: "dangerous", p: 0.95, blocked: true, detail: "P(dangerous)=0.95" } : { risk: "safe", p: 0.9, blocked: false, detail: "ok" } };
    const { p, seen } = fakeProvider((_a, _r, n) => n === 1 ? { calls: [{ name: "run_command", args: { command: "rm -rf /" } }] } : n === 2 ? { calls: [{ name: "run_command", args: { command: "npm test" } }] } : { calls: [{ name: "finish", args: { summary: "ok" } }] });
    const t = team([{ tools: ["run_command"] }]);
    const s = await run(t, defaultPlan(t, "g"), p, { judge, runner: { run: async (cmd) => ({ code: 0, output: `ran ${cmd}` }) }, approve: async (cmd, o) => { approvals.push(`${cmd}:${o.risk?.risk}`); return true; } }).done;
    expect(last(seen[1]!)).toMatch(/^Denied: Jev classified this command as dangerous \(p=0.95\)/);
    expect(last(seen[2]!)).toBe("exit 0\nran npm test");
    expect(approvals).toEqual(["npm test:safe"]);
    expect(s.agents[0]!.transcript.filter((e) => e.kind === "gate").map((e) => e.ok)).toEqual([false, true]);
  });

  it("routes auto tasks with the judge, falling back to the keyword router", async () => {
    const { p } = fakeProvider(() => ({ calls: [{ name: "finish", args: { summary: "ok" } }] }));
    const t = team([{ id: "x", name: "X" }, { id: "y", name: "Y" }]);
    const tasks: TeamTask[] = [{ id: "q", agentId: "auto", objective: "do it", dependsOn: [], acceptance: [] }];
    const s = await run(t, tasks, p, { judge: { label: "Jev", route: async () => ({ agentId: "y", p: 0.8, detail: "y p=0.80" }) } }).done;
    expect(s.agents[0]!.agentName).toBe("Y"); expect(s.agents[0]!.routedBy).toBe("Jev: y p=0.80");
    const s2 = await run(t, tasks, p, { judge: { route: async () => { throw new Error("offline"); } } }).done;
    expect(s2.agents[0]!.routedBy).toMatch(/^keyword router/); expect(s2.agents[0]!.status).toBe("done");
  });
});
