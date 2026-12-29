/** Shapes are structure without values. Most tests here plant a value and prove it cannot be found again. */
import { describe, expect, it } from "vitest";
import { analyzeTechnicalArtifacts } from "../src/analyze/artifacts.js";
import { cleanShape, inferShape, mergeShapes, shapeLines, templatePath } from "../src/analyze/apishape.js";
import { investigateSource } from "../src/analyze/sourceInvestigation.js";
import { apiKitFiles } from "../src/report/apikit/index.js";
import type { JsonShape } from "../src/schema.js";

const file = (path: string, s: string) => ({ path, data: new TextEncoder().encode(s) });
const token = ["ghp", "A1b2C3d4E5f6G7h8I9j0K1l2M3n4O5p6Q7r8"].join("_"); // built at runtime: no secret-shaped literal in the repository
const awsKey = ["AKIA", "IOSFODNN7EXAMPLE"].join("");

describe("inferShape", () => {
  it("keeps types and formats, never values", () => {
    const s = inferShape({ id: 7, price: 1.5, ok: true, note: null, name: "Ada Lovelace", email: "ada@example.com", site: "https://ada.example/x", uid: "3f2504e0-4f89-41d3-9a0c-0305e82c3301", at: "2026-01-02T03:04:05Z", day: "2026-01-02", tags: ["zebra"], nested: { a: [] } });
    expect(s).toEqual({ type: "object", required: ["at", "day", "email", "id", "name", "nested", "note", "ok", "price", "site", "tags", "uid"], properties: {
      at: { type: "string", format: "date-time" }, day: { type: "string", format: "date" }, email: { type: "string", format: "email" }, id: { type: "integer" }, name: { type: "string" },
      nested: { type: "object", properties: { a: { type: "array" } }, required: ["a"] }, note: { type: "null" }, ok: { type: "boolean" }, price: { type: "number" }, site: { type: "string", format: "uri" }, tags: { type: "array", items: { type: "string" } }, uid: { type: "string", format: "uuid" },
    } });
    for (const v of ["Ada", "ada", "3f2504e0", "2026", "zebra", "1.5"]) expect(JSON.stringify(s), v).not.toContain(v);
  });
  it("turns keys that are data into additionalProperties: ids, dates, e-mails, names with spaces, secrets", () => {
    for (const k of ["42", "3f2504e0-4f89-41d3-9a0c-0305e82c3301", "2026-01-02", "bob@example.com", "Ada Lovelace", "jane.doe", "a1b2c3d4e5f6", token, awsKey, "x".repeat(65), "__proto__", "名前"]) {
      const s = inferShape(JSON.parse(`{${JSON.stringify(k)}:{"n":1},"total":2}`));
      expect(s, k).toEqual({ type: "object", properties: { total: { type: "integer" } }, required: ["total"], additionalProperties: { type: "object", properties: { n: { type: "integer" } }, required: ["n"] } });
    }
    expect(Object.keys(inferShape({ createdAt: 1, user_id: 2, "@type": 3, "Content-Type": 4, base64EncodedImageData: 5, constructor: 6 }).properties!)).toHaveLength(6);
  });
  it("treats an object of same-shaped records as a map, so user names used as keys do not survive", () => {
    const rec = { score: 1, level: 2 }; const s = inferShape({ alice: rec, bob: rec, carol: rec, dave: rec });
    expect(s.properties).toBeUndefined(); expect(s.additionalProperties?.properties).toEqual({ level: { type: "integer" }, score: { type: "integer" } });
  });
  it("lists an enum only for status-like keys with few plain words in at least four samples", () => {
    const rows = (key: string, vs: unknown[]) => inferShape(vs.map((v) => ({ [key]: v }))).items!.properties![key]!;
    expect(rows("order_status", ["paid", "open", "paid", "in_transit"])).toEqual({ type: "string", enum: ["in_transit", "open", "paid"] });
    expect(rows("paymentState", ["paid", "open", "paid"])).toEqual({ type: "string" }); // three samples
    expect(rows("status", ["paid", "paid", "paid", "paid"])).toEqual({ type: "string" }); // one value is no choice
    expect(rows("status", ["a", "b", "c", "d", "e", "f", "g", "h", "i"].map((x) => x + "x"))).toEqual({ type: "string" }); // nine distinct
    expect(rows("status", ["paid", "paid", "paid", "Ada Lovelace"])).toEqual({ type: "string" });
    expect(rows("status", ["paid", "paid", "paid", "hunter2"])).toEqual({ type: "string" });
    for (const key of ["name", "email", "token", "username", "assignee", "city", "marital_status", "reason"]) expect(rows(key, ["alice", "bob", "alice", "bob"]), key).toEqual({ type: "string" });
  });
  it("is limited in depth, width and size", () => {
    let deep: unknown = "bottom"; for (let i = 0; i < 50_000; i++) deep = { a: deep };
    const depthOf = (s: JsonShape): number => 1 + Math.max(0, ...Object.values(s.properties ?? {}).map(depthOf), s.items ? depthOf(s.items) : 0);
    expect(depthOf(inferShape(deep))).toBe(9); // eight levels, then "not known"
    const wide = inferShape(Object.fromEntries(Array.from({ length: 500 }, (_, i) => [`field${String.fromCharCode(97 + (i % 26))}${"x".repeat(Math.floor(i / 26))}`, 1])));
    expect(Object.keys(wide.properties!)).toHaveLength(200); expect(wide.additionalProperties).toEqual({ type: "integer" });
  });
});

