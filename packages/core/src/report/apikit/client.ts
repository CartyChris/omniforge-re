/** One TypeScript file without dependencies: types for every known shape and a small fetch client per host. */
import type { Investigation, JsonShape } from "../../schema.js";
import { buildModel, oneLine, pascal, unique, type ApiOp } from "./model.js";

/** Everything that comes from the analysed app enters the file as a JSON string or, checked, as an identifier. */
export const lit = (v: unknown) => JSON.stringify(v).replace(/[\u007f-\u009f\u2028\u2029]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, "0")}`);
export const comment = (s: string, max?: number) => oneLine(s, max).replace(/\*\//g, "* /");
const key = (k: string) => (/^[A-Za-z_$][\w$]*$/.test(k) ? k : lit(k));

function tsType(s: JsonShape, pad: string): string {
  const types = [s.type ?? []].flat(); if (!types.length) return "unknown";
  return [...new Set(types.map((t) => {
    if (t === "string") return s.enum ? s.enum.map(lit).join(" | ") : "string"; if (t === "integer" || t === "number") return "number"; if (t === "boolean" || t === "null") return t;
    if (t === "array") return `Array<${s.items ? tsType(s.items, pad) : "unknown"}>`;
    const rows = Object.entries(s.properties ?? {}).map(([k, v]) => `${pad}  ${key(k)}${s.required?.includes(k) ? "" : "?"}: ${tsType(v, `${pad}  `)};\n`); if (!rows.length) return `Record<string, ${s.additionalProperties ? tsType(s.additionalProperties, pad) : "unknown"}>`;
    return `{\n${rows.join("")}${s.additionalProperties ? `${pad}  [key: string]: unknown;\n` : ""}${pad}}`;
  }))].join(" | ");
}

const RUNTIME = `export interface ClientOptions {
  /** Another host, for example the mock server. */
  baseUrl?: string;
  /** Bearer token. */
  token?: string;
  username?: string;
  password?: string;
  apiKey?: string;
  /** Sent with every request. */
  headers?: Record<string, string>;
  fetch?: (url: string, init: RequestInit) => Promise<Response>;
}

/** An answer outside 200-299. \`body\` is the parsed JSON, or the text. */
export class ApiError extends Error {
  status: number;
  body: unknown;
  constructor(status: number, body: unknown) { super("The server answered " + status); this.name = "ApiError"; this.status = status; this.body = body; }
}

type Values = Record<string, string | number | boolean | undefined>;
interface Call { method: string; url: string; query?: Values; headers?: Values; body?: unknown; type?: string; auth?: "bearer" | "basic" | "cookie" | { in: string; name: string }; signal?: AbortSignal }
const seg = (v: string | number | boolean) => encodeURIComponent(String(v));

