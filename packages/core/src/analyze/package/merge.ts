/** Turn what a package parser read into the parts of an Investigation: evidence, technologies, findings, endpoints and coverage. */
import type { CoverageCheck, Endpoint, Evidence, Feature, Finding, GraphEdge, GraphNode, Investigation, Technology } from "../../schema.js";
import { hashStr, now, uid } from "../../util/index.js";
import { redactForStorage, redactSecrets } from "../../util/redact.js";
import { redactUrl } from "../artifacts.js";
import { mergeTechnologies } from "../fingerprint.js";
import { clip, plural } from "./shared.js";
import type { PackageAnalysis, PackageKind, PackageSdk } from "./types.js";

const MAX_ENDPOINTS = 1000, MAX_LISTED = 40, MAX_GRAPH = 60;
const CATEGORY: Record<PackageSdk["category"], string> = {
  framework: "App framework", language: "Language", analytics: "Analytics", ads: "Advertising", "crash-reporting": "Error monitoring", payments: "Payments", auth: "Authentication", networking: "Networking", database: "Database", push: "Push messages",
  maps: "Maps", media: "Media", ui: "UI library", "game-engine": "Game engine", ai: "AI", security: "Security", other: "Library",
};
const CONFIDENCE = { high: 0.95, medium: 0.75, low: 0.5 } as const;
/** Package types whose platform keeps a list of what the app may do. */
const HAS_PERMISSIONS = new Set<PackageKind>(["android", "ios", "macos", "chrome-extension", "firefox-extension"]);
const IDENTITY = new Set(["id", "bundleId", "package", "name", "version"]);
/** Addresses that name a format, a licence or a standard: written in files, never contacted. */
const NOT_CONTACTED = /^https?:\/\/(?:schemas?\.[\w.-]+|(?:www\.)?w3\.org|ns\.adobe\.com|xmlpull\.org|json-schema\.org|purl\.org|(?:www\.)?opensource\.org|creativecommons\.org|java\.sun\.com|javax\.xml\.XMLConstants|xml\.org\/sax|apache\.org\/xml\/(?:features|properties)|xmlns\.\w+\.\w+|(?:www\.)?apache\.org\/licenses|xml\.apache\.org|maven\.apache\.org\/(?:POM|xsd|SETTINGS)|(?:www\.)?apple\.com\/DTDs|(?:www\.)?gnu\.org\/licenses|(?:www\.)?slf4j\.org\/codes|(?:www\.)?example\.(?:com|org|net))(?:[/:?#]|$)/i;

/** Done checks over applicable ones; "unavailable" ones do not count. */
export function coverageScore(checks: CoverageCheck[]): number {
  const applicable = checks.filter((c) => c.status !== "unavailable");
  return Math.round((applicable.reduce((n, c) => n + (c.status === "done" ? 1 : c.status === "partial" ? 0.5 : 0), 0) / Math.max(1, applicable.length)) * 100) / 100;
}

// control and text-direction characters could make a hostile file's text look like something else on screen
// eslint-disable-next-line no-control-regex
const plain = (s: string) => s.replace(/[\u0000-\u0009\u000b-\u001f\u007f\u202a-\u202e\u2066-\u2069]/g, " ");
const prose = (s: string) => redactSecrets(plain(s)).text;
/** Names such as `token:refresh` look like assignments to the prose rules, so only real key formats are replaced in them. */
const label = (s: string) => redactForStorage("", plain(s)).text;
const PROSE = new Set(["value", "detail", "meaning", "reason", "limitations"]);

/** The same analysis with secret-shaped values replaced in every text the package controls. Do this before anything is shown, stored or sent. */
export function redactPackage(p: PackageAnalysis): PackageAnalysis {
  const walk = (v: unknown, key: string): unknown =>
    typeof v === "string" ? (PROSE.has(key) ? prose(v) : key === "url" && /^(?:https?|wss?):/i.test(v) ? label(redactUrl(v)) : label(v))
    : Array.isArray(v) ? v.map((x) => walk(x, key)) : v && typeof v === "object" ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, walk(x, k)])) : v;
  return { ...(walk({ ...p, nestedFiles: [] }, "") as PackageAnalysis), nestedFiles: p.nestedFiles };
}

const list = (xs: string[]) => `${xs.slice(0, MAX_LISTED).join("; ")}${xs.length > MAX_LISTED ? `; and ${xs.length - MAX_LISTED} more` : ""}`;

