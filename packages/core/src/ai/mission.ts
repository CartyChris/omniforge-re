/**
 * Mission mode: a goal, testable done-criteria, constraints and a plan ledger the model keeps up to date through tools
 * (`update_plan`, `mark_criterion`, `report_blocked`). The compact mission state is injected into every turn.
 * "Continue until done" (runMission) runs turns automatically inside a turn/time/cost/token budget, checkpointing after
 * each, and stops only when every criterion is marked done by the model AND verified by a Judge — or when the model
 * reports it is blocked, the budget runs out, or the user stops it. The user can edit the plan between (and during) turns:
 * the runner always reads the latest mission through `get()`.
 */
import { SECURITY_PREAMBLE } from "./untrusted.js";
import { collect, type ChatRequest, type Message, type ModelInfo, type Provider, type ToolCall, type ToolDef } from "./types.js";
import { verifyFeedback, type Judge, type VerifyReport } from "./judge.js";

export type CriterionStatus = "open" | "done" | "verified" | "failed";
export interface Criterion { id: string; text: string; status: CriterionStatus; /** The model's evidence when it marked the criterion done. */ evidence?: string; /** The verifier's reason when it failed. */ feedback?: string }
export type StepStatus = "todo" | "doing" | "done" | "blocked" | "skipped";
export interface PlanStep { id: string; text: string; status: StepStatus; note?: string }
export interface MissionBudget { maxTurns: number; maxMinutes: number; /** USD; only enforceable when the model has a price. */ maxCostUsd?: number; maxTokens?: number }
export interface MissionUsage { turns: number; ms: number; input: number; output: number; costUsd: number; /** false when a turn ran on a model without a known price */ priced: boolean }
export type MissionStatus = "draft" | "running" | "done" | "blocked" | "budget" | "stopped" | "needs-review" | "error";
export interface Checkpoint { id: string; turn: number; at: string; plan: PlanStep[]; criteria: Criterion[]; note: string }
export interface MissionLogEntry { at: string; turn: number; kind: "tool" | "turn" | "verify" | "stop" | "edit" | "error"; text: string }

export interface Mission {
  id: string;
  goal: string;
  constraints: string[];
  criteria: Criterion[];
  plan: PlanStep[];
  status: MissionStatus;
  stopReason?: string;
  blockedReason?: string;
  budget: MissionBudget;
  usage: MissionUsage;
  checkpoints: Checkpoint[];
  log: MissionLogEntry[];
  lastVerify?: VerifyReport;
  updatedAt: string;
}

export const DEFAULT_BUDGET: MissionBudget = { maxTurns: 8, maxMinutes: 20, maxCostUsd: 1 };
const iso = () => new Date().toISOString();
const emptyUsage = (): MissionUsage => ({ turns: 0, ms: 0, input: 0, output: 0, costUsd: 0, priced: true });

export function createMission(o: { goal: string; criteria?: string[]; constraints?: string[]; plan?: string[]; budget?: Partial<MissionBudget>; id?: string }): Mission {
  return {
    id: o.id ?? `mis_${Date.now().toString(36)}`,
    goal: o.goal.trim(),
    constraints: (o.constraints ?? []).map((c) => c.trim()).filter(Boolean),
    criteria: (o.criteria ?? []).map((t) => t.trim()).filter(Boolean).map((text, i) => ({ id: `C${i + 1}`, text, status: "open" as const })),
    plan: (o.plan ?? []).map((t) => t.trim()).filter(Boolean).map((text, i) => ({ id: `S${i + 1}`, text, status: "todo" as const })),
    status: "draft",
    budget: { ...DEFAULT_BUDGET, ...o.budget },
    usage: emptyUsage(),
    checkpoints: [],
    log: [],
    updatedAt: iso(),
  };
}

/** Next free id with a prefix ("S", "C"). */
export const nextId = (prefix: string, ids: string[]): string => `${prefix}${ids.reduce((a, id) => Math.max(a, Number(id.slice(prefix.length)) || 0), 0) + 1}`;

/* ---------------- user edits (UI) ---------------- */