describe("mergeShapes", () => {
  it("makes fields optional when a sample lacks them, and nullable when a sample is null", () => {
    expect(mergeShapes(inferShape({ id: 1, a: "x", n: null }), inferShape({ id: 2.5, b: true, n: "y" }))).toEqual({ type: "object", required: ["id", "n"], properties: { a: { type: "string" }, b: { type: "boolean" }, id: { type: "number" }, n: { type: ["string", "null"] } } });
  });
  it("gives the same answer in either order and does not change its inputs", () => {
    const samples = [{ s: "2026-01-02", l: [1, "a"] }, { s: "x", l: [] }, null, [1], "word", { l: [{ q: 1 }], status: "ok" }, { "42": 1 }].map((v) => inferShape(v));
    for (const a of samples) for (const b of samples) { const before = JSON.stringify([a, b]); expect(mergeShapes(a, b)).toEqual(mergeShapes(b, a)); expect(JSON.stringify([a, b])).toBe(before); }
  });
  it("drops a format or an enum that only one side has", () => {
    expect(mergeShapes(inferShape("2026-01-02"), inferShape("soon"))).toEqual({ type: "string" });
    expect(mergeShapes({ type: "string", enum: ["a"] }, { type: "string", enum: ["b"] })).toEqual({ type: "string", enum: ["a", "b"] });
    expect(mergeShapes({ type: "string", enum: ["a"] }, { type: "string" })).toEqual({ type: "string" });
  });
  it("does not trip over keys that every object inherits", () => {
    expect(mergeShapes(inferShape({ constructor: 1 }), inferShape({ toString: 1 })).required).toBeUndefined();
  });
});

describe("cleanShape", () => {
  it("does not keep a documented enum that holds a secret", () => {
    expect(cleanShape({ type: "string", enum: ["live", awsKey] })).toEqual({ type: "string" }); expect(cleanShape({ enum: ["live", "test", null], type: ["string", "null"] })).toEqual({ type: ["string", "null"], enum: ["live", "test"] });
  });
  it("accepts anything and returns only what a shape may hold", () => {
    const evil = JSON.parse('{"type":"object","example":"SECRET","default":"SECRET","properties":{"__proto__":{"type":"string"},"a":{"type":"evil","description":"SECRET"},"b":"x","c":{"type":["string","null"],"format":"*/ x"}},"required":["a","zz",7],"items":3}');
    expect(cleanShape(evil)).toEqual({ type: "object", properties: { a: {}, b: {}, c: { type: ["string", "null"] } }, required: ["a"] });
    for (const x of [null, 1, "x", [], undefined, { type: [] }]) expect(cleanShape(x)).toEqual({});
    const loop: any = { type: "object", properties: {} }; loop.properties.me = loop; expect(() => cleanShape(loop)).not.toThrow();
  });
  it("stops a small document from unfolding into a huge one", () => {
    const wide: any = { type: "object", properties: {} }; let at = wide;
    for (let d = 0; d < 8; d++) { const next = { type: "object", properties: {} }; for (let i = 0; i < 30; i++) at.properties[`p${i}`] = next; at = next; }
    const t = performance.now(); expect(JSON.stringify(cleanShape(wide)).length).toBeLessThan(400_000); expect(performance.now() - t).toBeLessThan(1500);
  });
});

