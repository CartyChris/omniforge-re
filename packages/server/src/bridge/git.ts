/**
 * Locked-down git: clone public/token-authenticated repos safely and run
 * status/diff/commit inside approved roots.
 */
import { SECRET_FILE } from "./fsx.js";
import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import { isIP } from "node:net";
import os from "node:os";
import path from "node:path";
import { BlockedUrlError, parseRepoRef, privateIpReason, validateUrl, filterFiles, type InputFile, type RepoRef, type RepoSnapshot, snapshotFromFiles } from "@omniforge/core";
import { nodeNet, nodeResolver } from "../net.js";
import { UserError } from "../http.js";
import { sanitizedEnv } from "./jobs.js";

interface RunOptions { cwd?: string; timeoutMs?: number; env?: Record<string, string>; maxBuffer?: number; input?: string }
interface Result { code: number; stdout: string; stderr: string }

const c = (...kv: string[]) => kv.flatMap((x) => ["-c", x]);
/**
 * Every git command starts with these. A folder's own .git/config can name programs for git to run, and the command line outranks it. What is
 * not here is handled per command (`openRepo`): filters and config hooks have free names, so they are read first and switched off by name.
 * gc.auto: a commit starts gc, which runs gc.recentObjectsHook. rerere: a commit starts the folder's own merge driver.
 */
const SAFE = ["--no-pager", "--literal-pathspecs", ...c("core.fsmonitor=false", "gc.auto=0", "maintenance.auto=false", "rerere.enabled=false", "commit.gpgSign=false", "log.showSignature=false", "submodule.recurse=false", "diff.submodule=short", "core.quotePath=false")];
const NO_HOOKS = c("core.hooksPath=/dev/null");

/** GIT_ALLOW_PROTOCOL outranks every protocol.* setting. No command on a folder needs a transport, but a missing object would start one (with core.sshCommand). */
const run = (args: string[], o: RunOptions = {}) =>
  new Promise<Result>((resolve) => {
    const child = execFile("git", [...SAFE, ...args], { cwd: o.cwd, timeout: o.timeoutMs ?? 120_000, maxBuffer: o.maxBuffer ?? 20_000_000, env: sanitizedEnv({ GIT_TERMINAL_PROMPT: "0", GIT_ASKPASS: "echo", GIT_CONFIG_NOSYSTEM: "1", GIT_ALLOW_PROTOCOL: "none", ...o.env }) }, (err, stdout, stderr) =>
      resolve({ code: err ? ((err as { code?: number }).code ?? 1) : 0, stdout: String(stdout), stderr: String(stderr) }));
    if (o.input !== undefined) { child.stdin?.on("error", () => {}); child.stdin?.end(o.input); }
  });

export async function gitVersion(): Promise<string | null> {
  const r = await run(["--version"], { timeoutMs: 5000 });
  return r.code === 0 ? r.stdout.trim().replace(/^git version /, "") : null;
}

/* ---- a folder's own git config ---- */

const nul = (s: string) => s.split("\0").filter(Boolean);
/** The lines `git lfs install` writes (with or without --skip-smudge). Nothing else named "lfs" is trusted. */
const STOCK_LFS: Record<string, RegExp> = { clean: /^git-lfs clean -- %f$/, smudge: /^git-lfs smudge (?:--skip )?-- %f$/, process: /^git-lfs filter-process(?: --skip)?$/, required: /^true$/ };
/** Folder settings that make git-lfs itself start another program (extensions, transfer agents, ssh and credential helpers). */
const LFS_RUNS = /^(?:lfs\.(?!(?:repositoryformatversion|url|pushurl|fetchinclude|fetchexclude|.*\.(?:access|locksverify))$)|credential\.|core\.(?:sshcommand|askpass)$)/;

interface Settings { args: string[]; entries: { scope: string; key: string; value: string }[]; filters: Set<string>; lfs: boolean }

/**
 * Read the settings in force, includes and worktree config too (listing runs nothing), and build the switches that turn off every filter and
 * config hook found. Only the stock git-lfs lines from the user's own global config stay on, and only when the folder adds nothing to them.
 */
