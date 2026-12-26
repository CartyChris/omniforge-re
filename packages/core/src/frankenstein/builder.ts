/**
 * Frankenstein builder: take features from many sources (analysed sites and repos, connected devices, folders of code such as Craft
 * results, and the user's own spec), check where each could run, find clashes, and produce a transplant plan, a schematic and a
 * blueprint for a new app that combines them. Everything here is deterministic and evidence-based: each need says why it was
 * inferred, each verdict cites the support table (capabilities.ts), and nothing is invented about a source it did not see.
 */
import type { Investigation } from "../schema";
import type { SensedDevice } from "../hardware/devices/types";
import { CAPABILITIES, TARGETS, capability, needKey, needsFromText, supportFor, worst, type CapabilityId, type Need, type Support, type TargetId } from "./capabilities";

export type PartKind = "feature" | "device" | "module" | "requirement";
export interface PartSource { type: "investigation" | "device" | "files" | "spec"; id: string; label: string }
export interface FusionPart {
  id: string; name: string; kind: PartKind; category: string; description: string;
  source: PartSource; needs: Need[];
  /** UI framework or runtime this part is written for, when known (used to spot clashes) */
  frameworks: string[];
  evidence: string[]; confidence: number;
  /** acceptance checks carried over from the source (a feature's behaviour spec, or the user's must-have) */
  checks: string[];
}

const UI_FRAMEWORKS = ["React", "Vue", "Angular", "Svelte", "Preact", "Solid", "jQuery", "Ember", "Lit", "Qwik", "Alpine.js", "htmx"];
const norm = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim(); // any script: "日本語" must not become an empty name
const pid = (src: string, s: string) => `${src}:${norm(s).replace(/ /g, "-").slice(0, 60)}`;
const uniqNeeds = (ns: Need[]) => { const m = new Map<string, Need>(); for (const n of ns) if (!m.has(needKey(n))) m.set(needKey(n), n); return [...m.values()]; };

/* ---------------- sources → parts ---------------- */

/** Features of an analysed site or repo. Each needs a screen UI (they were seen in a page), plus whatever its text, the site's endpoints and its stack imply. */
export function partsFromInvestigation(inv: Investigation): FusionPart[] {
  const src: PartSource = { type: "investigation", id: inv.id, label: inv.name };
  const fw = inv.technologies.filter((t) => UI_FRAMEWORKS.some((f) => norm(f) === norm(t.name))).map((t) => t.name);
  const stackText = inv.technologies.map((t) => `${t.name} ${t.category}`).join(" ");
  const siteNeeds: Need[] = [];
  if (inv.endpoints.some((e) => e.kind === "websocket" || e.kind === "sse")) siteNeeds.push({ anyOf: ["websocket"], why: "the site opens a live connection" });
  return inv.features.map((f) => {
    const text = [f.name, f.category, f.description, f.spec.purpose, ...f.spec.inputs, ...f.spec.outputs, ...f.spec.dependencies].join(" \n ");
    const endpointsHere = inv.endpoints.filter((e) => f.pages.includes(e.foundIn) || f.files.includes(e.foundIn));
    const needs: Need[] = [{ anyOf: ["dom-ui"], why: "seen as page UI" }, ...needsFromText(text), ...(endpointsHere.length ? [{ anyOf: ["http-api"] as CapabilityId[], why: `calls ${endpointsHere.length} endpoint(s) seen in its pages` }] : []), ...siteNeeds];
    if (/three|babylon|webgl/i.test(stackText) && /3d|canvas|scene|viewer|model/i.test(text)) needs.push({ anyOf: ["webgl"], why: "built with a 3D library on this site" });
    return {
      id: pid(`inv-${inv.id}`, f.id || f.name), name: f.name, kind: "feature", category: f.category || "feature", description: f.description || f.spec.purpose,
      source: src, needs: uniqNeeds(needs), frameworks: fw, evidence: [...f.evidence.slice(0, 5), ...f.pages.slice(0, 3)], confidence: f.confidence,
      checks: [...f.spec.outputs.map((o) => `produces: ${o}`), ...f.spec.errorStates.map((e) => `handles: ${e}`), ...f.spec.accessibility.slice(0, 3)].slice(0, 8),
    };
  });
}

