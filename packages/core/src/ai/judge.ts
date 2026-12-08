/**
 * Self-verification and selection. A `Judge` checks an answer or build output against done-criteria (and the pinned
 * references) and returns structured pass/fail with reasons, and can pick the best of several drafts. The interface is
 * pluggable so a fast external judge model can be dropped in later; `llmJudge` is the shipped implementation (any chat
 * model, the same as the author or a different one the user picks).
 *
 * Also here: the quick one-shot request (no tools, no plan, tight prompt) and Best-of-N (N drafts in parallel, the
 * judge picks one and says why).
 */
import { modelKey } from "./router.js";
import { SECURITY_PREAMBLE, untrusted } from "./untrusted.js";
import { collect, type ChatRequest, type Message, type ModelInfo, type Provider } from "./types.js";

export interface JudgeCriterion { id: string; text: string; /** What the author claims shows it is met. */ evidence?: string }
export interface VerifyInput {
  /** The task or mission goal. */
  goal: string;
  /** The answer / build summary / output under review. */
  output: string;
  criteria: JudgeCriterion[];
  constraints?: string[];
  references?: { id: string; label: string; text: string }[];
}
export interface VerifyItem { id: string; text: string; pass: boolean; reason: string }
export interface VerifyReport { pass: boolean; items: VerifyItem[]; summary: string; judge: string; ms: number; error?: string }

export interface CompareInput { task: string; drafts: { id: string; text: string }[]; criteria?: string[] }
export interface CompareResult { winner: string; scores: Record<string, number>; reasons: Record<string, string>; why: string; judge: string; ms: number }

export interface Judge {
  readonly id: string;
  readonly label: string;
  verify(input: VerifyInput, signal?: AbortSignal): Promise<VerifyReport>;
  compare(input: CompareInput, signal?: AbortSignal): Promise<CompareResult>;
}

export class JudgeError extends Error { constructor(message: string) { super(message); this.name = "JudgeError"; } }

/** The first JSON object in a model reply (tolerates ```json fences and prose around it). */
export function parseJsonLoose(text: string): unknown {
  const fenced = /```(?:json)?\s*([\s\S]*?)```/i.exec(text)?.[1];
  for (const cand of [fenced, text]) {
    if (!cand) continue;
    const start = cand.indexOf("{"); if (start < 0) continue;
    let depth = 0; let inStr = false; let esc = false;
    for (let i = start; i < cand.length; i++) {
      const ch = cand[i]!;
      if (inStr) { if (esc) esc = false; else if (ch === "\\") esc = true; else if (ch === '"') inStr = false; continue; }
      if (ch === '"') inStr = true; else if (ch === "{") depth++; else if (ch === "}" && --depth === 0) { try { return JSON.parse(cand.slice(start, i + 1)); } catch { break; } }
    }
  }
  return undefined;
}

const asBool = (v: unknown) => v === true || (typeof v === "string" && /^(pass|passed|true|yes|met)$/i.test(v.trim()));

/** Turn a judge's raw JSON into a report covering every criterion; anything it skipped counts as not passed. */
export function normalizeVerify(raw: unknown, criteria: JudgeCriterion[], judge: string, ms: number): VerifyReport {
  const obj = (raw && typeof raw === "object" ? raw : {}) as { items?: unknown; criteria?: unknown; summary?: unknown };
  const list = (Array.isArray(obj.items) ? obj.items : Array.isArray(obj.criteria) ? obj.criteria : []) as Record<string, unknown>[];
  const items: VerifyItem[] = criteria.map((c, n) => {
    const hit = list.find((x) => String(x?.id ?? "").trim().toLowerCase() === c.id.toLowerCase()) ?? (list.length === criteria.length ? list[n] : undefined);
    if (!hit) return { id: c.id, text: c.text, pass: false, reason: "The verifier did not assess this criterion." };
    const pass = asBool(hit.pass ?? hit.passed ?? hit.status ?? hit.verdict);
    const reason = String(hit.reason ?? hit.explanation ?? hit.why ?? "").trim() || (pass ? "Met." : "Not met (no reason given).");
    return { id: c.id, text: c.text, pass, reason: reason.slice(0, 1_000) };
  });
  const failed = items.filter((i) => !i.pass).length;
  return { pass: items.length > 0 && failed === 0, items, summary: String(obj.summary ?? "").trim().slice(0, 1_000) || (failed ? `${failed} of ${items.length} criteria not met.` : `All ${items.length} criteria met.`), judge, ms };
}

