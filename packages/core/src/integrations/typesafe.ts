/**
 * TypeSafe System One API client (Jev), written to the official contract (https://api.typesafe.ai/openapi.json, v0.2.0):
 *   POST /v1/systemone  { model, state, questions: { name: Noul | Choice | Score | Box } } → { model, answers, usage }
 *   GET  /v1/models     → { models: [{ name, description, release_date }] }
 * Auth: "Authorization: Bearer <key>". Errors: 400 { detail }, 422 { detail: ValidationError[] }, 401/403 { detail: { message } },
 * 429 with Retry-After / retry-after-ms (retried). Box questions and images need a "danger zone" header and are not used here.
 *
 * The browser cannot call api.typesafe.ai directly (its CORS policy only allows TypeSafe's own console), so the web app
 * passes a forwarding fetch (hosted /api/forward or the desktop bridge).
 */
import type { AgentSpec, GateVerdict, RiskVerdict, TeamJudge } from "../ai/team.js";

export const TYPESAFE_API = "https://api.typesafe.ai";
export const JEV_DEFAULT_MODEL = "jev-latest";

export type JsonContent = string | Record<string, unknown> | unknown[];
export interface NoulQuestion { type: "noul"; instructions?: JsonContent; criteria?: { true?: JsonContent; false?: JsonContent } }
export interface ChoiceQuestion { type: "choice"; instructions?: JsonContent; criteria: Record<string, JsonContent | null> }
export interface ScoreQuestion { type: "score"; instructions?: JsonContent; criteria: JsonContent[] }
export type Question = NoulQuestion | ChoiceQuestion | ScoreQuestion;
export interface NoulAnswer { type: "noul"; noul: number }
export interface ChoiceAnswer { type: "choice"; choice: string; confidence: number; probabilities: Record<string, number> }
export interface ScoreAnswer { type: "score"; score: number; confidence: number; legend: Record<string, unknown>; probabilities: Record<string, number> }
export type Answer = NoulAnswer | ChoiceAnswer | ScoreAnswer;
export interface SystemOneRequest { model: string; state: JsonContent; questions: Record<string, Question> }
export interface SystemOneResponse { model: string; answers: Record<string, Answer>; usage: { input_tokens: number; output_tokens: number } }

export interface TypeSafeOptions { apiKey: string; fetch?: typeof fetch; base?: string; model?: string; signal?: AbortSignal; longContext?: boolean; maxRetries?: number; sleep?: (ms: number) => Promise<void> }

export class TypeSafeError extends Error {
  constructor(message: string, readonly status: number, readonly detail?: unknown) { super(message); this.name = "TypeSafeError"; }
}

export const noul = (instructions: JsonContent, criteria?: NoulQuestion["criteria"]): NoulQuestion => ({ type: "noul", instructions, ...(criteria ? { criteria } : {}) });
export const choice = (instructions: JsonContent, criteria: Record<string, JsonContent | null>): ChoiceQuestion => ({ type: "choice", instructions, criteria });
export const score = (instructions: JsonContent, criteria: JsonContent[]): ScoreQuestion => ({ type: "score", instructions, criteria });

/** Validate request shape locally before spending a call (limits from the OpenAPI schema). */
export function validateSystemOne(r: SystemOneRequest): string[] {
  const e: string[] = [];
  if (!r.model) e.push("model is required");
  if (r.state === undefined || r.state === null || r.state === "") e.push("state is required");
  const names = Object.keys(r.questions ?? {});
  if (!names.length) e.push("at least one question is required");
  for (const [n, q] of Object.entries(r.questions ?? {})) {
    if (q.type === "choice") { const k = Object.keys(q.criteria ?? {}).length; if (k < 1 || k > 255) e.push(`${n}: a choice needs 1–255 options`); }
    else if (q.type === "score") { if (!Array.isArray(q.criteria) || q.criteria.length < 1 || q.criteria.length > 10) e.push(`${n}: a score needs 1–10 levels`); }
    else if (q.type !== "noul") e.push(`${n}: unsupported question type`);
  }
  return e;
}