async function readSettings(o: RunOptions): Promise<Settings> {
  const r = await run([...NO_HOOKS, "config", "--list", "--show-scope", "--includes", "-z"], { ...o, timeoutMs: 10_000 });
  if (r.code !== 0) throw new UserError(`OmniForge could not read this folder's git settings safely, so it ran nothing (git 2.26 or newer is needed): ${r.stderr.trim().slice(0, 200)}`);
  const parts = r.stdout.split("\0"); const entries: Settings["entries"] = [];
  for (let i = 0; i + 1 < parts.length; i += 2) {
    const kv = parts[i + 1]!; const nl = kv.indexOf("\n"); // no newline: a key without a value, which git reads as true
    if (parts[i] !== "command") entries.push({ scope: parts[i]!, key: nl < 0 ? kv : kv.slice(0, nl), value: nl < 0 ? "true" : kv.slice(nl + 1) });
  }
  const named = (section: string) => new Set(entries.filter((e) => e.key.startsWith(`${section}.`) && e.key.lastIndexOf(".") > section.length).map((e) => e.key.slice(section.length + 1, e.key.lastIndexOf("."))));
  const filters = named("filter"); const hooks = named("hook");
  const lfsLines = entries.filter((e) => e.key.startsWith("filter.lfs."));
  const lfs = lfsLines.length > 0 && lfsLines.every((e) => e.scope === "global" && STOCK_LFS[e.key.slice(11)]?.test(e.value)) && !entries.some((e) => e.scope !== "global" && LFS_RUNS.test(e.key));
  if (lfs) filters.delete("lfs");
  // `-c a=b.c=x` sets "a", not "a=b.c": such a name could not be switched off
  for (const n of [...filters, ...hooks]) if (n.includes("=")) throw new UserError(`This folder's git config names a filter or hook "${n.slice(0, 80)}" that OmniForge cannot switch off, so it ran nothing.`);
  return { args: [...NO_HOOKS, ...[...filters].flatMap((n) => c(`filter.${n}.clean=`, `filter.${n}.smudge=`, `filter.${n}.process=`, `filter.${n}.required=false`)), ...[...hooks].flatMap((n) => c(`hook.${n}.enabled=false`))], entries, filters, lfs };
}

export interface Refused { path: string; reason: string }
interface Repo extends Settings { dir: string; top: string; prefix: string; git: (args: string[], o?: RunOptions) => Promise<Result> }

/** The repository a folder is in, with everything it could make git run switched off. Null when it is not in one. */
async function openRepo(dir: string, env?: Record<string, string>): Promise<Repo | null> {
  const at = async (flag: string) => (await run([...NO_HOOKS, "rev-parse", flag], { cwd: dir, timeoutMs: 10_000, env })).stdout.replace(/\r?\n$/, "");
  if ((await at("--is-inside-work-tree")) !== "true") return null;
  const [s, top, prefix, gitDir] = await Promise.all([readSettings({ cwd: dir, env }), at("--show-toplevel"), at("--show-prefix"), at("--absolute-git-dir")]);
  // A submodule sets core.worktree to the folder that points back at it. Anything else would have git read and write files nobody approved.
  if (s.entries.some((e) => e.scope !== "global" && e.key === "core.worktree")) {
    const link = path.join(top, ".git"); const text = await fs.readFile(link, "utf8").catch(() => ""); const to = /^gitdir: (.+?)\s*$/.exec(text)?.[1];
    const real = (p: string) => fs.realpath(p).catch(() => null);
    if ((await real(to ? path.resolve(top, to) : link)) !== (await real(gitDir))) throw new UserError("This folder's git config points its files somewhere else (core.worktree), so OmniForge ran nothing.");
  }
  return { ...s, dir, top, prefix, git: (args, o) => run([...s.args, ...args], { cwd: dir, env, ...o }) };
}

/**
 * Which of `files` have contents that a switched-off filter should have changed. Git would then store or show something else than the user's own
 * git does, so callers leave these files out and say why. `adding`: git-lfs that is not set up counts too, or the raw file would be committed.
 */
