/**
 * Remake: re-create any analysed app/game/site in the stack the user picks. This is a thin layer over the existing rebuild
 * planner (buildRebuildPlan): fidelity maps onto REBUILD_MODES, the stack guide and framework-pack passages are added
 * as grounding, and the files that informed the build are cited.
 */
import type { AgentTask, Feature, Investigation } from "../schema.js";
import { DEFAULT_CRAWL } from "../schema.js";
import { buildRebuildPlan, stackById, stackGuide, type RebuildMode } from "../ai/plans.js";
import { packContext, type FrameworkPack, type PackCite } from "./packs.js";
import { uid } from "../util/index.js";

export type Fidelity = "pixel" | "functional" | "modernised" | "enhanced";
export const FIDELITIES: { id: Fidelity; label: string; blurb: string; mode: RebuildMode }[] = [
  { id: "pixel", label: "Pixel-close visual", blurb: "Match layout, colours, type and motion as closely as the evidence allows", mode: "visual" },
  { id: "functional", label: "Functional clone", blurb: "Every observed behaviour, simplest correct implementation", mode: "functional" },
  { id: "modernised", label: "Modernised", blurb: "Same behaviour, cleaner modern code and accessibility", mode: "modernized" },
  { id: "enhanced", label: "Enhanced", blurb: "Everything observed, plus the improvements you ask for", mode: "enhanced" },
];
export const fidelityMode = (f: Fidelity): RebuildMode => FIDELITIES.find((x) => x.id === f)?.mode ?? "functional";

export interface RemakeOptions {
  inv: Investigation;
  stackId: string;
  fidelity: Fidelity;
  /** features to keep (default: all) */
  featureIds?: string[];
  improvements?: string;
  note?: string;
  packs?: FrameworkPack[];
  /** characters of pack passages per task (default 12 000) */
  packBudget?: number;
  /** extra brief for the build (e.g. singleFileBrief: chosen languages/frameworks, examples, references); travels with the references */
  brief?: string;
}

export interface RemakePlan { tasks: AgentTask[]; mode: RebuildMode; cites: PackCite[]; references: string; query: string }

/** The retrieval query for pack passages: what is being built, with what, and which features. */
export function remakeQuery(o: Pick<RemakeOptions, "inv" | "stackId" | "featureIds" | "note">): string {
  const s = stackById(o.stackId);
  const feats = (o.featureIds?.length ? o.inv.features.filter((f) => o.featureIds!.includes(f.id)) : o.inv.features).slice(0, 12);
  return [s.label, s.hint, s.idioms?.join(" ") ?? "", feats.map((f) => `${f.name} ${f.category} ${f.description}`).join(" "), o.note ?? ""].join(" ");
}

export function buildRemakePlan(o: RemakeOptions): RemakePlan {
  const mode = fidelityMode(o.fidelity);
  const all = o.featureIds && o.inv.features.length && o.featureIds.length >= o.inv.features.length;
  const featureIds = o.featureIds && !all ? o.featureIds : undefined;
  if (o.featureIds && !o.featureIds.length && o.inv.features.length) throw new Error("Keep at least one feature.");
  const query = remakeQuery({ ...o, featureIds });
  const ctx = packContext(o.packs ?? [], query, { budget: o.packBudget ?? 12_000 });
  const stack = stackById(o.stackId);
  const tasks = buildRebuildPlan({ inv: o.inv, mode, stackId: o.stackId, stackNote: [o.note, o.fidelity === "pixel" ? "Pixel-close: reproduce spacing, colours, typography and copy exactly where the analysis shows them." : ""].filter(Boolean).join(" ") || undefined, featureIds, improvements: mode === "enhanced" ? o.improvements : undefined, references: [o.brief, ctx.text].filter(Boolean).join("\n\n") || undefined });
  // the stack guide always reaches the scaffold (buildRebuildPlan adds it only for presets that carry layout hints)
  const scaffold = tasks[1];
  if (scaffold && !scaffold.inputs.some((i) => i.includes("STACK GUIDE"))) scaffold.inputs = [...scaffold.inputs, stackGuide(stack)];
  return { tasks, mode, cites: ctx.cites, references: ctx.text, query };
}

/* ---------------- screenshot → investigation ---------------- */

export interface ScreenshotSpec { title?: string; summary?: string; layout?: string; components?: string[]; colors?: string[]; fonts?: string[]; texts?: string[]; features?: { name: string; description: string }[] }

/** The vision prompt: ask for a structured description of a UI screenshot (JSON). */
export const SCREENSHOT_PROMPT = `Describe this user-interface screenshot so a developer can rebuild it without seeing it. Reply with JSON only:
{"title": string, "summary": string, "layout": "regions top to bottom, left to right, with sizes and alignment", "components": [string], "colors": ["#hex"], "fonts": [string], "texts": ["every visible text, verbatim"], "features": [{"name": string, "description": "what it does / how it behaves"}]}
Describe only what is visible; mark guesses about behaviour with "(inferred)".`;

