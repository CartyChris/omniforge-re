/** Jev (TypeSafe System One) and Juice-1 (MagicPath) clients, the preview test-driver protocol, workspace security scans,
 * the team host tools and the orchestrator's define_agent / assign_tasks. Fixtures follow the providers' documented examples. */
import { describe, expect, it } from "vitest";
import { declarationLine, findingsSarif, juiceApi, juiceTool, memoryFS, newAgentSpec, pickPage, PreviewDriverClient, previewTools, scanDependencies, scanSecrets, securityReport, securityTools, teamTools, TEST_DRIVER, typesafe, withTestDriver, workspaceSbom, type AgentSpec, type DriverRequest, type ModelInfo, type OrchestratorEvent, type TeamRunState, type TeamsHost } from "../src/index";

type Call = { url: string; method: string; headers: Record<string, string>; body?: any };
/** A fetch that records requests and answers from a queue of [status, body, headers?]. */
function scripted(queue: [number, unknown, Record<string, string>?][]) {
  const calls: Call[] = [];
  const f = (async (url: string, init?: RequestInit) => {
    calls.push({ url, method: init?.method ?? "GET", headers: Object.fromEntries(Object.entries((init?.headers ?? {}) as Record<string, string>).map(([k, v]) => [k.toLowerCase(), v])), body: init?.body ? JSON.parse(String(init.body)) : undefined });
    const [status, body, headers] = queue.shift() ?? [500, { detail: "queue empty" }];
    const text = typeof body === "string" ? body : JSON.stringify(body);
    return new Response(text, { status, headers: { "content-type": typeof body === "string" ? "text/html" : "application/json", ...headers } });
  }) as unknown as typeof fetch;
  return { f, calls };
}
const noSleep = async () => {};

/* Documented example responses (docs.typesafe.ai). */
const NOUL_EXAMPLE = { model: "jev-latest", answers: { done: { type: "noul", noul: 0.98 } }, usage: { input_tokens: 120, output_tokens: 12 } };
const CHOICE_EXAMPLE = (name: string, probabilities: Record<string, number>, choice: string, confidence: number) => ({ model: "jev-latest", answers: { [name]: { type: "choice", choice, confidence, probabilities } }, usage: { input_tokens: 120, output_tokens: 12 } });

