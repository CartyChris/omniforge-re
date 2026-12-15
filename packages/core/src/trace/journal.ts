/**
 * Run traces: an append-only record of what each AI run did. It keeps the text as it streamed, every tool call and result,
 * subagents, approvals, commands, and every file the run wrote. Each file version is content-addressed, so any version can
 * be restored and the workspace can be rewound to any point.
 *
 * This module is pure data and functions, so it is unit-tested in Node. The web app stores traces in IndexedDB
 * (apps/web/src/lib/trace.ts).
 */
import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex } from "@noble/hashes/utils.js";

/** What started the run. "edit" collects the user's own workspace edits; "rewind"/"restore" are History actions. */
export type RunKind = "chat" | "mission" | "plan" | "team" | "studio-chat" | "ask" | "panel" | "cli" | "analysis" | "edit" | "rewind" | "restore" | "computer";
export type RunStatus = "running" | "done" | "error" | "stopped" | "interrupted";
export type TraceEventType = "start" | "text" | "tool" | "tool_result" | "agent" | "approval" | "command" | "file" | "note" | "end";

export interface TraceEvent {
  /** Global order: strictly increasing across every run in one browser profile. */
  g: number;
  /** Wall-clock time (ms since the epoch). */
  t: number;
  type: TraceEventType;
  /** text: appended to the text so far (`add`) or replacing it (`set`) */
  add?: string;
  set?: string;
  /** tool / tool_result / agent: the call id, tool or agent name, the subagent it ran in, JSON arguments, result */
  id?: string;
  name?: string;
  agent?: string;
  args?: string;
  ok?: boolean;
  output?: string;
  status?: string;
  /** file: workspace path and content hashes before and after (null = the file did not exist) */
  path?: string;
  before?: string | null;
  after?: string | null;
  size?: number;
  /** anything else worth keeping (a command's exit code, an approval's answer, an error) */
  detail?: string;
}

export interface TraceRun {
  id: string;
  kind: RunKind;
  title: string;
  /** Where the run belongs, e.g. a chat id ("aichat:…"), "plan:studio-build", "team:<id>". */
  scope: string;
  /** In-app route that shows the run's section. */
  route?: string;
  projectId?: string;
  model?: string;
  status: RunStatus;
  startedAt: number;
  endedAt?: number;
  error?: string;
  /** Storage bookkeeping (event chunks written so far). */
  chunks: number;
  events: number;
  bytes: number;
  files: number;
  tools: number;
  /** Section-specific state worth recovering after a reload (e.g. a plan's task list). Kept small. */
  data?: Record<string, unknown>;
}

/** sha-256 (hex) of a text's UTF-8 bytes: the key a file version is stored under. */
export function hashText(s: string): string {
  return bytesToHex(sha256(new TextEncoder().encode(s)));
}

/** The smallest text event that turns `prev` into `next`: an append when `next` extends `prev`, otherwise a replacement. */
export function textDelta(prev: string, next: string): Pick<TraceEvent, "add" | "set"> | null {
  if (next === prev) return null;
  return next.startsWith(prev) ? { add: next.slice(prev.length) } : { set: next };
}

/** The run's text after its first `upto` events (all events when omitted). */
export function textAt(events: readonly TraceEvent[], upto = events.length): string {
  let s = "";
  for (let i = 0; i < Math.min(upto, events.length); i++) {
    const e = events[i]!;
    if (e.type !== "text") continue;
    if (e.set !== undefined) s = e.set;
    if (e.add !== undefined) s += e.add;
  }
  return s;
}

/**
 * Merge back-to-back text events into one, so a flush writes at most one text event per run.
 * The merged event keeps the first event's order and time.
 */
