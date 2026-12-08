/**
 * Context management for long conversations and missions: token estimates against the model's real context window,
 * and compaction — older turns are summarised into one "mission state" note while the pinned references, the plan and
 * the latest turns stay verbatim. Compaction never deletes anything: it records which messages it replaced, so the UI
 * can show it and revert it (the original messages are still in the conversation).
 */
import { contextWindowOf } from "./models.js";
import type { ModelInfo } from "./types.js";

/**
 * Approximate BPE token count. Calibrated on cl100k/o200k-style tokenisers: common short words are one token, longer
 * words ~1 token per 4 characters, every punctuation mark is a token, CJK characters are about one token each, and
 * runs of spaces fold into the next word. Deliberately errs a little high so budgets are not overrun.
 */
export function estimateTokens(text: string): number {
  if (!text) return 0;
  let n = 0;
  for (const m of text.matchAll(/[぀-ヿ㐀-鿿가-힯]|[\p{L}\p{M}]+|\p{N}+|\n+|[^\s\p{L}\p{M}\p{N}]/gu)) {
    const s = m[0];
    if (/^[぀-ヿ㐀-鿿가-힯]$/u.test(s)) n += 1;
    else if (/^\n+$/.test(s)) n += 1;
    else if (/^\p{N}+$/u.test(s)) n += Math.ceil(s.length / 3);
    else if (/^[\p{L}\p{M}]+$/u.test(s)) n += s.length <= 6 ? 1 : Math.ceil(s.length / 4);
    else n += 1;
  }
  return n;
}

export interface CMessage { id: string; role: "user" | "assistant"; content: string }

/** Tokens for a list of chat messages, including the per-message framing overhead providers add (~4 tokens). */
export const estimateMessages = (msgs: { content: string }[]): number => msgs.reduce((a, m) => a + estimateTokens(m.content) + 4, 0);

/** The prompt budget for a model: its context window minus the output reserve. */
export function promptBudget(model: Pick<ModelInfo, "id" | "contextWindow" | "local" | "maxOutput">, o: { override?: number; reserveOutput?: number } = {}): { window: number; reserve: number; budget: number } {
  const window = contextWindowOf(model, o.override);
  const reserve = Math.min(o.reserveOutput ?? Math.min(model.maxOutput ?? 4_096, 8_192), Math.floor(window / 4));
  return { window, reserve, budget: Math.max(256, window - reserve) };
}

export interface Compaction {
  id: string;
  at: string;
  /** ids of the messages this compaction replaced (cumulative: includes those of earlier compactions). */
  removed: string[];
  /** The mission-state note that replaces them. */
  summary: string;
  tokensBefore: number;
  tokensAfter: number;
  method: "model" | "extractive";
}

/** The messages still sent verbatim and the note that stands in for the rest (the latest compaction's summary). */
export function effectiveHistory<M extends CMessage>(messages: M[], compactions: Compaction[] = []): { history: M[]; note: string; compaction?: Compaction } {
  const last = compactions.at(-1);
  if (!last) return { history: messages, note: "" };
  const gone = new Set(last.removed);
  return { history: messages.filter((m) => !gone.has(m.id)), note: last.summary, compaction: last };
}

export const COMPACTION_NOTE_HEADING = "Mission state — summary of the earlier conversation (compacted to save context; the original turns are not shown):";
export const compactionSystemText = (note: string): string => (note ? `${COMPACTION_NOTE_HEADING}\n${note}` : "");

export interface BudgetCheck { used: number; budget: number; ratio: number; needed: boolean }

/**
 * Whether the next request would use more than `threshold` (default 80%) of the prompt budget.
 * `fixedTokens` covers everything that is always sent: system rules, pinned references, the mission plan, the new message.
 */
export function checkBudget(o: { fixedTokens: number; history: { content: string }[]; budget: number; threshold?: number }): BudgetCheck {
  const used = o.fixedTokens + estimateMessages(o.history);
  return { used, budget: o.budget, ratio: used / o.budget, needed: used > o.budget * (o.threshold ?? 0.8) };
}

export const SUMMARY_SYSTEM = "You compress conversations. Write a compact mission-state note of the conversation below so the work can continue without it: the user's goal and preferences, decisions made, facts established (with any citation ids such as [R2]), files and names involved, what was done, what is still open. Plain bullet points, no preamble. Do not invent anything.";

/** A deterministic fallback summary (no model): the first line of each message, newest kept when space runs out. */
export function extractiveSummary(msgs: CMessage[], maxTokens: number): string {
  const lines = msgs.map((m) => `- ${m.role}: ${m.content.replace(/\s+/g, " ").trim().slice(0, 240)}`);
  const out: string[] = []; let used = 0;
  for (let i = lines.length - 1; i >= 0; i--) { const t = estimateTokens(lines[i]!) + 1; if (used + t > maxTokens) break; out.unshift(lines[i]!); used += t; }
  const skipped = lines.length - out.length;
  return `${skipped ? `- (${skipped} older message${skipped === 1 ? "" : "s"} omitted)\n` : ""}${out.join("\n")}`;
}