export const addStep = (m: Mission, text: string): Mission => ({ ...m, plan: [...m.plan, { id: nextId("S", m.plan.map((s) => s.id)), text: text.trim(), status: "todo" }], updatedAt: iso() });
export const addCriterion = (m: Mission, text: string): Mission => ({ ...m, criteria: [...m.criteria, { id: nextId("C", m.criteria.map((c) => c.id)), text: text.trim(), status: "open" }], updatedAt: iso() });
export const editStep = (m: Mission, id: string, patch: Partial<Omit<PlanStep, "id">>): Mission => ({ ...m, plan: m.plan.map((s) => (s.id === id ? { ...s, ...patch } : s)), updatedAt: iso() });
export const removeStep = (m: Mission, id: string): Mission => ({ ...m, plan: m.plan.filter((s) => s.id !== id), updatedAt: iso() });
export const moveStep = (m: Mission, id: string, by: -1 | 1): Mission => { const i = m.plan.findIndex((s) => s.id === id); const j = i + by; if (i < 0 || j < 0 || j >= m.plan.length) return m; const plan = [...m.plan]; [plan[i], plan[j]] = [plan[j]!, plan[i]!]; return { ...m, plan, updatedAt: iso() }; };
/** Editing a criterion's text re-opens it (its earlier verification no longer applies). */
export const editCriterion = (m: Mission, id: string, patch: Partial<Omit<Criterion, "id">>): Mission => ({ ...m, criteria: m.criteria.map((c) => (c.id === id ? { ...c, ...patch, ...(patch.text !== undefined && patch.text !== c.text ? { status: "open" as const, evidence: undefined, feedback: undefined } : {}) } : c)), updatedAt: iso() });
export const removeCriterion = (m: Mission, id: string): Mission => ({ ...m, criteria: m.criteria.filter((c) => c.id !== id), updatedAt: iso() });
export const restoreCheckpoint = (m: Mission, id: string): Mission => { const c = m.checkpoints.find((x) => x.id === id); return c ? { ...m, plan: c.plan.map((s) => ({ ...s })), criteria: c.criteria.map((x) => ({ ...x })), status: m.status === "running" ? "running" : "draft", stopReason: undefined, blockedReason: undefined, log: [...m.log, { at: iso(), turn: m.usage.turns, kind: "edit", text: `Restored checkpoint after turn ${c.turn}` }], updatedAt: iso() } : m; };
/** Reset usage and status so a finished/stopped mission can run again with a fresh budget (plan and criteria kept). */
export const resetRun = (m: Mission): Mission => ({ ...m, status: "draft", stopReason: undefined, blockedReason: undefined, usage: emptyUsage(), updatedAt: iso() });

/* ---------------- tools the model uses ---------------- */

const STEP_STATUSES: StepStatus[] = ["todo", "doing", "done", "blocked", "skipped"];

export const MISSION_TOOL_DEFS: Record<"update_plan" | "mark_criterion" | "report_blocked", ToolDef> = {
  update_plan: {
    name: "update_plan",
    description: "Update the mission's plan ledger. Use `steps` to (re)write the whole plan (keep ids of existing steps), or `updates` to change the status/note of steps by id. Keep exactly one step 'doing' while you work.",
    parameters: { type: "object", properties: {
      steps: { type: "array", items: { type: "object", properties: { id: { type: "string" }, text: { type: "string" }, status: { type: "string", enum: STEP_STATUSES } }, required: ["text"] } },
      updates: { type: "array", items: { type: "object", properties: { id: { type: "string" }, status: { type: "string", enum: STEP_STATUSES }, note: { type: "string" }, text: { type: "string" } }, required: ["id"] } },
    } },
  },
  mark_criterion: {
    name: "mark_criterion",
    description: "Mark a done-criterion as met (status 'done', with concrete evidence the verifier can check) or re-open it ('open'). Only the independent verifier can mark it verified.",
    parameters: { type: "object", properties: { id: { type: "string", description: "criterion id, e.g. C1" }, status: { type: "string", enum: ["done", "open"] }, evidence: { type: "string", description: "what shows it is met (files, outputs, quotes)" } }, required: ["id", "status"] },
  },
  report_blocked: {
    name: "report_blocked",
    description: "Stop the mission because you cannot make progress without the user (missing access, a decision only they can make, contradictory criteria). Give the exact reason and what you need.",
    parameters: { type: "object", properties: { reason: { type: "string" } }, required: ["reason"] },
  },
};

export interface ToolOutcome { mission: Mission; out: string; ok: boolean }