const DEVICE_NEEDS: Partial<Record<SensedDevice["kind"], CapabilityId[][]>> = {
  webcam: [["camera"]], camera: [["webusb", "native-usb"]], capture: [["camera"]], audio: [["microphone"]], midi: [["midi"]], gamepad: [["gamepad"]],
  serial: [["webserial", "native-serial"]], "dev-board": [["webserial", "native-serial"]], "debug-probe": [["webusb", "native-usb"]], dfu: [["webusb", "native-usb"]],
  phone: [["webusb", "native-usb"]], tablet: [["webusb", "native-usb"]], storage: [["file-system-access", "local-files"]], hid: [["webhid", "native-usb"]],
  "keyboard-mouse": [["dom-ui"]], display: [["display-output"]], tv: [["display-output"], ["lan-discovery"]], "media-player": [["lan-discovery"]], speaker: [["lan-discovery"]],
  printer: [["lan-discovery", "native-usb"]], network: [["lan-discovery"]], smartcard: [["webusb", "native-usb"]],
};
const TRANSPORT_NEEDS: Partial<Record<SensedDevice["transport"], CapabilityId[]>> = { bluetooth: ["webbluetooth"], nfc: ["webnfc"], network: ["lan-discovery", "raw-sockets"] };

/** A connected device becomes "talk to this device": what the new app needs to reach it, from its kind, transport and modes. */
export function partsFromDevices(devices: SensedDevice[]): FusionPart[] {
  return devices.map((d) => {
    const needs: Need[] = [];
    for (const group of DEVICE_NEEDS[d.kind] ?? []) needs.push({ anyOf: group, why: `${d.kind} device` });
    const t = TRANSPORT_NEEDS[d.transport]; if (t) needs.push({ anyOf: t, why: `connected over ${d.transport}` });
    if (d.transport === "usb" && !needs.some((n) => n.anyOf.includes("webusb") || n.anyOf.includes("camera") || n.anyOf.includes("microphone") || n.anyOf.includes("webhid") || n.anyOf.includes("gamepad") || n.anyOf.includes("midi") || n.anyOf.includes("dom-ui") || n.anyOf.includes("webserial") || n.anyOf.includes("file-system-access"))) needs.push({ anyOf: ["webusb", "native-usb"], why: "connected over USB" });
    for (const m of d.modes ?? []) {
      if (/\bADB\b|fastboot|usbmux/i.test(m)) needs.push({ anyOf: ["webusb", "native-usb"], why: `${m} mode` });
      if (/\b(MTP|PTP)\b/.test(m)) needs.push({ anyOf: ["webusb", "native-usb"], why: `${m} transfers` });
      if (/UVC/.test(m)) needs.push({ anyOf: ["camera"], why: "USB video class" });
    }
    if (!needs.length) needs.push({ anyOf: ["native-usb"], why: "no web API is known for this kind of device" });
    return {
      id: pid("dev", d.id), name: `Use ${d.name}`, kind: "device", category: d.kind, description: `Talk to the ${d.kind} “${d.name}”${d.vendor ? ` by ${d.vendor}` : ""} (${d.transport}${d.modes?.length ? `; ${d.modes.join(", ")}` : ""}).`,
      source: { type: "device", id: d.id, label: d.name }, needs: uniqNeeds(needs), frameworks: [], evidence: [...(d.reasons ?? []).slice(0, 4), ...(d.via?.length ? [`seen by ${d.via.join(", ")}`] : [])], confidence: 0.9,
      checks: [`detects the ${d.kind} when it is connected`, "explains clearly when the device or permission is missing"],
    };
  });
}