class BaseClient {
  private base: string;
  private options: ClientOptions;
  constructor(base: string, options: ClientOptions) { this.base = (options.baseUrl ?? base).replace(/\\/+$/, ""); this.options = options; }
  protected async call(c: Call): Promise<any> {
    const o = this.options; const query = new URLSearchParams(); const headers: Record<string, string> = { ...o.headers };
    for (const [k, v] of Object.entries(c.query ?? {})) if (v !== undefined) query.append(k, String(v));
    for (const [k, v] of Object.entries(c.headers ?? {})) if (v !== undefined) headers[k] = String(v);
    if (c.auth === "bearer" && o.token) headers.authorization = "Bearer " + o.token;
    if (c.auth === "basic" && o.username !== undefined) headers.authorization = "Basic " + btoa(String.fromCharCode(...new TextEncoder().encode(o.username + ":" + (o.password ?? ""))));
    if (typeof c.auth === "object" && o.apiKey) { if (c.auth.in === "query") query.set(c.auth.name, o.apiKey); else headers[c.auth.name] = o.apiKey; }
    const init: RequestInit & { headers: Record<string, string> } = { method: c.method, headers }; if (c.signal) init.signal = c.signal; if (c.auth === "cookie") init.credentials = "include";
    if (c.body !== undefined) {
      if (c.type === "json") { headers["content-type"] = "application/json"; init.body = JSON.stringify(c.body); }
      else if (c.type === "form") init.body = new URLSearchParams(Object.entries(c.body as Values).filter(([, v]) => v !== undefined).map(([k, v]) => [k, String(v)]));
      else init.body = c.body as BodyInit;
    }
    const q = query.toString(); const r = await (o.fetch ?? fetch)(this.base + c.url + (q ? "?" + q : ""), init);
    const text = await r.text(); let body: unknown = text || undefined;
    if (text && /json/i.test(r.headers.get("content-type") ?? "")) try { body = JSON.parse(text); } catch { /* not JSON after all: keep the text */ }
    if (!r.ok) throw new ApiError(r.status, body);
    return body;
  }
}
`;

function method(o: ApiOp, types: string[]): string {
  const T = pascal(o.id); const kind = !o.request ? "" : /json/.test(o.request.contentType) ? "json" : /urlencoded/.test(o.request.contentType) ? "form" : "raw";
  const good = o.responses.filter((r) => r.status >= 200 && r.status < 300); const parts = good.map((r) => (r.schema ? tsType(r.schema, "") : r.status === 204 || r.status === 205 || !r.contentType ? "undefined" : /json/.test(r.contentType) ? "unknown" : "string"));
  let answer = "unknown"; if (parts.length) { types.push(`export type ${T}Response = ${[...new Set(parts)].join(" | ")};`); answer = `${T}Response`; }
  if (kind && kind !== "raw") types.push(`export type ${T}Request = ${tsType(o.request!.schema, "")};`);
  const group = (where: string) => o.params.filter((p) => p.in === where && p !== o.authParam); const fields: string[] = []; let need = false;
  for (const [name, ps] of [["path", group("path")], ["query", group("query")], ["headers", group("header")]] as const) if (ps.length) { const must = ps.some((p) => p.required); need ||= must; fields.push(`${name}${must ? "" : "?"}: { ${ps.map((p) => `${key(p.name)}${p.required ? "" : "?"}: ${p.in === "path" ? "string | number" : p.type === "integer" ? "number" : p.type}`).join("; ")} }`); }
  if (kind) { need = true; fields.push(`body: ${kind === "raw" ? "BodyInit" : `${T}Request`}`); }
  const path: string[] = []; let at = 0; for (const m of o.path.matchAll(/\{([^{}]+)\}/g)) { path.push(lit(o.path.slice(at, m.index)), `seg(args.path[${lit(m[1])}])`); at = m.index + m[0].length; } if (at < o.path.length) path.push(lit(o.path.slice(at)));
  const auth = o.authParam ? `{ in: ${lit(o.authParam.in)}, name: ${lit(o.authParam.name)} }` : o.auth === "oauth2" ? '"bearer"' : o.auth === "bearer" || o.auth === "basic" || o.auth === "cookie" ? lit(o.auth) : "";
  const call = [`method: ${lit(o.method)}`, `url: ${path.join(" + ")}`, ...(group("query").length ? ["query: args.query"] : []), ...(group("header").length ? ["headers: args.headers"] : []), ...(kind ? ["body: args.body", `type: ${lit(kind)}`] : []), ...(auth ? [`auth: ${auth}`] : []), "signal"];
  const known = o.schema === "unknown" ? "Only the address is known" : o.observed ? `Seen ${o.observed} time${o.observed === 1 ? "" : "s"}, answered ${o.responses.map((r) => r.status).join(", ") || "nothing"}` : "From the supplied document";
  return `  /** ${comment(`${o.method} ${o.path}`)}. ${known}${o.methodAssumed ? "; the method is a guess" : ""}${o.auth === "digest" || o.auth === "other" ? "; set its authorization through options.headers" : ""}. */\n  ${o.id}(${fields.length ? `args: { ${fields.join("; ")} }${need ? "" : " = {}"}, ` : ""}signal?: AbortSignal): Promise<${answer}> {\n    return this.call({ ${call.join(", ")} });\n  }\n`;
}

export function toTsClient(inv: Investigation): string {
  const m = buildModel(inv); const types: string[] = []; const taken = new Set(["BaseClient"]);
  const classes = m.origins.map((origin) => {
    const host = origin ? pascal(new URL(origin).host) : "Api"; const name = unique(`${/^\d/.test(host) ? "Host" : ""}${host || "Host"}Client`, taken);
    return `/** ${origin ? comment(origin) : "The host is not known: pass baseUrl"}. */\nexport class ${name} extends BaseClient {\n  constructor(options: ClientOptions = {}) { super(${lit(origin)}, options); }\n${m.ops.filter((o) => o.origins.includes(origin)).map((o) => `\n${method(o, types)}`).join("")}}\n`;
  });
  return `/**\n * ${comment(m.name)}: API client.\n * ${comment(m.summary, 2000)}\n */\n/* eslint-disable */\n\n${RUNTIME}\n${types.length ? `${types.join("\n\n")}\n\n` : ""}${classes.join("\n")}`;
}
