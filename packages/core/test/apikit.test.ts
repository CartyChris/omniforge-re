/** The API kit is tested by using it: the generated mock is started with node, the generated client is run against it. */
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { strFromU8, unzipSync } from "fflate";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { parse as parseYaml } from "yaml";
import { investigateSource } from "../src/analyze/sourceInvestigation.js";
import { apiKitFiles, toMockServer, toOpenApi, toOpenApiYaml, toPostman, toTsClient } from "../src/report/apikit/index.js";
import { exportBundle } from "../src/report/report.js";
import type { Endpoint, Investigation, JsonShape } from "../src/schema.js";

const file = (p: string, s: string) => ({ path: p, data: new TextEncoder().encode(s) });
const entry = (method: string, url: string, status: number, res?: unknown, req?: unknown, headers: Record<string, string> = {}) => ({ time: 1, request: { method, url, headers: Object.entries(headers).map(([name, value]) => ({ name, value })), ...(req ? { postData: { mimeType: "application/json", text: JSON.stringify(req) } } : {}) }, response: { status, headers: [], content: { mimeType: res === undefined ? "" : "application/json", text: res === undefined ? "" : JSON.stringify(res) } } });
const order = (id: number, status: string) => ({ id, status, uid: "3f2504e0-4f89-41d3-9a0c-0305e82c3301", at: "2026-01-02T03:04:05Z", day: "2026-01-02", buyer: { email: "ada@example.com", site: "https://ada.example/" }, total: 9.5, paid: true, note: null, tags: ["x"], byDay: { "2026-01-02": 3 } });
const H = "https://api.shop.example", auth = { Authorization: "Bearer abcdef" };
const HAR = JSON.stringify({ log: { entries: [
  entry("GET", `${H}/users/42/orders?limit=2`, 200, [order(1, "paid"), order(2, "open")], undefined, auth), entry("GET", `${H}/users/43/orders`, 200, [order(3, "paid"), order(4, "open")], undefined, auth),
  entry("POST", `${H}/users/42/orders`, 201, { id: 5 }, { sku: "abc", count: 2 }, auth), entry("DELETE", `${H}/users/42/orders/7`, 204, undefined, undefined, auth), entry("OPTIONS", "https://metrics.example/api/hit", 204),
  entry("GET", `${H}/users/~me`, 200, { name: "Ada Lovelace" }), entry("GET", `${H}/users/42`, 200, { id: 42 }), entry("POST", "https://metrics.example/api/hit", 200, { ok: true }, { e: "x" }, { "X-Api-Key": "k" }),
] } });

let inv: Investigation; let dir: string;
beforeAll(async () => { inv = await investigateSource("Shop", [file("s.har", HAR)], { kind: "files" }); dir = mkdtempSync(path.join(tmpdir(), "apikit-")); });
afterAll(() => { rmSync(dir, { recursive: true, force: true }); });
const withEndpoints = (endpoints: Endpoint[], name = "X"): Investigation => ({ ...inv, name, endpoints });
const ep = (url: string, method?: string, x: Partial<Endpoint> = {}): Endpoint => ({ url, method, kind: "rest", foundIn: "app.js", evidence: "", ...x });

/** Does a value fit a shape? Written for these tests, on purpose not taken from the code under test. */
function misfits(s: JsonShape, v: unknown, at = "$"): string[] {
  const types = s.type === undefined ? [] : [s.type].flat(); if (!types.length) return [];
  const is = { string: typeof v === "string", integer: Number.isInteger(v), number: typeof v === "number", boolean: typeof v === "boolean", null: v === null, array: Array.isArray(v), object: !!v && typeof v === "object" && !Array.isArray(v) };
  if (!types.some((t) => is[t])) return [`${at}: ${JSON.stringify(v)} is not ${types.join("|")}`];
  const out: string[] = []; if (s.enum && v !== null && !s.enum.includes(v as string)) out.push(`${at}: not in the enum`);
  const f = { uuid: /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/, date: /^\d{4}-\d\d-\d\d$/, "date-time": /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/, email: /^\S+@\S+\.\S+$/, uri: /^https?:\/\/\S+$/ }[s.format ?? ""]; if (f && is.string && !f.test(v as string)) out.push(`${at}: ${v} is not a ${s.format}`);
  if (is.array && s.items) (v as unknown[]).forEach((x, i) => out.push(...misfits(s.items!, x, `${at}[${i}]`)));
  if (is.object) { const o = v as Record<string, unknown>; for (const k of s.required ?? []) if (!(k in o)) out.push(`${at}.${k}: missing`); for (const [k, x] of Object.entries(o)) { const p = s.properties && Object.hasOwn(s.properties, k) ? s.properties[k] : s.additionalProperties; if (p) out.push(...misfits(p, x, `${at}.${k}`)); else out.push(`${at}.${k}: unexpected`); } }
  return out;
}