describe("templatePath", () => {
  const t = (p: string) => templatePath(p).template;
  it("names ids after the segment before them", () => {
    expect(t("/users/42/orders/7")).toBe("/users/{userId}/orders/{orderId}");
    expect(t("/api/v2/categories/3f2504e0-4f89-41d3-9a0c-0305e82c3301")).toBe("/api/v2/categories/{categoryId}");
    expect(t("/v1/customers/cus_NffrFeUfNV2Hib")).toBe("/v1/customers/{customerId}");
    expect(t("/commits/a1b2c3d4e5")).toBe("/commits/{commitId}");
    expect(t("/reports/2026-01-02")).toBe("/reports/{date}");
    expect(t("/api/42")).toBe("/api/{id}"); expect(t("/compare/1/2")).toBe("/compare/{compareId}/{id}"); expect(t("/a/1/a/2")).toBe("/a/{aId}/a/{aId2}");
  });
  it("hides people and secrets in paths", () => {
    for (const s of ["ada@example.com", "ada%40example.com", "Ada%20Lovelace", token, awsKey, "+15551234567", "40.71,-74.00"]) expect(t(`/people/${s}`), s).toBe("/people/{peopleId}");
  });
  it("leaves words alone", () => {
    for (const p of ["/", "/api/v1/users/me", "/oauth2/callback", "/base64/encode", "/getUserNotificationPreferences", "/step-2", "/how-to-win-in-2024"]) expect(t(p), p).toBe(p);
  });
  it("understands the placeholders of code and specifications", () => {
    expect(t("/users/:id/x")).toBe("/users/{id}/x"); expect(t("/users/<int:user_id>")).toBe("/users/{user_id}"); expect(t("/users/[slug]")).toBe("/users/{slug}"); expect(t("/users/%7Bid%7D")).toBe("/users/{id}");
    expect(t("/items/:param/parts/:param")).toBe("/items/{itemId}/parts/{partId}"); expect(t("/files/{name}.json")).toBe("/files/{name}.json");
  });
  it("types the parameters", () => {
    expect(templatePath("/users/42/days/2026-01-02").params).toEqual([{ name: "userId", in: "path", type: "integer", required: true }, { name: "date", in: "path", type: "string", format: "date", required: true }]);
  });
  it("survives hostile paths", () => {
    for (const p of ["", "//", "/%", "/%E0%A4%A", "/{", "/}{", "/" + "a/".repeat(50_000), "/" + "1".repeat(100_000), "/\u0000", "/{a}{b}", "/{{x}}"]) expect(() => templatePath(p)).not.toThrow();
  });
});

describe("shapeLines", () => {
  it("lists the fields with plain type names", () => {
    const s = inferShape([{ id: 1, at: "2026-01-02", user: { name: "x" }, "42": 1 }, { id: 1, at: null, "42": 1 }]);
    expect(shapeLines(s).map((l) => `${"  ".repeat(l.depth)}${l.name}${l.optional ? "?" : ""}: ${l.type}`)).toEqual([
      ": list of objects", "  at: string (date) or null", "  id: integer", "  user?: object", "    name: string", "  [any key]: integer"]);
    expect(shapeLines({})).toEqual([{ depth: 0, name: "", type: "not known", optional: false }]);
  });
  it("is capped", () => { expect(shapeLines(inferShape(Object.fromEntries(Array.from({ length: 50 }, (_, i) => ["f".repeat(i + 1), 1]))), 20)).toHaveLength(20); });
});