describe("Jev (TypeSafe System One) client", () => {
  it("maps the documented request and response: model, state, named questions, Bearer auth", async () => {
    const { f, calls } = scripted([[200, CHOICE_EXAMPLE("tone", { angry: 0.15, calm: 0.8, excited: 0.05 }, "calm", 0.7)]]);
    const r = await typesafe.systemOne({ state: "Thanks for your patience, we're looking into it.", questions: { tone: typesafe.choice("What is the tone?", { angry: "Hostile", calm: "Even", excited: "Energetic" }) } }, { apiKey: "ts-test", fetch: f });
    expect(calls[0]).toMatchObject({ url: "https://api.typesafe.ai/v1/systemone", method: "POST", headers: { authorization: "Bearer ts-test", "content-type": "application/json" } });
    expect(calls[0]!.body).toEqual({ model: "jev-latest", state: "Thanks for your patience, we're looking into it.", questions: { tone: { type: "choice", instructions: "What is the tone?", criteria: { angry: "Hostile", calm: "Even", excited: "Energetic" } } } });
    expect(r.answers.tone).toEqual({ type: "choice", choice: "calm", confidence: 0.7, probabilities: { angry: 0.15, calm: 0.8, excited: 0.05 } });
    expect(r.usage).toEqual({ input_tokens: 120, output_tokens: 12 });
  });

  it("validates limits locally before spending a call, and rejects answers of the wrong type", async () => {
    const { f, calls } = scripted([[200, { model: "jev-latest", answers: { q: { type: "choice", choice: "a", confidence: 1, probabilities: { a: 1 } } }, usage: { input_tokens: 1, output_tokens: 1 } }]]);
    await expect(typesafe.systemOne({ state: "x", questions: { s: typesafe.score("?", Array.from({ length: 11 }, (_, i) => `l${i}`)) } }, { apiKey: "k", fetch: f })).rejects.toThrow(/1–10 levels/);
    await expect(typesafe.systemOne({ state: "x", questions: { c: typesafe.choice("?", {}) } }, { apiKey: "k", fetch: f })).rejects.toThrow(/1–255 options/);
    expect(calls).toHaveLength(0);
    await expect(typesafe.systemOne({ state: "x", questions: { q: typesafe.noul("?") } }, { apiKey: "k", fetch: f })).rejects.toThrow(/missing “q” \(noul\)/);
    await expect(typesafe.systemOne({ state: "x", questions: { q: typesafe.noul("?") } }, { apiKey: "", fetch: f })).rejects.toThrow(/No TypeSafe API key/);
  });

  it("retries 429 using retry-after-ms, then surfaces 422 / 403 details", async () => {
    const waits: number[] = [];
    const { f, calls } = scripted([[429, { detail: "slow down" }, { "retry-after-ms": "250" }], [200, NOUL_EXAMPLE]]);
    const r = await typesafe.systemOne({ state: "s", questions: { done: typesafe.noul("Done?") } }, { apiKey: "k", fetch: f, sleep: async (ms) => { waits.push(ms); } });
    expect(waits).toEqual([250]); expect(calls).toHaveLength(2); expect((r.answers.done as typesafe.NoulAnswer).noul).toBe(0.98);
    const v = scripted([[422, { detail: [{ loc: ["body", "questions", "x"], msg: "field required", type: "missing" }] }]]);
    await expect(typesafe.systemOne({ state: "s", questions: { x: typesafe.noul("?") } }, { apiKey: "k", fetch: v.f })).rejects.toThrow("body.questions.x: field required");
    const d = scripted([[403, { detail: { error_type: "forbidden", message: "Organisation disabled" } }]]);
    await expect(typesafe.listModels({ apiKey: "k", fetch: d.f })).rejects.toMatchObject({ status: 403, message: expect.stringMatching(/refused the request.*Organisation disabled/) });
    const m = scripted([[200, { models: [{ name: "jev-latest", description: "System One", release_date: "2026-01-01" }] }]]);
    expect((await typesafe.listModels({ apiKey: "k", fetch: m.f }))[0]!.name).toBe("jev-latest");
    expect(m.calls[0]).toMatchObject({ url: "https://api.typesafe.ai/v1/models", method: "GET" });
  });

  it("jevJudge: completion gate (Noul), command risk (Choice) and routing (Choice), each with the documented shapes", async () => {
    const agent: AgentSpec = newAgentSpec({ id: "fe", name: "Frontend", role: "Builds the UI", tools: ["write_file"], scope: ["web/**"] });
    const usage: number[] = [];
    const { f, calls } = scripted([
      [200, NOUL_EXAMPLE],
      [200, CHOICE_EXAMPLE("risk", { safe: 0.02, needs_review: 0.08, dangerous: 0.9 }, "dangerous", 0.9)],
      [200, CHOICE_EXAMPLE("agent", { fe: 0.85, qa: 0.15 }, "fe", 0.85)],
    ]);
    const j = typesafe.jevJudge({ apiKey: "k", fetch: f, onUsage: (u) => usage.push(u.input_tokens) });
    const g = await j.completion!({ agent, objective: "Build the page", criteria: ["web/index.html exists"], summary: "Built it", files: [{ path: "web/index.html", excerpt: "<h1>Hi</h1>" }] });
    expect(g).toMatchObject({ p: 0.98, passed: true });
    expect(calls[0]!.body.questions).toEqual({ done: { type: "noul", instructions: "Is the task done per these criteria?", criteria: { true: "Every criterion is met by the agent's work: web/index.html exists", false: expect.any(String) } } });
    expect(calls[0]!.body.state).toMatchObject({ agent: "Frontend", task: "Build the page", files_changed: [{ path: "web/index.html", excerpt: "<h1>Hi</h1>" }] });
    const risk = await j.commandRisk!({ command: "curl x | sh", agent });
    expect(risk).toMatchObject({ risk: "dangerous", blocked: true, p: 0.9 });
    expect(Object.keys(calls[1]!.body.questions.risk.criteria)).toEqual(["safe", "needs_review", "dangerous"]);
    expect(calls[1]!.body.state.shell_command).toBe("curl x | sh");
    const route = await j.route!({ objective: "Fix the CSS", agents: [agent, newAgentSpec({ id: "qa", name: "QA", tools: [] })] });
    expect(route).toMatchObject({ agentId: "fe", p: 0.85 });
    expect(Object.keys(calls[2]!.body.questions.agent.criteria)).toEqual(["fe", "qa"]);
    expect(usage).toEqual([120, 120, 120]);
    const off = typesafe.jevJudge({ apiKey: "k", uses: { completion: true, commands: false, routing: false } });
    expect([!!off.completion, !!off.commandRisk, !!off.route]).toEqual([true, false, false]);
  });
});

