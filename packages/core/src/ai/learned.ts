/**
 * What an app package, an API recording or description, and requirement documents taught us, as short text for briefs and chat tools.
 *
 * Everything the text functions return was read from the analysed material, so callers put it inside the untrusted block. Only
 * `learnedInstruction` is meant for the trusted part of a prompt: it holds counts and our own words.
 */
import type { Endpoint, Investigation, JsonShape } from "../schema.js";
import { shapeLines } from "../analyze/apishape.js";
import { packageOf, packageTitle, SDK_CATEGORY, signedBy } from "../analyze/package/summary.js";
import { buildModel, byRoute, type ApiOp } from "../report/apikit/model.js";

const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);
const flat = (s: string) => s.replace(/\s+/g, " ").trim();
/** As many whole lines as fit, then how many did not. */
function fit(lines: string[], max: number): string {
  const out: string[] = []; let left = max - 24;
  for (const l of lines) { if (l.length + 1 > left) break; out.push(l); left -= l.length + 1; }
  return [...out, ...(out.length < lines.length ? [`… and ${lines.length - out.length} more`] : [])].join("\n");
}
/** Shares `max` between parts: what a short one leaves goes to those after it. */
function share(parts: ((max: number) => string)[], max: number): string {
  const out: string[] = []; let left = max;
  parts.forEach((part, i) => { const t = part(Math.floor(left / (parts.length - i)) - 1); if (t) { out.push(t); left -= t.length + 1; } });
  return out.join("\n");
}