/* ------------------------------ hostile names ------------------------------ */
const NASTY = ["\"'`", "*/ throw 1; /*", "${process.exit(9)}", "</script>", "\u2028\u2029", "日本語", "delete", "class", "constructor", "__proto__", "a\nb", "\\", "{{token}}", "#{x}", "%7B%7D", "\u0000\u001b"];
const hostile = () => {
  const props = Object.fromEntries(NASTY.filter((n) => n !== "__proto__").map((n) => [n, { type: "string", enum: [n, "ok"] } as JsonShape]));
  const schema = JSON.parse(JSON.stringify({ type: "object", properties: props, required: NASTY }).replace('"properties":{', '"properties":{"__proto__":{"type":"string"},')) as JsonShape;
  return withEndpoints([
    ...NASTY.map((n, i) => ep(`https://evil.example/x/${n}/y`, i % 2 ? "GET" : "POST", { shape: { pathTemplate: `/x${i}/${n}/{${n}}`, params: [{ name: n, in: "query", type: "string", required: true }, { name: n, in: "header", type: "string", required: false }, { name: n, in: "path", type: "integer", required: true }], request: { contentType: n, schema }, responses: [{ status: 200, contentType: "application/json", schema }, { status: 1e9 }], auth: n as any, samples: 1 } })),
    ep("https://evil.example/plain", "GET\"'`*/"), ep("https://user:pa55word@evil.example/creds?q=1#frag", "GET"), ep(null as any), ep("::::", "GET"), ep("https://x.example/a", "GET", { shape: "nope" as any }), ep("https://x.example/b", "GET", { shape: { params: 3, responses: {} } as any }), null as any,
  ], NASTY.join(" "));
};

describe("OpenAPI", () => {
  it("describes what was seen, marks it as seen, and says it was inferred", () => {
    const d = toOpenApi(inv) as any;
    expect(d.openapi).toBe("3.1.0"); expect(Object.keys(d.paths)).toEqual(["/api/hit", "/users/{userId}", "/users/{userId}/orders", "/users/{userId}/orders/{orderId}", "/users/~me"]);
    const get = d.paths["/users/{userId}/orders"].get;
    expect(get["x-omniforge"]).toEqual({ observed: 2, provenance: "observed", schema: "inferred" }); expect(get.operationId).toBe("getUsersOrders"); expect(get.security).toEqual([{ bearerAuth: [] }]); expect(get.servers).toEqual([{ url: H }]);
    expect(get.parameters).toEqual([{ name: "userId", in: "path", required: true, schema: { type: "integer" } }, { name: "limit", in: "query", required: false, schema: { type: "integer" } }]);
    expect(get.responses["200"].content["application/json"].schema.items.properties.status).toEqual({ type: "string", enum: ["open", "paid"] });
    expect(d.info.description).toMatch(/inferred from observed traffic/i); expect(d.info.description).toMatch(/6 of 6 endpoints/); expect(d.components.securitySchemes).toMatchObject({ bearerAuth: { type: "http", scheme: "bearer" }, "X-Api-Key": { type: "apiKey", in: "header", name: "X-Api-Key" } });
    expect(inv.endpoints.some((e) => e.method === "OPTIONS")).toBe(true); expect(d.paths["/api/hit"].options).toBeUndefined(); // the browser's own preflight
  });
  it("allows null next to an enum, as JSON Schema needs it spelled out", () => {
    const d = toOpenApi(withEndpoints([ep("https://a.example/x", "GET", { shape: { pathTemplate: "/x", params: [], responses: [{ status: 200, contentType: "application/json", schema: { type: ["string", "null"], enum: ["a", "b"] } }], samples: 1 } })])) as any;
    expect(d.paths["/x"].get.responses["200"].content["application/json"].schema).toEqual({ type: ["string", "null"], enum: ["a", "b", null] });
  });
  it("writes YAML that reads back as the same document, whatever the names are", () => {
    for (const i of [inv, hostile(), withEndpoints([])]) expect(parseYaml(toOpenApiYaml(i))).toEqual(JSON.parse(JSON.stringify(toOpenApi(i))));
    expect(toOpenApiYaml(hostile())).not.toMatch(/[\u0000-\u0009\u000b-\u001f\u007f-\u009f\u2028\u2029]/); // YAML allows none of these unescaped
  });
  it("gives every path one template and every template its parameters", () => {
    const shape = (pathTemplate: string) => ({ pathTemplate, params: [], responses: [], samples: 0 });
    const d = toOpenApi(withEndpoints([ep("https://a.example/u/1", "GET"), ep("https://a.example/u/{id}", "PUT", { shape: shape("/u/{id}") }), ep("/u/:key", "DELETE"), ep("https://b.example/u/{x}/z/{x}", "GET", { shape: shape("/u/{x}/z/{x}") })])) as any;
    expect(Object.keys(d.paths)).toEqual(["/u/{id}", "/u/{x}/z/{x2}"]); expect(Object.keys(d.paths["/u/{id}"])).toEqual(["get", "put", "delete"]);
    for (const [p, item] of Object.entries<any>((toOpenApi(hostile()) as any).paths)) for (const op of Object.values<any>(item)) { expect(Object.keys(op.responses).filter((c) => !/^([1-5]\d\d|default)$/.test(c)), p).toEqual([]); expect(op.parameters.filter((x: any) => x.in === "path").map((x: any) => `{${x.name}}`).sort(), p).toEqual((p.match(/\{[^{}]+\}/g) ?? []).sort()); }
  });
});

