/**
 * Shapes of API traffic: JSON values, URLs and OpenAPI schemas turned into structure (types, formats, which fields are always there).
 *
 * Privacy is the point of this file: a captured body is read, turned into a shape and dropped. A shape holds property NAMES, types and
 * formats detected from the values, and nothing of the values themselves, with one exception: a field whose name says it is a state or a
 * kind (`status`, `type`…) may list the few plain lowercase words it took. Keys that are data (ids, e-mails, people) are not names and
 * collapse into `additionalProperties`. A short word used as a key by fewer than four records ({"alice": 3}) cannot be told from a field.
 */
import type { EndpointParam, EndpointShape, JsonShape, JsonType } from "../schema.js";
import { redactSecrets } from "../util/redact.js";

const MAX_DEPTH = 8, MAX_PROPS = 200, MAX_ITEMS = 2000, MAX_ENUM = 8, MIN_ENUM_SAMPLES = 4;
const MAX_BODY = 60_000, MAX_SAMPLES = 20, MAX_PARAMS = 50;
const TYPES: JsonType[] = ["string", "integer", "number", "boolean", "object", "array", "null"];
const own = (o: object | undefined, k: string) => !!o && Object.hasOwn(o, k);
const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const list = (v: unknown): any[] => (Array.isArray(v) ? v : []);

/* ------------------------------ what a string is ------------------------------ */
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DATE = /^\d{4}-(?:0\d|1[0-2])-[0-3]\d$/;
const DATE_TIME = /^\d{4}-(?:0\d|1[0-2])-[0-3]\dT[0-2]\d:[0-5]\d:[0-6]\d(?:\.\d{1,9})?(?:Z|[+-][0-2]\d:[0-5]\d)$/i;
const EMAIL = /^[^\s@/]{1,64}@[^\s@/]{1,190}\.[^\s@/.]{2,24}$/;

function formatOf(s: string): string | undefined {
  if (s.length > 2000) return undefined;
  return UUID.test(s) ? "uuid" : DATE.test(s) ? "date" : DATE_TIME.test(s) ? "date-time" : EMAIL.test(s) ? "email" : /^[a-z][a-z0-9+.-]{1,20}:\/\/[^\s/][^\s]*$/i.test(s) ? "uri" : undefined;
}

/** Is this path segment or property name an identifier of one record rather than a word? */
function isData(s: string): boolean {
  if (/^[+-]?\d+(?:[.,:][+-]?\d+)*$/.test(s) || UUID.test(s) || DATE.test(s) || DATE_TIME.test(s) || EMAIL.test(s)) return true;
  if (/^[0-9a-f]{8,}$/i.test(s) && /\d/.test(s)) return true; // hashes and hex ids
  if (/^[A-Za-z]{1,10}[-_]\d{3,}$/.test(s)) return true; // ORD-1042
  if (s.split(/[^A-Za-z0-9]+/).some((t) => t.length >= 8 && (t.match(/\d+|\D+/g)?.length ?? 0) >= 4)) return true; // a1b2c3… : letters and digits keep alternating
  return s.length >= 16 && redactSecrets(s).found.length > 0;
}

/* ------------------------------ values → shape ------------------------------ */
/** Fields whose values may be listed: the last word of the name says it is a state or a kind. An allow-list, because any other field may hold a person. */
const ENUM_KEY = new Set(["status", "state", "type", "kind", "role", "level", "mode", "category", "priority", "visibility", "currency", "unit", "method", "action", "event", "plan", "tier", "phase", "stage", "severity", "format", "direction", "sort", "order", "theme", "scope", "object", "environment", "channel", "result", "outcome"]);
const SENSITIVE_WORD = /^(?:marital|relationship|health|medical|clinical|gender|sex|sexual|religion|religious|race|ethnic|immigration|citizenship|disability|pregnancy|criminal|user|person|customer|employee)$/;
function mayList(key: string): boolean {
  const words = key.slice(0, 64).replace(/([a-z0-9])([A-Z])/g, "$1_$2").toLowerCase().split(/[^a-z0-9]+/).filter(Boolean); const last = words.at(-1) ?? "";
  return (ENUM_KEY.has(last) || ENUM_KEY.has(last.replace(/s$/, ""))) && !words.some((w) => SENSITIVE_WORD.test(w));
}
/** How often a listable string was seen and which words it took. Kept beside the shapes, never in them, so nothing that is stored or exported can carry it. */
const tallies = new WeakMap<JsonShape, { n: number; seen: Set<string> | null }>();