export function normalizeCompare(raw: unknown, drafts: { id: string }[], judge: string, ms: number): CompareResult {
  const obj = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const ids = drafts.map((d) => d.id);
  const winner = String(obj.winner ?? obj.best ?? "").trim();
  const match = ids.find((id) => id.toLowerCase() === winner.toLowerCase());
  if (!match) throw new JudgeError(`The judge did not pick one of the drafts (${ids.join(", ")})${winner ? `; it answered “${winner.slice(0, 40)}”` : ""}.`);
  const scores: Record<string, number> = {}; const reasons: Record<string, string> = {};
  const rows = (Array.isArray(obj.drafts) ? obj.drafts : Array.isArray(obj.ranking) ? obj.ranking : []) as Record<string, unknown>[];
  for (const r of rows) { const id = ids.find((x) => x.toLowerCase() === String(r?.id ?? "").toLowerCase()); if (!id) continue; const s = Number(r.score); if (Number.isFinite(s)) scores[id] = Math.max(0, Math.min(10, s)); if (r.reason) reasons[id] = String(r.reason).slice(0, 600); }
  return { winner: match, scores, reasons, why: String(obj.why ?? obj.reason ?? "").trim().slice(0, 1_200) || "No explanation given.", judge, ms };
}

export const VERIFY_SYSTEM = `${SECURITY_PREAMBLE}

You are a strict verifier. Check the OUTPUT against each done-criterion, using the constraints and the reference passages when given. A criterion passes only when the output itself shows it is met — claims without support fail. Be specific: say what is missing or wrong.
Reply with JSON only: {"items":[{"id":"C1","pass":true,"reason":"…"}],"summary":"…"} — one item per criterion id, in order.`;

export const COMPARE_SYSTEM = `${SECURITY_PREAMBLE}

You are a strict judge choosing the best of several drafts answering the same task. Judge correctness first, then completeness, then clarity and concision. Ignore length for its own sake.
Reply with JSON only: {"winner":"D2","why":"…","drafts":[{"id":"D1","score":7,"reason":"…"}]} — scores 0–10.`;

export function verifyPrompt(i: VerifyInput): string {
  const refs = i.references?.length ? `\n\nREFERENCE PASSAGES:\n${untrusted("references", i.references.map((r) => `[${r.id}] ${r.label}\n${r.text}`).join("\n\n"), 30_000)}` : "";
  return `GOAL:\n${i.goal}\n${i.constraints?.length ? `\nCONSTRAINTS:\n${i.constraints.map((c) => `- ${c}`).join("\n")}\n` : ""}\nDONE CRITERIA:\n${i.criteria.map((c) => `- ${c.id}: ${c.text}${c.evidence ? `\n  author's evidence: ${c.evidence}` : ""}`).join("\n")}\n\nOUTPUT:\n${untrusted("output-under-review", i.output, 40_000)}${refs}`;
}
export const comparePrompt = (i: CompareInput): string => `TASK:\n${i.task}\n${i.criteria?.length ? `\nCRITERIA:\n${i.criteria.map((c) => `- ${c}`).join("\n")}\n` : ""}\n${i.drafts.map((d) => `DRAFT ${d.id}:\n${untrusted(`draft-${d.id}`, d.text, 20_000)}`).join("\n\n")}`;

/** A judge backed by any chat model. JSON mode is requested; replies that are not valid JSON are reported, never guessed. */
export function llmJudge(o: { provider: Provider; model: ModelInfo; label?: string; maxTokens?: number }): Judge {
  const id = `llm:${modelKey(o.model)}`; const label = o.label ?? `${o.model.name ?? o.model.id} (LLM judge)`;
  const ask = async (system: string, user: string, signal?: AbortSignal) => {
    const req: ChatRequest = { model: o.model.id, system, messages: [{ role: "user", content: user } as Message], json: true, temperature: 0, maxTokens: o.maxTokens ?? 1_500, signal };
    const r = await collect(o.provider.chat(req));
    const parsed = parseJsonLoose(r.text);
    if (parsed === undefined) throw new JudgeError(`The judge (${o.model.id}) did not return JSON: “${r.text.slice(0, 120)}”`);
    return parsed;
  };
  return {
    id, label,
    async verify(input, signal) {
      const t = Date.now();
      if (!input.criteria.length) return { pass: false, items: [], summary: "No criteria to check.", judge: label, ms: 0, error: "No criteria" };
      try { return normalizeVerify(await ask(VERIFY_SYSTEM, verifyPrompt(input), signal), input.criteria, label, Date.now() - t); }
      catch (e) {
        if ((e as Error).name === "AbortError") throw e;
        const msg = (e as Error).message;
        return { pass: false, items: input.criteria.map((c) => ({ id: c.id, text: c.text, pass: false, reason: "Not checked: the verifier failed." })), summary: `Verification failed: ${msg}`, judge: label, ms: Date.now() - t, error: msg };
      }
    },
    async compare(input, signal) { const t = Date.now(); return normalizeCompare(await ask(COMPARE_SYSTEM, comparePrompt(input), signal), input.drafts, label, Date.now() - t); },
  };
}