describe("Postman", () => {
  it("is a v2.1 collection with a folder per host and variables for the host and the token", () => {
    const c = toPostman(inv) as any;
    expect(c.info.schema).toBe("https://schema.getpostman.com/json/collection/v2.1.0/collection.json"); expect(c.item.map((f: any) => f.name)).toEqual([H, "https://metrics.example"]);
    expect(c.variable.map((v: any) => `${v.key}=${v.value}`)).toEqual([`baseUrl=${H}`, "token=", "baseUrl2=https://metrics.example", "apiKey2="]);
    const post = c.item[0].item.find((i: any) => i.request.method === "POST").request;
    expect(post.url).toEqual({ raw: "{{baseUrl}}/users/:userId/orders", host: ["{{baseUrl}}"], path: ["users", ":userId", "orders"], variable: [{ key: "userId", value: "" }] });
    expect(post.auth).toEqual({ type: "bearer", bearer: [{ key: "token", value: "{{token}}", type: "string" }] }); expect(JSON.parse(post.body.raw)).toEqual({ count: 0, sku: "" });
    expect(c.item[0].item.find((i: any) => i.name === "GET /users/{userId}/orders").request.url.query).toEqual([{ key: "limit", value: "", disabled: true }]);
    expect(c.item[1].item[0].request.auth).toEqual({ type: "apikey", apikey: [{ key: "key", value: "X-Api-Key", type: "string" }, { key: "value", value: "{{apiKey2}}", type: "string" }, { key: "in", value: "header", type: "string" }] });
  });
  it("does not let a name from the capture read a variable", () => { const c = toPostman(hostile()) as any; expect(JSON.stringify(c.item)).not.toContain("{{token}}"); });
});