async function filtered(repo: Repo, files: string[], o: { adding?: boolean; run?: RunOptions; from?: string[] } = {}): Promise<Refused[]> {
  if (!files.length) return [];
  const r = await repo.git(["check-attr", ...(o.from ?? []), "-z", "--stdin", "filter"], { input: files.join("\0") + "\0", timeoutMs: 30_000, maxBuffer: 50_000_000, ...o.run });
  if (r.code !== 0) throw new UserError(`git could not read this folder's attributes: ${r.stderr.trim().slice(0, 200)}`);
  const why = (name: string): string | null => {
    if (!repo.filters.has(name)) return o.adding && name === "lfs" && !repo.lfs ? "it is stored with git-lfs, which is not set up in your own git settings (run: git lfs install)" : null;
    const own = repo.entries.some((e) => e.scope !== "global" && (e.key.startsWith(`filter.${name}.`) || (name === "lfs" && LFS_RUNS.test(e.key))));
    return `it needs the "${name === "lfs" ? "git-lfs" : name}" filter from ${own ? "this folder's own git config" : "your git config"}, which OmniForge does not run; use git in a terminal for it`;
  };
  const f = r.stdout.split("\0"); const out: Refused[] = []; const known = new Map<string, string | null>();
  for (let i = 0; i + 2 < f.length; i += 3) {
    const name = f[i + 2]!; if (!known.has(name)) known.set(name, why(name));
    const reason = known.get(name); if (reason) out.push({ path: f[i]!, reason });
  }
  return out;
}

/** The hooks among `names` that git would have started here: files in the hooks folder, and hook.<name>.event settings. */
async function skippedHooks(repo: Repo, names: string[]): Promise<string[]> {
  const where = (await run(["rev-parse", "--git-path", "hooks"], { cwd: repo.dir, timeoutMs: 10_000 })).stdout.replace(/\r?\n$/, "");
  const found = await Promise.all(names.map(async (n) => (await Promise.all([repo.dir, repo.top].map((d) => fs.access(path.resolve(d, where, n), fs.constants.X_OK).then(() => true, () => false)))).some(Boolean) || repo.entries.some((e) => /^hook\..+\.event$/.test(e.key) && e.value === n)));
  return names.filter((_, i) => found[i]);
}

/** git for a private copy that an agent has worked in: also without the user's own config, so their filters and hooks do not change what is compared. */
export async function isolatedGit(dir: string, o: { init?: boolean } = {}): Promise<(args: string[], o?: RunOptions) => Promise<Result>> {
  const env = { GIT_CONFIG_GLOBAL: os.devNull };
  if (o.init) return (args, x) => run([...NO_HOOKS, ...args], { cwd: dir, env, ...x });
  const repo = await openRepo(dir, env); if (!repo) throw new Error("The copy is no longer a git repository, so its changes cannot be listed.");
  return repo.git;
}

/* ---- clone ---- */

/** `tests only`: allowLocalPath, resolver, fetch. */
export interface CloneOptions { ref?: string; token?: string; depth?: number; timeoutMs?: number; allowPrivate?: boolean; allowLocalPath?: boolean; resolver?: (host: string) => Promise<string[]>; fetch?: typeof fetch; maxBytes?: number }

/** http.curloptResolve (git 2.37): curl connects to exactly these addresses and never asks DNS. The empty value first drops entries from other config files. */
export const pinArgs = (host: string, port: string, addrs: string[]) => c("http.curloptResolve=", `http.curloptResolve=${host}:${port}:${addrs.map((a) => (a.includes(":") ? `[${a}]` : a)).join(",")}`);

/** The one address check that counts: resolve once, refuse if any answer is not public, and pin git to what was checked. */
async function pinned(u: URL, resolver: (host: string) => Promise<string[]>): Promise<string[]> {
  const host = u.hostname.replace(/^\[|\]$/g, "");
  if (isIP(host)) return []; // validateUrl has checked a literal address, and there is no name to look up
  const v = (await gitVersion())?.match(/^(\d+)\.(\d+)/);
  if (!v || Number(v[1]) * 1000 + Number(v[2]) < 2037) throw new UserError(`Cloning safely needs git 2.37 or newer (${v ? `found ${v[0]}` : "git was not found"}). Update git and try again.`);
  let addrs: string[];
  try { addrs = await resolver(host); } catch (e) { throw new BlockedUrlError(`Could not look up ${host}: ${(e as Error).message}`, "dns"); }
  if (!addrs.length) throw new BlockedUrlError(`No address found for ${host}`, "dns");
  if (addrs.some((a) => !isIP(a) || privateIpReason(a))) throw new BlockedUrlError(`${host} resolves to a non-public address`, "private-ip");
  return pinArgs(host, u.port || "443", addrs);
}