/* ------------------------------ HAR ------------------------------ */
interface E { method?: string; url: string; status?: number; res?: unknown; req?: unknown; mime?: string; reqMime?: string; headers?: Record<string, string>; text?: string; encoding?: string; params?: { name: string; value: string }[]; cookies?: { name: string; value: string }[] }
const har = (es: E[]) => JSON.stringify({ log: { version: "1.2", creator: { name: "t" }, entries: es.map((e) => ({ time: 5, request: { method: e.method ?? "GET", url: e.url, headers: Object.entries(e.headers ?? {}).map(([name, value]) => ({ name, value })), cookies: e.cookies, ...(e.req !== undefined || e.params ? { postData: { mimeType: e.reqMime ?? "application/json", text: e.params ? undefined : typeof e.req === "string" ? e.req : JSON.stringify(e.req), params: e.params } } : {}) },
  response: { status: e.status ?? 200, headers: [], content: { mimeType: e.mime ?? "application/json; charset=utf-8", encoding: e.encoding, text: e.text ?? (e.res === undefined ? undefined : JSON.stringify(e.res)) } } })) } });
const read = (es: E[]) => analyzeTechnicalArtifacts([file("a.har", har(es))]);

describe("HAR capture → endpoint shapes", () => {
  it("merges calls to one endpoint and records parameters, statuses, bodies and the auth scheme", () => {
    const a = read([
      { url: "https://api.shop.example/users/42/orders?limit=10&q=x", headers: { Authorization: `Bearer ${token}` }, res: [{ id: 1, total: 9.5 }] },
      { url: "https://api.shop.example/users/43/orders?limit=20", headers: { Authorization: `Bearer ${token}` }, res: [{ id: 2, total: 3, coupon: "SUMMER" }] },
      { url: "https://api.shop.example/users/44/orders?limit=20", headers: { Authorization: `Bearer ${token}` }, status: 404, res: { error: "no such user" } },
      { method: "POST", url: "https://api.shop.example/users/42/orders", req: { sku: "abc" }, status: 201, res: { id: 3 } },
    ]);
    expect(a.endpoints.map((e) => `${e.method} ${e.url}`)).toEqual(["GET https://api.shop.example/users/{userId}/orders", "POST https://api.shop.example/users/{userId}/orders"]);
    expect(a.endpoints[0]!.shape).toEqual({
      pathTemplate: "/users/{userId}/orders", samples: 3, auth: "bearer",
      params: [{ name: "userId", in: "path", type: "integer", required: true }, { name: "limit", in: "query", type: "integer", required: true }, { name: "q", in: "query", type: "string", required: false }],
      responses: [
        { status: 200, contentType: "application/json", schema: { type: "array", items: { type: "object", required: ["id", "total"], properties: { coupon: { type: "string" }, id: { type: "integer" }, total: { type: "number" } } } } },
        { status: 404, contentType: "application/json", schema: { type: "object", required: ["error"], properties: { error: { type: "string" } } } },
      ] });
    expect(a.endpoints[1]!.shape!.request).toEqual({ contentType: "application/json", schema: { type: "object", required: ["sku"], properties: { sku: { type: "string" } } } });
    const ev = a.evidence.find((e) => e.id === a.endpoints[0]!.evidence)!; expect(ev.kind).toBe("observed"); expect(ev.summary).toBe("GET https://api.shop.example/users/{userId}/orders → 200, 404 application/json (3 requests)");
  });
  it("keeps no value from any body, header, cookie, query or path anywhere in the investigation", async () => {
    const planted = { secret: token, email: "ada.lovelace@example.com", name: "Ada Lovelace", first: "lovelace", card: "4111111111111111", word: "xylophone", pass: "hunter2" };
    const body = { ...Object.fromEntries(Object.entries(planted).map(([k, v]) => [`f_${k}`, v])), status: planted.first, role: planted.name, type: planted.pass, owner: planted.first, [planted.email]: 1, [planted.name]: { x: planted.word }, [planted.secret]: 2, list: [planted.word, [planted.card]] };
    const entry: E = { method: "POST", url: `https://api.shop.example/people/${encodeURIComponent(planted.email)}?token=${token}&find=${planted.word}`, headers: { Authorization: `Basic ${btoa("ada:" + planted.pass)}`, "X-Api-Key": token, "X-Trace": planted.word }, cookies: [{ name: "session", value: planted.word }], req: body, res: body };
    const form: E = { method: "POST", url: "https://api.shop.example/login", reqMime: "application/x-www-form-urlencoded", req: `user=${planted.first}&pass=${planted.pass}`, res: { login: planted.first } };
    const other = { ...entry, res: { ...body, owner: "byron" } }; // two names, four samples: enough for an enum if the key allowed one
    const inv = await investigateSource("cap", [file("a.har", har([entry, entry, other, other, { ...form }, { ...form, params: [{ name: "user", value: planted.first }] }]))], { kind: "files" });
    const dump = JSON.stringify(inv);
    for (const [k, v] of Object.entries({ ...planted, owner: "byron" })) expect(dump, k).not.toContain(v);
    expect(inv.endpoints[0]!.shape!.auth).toBe("basic"); expect(dump).not.toContain(btoa("ada:" + planted.pass));
    expect(Object.keys(inv.endpoints[0]!.shape!.request!.schema.properties!)).toContain("f_secret");
  });
  it("replaces a path word that the response names as the record's own key", () => {
    const a = read([{ url: "https://api.shop.example/users/janedoe", res: { username: "janedoe", bio: "x" } }, { url: "https://api.shop.example/users/janedoe/repos", res: [] }, { url: "https://api.shop.example/users/me", res: { username: "janedoe" } }]);
    expect(a.endpoints.map((e) => e.url)).toEqual(["https://api.shop.example/users/{userId}", "https://api.shop.example/users/{userId}/repos", "https://api.shop.example/users/me"]);
    expect(JSON.stringify(a)).not.toContain("janedoe");
  });
  it("names the auth scheme from headers, keys and session cookies", () => {
    const auth = (e: Partial<E>) => { const s = read([{ url: "https://a.example/api/x", res: {}, ...e }]).endpoints[0]!.shape!; return [s.auth, s.params.map((p) => `${p.in}:${p.name}`).join()]; };
    expect(auth({ headers: { authorization: "Basic eA==" } })).toEqual(["basic", ""]); expect(auth({ headers: { "X-API-Key": "k" } })).toEqual(["api-key-header", "header:X-API-Key"]);
    expect(auth({ url: "https://a.example/api/x?api_key=k" })).toEqual(["api-key-query", "query:api_key"]); expect(auth({ cookies: [{ name: "sessionid", value: "v" }] })).toEqual(["cookie", ""]);
    expect(auth({ headers: { authorization: "AWS4-HMAC-SHA256 x" } })).toEqual(["other", ""]); expect(auth({ cookies: [{ name: "_ga", value: "v" }] })).toEqual([undefined, ""]);
  });
  it("reads base64 bodies and forms, and says when a body was too large to read", () => {
    expect(read([{ url: "https://a.example/api/x", text: btoa('{"a":1}'), encoding: "base64" }]).endpoints[0]!.shape!.responses[0]!.schema).toEqual({ type: "object", properties: { a: { type: "integer" } }, required: ["a"] });
    expect(read([{ method: "POST", url: "https://a.example/api/x", reqMime: "application/x-www-form-urlencoded", req: "n=5&t=hello" }]).endpoints[0]!.shape!.request).toEqual({ contentType: "application/x-www-form-urlencoded", schema: { type: "object", properties: { n: { type: "integer" }, t: { type: "string" } }, required: ["n", "t"] } });
    const big = read([{ url: "https://a.example/api/x", res: { a: "y".repeat(61_000) } }]);
    expect(big.endpoints[0]!.shape!.responses).toEqual([{ status: 200, contentType: "application/json" }]); expect(big.notes.join()).toMatch(/1 JSON body over 60 KB/);
  });
  it("reads at most 20 bodies per endpoint but counts every request", () => {
    const s = read(Array.from({ length: 25 }, (_, i) => ({ url: `https://a.example/api/x/${i}`, res: i < 20 ? { a: 1 } : { b: 1 } }))).endpoints[0]!.shape!;
    expect(s.samples).toBe(25); expect(Object.keys(s.responses[0]!.schema!.properties!)).toEqual(["a"]);
  });
  it("never throws on a damaged capture", () => {
    const good = har([{ url: "https://a.example/api/x/42?q=1", headers: { "X-Api-Key": "k" }, req: { a: [1] }, method: "POST", res: { b: { c: "d" } } }]);
    let seed = 7; const rnd = (n: number) => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) % n;
    for (let i = 0; i < 300; i++) { const b = [...good]; if (i % 2) b.length = rnd(b.length); else for (let j = 0; j < 4; j++) b[rnd(b.length)] = String.fromCharCode(32 + rnd(95)); expect(() => analyzeTechnicalArtifacts([file("a.har", b.join(""))])).not.toThrow(); }
    const junk = [null, 1, "x", [], {}, { request: null }, { request: { url: 5 } }, { request: { url: "https://a.example/api", headers: 5, cookies: "x", postData: 7 }, response: { content: { mimeType: 9, text: 9 }, status: "x" } }, { request: { url: "https://a.example/api", headers: [null, { name: {} }], postData: { mimeType: "application/json", text: {}, params: [null] } }, response: null }];
    const r = analyzeTechnicalArtifacts([file("a.har", JSON.stringify({ log: { entries: junk } }))]); expect(r.notes).toEqual([]); expect(r.found).toHaveLength(1);
  });
});

