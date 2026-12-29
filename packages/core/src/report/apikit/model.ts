/**
 * What the four API-kit writers share: the HTTP endpoints of an investigation, cleaned, joined and sorted.
 *
 * An investigation may come from an imported project file, so nothing in it is trusted: every shape is rebuilt, every name is checked,
 * and queries, credentials and fragments of addresses are dropped here, before any writer sees them.
 */
import { PARAM_IN_PATH, cleanShape, mergeShapes, templatePath } from "../../analyze/apishape.js";
import type { Endpoint, EndpointParam, EndpointShape, Investigation, JsonShape } from "../../schema.js";

export const METHODS = ["GET", "POST", "PUT", "PATCH", "DELETE", "HEAD", "OPTIONS", "TRACE"] as const;
export type Method = (typeof METHODS)[number];
const AUTHS: NonNullable<EndpointShape["auth"]>[] = ["bearer", "basic", "digest", "api-key-header", "api-key-query", "cookie", "oauth2", "other"];

export interface ApiOp {
  /** Unique in the kit, a plain identifier: `getUsersOrdersByOrderId`. */
  id: string;
  method: Method;
  /** Hosts it was seen on; "" when only a path is known. */
  origins: string[];
  path: string;
  params: EndpointParam[];
  request?: { contentType: string; schema: JsonShape };
  responses: { status: number; contentType?: string; schema?: JsonShape }[];
  auth?: EndpointShape["auth"];
  /** Header or query parameter that carries the key. */
  authParam?: EndpointParam;
  /** Requests recorded. */
  observed: number;
  provenance: string;
  schema: "inferred" | "documented" | "unknown";
  /** The analysis found the address but no method, so GET is a guess. */
  methodAssumed: boolean;
}
export interface ApiModel { name: string; ops: ApiOp[]; origins: string[]; summary: string }

const cmp = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
export const oneLine = (s: string, max = 200) => s.replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]+/g, " ").trim().slice(0, max);
/** Same path, whatever its parameters are called. */
const pathKey = (p: string) => p.replace(PARAM_IN_PATH, "{}").replace(/(.)\/+$/, "$1");
const paramNames = (p: string) => [...p.matchAll(PARAM_IN_PATH)].map((m) => m[1]!);