/** Apply one mission tool call to a mission (pure). Invalid calls change nothing and return an error the model can fix. */
export function applyMissionTool(m: Mission, name: string, args: Record<string, unknown> | undefined, turn = m.usage.turns): ToolOutcome {
  const a = args ?? {};
  const log = (text: string): MissionLogEntry => ({ at: iso(), turn, kind: "tool", text });
  const fail = (out: string): ToolOutcome => ({ mission: m, out: `Error: ${out}`, ok: false });
  if (name === "update_plan") {
    let plan = m.plan; const changed: string[] = [];
    if (Array.isArray(a.steps)) {
      const rows = (a.steps as Record<string, unknown>[]).filter((s) => s && typeof s.text === "string" && s.text.trim()).slice(0, 40);
      if (!rows.length) return fail("steps is empty; give at least one step with text.");
      const used: string[] = [];
      plan = rows.map((s) => {
        const prev = m.plan.find((p) => p.id === s.id) ?? m.plan.find((p) => p.text.trim().toLowerCase() === String(s.text).trim().toLowerCase());
        const id = prev && !used.includes(prev.id) ? prev.id : nextId("S", [...m.plan.map((p) => p.id), ...used]);
        used.push(id);
        const status = STEP_STATUSES.includes(s.status as StepStatus) ? (s.status as StepStatus) : prev?.status ?? "todo";
        return { id, text: String(s.text).trim().slice(0, 500), status, note: prev?.note };
      });
      changed.push(`plan rewritten (${plan.length} steps)`);
    }
    if (Array.isArray(a.updates)) {
      for (const u of a.updates as Record<string, unknown>[]) {
        const id = String(u?.id ?? ""); const step = plan.find((s) => s.id === id);
        if (!step) return fail(`no plan step ${id || "(missing id)"}; ids are ${plan.map((s) => s.id).join(", ") || "none — write the plan with steps first"}.`);
        if (u.status !== undefined && !STEP_STATUSES.includes(u.status as StepStatus)) return fail(`status must be one of ${STEP_STATUSES.join(", ")}.`);
        plan = plan.map((s) => (s.id === id ? { ...s, ...(u.status ? { status: u.status as StepStatus } : {}), ...(typeof u.note === "string" ? { note: u.note.slice(0, 500) } : {}), ...(typeof u.text === "string" && u.text.trim() ? { text: u.text.trim().slice(0, 500) } : {}) } : s));
        changed.push(`${id}${u.status ? ` → ${u.status}` : ""}`);
      }
    }
    if (!changed.length) return fail("give `steps` or `updates`.");
    const text = `Plan updated: ${changed.join(", ")}.`;
    return { mission: { ...m, plan, log: [...m.log, log(text)], updatedAt: iso() }, out: `${text}\n${planText(plan)}`, ok: true };
  }
  if (name === "mark_criterion") {
    const id = String(a.id ?? "").trim(); const c = m.criteria.find((x) => x.id.toLowerCase() === id.toLowerCase());
    if (!c) return fail(`no criterion ${id || "(missing id)"}; ids are ${m.criteria.map((x) => x.id).join(", ") || "none"}.`);
    const status: CriterionStatus | undefined = a.status === "open" ? "open" : a.status === "done" ? "done" : undefined;
    if (!status) return fail("status must be 'done' or 'open' (only the verifier can mark verified).");
    const evidence = typeof a.evidence === "string" ? a.evidence.trim().slice(0, 2_000) : "";
    if (status === "done" && !evidence) return fail("give evidence when marking a criterion done.");
    const criteria = m.criteria.map((x): Criterion => (x.id === c.id ? { ...x, status: status!, evidence: status === "done" ? evidence : x.evidence, feedback: status === "done" ? undefined : x.feedback } : x));
    const text = `${c.id} marked ${status}${evidence ? `: ${evidence.slice(0, 120)}` : ""}`;
    return { mission: { ...m, criteria, log: [...m.log, log(text)], updatedAt: iso() }, out: `${text}. ${status === "done" ? "It will be checked by the verifier." : ""}`.trim(), ok: true };
  }
  if (name === "report_blocked") {
    const reason = String(a.reason ?? "").trim().slice(0, 1_000);
    if (!reason) return fail("give the reason you are blocked.");
    return { mission: { ...m, status: "blocked", blockedReason: reason, log: [...m.log, log(`Blocked: ${reason}`)], updatedAt: iso() }, out: "Recorded. The mission is paused until the user responds.", ok: true };
  }
  return fail(`unknown mission tool ${name}.`);
}

/* ---------------- prompt text ---------------- */

const planText = (plan: PlanStep[]) => plan.length ? plan.map((s, i) => `${i + 1}. [${s.id}] (${s.status}) ${s.text}${s.note ? ` — ${s.note}` : ""}`).join("\n") : "(no plan yet — write one with update_plan)";

