/** Mission mode, grounding + citation verification, compaction, judges and Best of N (1.6 E2). */
import { describe, expect, it } from "vitest";
import { addStep, applyMissionTool, createMission, editCriterion, moveStep, recordTurn, restoreCheckpoint, runMission, runToolTurn, stopCheck, missionStateText, missionTools, type Mission } from "../src/ai/mission";
import { citationSegments, fileReference, groundingContext, makeReference, quoteOccurs, textReference, verifyCitations, type CitedChunk } from "../src/ai/grounding";
import { checkBudget, compactHistory, compactionSystemText, effectiveHistory, estimateMessages, estimateTokens, fitMessages, promptBudget, revertCompaction, type CMessage } from "../src/ai/compaction";
import { bestOfN, llmJudge, normalizeVerify, oneShotRequest, parseJsonLoose, pickFastModel, type Judge, type VerifyReport } from "../src/ai/judge";
import { contextWindowOf, finalize, guessContextWindow } from "../src/ai/models";
import { runOrchestrator } from "../src/ai/orchestrator";
import type { ChatEvent, ChatRequest, Provider, ToolCall } from "../src/ai/types";

function scripted(script: (req: ChatRequest, n: number) => { text?: string; calls?: ToolCall[]; usage?: [number, number] }): Provider & { requests: ChatRequest[] } {
  const p: any = {
    id: "script", kind: "openai-compat", label: "Scripted", local: true, requests: [],
    listModels: async () => [], health: async () => ({ ok: true, latencyMs: 0 }),
    async *chat(req: ChatRequest): AsyncGenerator<ChatEvent> {
      p.requests.push(structuredClone({ ...req, signal: undefined }));
      const r = script(req, p.requests.length - 1);
      if (r.text) yield { type: "text", text: r.text };
      for (const c of r.calls ?? []) yield { type: "tool_call", call: c };
      yield { type: "usage", input: r.usage?.[0] ?? 100, output: r.usage?.[1] ?? 20 };
      yield { type: "done", finish: r.calls?.length ? "tool_calls" : "stop" };
    },
  };
  return p;
}
let n = 0;
const call = (name: string, args: Record<string, unknown>): ToolCall => ({ id: `c${n++}`, name, args });
const model = finalize({ id: "m", provider: "script", local: true, paramsB: 8, capabilities: ["chat", "tools"], capabilitySource: "reported" });
const mission = () => createMission({ goal: "Ship a landing page", criteria: ["Has a hero section", "Has a pricing table"], constraints: ["No external fonts"] });

