/**
 * Remake: re-create any analysed app/game/site in the stack the user picks. This is a thin layer over the existing rebuild
 * planner (buildRebuildPlan): fidelity maps onto REBUILD_MODES, the stack guide and framework-pack passages are added
 * as grounding, and the files that informed the build are cited.
 */
import type { AgentTask, Evidence, Feature, Investigation, Page } from "../schema.js";
import { DEFAULT_CRAWL } from "../schema.js";
import { buildRebuildPlan, stackById, stackGuide, type RebuildMode } from "../ai/plans.js";
import { packContext, type FrameworkPack, type PackCite } from "./packs.js";
import { uid } from "../util/index.js";
import { redactForStorage } from "../util/redact.js";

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

/** Screens can show passwords, keys and tokens, and the model copies what it sees: no such value is kept. */
function safeSpec(s: ScreenshotSpec): ScreenshotSpec {
  const t = (v: string) => redactForStorage("screenshot.md", v).text, all = (v?: string[]) => v?.map(t);
  return { ...s, title: s.title && t(s.title), summary: s.summary && t(s.summary), layout: s.layout && t(s.layout), components: all(s.components), texts: all(s.texts), features: s.features?.map((f) => ({ name: t(f.name), description: t(f.description) })) };
}
const screenText = (s: ScreenshotSpec) => [s.summary && `Summary: ${s.summary}`, s.layout && `Layout: ${s.layout}`, s.components?.length && `Components: ${s.components.join("; ")}`, s.texts?.length && `Visible text:\n${s.texts.map((t) => `- ${t}`).join("\n")}`].filter(Boolean).join("\n\n");
const screenPage = (url: string, title: string, text: string): Page => ({ id: uid("pg"), url, status: 200, title, depth: 0, contentType: "image", bytes: 0, hash: "", ms: 0, discoveredVia: "manual", links: [], scripts: [], styles: [], images: [], forms: [], headings: [], landmarks: [], meta: {}, interactive: { buttons: 0, inputs: 0, dialogs: 0, links: 0 }, a11y: { imagesWithoutAlt: 0, inputsWithoutLabel: 0, hasLang: false, hasMain: false }, text });
/** What the screen does, as the model listed it; a screen without a list is one feature itself. */
const screenFeatures = (s: ScreenshotSpec) => (s.features?.length ? s.features : [{ name: s.title ?? "Screen", description: s.summary ?? "The screen shown in the screenshot" }]);

/** A minimal investigation built from a screenshot description, so the normal rebuild planner can use it. Clearly labelled as inferred. */
export function investigationFromScreenshot(o: { name: string; imageName: string; spec: ScreenshotSpec; model: string; now?: string }): Investigation {
  const at = o.now ?? new Date().toISOString();
  const evId = uid("ev");
  const s = safeSpec(o.spec);
  const text = screenText(s);
  const feats: Feature[] = screenFeatures(s).map((f) => ({ id: uid("ft"), name: f.name, category: "ui", description: f.description, pages: [], files: [], evidence: [evId], confidence: 0.4, provenance: "inferred", spec: spec(f.description) }));
  return {
    id: uid("inv"), name: o.name, targets: [{ id: uid("tg"), kind: "image", value: o.imageName, addedAt: at }], config: { ...DEFAULT_CRAWL, mode: "single", fetchAssets: false }, status: "done", startedAt: at, finishedAt: at, progress: 1,
    pages: [screenPage(`screenshot:${o.imageName}`, s.title ?? o.name, text)],
    assets: [], technologies: [], files: [], dependencies: [], endpoints: [], features: feats, findings: [],
    evidence: [{ id: evId, kind: "inferred", method: "vision-model", source: `screenshot:${o.imageName}`, timestamp: at, confidence: 0.4, summary: `UI described from a screenshot by ${o.model}`, snippet: text.slice(0, 600) }],
    graph: { nodes: [], edges: [] }, coverage: { score: 0, checks: [] },
    designTokens: { variables: {}, colors: (s.colors ?? []).map((value) => ({ value, count: 1 })), fonts: (s.fonts ?? []).map((value) => ({ value, count: 1 })) },
    limitations: [`Built from a single screenshot described by ${o.model}: layout and copy are as described by the model; behaviour is inferred, not observed.`], questions: [], log: [], summary: s.summary,
  } as Investigation;
}

