/**
 * Small, pure helpers behind the guided workflow: the Dashboard quick-start checklist (derived from real state, never from stored ticks),
 * investigation pinning/tagging, and the merged activity timeline.
 */

export interface QuickStartState {
  /** Models listed from connected providers. */
  models: number;
  /** Configured providers. */
  providers: number;
  investigations: { status: string }[];
  /** An investigation's Features tab (or the feature library) has been opened. */
  featuresOpened: boolean;
  /** AI Chat conversations (ids starting with "aichat:"). */
  aiChats: number;
  workspaceFiles: number;
  deployments: number;
  /** An export or deploy has been recorded in the audit trail. */
  exported: boolean;
}

export type QuickStartId = "model" | "analyse" | "features" | "chat" | "build" | "ship";
export interface QuickStartStep { id: QuickStartId; title: string; hint: string; to: string; done: boolean }

export function deriveQuickStart(s: QuickStartState): QuickStartStep[] {
  return [
    { id: "model", title: "Connect an AI model", hint: "Add a provider key or a local model.", to: "/studio", done: s.models > 0 || s.providers > 0 },
    { id: "analyse", title: "Analyse a site or repo", hint: "Paste a URL or a GitHub repo.", to: "/analyze", done: s.investigations.some((i) => i.status === "done") },
    { id: "features", title: "Open an investigation's features", hint: "See what the app does, with evidence.", to: "/investigations", done: s.featuresOpened },
    { id: "chat", title: "Ask the AI Chat a question", hint: "About your investigations or anything else.", to: "/chat", done: s.aiChats > 0 },
    { id: "build", title: "Build or rebuild into the workspace", hint: "Generate code you can edit and run.", to: "/studio", done: s.workspaceFiles > 0 },
    { id: "ship", title: "Export or deploy", hint: "Download a bundle or ship it.", to: "/deployments", done: s.deployments > 0 || s.exported },
  ];
}

export function quickStartProgress(steps: QuickStartStep[]) {
  const done = steps.filter((x) => x.done).length;
  return { done, total: steps.length, ratio: steps.length ? done / steps.length : 0, complete: steps.length > 0 && done === steps.length, next: steps.find((x) => !x.done) };
}

/** Audit actions that count as "exported or deployed". */
export const isShipAction = (action: string) => /export|deploy|pull request opened/i.test(action);

// ---------- pin + tag ----------

export interface Taggable { id: string; name: string; startedAt: string; pinned?: boolean; tags?: string[]; targets?: { value: string }[] }

/** Trim, join words with "-", lowercase, cap length. Empty → null. */
export function normalizeTag(t: string): string | null {
  const n = t.trim().replace(/\s+/g, "-").toLowerCase().slice(0, 32);
  return n || null;
}

export function addTag(tags: string[] | undefined, t: string): string[] {
  const n = normalizeTag(t); const cur = tags ?? [];
  return !n || cur.includes(n) ? cur : [...cur, n];
}

export const removeTag = (tags: string[] | undefined, t: string) => (tags ?? []).filter((x) => x !== t);

/** Every tag in use, most used first, then alphabetical. */
export function allTags(items: { tags?: string[] }[]): { tag: string; count: number }[] {
  const m = new Map<string, number>();
  for (const i of items) for (const t of i.tags ?? []) m.set(t, (m.get(t) ?? 0) + 1);
  return [...m].map(([tag, count]) => ({ tag, count })).sort((a, b) => b.count - a.count || a.tag.localeCompare(b.tag));
}

/** Pinned first, then newest first. Non-mutating. */
export function sortPinnedFirst<T extends Taggable>(items: T[]): T[] {
  return items.slice().sort((a, b) => Number(!!b.pinned) - Number(!!a.pinned) || b.startedAt.localeCompare(a.startedAt));
}

/** Keep items carrying `tag` (null/empty = all) and matching the free-text query (name, targets, tags); pinned first. */
export function filterInvestigations<T extends Taggable>(items: T[], opts: { tag?: string | null; q?: string } = {}): T[] {
  const q = opts.q?.trim().toLowerCase();
  return sortPinnedFirst(items.filter((i) => (!opts.tag || (i.tags ?? []).includes(opts.tag)) && (!q || [i.name, ...(i.targets ?? []).map((t) => t.value), ...(i.tags ?? [])].join(" ").toLowerCase().includes(q))));
}

// ---------- activity timeline ----------

export type ActivityKind = "analysis" | "job" | "export" | "deploy" | "security" | "ai" | "other";
export interface ActivityItem { id: string; t: number; kind: ActivityKind; title: string; detail: string; ok?: boolean; to?: string }

export function classifyAudit(action: string): ActivityKind {
  if (/analysis/i.test(action)) return "analysis";
  if (/deploy|pull request/i.test(action)) return "deploy";
  if (/export|import/i.test(action)) return "export";
  if (/credential|approv|denied|local-only|erased|signed in|mcp|skill/i.test(action)) return "security";
  if (/ai edit|agent|verification/i.test(action)) return "ai";
  return "other";
}

/** Merge audit entries and finished jobs into one newest-first list of at most `limit` items. */
export function buildActivity(
  audit: { t: number; action: string; detail: string }[],
  jobs: { id: string; label: string; status: string; endedAt?: number; investigationId?: string }[],
  limit = 15,
): ActivityItem[] {
  const a: ActivityItem[] = audit.map((e, i) => ({ id: `a${e.t}-${i}`, t: e.t, kind: classifyAudit(e.action), title: e.action.charAt(0).toUpperCase() + e.action.slice(1), detail: e.detail, ok: /fail|denied|error/i.test(e.action) ? false : undefined }));
  const j: ActivityItem[] = jobs.filter((x) => x.endedAt && x.status !== "running").map((x) => ({ id: `j${x.id}`, t: x.endedAt!, kind: "job", title: x.status === "done" ? "Analysis complete" : x.status === "cancelled" ? "Analysis cancelled" : "Analysis failed", detail: x.label, ok: x.status === "done", to: x.investigationId ? `/investigations/${x.investigationId}` : undefined }));
  return [...a, ...j].sort((x, y) => y.t - x.t).slice(0, limit);
}

/** "just now", "2 min ago", "3 h ago", "4 d ago". */
export function relTime(t: number, now = Date.now()): string {
  const s = Math.max(0, Math.round((now - t) / 1000));
  if (s < 60) return "just now";
  if (s < 3600) return `${Math.floor(s / 60)} min ago`;
  if (s < 86400) return `${Math.floor(s / 3600)} h ago`;
  return `${Math.floor(s / 86400)} d ago`;
}