/** Tolerant parse of the model's reply: JSON (optionally fenced) → spec; anything else → a free-text summary. */
export function parseScreenshotSpec(reply: string): ScreenshotSpec {
  const m = /```(?:json)?\s*([\s\S]*?)```/.exec(reply)?.[1] ?? reply.slice(reply.indexOf("{"), reply.lastIndexOf("}") + 1);
  try {
    const j = JSON.parse(m) as Record<string, unknown>;
    const arr = (v: unknown) => (Array.isArray(v) ? v.filter((x) => typeof x === "string").map((x) => String(x).slice(0, 400)).slice(0, 80) : []);
    const feats = Array.isArray(j.features) ? (j.features as Record<string, unknown>[]).filter((f) => f && typeof f.name === "string").map((f) => ({ name: String(f.name).slice(0, 80), description: String(f.description ?? "").slice(0, 600) })).slice(0, 12) : [];
    return { title: typeof j.title === "string" ? j.title.slice(0, 120) : undefined, summary: typeof j.summary === "string" ? j.summary.slice(0, 2_000) : undefined, layout: typeof j.layout === "string" ? j.layout.slice(0, 3_000) : undefined, components: arr(j.components), colors: arr(j.colors).filter((c) => /^#[0-9a-f]{3,8}$/i.test(c) || /^rgb/i.test(c)), fonts: arr(j.fonts), texts: arr(j.texts), features: feats };
  } catch { return { summary: reply.trim().slice(0, 6_000), features: [] }; }
}

const spec = (purpose: string) => ({ purpose, inputs: [], outputs: [], states: [], transitions: [], dependencies: [], errorStates: [], accessibility: [], hypotheses: ["Behaviour inferred from a screenshot description"] });

/** A minimal investigation built from a screenshot description, so the normal rebuild planner can use it. Clearly labelled as inferred. */
export function investigationFromScreenshot(o: { name: string; imageName: string; spec: ScreenshotSpec; model: string; now?: string }): Investigation {
  const at = o.now ?? new Date().toISOString();
  const evId = uid("ev");
  const s = o.spec;
  const text = [s.summary && `Summary: ${s.summary}`, s.layout && `Layout: ${s.layout}`, s.components?.length && `Components: ${s.components.join("; ")}`, s.texts?.length && `Visible text:\n${s.texts.map((t) => `- ${t}`).join("\n")}`].filter(Boolean).join("\n\n");
  const feats: Feature[] = (s.features?.length ? s.features : [{ name: s.title ?? "Screen", description: s.summary ?? "The screen shown in the screenshot" }]).map((f) => ({ id: uid("ft"), name: f.name, category: "ui", description: f.description, pages: [], files: [], evidence: [evId], confidence: 0.4, provenance: "inferred", spec: spec(f.description) }));
  return {
    id: uid("inv"), name: o.name, targets: [{ id: uid("tg"), kind: "image", value: o.imageName, addedAt: at }], config: { ...DEFAULT_CRAWL, mode: "single", fetchAssets: false }, status: "done", startedAt: at, finishedAt: at, progress: 1,
    pages: [{ id: uid("pg"), url: `screenshot:${o.imageName}`, status: 200, title: s.title ?? o.name, depth: 0, contentType: "image", bytes: 0, hash: "", ms: 0, discoveredVia: "manual", links: [], scripts: [], styles: [], images: [], forms: [], headings: [], landmarks: [], meta: {}, interactive: { buttons: 0, inputs: 0, dialogs: 0, links: 0 }, a11y: { imagesWithoutAlt: 0, inputsWithoutLabel: 0, hasLang: false, hasMain: false }, text }],
    assets: [], technologies: [], files: [], dependencies: [], endpoints: [], features: feats, findings: [],
    evidence: [{ id: evId, kind: "inferred", method: "vision-model", source: `screenshot:${o.imageName}`, timestamp: at, confidence: 0.4, summary: `UI described from a screenshot by ${o.model}`, snippet: text.slice(0, 600) }],
    graph: { nodes: [], edges: [] }, coverage: { score: 0, checks: [] },
    designTokens: { variables: {}, colors: (s.colors ?? []).map((value) => ({ value, count: 1 })), fonts: (s.fonts ?? []).map((value) => ({ value, count: 1 })) },
    limitations: [`Built from a single screenshot described by ${o.model}: layout and copy are as described by the model; behaviour is inferred, not observed.`], questions: [], log: [], summary: s.summary,
  } as Investigation;
}