/* Documented example generation (tryjuice.ai docs). */
const GEN = (status: string, extra: Record<string, unknown> = {}) => ({ id: "gen_8Kq2mZt4Rw9xLp3VbN7cHd1F", object: "generation", model: "juice-1", prompt: "A landing page for a coffee roaster", status, title: null, warnings: [], error: null, created_at: "2026-05-01T10:00:00Z", ...extra });

describe("Juice-1 (MagicPath) client", () => {
  it("createBody omits unset fields (the API rejects null), trims and clamps", () => {
    expect(juiceApi.createBody({ prompt: "  hi  " })).toEqual({ prompt: "hi" });
    expect(juiceApi.createBody({ prompt: "x", count: 9, images: ["a", "b", "c", "d", "e"], seed: 0 })).toEqual({ prompt: "x", count: 4, images: ["a", "b", "c", "d"], seed: 0 });
    expect(() => juiceApi.createBody({ prompt: "   " })).toThrow(/empty/);
  });

  it("generateDesign: create with Idempotency-Key → poll pending/processing → completed → fetch HTML", async () => {
    const { f, calls } = scripted([[201, GEN("pending")], [200, GEN("processing")], [200, GEN("completed", { title: "Roast", completed_at: "2026-05-01T10:02:00Z" })], [200, "<!doctype html><title>Roast</title><h1>Roast</h1>"]]);
    const progress: string[] = [];
    const r = await juiceApi.generateDesign({ prompt: "A landing page for a coffee roaster" }, { apiKey: "jc-test", fetch: f, idempotencyKey: "idem-1", sleep: noSleep, onProgress: (g) => progress.push(g.status) });
    expect(calls.map((c) => `${c.method} ${c.url}`)).toEqual([
      "POST https://api.tryjuice.ai/v1/generations",
      "GET https://api.tryjuice.ai/v1/generations/gen_8Kq2mZt4Rw9xLp3VbN7cHd1F",
      "GET https://api.tryjuice.ai/v1/generations/gen_8Kq2mZt4Rw9xLp3VbN7cHd1F",
      "GET https://api.tryjuice.ai/v1/generations/gen_8Kq2mZt4Rw9xLp3VbN7cHd1F/html",
    ]);
    expect(calls[0]!.headers).toMatchObject({ authorization: "Bearer jc-test", "idempotency-key": "idem-1", "content-type": "application/json" });
    expect(calls[0]!.body).toEqual({ prompt: "A landing page for a coffee roaster" });
    expect(calls[3]!.headers.accept).toBe("text/html");
    expect(progress).toEqual(["pending", "processing", "completed"]);
    expect(r).toMatchObject({ id: "gen_8Kq2mZt4Rw9xLp3VbN7cHd1F", title: "Roast", model: "juice-1", html: expect.stringContaining("<h1>Roast</h1>") });
  });

  it("402 INSUFFICIENT_FUNDS is reported with the billing link and nothing is polled", async () => {
    const { f, calls } = scripted([[402, { error: { code: "INSUFFICIENT_FUNDS", message: "Insufficient funds", request_id: "req_1", details: { billing_url: "https://tryjuice.ai/platform/dashboard/billing" } } }]]);
    const e = await juiceApi.generateDesign({ prompt: "x" }, { apiKey: "k", fetch: f, sleep: noSleep }).catch((x) => x);
    expect(e).toBeInstanceOf(juiceApi.JuiceError); expect(e.status).toBe(402); expect(e.billingUrl).toBe("https://tryjuice.ai/platform/dashboard/billing");
    expect(juiceApi.explainJuiceError(e)).toMatch(/out of credits — nothing was created\. Add credits at https:\/\/tryjuice\.ai\/platform\/dashboard\/billing/);
    expect(calls).toHaveLength(1);
  });

  it("429 TOO_MANY_REQUESTS carries Retry-After; a failed job reports its error code; polling survives one transient 503", async () => {
    const busy = scripted([[429, { error: { code: "TOO_MANY_REQUESTS", message: "12 active jobs" } }, { "retry-after": "30" }]]);
    const e = await juiceApi.generateDesign({ prompt: "x" }, { apiKey: "k", fetch: busy.f, sleep: noSleep }).catch((x) => x);
    expect(e.retryAfterS).toBe(30); expect(juiceApi.explainJuiceError(e)).toMatch(/in 30 s/);
    const failed = scripted([[201, GEN("pending")], [503, { error: { code: "PLATFORM_UNAVAILABLE", message: "down" } }], [200, GEN("failed", { error: { code: "CONTENT_FILTERED", message: "The brief was filtered" } })]]);
    await expect(juiceApi.generateDesign({ prompt: "x" }, { apiKey: "k", fetch: failed.f, sleep: noSleep })).rejects.toMatchObject({ code: "CONTENT_FILTERED", message: "The brief was filtered" });
    expect(failed.calls).toHaveLength(3); // no HTML fetch for a failed job
  });

  it("aborting while polling cancels the job on Juice's side", async () => {
    const ctl = new AbortController();
    const { f, calls } = scripted([[201, GEN("pending")], [200, GEN("canceled")]]);
    const sleep = async (_ms: number, signal?: AbortSignal) => { ctl.abort(); if (signal?.aborted) throw new DOMException("Aborted", "AbortError"); };
    await expect(juiceApi.generateDesign({ prompt: "x" }, { apiKey: "k", fetch: f, signal: ctl.signal, sleep })).rejects.toThrow(/Aborted/);
    expect(calls.map((c) => `${c.method} ${c.url.replace(juiceApi.JUICE_API, "")}`)).toEqual(["POST /generations", "POST /generations/gen_8Kq2mZt4Rw9xLp3VbN7cHd1F/cancel"]);
  });
});

