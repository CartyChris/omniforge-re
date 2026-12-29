/** OpenAPI 3.1 document of the endpoints, as an object and as YAML. */
import type { Investigation, JsonShape } from "../../schema.js";
import { buildModel, byRoute, type ApiOp } from "./model.js";

type Json = Record<string, any>;

/** A shape is JSON Schema already, except that an enum has to name null itself. */
function schema(s: JsonShape): Json {
  const out: Json = {}; if (s.type !== undefined) out.type = s.type; if (s.format) out.format = s.format;
  if (s.enum) out.enum = Array.isArray(s.type) && s.type.includes("null") ? [...s.enum, null] : s.enum;
  if (s.properties) out.properties = Object.fromEntries(Object.entries(s.properties).map(([k, v]) => [k, schema(v)]));
  if (s.required) out.required = s.required; if (s.additionalProperties) out.additionalProperties = schema(s.additionalProperties); if (s.items) out.items = schema(s.items);
  return out;
}

function security(o: ApiOp): [string, Json] | undefined {
  switch (o.auth) {
    case undefined: return undefined;
    case "basic": case "digest": return [`${o.auth}Auth`, { type: "http", scheme: o.auth }];
    case "api-key-header": case "api-key-query": return [o.authParam!.name.replace(/[^\w.-]/g, "_"), { type: "apiKey", in: o.authParam!.in, name: o.authParam!.name }];
    case "cookie": return ["cookieAuth", { type: "apiKey", in: "cookie", name: "session", description: "A session cookie was sent. Its name was not kept; put the real one here." }];
    case "oauth2": return ["oauth", { type: "http", scheme: "bearer", description: "The document asks for OAuth 2 or OpenID Connect; the access token is sent as a bearer token." }];
    case "other": return ["authorization", { type: "apiKey", in: "header", name: "Authorization", description: "A scheme that OpenAPI has no name for." }];
    default: return ["bearerAuth", { type: "http", scheme: "bearer" }];
  }
}

export function toOpenApi(inv: Investigation): Json {
  const m = buildModel(inv); const paths: Json = {}; const schemes: Json = {}; const servers = (os: string[]) => os.map((o) => ({ url: o || "/" }));
  for (const o of byRoute(m.ops)) {
    const auth = security(o); if (auth) schemes[auth[0]] = auth[1];
    const responses = Object.fromEntries(o.responses.map((r) => [String(r.status), { description: o.observed ? "Seen in the recorded traffic" : "Listed in the supplied document", ...(r.contentType ? { content: { [r.contentType]: r.schema ? { schema: schema(r.schema) } : {} } } : {}) }]));
    (paths[o.path] ??= {})[o.method.toLowerCase()] = {
      operationId: o.id, ...(m.origins.length > 1 ? { servers: servers(o.origins) } : {}),
      ...(auth ? { security: [{ [auth[0]]: [] }] } : {}),
      parameters: o.params.filter((p) => p !== o.authParam).map((p) => ({ name: p.name, in: p.in, required: p.required, schema: { type: p.type, ...(p.format ? { format: p.format } : {}) } })),
      ...(o.request ? { requestBody: { content: { [o.request.contentType]: { schema: schema(o.request.schema) } } } } : {}),
      responses: o.responses.length ? responses : { default: { description: "Not known: no response was seen" } },
      "x-omniforge": { observed: o.observed, provenance: o.provenance, schema: o.schema, ...(o.methodAssumed ? { methodAssumed: true } : {}) },
    };
  }
  return { openapi: "3.1.0", info: { title: `${m.name} API`, version: "0.0.0", description: m.summary }, servers: servers(m.origins.length ? m.origins : [""]), paths, ...(Object.keys(schemes).length ? { components: { securitySchemes: schemes } } : {}) };
}

/** JSON strings are YAML strings, once the characters YAML treats as line breaks or forbids are escaped too. */
const quoted = (s: string) => JSON.stringify(s).replace(/[\u007f-\u009f\u2028\u2029\ufeff\ufffe\uffff]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, "0")}`);
const scalar = (v: unknown) => (typeof v !== "string" ? String(v) : /^[A-Za-z][A-Za-z0-9_./-]*$/.test(v) && !/^(?:true|false|null|yes|no|on|off|y|n)$/i.test(v) ? v : quoted(v));

/** Only what toOpenApi returns: plain objects, lists, strings, whole numbers, booleans and null. A few lines here keep a YAML library out of the web page. */
function yaml(v: unknown, pad: string): string {
  if (!v || typeof v !== "object") return ` ${scalar(v)}\n`;
  if (Array.isArray(v)) return v.length ? `\n${v.map((x) => `${pad}-${x && typeof x === "object" && !Array.isArray(x) && Object.keys(x).length ? ` ${yaml(x, `${pad}  `).slice(1 + pad.length + 2)}` : yaml(x, `${pad}  `)}`).join("")}` : " []\n";
  const es = Object.entries(v); return es.length ? `\n${es.map(([k, x]) => `${pad}${scalar(k)}:${yaml(x, x && typeof x === "object" ? `${pad}  ` : pad)}`).join("")}` : " {}\n";
}
export const toOpenApiYaml = (inv: Investigation) => yaml(toOpenApi(inv), "").slice(1);