const typesOf = (s: JsonShape): JsonType[] => (s.type === undefined ? [] : Array.isArray(s.type) ? s.type : [s.type]);
/** Joins types in one fixed order, so merging gives the same answer whichever sample came first. */
function joinTypes(ts: JsonType[]): JsonType | JsonType[] {
  const out = TYPES.filter((t) => ts.includes(t) && !(t === "integer" && ts.includes("number"))); return out.length === 1 ? out[0]! : out;
}

function object(props: Map<string, JsonShape>, required: Iterable<string>, rest: JsonShape | undefined): JsonShape {
  const names = [...props.keys()].sort(); for (const k of names.splice(MAX_PROPS)) rest = rest ? mergeShapes(rest, props.get(k)!) : props.get(k)!;
  const properties: Record<string, JsonShape> = {}; for (const k of names) properties[k] = props.get(k)!;
  const need = [...required].filter((k) => own(properties, k)).sort();
  return { type: "object", ...(names.length ? { properties } : {}), ...(need.length ? { required: need } : {}), ...(rest ? { additionalProperties: rest } : {}) };
}

function infer(value: unknown, key: string, depth: number): JsonShape {
  if (depth > MAX_DEPTH) return {};
  if (value === null) return { type: "null" };
  if (typeof value === "boolean") return { type: "boolean" };
  if (typeof value === "number") return { type: Number.isInteger(value) ? "integer" : "number" };
  if (typeof value === "string") {
    const format = formatOf(value); const s: JsonShape = format ? { type: "string", format } : { type: "string" };
    if (mayList(key)) tallies.set(s, { n: 1, seen: /^[a-z]{2,}(?:[_-][a-z]+)*$/.test(value) && value.length <= 24 ? new Set([value]) : null });
    return s;
  }
  if (Array.isArray(value)) {
    let items: JsonShape | undefined; for (const v of value.slice(0, MAX_ITEMS)) { const s = infer(v, key, depth + 1); items = items ? mergeShapes(items, s) : s; }
    return items ? { type: "array", items } : { type: "array" };
  }
  if (typeof value !== "object") return {};
  const props = new Map<string, JsonShape>(); let rest: JsonShape | undefined; let n = 0;
  const add = (s: JsonShape) => { rest = rest ? mergeShapes(rest, s) : s; };
  for (const k of Object.keys(value)) {
    if (++n > MAX_ITEMS) break;
    const s = infer((value as Record<string, unknown>)[k], k, depth + 1);
    if (k === "__proto__" || !/^[@$A-Za-z_][\w$:@-]{0,63}$/.test(k) || isData(k)) add(s); else props.set(k, s);
  }
  // records of one and the same form under every key: the keys are names of things ({"alice": {…}, "bob": {…}}), not fields
  const forms = new Set([...props.values()].map((s) => (s.type === "object" && Object.keys(s.properties ?? {}).length > 1 ? Object.keys(s.properties!).join() : "")));
  if (props.size >= 4 && forms.size === 1 && !forms.has("")) { for (const s of props.values()) add(s); props.clear(); }
  return object(props, props.keys(), rest);
}

/** The shape of one JSON value. */
export const inferShape = (value: unknown): JsonShape => infer(value, "", 1);