export function missionStateText(m: Mission, o: { now?: number; startedAt?: number } = {}): string {
  const b = m.budget; const u = m.usage;
  const crit = m.criteria.map((c) => `- [${c.id}] (${c.status}) ${c.text}${c.status === "failed" && c.feedback ? `\n    verifier: ${c.feedback}` : ""}`).join("\n") || "(none — ask the user for testable done-criteria)";
  const budget = [`turn ${u.turns + 1}/${b.maxTurns}`, `${(u.ms / 60_000).toFixed(1)}/${b.maxMinutes} min`, b.maxCostUsd !== undefined ? (u.priced ? `$${u.costUsd.toFixed(3)}/$${b.maxCostUsd.toFixed(2)}` : "cost unknown for this model") : "", b.maxTokens ? `${u.input + u.output}/${b.maxTokens} tokens` : ""].filter(Boolean).join(" · ");
  return `MISSION (from the user, trusted)\nGoal: ${m.goal}\n${m.constraints.length ? `Constraints:\n${m.constraints.map((c) => `- ${c}`).join("\n")}\n` : ""}Done criteria:\n${crit}\nPlan:\n${planText(m.plan)}\nBudget: ${budget}`;
}

export const MISSION_INSTRUCTIONS = `You are working on a MISSION over several turns. Work step by step towards the goal and keep the ledger honest:
- Keep the plan current with update_plan (write it first if there is none; mark a step 'doing' when you start it and 'done' when finished).
- When a done-criterion is met, call mark_criterion with status 'done' and concrete evidence. An independent verifier checks it; failed criteria come back to you with the reason.
- Respect the constraints. Never claim something is done that is not.
- If you cannot continue without the user, call report_blocked with the exact reason.
End each turn with a short progress note.`;

export const missionSystemText = (m: Mission): string => `${MISSION_INSTRUCTIONS}\n\n${missionStateText(m)}`;

/** The message that starts each automatic turn after the first. */
export function continueMessage(m: Mission, feedback = ""): string {
  const next = m.plan.find((s) => s.status === "doing") ?? m.plan.find((s) => s.status === "todo");
  const open = m.criteria.filter((c) => c.status !== "verified");
  return `Continue the mission.${next ? ` Next step: [${next.id}] ${next.text}.` : ""}${open.length ? ` Criteria not yet verified: ${open.map((c) => c.id).join(", ")}.` : ""}${feedback ? `\n\n${feedback}` : ""}`;
}

/* ---------------- stop conditions ---------------- */

export interface StopDecision { status: Exclude<MissionStatus, "draft" | "running">; reason: string }

/** Why the mission must stop now, or null to continue. Done = at least one criterion and every criterion verified. */
export function stopCheck(m: Mission): StopDecision | null {
  if (m.status === "blocked") return { status: "blocked", reason: `Blocked: ${m.blockedReason ?? "the model reported it cannot continue"}` };
  if (m.criteria.length && m.criteria.every((c) => c.status === "verified")) return { status: "done", reason: `All ${m.criteria.length} criteria verified.` };
  const b = m.budget; const u = m.usage;
  if (u.turns >= b.maxTurns) return { status: "budget", reason: `Turn budget used (${u.turns}/${b.maxTurns}).` };
  if (u.ms >= b.maxMinutes * 60_000) return { status: "budget", reason: `Time budget used (${(u.ms / 60_000).toFixed(1)}/${b.maxMinutes} min).` };
  if (b.maxCostUsd !== undefined && u.priced && u.costUsd >= b.maxCostUsd) return { status: "budget", reason: `Cost budget used ($${u.costUsd.toFixed(3)}/$${b.maxCostUsd.toFixed(2)}).` };
  if (b.maxTokens && u.input + u.output >= b.maxTokens) return { status: "budget", reason: `Token budget used (${u.input + u.output}/${b.maxTokens}).` };
  return null;
}

export function costUsd(model: Pick<ModelInfo, "pricePerMTok"> | undefined, input: number, output: number): number | undefined {
  const p = model?.pricePerMTok; if (!p) return undefined;
  return (input * p.input + output * p.output) / 1e6;
}