/* ---------------- several screenshots → one investigation ---------------- */

/** The colours that cover most of a picture (RGBA bytes), without a model. Transparent pixels do not count. */
export function dominantColors(rgba: ArrayLike<number>, max = 8): { value: string; share: number }[] {
  const n = new Uint32Array(4_096), sum = new Float64Array(4_096 * 3); let total = 0;
  for (let i = 0; i + 3 < rgba.length; i += 4) {
    if (rgba[i + 3]! < 128) continue;
    const r = rgba[i]!, g = rgba[i + 1]!, b = rgba[i + 2]!, k = ((r >> 4) << 8) | ((g >> 4) << 4) | (b >> 4);
    n[k]!++; sum[k * 3]! += r; sum[k * 3 + 1]! += g; sum[k * 3 + 2]! += b; total++;
  }
  const out: { rgb: number[]; count: number }[] = [];
  for (const k of [...n.keys()].filter((k) => n[k]).sort((a, b) => n[b]! - n[a]!)) {
    const rgb = [0, 1, 2].map((c) => sum[k * 3 + c]! / n[k]!), near = out.find((o) => Math.hypot(...o.rgb.map((v, c) => v - rgb[c]!)) < 28); // shades of one colour: gradients, shadows, smoothed text
    if (near) near.count += n[k]!; else if (out.length < 64) out.push({ rgb, count: n[k]! });
  }
  return out.sort((a, b) => b.count - a.count).filter((o) => o.count / total >= 0.005).slice(0, max).map((o) => ({ value: `#${o.rgb.map((v) => Math.round(v).toString(16).padStart(2, "0")).join("")}`, share: Math.round((o.count / total) * 1000) / 1000 }));
}

export interface ScreenInput {
  imageName: string;
  /** What a vision model said; absent when none was connected or it failed. */
  spec?: ScreenshotSpec; model?: string;
  /** Measured on the device. */
  width?: number; height?: number; colors?: { value: string; share: number }[];
  /** Why the picture could not be opened or described. */
  error?: string;
}

const norm = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
const GENERIC = /\b(?:screen|page|view|window|dialog|modal|tab|panel)\b/g;
/** The names a screen could go by: its title, and the parts of "App – Settings". */
const titleKeys = (s?: ScreenshotSpec) => [...new Set([s?.title ?? "", ...(s?.title ?? "").split(/\s[-–—|:•·]\s|:\s/)].map((t) => norm(t).replace(GENERIC, "").replace(/\s+/g, " ").trim()).filter((t) => t.length >= 3))];
/** Short texts on a screen that could be buttons, tabs or links; a model writes them plain or as `Button "Save"`. */
function screenLabels(s: ScreenshotSpec): Map<string, string> {
  const out = new Map<string, string>();
  const add = (t: string) => { const k = norm(t); if (k.length >= 3 && t.length <= 40 && !out.has(k)) out.set(k, t.trim()); };
  for (const t of [...(s.texts ?? []), ...(s.components ?? [])]) { add(t); for (const q of t.matchAll(/["“'‘]([^"”'’]{3,40})["”'’]/g)) add(q[1]!); }
  return out;
}

/**
 * Screenshots of one product as ONE investigation: a page per screen, features and components merged by name, one palette,
 * and possible ways between screens where a label on one is the title of another. What a model said is `inferred`; only
 * the size and the colours are measured.
 */