/** A shape both samples fit: fields missing on one side become optional, differing types are listed side by side. */
export function mergeShapes(a: JsonShape, b: JsonShape): JsonShape {
  if (a === b) return a;
  const ta = typesOf(a), tb = typesOf(b); if (!ta.length || !tb.length) return {}; // one side is not known, so the whole is not
  const out: JsonShape = { type: joinTypes([...ta, ...tb]) }; const both = (t: JsonType) => ta.includes(t) && tb.includes(t), from = (t: JsonType) => (ta.includes(t) ? a : b);
  if (ta.includes("string") || tb.includes("string")) {
    const one = from("string"); const format = both("string") ? (a.format === b.format ? a.format : undefined) : one.format; if (format) out.format = format;
    const x = tallies.get(a), y = tallies.get(b);
    if (both("string")) {
      if (x && y) { const seen = x.seen && y.seen ? new Set([...x.seen, ...y.seen]) : null; const t = { n: x.n + y.n, seen: seen && seen.size <= MAX_ENUM ? seen : null }; tallies.set(out, t); if (t.seen && t.seen.size > 1 && t.n >= MIN_ENUM_SAMPLES) out.enum = [...t.seen].sort(); }
      else if (a.enum && b.enum) { const all = [...new Set([...a.enum, ...b.enum])].sort(); if (all.length <= 50) out.enum = all; }
    } else { const t = tallies.get(one); if (t) tallies.set(out, t); if (one.enum) out.enum = one.enum; }
    if (out.enum && typesOf(out).some((t) => t !== "string" && t !== "null")) delete out.enum; // an enum would forbid the other types
  }
  if (ta.includes("array") || tb.includes("array")) { const items = both("array") ? (a.items && b.items ? mergeShapes(a.items, b.items) : a.items ?? b.items) : from("array").items; if (items) out.items = items; }
  if (both("object")) {
    const props = new Map<string, JsonShape>(); const pa = a.properties ?? {}, pb = b.properties ?? {};
    for (const k of new Set([...Object.keys(pa), ...Object.keys(pb)])) props.set(k, own(pa, k) && own(pb, k) ? mergeShapes(pa[k]!, pb[k]!) : (own(pa, k) ? pa[k]! : pb[k]!));
    const rest = a.additionalProperties && b.additionalProperties ? mergeShapes(a.additionalProperties, b.additionalProperties) : a.additionalProperties ?? b.additionalProperties;
    const { type: _t, ...o } = object(props, (a.required ?? []).filter((k) => b.required?.includes(k)), rest); Object.assign(out, o);
  } else if (ta.includes("object") || tb.includes("object")) {
    const o = from("object"); if (o.properties) out.properties = o.properties; if (o.required) out.required = o.required; if (o.additionalProperties) out.additionalProperties = o.additionalProperties;
  }
  return out;
}

/* ------------------------------ schemas → shape ------------------------------ */
interface SchemaCtx { root?: unknown; nodes: number; cut?: boolean; refs: string[] }

/** Local references only (`#/components/…`), resolved on own properties. */
function deref(v: unknown, c: SchemaCtx): unknown {
  const seen = new Set<string>();
  while (isObj(v) && typeof v.$ref === "string") {
    const ref = v.$ref; if (!ref.startsWith("#/") || seen.has(ref) || seen.size > 20) return undefined; seen.add(ref);
    v = c.root; for (const part of ref.slice(2).split("/").slice(0, 20)) { const k = decode(part).replace(/~1/g, "/").replace(/~0/g, "~"); if (!v || typeof v !== "object" || !Object.hasOwn(v, k)) return undefined; v = (v as Record<string, unknown>)[k]; }
  }
  return v;
}