/** Record one finished turn: usage, a checkpoint and a log entry. */
export function recordTurn(m: Mission, r: { ms: number; input: number; output: number; text: string; model?: Pick<ModelInfo, "pricePerMTok" | "local"> }): Mission {
  const c = costUsd(r.model, r.input, r.output);
  const turns = m.usage.turns + 1;
  const usage: MissionUsage = { turns, ms: m.usage.ms + r.ms, input: m.usage.input + r.input, output: m.usage.output + r.output, costUsd: m.usage.costUsd + (c ?? 0), priced: m.usage.priced && (c !== undefined || !!r.model?.local) };
  const note = r.text.replace(/\s+/g, " ").trim().slice(0, 200);
  const cp: Checkpoint = { id: `cp${turns}`, turn: turns, at: iso(), plan: m.plan.map((s) => ({ ...s })), criteria: m.criteria.map((x) => ({ ...x })), note };
  return { ...m, usage, checkpoints: [...m.checkpoints, cp].slice(-50), log: [...m.log, { at: iso(), turn: turns, kind: "turn" as const, text: note || "(no text)" }].slice(-300), updatedAt: iso() };
}

/** Apply a verification report: passing criteria become verified, failing ones failed with the reason. */
export function applyVerify(m: Mission, r: VerifyReport): Mission {
  const criteria = m.criteria.map((c) => { const it = r.items.find((i) => i.id === c.id); if (!it) return c; return it.pass ? { ...c, status: "verified" as const, feedback: undefined } : { ...c, status: "failed" as const, feedback: it.reason }; });
  return { ...m, criteria, lastVerify: r, log: [...m.log, { at: iso(), turn: m.usage.turns, kind: "verify" as const, text: `${r.judge}: ${r.summary}` }], updatedAt: iso() };
}

/* ---------------- the runner ---------------- */

export interface MissionToolImpl { def: ToolDef; run: (args: Record<string, unknown>) => Promise<string> }

/** One model turn with the given tools. Hosts plug in their own (e.g. the AI Chat orchestrator); runToolTurn is the default. */
export type TurnRunner = (t: { turn: number; message: string; system: string; tools: Record<string, MissionToolImpl>; signal?: AbortSignal }) => Promise<{ text: string; input: number; output: number }>;

export type MissionEvent =
  | { type: "turn-start"; turn: number; message: string }
  | { type: "turn-end"; turn: number; text: string }
  | { type: "verify"; report: VerifyReport }
  | { type: "stop"; status: MissionStatus; reason: string };

export interface RunMissionOptions {
  get(): Mission;
  set(m: Mission): void;
  turn: TurnRunner;
  /** Verifies criteria the model marked done. Without one the run stops at "needs-review" instead of claiming done. */
  judge?: Judge;
  /** Pricing for the cost budget. */
  model?: Pick<ModelInfo, "pricePerMTok" | "local">;
  /** The first turn's message (e.g. what the user typed). */
  firstMessage?: string;
  /** Extra material the verifier may use (pinned reference passages). */
  references?: () => { id: string; label: string; text: string }[];
  signal?: AbortSignal;
  onEvent?: (e: MissionEvent) => void;
  now?: () => number;
}

/** Wrap the mission tools around get/set so every call applies to the latest mission (user edits included). */
export function missionTools(get: () => Mission, set: (m: Mission) => void): Record<string, MissionToolImpl> {
  return Object.fromEntries(Object.values(MISSION_TOOL_DEFS).map((def) => [def.name, { def, run: async (args: Record<string, unknown>) => { const r = applyMissionTool(get(), def.name, args); if (r.ok) set(r.mission); return r.out; } }]));
}