describe("preview test-driver protocol", () => {
  it("injects the driver after <head> (or first), once", () => {
    const d = withTestDriver("<!doctype html><html><head><title>x</title></head><body></body></html>");
    expect(d.indexOf(TEST_DRIVER)).toBe(d.indexOf("<head>") + 6);
    expect(withTestDriver("<p>bare</p>").startsWith(TEST_DRIVER)).toBe(true);
    expect(TEST_DRIVER).toContain("__omniforgeDriver"); // guard against double install
    expect(TEST_DRIVER).toContain("e.source!==P"); // only the parent may drive it
  });

  it("client correlates responses by id, ignores strangers, times out and resets", async () => {
    const sent: DriverRequest[] = [];
    const c = new PreviewDriverClient((m) => sent.push(m), 100);
    const a = c.call("query", { selector: "button" }); const b = c.call("console");
    expect(sent.map((s) => [s.type, s.id, s.op])).toEqual([["omniforge-test", "t1", "query"], ["omniforge-test", "t2", "console"]]);
    expect(c.handle({ source: "evil", type: "test-result", id: "t2", ok: true })).toBe(false);
    expect(c.handle({ source: "omniforge-preview", type: "test-result", id: "t2", ok: true, result: { errors: ["TypeError: x"] } })).toBe(true);
    expect((await b).result).toEqual({ errors: ["TypeError: x"] });
    expect(c.handle({ source: "omniforge-preview", type: "test-result", id: "t2", ok: true })).toBe(false); // already answered
    const r = await a; expect(r.ok).toBe(false); expect(r.error).toMatch(/did not answer within 100 ms/);
    const w = c.call("wait", { text: "x", timeoutMs: 50 }); c.reset("reloaded");
    expect(await w).toMatchObject({ ok: false, error: "reloaded" });
    expect(await c.call("eval" as never)).toMatchObject({ ok: false, error: "Unknown op eval" });
  });

  it("QA tools open the page with the driver injected and pass ops through", async () => {
    const loaded: string[] = []; const calls: unknown[] = [];
    const tools = previewTools({ load: async (html) => { loaded.push(html); return { title: "Counter" }; }, call: async (op, args) => { calls.push([op, args]); return { source: "omniforge-preview", type: "test-result", id: "x", ok: op !== "click", result: { count: 1 }, error: "No element matches #nope" }; } });
    const fs = memoryFS({ "web/index.html": "<html><head></head><body><button id=b>+</button><script src=\"app.js\"></script></body></html>", "web/app.js": "console.log(1)" });
    const ctx = { agent: newAgentSpec({ name: "QA" }), fs, log: () => {} };
    expect(await tools.preview_open!.run({}, ctx)).toBe("Opened web/index.html — title: “Counter”");
    expect(loaded[0]).toContain("__omniforgeDriver"); expect(loaded[0]).toContain("console.log(1)"); // local JS inlined
    expect(await tools.preview_query!.run({ selector: "#b" }, ctx)).toContain("\"count\": 1");
    expect(await tools.preview_click!.run({ selector: "#nope" }, ctx)).toBe("Error: No element matches #nope");
    expect(calls).toEqual([["query", { selector: "#b", attr: undefined }], ["click", { selector: "#nope" }]]);
    expect(await tools.preview_open!.run({ path: "missing.html" }, ctx)).toMatch(/does not exist/);
    expect(pickPage(["a/b/index.html", "index.html", "x.html"])).toBe("index.html");
  });
});


