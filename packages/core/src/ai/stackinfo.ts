/**
 * Stack catalogue lookups shared by the AI Chat orchestrator and the MCP server: a compact listing (optionally by gallery tag),
 * exact lookup by id, and close matches for an unknown id so a tool error can say what was probably meant. Everything is read
 * from STACKS at call time, so presets added to the catalogue appear here without changes.
 */
import { STACKS, STACK_TAGS, stackGuide, type StackPreset, type StackTag } from "./plans.js";

/** One catalogue entry as tools return it. */
export interface StackListing {
  id: string;
  label: string;
  kind: StackPreset["kind"];
  tags: StackTag[];
  preview: { mode: StackPreset["preview"]["mode"]; via?: NonNullable<StackPreset["preview"]["via"]>; note: string };
  singleFile: boolean;
}

export const isStackTag = (t: unknown): t is StackTag => typeof t === "string" && (STACK_TAGS as string[]).includes(t);

export const stackListing = (s: StackPreset): StackListing => ({
  id: s.id, label: s.label, kind: s.kind, tags: [...s.tags],
  preview: { mode: s.preview.mode, ...(s.preview.via ? { via: s.preview.via } : {}), note: s.preview.note },
  singleFile: !!s.singleFile,
});

/** Every preset, or only those carrying `tag`, in catalogue order. */
export function listStacks(tag?: StackTag): StackListing[] {
  return STACKS.filter((s) => !tag || s.tags.includes(tag)).map(stackListing);
}

/** The preset with exactly this id (case and surrounding spaces ignored), or undefined. Unlike stackById it never falls back. */
export function findStack(id: string): StackPreset | undefined {
  const k = id.trim().toLowerCase();
  return k ? STACKS.find((s) => s.id.toLowerCase() === k) : undefined;
}

const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, "");
const words = (s: string) => s.toLowerCase().split(/[^a-z0-9]+/).filter((w) => w.length >= 2);
function distance(a: string, b: string): number {
  let prev = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    for (let j = 1; j <= b.length; j++) cur[j] = Math.min(prev[j]! + 1, cur[j - 1]! + 1, prev[j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1));
    prev = cur;
  }
  return prev[b.length]!;
}
const similarity = (a: string, b: string) => (a && b ? 1 - distance(a, b) / Math.max(a.length, b.length) : 0);

/** Presets whose id or label is close to `query`, best first (typos, other spellings, a framework named in the label). */
export function closeStacks(query: string, n = 5): StackPreset[] {
  const q = norm(query).slice(0, 64); if (!q) return [];
  const qw = words(query).slice(0, 8);
  return STACKS.map((s, i) => {
    const id = norm(s.id); const label = norm(s.label); const lw = new Set([...words(s.label), ...words(s.id)]);
    let score = Math.max(similarity(q, id), similarity(q, label) * 0.9);
    if (q.length >= 3 && (id.startsWith(q) || label.startsWith(q))) score = Math.max(score, 0.9);
    else if (q.length >= 3 && (id.includes(q) || label.includes(q) || (id.length >= 3 && q.includes(id)))) score = Math.max(score, 0.8);
    const hit = qw.filter((w) => lw.has(w)).length;
    if (hit) score = Math.max(score, 0.5 + (0.3 * hit) / qw.length);
    return { s, i, score };
  }).filter((x) => x.score >= 0.5).sort((a, b) => b.score - a.score || a.i - b.i).slice(0, n).map((x) => x.s);
}

const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

/** An actionable error for an unknown stack id: the closest ids, and how to see them all. */
export function unknownStackMessage(query: string): string {
  const close = closeStacks(query);
  const all = `Call list_stacks for all ${STACKS.length} stack ids (it filters by tag: ${STACK_TAGS.join(", ")}).`;
  const head = `Unknown stack “${clip(query.trim(), 60)}”.`;
  return close.length ? `${head} Did you mean: ${close.map((s) => `${s.id} (${s.label})`).join("; ")}? ${all}` : `${head} No stack id is close to it. ${all}`;
}

/** The generation guide (core stackGuide) plus the scaffold facts an implementer needs: required files, commands, reference repos. */
export function stackReference(s: StackPreset): string {
  const lines = [stackGuide(s)];
  if (s.files.length) lines.push(`Scaffold must contain: ${s.files.join(", ")}`);
  const cmds = [s.install && `install \`${s.install}\``, s.build && `build \`${s.build}\``, s.test && `test \`${s.test}\``].filter(Boolean);
  if (cmds.length) lines.push(`Commands: ${cmds.join(" · ")}`);
  lines.push(`Kind: ${s.kind} · tags: ${s.tags.join(", ")} · preview: ${s.preview.mode}`);
  if (s.packs?.length) lines.push(`Framework reference repositories (for a reference pack): ${s.packs.join(", ")}`);
  return lines.join("\n");
}