/* ------------------------------ OpenAPI ------------------------------ */
describe("OpenAPI document → endpoint shapes", () => {
  const doc = (paths: unknown, extra: object = {}) => analyzeTechnicalArtifacts([file("openapi.json", JSON.stringify({ openapi: "3.0.3", info: { title: "T", version: "1" }, servers: [{ url: "https://{region}.example/v1", variables: { region: { default: "eu" } } }], paths, ...extra }))]);
  it("follows $ref for parameters, bodies, responses and schemas", () => {
    const a = doc({ "/pets/{petId}": { parameters: [{ $ref: "#/components/parameters/Pet" }], put: { security: [{ k: [] }], requestBody: { $ref: "#/components/requestBodies/Pet" }, responses: { "200": { $ref: "#/components/responses/Pet" }, default: { description: "x" } } } } }, { components: {
      securitySchemes: { k: { type: "apiKey", in: "header", name: "X-Key" } },
      parameters: { Pet: { name: "petId", in: "path", required: true, schema: { type: "integer", example: 991199 } } },
      requestBodies: { Pet: { content: { "application/json": { schema: { $ref: "#/components/schemas/Pet" } } } } },
      responses: { Pet: { description: "x", content: { "application/json": { schema: { $ref: "#/components/schemas/Pet" } } } } },
      schemas: { Pet: { allOf: [{ $ref: "#/components/schemas/Base" }, { type: "object", required: ["name"], properties: { name: { type: "string", nullable: true }, parent: { $ref: "#/components/schemas/Pet" }, state: { type: "string", enum: ["sold", "free"] }, ext: { oneOf: [{ type: "integer" }, { type: "string" }] } } }] }, Base: { type: "object", required: ["id"], properties: { id: { type: "string", format: "uuid" } } } },
    } });
    expect(a.endpoints[0]!.url).toBe("https://eu.example/v1/pets/{petId}");
    const pet: JsonShape = { type: "object", required: ["id", "name"], properties: { ext: { type: ["string", "integer"] }, id: { type: "string", format: "uuid" }, name: { type: ["string", "null"] }, parent: { type: "object" }, state: { type: "string", enum: ["free", "sold"] } } };
    expect(a.endpoints[0]!.shape).toEqual({ pathTemplate: "/v1/pets/{petId}", samples: 0, auth: "api-key-header", params: [{ name: "petId", in: "path", type: "integer", required: true }, { name: "X-Key", in: "header", type: "string", required: true }], request: { contentType: "application/json", schema: pet }, responses: [{ status: 200, contentType: "application/json", schema: pet }] });
    expect(JSON.stringify(a.endpoints)).not.toContain("991199");
  });
  it("reads Swagger 2 bodies, forms and definitions", () => {
    const a = analyzeTechnicalArtifacts([file("swagger.json", JSON.stringify({ swagger: "2.0", host: "h.example", basePath: "/v2", schemes: ["https"], info: { title: "T", version: "1" }, definitions: { P: { type: "object", properties: { n: { type: "integer" } } } }, paths: { "/p": { post: { parameters: [{ in: "body", name: "b", schema: { $ref: "#/definitions/P" } }], responses: { 201: { description: "", schema: { $ref: "#/definitions/P" } } } }, put: { parameters: [{ in: "formData", name: "f", type: "string", required: true }], responses: {} } } } }))]);
    const p: JsonShape = { type: "object", properties: { n: { type: "integer" } } };
    expect(a.endpoints.find((e) => e.method === "POST")!.shape).toMatchObject({ pathTemplate: "/v2/p", request: { contentType: "application/json", schema: p }, responses: [{ status: 201, contentType: "application/json", schema: p }] });
    expect(a.endpoints.find((e) => e.method === "PUT")!.shape!.request).toEqual({ contentType: "application/x-www-form-urlencoded", schema: { type: "object", properties: { f: { type: "string" } }, required: ["f"] } });
  });
  it("ends on reference loops, dangling references and exponential documents", () => {
    const schemas: Record<string, unknown> = { A: { $ref: "#/components/schemas/B" }, B: { $ref: "#/components/schemas/A" } };
    for (let i = 0; i < 12; i++) schemas[`X${i}`] = { type: "object", properties: Object.fromEntries(Array.from({ length: 40 }, (_, j) => [`p${j}`, { $ref: `#/components/schemas/X${i + 1}` }])) };
    const get = (r: string) => ({ get: { responses: { 200: { description: "", content: { "application/json": { schema: { $ref: r } } } } } } });
    const t = performance.now(); const a = doc({ "/a": get("#/components/schemas/A"), "/b": get("#/nope/x"), "/c": get("http://evil.example/x"), "/d": get("#/constructor/prototype"), ...Object.fromEntries(Array.from({ length: 60 }, (_, i) => [`/x${i}`, get("#/components/schemas/X0")])) }, { components: { schemas } });
    expect(performance.now() - t).toBeLessThan(4000);
    for (const e of a.endpoints.slice(0, 4)) expect(e.shape!.responses[0]!.schema, e.url).toEqual({});
    expect(JSON.stringify(a.endpoints).length).toBeLessThan(20_000_000); expect(a.notes.join()).toMatch(/too large to unfold completely/);
  });
});

