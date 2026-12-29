#!/usr/bin/env node
/**
 * Reads real published files with packages/core and compares what it says with what other programs read from the same bytes
 * (scripts/real-files.json). Files are only ever data here: they are downloaded, hashed and parsed, never run or installed.
 *
 *   node scripts/real-files.mjs [id …]        needs `pnpm install` (esbuild, from apps/web); `bun` runs it without
 *   REAL_FILES_DIR=<folder>                   keeps the downloads there, by hash of the address
 *
 * ok       every expected fact is right, on the pinned bytes
 * WRONG    a fact is wrong, the bytes are not the pinned ones, or it took too long            → exit 1
 * SKIPPED  it could not be downloaded; nothing was checked, and the reason is given
 * UNPINNED no hash is recorded, so whatever it shows proves nothing yet: the hash is printed to be copied into the list
 */
import { createHash } from "node:crypto";
import fs from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const MAX_BYTES = 80_000_000, MAX_MS = 10_000, WAIT_MS = 120_000;
const CORE = ["package/index", "documents", "artifacts", "names/index", "archive"].map((m) => path.join(ROOT, `packages/core/src/analyze/${m}.ts`));

/** The parsers from their TypeScript sources: directly under bun, else bundled into a temporary file. */
async function core() {
  if (process.versions.bun) return Object.assign({}, ...(await Promise.all(CORE.map((f) => import(f)))));
  const { build } = createRequire(path.join(ROOT, "apps/web/package.json"))("esbuild");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "real-files-")), out = path.join(dir, "core.mjs");
  try {
    await build({ stdin: { contents: CORE.map((f) => `export * from ${JSON.stringify(f)};`).join("\n"), resolveDir: ROOT, loader: "ts" }, bundle: true, platform: "node", format: "esm", target: "node22", outfile: out, logLevel: "error", external: ["oxc-parser"], banner: { js: 'import { createRequire as __cr } from "node:module"; const require = __cr(import.meta.url);' } });
    return await import(pathToFileURL(out).href);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}

/** A download that failed for a reason outside the file: skipped, not wrong. */
export class Unreachable extends Error {}

/** Bytes of an address. A page that is gone (404, 410) is an error in the list; everything else that goes wrong is the network's. */
export async function download(url, { fetcher = fetch, tries = 3, pause = 3_000 } = {}) {
  let last = "";
  for (let i = 0; i < tries; i++) {
    if (i) await new Promise((r) => setTimeout(r, pause * i));
    try {
      const r = await fetcher(url, { redirect: "follow", signal: AbortSignal.timeout(WAIT_MS) });
      if (r.status === 404 || r.status === 410) throw new Error(`the address is gone (HTTP ${r.status})`);
      if (!r.ok) { last = `HTTP ${r.status}`; if (r.status === 401 || r.status === 403) break; continue; }
      if (Number(r.headers.get("content-length")) > MAX_BYTES) throw new Error(`it is larger than ${MAX_BYTES / 1e6} MB`);
      const parts = []; let n = 0;
      for await (const p of r.body) { if ((n += p.length) > MAX_BYTES) throw new Error(`it is larger than ${MAX_BYTES / 1e6} MB`); parts.push(p); }
      return new Uint8Array(Buffer.concat(parts));
    } catch (e) { if (/^(?:the address is gone|it is larger)/.test(e.message)) throw e; last = e.cause?.code ?? e.cause?.message ?? e.message; }
  }
  throw new Unreachable(`could not be downloaded: ${last}`);
}

const flat = (s) => s.replace(/\s+/g, " ").trim();
/** What differs between the expected values and what was read; empty when all is right. */
export function differences(kind, want, got) {
  const out = [], same = (what, a, b) => { if (a !== undefined && a !== b) out.push(`${what}: expected ${JSON.stringify(a)}, read ${JSON.stringify(b)}`); }, has = (what, list, all) => { for (const x of list ?? []) if (!all.includes(x)) out.push(`${what} ${JSON.stringify(x)} is missing`); };
  if (!got) return ["it was not recognised"];
  if (kind === "package") {
    same("kind", want.type, got.kind);
    for (const [k, v] of Object.entries(want.facts ?? {})) same(k, v, got.facts.find((f) => f.key === k)?.value);
    has("permission", want.permissions, got.permissions.map((p) => p.name)); same("permissions", want.permissionCount, got.permissions.length); has("entry point", want.entryPoints, got.entryPoints.map((e) => e.name)); has("finding", want.findings, got.findings.map((f) => f.title));
    for (const [n, v] of Object.entries(want.sdks ?? {})) { const s = got.sdks.find((x) => x.name === n); if (!s) out.push(`library ${n} is missing`); else if (v !== null) same(n, v, s.version); }
    for (const [n, v] of Object.entries(want.dependencies ?? {})) same(`dependency ${n}`, v, got.dependencies.find((d) => d.name === n)?.version);
    if (want.signer) has("signer", [want.signer], got.signing.map((s) => s.subject));
    if (want.limitation && !got.limitations.some((l) => l.includes(want.limitation))) out.push(`it does not say that ${want.limitation} was not read`);
  } else if (kind === "document") {
    same("kind", want.type, got.kind); same("pages", want.units, got.units);
    const text = flat(got.blocks.map((b) => (b.kind === "table" ? b.rows.flat().join(" ") : b.text)).join(" ")); has("sentence", want.sentences, (want.sentences ?? []).filter((s) => text.includes(s)));
  } else if (kind === "openapi") { same("operations", want.operations, got.endpoints.length); has("endpoint", want.endpoints, got.endpoints.map((e) => `${e.method} ${e.url}`)); }
  else if (kind === "script") { if (!got.ok) out.push(`names were not recovered: ${got.error}`); else if (got.renames.length < want.renamesAtLeast) out.push(`only ${got.renames.length} names were recovered, expected at least ${want.renamesAtLeast}`); }
  else out.push(`unknown kind "${kind}"`);
  return out;
}