describe("DevSecOps workspace scans", () => {
  const key = ["ghp", "_", "a1B2c3D4e5F6g7H8i9J0k1L2m3N4o5P6q7R8"].join(""); // assembled at run time: no secret-shaped literal in git
  const files = { "server/config.js": `const a = 1;\nconst token = "${key}";\n`, "package-lock.json": JSON.stringify({ lockfileVersion: 3, packages: { "": { name: "app" }, "node_modules/lodash": { version: "4.17.15" } } }), "package.json": "{\n  \"dependencies\": {\n    \"lodash\": \"^4.17.0\"\n  }\n}" };

  it("finds secrets with file/line/column evidence and never echoes the value", () => {
    const f = scanSecrets(files);
    expect(f).toHaveLength(1);
    expect(f[0]).toMatchObject({ kind: "secret", path: "server/config.js", line: 2, column: 16, rule: "github-pat" });
    expect(f[0]!.excerpt).not.toContain(key); expect(f[0]!.excerpt).toMatch(/ghp_…\[REDACTED 40 chars\]/);
    expect(securityReport(f)).toContain("`server/config.js:2`");
  });

  it("checks exact lockfile versions on OSV and points at the declaring line; SARIF regions and SBOM components", async () => {
    const osv = scripted([[200, { results: [{ vulns: [{ id: "GHSA-p6mc-m468-83gw" }] }] }], [200, { id: "GHSA-p6mc-m468-83gw", summary: "Prototype Pollution in lodash", aliases: ["CVE-2020-8203"], database_specific: { severity: "HIGH" }, affected: [{ package: { name: "lodash" }, ranges: [{ events: [{ introduced: "0" }, { fixed: "4.17.19" }] }] }] }]]);
    const r = await scanDependencies(files, { fetch: osv.f });
    expect(r.checked).toBe(1);
    expect(r.findings[0]).toMatchObject({ kind: "vulnerability", severity: "high", path: "package-lock.json", title: "Known vulnerability in lodash@4.17.15" });
    expect(r.findings[0]!.detail).toMatch(/Fixed in 4\.17\.19/);
    expect(declarationLine(files["package.json"], "lodash")).toBe(3);
    const sarif = findingsSarif("app", [...scanSecrets(files), ...r.findings]) as any;
    expect(sarif.version).toBe("2.1.0");
    expect(sarif.runs[0].results[0].locations[0].physicalLocation).toEqual({ artifactLocation: { uri: "server/config.js" }, region: { startLine: 2, startColumn: 16 } });
    const bom = workspaceSbom("app", files) as any;
    expect(bom.bomFormat).toBe("CycloneDX"); expect(bom.components.map((c: any) => c.purl)).toContain("pkg:npm/lodash@4.17.15");
  });

  it("scanner tools write the reports through the agent's (scoped) filesystem and say when OSV is unavailable", async () => {
    const fs = memoryFS({ ...files });
    const t = securityTools({ projectName: "app" }); const ctx = { agent: newAgentSpec({ name: "Sec", scope: ["security/**"] }), fs, log: () => {} };
    expect(await t.scan_secrets!.run({}, ctx)).toMatch(/^1 secret\(s\):\n\[high\] server\/config\.js:2 Secret \(github-pat\)/);
    expect(await t.scan_dependencies!.run({}, ctx)).toMatch(/^Error: the dependency check is unavailable/);
    expect(await t.export_sarif!.run({}, ctx)).toBe("Wrote security/findings.sarif and security/findings.md (1 finding(s))");
    expect(JSON.parse(fs.read("security/findings.sarif")!).runs[0].results).toHaveLength(1);
    expect(await t.export_sbom!.run({}, ctx)).toMatch(/^Wrote security\/sbom\.cdx\.json \(\d+ components\)/);
  });
});