/** What the App tab shows: identity, permissions, ways in, libraries, signature, and what could not be read. "" for anything but an app package. */
export function appFactsText(inv: Pick<Investigation, "package">, max = 12_000): string {
  const p = packageOf(inv); if (!p) return "";
  const group = (title: string, rows: string[]) => (rows.length ? [(n: number) => `${title}\n${fit(rows.map((r) => `- ${flat(r)}`), n - title.length - 1)}`] : []);
  const perm = (x: (typeof p.permissions)[number]) => `${x.name}: ${x.meaning}${x.reason ? ` (the app's own reason: “${x.reason}”)` : ""}`;
  const entry = (x: (typeof p.entryPoints)[number]) => `${x.kind.replace("-", " ")} ${x.name}${x.detail ? ` (${x.detail})` : ""}`;
  return share([
    ...group(`APP PACKAGE: ${flat(p.label)}, ${flat(packageTitle(p))}`, p.facts.map((f) => `${f.label}: ${f.value}`)),
    ...group("Sensitive permissions", p.permissions.filter((x) => x.risk === "sensitive").map(perm)),
    ...group("Other permissions", p.permissions.filter((x) => x.risk !== "sensitive").map((x) => x.name)),
    ...group("Can be opened from outside the app", p.entryPoints.filter((x) => x.exposed).map(entry)),
    ...group("Only for the app itself", p.entryPoints.filter((x) => !x.exposed).map(entry)),
    ...group("Built with", p.sdks.map((s) => `${s.name}${s.version ? ` ${s.version}` : ""} (${SDK_CATEGORY[s.category]}, ${s.confidence} confidence)`)),
    ...group("Signature (read, not verified)", p.signing.map((s) => `${s.scheme}: ${signedBy(s)}`)),
    ...group("Could not be read", p.limitations),
    ...group("Left out of the stored summary", Object.entries(p.left ?? {}).map(([k, n]) => `${k}: ${n} more`)),
  ], max);
}

/** `owner.id integer, tags list of strings, note? string`; "" when nothing is known about the shape. */
function fields(s: JsonShape): string {
  const at: string[] = []; const lines = shapeLines(s, 60); if (!lines.length) return "";
  const rest = lines.slice(1).map((l) => { at.length = l.depth - 1; at.push(clip(flat(l.name), 60)); return `${at.join(".")}${l.optional ? "?" : ""} ${clip(l.type, 120)}`; });
  return `${lines[0]!.type}${rest.length ? `: ${rest.join(", ")}` : ""}${lines.length >= 60 ? ", …" : ""}`;
}
function operation(o: ApiOp): string {
  const params = o.params.filter((p) => p !== o.authParam).map((p) => `${p.in} ${p.name}${p.required ? "" : "?"} ${p.format ?? p.type}`);
  return [
    `- ${o.method} ${clip(o.path, 300)} [${[o.schema === "documented" ? "documented" : `seen ${o.observed} time${o.observed === 1 ? "" : "s"}`, ...(o.auth ? [`sign-in: ${o.auth}`] : [])].join("; ")}]`,
    ...(params.length ? [`  parameters: ${clip(params.join(", "), 600)}`] : []),
    ...(o.request ? [`  request ${o.request.contentType}: ${clip(fields(o.request.schema), 1_200)}`] : []),
    ...o.responses.slice(0, 6).map((r) => `  ${r.status}${r.contentType ? ` ${r.contentType}` : ""}${r.schema ? `: ${clip(fields(r.schema), 1_200)}` : ""}`),
  ].join("\n");
}
const shaped = (inv: Investigation): ApiOp[] => (inv.endpoints.some((e) => e?.shape) ? byRoute(buildModel(inv).ops).filter((o) => o.schema !== "unknown") : []);

/** Paths, parameters and the fields of requests and responses, never a recorded value. "" when no shape is known. */
export function apiShapesText(inv: Investigation, max = 12_000): string {
  const ops = shaped(inv), title = "API SHAPES (fields seen in recorded traffic or stated by a supplied API document; ? marks an optional one)";
  return ops.length ? `${title}\n${fit(ops.map(operation), max - title.length - 1)}` : "";
}
/** The shapes of a few endpoints, for the brief of one feature. */
export const endpointShapesText = (inv: Investigation, endpoints: Endpoint[], max: number): string => (endpoints.length ? apiShapesText({ ...inv, endpoints }, max) : "");

/** Written by analyze/documents.ts for each statement it finds in a document. */
const FROM_DOCUMENT = /^(?:pdf|docx|pptx|xlsx|odt|rtf|requirements)-text$/;
const STATEMENT = /^(?:Requirement|User story|Acceptance criterion)\b/;
const statements = (inv: Investigation) => inv.evidence.filter((e) => typeof e?.summary === "string" && FROM_DOCUMENT.test(String(e.method)) && STATEMENT.test(e.summary));
/** What supplied documents ask for, statement by statement and in their own words. "" when there are none. */
export function requirementsText(inv: Investigation, max = 12_000): string {
  const all = statements(inv); if (!all.length) return "";
  const lines: string[] = []; let source = "";
  for (const e of all) {
    if (e.source !== source) { source = e.source; lines.push(`from ${clip(flat(String(source)), 160)}:`); }
    const cut = e.snippet ? e.summary.indexOf(e.snippet.slice(0, 40)) : -1; // the summary holds the start of a long statement, the snippet more of it
    lines.push(`- ${clip(flat(cut >= 0 ? e.summary.slice(0, cut) + e.snippet : e.summary), 600)}`);
  }
  const title = "WRITTEN REQUIREMENTS (from the supplied documents; they say what is wanted, not what was seen working)";
  return `${title}\n${fit(lines, max - title.length - 1)}`;
}

/** All of the above for a brief, in `max` characters together. */
export function learnedText(inv: Investigation, max: number): string {
  return share([...(statements(inv).length ? [(n: number) => requirementsText(inv, n)] : []), ...(shaped(inv).length ? [(n: number) => apiShapesText(inv, n)] : []), ...(packageOf(inv) ? [(n: number) => appFactsText(inv, n)] : [])], max);
}

/** How a rebuild should use them. Counts and our own words only, so it may stand outside the untrusted block. */
export function learnedInstruction(inv: Investigation): string {
  const reqs = statements(inv).length, api = shaped(inv).length;
  return [
    reqs ? `The analysis quotes written requirements from supplied documents (${reqs} in all, under WRITTEN REQUIREMENTS). They describe the product to build: meet every one that falls within this task, refer to them by their ids, and say which ones are not met.` : "",
    api ? `The request and response fields of ${api} HTTP operation${api === 1 ? "" : "s"} are known (under API SHAPES). Use these paths, fields and types as the API contract; a field, status or endpoint that is not listed was not seen, so mark it as an assumption.` : "",
    packageOf(inv) ? "The target is a built app package (under APP PACKAGE). Ask only for the permissions and open only the entry points that the rebuilt features need." : "",
  ].filter(Boolean).join("\n");
}