describe("mission ledger", () => {
  it("update_plan writes a plan, then updates steps by id; invalid calls change nothing", () => {
    let m = mission();
    const r1 = applyMissionTool(m, "update_plan", { steps: [{ text: "Write hero" }, { text: "Write pricing", status: "todo" }] });
    expect(r1.ok).toBe(true); m = r1.mission;
    expect(m.plan.map((s) => [s.id, s.status])).toEqual([["S1", "todo"], ["S2", "todo"]]);
    const r2 = applyMissionTool(m, "update_plan", { updates: [{ id: "S1", status: "done", note: "index.html" }, { id: "S2", status: "doing" }] });
    expect(r2.ok).toBe(true); m = r2.mission;
    expect(m.plan).toMatchObject([{ id: "S1", status: "done", note: "index.html" }, { id: "S2", status: "doing" }]);
    // rewriting keeps ids of existing steps (matched by text) and numbers new ones after the highest id
    const r3 = applyMissionTool(m, "update_plan", { steps: [{ text: "Write hero" }, { text: "Add footer" }, { text: "Write pricing" }] });
    expect(r3.mission.plan.map((s) => s.id)).toEqual(["S1", "S3", "S2"]);
    expect(r3.mission.plan[0]!.status).toBe("done");
    const bad = applyMissionTool(m, "update_plan", { updates: [{ id: "S9", status: "done" }] });
    expect(bad.ok).toBe(false); expect(bad.out).toMatch(/no plan step S9/); expect(bad.mission).toBe(m);
    expect(applyMissionTool(m, "update_plan", { updates: [{ id: "S1", status: "finished" }] }).ok).toBe(false);
    expect(applyMissionTool(m, "update_plan", {}).ok).toBe(false);
    expect(m.log.filter((l) => l.kind === "tool")).toHaveLength(2);
  });

  it("mark_criterion needs evidence, cannot self-verify, and report_blocked blocks", () => {
    const m = mission();
    expect(applyMissionTool(m, "mark_criterion", { id: "C1", status: "done" }).out).toMatch(/evidence/);
    expect(applyMissionTool(m, "mark_criterion", { id: "C1", status: "verified", evidence: "x" }).ok).toBe(false);
    expect(applyMissionTool(m, "mark_criterion", { id: "C7", status: "done", evidence: "x" }).out).toMatch(/no criterion C7/);
    const ok = applyMissionTool(m, "mark_criterion", { id: "c1", status: "done", evidence: "<section class=hero>" });
    expect(ok.mission.criteria[0]).toMatchObject({ status: "done", evidence: "<section class=hero>" });
    const b = applyMissionTool(m, "report_blocked", { reason: "Need the brand colours" });
    expect(b.mission.status).toBe("blocked");
    expect(stopCheck(b.mission)).toEqual({ status: "blocked", reason: "Blocked: Need the brand colours" });
  });

  it("user edits: add/move steps, editing a criterion re-opens it, checkpoints restore", () => {
    let m = addStep(addStep(mission(), "A"), "B");
    m = moveStep(m, "S2", -1); expect(m.plan.map((s) => s.text)).toEqual(["B", "A"]);
    m = applyMissionTool(m, "mark_criterion", { id: "C1", status: "done", evidence: "e" }).mission;
    m = recordTurn(m, { ms: 10, input: 1, output: 1, text: "turn one" });
    const cp = m.checkpoints[0]!;
    m = editCriterion(m, "C1", { text: "Has a hero section with a CTA" });
    expect(m.criteria[0]).toMatchObject({ status: "open", evidence: undefined });
    m = restoreCheckpoint(m, cp.id);
    expect(m.criteria[0]).toMatchObject({ text: "Has a hero section", status: "done" });
  });

  it("stop conditions: done only when every criterion is verified; turn, time, cost and token budgets", () => {
    const m = mission();
    expect(stopCheck(m)).toBeNull();
    expect(stopCheck({ ...m, criteria: m.criteria.map((c) => ({ ...c, status: "done" as const })) })).toBeNull(); // marked done is not enough
    expect(stopCheck({ ...m, criteria: m.criteria.map((c) => ({ ...c, status: "verified" as const })) })?.status).toBe("done");
    expect(stopCheck({ ...createMission({ goal: "g" }), criteria: [] })).toBeNull(); // no criteria never counts as done
    const u = m.usage;
    expect(stopCheck({ ...m, usage: { ...u, turns: 8 } })?.reason).toMatch(/Turn budget used \(8\/8\)/);
    expect(stopCheck({ ...m, usage: { ...u, ms: 20 * 60_000 } })?.reason).toMatch(/Time budget/);
    expect(stopCheck({ ...m, usage: { ...u, costUsd: 1.2 } })?.reason).toMatch(/Cost budget/);
    expect(stopCheck({ ...m, usage: { ...u, costUsd: 5, priced: false } })).toBeNull(); // an unknown price cannot trip the cost limit
    expect(stopCheck({ ...m, budget: { ...m.budget, maxTokens: 100 }, usage: { ...u, input: 90, output: 10 } })?.reason).toMatch(/Token budget/);
  });

  it("recordTurn prices turns from the model's price table", () => {
    const m = recordTurn(mission(), { ms: 5, input: 1_000_000, output: 500_000, text: "x", model: { pricePerMTok: { input: 3, output: 15 }, local: false } });
    expect(m.usage.costUsd).toBeCloseTo(10.5); expect(m.usage.priced).toBe(true);
    expect(recordTurn(m, { ms: 5, input: 1, output: 1, text: "y", model: { local: false } }).usage.priced).toBe(false);
  });

  it("the compact state lists goal, constraints, criteria, plan and budget", () => {
    const t = missionStateText(applyMissionTool(mission(), "update_plan", { steps: [{ text: "Write hero", status: "doing" }] }).mission);
    expect(t).toContain("Goal: Ship a landing page"); expect(t).toContain("- No external fonts");
    expect(t).toContain("[C2] (open) Has a pricing table"); expect(t).toContain("1. [S1] (doing) Write hero"); expect(t).toMatch(/turn 1\/8/);
  });
});