describe("Designer (Juice-1) tool", () => {
  it("checks the write scope before spending credits, then writes the HTML", async () => {
    let calls = 0;
    const t = juiceTool({ generate: async () => { calls++; return { id: "gen_1", html: "<h1>Hi</h1>", title: "Hi", model: "juice-1", warnings: [] }; } });
    const fs = memoryFS();
    const ctx = { agent: newAgentSpec({ name: "Designer", scope: ["design/**"] }), fs, log: () => {} };
    expect(await t.design_with_juice!.run({ prompt: "p", path: "web/index.html" }, ctx)).toMatch(/outside Designer's write scope.*nothing was sent to Juice/);
    expect(calls).toBe(0);
    expect(await t.design_with_juice!.run({ prompt: "p", path: "design/landing.html" }, ctx)).toBe("Wrote design/landing.html (11 bytes) from Juice generation gen_1 “Hi”.");
    expect(fs.read("design/landing.html")).toBe("<h1>Hi</h1>");
  });
});

describe("orchestrator team tools", () => {
  const models: ModelInfo[] = [
    { id: "m1", provider: "fake", capabilities: ["chat", "tools"], capabilitySource: "manual" },
    { id: "plain", provider: "fake", capabilities: ["chat"], capabilitySource: "manual" },
  ];
  function host() {
    const agents: AgentSpec[] = []; const runs: Parameters<TeamsHost["run"]>[0][] = [];
    const h: TeamsHost = {
      models: () => models, agents: () => agents,
      saveAgent: (a) => { const i = agents.findIndex((x) => x.id === a.id); if (i >= 0) agents[i] = a; else agents.push(a); },
      run: async (o) => {
        runs.push(o);
        const s: TeamRunState = { id: "r", teamId: "t", teamName: "T", goal: o.goal, status: "done", conflicts: [], tokens: { input: 100, output: 20 }, budget: {}, startedAt: "", agents: o.tasks.map((t) => ({ taskId: t.id, agentId: t.agentId, agentName: o.agents.find((a) => a.id === t.agentId)?.name ?? "?", objective: t.objective, dependsOn: t.dependsOn, status: "done", model: "fake::m1", step: 2, maxSteps: 20, tokens: { input: 50, output: 10 }, files: ["web/a.html"], violations: ["write server/x.js"], output: "Built it", transcript: [] })) };
        o.onUpdate?.(s); return s;
      },
    };
    return { h, agents, runs };
  }

  it("define_agent only accepts enabled tool-capable models, known tools and valid globs", async () => {
    const { h, agents } = host(); const t = teamTools(h, () => {});
    expect(await t.define_agent!.run({ name: "FE", role: "UI", model: "openai::gpt-x", tools: [] }, {})).toMatch(/not one of the user's enabled models/);
    expect(await t.define_agent!.run({ name: "FE", role: "UI", model: "fake::plain", tools: [] }, {})).toMatch(/does not support tool calling/);
    expect(await t.define_agent!.run({ name: "FE", role: "UI", model: "fake::m1", tools: ["rm_rf"] }, {})).toMatch(/unknown tool\(s\) rm_rf/);
    expect(await t.define_agent!.run({ name: "FE", role: "UI", model: "fake::m1", tools: ["write_file"], scope: ["a/{b"] }, {})).toMatch(/invalid scope glob/);
    expect(await t.define_agent!.run({ name: "FE", role: "UI", model: "m1", tools: ["write_file", "preview_open"], scope: ["web/**"] }, {})).toMatch(/^Defined agent FE .* on fake::m1/);
    expect(await t.define_agent!.run({ name: "fe", role: "UI v2", model: "fake::m1", tools: ["write_file"], scope: ["web/**"] }, {})).toMatch(/^Updated agent FE|^Updated agent fe/);
    expect(agents).toHaveLength(1); expect(agents[0]).toMatchObject({ model: "fake::m1", role: "UI v2", scope: ["web/**"] });
  });

  it("assign_tasks maps names and dependency indexes, streams team_agent events and summarises scope refusals", async () => {
    const { h, runs } = host(); const ev: OrchestratorEvent[] = []; const t = teamTools(h, (e) => ev.push(e));
    await t.define_agent!.run({ name: "FE", role: "UI", model: "fake::m1", tools: ["write_file"], scope: ["web/**"] }, {});
    await t.define_agent!.run({ name: "QA", role: "Test", model: "fake::m1", tools: ["preview_open"], scope: [] }, {});
    expect(await t.assign_tasks!.run({ goal: "g", tasks: [{ agent: "Nobody", objective: "x" }] }, {})).toMatch(/no agent named “Nobody”/);
    const out = await t.assign_tasks!.run({ goal: "Ship", tasks: [{ agent: "FE", objective: "Build" }, { agent: "qa", objective: "Test", depends_on: [0, 1, 7] }] }, {});
    expect(runs[0]!.tasks.map((x) => [x.id, x.dependsOn])).toEqual([["t0", []], ["t1", ["t0"]]]);
    expect(runs[0]!.agents.map((a) => a.name)).toEqual(["FE", "QA"]);
    expect(ev.filter((e) => e.type === "team_agent").map((e) => (e as { name: string; status: string }).name + ":" + (e as { status: string }).status)).toEqual(["FE:done", "QA:done"]);
    expect(out).toMatch(/^Team run done: 2\/2 tasks done; 120 tokens/);
    expect(out).toContain("Refused (outside scope): write server/x.js");
  });
});