describe("damaged documents", () => {
  /** Swaps a few random values anywhere in a parsed document for junk of another type (seeded). */
  const junk = [null, 0, -1, "x", "", [], {}, true, [null], { $ref: "#" }, { $ref: "#/paths" }, "\u0000", 1e308];
  function damage(doc: unknown, rnd: (n: number) => number): unknown {
    const d = structuredClone(doc); const spots: [any, string][] = []; const walk = (o: any) => { if (o && typeof o === "object") for (const k of Object.keys(o)) { spots.push([o, k]); walk(o[k]); } }; walk(d);
    for (let i = 0; i < 1 + rnd(4); i++) { const [o, k] = spots[rnd(spots.length)]!; o[k] = junk[rnd(junk.length)]; } return d;
  }
  const API = { openapi: "3.1.0", info: { title: "T", version: "1" }, servers: [{ url: "https://{r}.example", variables: { r: { default: "eu" } } }], security: [{ k: [] }], components: { securitySchemes: { k: { type: "apiKey", in: "query", name: "key" } }, schemas: { P: { type: "object", required: ["a"], properties: { a: { oneOf: [{ type: "string" }, { $ref: "#/components/schemas/P" }] }, l: { type: "array", items: { type: "integer" } } } } } }, paths: { "/p/{id}": { parameters: [{ name: "id", in: "path", required: true, schema: { type: "string" } }], post: { tags: ["t"], parameters: [{ name: "q", in: "query" }], requestBody: { content: { "application/json": { schema: { allOf: [{ $ref: "#/components/schemas/P" }] } } } }, responses: { "200": { description: "d", content: { "application/json": { schema: { $ref: "#/components/schemas/P" } } } } } } } } };
  const CAP = JSON.parse(har([{ method: "POST", url: "https://a.example/api/x/42?q=1", headers: { "X-Api-Key": "k" }, cookies: [{ name: "sid", value: "v" }], req: { a: [1] }, res: { b: { c: "d" } } }]));
  it.each([["a.har", CAP], ["openapi.json", API]] as const)("%s: reads what is left and never gives up on the file", (name, doc) => {
    let seed = 11; const rnd = (n: number) => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) % n;
    for (let i = 0; i < 500; i++) { const d = damage(doc, rnd); const a = analyzeTechnicalArtifacts([file(name, JSON.stringify(d))]); expect(a.notes.filter((x) => /parse error/.test(x)), JSON.stringify(d)).toEqual([]); expect(() => apiKitFiles({ name: "x", endpoints: a.endpoints, evidence: a.evidence } as any)).not.toThrow(); }
  });
});