describe("generated code", () => {
  const run = (name: string, src: string) => { const f = path.join(dir, name); writeFileSync(f, src); return spawnSync("node", ["--check", f], { encoding: "utf8" }); };
  /** node strips the types and runs the file, so a syntax error or an injected statement shows. */
  const load = (name: string, src: string) => { writeFileSync(path.join(dir, name), src); const main = path.join(dir, `${name}.run.mjs`); writeFileSync(main, `const m = await import(${JSON.stringify(`./${name}`)}); console.log(Object.keys(m).join());`); return spawnSync("node", ["--no-warnings", main], { encoding: "utf8" }); };

  it("parses and runs nothing by itself, even for hostile names", () => {
    const h = hostile(); const c = load("hostile.ts", toTsClient(h)); expect(c.stderr).toBe(""); expect(c.status).toBe(0); expect(c.stdout.trim()).toBe("ApiError,EvilExampleClient,XExampleClient");
    const m = run("hostile.mjs", toMockServer(h)); expect(m.stderr).toBe(""); expect(m.status).toBe(0);
    for (const s of [toTsClient(h), toMockServer(h), toOpenApiYaml(h), JSON.stringify(toPostman(h))]) expect(s).not.toContain("pa55word");
  });
  it("is stable: the same analysis gives the same files, in whatever order it was found", () => {
    expect(apiKitFiles(inv)).toEqual(apiKitFiles({ ...inv, endpoints: [...inv.endpoints].reverse() }));
  });
  it("still works from addresses alone and says so", () => {
    const paths = withEndpoints([ep("/api/items/:id"), ep("https://a.example/api/items/{id}", "POST")]);
    for (const [name, s] of Object.entries(apiKitFiles(paths))) expect(s, name).toMatch(/No request or response was seen for any of the 2 endpoints/);
    expect(load("paths.ts", toTsClient(paths)).stdout.trim()).toBe("AExampleClient,ApiClient,ApiError"); expect(run("paths.mjs", toMockServer(paths)).status).toBe(0);
    for (const [name, s] of Object.entries({ y: toOpenApiYaml(withEndpoints([])), c: toTsClient(withEndpoints([])), m: toMockServer(withEndpoints([])) })) expect(s, name).toMatch(/No HTTP endpoints/);
  });
  // vitest finds the project's TypeScript; where it is not installed the run through node above still covers the syntax
  const tsPath = (() => { try { return createRequire(import.meta.url).resolve("typescript"); } catch { return ""; } })();
  it.runIf(tsPath)("passes the strict TypeScript check", () => {
    const ts = createRequire(import.meta.url)(tsPath) as typeof import("typescript");
    const files = [["ok.ts", toTsClient(inv)], ["evil.ts", toTsClient(hostile())], ["none.ts", toTsClient(withEndpoints([]))]].map(([n, s]) => { const f = path.join(dir, n!); writeFileSync(f, s!); return f; });
    const program = ts.createProgram(files, { strict: true, noEmit: true, noUncheckedIndexedAccess: true, target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext, moduleResolution: ts.ModuleResolutionKind.Bundler, lib: ["lib.es2022.d.ts", "lib.dom.d.ts", "lib.dom.iterable.d.ts"], types: [] });
    expect(ts.getPreEmitDiagnostics(program).map((d) => `${path.basename(d.file?.fileName ?? "")}: ${ts.flattenDiagnosticMessageText(d.messageText, " ")}`)).toEqual([]);
  }, 60_000);
});

it("joins thousands of endpoints in a moment", () => {
  const many = withEndpoints(Array.from({ length: 5000 }, (_, i) => ep(`${i % 2 ? "" : "https://a.example"}/api/${"abcdefghij"[i % 10]}${"x".repeat(i % 97)}/${"k".repeat(i % 53)}/list`, "GET")));
  const t = performance.now(); apiKitFiles(many); expect(performance.now() - t).toBeLessThan(5000);
});