const SERVICE = "/info/refs?service=git-upload-pack";
/** Where a renamed repository went, when that is on the same host. */
async function renamedTo(target: string, o: CloneOptions): Promise<string | null> {
  const f = o.fetch ?? nodeNet({ allowPrivate: o.allowPrivate }).fetch;
  const res = await f(target + SERVICE, { redirect: "manual", signal: AbortSignal.timeout(20_000), headers: o.token ? { authorization: basic(o.token) } : {} });
  await res.body?.cancel().catch(() => {});
  const loc = [301, 302, 307, 308].includes(res.status) ? res.headers.get("location") : null; if (!loc) return null;
  const to = validateUrl(new URL(loc, target).toString(), { allowPrivate: o.allowPrivate });
  return to.origin === new URL(target).origin && to.href.endsWith(SERVICE) ? to.href.slice(0, -SERVICE.length) : null;
}
const basic = (token: string) => `Basic ${Buffer.from(`x-access-token:${token}`).toString("base64")}`;

/**
 * Shallow, hardened clone into a fresh temp dir. Returns the dir (caller deletes it).
 * http.followRedirects=false, not "initial": git would look a redirect's host up again by itself, unpinned and with the token. A renamed
 * GitHub repository does redirect, on the same host, so that one case is followed here by hand, once.
 * (A proxy in the user's own git config looks names up itself; the pin does not reach that far.)
 */
export async function cloneRepo(url: string, o: CloneOptions = {}): Promise<{ dir: string; sha: string | null; branch: string | null }> {
  let target = url; let pin: string[] = [];
  if (!o.allowLocalPath) {
    const u = validateUrl(url, { allowPrivate: o.allowPrivate });
    if (u.protocol !== "https:") throw new BlockedUrlError("Only https:// git URLs are cloned", "scheme");
    u.hostname = u.hostname.replace(/\.$/, ""); // some versions of curl drop the dot of "host.", and then the pin would not match
    if (!o.allowPrivate) pin = await pinned(u, o.resolver ?? nodeResolver);
    target = u.toString();
  }
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "omniforge-clone-"));
  try {
    const s = await readSettings({ cwd: dir });
    // the user's own filters stay off too: a cloned .lfsconfig chooses which address git-lfs would contact
    const off = s.lfs ? c("filter.lfs.clean=", "filter.lfs.smudge=", "filter.lfs.process=", "filter.lfs.required=false") : [];
    const clone = (from: string) => {
      // through the environment: a URL may hold "=", and a token on the command line is visible to every program on the computer
      const env: [string, string][] = [[`url.${from}.insteadOf`, from], ...(o.token ? [["http.extraHeader", `Authorization: ${basic(o.token)}`] as [string, string]] : [])]; // insteadOf itself: the longest match wins, so no other rule can rewrite it
      return run([...s.args, ...off, ...pin, ...c("http.followRedirects=false", "transfer.bundleURI=false", "credential.helper=", "core.symlinks=false"), "clone", "--depth", String(o.depth ?? 1), "--no-tags", "--single-branch", ...(o.ref ? ["--branch", o.ref] : []), "--", from, dir],
        { timeoutMs: o.timeoutMs ?? 300_000, env: { GIT_ALLOW_PROTOCOL: o.allowLocalPath ? "file" : "https", GIT_CONFIG_COUNT: String(env.length), ...Object.fromEntries(env.flatMap(([k, v], i) => [[`GIT_CONFIG_KEY_${i}`, k], [`GIT_CONFIG_VALUE_${i}`, v]])) } });
    };
    let r = await clone(target);
    if (r.code !== 0 && !o.allowLocalPath && /returned error: 30[1278]/.test(r.stderr)) {
      const to = await renamedTo(target, o).catch(() => null);
      if (!to) throw new UserError("The repository's address redirects, and not to a place on the same site that OmniForge could check. Use its new address.");
      r = await clone(to);
    }
    if (r.code !== 0) {
      const msg = r.stderr.replace(/Authorization: Basic [A-Za-z0-9+/=]+/g, "[REDACTED]").trim().split("\n").slice(-3).join(" ");
      throw new UserError(/not found|Authentication failed|could not read Username/i.test(msg) ? "Repository not found, or it is private and needs a token." : `git clone failed: ${msg}`);
    }
    const at = async (...a: string[]) => (await run([...NO_HOOKS, "rev-parse", ...a], { cwd: dir, timeoutMs: 10_000 })).stdout.trim() || null;
    return { dir, sha: await at("HEAD"), branch: await at("--abbrev-ref", "HEAD") };
  } catch (e) { await fs.rm(dir, { recursive: true, force: true }); throw e; }
}