export function coalesceText(events: readonly TraceEvent[]): TraceEvent[] {
  const out: TraceEvent[] = [];
  for (const e of events) {
    const last = out.at(-1);
    if (e.type === "text" && last?.type === "text") {
      if (e.set !== undefined) out[out.length - 1] = { ...last, add: undefined, set: e.set + (e.add ?? "") };
      else if (last.set !== undefined) out[out.length - 1] = { ...last, set: last.set + (last.add ?? "") + (e.add ?? ""), add: undefined };
      else out[out.length - 1] = { ...last, add: (last.add ?? "") + (e.add ?? "") };
      // drop undefined keys so stored events stay small
      const m = out[out.length - 1]!;
      if (m.add === undefined) delete m.add;
      if (m.set === undefined) delete m.set;
    } else out.push(e);
  }
  return out;
}

export interface FileChange {
  path: string;
  /** content before (undefined = the file did not exist) */
  before?: string;
  /** content after (undefined = the file was deleted) */
  after?: string;
}

/** What changed between two workspace file maps. Unchanged files are skipped; strings are compared by value. */
export function fileChanges(before: Readonly<Record<string, string>>, after: Readonly<Record<string, string>>): FileChange[] {
  if (before === after) return [];
  const out: FileChange[] = [];
  for (const [path, a] of Object.entries(after)) {
    const b = Object.prototype.hasOwnProperty.call(before, path) ? before[path] : undefined;
    if (b !== a) out.push({ path, before: b, after: a });
  }
  for (const [path, b] of Object.entries(before)) if (!Object.prototype.hasOwnProperty.call(after, path)) out.push({ path, before: b, after: undefined });
  return out;
}

/** A file event with the run it belongs to (input to rewindPlan). */
export interface FileEventRef {
  g: number;
  runId: string;
  path: string;
  before: string | null;
  after: string | null;
}

/**
 * To put the workspace back as it was at global point `g0`, each file changed AFTER g0 gets the content it had before its
 * first later change (null = it did not exist then, so it is deleted). Files no recorded event touched after g0 are left alone.
 * Returns path → content hash (or null), in path order.
 */
export function rewindPlan(events: readonly FileEventRef[], g0: number): Map<string, string | null> {
  const later = events.filter((e) => e.g > g0).sort((a, b) => a.g - b.g);
  const out = new Map<string, string | null>();
  for (const e of later) if (!out.has(e.path)) out.set(e.path, e.before);
  return new Map([...out.entries()].sort(([a], [b]) => a.localeCompare(b)));
}

/** The latest content hash each path had at or before point `g` according to the given file events (for "show the workspace at this point"). */
export function filesAt(events: readonly FileEventRef[], g: number): Map<string, string | null> {
  const out = new Map<string, string | null>();
  for (const e of [...events].filter((x) => x.g <= g).sort((a, b) => a.g - b.g)) out.set(e.path, e.after);
  return out;
}

/** A line-based unified-style diff (small, dependency-free): enough to review a file change in History. */
export function lineDiff(a: string, b: string, o: { context?: number; maxLines?: number } = {}): { kind: " " | "+" | "-"; text: string }[] {
  const A = a.split("\n");
  const B = b.split("\n");
  const context = o.context ?? 3;
  const max = o.maxLines ?? 4000;
  // trim the common head and tail first: most edits touch a small region
  let head = 0;
  while (head < A.length && head < B.length && A[head] === B[head]) head++;
  let tail = 0;
  while (tail < A.length - head && tail < B.length - head && A[A.length - 1 - tail] === B[B.length - 1 - tail]) tail++;
  const a2 = A.slice(head, A.length - tail);
  const b2 = B.slice(head, B.length - tail);
  let body: { kind: " " | "+" | "-"; text: string }[];
  if (a2.length * b2.length > 4_000_000) {
    // too large for an LCS table: show it as a replacement
    body = [...a2.map((text) => ({ kind: "-" as const, text })), ...b2.map((text) => ({ kind: "+" as const, text }))];
  } else {
    const n = a2.length;
    const m = b2.length;
    const dp: Uint32Array[] = Array.from({ length: n + 1 }, () => new Uint32Array(m + 1));
    for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) dp[i]![j] = a2[i] === b2[j] ? dp[i + 1]![j + 1]! + 1 : Math.max(dp[i + 1]![j]!, dp[i]![j + 1]!);
    body = [];
    let i = 0;
    let j = 0;
    while (i < n && j < m) {
      if (a2[i] === b2[j]) { body.push({ kind: " ", text: a2[i]! }); i++; j++; }
      else if (dp[i + 1]![j]! >= dp[i]![j + 1]!) body.push({ kind: "-", text: a2[i++]! });
      else body.push({ kind: "+", text: b2[j++]! });
    }
    while (i < n) body.push({ kind: "-", text: a2[i++]! });
    while (j < m) body.push({ kind: "+", text: b2[j++]! });
  }
  const pre = A.slice(Math.max(0, head - context), head).map((text) => ({ kind: " " as const, text }));
  const post = A.slice(A.length - tail, A.length - tail + context).map((text) => ({ kind: " " as const, text }));
  const all = [...pre, ...body, ...post];
  return all.length > max ? [...all.slice(0, max), { kind: " ", text: `… ${all.length - max} more lines` }] : all;
}