describe("the mock server, running", () => {
  let child: ChildProcess; let base = "";
  beforeAll(async () => {
    const f = path.join(dir, "mock-server.mjs"); writeFileSync(f, toMockServer(inv));
    child = spawn("node", [f, "--port", "0"], { stdio: ["ignore", "pipe", "inherit"] });
    base = await new Promise<string>((ok, bad) => { let out = ""; child.stdout!.on("data", (d) => { out += d; const m = out.match(/http:\/\/127\.0\.0\.1:\d+/); if (m) ok(m[0]); }); child.on("exit", () => bad(new Error(`mock ended: ${out}`))); });
  });
  afterAll(() => { child?.kill(); });
  const shapeOf = (method: string, tpl: string, status: number) => inv.endpoints.find((e) => e.method === method && e.shape!.pathTemplate === tpl)!.shape!.responses.find((r) => r.status === status)!.schema!;

  it("answers with data that fits the shapes, the same every time", async () => {
    const r = await fetch(`${base}/users/42/orders?limit=2`); expect(r.status).toBe(200); expect(r.headers.get("content-type")).toMatch(/^application\/json/); expect(r.headers.get("access-control-allow-origin")).toBe("*");
    const v = await r.json(); expect(v).toHaveLength(2); expect(misfits(shapeOf("GET", "/users/{userId}/orders", 200), v)).toEqual([]); expect(await (await fetch(`${base}/users/42/orders`)).json()).toEqual(v);
    const p = await fetch(`${base}/users/42/orders`, { method: "POST", body: JSON.stringify({ sku: "x" }) }); expect(p.status).toBe(201); expect(misfits(shapeOf("POST", "/users/{userId}/orders", 201), await p.json())).toEqual([]);
    const d = await fetch(`${base}/users/42/orders/7`, { method: "DELETE" }); expect(d.status).toBe(204); expect(await d.text()).toBe("");
  });
  it("prefers the literal path over the parameter, and answers the browser's preflight", async () => {
    expect(await (await fetch(`${base}/users/~me`)).json()).toEqual({ name: expect.any(String) }); expect(await (await fetch(`${base}/users/42`)).json()).toEqual({ id: expect.any(Number) });
    const o = await fetch(`${base}/users/42/orders`, { method: "OPTIONS", headers: { origin: "http://localhost:3000", "access-control-request-headers": "authorization,x-y" } });
    expect(o.status).toBe(204); expect(o.headers.get("access-control-allow-origin")).toBe("http://localhost:3000"); expect(o.headers.get("access-control-allow-headers")).toBe("authorization,x-y"); expect(o.headers.get("access-control-allow-methods")).toContain("DELETE");
  });
  it("answers anything else with 404 and the list of routes", async () => {
    for (const [m, p] of [["GET", "/nope"], ["PUT", "/users/~me"], ["GET", "/users/%E0%A4%A/orders"], ["GET", "//"]] as const) { const r = await fetch(base + p, { method: m }); expect(r.status, p).toBe(404); expect(((await r.json()) as any).routes).toEqual(["DELETE /users/{userId}/orders/{orderId}", "GET /users/{userId}", "GET /users/{userId}/orders", "GET /users/~me", "POST /api/hit", "POST /users/{userId}/orders"]); }
  });
  it("serves the generated client", () => {
    writeFileSync(path.join(dir, "client.ts"), toTsClient(inv));
    writeFileSync(path.join(dir, "use.mjs"), `import { ApiShopExampleClient, ApiError } from "./client.ts";
const seen = []; const spy = (u, i) => { seen.push([i.method, String(u).slice(process.argv[2].length), i.headers.authorization ?? null, i.body ?? null]); return fetch(u, i); };
const c = new ApiShopExampleClient({ baseUrl: process.argv[2], token: "t0", fetch: spy });
const list = await c.getUsersOrders({ path: { userId: "a/b" }, query: { limit: 2 } });
const made = await c.postUsersOrders({ path: { userId: 1 }, body: { sku: "x", count: 1 } });
const gone = await c.deleteUsersOrdersByOrderId({ path: { userId: 1, orderId: 2 } });
let err; try { await new ApiShopExampleClient({ baseUrl: process.argv[2] + "/zzz" }).getUsersMe(); } catch (e) { err = [e instanceof ApiError, e.status, Array.isArray(e.body.routes)]; }
console.log(JSON.stringify({ n: list.length, made: typeof made.id, gone: gone === undefined, err, seen }));`);
    const r = spawnSync("node", ["--no-warnings", path.join(dir, "use.mjs"), base], { encoding: "utf8" }); expect(r.stderr).toBe("");
    expect(JSON.parse(r.stdout)).toEqual({ n: 2, made: "number", gone: true, err: [true, 404, true], seen: [["GET", "/users/a%2Fb/orders?limit=2", "Bearer t0", null], ["POST", "/users/1/orders", "Bearer t0", '{"sku":"x","count":1}'], ["DELETE", "/users/1/orders/2", "Bearer t0", null]] });
  });
  it("refuses a bad port with a plain message", () => { const r = spawnSync("node", [path.join(dir, "mock-server.mjs"), "--port", "banana"], { encoding: "utf8" }); expect(r.status).toBe(1); expect(r.stderr).toMatch(/--port needs a number/); });
});

describe("export bundle", () => {
  it("holds the API kit in api/, and none when there is no HTTP endpoint", () => {
    const z = unzipSync(exportBundle(inv)); expect(Object.keys(z).filter((k) => k.startsWith("api/")).sort()).toEqual(["api/client.ts", "api/mock-server.mjs", "api/openapi.json", "api/openapi.yaml", "api/postman_collection.json"]);
    expect(strFromU8(z["README.txt"]!)).toContain("api/"); expect(strFromU8(z["report.md"]!)).toMatch(/shapes of 7 of 7 endpoints/i);
    for (const [k, v] of Object.entries(z)) for (const secret of ["ada@example.com", "Ada Lovelace", "abcdef", "ada.example"]) if (k !== "README.txt") expect(strFromU8(v), k).not.toContain(secret);
    expect(Object.keys(unzipSync(exportBundle(withEndpoints([ep("wss://a.example/x", undefined, { kind: "websocket" })])))).some((k) => k.startsWith("api/"))).toBe(false);
  });
});