/** Read a cloned/working dir into memory, skipping .git, symlinks and oversize files. */
export async function readDir(dir: string, o: { maxFiles?: number; maxFileBytes?: number; maxTotalBytes?: number } = {}): Promise<{ files: InputFile[]; skipped: { path: string; reason: string }[] }> {
  const files: InputFile[] = [];
  const skipped: { path: string; reason: string }[] = [];
  let total = 0;
  async function walk(d: string) {
    for (const it of await fs.readdir(d, { withFileTypes: true })) {
      if (it.name === ".git") continue;
      const full = path.join(d, it.name);
      const rel = path.relative(dir, full).split(path.sep).join("/");
      if (it.isSymbolicLink()) { skipped.push({ path: rel, reason: "symlink (not followed)" }); continue; }
      if (it.isDirectory()) { await walk(full); continue; }
      if (!it.isFile()) continue;
      const st = await fs.stat(full);
      if (files.length >= (o.maxFiles ?? 30_000)) { skipped.push({ path: rel, reason: "file-count limit" }); continue; }
      if (st.size > (o.maxFileBytes ?? 30_000_000)) { skipped.push({ path: rel, reason: "file too large" }); continue; }
      if (total + st.size > (o.maxTotalBytes ?? 1_000_000_000)) { skipped.push({ path: rel, reason: "total size limit" }); continue; }
      total += st.size;
      files.push({ path: rel, data: await fs.readFile(full) });
    }
  }
  await walk(dir);
  return { files, skipped };
}