/** "Continue until done": run turns until stopCheck says stop, verifying when every criterion is marked done. */
export async function runMission(o: RunMissionOptions): Promise<Mission> {
  const clock = o.now ?? Date.now;
  const stop = (status: MissionStatus, reason: string) => { const m = o.get(); const next = { ...m, status, stopReason: reason, log: [...m.log, { at: iso(), turn: m.usage.turns, kind: "stop" as const, text: reason }], updatedAt: iso() }; o.set(next); o.onEvent?.({ type: "stop", status, reason }); return next; };
  { const m = o.get(); if (!m.goal.trim()) return stop("error", "The mission has no goal."); if (!m.criteria.length) return stop("error", "Add at least one testable done-criterion before running."); }
  o.set({ ...o.get(), status: "running", stopReason: undefined, blockedReason: undefined, updatedAt: iso() });
  let feedback = ""; let first = true;
  for (;;) {
    const m = o.get();
    const s = stopCheck(m); if (s) return stop(s.status, s.reason);
    if (o.signal?.aborted) return stop("stopped", "Stopped by the user.");
    const turn = m.usage.turns + 1;
    const message = first && o.firstMessage ? o.firstMessage : first && turn === 1 ? `Start the mission: ${m.goal}` : continueMessage(m, feedback);
    first = false; feedback = "";
    o.onEvent?.({ type: "turn-start", turn, message });
    const t0 = clock();
    let r: { text: string; input: number; output: number };
    try { r = await o.turn({ turn, message, system: missionSystemText(m), tools: missionTools(o.get, o.set), signal: o.signal }); }
    catch (e) {
      if ((e as Error).name === "AbortError" || o.signal?.aborted) { o.set(recordTurn(o.get(), { ms: clock() - t0, input: 0, output: 0, text: "(stopped mid-turn)", model: o.model })); return stop("stopped", "Stopped by the user."); }
      return stop("error", `Turn ${turn} failed: ${(e as Error).message}`);
    }
    o.set(recordTurn(o.get(), { ms: clock() - t0, input: r.input, output: r.output, text: r.text, model: o.model }));
    o.onEvent?.({ type: "turn-end", turn, text: r.text });
    const after = o.get();
    if (after.status === "blocked") continue; // stopCheck reports it
    const pending = after.criteria.filter((c) => c.status === "done");
    if (after.criteria.length && after.criteria.every((c) => c.status === "done" || c.status === "verified") && pending.length) {
      if (!o.judge) return stop("needs-review", "Every criterion is marked done, but no verifier is configured — review them yourself.");
      if (o.signal?.aborted) return stop("stopped", "Stopped by the user.");
      const report = await o.judge.verify({ goal: after.goal, output: `${r.text}\n\nPlan:\n${planText(after.plan)}`, criteria: pending.map((c) => ({ id: c.id, text: c.text, evidence: c.evidence })), constraints: after.constraints, references: o.references?.() }, o.signal);
      o.set(applyVerify(o.get(), report));
      o.onEvent?.({ type: "verify", report });
      if (report.error) return stop("error", `Verification failed: ${report.error}`);
      feedback = verifyFeedback(report);
    }
  }
}

/** Run a turn of mission work on a plain provider: a small tool loop (mission tools + any extra tools). */
export async function runToolTurn(o: { provider: Provider; model: ModelInfo; system: string; history?: { role: "user" | "assistant"; content: string }[]; message: string; tools: Record<string, MissionToolImpl>; signal?: AbortSignal; maxSteps?: number; onText?: (text: string) => void; onTool?: (call: ToolCall, out: string, ok: boolean) => void; maxTokens?: number; temperature?: number }): Promise<{ text: string; input: number; output: number }> {
  const defs = Object.values(o.tools).map((t) => t.def);
  const messages: Message[] = [...(o.history ?? []).map((m) => ({ role: m.role, content: m.content }) as Message), { role: "user", content: o.message }];
  let input = 0; let output = 0; let text = "";
  for (let step = 0; step < (o.maxSteps ?? 8); step++) {
    if (o.signal?.aborted) throw new DOMException("Aborted", "AbortError");
    const req: ChatRequest = { model: o.model.id, system: o.system.startsWith(SECURITY_PREAMBLE) ? o.system : `${SECURITY_PREAMBLE}\n\n${o.system}`, messages, tools: defs, temperature: o.temperature, maxTokens: o.maxTokens ?? Math.min(o.model.maxOutput ?? 8_192, 8_192), signal: o.signal };
    let acc = "";
    const r = await collect((async function* () { for await (const e of o.provider.chat(req)) { if (e.type === "text") { acc += e.text; o.onText?.(text + acc); } yield e; } })());
    input += r.usage.input; output += r.usage.output;
    messages.push({ role: "assistant", content: r.text, toolCalls: r.toolCalls.length ? r.toolCalls : undefined });
    text += r.text;
    if (!r.toolCalls.length) return { text: text.trim(), input, output };
    for (const call of r.toolCalls) {
      const tool = o.tools[call.name]; let out: string; let ok = true;
      if (!tool) { out = `Error: unknown tool ${call.name}.`; ok = false; }
      else if (call.args && "_raw" in call.args) { out = "Error: the arguments were not valid JSON."; ok = false; }
      else { try { out = await tool.run(call.args ?? {}); ok = !/^Error:/.test(out); } catch (e) { if ((e as Error).name === "AbortError") throw e; out = `Error: ${(e as Error).message}`; ok = false; } }
      o.onTool?.(call, out, ok);
      messages.push({ role: "tool", toolCallId: call.id, name: call.name, content: out });
    }
    if (text) text += "\n\n";
  }
  return { text: (text || "Stopped after the maximum number of tool steps in this turn.").trim(), input, output };
}