function fromSchema(raw: unknown, c: SchemaCtx, depth: number): JsonShape {
  if (--c.nodes < 0) { c.cut = true; return {}; }
  if (!isObj(raw) || depth > MAX_DEPTH) return {};
  if (typeof raw.$ref === "string") {
    const ref = raw.$ref; const target = deref(raw, c); if (!isObj(target)) return {};
    if (c.refs.includes(ref)) return target.type === "object" || isObj(target.properties) || Array.isArray(target.allOf) ? { type: "object" } : {}; // a type that contains itself
    c.refs.push(ref); const s = fromSchema(target, c, depth); c.refs.pop(); return s;
  }
  const given = (Array.isArray(raw.type) ? raw.type : [raw.type]).filter((t): t is JsonType => TYPES.includes(t as JsonType));
  const words = "const" in raw ? [raw.const] : Array.isArray(raw.enum) ? raw.enum : undefined;
  if (!given.length) { if (isObj(raw.properties) || isObj(raw.additionalProperties)) given.push("object"); else if (isObj(raw.items)) given.push("array"); else if (words?.length && words.every((w) => typeof w === "string")) given.push("string"); }
  if (given.length && raw.nullable === true) given.push("null");
  let out: JsonShape = given.length ? { type: joinTypes(given) } : {};
  if (given.includes("string")) {
    if (typeof raw.format === "string" && /^[A-Za-z][\w.-]{0,30}$/.test(raw.format)) out.format = raw.format;
    const w = words?.filter((x) => x !== null);
    if (w?.length && w.length <= 50 && given.every((t) => t === "string" || t === "null") && w.every((x) => typeof x === "string" && x.length <= 80 && !redactSecrets(x).found.length)) out.enum = [...new Set(w as string[])].sort();
  }
  if (given.includes("array") && isObj(raw.items)) out.items = fromSchema(raw.items, c, depth + 1);
  if (given.includes("object")) {
    const props = new Map<string, JsonShape>(); const all = isObj(raw.properties) ? Object.keys(raw.properties) : []; let more = all.length > MAX_PROPS;
    for (const k of all.slice(0, MAX_PROPS)) if (c.nodes <= 0) { c.cut = more = true; break; } else if (k !== "__proto__" && k.length <= 200) props.set(k, fromSchema((raw.properties as Record<string, unknown>)[k], c, depth + 1));
    const { type: _t, ...o } = object(props, list(raw.required).filter((k) => typeof k === "string"), more ? {} : isObj(raw.additionalProperties) ? fromSchema(raw.additionalProperties, c, depth + 1) : undefined); Object.assign(out, o);
  }
  // allOf: everything holds at once; oneOf/anyOf: whatever fits all the variants
  for (const part of list(raw.allOf).slice(0, 20)) {
    const s = fromSchema(part, c, depth); if (!typesOf(s).length) continue;
    if (out.type !== "object" || s.type !== "object") { if (!typesOf(out).length) out = s; continue; }
    const props = new Map([...Object.entries(out.properties ?? {}), ...Object.entries(s.properties ?? {})]); const rest = out.additionalProperties ?? s.additionalProperties;
    out = object(props, new Set([...(out.required ?? []), ...(s.required ?? [])]), rest);
  }
  const variants = [...list(raw.oneOf), ...list(raw.anyOf)].slice(0, 20).map((v) => fromSchema(v, c, depth));
  if (variants.length && !typesOf(out).length) { out = variants.reduce(mergeShapes); if (raw.nullable === true) out = mergeShapes(out, { type: "null" }); }
  return out;
}

/** A shape rebuilt from untrusted data (an imported project): only what a shape may hold, within its limits. */
export const cleanShape = (x: unknown): JsonShape => fromSchema(x, { nodes: 5000, refs: [] }, 1);

/* ------------------------------ paths and parameters ------------------------------ */
const decode = (s: string) => { try { return decodeURIComponent(s); } catch { return s; } };
const singular = (w: string) => w.replace(/ies$/, "y").replace(/(ss|sh|ch|x)es$/, "$1").replace(/([^su])s$/, "$1");
const camel = (w: string) => w.split(/[^A-Za-z0-9]+/).filter(Boolean).map((p, i) => (i ? p[0]!.toUpperCase() : p[0]!.toLowerCase()) + p.slice(1)).join("");
const PLACEHOLDER = /^(?::([A-Za-z_]\w*)\??|<(?:[^<>:]*:)?([^<>:]+)>|\[(?:\.\.\.)?([^[\]]+)\]|\$\{([^{}]*)\})$/;
export const PARAM_IN_PATH = /\{([^{}/]{1,100})\}/g;

/**
 * `/users/42/orders/7` → `/users/{userId}/orders/{orderId}`. Placeholders written by code or a specification keep their names.
 * `keys`: words the API itself named as a record's key (see readSample), which are data although they look like words.
 */
export function templatePath(path: string, keys?: ReadonlySet<string>): { template: string; params: EndpointParam[] } {
  const params: EndpointParam[] = []; const used = new Set<string>(); let before = "";
  const name = (base: string, type: EndpointParam["type"] = "string", format?: string) => {
    let n = base; for (let i = 2; used.has(n); i++) n = `${base}${i}`; used.add(n);
    params.push({ name: n, in: "path", type, ...(format ? { format } : {}), required: true }); return `{${n}}`;
  };
  const template = path.slice(0, 2000).split("/").slice(0, 60).map((raw) => {
    const s = decode(raw); if (!s) return raw;
    const word = before && !/^(?:api|rest|v\d+)$/i.test(before) ? camel(singular(before)) : ""; const id = word && /^[a-z]/.test(word) ? `${word}Id` : "id";
    if (/\{[^{}]+\}/.test(s)) { before = ""; return s.replace(PARAM_IN_PATH, (_m, n: string) => name(n)); }
    const m = s.match(PLACEHOLDER); const given = m && (m[1] ?? m[2] ?? m[3] ?? m[4] ?? "").replace(/[^\w-]+/g, "");
    if (m) { before = ""; return name(!given || given === "param" ? id : given); } // ":param" is how analyze/js.ts writes a template literal's hole
    const stem = s.replace(/\.(?:json|xml)$/i, "");
    if (!isData(stem) && !/\s/.test(s) && !keys?.has(s) && !(s.length >= 16 && /\d/.test(s) && /[a-z]/.test(s) && /[A-Z]/.test(s))) { before = s; return raw; }
    before = ""; if (DATE.test(s)) return name("date", "string", "date");
    return /^\d{1,15}$/.test(s) ? name(id, "integer") : name(id, "string", UUID.test(s) ? "uuid" : EMAIL.test(s) ? "email" : undefined);
  }).join("/");
  return { template, params };
}