/** A folder of code (a Craft result, a cloned repo, a workspace folder): one module part, needs read from its files. */
export function partsFromFiles(label: string, files: Record<string, string>): FusionPart[] {
  const paths = Object.keys(files); if (!paths.length) return [];
  const all = paths.map((p) => `${p}\n${(files[p] ?? "").slice(0, 20_000)}`).join("\n");
  const pkg = (() => { const p = paths.find((x) => /(^|\/)package\.json$/.test(x)); try { return p ? JSON.parse(files[p]!) as { dependencies?: Record<string, string>; devDependencies?: Record<string, string> } : undefined; } catch { return undefined; } })();
  const deps = Object.keys({ ...pkg?.dependencies, ...pkg?.devDependencies });
  const fw = UI_FRAMEWORKS.filter((f) => deps.includes(f.toLowerCase()) || deps.includes(`${f.toLowerCase()}-dom`) || (f === "Vue" && deps.includes("vue")) || (f === "Angular" && deps.includes("@angular/core")) || (f === "jQuery" && (deps.includes("jquery") || /jquery(\.min)?\.js/.test(all))) || (f === "React" && /from ["']react["']/.test(all)) || (f === "Vue" && /from ["']vue["']/.test(all)) || (f === "Svelte" && paths.some((p) => p.endsWith(".svelte"))));
  const needs: Need[] = [];
  if (paths.some((p) => /\.(html?|jsx|tsx|vue|svelte|css)$/.test(p))) needs.push({ anyOf: ["dom-ui"], why: "has UI files" });
  if (/navigator\.gpu|wgsl/i.test(all)) needs.push({ anyOf: ["webgpu"], why: "uses navigator.gpu" });
  if (/getContext\(\s*["']webgl2?|three(\.module)?(\.min)?\.js|from ["']three["']/.test(all) || deps.includes("three")) needs.push({ anyOf: ["webgl"], why: "uses WebGL/three.js" });
  if (/WebAssembly\.|\.wasm\b/.test(all)) needs.push({ anyOf: ["wasm"], why: "loads WebAssembly" });
  if (/navigator\.usb/.test(all)) needs.push({ anyOf: ["webusb", "native-usb"], why: "calls navigator.usb" });
  if (/navigator\.serial/.test(all)) needs.push({ anyOf: ["webserial", "native-serial"], why: "calls navigator.serial" });
  if (/navigator\.hid/.test(all)) needs.push({ anyOf: ["webhid", "native-usb"], why: "calls navigator.hid" });
  if (/navigator\.bluetooth/.test(all)) needs.push({ anyOf: ["webbluetooth"], why: "calls navigator.bluetooth" });
  if (/getUserMedia/.test(all)) needs.push({ anyOf: ["camera"], why: "calls getUserMedia" });
  if (/serviceWorker\.register/.test(all)) needs.push({ anyOf: ["service-worker"], why: "registers a service worker" });
  if (/new WebSocket\(|socket\.io/.test(all)) needs.push({ anyOf: ["websocket"], why: "opens a WebSocket" });
  if (/\bfetch\(\s*["'`]https?:/.test(all)) needs.push({ anyOf: ["http-api"], why: "fetches a remote URL" });
  if (/showOpenFilePicker|showDirectoryPicker/.test(all)) needs.push({ anyOf: ["file-system-access"], why: "uses the File System Access API" });
  if (deps.some((d) => /^(express|fastify|koa|hono|@nestjs\/core|next)$/.test(d)) || /createServer\(|app\.listen\(/.test(all)) needs.push({ anyOf: ["server-runtime"], why: "contains server code" });
  if (deps.some((d) => /^(pg|mysql2?|mongodb|mongoose|prisma|@prisma\/client|sqlite3|better-sqlite3|drizzle-orm|@supabase\/supabase-js|firebase)$/.test(d))) needs.push({ anyOf: ["database"], why: "has a database client" });
  if (deps.some((d) => /^(@mlc-ai\/web-llm|@wllama\/wllama|onnxruntime-web|@huggingface\/transformers)$/.test(d))) needs.push({ anyOf: ["on-device-ai"], why: "bundles an on-device model runtime" });
  const html = paths.filter((p) => /\.html?$/.test(p)).length;
  return [{
    id: `files:${label}`, name: label, kind: "module", category: fw[0] ? `${fw[0]} app` : html ? "web page" : "code", description: `${paths.length} file(s)${fw.length ? `, written with ${fw.join(" + ")}` : ""}.`,
    source: { type: "files", id: label, label }, needs: uniqNeeds(needs), frameworks: fw, evidence: paths.slice(0, 6), confidence: 1, checks: ["keeps working after being moved into the new app"],
  }];
}

export interface Spec { name: string; goal: string; mustHave: string[]; avoid: string[]; targets: TargetId[]; stack?: string }
/** The user's own requirements become parts too, so the matrix also says where the spec itself can run. */
export function partsFromSpec(spec: Spec): FusionPart[] {
  const seen = new Map<string, number>(); // the id follows the text, not the line number: a line added above must not change which ones are switched off
  const idOf = (m: string) => { const id = pid("spec", m); const n = (seen.get(id) ?? 0) + 1; seen.set(id, n); return n > 1 ? `${id}~${n}` : id; };
  return spec.mustHave.map((m) => m.trim()).filter(Boolean).map((m) => ({
    id: idOf(m), name: m, kind: "requirement" as const, category: "must-have", description: m,
    source: { type: "spec" as const, id: "spec", label: spec.name || "Your spec" }, needs: uniqNeeds([{ anyOf: ["dom-ui"], why: "the app has a UI" }, ...needsFromText(`${m}`)]),
    frameworks: [], evidence: ["from your spec"], confidence: 1, checks: [m],
  }));
}

/* ---------------- compatibility ---------------- */

export interface Cell { level: Support; blockers: { need: Need; via: CapabilityId; level: Support }[] }
export interface Matrix { targets: TargetId[]; rows: { part: FusionPart; cells: Record<TargetId, Cell> }[]; summary: Record<TargetId, { yes: number; partial: number; no: number; score: number }>; best: TargetId[] }

export function compatibility(parts: FusionPart[], targets: TargetId[] = TARGETS.map((t) => t.id)): Matrix {
  const rows = parts.map((part) => {
    const cells = {} as Record<TargetId, Cell>;
    for (const t of targets) {
      let level: Support = "yes"; const blockers: Cell["blockers"] = [];
      for (const n of part.needs) { const s = supportFor(n, t); level = worst(level, s.level); if (s.level !== "yes") blockers.push({ need: n, via: s.via, level: s.level }); }
      cells[t] = { level, blockers };
    }
    return { part, cells };
  });
  const summary = {} as Matrix["summary"];
  for (const t of targets) {
    const c = { yes: 0, partial: 0, no: 0 }; for (const r of rows) c[r.cells[t].level]++;
    summary[t] = { ...c, score: rows.length ? (c.yes + c.partial * 0.5) / rows.length : 0 };
  }
  const top = Math.max(0, ...targets.map((t) => summary[t].score));
  return { targets, rows, summary, best: targets.filter((t) => rows.length > 0 && summary[t].score === top) };
}

/** Targets where every selected part runs (fully or partly), best first; the matrix's answer to "where can this combination live?". */
export function viableTargets(m: Matrix): TargetId[] {
  if (!m.rows.length) return []; // nothing selected: there is no combination to place
  return m.targets.filter((t) => m.summary[t].no === 0).sort((a, b) => m.summary[b].score - m.summary[a].score);
}

export type PartSort = "source" | "name" | "hardest";
/** The parts list as shown: every search word must appear in the name, source, category, framework or needs. "hardest" puts parts that fewest targets can run first. */
export function findParts(parts: FusionPart[], o: { q?: string; sort?: PartSort } = {}): FusionPart[] {
  const words = (o.q ?? "").toLowerCase().split(/\s+/).filter(Boolean);
  const hit = parts.filter((p) => { const t = [p.name, p.source.label, p.category, p.kind, ...p.frameworks, ...p.needs.flatMap((n) => n.anyOf.map((c) => capability(c).label))].join(" ").toLowerCase(); return words.every((w) => t.includes(w)); });
  if (o.sort === "name") return hit.sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
  if (o.sort !== "hardest") return hit;
  const score = new Map(compatibility(hit).rows.map((r) => [r.part, Object.values(r.cells).reduce((n, c) => n + (c.level === "yes" ? 2 : c.level === "partial" ? 1 : 0), 0)]));
  return hit.sort((a, b) => score.get(a)! - score.get(b)!);
}

/* ---------------- clashes ---------------- */

export interface FusionConflict { kind: "framework" | "duplicate" | "spec"; parts: string[]; message: string; resolution: string }
export function conflicts(parts: FusionPart[], spec?: Spec): FusionConflict[] {
  const out: FusionConflict[] = [];
  const byFw = new Map<string, FusionPart[]>(); for (const p of parts) for (const f of p.frameworks) byFw.set(f, [...(byFw.get(f) ?? []), p]);
  const fws = [...byFw.keys()].filter((f) => f !== "jQuery");
  if (fws.length > 1) out.push({ kind: "framework", parts: fws.flatMap((f) => byFw.get(f)!.map((p) => p.id)), message: `Parts come from different UI frameworks: ${fws.join(", ")}.`, resolution: `Rebuild them in one framework${spec?.stack ? ` (${spec.stack})` : ""}, or isolate each as a web component or iframe with a message-passing bridge.` });
  const byName = new Map<string, FusionPart[]>();
  for (const p of parts) { const k = norm(p.name).replace(/\b(the|a|an|use)\b/g, "").replace(/\s+/g, " ").trim() || p.id; byName.set(k, [...(byName.get(k) ?? []), p]); }
  for (const [, ps] of byName) if (ps.length > 1 && new Set(ps.map((p) => p.source.id)).size > 1) out.push({ kind: "duplicate", parts: ps.map((p) => p.id), message: `“${ps[0]!.name}” comes from ${ps.length} sources (${ps.map((p) => p.source.label).join(", ")}).`, resolution: "Keep one implementation and borrow the best details of the others; list what each adds." });
  for (const a of spec?.avoid ?? []) {
    if (!a.trim()) continue;
    const word = new RegExp(`(?<![\\p{L}\\p{N}])${a.trim().replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?:e?s)?(?![\\p{L}\\p{N}])`, "iu"); // whole words: avoiding "Java" is not about JavaScript
    const hit = parts.filter((p) => word.test(`${p.name} ${p.description} ${p.frameworks.join(" ")}`));
    if (hit.length) out.push({ kind: "spec", parts: hit.map((p) => p.id), message: `Your spec says to avoid “${a.trim()}”, which ${hit.length} part(s) mention.`, resolution: "Drop those parts or rebuild them without it." });
  }
  return out;
}

/* ---------------- plan, schematic, blueprint ---------------- */

export interface FusionStep { order: number; part?: string; title: string; detail: string; kind: "foundation" | "adapter" | "transplant" | "verify" }
export function transplantPlan(parts: FusionPart[], target: TargetId, spec?: Spec): FusionStep[] {
  const steps: Omit<FusionStep, "order">[] = [];
  const t = TARGETS.find((x) => x.id === target)!;
  steps.push({ kind: "foundation", title: `Set up the ${t.label} shell`, detail: `${t.hint}.${spec?.stack ? ` Stack: ${spec.stack}.` : ""} One shared design system and data layer every transplanted part plugs into.` });
  const m = compatibility(parts, [target]);
  const adapters = new Map<string, { cap: CapabilityId; parts: string[] }>();
  for (const r of m.rows) for (const b of r.cells[target].blockers) { const k = b.via; const a = adapters.get(k) ?? { cap: b.via, parts: [] }; if (!a.parts.includes(r.part.name)) a.parts.push(r.part.name); adapters.set(k, a); }
  for (const a of adapters.values()) { const c = capability(a.cap); steps.push({ kind: "adapter", title: `Adapter: ${c.label}`, detail: `${c.support[target] === "no" ? "Not available" : "Only partly available"} on ${t.label} (${c.note}) Needed by: ${a.parts.join(", ")}. ${c.adapter ?? "Find an alternative or drop the part."}` }); }
  const order = [...parts].sort((a, b) => (a.kind === "requirement" ? 1 : 0) - (b.kind === "requirement" ? 1 : 0) || a.needs.length - b.needs.length);
  for (const p of order) {
    const how = p.kind === "device" ? "Write a small driver module with connect / disconnect / error states and a fake device for tests."
      : p.kind === "module" ? `Move the code in, replace its entry points with the shell's routing and state${p.frameworks.length ? `, and port its ${p.frameworks.join("/")} components if the shell uses another framework` : ""}.`
      : p.kind === "requirement" ? "Build it new, reusing the transplanted modules."
      : `Rebuild it as original code from its behaviour spec (inputs, outputs, states) rather than copying the source site.`;
    steps.push({ kind: "transplant", part: p.id, title: `${p.kind === "requirement" ? "Build" : "Transplant"}: ${p.name}`, detail: `${how} From ${p.source.label}.${p.checks.length ? ` Done when: ${p.checks.slice(0, 3).join("; ")}.` : ""}` });
  }
  steps.push({ kind: "verify", title: "Verify on the target", detail: `Run every part's checks on ${t.label}; for hardware parts test with the real device and with it unplugged; check the adapters' fallbacks.` });
  return steps.map((s, i) => ({ ...s, order: i + 1 }));
}

export interface SchematicNode { id: string; label: string; type: "app" | "part" | "capability" | "service" | "device" }
export interface SchematicEdge { from: string; to: string; label: string; status?: Support }
export interface Schematic { nodes: SchematicNode[]; edges: SchematicEdge[]; mermaid: string }

export function schematic(parts: FusionPart[], target: TargetId, spec?: Spec, invs: Investigation[] = []): Schematic {
  const nodes: SchematicNode[] = [{ id: "app", label: spec?.name || "New app", type: "app" }]; const edges: SchematicEdge[] = [];
  const add = (n: SchematicNode) => { if (!nodes.some((x) => x.id === n.id)) nodes.push(n); };
  parts.forEach((p, i) => {
    const id = `p${i}`; add({ id, label: p.name, type: p.kind === "device" ? "device" : "part" }); edges.push({ from: "app", to: id, label: p.kind === "requirement" ? "must have" : `from ${p.source.label}` });
    for (const n of p.needs) { const s = supportFor(n, target); const cid = `c_${s.via.replace(/-/g, "_")}`; add({ id: cid, label: capability(s.via).label, type: "capability" }); edges.push({ from: id, to: cid, label: s.level === "yes" ? "uses" : s.level === "partial" ? "uses (partly)" : "needs adapter", status: s.level }); }
  });
  const srcIds = new Set(parts.filter((p) => p.source.type === "investigation").map((p) => p.source.id));
  for (const inv of invs.filter((i) => srcIds.has(i.id))) {
    const hosts = [...new Set(inv.endpoints.map((e) => { try { return new URL(e.url).host; } catch { return ""; } }).filter(Boolean))].slice(0, 4);
    for (const h of hosts) { const sid = `s_${h.replace(/[^a-z0-9]/gi, "_")}`; add({ id: sid, label: h, type: "service" }); parts.forEach((p, i) => { if (p.source.id === inv.id && p.needs.some((n) => n.anyOf.includes("http-api"))) edges.push({ from: `p${i}`, to: sid, label: "calls (replace or proxy)" }); }); }
  }
  const esc = (s: string) => s.replace(/["\n]/g, " ").replace(/[[\]{}()<>|]/g, " ").replace(/\s+/g, " ").trim().slice(0, 60);
  const shape = (n: SchematicNode) => (n.type === "app" ? `${n.id}[["${esc(n.label)}"]]` : n.type === "capability" ? `${n.id}{{"${esc(n.label)}"}}` : n.type === "service" ? `${n.id}[("${esc(n.label)}")]` : n.type === "device" ? `${n.id}[/"${esc(n.label)}"/]` : `${n.id}["${esc(n.label)}"]`);
  const lines = ["flowchart LR", ...nodes.map((n) => `  ${shape(n)}`), ...edges.map((e) => `  ${e.from} ${e.status === "no" ? "-.->" : "-->"}|"${esc(e.label)}"| ${e.to}`)];
  const no = edges.filter((e) => e.status === "no").map((e) => e.to); if (no.length) lines.push(`  classDef missing stroke-dasharray: 4 3`, `  class ${[...new Set(no)].join(",")} missing`);
  return { nodes, edges, mermaid: lines.join("\n") };
}

export interface Blueprint { markdown: string; prompt: string }
/** The plan for the new app as a document (and as a prompt an AI agent can build from). */
export function blueprint(spec: Spec, parts: FusionPart[], target: TargetId, invs: Investigation[] = []): Blueprint {
  const t = TARGETS.find((x) => x.id === target)!; const m = compatibility(parts); const cs = conflicts(parts, spec); const plan = transplantPlan(parts, target, spec); const sch = schematic(parts, target, spec, invs);
  const cell = (s: Support) => (s === "yes" ? "✓ yes" : s === "partial" ? "~ partly" : "✗ no");
  const md: string[] = [`# ${spec.name || "New app"} — blueprint`, "", spec.goal || "_No goal written yet._", "", `**Target:** ${t.label} — ${t.hint}.${spec.stack ? ` **Stack:** ${spec.stack}.` : ""}`, ""];
  const viable = viableTargets(m);
  md.push(`**Where every part runs:** ${viable.length ? viable.map((v) => TARGETS.find((x) => x.id === v)!.label).join(", ") : "nowhere without adapters (see the plan)"}.`, "");
  md.push("## Parts", "", "| FusionPart | From | Needs | Confidence |", "|---|---|---|---|");
  for (const p of parts) md.push(`| ${p.name.replace(/\|/g, "/")} | ${p.source.label.replace(/\|/g, "/")} | ${p.needs.map((n) => n.anyOf.map((c) => capability(c).label).join(" or ")).join("; ").replace(/\|/g, "/") || "—"} | ${Math.round(p.confidence * 100)}% |`);
  md.push("", "## Compatibility", "", `| FusionPart | ${m.targets.map((x) => TARGETS.find((y) => y.id === x)!.label).join(" | ")} |`, `|---|${m.targets.map(() => "---").join("|")}|`);
  for (const r of m.rows) md.push(`| ${r.part.name.replace(/\|/g, "/")} | ${m.targets.map((x) => cell(r.cells[x].level)).join(" | ")} |`);
  md.push(`| **Fully supported** | ${m.targets.map((x) => `${m.summary[x].yes}/${m.rows.length}`).join(" | ")} |`, "");
  if (cs.length) { md.push("## Clashes", ""); for (const c of cs) md.push(`- **${c.kind}:** ${c.message} ${c.resolution}`); md.push(""); }
  if (spec.avoid.length) md.push("## Avoid", "", ...spec.avoid.map((a) => `- ${a}`), "");
  md.push("## Transplant plan", ""); for (const s of plan) md.push(`${s.order}. **${s.title}** — ${s.detail}`);
  md.push("", "## Schematic", "", "```mermaid", sch.mermaid, "```", "", "## Acceptance checks", "");
  for (const p of parts) for (const c of p.checks) md.push(`- [ ] ${p.name}: ${c}`);
  md.push("", "## Notes", "", "- Parts from analysed sites are rebuilt as original code from their observed behaviour, not copied.", "- Platform support comes from OmniForge's capability table; partial means it depends on version, OS or permissions — check the notes before relying on it.", "");
  const markdown = md.join("\n");
  const prompt = [`Build "${spec.name || "the new app"}" for ${t.label}.`, spec.goal, spec.stack ? `Use ${spec.stack}.` : "Choose the best language/framework for this target and say why.", "Follow this blueprint exactly: build the adapters first, then transplant each part as original code, then run every acceptance check and report which pass.", "", markdown].filter(Boolean).join("\n");
  return { markdown, prompt };
}