const passJudge = (fail: Set<string> = new Set()): Judge & { calls: number } => {
  const j = { id: "fake", label: "Fake judge", calls: 0,
    async verify(i: { criteria: { id: string; text: string }[] }): Promise<VerifyReport> { j.calls++; const items = i.criteria.map((c) => ({ id: c.id, text: c.text, pass: !fail.has(c.id), reason: fail.has(c.id) ? "no pricing table in the output" : "ok" })); if (fail.size) fail.clear(); return { pass: items.every((x) => x.pass), items, summary: "", judge: "Fake judge", ms: 1 }; },
    async compare(): Promise<never> { throw new Error("unused"); } };
  return j;
};

describe("runMission (continue until done)", () => {
  /** A scripted model that writes a plan, finishes one step + criterion per turn, then answers. */
  const worker = () => scripted((req) => {
    const last = req.messages.at(-1)!;
    if (last.role === "tool") return { text: "Progress noted." };
    const sys = String(req.system);
    if (/\(no plan yet/.test(sys)) return { calls: [call("update_plan", { steps: [{ text: "Write hero" }, { text: "Write pricing" }] })] };
    const step = /\[(S\d)\] \((?:todo|doing)\)/.exec(sys)?.[1];
    const crit = /\[(C\d)\] \((?:open|failed)\)/.exec(sys)?.[1];
    const calls: ToolCall[] = [];
    if (step) calls.push(call("update_plan", { updates: [{ id: step, status: "done" }] }));
    if (crit) calls.push(call("mark_criterion", { id: crit, status: "done", evidence: `done in turn for ${crit}` }));
    return calls.length ? { calls } : { text: "Nothing left." };
  });

  it("runs several automatic turns, updates the plan via tools, verifies, and stops when all criteria are verified", async () => {
    let m: Mission = mission(); const p = worker(); const judge = passJudge(new Set(["C2"])); const events: string[] = [];
    const done = await runMission({ get: () => m, set: (x) => { m = x; }, judge, onEvent: (e) => events.push(e.type === "stop" ? `stop:${e.status}` : e.type),
      turn: (t) => runToolTurn({ provider: p, model, system: t.system, message: t.message, tools: t.tools, signal: t.signal }) });
    expect(done.status).toBe("done");
    expect(done.criteria.every((c) => c.status === "verified")).toBe(true);
    expect(done.plan.every((s) => s.status === "done")).toBe(true);
    expect(done.usage.turns).toBeGreaterThanOrEqual(3); // plan, C1, C2, re-mark after the failed verification
    expect(judge.calls).toBe(2); // C2 failed once and its reason fed the next turn
    const fedBack = p.requests.find((r) => String(r.messages.at(-1)?.content).includes("no pricing table in the output"));
    expect(fedBack).toBeTruthy();
    expect(done.checkpoints).toHaveLength(done.usage.turns);
    expect(events.at(-1)).toBe("stop:done");
    // every turn saw the mission state and the mission tools
    expect(p.requests.every((r) => String(r.system).includes("MISSION (from the user, trusted)") && r.tools?.some((t) => t.name === "mark_criterion"))).toBe(true);
  });

  it("stops on the turn budget, never claiming done", async () => {
    let m: Mission = createMission({ goal: "g", criteria: ["never met"], budget: { maxTurns: 2 } });
    const p = scripted(() => ({ text: "thinking…" }));
    const r = await runMission({ get: () => m, set: (x) => { m = x; }, judge: passJudge(), turn: (t) => runToolTurn({ provider: p, model, system: t.system, message: t.message, tools: t.tools }) });
    expect(r.status).toBe("budget"); expect(r.usage.turns).toBe(2); expect(p.requests).toHaveLength(2);
  });

  it("stops when the model reports it is blocked, with the reason", async () => {
    let m: Mission = mission();
    const p = scripted((req) => req.messages.at(-1)!.role === "tool" ? { text: "Waiting." } : { calls: [call("report_blocked", { reason: "No access to the repo" })] });
    const r = await runMission({ get: () => m, set: (x) => { m = x; }, judge: passJudge(), turn: (t) => runToolTurn({ provider: p, model, system: t.system, message: t.message, tools: t.tools }) });
    expect(r.status).toBe("blocked"); expect(r.stopReason).toBe("Blocked: No access to the repo"); expect(r.usage.turns).toBe(1);
  });

  it("without a verifier it stops at needs-review; without criteria it refuses to run; aborting stops", async () => {
    let m: Mission = mission(); const p = worker();
    const r = await runMission({ get: () => m, set: (x) => { m = x; }, turn: (t) => runToolTurn({ provider: p, model, system: t.system, message: t.message, tools: t.tools }) });
    expect(r.status).toBe("needs-review");
    let e: Mission = createMission({ goal: "g" });
    expect((await runMission({ get: () => e, set: (x) => { e = x; }, turn: async () => ({ text: "", input: 0, output: 0 }) })).status).toBe("error");
    let a: Mission = mission(); const ctrl = new AbortController(); ctrl.abort();
    expect((await runMission({ get: () => a, set: (x) => { a = x; }, signal: ctrl.signal, turn: async () => ({ text: "", input: 0, output: 0 }) })).status).toBe("stopped");
  });

  it("user edits made during a run are kept (tools apply to the latest mission)", async () => {
    let m: Mission = mission(); const tools = missionTools(() => m, (x) => { m = x; });
    m = addStep(m, "User step");
    await tools.mark_criterion!.run({ id: "C1", status: "done", evidence: "e" });
    expect(m.plan.map((s) => s.text)).toEqual(["User step"]); expect(m.criteria[0]!.status).toBe("done");
  });

  it("the orchestrator accepts mission tools and system text and reports usage", async () => {
    let m: Mission = mission();
    const p = scripted((req) => req.messages.at(-1)!.role === "tool" ? { text: "ok" } : { calls: [call("update_plan", { steps: [{ text: "x" }] })], usage: [7, 3] });
    const r = await runOrchestrator({ provider: p, model, history: [], message: "go", host: { investigations: () => [], analyzeUrl: async () => { throw new Error("no"); } }, extraTools: missionTools(() => m, (x) => { m = x; }), systemAppend: "MISSION STATE HERE" });
    expect(m.plan).toHaveLength(1); expect(String(p.requests[0]!.system)).toContain("MISSION STATE HERE");
    expect(r.usage).toEqual({ input: 107, output: 23 });
  });
});

describe("grounding and citation verification", () => {
  const refs = [
    textReference("Shipping policy", "Orders ship within 2 business days. Express shipping costs $12 and arrives next day.\n\nReturns are accepted for 30 days."),
    fileReference("src/cart.ts", "export function total(items) {\n  // the cart total updates live as items change\n  return items.reduce((a, i) => a + i.price, 0);\n}"),
  ];
  const ctx = groundingContext(refs, "how much is express shipping");
  const cited: CitedChunk[] = ctx.cited;

  it("injects passages with citation ids, fenced as untrusted", () => {
    expect(cited.map((c) => c.cite)).toEqual(["R1", "R2"]);
    expect(ctx.text).toContain("[R1] Shipping policy"); expect(ctx.text).toContain("<<<UNTRUSTED_DATA"); expect(ctx.text).toContain("[R2] src/cart.ts");
  });

  it("ranks with BM25 when the references do not fit", () => {
    const big = [makeReference("text", "Manual", Array.from({ length: 60 }, (_, i) => ({ label: `chapter ${i}`, text: `${"filler words about nothing ".repeat(40)} ${i === 42 ? "The flux capacitor needs 1.21 gigawatts." : ""}` })))];
    const g = groundingContext(big, "flux capacitor gigawatts", { budgetChars: 3_000 });
    expect(g.cited[0]!.label).toMatch(/chapter 42/); expect(g.text.length).toBeLessThan(4_000);
  });

  it("verifies a true quote and flags a fabricated one, a misattributed one and an unknown id", () => {
    const answer = `Express costs extra: "Express shipping costs $12 and arrives next day" [R1]. The code says "the cart total updates live" [R2].\n\nAlso "orders are refunded within 90 days" [R1]. And "Returns are accepted for 30 days" [R2]. Finally "anything" [R7].`;
    const r = verifyCitations(answer, cited);
    expect(r.checks.map((c) => `${c.cite}:${c.status}`)).toEqual(["R1:verified", "R2:verified", "R1:fabricated", "R2:misattributed", "R7:fabricated"]);
    expect(r.checks[3]!.foundIn).toBe("R1"); expect(r.ok).toBe(false); expect(r.flagged).toBe(3);
    const segs = citationSegments(answer, r);
    expect(segs.filter((s) => "cite" in s)).toHaveLength(5);
  });

  it("tolerates formatting differences and ellipses, but not changed words", () => {
    expect(quoteOccurs("express shipping costs $12 … next day", cited[0]!.text)).toBe(true);
    expect(quoteOccurs("“Orders  ship within 2 business days.”", cited[0]!.text)).toBe(true);
    expect(quoteOccurs("Orders ship within 3 business days", cited[0]!.text)).toBe(false);
  });

  it("checks unquoted claims lexically", () => {
    const r = verifyCitations("Returns are accepted for thirty days [R1]. Bananas grow on volcanoes [R2].", cited);
    expect(r.checks.map((c) => c.status)).toEqual(["supported", "unsupported"]);
  });
});

describe("context management", () => {
  it("estimates tokens close to real tokenisers and knows context windows", () => {
    expect(estimateTokens("")).toBe(0);
    expect(estimateTokens("The quick brown fox jumps over the lazy dog.")).toBeGreaterThanOrEqual(9);
    expect(estimateTokens("The quick brown fox jumps over the lazy dog.")).toBeLessThanOrEqual(12);
    expect(estimateTokens("x".repeat(4000))).toBeGreaterThan(900);
    expect(guessContextWindow("claude-sonnet-4-5")).toBe(200_000); expect(guessContextWindow("gpt-4o-mini")).toBe(128_000); expect(guessContextWindow("llama3:8b", true)).toBe(8_000);
    expect(contextWindowOf({ id: "x", contextWindow: 32_000, local: true })).toBe(32_000); expect(contextWindowOf({ id: "x", local: true }, 2_000)).toBe(2_000);
    expect(promptBudget({ id: "claude-3", local: false, maxOutput: 8_192 }).budget).toBe(200_000 - 8_192);
  });

  const long = (k: number): CMessage[] => Array.from({ length: k }, (_, i) => ({ id: `m${i}`, role: i % 2 ? "assistant" : "user", content: `Message ${i}: ${"we discussed the checkout flow and the pricing page in detail ".repeat(12)}` }));
  const pins = groundingContext([textReference("Pinned spec", "The app must support dark mode.")], "dark").text;
  const plan = missionStateText(applyMissionTool(mission(), "update_plan", { steps: [{ text: "Write hero" }] }).mission);
  const fixed = estimateTokens(pins) + estimateTokens(plan) + 50;

  it("compacts older turns into a note, keeps the latest turns verbatim, stays under budget, and keeps pins and plan", async () => {
    const msgs = long(30); const budget = 2_000;
    expect(checkBudget({ fixedTokens: fixed, history: msgs, budget }).needed).toBe(true);
    let transcript = "";
    const r = await compactHistory({ messages: msgs, budget, fixedTokens: fixed, keepLast: 4, summarize: async (t) => { transcript = t; return "- Goal: landing page\n- Decided: pricing has 3 tiers"; } });
    expect(r.compaction).toBeTruthy(); expect(r.compaction!.method).toBe("model");
    expect(r.history.map((m) => m.id)).toEqual(msgs.slice(-r.history.length).map((m) => m.id));
    expect(r.history.length).toBeGreaterThanOrEqual(1);
    expect(r.compaction!.tokensAfter).toBeLessThanOrEqual(budget); expect(r.fits).toBe(true);
    expect(r.compaction!.tokensBefore).toBeGreaterThan(budget);
    expect(transcript).toContain("Message 0:"); expect(transcript).not.toContain(pins); // pins and plan are not summarised away…
    const eff = effectiveHistory(msgs, [r.compaction!]);
    const system = [pins, plan, compactionSystemText(eff.note)].join("\n\n");
    expect(system).toContain("Pinned spec"); expect(system).toContain("[S1]"); expect(system).toContain("Decided: pricing has 3 tiers"); // …they are sent as before
    expect(estimateTokens(system) + estimateMessages(eff.history)).toBeLessThanOrEqual(budget);
    // revertible: the original messages come back
    expect(effectiveHistory(msgs, revertCompaction([r.compaction!], r.compaction!.id)).history).toHaveLength(30);
  });

  it("falls back to an extractive summary when the summariser fails, and stacks compactions", async () => {
    const msgs = long(30);
    const a = await compactHistory({ messages: msgs, budget: 2_000, fixedTokens: fixed, summarize: async () => { throw new Error("rate limited"); } });
    expect(a.compaction!.method).toBe("extractive"); expect(a.error).toMatch(/rate limited/); expect(a.fits).toBe(true);
    const more = [...msgs, ...long(10).map((m) => ({ ...m, id: `n${m.id}` }))];
    const b = await compactHistory({ messages: more, compactions: [a.compaction!], budget: 2_000, fixedTokens: fixed });
    expect(b.compaction!.removed.length).toBeGreaterThan(a.compaction!.removed.length);
    expect(new Set(b.compaction!.removed)).toEqual(new Set([...a.compaction!.removed, ...more.slice(0, more.length - b.history.length).map((m) => m.id).filter((id) => !a.compaction!.removed.includes(id))]));
    expect(revertCompaction([a.compaction!, b.compaction!], a.compaction!.id)).toEqual([]);
  });

  it("fitMessages clips huge messages so a request fits", () => {
    const out = fitMessages([{ content: "a ".repeat(5_000) }, { content: "short" }], 500);
    expect(estimateMessages(out)).toBeLessThanOrEqual(500); expect(out[1]!.content).toBe("short");
  });
});

describe("judges, one-shot and Best of N", () => {
  it("parses judge JSON loosely and covers every criterion (skipped ones fail)", () => {
    expect(parseJsonLoose('Sure!\n```json\n{"a": {"b": "}"}}\n```')).toEqual({ a: { b: "}" } });
    const r = normalizeVerify({ items: [{ id: "C1", pass: true, reason: "has hero" }] }, [{ id: "C1", text: "hero" }, { id: "C2", text: "pricing" }], "J", 1);
    expect(r.pass).toBe(false); expect(r.items[1]).toMatchObject({ pass: false, reason: "The verifier did not assess this criterion." });
  });

  it("the LLM judge sends JSON-mode requests and reports invalid JSON honestly", async () => {
    const good = scripted(() => ({ text: '{"items":[{"id":"C1","pass":true,"reason":"ok"}],"summary":"fine"}' }));
    const r = await llmJudge({ provider: good, model }).verify({ goal: "g", output: "o", criteria: [{ id: "C1", text: "t" }] });
    expect(r.pass).toBe(true); expect(good.requests[0]!.json).toBe(true); expect(String(good.requests[0]!.messages[0]!.content)).toContain("UNTRUSTED_DATA");
    const bad = scripted(() => ({ text: "I think it passes." }));
    const b = await llmJudge({ provider: bad, model }).verify({ goal: "g", output: "o", criteria: [{ id: "C1", text: "t" }] });
    expect(b.pass).toBe(false); expect(b.error).toMatch(/did not return JSON/);
  });

  it("Best of N runs drafts in parallel and the judge picks one, with reasons", async () => {
    const seen: number[] = [];
    const judge: Judge = { id: "j", label: "J", verify: async () => { throw new Error("x"); }, compare: async (i) => ({ winner: i.drafts.find((d) => d.text.includes("best"))!.id, scores: { D2: 9 }, reasons: { D2: "correct" }, why: "D2 is correct and complete", judge: "J", ms: 1 }) };
    const r = await bestOfN({ n: 3, task: "t", judge, draft: async (i) => { seen.push(i); return i === 1 ? "the best draft" : `draft ${i}`; } });
    expect(seen.sort()).toEqual([0, 1, 2]); expect(r.winner.id).toBe("D2"); expect(r.result!.why).toMatch(/correct/);
    // failures: a failed draft is listed; the LLM judge picking an unknown draft is an error, not a silent pick
    const llm = llmJudge({ provider: scripted(() => ({ text: '{"winner":"D9","why":"?"}' })), model });
    const f = await bestOfN({ n: 3, task: "t", judge: llm, draft: async (i) => { if (i === 0) throw new Error("timeout"); return `d${i}`; } });
    expect(f.drafts[0]!.error).toBe("timeout"); expect(f.result).toBeNull(); expect(f.note).toMatch(/did not pick one of the drafts/);
    await expect(bestOfN({ n: 2, task: "t", judge, draft: async () => { throw new Error("down"); } })).rejects.toThrow(/All 2 drafts failed/);
  });

  it("one-shot requests are tight (no tools, reasoning off) and the fast model is the user's marked one", () => {
    const req = oneShotRequest({ model: "m", message: "q", history: Array.from({ length: 10 }, (_, i) => ({ role: i % 2 ? "assistant" as const : "user" as const, content: `h${i}` })) });
    expect(req.tools).toBeUndefined(); expect(req.reasoning).toBe("off"); expect(req.messages).toHaveLength(5);
    const big = finalize({ id: "big-70b", provider: "a", local: false, capabilities: ["chat"] });
    const small = finalize({ id: "small-3b", provider: "a", local: true, capabilities: ["chat"] });
    const cloud = finalize({ id: "flash", provider: "b", local: false, capabilities: ["chat"] });
    expect(pickFastModel([big, small, cloud], ["b::flash", "a::big-70b"])!.id).toBe("flash");
    expect(pickFastModel([big, small, cloud], [])!.id).toBe("small-3b");
  });
});