/** The type of a value that travels as text (query strings, form fields). */
function textShape(v: string): JsonShape { return /^-?\d{1,15}$/.test(v) ? { type: "integer" } : /^-?\d{1,15}\.\d{1,15}$/.test(v) ? { type: "number" } : /^(?:true|false)$/.test(v) ? { type: "boolean" } : infer(v, "", 1); }
function paramType(s: JsonShape): Pick<EndpointParam, "type" | "format"> { const t = typesOf(s).filter((x) => x !== "null"); return t.length === 1 && /^(?:integer|number|boolean)$/.test(t[0]!) ? { type: t[0] as EndpointParam["type"] } : { type: "string", ...(t.length === 1 && s.format ? { format: s.format } : {}) }; }
const isFieldName = (k: string) => /^[@$A-Za-z_][\w$:@.[\]-]{0,63}$/.test(k) && !isData(k);
const contentType = (v: unknown) => { const t = typeof v === "string" ? v.split(";")[0]!.trim().toLowerCase() : ""; return /^[\w.+-]{1,60}\/[\w.+-]{1,80}$/.test(t) ? t : undefined; };

/* ------------------------------ recorded traffic ------------------------------ */
/** One request of a capture with every value already dropped. */
export interface TrafficSample {
  method: string; url: URL; status: number;
  query: Map<string, JsonShape>; headers: string[]; auth?: EndpointShape["auth"];
  request?: { contentType: string; schema: JsonShape }; response?: { contentType?: string; schema?: JsonShape };
  /** Path words the response names as the record's own key. In memory only. */
  keys: string[];
  /** A body was over the size limit. */
  tooLarge: boolean;
}

const KEY_FIELD = /^(?:id|uuid|slug|key|code|login|name|handle|user_?name|screen_?name)$/i;
const API_KEY = /^(?:x-)?(?:[a-z]+-)?(?:api-?key|auth-token|access-token|token)$/i;
const API_KEY_QUERY = /^(?:api_?key|key|access_?token|auth_?token|token)$/i;

function readBody(text: unknown, encoding: unknown): { value?: unknown; tooLarge?: boolean } {
  if (typeof text !== "string" || !text) return {};
  if (text.length > (encoding === "base64" ? MAX_BODY * 1.4 : MAX_BODY)) return { tooLarge: true };
  try { return { value: JSON.parse(encoding === "base64" ? new TextDecoder().decode(Uint8Array.from(atob(text), (ch) => ch.charCodeAt(0))) : text) }; } catch { return {}; }
}

