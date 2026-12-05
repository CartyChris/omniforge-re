/**
 * At-a-glance insights for one investigation: plain, serialisable numbers derived only from what the
 * investigation already holds (no network, no AI). Used by the web "Insights" tab and the readiness badge.
 */
import { EVIDENCE_KINDS, type EvidenceKind, type Finding, type Investigation } from "../schema.js";

export const FINDING_SEVERITIES = ["high", "medium", "low", "info"] as const satisfies readonly Finding["severity"][];
export const FINDING_AREAS = ["security", "performance", "accessibility", "seo", "architecture", "quality"] as const satisfies readonly Finding["area"][];

export interface ReadinessReason {
  id: "coverage" | "specs" | "source" | "endpoints" | "content";
  label: string;
  /** Points earned, 0..max (rounded to one decimal). */
  points: number;
  max: number;
  detail: string;
}

export interface InvestigationInsights {
  coverage: { score: number; done: number; partial: number; skipped: number; unavailable: number; total: number };
  findings: { total: number; bySeverity: Record<Finding["severity"], number>; matrix: { area: Finding["area"]; counts: Record<Finding["severity"], number>; total: number }[] };
  technologies: { category: string; items: { name: string; confidence: number; version?: string }[]; avgConfidence: number }[];
  depth: { depth: number; count: number }[];
  endpoints: { total: number; methods: { method: string; count: number }[]; kinds: { kind: string; count: number }[] };
  evidence: { total: number; byKind: { kind: EvidenceKind; count: number }[] };
  heaviestAssets: { url: string; kind: string; bytes: number }[];
  readiness: { score: number; reasons: ReadinessReason[] };
}

const r1 = (n: number) => Math.round(n * 10) / 10;
const clamp01 = (n: number) => (Number.isFinite(n) ? Math.min(1, Math.max(0, n)) : 0);

/** A feature "has a spec" when its behaviour spec states a purpose and at least one input, output or state. */
export const featureHasSpec = (f: Investigation["features"][number]) =>
  !!f.spec?.purpose?.trim() && ((f.spec.inputs?.length ?? 0) + (f.spec.outputs?.length ?? 0) + (f.spec.states?.length ?? 0)) > 0;

/**
 * Rebuild readiness, 0–100 — how much of what a faithful rebuild needs is already in hand.
 *
 *   readiness = 30 · coverage score            (checks done + ½·partial ÷ applicable, from the investigation)
 *             + 25 · features with a behaviour spec ÷ features   (0 when no features were found)
 *             + 20 · recovered source files ÷ source files        (exact originals, e.g. sourcemap sourcesContent / uploaded code)
 *             + 15 · min(1, endpoints ÷ 5)                        (API surface discovered)
 *             + 10 · min(1, (pages + files) ÷ 10)                 (content captured to reproduce)
 *
 * Rounded to an integer. Every term is reported as a reason with its earned/max points.
 */
export function rebuildReadiness(inv: Pick<Investigation, "coverage" | "features" | "files" | "endpoints" | "pages">): { score: number; reasons: ReadinessReason[] } {
  const cov = clamp01(inv.coverage?.score ?? 0);
  const feats = inv.features ?? [];
  const specced = feats.filter(featureHasSpec).length;
  const files = inv.files ?? [];
  const recovered = files.filter((f) => f.provenance === "recovered" || f.provenance === "user").length;
  const eps = inv.endpoints?.length ?? 0;
  const content = (inv.pages?.length ?? 0) + files.length;
  const reasons: ReadinessReason[] = [
    { id: "coverage", label: "Analysis coverage", max: 30, points: r1(30 * cov), detail: `${Math.round(cov * 100)}% of applicable checks completed` },
    { id: "specs", label: "Features with behaviour specs", max: 25, points: r1(feats.length ? (25 * specced) / feats.length : 0), detail: feats.length ? `${specced} of ${feats.length} features have a spec` : "No features identified yet" },
    { id: "source", label: "Recovered original source", max: 20, points: r1(files.length ? (20 * recovered) / files.length : 0), detail: files.length ? `${recovered} of ${files.length} files are exact originals` : "No source files recovered" },
    { id: "endpoints", label: "API endpoints found", max: 15, points: r1(15 * clamp01(eps / 5)), detail: eps ? `${eps} endpoint${eps === 1 ? "" : "s"} discovered (5+ earns full points)` : "No API endpoints discovered" },
    { id: "content", label: "Content captured", max: 10, points: r1(10 * clamp01(content / 10)), detail: `${inv.pages?.length ?? 0} pages and ${files.length} files captured (10+ earns full points)` },
  ];
  const score = Math.max(0, Math.min(100, Math.round(reasons.reduce((s, r) => s + r.points, 0))));
  return { score, reasons };
}