/** Keep a long string within `max` characters, saying how much was cut. */
export function capText(s: string | undefined, max: number): string | undefined {
  if (s === undefined) return undefined;
  return s.length <= max ? s : `${s.slice(0, max)}\n… [${(s.length - max).toLocaleString("en-US")} more characters not kept in the trace]`;
}

/** One-line description of an event for lists and exports. */
export function describeEvent(e: TraceEvent): string {
  switch (e.type) {
    case "start": return `Started${e.detail ? `: ${e.detail}` : ""}`;
    case "text": return e.set !== undefined ? `Text replaced (${e.set.length.toLocaleString("en-US")} chars)` : `+${(e.add ?? "").length.toLocaleString("en-US")} chars of text`;
    case "tool": return `${e.agent ? `${e.agent} · ` : ""}${e.name ?? "tool"}${e.args ? ` ${e.args.slice(0, 120)}` : ""}`;
    case "tool_result": return `${e.agent ? `${e.agent} · ` : ""}${e.name ?? "tool"} ${e.ok === false ? "failed" : "finished"}${e.output ? `: ${e.output.split("\n")[0]!.slice(0, 120)}` : ""}`;
    case "agent": return `Agent ${e.name ?? e.id ?? ""} ${e.status ?? ""}${e.detail ? `: ${e.detail.slice(0, 120)}` : ""}`;
    case "approval": return `Approval ${e.ok ? "granted" : "denied"}${e.detail ? `: ${e.detail.slice(0, 120)}` : ""}`;
    case "command": return `Command${e.detail ? `: ${e.detail.slice(0, 160)}` : ""}`;
    case "file": return `${e.before === null ? "Created" : e.after === null ? "Deleted" : "Changed"} ${e.path ?? ""}`;
    case "note": return e.detail ?? "Note";
    case "end": return `Finished: ${e.status ?? "done"}${e.detail ? ` (${e.detail.slice(0, 160)})` : ""}`;
  }
}

/** Approximate stored size of an event (for the storage meter). */
export const eventBytes = (e: TraceEvent): number => JSON.stringify(e).length;

export interface UsageLevel {
  level: "ok" | "high" | "critical" | "full";
  ratio: number;
  /** the threshold crossed (0.8, 0.9, 0.95) or 0 */
  threshold: number;
}

/** Storage pressure from a navigator.storage.estimate() result: 80% = high, 90% = critical, 95% = full. */
export function usageLevel(usage: number | undefined, quota: number | undefined): UsageLevel {
  if (!quota || quota <= 0 || usage === undefined || usage < 0) return { level: "ok", ratio: 0, threshold: 0 };
  const ratio = Math.min(1, usage / quota);
  if (ratio >= 0.95) return { level: "full", ratio, threshold: 0.95 };
  if (ratio >= 0.9) return { level: "critical", ratio, threshold: 0.9 };
  if (ratio >= 0.8) return { level: "high", ratio, threshold: 0.8 };
  return { level: "ok", ratio, threshold: 0 };
}