/** Reads one HAR entry. `bodies` false: count it and read its parameters only. */
export function readSample(entry: any, method: string, url: URL, bodies: boolean): TrafficSample {
  const req = isObj(entry?.request) ? (entry.request as any) : {}, res = isObj(entry?.response) ? (entry.response as any) : {};
  const status = Number(res.status); const out: TrafficSample = { method, url, status: Number.isInteger(status) && status >= 100 && status <= 599 ? status : 0, query: new Map(), headers: [], keys: [], tooLarge: false };
  let n = 0; for (const [k, v] of url.searchParams) { if (++n > MAX_PARAMS) break; if (isFieldName(k)) out.query.set(k, textShape(v)); }
  for (const h of list(req.headers).slice(0, 200)) {
    const name = typeof h?.name === "string" ? h.name : ""; const value = typeof h?.value === "string" ? h.value : "";
    if (/^authorization$/i.test(name)) out.auth = /^bearer\s/i.test(value) ? "bearer" : /^basic\s/i.test(value) ? "basic" : /^digest\s/i.test(value) ? "digest" : "other";
    else if (/^(?:x-[a-z][\w-]{0,58}|api-?key)$/i.test(name) && !/^x-(?:requested-with|client-data|forwarded-.*|devtools-.*)$/i.test(name) && !isData(name) && out.headers.length < 20) out.headers.push(name);
  }
  if (!out.auth) out.auth = out.headers.some((h) => API_KEY.test(h)) ? "api-key-header" : [...out.query.keys()].some((k) => API_KEY_QUERY.test(k)) ? "api-key-query" : list(req.cookies).some((c) => typeof c?.name === "string" && /sess|sid$|auth|token|jwt|login/i.test(c.name)) ? "cookie" : undefined;
  const resType = contentType(res.content?.mimeType); if (resType) out.response = { contentType: resType };
  const post = isObj(req.postData) ? (req.postData as any) : undefined; const reqType = contentType(post?.mimeType);
  if (post && (reqType || post.text)) out.request = { contentType: reqType ?? "application/octet-stream", schema: {} };
  if (!bodies) return out;
  if (post && out.request) {
    if (/x-www-form-urlencoded|multipart\/form-data/.test(out.request.contentType)) {
      const fields = new Map<string, JsonShape>(); const pairs: [string, string][] = Array.isArray(post.params) ? post.params.map((p: any) => [String(p?.name ?? ""), String(p?.value ?? "")]) : /urlencoded/.test(out.request.contentType) && typeof post.text === "string" && post.text.length <= MAX_BODY ? [...new URLSearchParams(post.text)] : [];
      for (const [k, v] of pairs.slice(0, MAX_PROPS)) if (isFieldName(k)) fields.set(k, textShape(v));
      if (fields.size) out.request.schema = object(fields, fields.keys(), undefined);
    } else if (!reqType || /json|text\/plain/.test(reqType)) {
      const b = readBody(post.text, undefined); if (b.tooLarge) out.tooLarge = true;
      if (b.value !== undefined) { out.request.schema = inferShape(b.value); if (!reqType) out.request.contentType = "application/json"; }
    }
  }
  if (!resType || /json|text\/plain/.test(resType)) {
    const b = readBody(res.content?.text, res.content?.encoding); if (b.tooLarge && /json/.test(resType ?? "")) out.tooLarge = true;
    if (b.value !== undefined && (resType || typeof b.value === "object")) {
      out.response = { contentType: resType ?? "application/json", schema: inferShape(b.value) };
      const words = new Set(url.pathname.split("/").map(decode).filter((s) => s.length > 1)); const top = isObj(b.value) ? [b.value, ...["data", "result", "item"].map((k) => (b.value as any)[k]).filter(isObj)] : [];
      for (const o of top) for (const [k, v] of Object.entries(o)) if (typeof v === "string" && KEY_FIELD.test(k) && words.has(v)) out.keys.push(v);
    }
  }
  return out;
}

/** Collects the requests of one capture and joins those that go to the same endpoint. */
export class TrafficShapes {
  private samples: TrafficSample[] = []; private read = new Map<string, number>();
  add(entry: any, method: string, url: URL) {
    const key = `${method} ${url.origin}${templatePath(url.pathname).template}`; const n = this.read.get(key) ?? 0; this.read.set(key, n + 1);
    this.samples.push(readSample(entry, method, url, n < MAX_SAMPLES));
  }
  get tooLarge() { return this.samples.filter((s) => s.tooLarge).length; }
  endpoints(): { method: string; origin: string; shape: EndpointShape }[] {
    const keys = new Map<string, Set<string>>(); for (const s of this.samples) for (const k of s.keys) (keys.get(s.url.origin) ?? keys.set(s.url.origin, new Set()).get(s.url.origin)!).add(k);
    const groups = new Map<string, { origin: string; template: string; path: EndpointParam[]; all: TrafficSample[] }>();
    for (const s of this.samples) {
      const t = templatePath(s.url.pathname, keys.get(s.url.origin)); const key = `${s.method} ${s.url.origin}${t.template}`; const g = groups.get(key);
      if (!g) groups.set(key, { origin: s.url.origin, template: t.template, path: t.params, all: [s] });
      else { g.all.push(s); g.path = g.path.map((p, i) => (p.type === t.params[i]?.type && p.format === t.params[i]?.format ? p : { name: p.name, in: "path", type: "string", required: true })); }
    }
    return [...groups.values()].map((g) => ({ method: g.all[0]!.method, origin: g.origin, shape: joinSamples(g.template, g.path, g.all) }));
  }
}