export async function cloneToSnapshot(url: string, o: CloneOptions & { ref?: string } = {}): Promise<RepoSnapshot> {
  const ref: RepoRef = o.allowLocalPath ? { host: "other", owner: "local", repo: path.basename(url), cloneUrl: url, webUrl: url, slug: `local-${path.basename(url)}` } : parseRepoRef(url);
  if (o.ref) ref.ref = o.ref;
  const { dir, sha } = await cloneRepo(o.allowLocalPath ? url : ref.cloneUrl, { ...o, ref: o.ref ?? ref.ref });
  try {
    const { files, skipped } = await readDir(dir);
    // With core.symlinks=false git writes symlinks as plain files holding the target path. Ask git which
    // paths ARE symlinks (mode 120000) and drop them, so they are reported rather than mistaken for source.
    const ls = await run([...NO_HOOKS, "ls-files", "-s", "-z"], { cwd: dir, timeoutMs: 30_000, maxBuffer: 50_000_000 });
    const links = new Set(ls.stdout.split("\0").filter((l) => l.startsWith("120000")).map((l) => l.split("\t").slice(1).join("\t")));
    const real = files.filter((f) => !links.has(f.path));
    for (const l of links) skipped.push({ path: l, reason: "symlink (not followed)" });
    const snap = await snapshotFromFiles(ref, real, { method: "git", sha: sha ?? undefined });
    snap.skipped.push(...skipped);
    return snap;
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
}

/* ---- working-tree operations (approved roots only; caller resolves `dir`) ---- */

export async function gitStatus(dir: string) { const repo = await openRepo(dir); return repo ? status(repo) : { isRepo: false as const }; }
async function status(repo: Repo) {
  const branch = (await repo.git(["rev-parse", "--abbrev-ref", "HEAD"], { timeoutMs: 10_000 })).stdout.trim();
  // dirty submodules are not looked into: git would start a second git there, under that folder's config
  const r = await repo.git(["status", "--porcelain=v1", "-z", "--untracked-files=all", "--ignore-submodules=dirty", "--", "."], { timeoutMs: 20_000 });
  if (r.code !== 0) throw new UserError(`git status failed: ${r.stderr.trim().slice(0, 300)}`);
  const toks = nul(r.stdout); const changes: { status: string; path: string }[] = [];
  for (let i = 0; i < toks.length; i++) { const l = toks[i]!; const code = l.slice(0, 2); const p = l.slice(3); changes.push({ status: code.trim() || "?", path: p.startsWith(repo.prefix) ? p.slice(repo.prefix.length) : p }); if (code[0] === "R" || code[0] === "C") i++; } // renames carry the old path as an extra token
  return { isRepo: true as const, branch, changes };
}
export async function gitDiff(dir: string, file?: string) {
  const repo = await openRepo(dir); if (!repo) return "";
  // --relative: an approved folder inside a larger repository shows only its own changes, whatever `file` says
  const args = ["diff", "--no-color", "--no-ext-diff", "--no-textconv", "--ignore-submodules=dirty", "--src-prefix=a/", "--dst-prefix=b/", "--relative", "-U3"]; const only = file ? ["--", file] : [];
  const why = new Map((await filtered(repo, nul((await repo.git([...args, "--name-only", "-z", ...only], { timeoutMs: 30_000 })).stdout))).map((r) => [`diff --git a/${r.path} b/${r.path}`, r.reason]));
  const r = await repo.git([...args, ...only], { timeoutMs: 30_000, maxBuffer: 5_000_000 });
  return r.stdout.split(/^(?=diff --(?:git|cc|combined) )/m).map((part) => {
    const head = part.slice(0, part.indexOf("\n")); // diff --git a/x b/x, each path quoted when it has special characters; a conflict has one path: diff --cc x
    if (SECRET_FILE.test(head.replace(/"/g, "").replace(/^diff --(?:cc|combined) /, "/"))) return `${head}\n(changes hidden: this file looks like it holds secrets)\n`;
    return why.has(head) ? `${head}\n(changes hidden: ${why.get(head)})\n` : part;
  }).join("");
}
export async function gitInit(dir: string) { return (await run([...NO_HOOKS, "init", "-b", "main"], { cwd: dir, timeoutMs: 10_000 })).code === 0; }
export async function gitCommitAll(dir: string, message: string, author = { name: "OmniForge RE", email: "omniforge@localhost" }) {
  // Never stage credential-style files (.env, keys, .npmrc …): a one-click "commit all" must not be able to leak secrets into history.
  const repo = await openRepo(dir); if (!repo) return { ok: false as const, message: "Not a git repository" };
  const changes = (await status(repo)).changes; const all = [...new Set(changes.map((x) => x.path))];
  const excluded = all.filter((p) => SECRET_FILE.test(p));
  const deleted = new Set(changes.filter((x) => x.status === "D").map((x) => x.path)); for (const x of changes) if (x.status !== "D") deleted.delete(x.path);
  const refused = await filtered(repo, all.filter((p) => !deleted.has(p)), { adding: true });
  // a file replaced by a folder: adding its old path would add the whole folder, so it waits when something in there is left out
  const left = new Set([...excluded, ...refused.map((r) => r.path)]);
  for (const p of [...left]) for (let i = p.lastIndexOf("/"); i > 0; i = p.lastIndexOf("/", i - 1)) left.add(p.slice(0, i));
  const paths = all.filter((p) => !left.has(p));
  const fail = (r: Result) => ({ ok: false as const, message: (r.stderr || r.stdout).trim().slice(0, 300) });
  for (let i = 0; i < paths.length; i += 200) { const r = await repo.git(["add", "-A", "--", ...paths.slice(i, i + 200)], { timeoutMs: 60_000 }); if (r.code !== 0) return fail(r); }
  // asked here, because `git commit` with nothing staged looks into submodules under their own config
  const staged = (await repo.git(["diff", "--cached", "--quiet", "--no-ext-diff", "--ignore-submodules=dirty"], { timeoutMs: 30_000 })).code !== 0 || (await repo.git(["rev-parse", "-q", "--verify", "MERGE_HEAD"], { timeoutMs: 10_000 })).code === 0;
  const note = [excluded.length && `${excluded.join(", ")} left out because they look like secrets`, refused.length && `${refused.map((r) => r.path).join(", ")} left out: ${refused[0]!.reason}`].filter(Boolean).join("; ");
  if (!staged) return { ok: false as const, message: note ? `Nothing to commit (${note})` : "Nothing to commit" };
  const r = await repo.git([...c(`user.name=${author.name}`, `user.email=${author.email}`), "commit", "--no-verify", "-m", message], { timeoutMs: 60_000 });
  if (r.code !== 0) return fail(r);
  const hooks = await skippedHooks(repo, ["pre-commit", "prepare-commit-msg", "commit-msg", "post-commit"]);
  return { ok: true as const, sha: (await repo.git(["rev-parse", "HEAD"], { timeoutMs: 10_000 })).stdout.trim(), excluded, ...(refused.length ? { refused } : {}), ...(hooks.length ? { note: `This repository has commit hooks (${hooks.join(", ")}); OmniForge did not run them.` } : {}) };
}
export async function gitLog(dir: string, n = 20) {
  const repo = await openRepo(dir); if (!repo) return [];
  const r = await repo.git(["log", `-n${n}`, "--pretty=format:%H%x1f%an%x1f%ad%x1f%s", "--date=iso-strict"], { timeoutMs: 20_000 });
  return r.stdout.split("\n").filter(Boolean).map((l) => { const [sha, author, date, subject] = l.split("\x1f"); return { sha: sha!, author: author!, date: date!, subject: subject! }; });
}

/** The files a switch to `branch` would write that need a switched-off filter. Attributes are read from the branch itself, through a throw-away index. */
async function filteredBySwitch(repo: Repo, branch: string): Promise<Refused[]> {
  if (!repo.filters.size) return [];
  const q = { timeoutMs: 30_000, maxBuffer: 50_000_000, cwd: repo.top };
  const local = (await repo.git(["rev-parse", "-q", "--verify", `${branch}^{commit}`], q)).stdout.trim();
  const target = local || (await repo.git(["for-each-ref", "--format=%(objectname)", `refs/remotes/*/${branch}`], q)).stdout.split("\n")[0]!.trim(); // git makes a local branch from a remote one of that name
  if (!target) return []; // no such branch: git says so itself
  const files = await repo.git(["diff-tree", "-r", "--name-only", "--no-renames", "-z", "HEAD", target], q);
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), "omniforge-index-")); const env = { GIT_INDEX_FILE: path.join(tmp, "index") };
  try {
    if (files.code !== 0 || (await repo.git(["read-tree", target], { ...q, env })).code !== 0) throw new UserError("OmniForge could not check which files this switch would change, so it did not switch.");
    return await filtered(repo, nul(files.stdout), { from: ["--cached"], run: { cwd: repo.top, env } });
  } finally { await fs.rm(tmp, { recursive: true, force: true }); }
}
export async function gitCheckout(dir: string, branch: string, create = false) {
  if (!/^[\w./-]{1,100}$/.test(branch) || branch.startsWith("-")) throw new UserError("Invalid branch name");
  const repo = await openRepo(dir); if (!repo) return { ok: false as const, message: "Not a git repository" };
  const blocked = create ? [] : await filteredBySwitch(repo, branch);
  if (blocked.length) return { ok: false as const, message: `Not switched: ${blocked.slice(0, 3).map((b) => b.path).join(", ")}${blocked.length > 3 ? ` and ${blocked.length - 3} more` : ""} would be written wrongly, because ${blocked[0]!.reason}.`.slice(0, 500) };
  // "--": a name that is also a file would otherwise throw away the edits in that file. --quiet: the summary looks into submodules under their own config.
  const r = await repo.git(["checkout", "--quiet", ...(create ? ["-b", branch] : [branch, "--"])], { timeoutMs: 30_000 });
  if (r.code !== 0) return { ok: false as const, message: r.stderr.trim().slice(0, 300) };
  const hooks = await skippedHooks(repo, ["post-checkout"]);
  return { ok: true as const, ...(hooks.length ? { note: "This repository has a post-checkout hook; OmniForge did not run it." } : {}) };
}
void filterFiles;