export function investigationFromScreenshots(o: { name: string; screens: ScreenInput[]; now?: string }): Investigation {
  const at = o.now ?? new Date().toISOString(), evidence: Evidence[] = [], names = new Map<string, number>();
  const ev = (e: Omit<Evidence, "id" | "timestamp">) => { const id = uid("ev"); evidence.push({ id, timestamp: at, ...e }); return id; };
  const screens = o.screens.map((s) => {
    const seen = (names.get(s.imageName) ?? 0) + 1; names.set(s.imageName, seen);
    const imageName = seen > 1 ? `${s.imageName} (${seen})` : s.imageName, source = `screenshot:${imageName}`, spec = s.spec && safeSpec(s.spec), size = s.width && s.height ? `${s.width} × ${s.height} pixels` : "", ids: string[] = [];
    if (size) ids.push(ev({ kind: "observed", method: "image-pixels", source, confidence: 1, summary: `${imageName}: ${size}${s.colors?.length ? `; most of it is ${s.colors.slice(0, 5).map((c) => `${c.value} (${Math.round(c.share * 100)}%)`).join(", ")}` : ""}` }));
    const text = spec ? screenText(spec) : "";
    if (spec) ids.unshift(ev({ kind: "inferred", method: "vision-model", source, confidence: 0.4, summary: `${spec.title ? `“${spec.title}”` : imageName} described from a screenshot by ${s.model ?? "a vision model"}`, snippet: text.slice(0, 600) }));
    return { ...s, imageName, source, spec, ids, page: screenPage(source, spec?.title ?? imageName, [text, size && `Picture size: ${size}`].filter(Boolean).join("\n\n")) };
  });
  const described = screens.filter((s) => s.spec), models = [...new Set(described.map((s) => s.model ?? "a vision model"))].join(", ");

  // features and components with the same name on several screens are one
  const features = new Map<string, Feature>(), components: NonNullable<Investigation["components"]> = [];
  for (const s of described) {
    for (const f of screenFeatures(s.spec!)) {
      const k = norm(f.name) || f.name, have = features.get(k);
      if (!have) { features.set(k, { id: uid("ft"), name: f.name, category: "ui", description: f.description, pages: [s.page.id], files: [], evidence: [s.ids[0]!], confidence: 0.4, provenance: "inferred", spec: spec(f.description) }); continue; }
      if (!have.pages.includes(s.page.id)) { have.pages.push(s.page.id); have.evidence.push(s.ids[0]!); }
      if (f.description && !have.description.includes(f.description) && have.description.length < 1_200) have.description += ` On ${s.imageName}: ${f.description}`;
    }
    for (const c of new Set(s.spec!.components ?? [])) components.push({ name: c, source: s.source, provenance: "inferred" });
  }

  // a label that is exactly the title of one other screen probably leads there; a title shared by screens (the app's name) says nothing
  const byKey = new Map<string, number[]>(), graph: Investigation["graph"] = { nodes: screens.map((s) => ({ id: s.page.id, type: "page" as const, label: s.page.title, data: { url: s.source } })), edges: [] }, flows: string[] = [], flowIds: string[] = [];
  screens.forEach((s, i) => { for (const k of titleKeys(s.spec)) byKey.set(k, [...(byKey.get(k) ?? []), i]); });
  screens.forEach((s, i) => {
    if (!s.spec) return;
    for (const [k, label] of screenLabels(s.spec)) {
      const to = byKey.get(k); if (to?.length !== 1 || to[0] === i || flows.length >= 200) continue;
      const t = screens[to[0]!]!; if (s.page.links.includes(t.source)) continue;
      s.page.links.push(t.source); graph.edges.push({ id: `links:${s.page.id}:${t.page.id}`, source: s.page.id, target: t.page.id, type: "links" });
      const line = `“${label}” on ${s.imageName} probably opens ${t.imageName}`; flows.push(line);
      flowIds.push(ev({ kind: "inferred", method: "label-match", source: s.source, confidence: 0.3, summary: `${line}: the label is that screen's title`, related: [s.page.id, t.page.id] }));
    }
  });
  if (flows.length) features.set("\0flows", { id: uid("ft"), name: "Moving between screens", category: "ui", description: `${flows.length} possible way(s) between the screens, from labels that match titles`, pages: screens.filter((s) => s.page.links.length).map((s) => s.page.id), files: [], evidence: flowIds.slice(0, 20), confidence: 0.3, provenance: "inferred", spec: { ...spec("Go from one screen to another."), transitions: flows, hypotheses: ["Inferred from labels that match the titles of other screens; nothing was pressed"] } });
  const all = [...features.values()];
  for (const f of all) { graph.nodes.push({ id: f.id, type: "feature", label: f.name, data: { category: f.category, confidence: f.confidence } }); for (const p of f.pages.slice(0, 12)) graph.edges.push({ id: `implements:${f.id}:${p}`, source: f.id, target: p, type: "implements" }); }

  // one palette: on how many screens a colour or font shows up; measured colours first
  const tally = (lists: (string[] | undefined)[]) => { const m = new Map<string, number>(); for (const l of lists) for (const v of new Set((l ?? []).map((x) => (x[0] === "#" ? x.toLowerCase() : x)))) m.set(v, (m.get(v) ?? 0) + 1); return [...m].map(([value, count]) => ({ value, count })).sort((a, b) => b.count - a.count); };
  const measured = tally(screens.map((s) => s.colors?.map((c) => c.value))), told = tally(screens.map((s) => s.spec?.colors)).filter((c) => !measured.some((m) => m.value === c.value));
  const n = screens.length, opened = screens.filter((s) => s.width), failed = screens.filter((s) => s.error), checks: Investigation["coverage"]["checks"] = [
    { id: "measured", label: "Size and colours measured", status: opened.length === n ? "done" : opened.length ? "partial" : "unavailable", detail: `${opened.length} of ${n} picture(s), on this device` },
    { id: "described", label: "Screens described by a vision model", status: described.length === n ? "done" : described.length ? "partial" : "skipped", detail: described.length ? `${described.length} of ${n} by ${models}` : "No vision model was used, so text, layout and features were not read" },
    { id: "runtime", label: "Runtime behaviour observed", status: "skipped", detail: "Pictures do not show what happens on a click" },
  ];
  const score = checks.reduce((x, c) => x + (c.status === "done" ? 1 : c.status === "partial" ? 0.5 : 0), 0) / checks.length;
  return {
    id: uid("inv"), name: o.name, targets: screens.map((s) => ({ id: uid("tg"), kind: "image" as const, value: s.imageName, addedAt: at })), config: { ...DEFAULT_CRAWL, mode: "single", fetchAssets: false }, status: "done", startedAt: at, finishedAt: at, progress: 1,
    pages: screens.map((s) => s.page), assets: [], technologies: [], files: [], dependencies: [], endpoints: [], features: all, findings: [], evidence, graph, coverage: { score: Math.round(score * 100) / 100, checks }, components,
    designTokens: { variables: {}, colors: [...measured, ...told], fonts: tally(screens.map((s) => s.spec?.fonts)) },
    limitations: [
      described.length ? `${described.length} screenshot(s) described by ${models}: layout, copy and features are as the model described them; behaviour is inferred, not observed.` : "Only the size and the main colours of the pictures were read. Their text, layout and features were not: that needs a vision model.",
      ...failed.map((s) => `${s.imageName}: ${s.error}`), ...(flows.length ? ["The ways between screens are guesses from matching labels."] : []),
    ],
    questions: [], log: [{ t: at, level: "info", msg: `${n} screenshot(s): ${described.length} described, ${opened.length} measured` }],
    summary: described.length ? described.map((s) => `${s.spec!.title ?? s.imageName}: ${s.spec!.summary ?? ""}`.trim()).join("\n").slice(0, 4_000) : undefined,
  };
}