function joinSamples(pathTemplate: string, path: EndpointParam[], all: TrafficSample[]): EndpointShape {
  const query = new Map<string, { s: JsonShape; n: number }>(), headers = new Map<string, { name: string; n: number }>(); const responses = new Map<number, { contentType?: string; schema?: JsonShape }>();
  let request: EndpointShape["request"]; const auth = new Map<NonNullable<EndpointShape["auth"]>, number>();
  for (const s of all) {
    for (const [k, v] of s.query) { const q = query.get(k); query.set(k, q ? { s: mergeShapes(q.s, v), n: q.n + 1 } : { s: v, n: 1 }); }
    for (const h of new Set(s.headers)) { const k = h.toLowerCase(); headers.set(k, { name: headers.get(k)?.name ?? h, n: (headers.get(k)?.n ?? 0) + 1 }); }
    if (s.auth) auth.set(s.auth, (auth.get(s.auth) ?? 0) + 1);
    if (s.request) request = !request || !typesOf(request.schema).length ? s.request : s.request.contentType === request.contentType && typesOf(s.request.schema).length ? { contentType: request.contentType, schema: mergeShapes(request.schema, s.request.schema) } : request;
    if (s.status) { const r = responses.get(s.status); const x = s.response; responses.set(s.status, !r ? { ...x } : { contentType: r.contentType ?? x?.contentType, schema: r.schema && x?.schema ? mergeShapes(r.schema, x.schema) : r.schema ?? x?.schema }); }
  }
  const params: EndpointParam[] = [...path, ...[...query].sort(([a], [b]) => (a < b ? -1 : 1)).slice(0, MAX_PARAMS).map(([name, q]) => ({ name, in: "query" as const, ...paramType(q.s), required: q.n === all.length })), ...[...headers].sort(([a], [b]) => (a < b ? -1 : 1)).slice(0, 20).map(([, h]) => ({ name: h.name, in: "header" as const, type: "string" as const, required: h.n === all.length }))];
  const top = [...auth].sort((a, b) => b[1] - a[1])[0]?.[0];
  return { pathTemplate, params, ...(request ? { request } : {}), responses: [...responses].sort((a, b) => a[0] - b[0]).map(([status, r]) => ({ status, ...(r.contentType ? { contentType: r.contentType } : {}), ...(r.schema ? { schema: r.schema } : {}) })), ...(top ? { auth: top } : {}), samples: all.length };
}