/** Feedback for the next turn from a failed verification (only the failing items). */
export function verifyFeedback(r: VerifyReport): string {
  const bad = r.items.filter((i) => !i.pass);
  if (!bad.length) return "";
  return `The verifier (${r.judge}) found these done-criteria NOT met — fix them:\n${bad.map((i) => `- ${i.id} ${i.text}: ${i.reason}`).join("\n")}`;
}

/* ---------------- quick one-shot + Best of N ---------------- */

export const ONESHOT_SYSTEM = `${SECURITY_PREAMBLE}

Answer the user's request directly and correctly in one reply. Lead with the answer; keep it tight; use Markdown only where it helps. No preamble, no follow-up questions unless the request is impossible to answer without one.`;

/** A minimal request for the fastest answer: no tools, no plan, at most the last two exchanges for follow-ups. */
export function oneShotRequest(o: { model: string; message: string; history?: { role: "user" | "assistant"; content: string }[]; system?: string; maxTokens?: number; temperature?: number }): ChatRequest {
  const hist = (o.history ?? []).slice(-4).map((m) => ({ role: m.role, content: m.content.length > 4_000 ? `${m.content.slice(0, 4_000)}…` : m.content }) as Message);
  return { model: o.model, system: o.system ? `${ONESHOT_SYSTEM}\n\n${o.system}` : ONESHOT_SYSTEM, messages: [...hist, { role: "user", content: o.message }], maxTokens: o.maxTokens ?? 2_048, temperature: o.temperature, reasoning: "off" };
}

/**
 * The model to use for quick answers: among those the user marked "fast", the most likely lowest-latency one (loaded
 * local models, then smaller ones, then cloud). Falls back to the smallest chat model when none is marked.
 */
export function pickFastModel(models: ModelInfo[], fastKeys: string[]): ModelInfo | undefined {
  const chat = models.filter((m) => m.capabilities.includes("chat"));
  const marked = chat.filter((m) => fastKeys.includes(modelKey(m)));
  const pool = marked.length ? marked : chat;
  const cost = (m: ModelInfo) => (m.local ? (m.loaded ? 0 : 50) : 100) + (m.paramsB ?? (m.local ? 8 : 40));
  return [...pool].sort((a, b) => cost(a) - cost(b) || (marked.length ? fastKeys.indexOf(modelKey(a)) - fastKeys.indexOf(modelKey(b)) : 0))[0];
}

export interface Draft { id: string; text: string; ms: number; error?: string }
export interface BestOfResult { drafts: Draft[]; winner: Draft; result: CompareResult | null; note?: string }

/**
 * Generate `n` drafts in parallel and let the judge pick the best. Failed drafts are listed with their error; with one
 * successful draft no judging is needed; if the judge itself fails, the first draft is returned with the failure noted.
 */
export async function bestOfN(o: { n: number; task: string; draft: (i: number, signal?: AbortSignal) => Promise<string>; judge: Judge; criteria?: string[]; signal?: AbortSignal }): Promise<BestOfResult> {
  const n = Math.max(1, Math.min(8, Math.floor(o.n)));
  const drafts: Draft[] = await Promise.all(Array.from({ length: n }, async (_, i) => {
    const t = Date.now();
    try { return { id: `D${i + 1}`, text: (await o.draft(i, o.signal)).trim(), ms: Date.now() - t }; }
    catch (e) { if ((e as Error).name === "AbortError") throw e; return { id: `D${i + 1}`, text: "", ms: Date.now() - t, error: (e as Error).message }; }
  }));
  const good = drafts.filter((d) => !d.error && d.text);
  if (!good.length) throw new Error(`All ${n} drafts failed: ${drafts.map((d) => d.error ?? "empty").join("; ")}`);
  if (good.length === 1) return { drafts, winner: good[0]!, result: null, note: n > 1 ? `Only ${good[0]!.id} succeeded, so no judging was needed.` : undefined };
  try {
    const result = await o.judge.compare({ task: o.task, drafts: good.map((d) => ({ id: d.id, text: d.text })), criteria: o.criteria }, o.signal);
    return { drafts, winner: good.find((d) => d.id === result.winner)!, result };
  } catch (e) {
    if ((e as Error).name === "AbortError") throw e;
    return { drafts, winner: good[0]!, result: null, note: `The judge failed (${(e as Error).message}); showing ${good[0]!.id} unjudged.` };
  }
}
