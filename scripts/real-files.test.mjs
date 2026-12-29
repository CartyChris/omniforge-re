/** The rules of scripts/real-files.mjs, without the network: what counts as right, wrong and not checked. `node --test scripts/real-files.test.mjs` */
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs";
import { test } from "node:test";
import { check, differences, download, failed, Unreachable } from "./real-files.mjs";

const list = JSON.parse(fs.readFileSync(new URL("./real-files.json", import.meta.url), "utf8")).files;
const bytes = new TextEncoder().encode("file"), sha256 = createHash("sha256").update(bytes).digest("hex");
const entry = (o = {}) => ({ id: "a", kind: "package", url: "https://example.org/a.jar", sha256, expect: { type: "java", facts: { version: "1.0" } }, ...o });
const got = (version = "1.0") => ({ kind: "java", facts: [{ key: "version", value: version }], permissions: [], entryPoints: [], findings: [], sdks: [], dependencies: [], signing: [], limitations: [] });
const run = (e, o = {}) => check(e, { get: async () => bytes, read: async () => got(), unpack: () => bytes, ...o });
const down = async () => { throw new Unreachable("could not be downloaded: ECONNRESET"); };

test("right, wrong and changed files", async () => {
  assert.equal((await run(entry())).status, "ok");
  const wrong = await run(entry(), { read: async () => got("2.0") }); assert.equal(wrong.status, "WRONG"); assert.match(wrong.detail, /version: expected "1.0", read "2.0"/);
  const changed = await run(entry({ sha256: "0".repeat(64) })); assert.equal(changed.status, "WRONG"); assert.match(changed.detail, /the file changed/);
  assert.equal((await run(entry(), { read: async () => null })).status, "WRONG"); assert.equal((await run(entry(), { read: async () => { throw new Error("boom"); } })).status, "WRONG");
  assert.match((await run(entry({ inner: "x" }), { unpack: () => undefined })).detail, /x is not in it/);
  let t = 0; assert.match((await run(entry(), { now: () => (t += 11_000) })).detail, /more than 10000/);
});
test("a network failure is a skip with its reason, never a pass; an address that is gone is an error in the list", async () => {
  const r = await run(entry(), { get: down }); assert.equal(r.status, "SKIPPED"); assert.match(r.detail, /ECONNRESET/);
  const gone = async () => { throw new Error("the address is gone (HTTP 404)"); };
  assert.equal((await run(entry(), { get: gone })).status, "WRONG"); assert.equal((await run(entry({ sha256: null }), { get: gone })).status, "SKIPPED");
});
test("an unpinned file never passes and never fails, and prints its hash", async () => {
  for (const v of ["1.0", "2.0"]) { const r = await run(entry({ sha256: null }), { read: async () => got(v) }); assert.equal(r.status, "UNPINNED"); assert.match(r.detail, new RegExp(sha256)); assert.equal(/expected/.test(r.detail), v === "2.0"); }
});
test("the run fails for a wrong file, and when nothing could be checked", () => {
  const s = (...x) => x.map((status) => ({ status }));
  assert.equal(failed(s("ok", "SKIPPED", "UNPINNED")), false); assert.equal(failed(s("ok", "WRONG")), true); assert.equal(failed(s("SKIPPED", "UNPINNED")), true); assert.equal(failed([]), true);
});
test("download: tries again, tells the network's failures from a missing page, and stops at the size limit", async () => {
  const reply = (status, body = "file", headers = {}) => async () => new Response(status === 204 ? null : body, { status, headers }); let n = 0;
  assert.deepEqual(await download("x", { fetcher: async () => (n++ ? new Response("file") : new Response("", { status: 503 })), pause: 0 }), bytes);
  for (const f of [reply(429), reply(403), async () => { throw Object.assign(new TypeError("fetch failed"), { cause: { code: "ENOTFOUND" } }); }]) await assert.rejects(download("x", { fetcher: f, pause: 0 }), Unreachable);
  await assert.rejects(download("x", { fetcher: reply(404), pause: 0 }), (e) => !(e instanceof Unreachable) && /gone/.test(e.message));
  await assert.rejects(download("x", { fetcher: reply(200, "file", { "content-length": "99000000" }), pause: 0 }), /larger than 80 MB/);
  let sent = 0; const endless = new ReadableStream({ pull(c) { sent++; c.enqueue(new Uint8Array(4_000_000)); } }); // no length given, and no end
  await assert.rejects(download("x", { fetcher: async () => new Response(endless), pause: 0 }), /larger than 80 MB/); assert.ok(sent < 30);
});
test("every kind of comparison notices a difference", () => {
  const p = got(); assert.equal(differences("package", { type: "deb", facts: { id: "x" }, permissions: ["P"], permissionCount: 1, entryPoints: ["E"], findings: ["F"], sdks: { S: null }, dependencies: { d: "1" }, signer: "CN=A", limitation: "XZ" }, p).length, 10);
  assert.deepEqual(differences("package", { sdks: { S: "1" } }, { ...p, sdks: [{ name: "S", version: "2" }] }), ['S: expected "1", read "2"']);
  const d = { kind: "pdf", units: 2, blocks: [{ kind: "para", text: "One  two" }, { kind: "table", rows: [["three"]] }] };
  assert.deepEqual(differences("document", { type: "pdf", units: 2, sentences: ["One two three"] }, d), []); assert.equal(differences("document", { type: "docx", units: 3, sentences: ["four"] }, d).length, 3);
  assert.equal(differences("openapi", { operations: 2, endpoints: ["GET /b"] }, { endpoints: [{ method: "GET", url: "/a" }] }).length, 2);
  assert.equal(differences("script", { renamesAtLeast: 2 }, { ok: true, renames: [1] }).length, 1); assert.equal(differences("script", { renamesAtLeast: 0 }, { ok: false, error: "x" }).length, 1); assert.equal(differences("other", {}, {}).length, 1);
});
test("the list: stable https addresses, a licence and something to check for each; at most 15 downloads", () => {
  assert.equal(new Set(list.map((f) => f.id)).size, list.length); assert.ok(new Set(list.map((f) => f.url)).size <= 15);
  for (const f of list) { assert.match(f.url, /^https:\/\/[^?#]*\d[^?#]*$/, f.id); assert.ok(f.sha256 === null || /^[0-9a-f]{64}$/.test(f.sha256), f.id); assert.ok(f.licence && Object.keys(f.expect).length, f.id); }
});