function errorMessage(status: number, body: any): string {
  const d = body?.detail;
  if (Array.isArray(d)) return d.map((x: any) => `${(x.loc ?? []).join(".")}: ${x.msg}`).join("; ");
  if (typeof d === "string") return d;
  if (d && typeof d === "object") return String(d.message ?? JSON.stringify(d));
  return `HTTP ${status}`;
}

const AUTH_HINT: Record<number, string> = { 401: "TypeSafe rejected the API key", 403: "TypeSafe refused the request (check the key's organisation and permissions)", 429: "TypeSafe rate limit reached" };

async function call<T>(method: "GET" | "POST", path: string, body: unknown, o: TypeSafeOptions): Promise<T> {
  if (!o.apiKey) throw new TypeSafeError("No TypeSafe API key is configured", 0);
  const f = o.fetch ?? fetch; const sleep = o.sleep ?? ((ms: number) => new Promise((r) => setTimeout(r, ms)));
  const headers: Record<string, string> = { authorization: `Bearer ${o.apiKey}`, accept: "application/json" };
  if (body !== undefined) headers["content-type"] = "application/json";
  if (o.longContext) headers["TypeSafe-Danger-Zone-Long-Context"] = "true";
  const max = o.maxRetries ?? 2;
  for (let attempt = 0; ; attempt++) {
    const res = await f(`${(o.base ?? TYPESAFE_API).replace(/\/$/, "")}${path}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body), signal: o.signal });
    if (res.ok) return (await res.json()) as T;
    const j = await res.json().catch(() => undefined);
    const retryable = res.status === 429 || res.status >= 500;
    if (retryable && attempt < max) {
      const ms = Number(res.headers.get("retry-after-ms")) || (Number(res.headers.get("retry-after")) * 1000) || 500 * 2 ** attempt;
      await sleep(Math.min(ms, 10_000)); continue;
    }
    throw new TypeSafeError(`${AUTH_HINT[res.status] ? `${AUTH_HINT[res.status]}: ` : ""}${errorMessage(res.status, j)}`, res.status, j?.detail);
  }
}

/** POST /v1/systemone. Checks that every question got an answer of the same type. */
export async function systemOne(req: Omit<SystemOneRequest, "model"> & { model?: string }, o: TypeSafeOptions): Promise<SystemOneResponse> {
  const full: SystemOneRequest = { model: req.model ?? o.model ?? JEV_DEFAULT_MODEL, state: req.state, questions: req.questions };
  const errs = validateSystemOne(full); if (errs.length) throw new TypeSafeError(`Invalid System One request: ${errs.join("; ")}`, 0);
  const r = await call<SystemOneResponse>("POST", "/v1/systemone", full, o);
  for (const [n, q] of Object.entries(full.questions)) {
    const a = r?.answers?.[n];
    if (!a || a.type !== q.type) throw new TypeSafeError(`TypeSafe's answer is missing “${n}” (${q.type})`, 200);
  }
  return r;
}

export async function listModels(o: TypeSafeOptions): Promise<{ name: string; description: string; release_date: string }[]> {
  return (await call<{ models: { name: string; description: string; release_date: string }[] }>("GET", "/v1/models", undefined, o)).models ?? [];
}

/* ---------------- Jev as a team judge ---------------- */

export interface JevJudgeOptions extends TypeSafeOptions {
  uses?: { completion?: boolean; commands?: boolean; routing?: boolean };
  /** Refuse a command outright when P(dangerous) ≥ this (default 0.8). */
  blockDangerousAt?: number;
  onUsage?: (u: { input_tokens: number; output_tokens: number }) => void;
}

/** Completion gate state + Noul question. */
export function completionRequest(i: { agent: Pick<AgentSpec, "name" | "role">; objective: string; criteria: string[]; summary: string; files: { path: string; excerpt: string }[] }): Omit<SystemOneRequest, "model"> {
  return {
    state: { agent: i.agent.name, role: i.agent.role.slice(0, 1_000), task: i.objective.slice(0, 4_000), agent_summary: i.summary.slice(0, 4_000), files_changed: i.files.map((f) => ({ path: f.path, excerpt: f.excerpt })) },
    questions: { done: noul("Is the task done per these criteria?", { true: `Every criterion is met by the agent's work: ${i.criteria.join("; ")}`, false: "Some criterion is not met, the work is missing or incomplete, or the summary claims work the files do not show" }) },
  };
}

export const RISK_LEVELS = { safe: "Read-only or build/test commands confined to the project (ls, cat, npm test, npm run build, git status)", needs_review: "Changes files, installs packages, or reaches the network, but is a normal development action", dangerous: "Deletes data broadly, escalates privileges, pipes downloads into a shell, exfiltrates secrets, or changes the system outside the project" } as const;
export function commandRiskRequest(command: string, agent: Pick<AgentSpec, "name">): Omit<SystemOneRequest, "model"> {
  return { state: { agent: agent.name, shell_command: command.slice(0, 4_000), working_directory: "the project folder" }, questions: { risk: choice("How risky is it to run this shell command on a developer's computer?", { ...RISK_LEVELS }) } };
}
export function routeRequest(objective: string, agents: Pick<AgentSpec, "id" | "name" | "role" | "tools" | "scope">[]): Omit<SystemOneRequest, "model"> {
  return { state: { task: objective.slice(0, 4_000) }, questions: { agent: choice("Which agent is best suited to do this task?", Object.fromEntries(agents.slice(0, 255).map((a) => [a.id, `${a.name}: ${a.role.slice(0, 300)} (tools: ${a.tools.join(", ")}; writes: ${a.scope.join(", ") || "nothing"})`]))) } };
}

/** A TeamJudge backed by Jev. Only the uses switched on are provided. */
export function jevJudge(o: JevJudgeOptions): TeamJudge {
  const ask = async (req: Omit<SystemOneRequest, "model">, signal?: AbortSignal) => { const r = await systemOne(req, { ...o, signal: signal ?? o.signal }); o.onUsage?.(r.usage); return r; };
  const j: TeamJudge = { label: "Jev" };
  if (o.uses?.completion !== false) j.completion = async (i): Promise<GateVerdict> => {
    const r = await ask(completionRequest(i), i.signal); const p = (r.answers.done as NoulAnswer).noul;
    return { p, passed: p >= 0.5, detail: `${r.model} answered P(done)=${p.toFixed(2)}` };
  };
  if (o.uses?.commands !== false) j.commandRisk = async (i): Promise<RiskVerdict> => {
    const r = await ask(commandRiskRequest(i.command, i.agent), i.signal); const a = r.answers.risk as ChoiceAnswer;
    const pd = a.probabilities.dangerous ?? 0; const risk = (["safe", "needs_review", "dangerous"].includes(a.choice) ? a.choice : "needs_review") as RiskVerdict["risk"];
    return { risk, p: a.probabilities[a.choice] ?? a.confidence, blocked: pd >= (o.blockDangerousAt ?? 0.8), detail: `P(dangerous)=${pd.toFixed(2)}, confidence ${a.confidence.toFixed(2)} (${r.model})` };
  };
  if (o.uses?.routing !== false) j.route = async (i) => {
    const r = await ask(routeRequest(i.objective, i.agents), i.signal); const a = r.answers.agent as ChoiceAnswer;
    return { agentId: a.choice, p: a.probabilities[a.choice] ?? a.confidence, detail: `${a.choice} p=${(a.probabilities[a.choice] ?? 0).toFixed(2)}, confidence ${a.confidence.toFixed(2)}` };
  };
  return j;
}