/** Clip text to about `maxTokens`, keeping the start and the end. */
export function clipTokens(text: string, maxTokens: number): string {
  if (estimateTokens(text) <= maxTokens) return text;
  const chars = Math.max(40, maxTokens * 3);
  const head = text.slice(0, Math.floor(chars * 0.6)); const tail = text.slice(text.length - Math.floor(chars * 0.4));
  return `${head}\n[… ${text.length - head.length - tail.length} characters elided to fit the context window …]\n${tail}`;
}

export interface CompactOptions<M extends CMessage> {
  messages: M[];
  compactions?: Compaction[];
  /** Prompt budget in tokens (see promptBudget). */
  budget: number;
  /** Tokens that are always sent (system, pins, plan, the new message). These are never compacted. */
  fixedTokens: number;
  /** How many of the newest messages stay verbatim (default 4; reduced if they alone do not fit). */
  keepLast?: number;
  /** Model summariser; the extractive fallback is used without one, or when it fails. */
  summarize?: (transcript: string, maxTokens: number) => Promise<string>;
  /** Target share of the budget after compaction (default 0.6). */
  target?: number;
  id?: string;
  now?: () => Date;
}

export interface CompactResult<M extends CMessage> { compaction: Compaction | null; history: M[]; note: string; fits: boolean; error?: string }

/**
 * Summarise the older part of the active history into one note so the prompt fits. Returns the new compaction (append it
 * to the list; drop it again to revert). Pins and plan are part of `fixedTokens` and are never summarised.
 */
export async function compactHistory<M extends CMessage>(o: CompactOptions<M>): Promise<CompactResult<M>> {
  const prev = o.compactions ?? [];
  const { history, note: prevNote } = effectiveHistory(o.messages, prev);
  const target = Math.floor(o.budget * (o.target ?? 0.6));
  const before = o.fixedTokens + estimateTokens(compactionSystemText(prevNote)) + estimateMessages(history);
  let keep = Math.min(Math.max(o.keepLast ?? 4, 1), history.length);
  const room = Math.max(64, target - o.fixedTokens);
  const summaryMax = Math.max(48, Math.min(1_200, Math.floor(room * 0.35)));
  // keep as many recent messages as fit next to the summary
  while (keep > 1 && estimateMessages(history.slice(-keep)) + summaryMax > room) keep--;
  const old = history.slice(0, history.length - keep);
  if (!old.length) return { compaction: null, history, note: prevNote, fits: before <= o.budget, error: "Nothing older to compact: the latest messages alone fill the context window." };
  const transcript = `${prevNote ? `Earlier summary:\n${prevNote}\n\n` : ""}${old.map((m) => `${m.role.toUpperCase()}: ${m.content}`).join("\n\n")}`;
  let summary = ""; let method: Compaction["method"] = "extractive"; let error: string | undefined;
  if (o.summarize) {
    try { summary = (await o.summarize(transcript, summaryMax)).trim(); method = "model"; } catch (e) { if ((e as Error).name === "AbortError") throw e; error = `The summariser failed (${(e as Error).message}); used an extractive summary instead.`; }
  }
  if (!summary) { summary = `${prevNote ? `${clipTokens(prevNote, Math.floor(summaryMax / 2))}\n` : ""}${extractiveSummary(old, Math.floor(summaryMax / (prevNote ? 2 : 1)))}`; method = "extractive"; }
  summary = clipTokens(summary, summaryMax);
  const kept = history.slice(-keep);
  const compaction: Compaction = { id: o.id ?? `cmp_${Date.now().toString(36)}`, at: (o.now?.() ?? new Date()).toISOString(), removed: [...new Set([...(prev.at(-1)?.removed ?? []), ...old.map((m) => m.id)])], summary, tokensBefore: before, tokensAfter: 0, method };
  compaction.tokensAfter = o.fixedTokens + estimateTokens(compactionSystemText(summary)) + estimateMessages(kept);
  return { compaction, history: kept, note: summary, fits: compaction.tokensAfter <= o.budget, error };
}

/** Undo a compaction (and any made after it). */
export const revertCompaction = (list: Compaction[], id: string): Compaction[] => { const i = list.findIndex((c) => c.id === id); return i < 0 ? list : list.slice(0, i); };

/**
 * Last-resort fit for messages that are individually huge: clip the longest kept messages (middle elided) until the
 * request fits. Returns new message objects; the stored conversation is untouched.
 */
export function fitMessages<M extends { content: string }>(msgs: M[], maxTokens: number): M[] {
  const out = msgs.map((m) => ({ ...m }));
  for (let guard = 0; estimateMessages(out) > maxTokens && guard < 50; guard++) {
    let big = 0; for (let i = 1; i < out.length; i++) if (estimateTokens(out[i]!.content) > estimateTokens(out[big]!.content)) big = i;
    const t = estimateTokens(out[big]!.content); if (t < 32) break;
    out[big]!.content = clipTokens(out[big]!.content, Math.max(24, Math.floor(t / 2)));
  }
  return out;
}