/** Only `{name}` may hold braces; anything else that a writer, a shell or Postman could read as syntax is percent-encoded. */
function cleanPath(p: string): string {
  const used = new Set<string>(); let out = "", at = 0; const lit = (s: string) => s.replace(/[^\w\-.~!$&'()*+,;=:@%/]/gu, (c) => { try { return encodeURIComponent(c); } catch { return ""; } });
  for (const m of p.matchAll(PARAM_IN_PATH)) {
    const base = oneLine(m[1]!, 100).replace(/[^\p{L}\p{N}_.-]+/gu, "_") || "id"; let n = base; for (let i = 2; used.has(n); i++) n = `${base}${i}`; used.add(n);
    out += lit(p.slice(at, m.index)) + `{${n}}`; at = m.index + m[0].length;
  }
  return out + lit(p.slice(at));
}

function cleanShapeOf(raw: unknown, path: string): EndpointShape | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined; const s = raw as Record<string, any>;
  const type = (t: unknown) => (typeof t === "string" && /^[\w.+-]{1,60}\/[\w.+-]{1,80}$/.test(t) ? t : undefined); const names = paramNames(path);
  const params: EndpointParam[] = [], seen = new Set<string>(), inPath = (Array.isArray(s.params) ? s.params : []).filter((p) => p?.in === "path");
  names.forEach((name, i) => { const p = inPath.find((x) => x.name === name) ?? (inPath.length === names.length ? inPath[i] : undefined); params.push(param(p, name, "path")); });
  for (const p of (Array.isArray(s.params) ? s.params : []).slice(0, 200)) {
    if ((p?.in !== "query" && p?.in !== "header") || typeof p.name !== "string") continue;
    const name = oneLine(p.name, 100); if (!name || name === "__proto__" || (p.in === "header" && !/^[\w!#$%&'*+.^`|~-]+$/.test(name)) || seen.has(`${p.in} ${name}`)) continue; seen.add(`${p.in} ${name}`); params.push(param(p, name, p.in));
  }
  const responses = (Array.isArray(s.responses) ? s.responses : []).slice(0, 60).filter((r) => Number.isInteger(r?.status) && r.status >= 100 && r.status <= 599).map((r) => ({ status: r.status as number, ...(type(r.contentType) ? { contentType: type(r.contentType)! } : {}), ...(r.schema ? { schema: cleanShape(r.schema) } : {}) }));
  return { pathTemplate: path, params, ...(s.request && typeof s.request === "object" ? { request: { contentType: type(s.request.contentType) ?? "application/octet-stream", schema: cleanShape(s.request.schema) } } : {}), responses, ...(AUTHS.includes(s.auth) ? { auth: s.auth } : {}), samples: Number.isInteger(s.samples) && s.samples > 0 ? s.samples : 0 };
}
function param(p: any, name: string, where: EndpointParam["in"]): EndpointParam {
  const type = ["string", "integer", "number", "boolean"].includes(p?.type) ? p.type : "string"; const format = typeof p?.format === "string" && /^[A-Za-z][\w.-]{0,30}$/.test(p.format) ? p.format : undefined;
  return { name, in: where, type, ...(format ? { format } : {}), required: where === "path" || p?.required === true };
}

/** One endpoint as an operation, or null when it is not an HTTP request (GraphQL fields, sockets) or not an address. */
function toOp(e: Endpoint | null, kinds: Map<string, string>): Omit<ApiOp, "id"> | null {
  if (!e || typeof e.url !== "string" || e.kind === "websocket" || e.kind === "sse" || /^(?!https?:)[a-z][a-z0-9+.-]*:\/\//i.test(e.url)) return null;
  const method = String(e.method ?? "GET").toUpperCase() as Method; if (!METHODS.includes(method)) return null;
  const m = e.url.slice(0, 4000).match(/^(https?:\/\/[^/?#\s]+)?([^?#]*)(?:\?([^#]*))?/i)!; let origin = "";
  if (m[1]) try { origin = new URL(m[1]).origin; } catch { /* a host built at run time: only the path is known */ }
  if (!m[1] && !/^[/\w{:<[]/.test(m[2]!)) return null; if (!m[1] && !/[\w}]/.test(m[2]!)) return null;
  const known = typeof e.shape?.pathTemplate === "string" && e.shape.pathTemplate.startsWith("/") ? e.shape.pathTemplate.slice(0, 2000) : undefined;
  const t = templatePath(m[2]!.startsWith("/") ? m[2]! : `/${m[2]!}`); const path = cleanPath(known ?? t.template);
  const s = cleanShapeOf(e.shape, path); if (method === "OPTIONS" && s?.samples) return null; // the browser's own preflight, not part of the API
  const query = [...new URLSearchParams((m[3] ?? "").slice(0, 2000)).keys()].filter((k) => /^[A-Za-z_][\w.[\]-]{0,63}$/.test(k)).slice(0, 50).map((k) => param(undefined, k, "query"));
  const params = s ? s.params : [...paramNames(path).map((n, i) => param(t.params[i], n, "path")), ...query.filter((q, i) => query.findIndex((x) => x.name === q.name) === i)];
  const authParam = s?.auth === "api-key-header" ? params.find((p) => p.in === "header" && /key|token|auth/i.test(p.name)) ?? params.find((p) => p.in === "header") : s?.auth === "api-key-query" ? params.find((p) => p.in === "query" && /key|token|auth/i.test(p.name)) : undefined;
  const auth = s?.auth?.startsWith("api-key") && !authParam ? "other" : s?.auth;
  return { method, origins: [origin], path, params, ...(s?.request ? { request: s.request } : {}), responses: s?.responses ?? [], ...(auth ? { auth } : {}), ...(authParam ? { authParam } : {}), observed: s?.samples ?? 0, provenance: kinds.get(String(e.evidence)) ?? "unknown", schema: !s ? "unknown" : s.samples ? "inferred" : "documented", methodAssumed: !e.method };
}

/** Joins two sightings of one operation. A document's word on a schema counts before a guess from samples. */
function join<T extends Omit<ApiOp, "id">>(a: T, b: T): T {
  const rank = (o: T) => ["documented", "inferred", "unknown"].indexOf(o.schema);
  if (rank(b) < rank(a) || (rank(a) === rank(b) && cmp(JSON.stringify(b), JSON.stringify(a)) < 0)) [a, b] = [b, a];
  const same = a.schema === b.schema; const out: T = { ...a, origins: [...new Set([...a.origins, ...b.origins])].sort(cmp), observed: a.observed + b.observed, methodAssumed: a.methodAssumed && b.methodAssumed };
  const names = paramNames(a.path), theirs = paramNames(b.path); const has = (p: EndpointParam) => a.params.some((x) => x.in === p.in && x.name.toLowerCase() === p.name.toLowerCase());
  if (a.schema !== "unknown" && b.schema !== "unknown") out.params = [...a.params.map((p) => (p.in === "path" || !same || b.params.some((x) => x.in === p.in && x.name === p.name && x.required) ? p : { ...p, required: false })), ...b.params.filter((p) => p.in !== "path" && !has(p)).map((p) => ({ ...p, required: false }))];
  else if (a.schema === "unknown") out.params = a.params.map((p) => { const i = names.indexOf(p.name); const q = p.in === "path" && i >= 0 ? b.params.find((x) => x.in === "path" && x.name === theirs[i]) : undefined; return q && q.type !== p.type ? { ...p, type: "string" as const, format: undefined } : p; }).concat(b.params.filter((p) => p.in !== "path" && !has(p)));
  const req = a.request && b.request && same && a.request.contentType === b.request.contentType ? { contentType: a.request.contentType, schema: mergeShapes(a.request.schema, b.request.schema) } : a.request ?? b.request; if (req) out.request = req;
  const responses = new Map(a.responses.map((r) => [r.status, r])); for (const r of b.responses) { const x = responses.get(r.status); responses.set(r.status, !x ? r : { status: r.status, contentType: x.contentType ?? r.contentType, schema: same && x.schema && r.schema ? mergeShapes(x.schema, r.schema) : x.schema ?? r.schema }); }
  out.responses = [...responses.values()].sort((x, y) => x.status - y.status); if (!out.auth && b.auth) { out.auth = b.auth; out.authParam = b.authParam; }
  return out;
}

/** Joins operations that would answer the same request on different hosts; a single server or document can hold only one of them. */
export function byRoute(ops: ApiOp[]): ApiOp[] {
  const out = new Map<string, ApiOp>(); for (const o of ops) { const k = `${o.method} ${o.path}`; const x = out.get(k); out.set(k, x ? { ...join(x, o), id: x.id } : o); } return [...out.values()].sort((a, b) => cmp(a.path, b.path) || METHODS.indexOf(a.method) - METHODS.indexOf(b.method));
}

export const pascal = (s: string) => s.split(/[^A-Za-z0-9]+/).filter(Boolean).map((w) => w[0]!.toUpperCase() + w.slice(1)).join("");
/** `name`, or name2, name3… when it is taken. */
export function unique(name: string, taken: Set<string>): string { let n = name; for (let i = 2; taken.has(n); i++) n = `${name}${i}`; taken.add(n); return n; }

function operationId(o: Omit<ApiOp, "id">): string {
  const parts = o.path.split("/").filter(Boolean); const words = parts.filter((p) => !p.includes("{") && !/^(?:api|rest|v\d+)$/i.test(p)).map((p) => pascal(p.replace(/%[0-9A-F]{2}/gi, " "))).join("").slice(0, 60);
  const last = parts.at(-1)?.match(/\{([^{}]+)\}/)?.[1]; return `${o.method.toLowerCase()}${words || (last ? "" : "Root")}${last ? `By${pascal(last).slice(0, 30) || "Id"}` : ""}`;
}

export function buildModel(inv: Investigation): ApiModel {
  const kinds = new Map(inv.evidence.map((e) => [e.id, e.kind as string])); const all = new Map<string, Omit<ApiOp, "id">>();
  const put = (o: Omit<ApiOp, "id">) => { const k = `${o.method} ${o.origins[0]} ${pathKey(o.path)}`; const x = all.get(k); all.set(k, x ? join(x, o) : o); };
  // sorted before anything is joined, so the order in which the analysis found things cannot show in the result
  const found = inv.endpoints.slice(0, 5000).map((e) => toOp(e, kinds)).filter((o) => o !== null).map((o) => ({ o, s: JSON.stringify(o) })).sort((a, b) => cmp(a.s, b.s)).map((x) => x.o); for (const o of found) put(o);
  // "/api/x" in the code and "https://host/api/x" in a capture are one endpoint when there is only one such host
  const hosted = new Map<string, string[]>(); const route = (o: Omit<ApiOp, "id">) => `${o.method} ${pathKey(o.path)}`; for (const [k, o] of all) if (o.origins[0]) hosted.set(route(o), [...(hosted.get(route(o)) ?? []), k]);
  for (const [k, o] of [...all]) if (!o.origins[0]) { const twins = hosted.get(route(o)); if (twins?.length === 1) { all.delete(k); const t = all.get(twins[0]!)!; all.set(twins[0]!, { ...join(t, o), origins: t.origins }); } }
  // one spelling of each path for all methods and hosts, taken from the best known operation
  const spelling = new Map<string, string>(); for (const o of [...all.values()].sort((a, b) => Number(a.schema === "unknown") - Number(b.schema === "unknown") || b.observed - a.observed || cmp(a.path, b.path))) if (!spelling.has(pathKey(o.path))) spelling.set(pathKey(o.path), o.path);
  const respelled = [...all.values()].map((o) => { const path = spelling.get(pathKey(o.path))!; const from = paramNames(o.path), to = paramNames(path); return { ...o, path, params: o.params.map((p) => (p.in === "path" ? { ...p, name: to[from.indexOf(p.name)] ?? p.name } : p)) }; });
  respelled.sort((a, b) => cmp(a.origins[0]!, b.origins[0]!) || cmp(a.path, b.path) || METHODS.indexOf(a.method) - METHODS.indexOf(b.method));
  const taken = new Set<string>(); const ops = respelled.map((o) => ({ ...o, id: unique(operationId(o), taken) }));
  const known = ops.filter((o) => o.schema !== "unknown").length, seen = ops.reduce((n, o) => n + o.observed, 0), n = ops.length, s = n === 1 ? "" : "s";
  const summary = !n ? "Written by OmniForge RE. No HTTP endpoints were found in this analysis, so there is nothing to describe. Add a HAR capture of the app in use or its OpenAPI document."
    : !known ? `Written by OmniForge RE from addresses alone. No request or response was seen for any of the ${n} endpoint${s}, so parameters, bodies and statuses are not known. Add a HAR capture of the app in use to fill them in.`
      : `${seen ? `Inferred from observed traffic by OmniForge RE (${seen} request${seen === 1 ? "" : "s"})${ops.some((o) => o.schema === "documented") ? " and from supplied API documents" : ""}` : "Written by OmniForge RE from supplied API documents"}. Shapes are known for ${known} of ${n} endpoint${s}. ${seen ? "It shows what was seen, not what the provider promises: fields, statuses and endpoints that did not occur are missing. Recorded values are left out, except the few words that status-like fields took." : "Nothing here was checked against a running server."}`;
  return { name: oneLine(String(inv.name ?? ""), 120) || "API", ops, origins: [...new Set(ops.flatMap((o) => o.origins))].sort(cmp), summary };
}
