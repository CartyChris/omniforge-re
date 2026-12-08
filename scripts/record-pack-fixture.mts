/**
 * Record the GitHub responses the framework-pack builder makes for one repository, trimmed, as a test fixture.
 *   pnpm exec tsx scripts/record-pack-fixture.mts pmndrs/zustand packages/core/test/fixtures/github/zustand.json [--git-clone <dir>]
 * Every request goes to the real network. If api.github.com refuses (e.g. a sandbox proxy that blocks the REST API),
 * and --git-clone points at a clone of the same repo, the three API answers (repo, branch, tree) are rebuilt from that
 * clone's real data (commit sha, paths, blob sizes) and each such entry is marked `"source": "git-clone"`.
 * File bytes always come from raw.githubusercontent.com as recorded.
 */
import fs from "node:fs";
import { execFileSync } from "node:child_process";
import { fetchFrameworkPack } from "../packages/core/src/remake/packs.ts";

const [repo, out] = process.argv.slice(2);
const cloneIdx = process.argv.indexOf("--git-clone");
const clone = cloneIdx > 0 ? process.argv[cloneIdx + 1] : undefined;
if (!repo || !out) { console.error("usage: record-pack-fixture.mts owner/repo out.json [--git-clone dir]"); process.exit(2); }

const git = (...a: string[]) => execFileSync("git", ["-C", clone!, ...a], { encoding: "utf8", maxBuffer: 64e6 });
function fromClone(path: string): { status: number; body: unknown } | null {
  if (!clone) return null;
  const sha = git("rev-parse", "HEAD").trim();
  const branch = (/ref: refs\/heads\/(\S+)\s+HEAD/.exec(execFileSync("git", ["ls-remote", "--symref", `https://github.com/${repo}`, "HEAD"], { encoding: "utf8" }))?.[1]) ?? "main";
  if (path === `/repos/${repo}`) return { status: 200, body: { full_name: repo, default_branch: branch, description: null, license: null } };
  if (path === `/repos/${repo}/branches/${branch}`) return { status: 200, body: { name: branch, commit: { sha } } };
  if (path.startsWith(`/repos/${repo}/git/trees/`)) {
    const tree = git("ls-tree", "-r", "-l", "HEAD").trim().split("\n").map((l) => { const m = /^\d+ (\w+) [0-9a-f]+\s+(\S+)\t(.+)$/.exec(l)!; return { path: m[3]!, type: m[1]!, size: m[2] === "-" ? undefined : Number(m[2]) }; });
    return { status: 200, body: { sha, tree, truncated: false } };
  }
  return null;
}

const responses: Record<string, { status: number; body: unknown; source: "github" | "git-clone" }> = {};
const rec: typeof fetch = async (input, init) => {
  const url = String(input);
  const res = await fetch(url, init);
  const text = await res.text();
  const u = new URL(url);
  if (u.hostname === "api.github.com" && (res.status === 403 || res.status === 429)) {
    const alt = fromClone(u.pathname);
    if (alt) { responses[`GET ${url}`] = { ...alt, source: "git-clone" }; return new Response(JSON.stringify(alt.body), { status: alt.status, headers: { "content-type": "application/json" } }); }
  }
  let body: unknown = text; try { body = JSON.parse(text); } catch { /* text */ }
  // trim: keep only what the builder reads
  if (u.pathname.includes("/git/trees/") && body && typeof body === "object") body = { sha: (body as any).sha, truncated: (body as any).truncated, tree: (body as any).tree.map((t: any) => ({ path: t.path, type: t.type, size: t.size })) };
  responses[`GET ${url}`] = { status: res.status, body, source: "github" };
  return new Response(text, { status: res.status, headers: res.headers });
};

const pack = await fetchFrameworkPack(repo, { fetch: rec, now: () => "2026-12-07T00:00:00.000Z" });
fs.mkdirSync(out.split("/").slice(0, -1).join("/"), { recursive: true });
fs.writeFileSync(out, JSON.stringify({ _note: `Recorded ${new Date().toISOString().slice(0, 10)} by scripts/record-pack-fixture.mts. Entries with source "git-clone" were rebuilt from a clone of the repo because api.github.com refused this machine (403/429 from the sandbox proxy); file contents are real raw.githubusercontent.com responses.`, repo, responses }, null, 1) + "\n");
console.log(`${Object.keys(responses).length} responses; pack: ${pack.files.length} files, ${pack.bytes} chars, version ${pack.version}, api ${pack.api.length} lines`);
for (const f of pack.files) console.log(` ${f.kind.padEnd(8)} ${f.path} ${f.text.length}${f.truncated ? " (truncated)" : ""}`);