export function investigationInsights(inv: Investigation): InvestigationInsights {
  const checks = inv.coverage?.checks ?? [];
  const cnt = (s: string) => checks.filter((c) => c.status === s).length;

  const zero = () => ({ high: 0, medium: 0, low: 0, info: 0 }) as Record<Finding["severity"], number>;
  const bySeverity = zero();
  const byArea = new Map<Finding["area"], Record<Finding["severity"], number>>(FINDING_AREAS.map((a) => [a, zero()]));
  for (const f of inv.findings ?? []) {
    if (!(f.severity in bySeverity)) continue;
    bySeverity[f.severity]++;
    if (!byArea.has(f.area)) byArea.set(f.area, zero());
    byArea.get(f.area)![f.severity]++;
  }
  const matrix = [...byArea].map(([area, counts]) => ({ area, counts, total: Object.values(counts).reduce((a, b) => a + b, 0) }));

  const cats = new Map<string, { name: string; confidence: number; version?: string }[]>();
  for (const t of inv.technologies ?? []) {
    const c = t.category || "Other";
    if (!cats.has(c)) cats.set(c, []);
    cats.get(c)!.push({ name: t.name, confidence: clamp01(t.confidence), ...(t.version ? { version: t.version } : {}) });
  }
  const technologies = [...cats].map(([category, items]) => ({ category, items: items.sort((a, b) => b.confidence - a.confidence || a.name.localeCompare(b.name)), avgConfidence: items.reduce((s, i) => s + i.confidence, 0) / items.length }))
    .sort((a, b) => b.items.length - a.items.length || a.category.localeCompare(b.category));

  const pages = inv.pages ?? [];
  const maxDepth = pages.reduce((m, p) => Math.max(m, p.depth | 0), -1);
  const depth = Array.from({ length: maxDepth + 1 }, (_, d) => ({ depth: d, count: pages.filter((p) => (p.depth | 0) === d).length }));

  const tally = (xs: string[]) => { const m = new Map<string, number>(); for (const x of xs) m.set(x, (m.get(x) ?? 0) + 1); return [...m].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])); };
  const eps = inv.endpoints ?? [];
  const endpoints = {
    total: eps.length,
    methods: tally(eps.map((e) => (e.method || "ANY").toUpperCase())).map(([method, count]) => ({ method, count })),
    kinds: tally(eps.map((e) => e.kind || "unknown")).map(([kind, count]) => ({ kind, count })),
  };

  const ev = inv.evidence ?? [];
  const evidence = { total: ev.length, byKind: EVIDENCE_KINDS.map((kind) => ({ kind, count: ev.filter((e) => e.kind === kind).length })) };

  const heaviestAssets = (inv.assets ?? []).filter((a) => typeof a.bytes === "number" && a.bytes > 0)
    .sort((a, b) => b.bytes! - a.bytes! || a.url.localeCompare(b.url)).slice(0, 10).map((a) => ({ url: a.url, kind: a.kind, bytes: a.bytes! }));

  return {
    coverage: { score: clamp01(inv.coverage?.score ?? 0), done: cnt("done"), partial: cnt("partial"), skipped: cnt("skipped"), unavailable: cnt("unavailable"), total: checks.length },
    findings: { total: (inv.findings ?? []).length, bySeverity, matrix },
    technologies,
    depth,
    endpoints,
    evidence,
    heaviestAssets,
    readiness: rebuildReadiness(inv),
  };
}
