/** One Node file without dependencies that answers every endpoint with made-up data of the right shape. */
import type { Investigation } from "../../schema.js";
import { comment, lit } from "./client.js";
import { buildModel, byRoute } from "./model.js";

const RUNTIME = String.raw`
const arg = process.argv.indexOf("--port"); const port = arg < 0 ? 4010 : Number(process.argv[arg + 1] || NaN);
if (!Number.isInteger(port) || port < 0 || port > 65535) { console.error("--port needs a number from 0 to 65535"); process.exit(1); }

/** The same place in the same answer always gets the same number. */
const hash = (s) => { let h = 2166136261; for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619) >>> 0; return h; };
const pad = (n) => String(n).padStart(2, "0");

function text(format, name, n) {
  const day = "2024-" + pad(1 + (n % 12)) + "-" + pad(1 + (n % 28));
  switch (format) {
    case "uuid": { const h = [0, 1, 2, 3].map((i) => hash(n + ":" + i).toString(16).padStart(8, "0")).join(""); return h.slice(0, 8) + "-" + h.slice(8, 12) + "-4" + h.slice(13, 16) + "-8" + h.slice(17, 20) + "-" + h.slice(20, 32); }
    case "date": return day;
    case "date-time": return day + "T" + pad(n % 24) + ":" + pad(n % 60) + ":00Z";
    case "email": return "user" + (n % 1000) + "@example.com";
    case "uri": return "https://example.com/" + (n % 1000);
    default: return (name || "text") + " " + (n % 1000);
  }
}
function fake(shape, name, place) {
  const n = hash(place); const types = [shape.type ?? []].flat(); const type = types.find((t) => t !== "null") ?? "null";
  switch (type) {
    case "string": return shape.enum ? shape.enum[n % shape.enum.length] : text(shape.format, name, n);
    case "integer": return 1 + (n % 1000);
    case "number": return (1 + (n % 100000)) / 100;
    case "boolean": return n % 2 === 0;
    case "array": return shape.items ? [0, 1].map((i) => fake(shape.items, name, place + "[" + i + "]")) : [];
    case "object": {
      const fields = Object.entries(shape.properties ?? {}).map(([k, s]) => [k, fake(s, k, place + "." + k)]);
      if (shape.additionalProperties) for (const k of ["key1", "key2"]) if (!Object.hasOwn(shape.properties ?? {}, k)) fields.push([k, fake(shape.additionalProperties, k, place + "." + k)]);
      return Object.fromEntries(fields);
    }
    default: return null;
  }
}

const decode = (s) => { try { return decodeURIComponent(s); } catch { return null; } };
const table = ROUTES.map((r) => ({ ...r, parts: r.path.split("/").map((p) => (/\{.*\{.*\{/.test(p) ? /^.+$/s : p.includes("{") ? new RegExp("^" + p.split(/\{[^{}]+\}/).map((x) => (decode(x) ?? x).replace(/[.*+?^$(){}|[\]\\]/g, "\\$&")).join("(.+)") + "$", "s") : decode(p) ?? p)) }));
/** A literal path wins over one with parameters, from the left. */
table.sort((a, b) => { for (let i = 0; i < Math.min(a.parts.length, b.parts.length); i++) { const d = (typeof a.parts[i] === "string" ? 0 : 1) - (typeof b.parts[i] === "string" ? 0 : 1); if (d) return d; } return 0; });
function find(method, path) {
  const parts = path.split("/").map(decode); if (parts.includes(null)) return undefined; const m = method === "HEAD" ? ["HEAD", "GET"] : [method];
  return table.find((r) => m.includes(r.method) && r.parts.length === parts.length && r.parts.every((p, i) => (typeof p === "string" ? p === parts[i] : p.test(parts[i]))));
}

const server = createServer((req, res) => {
  req.resume(); // the body is not checked
  const origin = req.headers.origin; res.setHeader("access-control-allow-origin", origin ?? "*"); if (origin) { res.setHeader("vary", "origin"); res.setHeader("access-control-allow-credentials", "true"); }
  if (req.method === "OPTIONS") { res.writeHead(204, { "access-control-allow-methods": "GET, HEAD, POST, PUT, PATCH, DELETE", "access-control-allow-headers": req.headers["access-control-request-headers"] ?? "*" }); return res.end(); }
  const r = find(req.method, req.url.split("?")[0]);
  const json = (status, body) => { res.writeHead(status, { "content-type": "application/json; charset=utf-8" }); res.end(req.method === "HEAD" ? undefined : JSON.stringify(body, null, 2)); };
  if (!r) return json(404, { error: "The mock has no such route", routes: ROUTES.map((x) => x.method + " " + x.path).sort() });
  res.setHeader("x-mock-shape", r.shape ? "known" : "unknown"); // unknown: this endpoint's answer was never seen, so the body says nothing
  if (r.status === 204 || r.status === 205 || r.status === 304) { res.writeHead(r.status); return res.end(); }
  if (r.shape || !r.type || /json/.test(r.type)) return json(r.status, r.shape ? fake(r.shape, "", r.method + r.path) : {});
  res.writeHead(r.status, { "content-type": r.type }); res.end(req.method === "HEAD" ? undefined : "Mock answer");
});
server.on("error", (e) => { console.error(e.code === "EADDRINUSE" ? "Port " + port + " is in use. Choose another with --port" : e.message); process.exit(1); });
server.listen(port, "127.0.0.1", () => console.log("Mock API with " + ROUTES.length + " route(s) on http://127.0.0.1:" + server.address().port));
`;

export function toMockServer(inv: Investigation): string {
  const m = buildModel(inv);
  const routes = byRoute(m.ops).filter((o) => o.method !== "OPTIONS").map((o) => {
    const r = o.responses.find((x) => x.status >= 200 && x.status < 300) ?? o.responses.find((x) => x.status >= 200);
    return `  ${lit({ method: o.method, path: o.path, status: r?.status ?? 200, ...(r?.contentType ? { type: r.contentType } : {}), ...(r?.schema?.type !== undefined ? { shape: r.schema } : {}) })},\n`;
  });
  return `#!/usr/bin/env node\n/**\n * ${comment(m.name)}: mock API server. Start it with: node mock-server.mjs --port 4010\n * ${comment(m.summary, 2000)}\n * Every answer is made up from the shapes below. It listens on this computer only and does not check requests.\n */\nimport { createServer } from "node:http";\n\nconst ROUTES = [\n${routes.join("")}];\n${RUNTIME}`;
}