/* ------------------------------ OpenAPI / Swagger documents ------------------------------ */
/** Reads operations of one document. The work is bounded for the document as a whole, so references cannot unfold without end. */
export class DocumentShapes {
  private c: SchemaCtx; private left = 150_000;
  constructor(private doc: any) { this.c = { root: doc, nodes: 0, refs: [] }; }
  /** Some schema was too large to unfold completely; the rest of it reads as "not known". */
  get cut() { return !!this.c.cut; }
  private schema(s: unknown): JsonShape { const n = Math.min(3000, this.left); this.c.nodes = n; const out = fromSchema(s, this.c, 1); this.left -= n - Math.max(0, this.c.nodes); return out; }
  private content(body: any): { contentType: string; schema?: JsonShape } | undefined {
    if (!isObj(body?.content)) return undefined; const types = Object.keys(body.content).filter((t) => contentType(t)); const t = types.find((x) => /json/i.test(x)) ?? types[0]; if (!t) return undefined;
    const s = (body.content as any)[t]?.schema; return { contentType: contentType(t)!, ...(s ? { schema: this.schema(s) } : {}) };
  }
  operation(pathTemplate: string, item: any, op: any): EndpointShape {
    const params = new Map<string, EndpointParam>(); const form = new Map<string, JsonShape>(); const formNeeds: string[] = []; let request: EndpointShape["request"];
    for (const raw of [...list(item?.parameters), ...list(op?.parameters)].slice(0, 200)) {
      const p = deref(raw, this.c) as any; if (!isObj(p)) continue;
      if (p.in === "body") { request = { contentType: contentType(list(op.consumes)[0] ?? list(this.doc.consumes)[0]) ?? "application/json", schema: this.schema(p.schema) }; continue; }
      if (typeof p.name !== "string" || !p.name || p.name.length > 100) continue;
      const s = this.schema(p.schema ?? p);
      if (p.in === "formData") { form.set(p.name, s.type ? s : { type: "string" }); if (p.required === true) formNeeds.push(p.name); }
      else if (p.in === "path" || p.in === "query" || p.in === "header") params.set(`${p.in} ${p.name}`, { name: p.name, in: p.in, ...paramType(s), required: p.in === "path" || p.required === true });
    }
    if (form.size) request = { contentType: contentType(list(op.consumes)[0]) ?? "application/x-www-form-urlencoded", schema: object(form, formNeeds, undefined) };
    const body = this.content(deref(op?.requestBody, this.c)); if (body) request = { contentType: body.contentType, schema: body.schema ?? {} };
    const responses: EndpointShape["responses"] = [];
    for (const [code, raw] of Object.entries(isObj(op?.responses) ? op.responses : {}).slice(0, 40)) {
      if (!/^[1-5]\d\d$/.test(code)) continue; const r = deref(raw, this.c) as any; const v2 = isObj(r?.schema) ? { contentType: contentType(list(op.produces)[0] ?? list(this.doc.produces)[0]) ?? "application/json", schema: this.schema(r.schema) } : undefined;
      responses.push({ status: Number(code), ...(this.content(r) ?? v2) });
    }
    const auth = this.auth(op); if (auth?.param) params.set(`${auth.param.in} ${auth.param.name}`, auth.param);
    return { pathTemplate, params: [...params.values()].slice(0, MAX_PARAMS), ...(request ? { request } : {}), responses: responses.sort((a, b) => a.status - b.status), ...(auth ? { auth: auth.scheme } : {}), samples: 0 };
  }
  private auth(op: any): { scheme: NonNullable<EndpointShape["auth"]>; param?: EndpointParam } | undefined {
    const first = list(op?.security ?? this.doc.security).find((s) => isObj(s) && Object.keys(s).length); if (!first) return undefined;
    const all = this.doc.components?.securitySchemes ?? this.doc.securityDefinitions; const n = Object.keys(first)[0]!; const s = isObj(all) && own(all, n) ? (deref(all[n], this.c) as any) : undefined; if (!isObj(s)) return undefined;
    if (s.type === "apiKey" && typeof s.name === "string" && (s.in === "header" || s.in === "query")) return { scheme: s.in === "header" ? "api-key-header" : "api-key-query", param: { name: s.name.slice(0, 100), in: s.in, type: "string", required: true } };
    const http = String(s.scheme ?? "").toLowerCase();
    return { scheme: s.type === "apiKey" ? "cookie" : s.type === "basic" || http === "basic" ? "basic" : http === "bearer" ? "bearer" : http === "digest" ? "digest" : s.type === "oauth2" || s.type === "openIdConnect" ? "oauth2" : "other" };
  }
}

/* ------------------------------ reading a shape ------------------------------ */
export interface ShapeLine { depth: number; name: string; type: string; optional: boolean }

function typeLabel(s: JsonShape): string {
  const items = s.items && typesOf(s.items).length === 1 ? { object: "objects", string: "strings", integer: "integers", number: "numbers", boolean: "booleans", array: "lists", null: "nulls" }[typesOf(s.items)[0]!] : s.items && typesOf(s.items).length ? "mixed values" : "";
  return typesOf(s).map((t) => (t === "array" ? (items ? `list of ${items}` : "list") : t === "string" && s.enum ? s.enum.map((e) => `“${e}”`).join(" or ") : t === "string" && s.format ? `string (${s.format})` : t)).join(" or ") || "not known";
}

/** A shape as an indented list of fields, for people. */
export function shapeLines(shape: JsonShape, max = 200): ShapeLine[] {
  const out: ShapeLine[] = [];
  const add = (s: JsonShape, name: string, optional: boolean, depth: number) => {
    if (out.length >= max || depth > 2 * MAX_DEPTH) return; out.push({ depth, name, type: typeLabel(s), optional });
    let o = s; for (let i = 0; i < MAX_DEPTH && o.items && !o.properties; i++) o = o.items; // the fields of a list's items belong right under it
    for (const [k, v] of Object.entries(o.properties ?? {})) add(v, k, !o.required?.includes(k), depth + 1);
    if (o.additionalProperties) add(o.additionalProperties, "[any key]", false, depth + 1);
  };
  add(shape, "", false, 0); return out;
}