export function mergePackageAnalysis(base: Investigation, read: PackageAnalysis): Investigation {
  const add = redactPackage(read); // first, so that shortening a text below cannot cut a key into something no rule recognises
  const evidence: Evidence[] = []; const bySource = new Map<string, string>();
  const ev = (source: string, summary: string, kind: Evidence["kind"] = "observed", confidence = 1, more: Partial<Evidence> = {}) => { const id = uid("ev"); evidence.push({ id, timestamp: now(), kind, method: "app-package", source: clip(source), confidence, summary: clip(summary, 500), ...more }); return id; };
  /** One record for everything of a sort that came from the same place. */
  const once = (source: string, what: string, summary: string) => { const k = `${what}\0${source}`; let id = bySource.get(k); if (!id) { id = ev(source, summary); bySource.set(k, id); } return id; };

  const facts = add.facts.map((f) => ({ ...f, value: clip(f.value), evidence: ev(f.source, `${f.label}: ${f.value}`, f.source === "file name" ? "inferred" : "observed", f.source === "file name" ? 0.6 : 1) }));
  const fact = (k: string) => facts.find((f) => f.key === k)?.value;
  const title = [add.name ? clip(add.name, 120) : fact("id") ?? fact("bundleId"), fact("version")].filter(Boolean).join(" ");
  const typeEvidence = facts.map((f) => f.evidence)[0] ?? ev(base.name, `Recognised as ${add.label} from its contents`);

  const technologies: Technology[] = [{ name: add.label, category: "App package", confidence: 1, evidence: [typeEvidence] }];
  for (const s of add.sdks.slice(0, 500)) technologies.push({ name: s.name, category: CATEGORY[s.category], version: s.version && clip(s.version, 60), confidence: CONFIDENCE[s.confidence], evidence: [ev(s.source, `${s.name}${s.version ? ` ${s.version}` : ""} found by ${s.source}`, s.confidence === "high" ? "observed" : "inferred", CONFIDENCE[s.confidence])] });

  /* features: what the app is, may do, and how it is reached */
  const features: Feature[] = [];
  const feature = (name: string, description: string, ids: string[], purpose: string, confidence = 1) => features.push({
    id: `ft_${hashStr(name + add.kind).slice(0, 10)}`, name, category: "App package", description, pages: [], files: [], evidence: [...new Set(ids)].slice(0, 100), confidence, provenance: "observed",
    spec: { purpose, inputs: ["Unknown: read from the package, not from a running app"], outputs: ["Unknown"], states: ["Unknown: runtime states need execution"], transitions: [], dependencies: [], errorStates: ["Unknown"], accessibility: [], hypotheses: [] },
  });
  feature("App package", `${add.label}${title ? `: ${title}` : ""}. ${list(facts.map((f) => `${f.label}: ${f.value}`))}`.trim(), facts.length ? facts.map((f) => f.evidence) : [typeEvidence], "Identify the app and how it was built.");
  const permissions = [...add.permissions].sort((a, b) => Number(b.risk === "sensitive") - Number(a.risk === "sensitive")); const sensitive = permissions.filter((x) => x.risk === "sensitive");
  const say = (x: (typeof permissions)[number]) => `${x.name}: ${x.meaning}${x.reason ? ` (the app's reason: “${clip(x.reason, 200)}”)` : ""}`;
  /** One record each, with the bare name in `snippet`: changes.ts compares two versions of an app by them. */
  const permissionIds = new Map(permissions.map((x) => [x, ev(x.source, `${clip(x.name)}: ${x.meaning}`, "observed", 1, { method: "app-permission", snippet: clip(x.name) })]));
  const permissionEvidence = (xs: typeof permissions) => xs.map((x) => permissionIds.get(x)!);
  if (permissions.length) feature("Permissions", `${plural(permissions.length, "permission")}, ${sensitive.length} sensitive. ${list(permissions.map(say))}`, permissionEvidence(permissions), "State what the app may do on the device or in the browser.");
  const open = add.entryPoints.filter((x) => x.exposed); const doors = [...open, ...add.entryPoints.filter((x) => !x.exposed)].slice(0, 1000);
  if (doors.length) feature("Entry points", `${plural(add.entryPoints.length, "entry point")}, ${open.length} reachable from outside the app. ${list(doors.map((x) => `${x.name} (${x.kind.replace("-", " ")}${x.exposed ? ", open to others" : ""})`))}`, doors.map((x) => once(x.source, "entry", `Entry points in ${x.source}`)), "Show where the app starts and what can start or reach it.");

  /* findings */
  const findings: Finding[] = add.findings.slice(0, 500).map((f) => ({ id: uid("fd"), area: f.area, severity: f.severity, title: clip(f.title, 200), detail: clip(f.detail, 2000), evidence: [ev(f.source, f.title)] }));
  const told = add.findings.map((f) => `${f.title}\n${f.detail}`).join("\n"); const untold = sensitive.filter((x) => !told.includes(x.name)); // a parser may have a sharper finding already
  if (untold.length) findings.push({ id: uid("fd"), area: "security", severity: "low", title: `Asks for ${plural(untold.length, "sensitive permission")}`, detail: untold.slice(0, MAX_LISTED).map(say).join("\n"), evidence: [...new Set(permissionEvidence(untold))] });

  /* endpoints and hosts */
  const endpoints: Endpoint[] = []; const known = new Set(base.endpoints.map((e) => e.url)); let dropped = 0;
  const endpoint = (e: Endpoint) => { if (known.has(e.url)) return; if (endpoints.length >= MAX_ENDPOINTS) { dropped++; return; } known.add(e.url); endpoints.push(e); };
  for (const e of add.endpoints) endpoint({ url: clip(e.url), method: e.method, kind: e.kind, foundIn: e.foundIn, evidence: once(e.source, "endpoint", `Endpoints written in ${e.source}`) });
  const hosts = new Map((base.thirdParties ?? []).map((t) => [t.host, { ...t }]));
  for (const u of add.urls) {
    let host: string; try { host = new URL(u.url).host; } catch { continue; }
    if (NOT_CONTACTED.test(u.url) || !/^(?:https?|wss?):/i.test(u.url)) continue;
    const url = clip(u.url); const first = !known.has(url);
    endpoint({ url, kind: /^wss?:/i.test(url) ? "websocket" : /graphql/i.test(url) ? "graphql" : "unknown", foundIn: u.source, evidence: once(u.source, "url", `Web addresses written in ${u.source}`) });
    const h = hosts.get(host); if (h) { if (first) h.count++; if (!h.kinds.includes("app package")) h.kinds.push("app package"); } else if (host && hosts.size < 500) hosts.set(host, { host, kinds: ["app package"], count: 1 });
  }

  const haveDep = new Set(base.dependencies.map((d) => `${d.ecosystem}:${d.name}:${d.version ?? ""}`));
  const dependencies = add.dependencies.filter((d) => { const k = `${d.ecosystem}:${d.name}:${d.version ?? ""}`; if (haveDep.has(k)) return false; haveDep.add(k); return true; }).map((d) => ({ ...d, version: d.version && clip(d.version, 120) }));

  /* coverage */
  const identity = facts.some((f) => IDENTITY.has(f.key)); const classes = add.codeTree.reduce((n, x) => n + x.classes, 0);
  const checks: CoverageCheck[] = [
    { id: "package-identity", label: "App package identity", status: identity ? "done" : "partial", detail: `${add.label}${title ? `: ${title}` : identity ? "" : "; its name and version could not be read"}` },
    { id: "package-permissions", label: "Permissions", ...(!HAS_PERMISSIONS.has(add.kind) ? { status: "unavailable" as const, detail: "This kind of package has no permission list" } : permissions.length ? { status: "done" as const, detail: `${plural(permissions.length, "permission")}, ${sensitive.length} sensitive` } : identity ? { status: "done" as const, detail: "None declared" } : { status: "partial" as const, detail: "The file that lists them could not be read" }) },
    { id: "package-code", label: "Bundled code", ...(classes ? { status: "partial" as const, detail: `${plural(classes, "class", "classes")} read by name${base.files.length ? `, ${plural(base.files.length, "text file")} analysed` : ""}; compiled code is not decompiled` } : base.files.length ? { status: "done" as const, detail: `${plural(base.files.length, "text file")} analysed` } : { status: "unavailable" as const, detail: "No readable code in this file" }) },
    { id: "package-signing", label: "Signing (read, not verified)", ...(add.signing.length ? { status: "done" as const, detail: clip(add.signing.map((s) => [s.scheme, s.subject && `by ${s.subject}`, s.teamId && `team ${s.teamId}`, s.validTo && `valid to ${s.validTo}`].filter(Boolean).join(", ")).join("; "), 400) } : { status: "unavailable" as const, detail: "No signature found in this file" }) },
  ];
  for (const s of add.signing) ev(s.source, `${s.scheme}${s.subject ? `, subject ${s.subject}` : ""}${s.issuer ? `, issuer ${s.issuer}` : ""}${s.teamId ? `, team ${s.teamId}` : ""}: read, not verified`);
  const allChecks = [...checks, ...base.coverage.checks];

  /* package → class packages, so compiled apps have a structure to look at */
  const root = `package:${add.kind}`; const shown = add.codeTree.slice(0, MAX_GRAPH);
  const nodes: GraphNode[] = shown.length ? [{ id: root, type: "service", label: title || add.label }, ...shown.map((x) => ({ id: `classes:${x.name}`, type: "module" as const, label: `${x.name} (${x.classes})`, data: { classes: x.classes } }))] : [];
  const edges: GraphEdge[] = shown.map((x) => ({ id: `${root}->classes:${x.name}`, source: root, target: `classes:${x.name}`, type: "contains" }));

  return {
    ...base, technologies: mergeTechnologies([base.technologies, technologies]), features: [...features, ...base.features], findings: [...findings, ...base.findings], evidence: [...base.evidence, ...evidence],
    endpoints: [...endpoints, ...base.endpoints], dependencies: [...base.dependencies, ...dependencies], thirdParties: hosts.size ? [...hosts.values()] : base.thirdParties,
    graph: { nodes: [...base.graph.nodes, ...nodes], edges: [...base.graph.edges, ...edges] }, coverage: { score: coverageScore(allChecks), checks: allChecks },
    limitations: [...add.limitations.slice(0, 40), ...(dropped ? [`${dropped} more addresses were found than are listed (${MAX_ENDPOINTS}).`] : []), ...base.limitations],
    log: [...base.log, { t: now(), level: "info", msg: `Read as ${add.label}${title ? `: ${title}` : ""}` }],
  };
}