/** One file: { status, detail, bytes, ms }. `get` returns the bytes of an address, `read` what core makes of them. */
export async function check(entry, { get, read, unpack, now = () => performance.now() }) {
  const pinned = !!entry.sha256; let bytes;
  try { bytes = await get(entry.url); } catch (e) { return { status: e instanceof Unreachable || !pinned ? "SKIPPED" : "WRONG", detail: e.message }; }
  const sha256 = createHash("sha256").update(bytes).digest("hex");
  if (pinned && sha256 !== entry.sha256) return { status: "WRONG", detail: `the file changed: sha256 ${sha256}`, bytes: bytes.length };
  const done = (status, detail, more = {}) => ({ status: pinned ? status : "UNPINNED", detail: pinned ? detail : `sha256 ${sha256}${detail ? ` | ${detail}` : ""}`, bytes: bytes.length, ...more });
  try {
    const inner = entry.inner && unpack(entry.url, bytes, entry.inner); if (entry.inner && !inner) return done("WRONG", `${entry.inner} is not in it`);
    bytes = inner ?? bytes;
    const t = now(), got = await read(entry, bytes), ms = Math.round(now() - t), wrong = differences(entry.kind, entry.expect, got);
    if (ms > MAX_MS) wrong.push(`it took ${ms} ms, more than ${MAX_MS}`);
    return done(wrong.length ? "WRONG" : "ok", wrong.join("; "), { ms });
  } catch (e) { return done("WRONG", `reading it failed: ${e.message}`); }
}

/** Wrong files fail the run, and so does a run in which no pinned file could be checked. */
export const failed = (results) => results.some((r) => r.status === "WRONG") || !results.some((r) => r.status === "ok");

async function main() {
  const list = JSON.parse(fs.readFileSync(path.join(ROOT, "scripts/real-files.json"), "utf8")).files, only = process.argv.slice(2);
  const files = only.length ? list.filter((f) => only.includes(f.id)) : list; if (!files.length) { console.error(`no such file; the list has: ${list.map((f) => f.id).join(", ")}`); process.exit(2); }
  const m = await core(), had = new Map(), keep = process.env.REAL_FILES_DIR; if (keep) fs.mkdirSync(keep, { recursive: true });
  const get = (url) => {
    if (!had.has(url)) had.set(url, (async () => {
      const saved = keep && path.join(keep, createHash("sha256").update(url).digest("hex")); if (saved && fs.existsSync(saved)) return new Uint8Array(fs.readFileSync(saved));
      const b = await download(url); if (saved) fs.writeFileSync(saved, b); return b;
    })());
    return had.get(url);
  };
  const unpack = (url, bytes, inner) => m.readArchive(bytes, url, { maxTotalBytes: 300_000_000, maxEntryBytes: 100_000_000 }).entries.find((e) => e.path === inner)?.data;
  const read = async (f, bytes) => {
    const name = (f.inner ?? decodeURI(new URL(f.url).pathname)).split("/").pop();
    if (f.kind === "package") return m.analyzePackage(name, bytes); if (f.kind === "document") return m.readDocument(name, bytes);
    if (f.kind === "openapi") return m.analyzeTechnicalArtifacts([{ path: name, data: bytes }]); if (f.kind === "script") return m.readableNames(new TextDecoder().decode(bytes));
  };
  const results = [];
  for (const f of files) {
    const r = await check(f, { get, read, unpack }); results.push(r);
    console.log(`${r.status.padEnd(9)}${f.id.padEnd(36)}${(r.bytes ? `${(r.bytes / 1e6).toFixed(1)} MB` : "-").padStart(8)}${(r.ms === undefined ? "-" : `${r.ms} ms`).padStart(9)}${`${Math.round(process.memoryUsage().rss / 1e6)} MB`.padStart(9)}${r.detail ? `  ${r.detail}` : ""}`);
  }
  const count = (s) => results.filter((r) => r.status === s).length;
  console.log(`\n${count("ok")} right, ${count("WRONG")} wrong, ${count("SKIPPED")} not downloaded, ${count("UNPINNED")} unpinned (not confirmed), of ${results.length}. Columns: size of the download, time to read, memory of the process.`);
  if (failed(results)) { if (!count("WRONG")) console.error("nothing was checked"); process.exitCode = 1; }
}
if (process.argv[1] && import.meta.url === pathToFileURL(fs.realpathSync(process.argv[1])).href) await main();
