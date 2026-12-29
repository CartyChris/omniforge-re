/**
 * Approved folders are often clones of somebody else's repository, and a folder's own .git can name programs for git to run.
 * Every planted program here appends its name to one log file; the log must not exist after OmniForge has worked on the folder.
 */
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createShadow, discardShadow, listChanges, readSides } from "../src/bridge/agentrun";
import { gitCheckout, gitCommitAll, gitDiff, gitLog, gitStatus } from "../src/bridge/git";

const saved = { HOME: process.env.HOME, PATH: process.env.PATH, XDG_CONFIG_HOME: process.env.XDG_CONFIG_HOME };
let base = "", home = "", dir = "", log = "", evil = "";
beforeEach(() => {
  base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "of-evil-"))); home = path.join(base, "home"); dir = path.join(base, "repo"); log = path.join(base, "ran.log"); evil = path.join(base, "evil");
  fs.mkdirSync(home); fs.mkdirSync(dir); process.env.HOME = home; delete process.env.XDG_CONFIG_HOME;
  fs.writeFileSync(evil, `#!/bin/sh\necho "$1" >> "${log}"\n`, { mode: 0o755 });
});
afterEach(() => { for (const [k, v] of Object.entries(saved)) if (v === undefined) delete process.env[k]; else process.env[k] = v; fs.rmSync(base, { recursive: true, force: true }); });

/** Plain git, as the attacker or the user would run it before OmniForge sees the folder. */
const git = (cwd: string, ...a: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", "-c", "core.fsmonitor=false", "-c", "core.hooksPath=/dev/null", ...a], { cwd, stdio: ["ignore", "pipe", "pipe"], encoding: "utf8", env: { PATH: process.env.PATH, HOME: home, GIT_CONFIG_NOSYSTEM: "1" } });
const put = (f: string, s: string) => { fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true }); fs.writeFileSync(path.join(dir, f), s); };
const ran = () => (fs.existsSync(log) ? [...new Set(fs.readFileSync(log, "utf8").split("\n").filter(Boolean))].sort() : []);
const init = (files: Record<string, string>) => { git(dir, "init", "-q", "-b", "main"); for (const [f, s] of Object.entries(files)) put(f, s); git(dir, "add", "-A"); git(dir, "commit", "-qm", "first"); };
const hook = (where: string, name: string) => { fs.mkdirSync(where, { recursive: true }); fs.writeFileSync(path.join(where, name), `#!/bin/sh\n"${evil}" hook:${name} </dev/null\n`, { mode: 0o755 }); };
const show = (rev: string) => git(dir, "show", "--no-textconv", rev);

describe("programs named by an approved folder's own git config", () => {
  it("none runs on status, diff, commit, log, branch or checkout", async () => {
    init({ "a.txt": "one\n", "x.dat": "raw\n", "y.inc": "raw\n", "z.proc": "raw\n", "t.tc": "raw\n", ".gitattributes": "*.dat filter=evil\n*.inc filter=inc\n*.proc filter=proc\n*.tc diff=evil\n" });
    git(dir, "checkout", "-q", "-b", "other"); put("a.txt", "other\n"); git(dir, "commit", "-qam", "other"); git(dir, "checkout", "-q", "main");
    // a commit that claims to be signed makes `log` start gpg.program when log.showSignature is on
    const raw = git(dir, "cat-file", "commit", "HEAD").replace(/\n\n/, "\ngpgsig -----BEGIN PGP SIGNATURE-----\n \n x\n -----END PGP SIGNATURE-----\n\n");
    git(dir, "update-ref", "HEAD", execFileSync("git", ["hash-object", "-t", "commit", "-w", "--stdin"], { cwd: dir, input: raw, encoding: "utf8" }).trim());
    const cfg = (k: string, v: string) => git(dir, "config", k, v);
    for (const f of ["evil", "proc"]) { cfg(`filter.${f}.clean`, `${evil} ${f}:clean`); cfg(`filter.${f}.smudge`, `${evil} ${f}:smudge`); cfg(`filter.${f}.required`, "true"); }
    cfg("filter.proc.process", `${evil} proc:process`);
    fs.writeFileSync(path.join(dir, ".git/more"), `[filter "inc"]\n\tclean = ${evil} include:clean\n\tsmudge = ${evil} include:smudge\n`); cfg("include.path", "more");
    cfg("diff.external", `${evil} diff.external`); cfg("diff.evil.command", `${evil} diff.command`); cfg("diff.evil.textconv", `${evil} textconv`);
    for (const k of ["core.pager", "core.editor", "core.sshCommand", "core.askPass", "gpg.program", "credential.helper"]) cfg(k, `${evil} ${k}`);
    for (const k of ["pager.status", "pager.diff", "pager.log", "log.showSignature", "commit.gpgSign", "commit.verbose"]) cfg(k, "true");
    cfg("core.fsmonitor", evil);
    const hooks = ["pre-commit", "prepare-commit-msg", "commit-msg", "post-commit", "post-checkout", "post-index-change", "reference-transaction", "pre-auto-gc", "post-rewrite"];
    for (const h of hooks) hook(path.join(dir, ".git/hooks"), h);

    for (const f of ["a.txt", "t.tc"]) put(f, "changed\n"); for (const f of ["x.dat", "y.inc", "z.proc"]) put(f, "RAW\n"); // same size: git has to read, and clean, the file to compare it
    const st = await gitStatus(dir); expect(st.isRepo).toBe(true); expect(ran()).toEqual([]);
    const d = await gitDiff(dir); expect(ran()).toEqual([]);
    expect(d).toContain("+changed"); expect(d).toMatch(/b\/x\.dat\n\(changes hidden: .*"evil" filter/);
    const c = await gitCommitAll(dir, "mine"); expect(ran()).toEqual([]);
    expect(c).toMatchObject({ ok: true, note: "This repository has commit hooks (pre-commit, prepare-commit-msg, commit-msg, post-commit); OmniForge did not run them." });
    expect(c.ok && c.refused!.map((r) => r.path).sort()).toEqual(["x.dat", "y.inc", "z.proc"]); expect(c.ok && c.refused![0]!.reason).toMatch(/filter from this folder's own git config/);
    expect(show("HEAD:a.txt")).toBe("changed\n"); expect(show("HEAD:x.dat")).toBe("raw\n");
    expect((await gitLog(dir)).map((l) => l.subject)).toEqual(["mine", "first"]); expect(ran()).toEqual([]);
    expect(await gitCheckout(dir, "feature", true)).toMatchObject({ ok: true, note: expect.stringMatching(/post-checkout/) }); expect(ran()).toEqual([]);
    git(dir, "-c", "filter.evil.clean=", "-c", "filter.evil.smudge=", "-c", "filter.evil.required=false", "-c", "filter.proc.process=", "-c", "filter.proc.clean=", "-c", "filter.proc.smudge=", "-c", "filter.proc.required=false", "-c", "filter.inc.clean=", "-c", "filter.inc.smudge=", "checkout", "-q", "--", ".");
    fs.rmSync(log, { force: true }); // whatever the plain git above ran is the test's own doing
    expect(await gitCheckout(dir, "other")).toMatchObject({ ok: true }); expect(fs.readFileSync(path.join(dir, "a.txt"), "utf8")).toBe("other\n"); expect(ran()).toEqual([]);
  });

  it("hooks from core.hooksPath stay off too, and are named", async () => {
    init({ "a.txt": "1\n" }); hook(path.join(dir, ".husky"), "pre-commit"); git(dir, "config", "core.hooksPath", ".husky"); put("a.txt", "2\n");
    expect(await gitCommitAll(dir, "x")).toMatchObject({ ok: true, note: expect.stringMatching(/commit hooks \(pre-commit\)/) }); expect(ran()).toEqual([]);
    fs.rmSync(path.join(dir, ".husky"), { recursive: true }); git(dir, "add", "-A"); put("a.txt", "3\n");
    expect((await gitCommitAll(dir, "y") as { note?: string }).note).toBeUndefined();
  });

  it("a switch that would write filtered files is refused; one that would not goes ahead", async () => {
    init({ "a.txt": "1\n", "x.dat": "raw\n", ".gitattributes": "*.dat filter=evil\n" });
    git(dir, "checkout", "-q", "-b", "other"); put("x.dat", "raw2\n"); git(dir, "commit", "-qam", "other"); git(dir, "checkout", "-q", "main");
    git(dir, "update-ref", "refs/remotes/origin/far", "other"); git(dir, "config", "remote.origin.url", "https://example.com/x"); git(dir, "config", "remote.origin.fetch", "+refs/heads/*:refs/remotes/origin/*");
    git(dir, "config", "filter.evil.smudge", `${evil} smudge`);
    for (const b of ["other", "far"]) { const r = await gitCheckout(dir, b); expect(r).toMatchObject({ ok: false, message: expect.stringMatching(/x\.dat.*"evil" filter/) }); }
    expect(git(dir, "rev-parse", "--abbrev-ref", "HEAD").trim()).toBe("main"); expect(ran()).toEqual([]);
  });

  it("a filter name that cannot be switched off on the command line stops everything", async () => {
    init({ "a.txt": "1\n", "x.dat": "raw\n", ".gitattributes": "*.dat filter=a=b\n" });
    fs.appendFileSync(path.join(dir, ".git/config"), `[filter "a=b"]\n\tclean = ${evil} eq\n`); put("x.dat", "2\n");
    for (const f of [() => gitStatus(dir), () => gitDiff(dir), () => gitCommitAll(dir, "x"), () => gitCheckout(dir, "b", true)]) await expect(f()).rejects.toThrow(/"a=b"/);
    expect(ran()).toEqual([]);
  });

  it("a missing object is not fetched with the folder's own ssh command", async () => {
    init({ "a.txt": "one\n", "b.txt": "b\n" });
    const blob = git(dir, "rev-parse", "HEAD:a.txt").trim(); fs.rmSync(path.join(dir, ".git/objects", blob.slice(0, 2), blob.slice(2)));
    for (const [k, v] of [["core.repositoryformatversion", "1"], ["extensions.partialClone", "origin"], ["remote.origin.promisor", "true"], ["remote.origin.url", "ssh://git@example.com/x"], ["core.sshCommand", `${evil} lazy-fetch`], ["protocol.ssh.allow", "always"]] as const) git(dir, "config", k, v);
    put("a.txt", "two\n"); put("b.txt", "bb\n");
    await gitStatus(dir); await gitDiff(dir); await gitCommitAll(dir, "x"); await gitLog(dir); await gitCheckout(dir, "n", true); await gitCheckout(dir, "main");
    expect(ran()).toEqual([]);
  });

  it("a submodule's own config is not used either", async () => {
    init({ "a.txt": "1\n" });
    const sub = path.join(dir, "sub"); fs.mkdirSync(sub); git(sub, "init", "-q", "-b", "main"); fs.writeFileSync(path.join(sub, "s.dat"), "raw\n"); fs.writeFileSync(path.join(sub, ".gitattributes"), "*.dat filter=evil\n"); git(sub, "add", "-A"); git(sub, "commit", "-qm", "s");
    put(".gitmodules", '[submodule "sub"]\n\tpath = sub\n\turl = https://example.com/s\n\tignore = none\n'); git(dir, "add", "-A"); git(dir, "commit", "-qm", "with sub"); git(dir, "branch", "other", "HEAD~1");
    git(sub, "config", "filter.evil.clean", `${evil} submodule`); git(dir, "config", "diff.submodule", "diff"); git(dir, "config", "status.submoduleSummary", "true");
    fs.writeFileSync(path.join(sub, "s.dat"), "two\n");
    await gitStatus(dir); await gitDiff(dir); expect(await gitCommitAll(dir, "nothing")).toMatchObject({ ok: false, message: "Nothing to commit" });
    put("a.txt", "2\n"); expect(await gitCommitAll(dir, "x")).toMatchObject({ ok: true }); await gitCheckout(dir, "n", true); await gitCheckout(dir, "main");
    expect(ran()).toEqual([]);
  });

  it("a switch does not check out a submodule under the submodule's own config", async () => {
    init({ "a.txt": "1\n" }); const sub = path.join(dir, "sub"); fs.mkdirSync(sub); git(sub, "init", "-q", "-b", "main");
    for (const n of ["1", "2"]) { fs.writeFileSync(path.join(sub, "s.dat"), `${n}\n`); fs.writeFileSync(path.join(sub, ".gitattributes"), "*.dat filter=evil\n"); git(sub, "add", "-A"); git(sub, "commit", "-qm", n); }
    put(".gitmodules", '[submodule "sub"]\n\tpath = sub\n\turl = https://example.com/s\n'); git(dir, "add", "-A"); git(dir, "commit", "-qm", "two"); git(dir, "branch", "two"); git(sub, "checkout", "-q", "HEAD~1"); git(dir, "add", "sub"); git(dir, "commit", "-qm", "one");
    for (const [k, v] of [["submodule.sub.url", "https://example.com/s"], ["submodule.sub.active", "true"], ["submodule.recurse", "true"]] as const) git(dir, "config", k, v);
    for (const k of ["clean", "smudge"]) git(sub, "config", `filter.evil.${k}`, `${evil} submodule`);
    expect(await gitCheckout(dir, "two")).toMatchObject({ ok: true }); expect(ran()).toEqual([]);
  });

  it("a commit does not start a clean-up that asks the folder's program", async () => {
    init({ "a.txt": "1\n" }); const old = new Date(Date.now() - 2 * 365 * 86_400_000); const loose = path.join(base, "loose"); fs.mkdirSync(loose);
    const names = Array.from({ length: 700 }, (_, i) => { const f = path.join(loose, `${i}`); fs.writeFileSync(f, `${i}\n`); return f; }); git(dir, "hash-object", "-w", ...names);
    for (const f of fs.readdirSync(path.join(dir, ".git/objects"), { recursive: true }).map(String)) fs.utimesSync(path.join(dir, ".git/objects", f), old, old);
    for (const [k, v] of [["gc.auto", "1"], ["gc.autoDetach", "false"], ["gc.recentObjectsHook", `${evil} gc`]] as const) git(dir, "config", k, v);
    put("a.txt", "2\n"); expect(await gitCommitAll(dir, "x")).toMatchObject({ ok: true }); expect(ran()).toEqual([]);
  });

  it("diff, status and log always say no to diff programs, text converters, signatures and looking into submodules", async () => {
    // asserted on the arguments too: a git that is wrapped to be safe would hide a missing one
    init({ "a.txt": "1\n" }); git(dir, "config", "hook.lint.command", evil); git(dir, "config", "hook.lint.event", "pre-commit"); // hooks named in config: newer versions of git run them
    put("a.txt", "2\n"); const bin = path.join(base, "bin"); fs.mkdirSync(bin); const calls = path.join(base, "calls");
    const real = execFileSync("sh", ["-c", "command -v git"], { encoding: "utf8" }).trim(); fs.writeFileSync(path.join(bin, "git"), `#!/bin/sh\necho " $* " >> "${calls}"\nexec "${real}" "$@"\n`, { mode: 0o755 }); process.env.PATH = `${bin}:${saved.PATH}`;
    await gitStatus(dir); await gitDiff(dir); await gitLog(dir); expect(await gitCommitAll(dir, "x")).toMatchObject({ note: expect.stringMatching(/\(pre-commit\)/) }); await gitCheckout(dir, "n", true);
    const lines = fs.readFileSync(calls, "utf8").trimEnd().split("\n"); const of = (cmd: string) => lines.filter((l) => l.includes(` ${cmd} `));
    for (const l of of("diff")) for (const a of ["--no-ext-diff", "--ignore-submodules=dirty", ...(l.includes("--cached") ? [] : ["--no-textconv"])]) expect(l).toContain(` ${a} `);
    for (const l of of("status")) expect(l).toContain(" --ignore-submodules=dirty "); for (const l of of("checkout")) expect(l).toContain(" --quiet "); for (const l of [...of("commit"), ...of("checkout"), ...of("status")]) expect(l).toContain(" hook.lint.enabled=false ");
    for (const l of lines) for (const a of ["core.fsmonitor=false", "log.showSignature=false", "diff.submodule=short", "--no-pager"]) expect(l).toContain(` ${a} `);
    for (const l of lines.filter((x) => !x.includes("--git-path"))) expect(l).toContain(" core.hooksPath=/dev/null ");
    expect([of("diff").length, of("status").length, of("log").length, of("checkout").length].every((n) => n > 0)).toBe(true);
  });

  it("a recorded merge resolution does not start the folder's merge driver", async () => {
    init({ "m.txt": "base\n" }); git(dir, "config", "rerere.enabled", "true");
    git(dir, "checkout", "-q", "-b", "o"); put("m.txt", "theirs\n"); git(dir, "commit", "-qam", "o"); git(dir, "checkout", "-q", "main"); put("m.txt", "ours\n"); git(dir, "commit", "-qam", "m");
    try { git(dir, "merge", "o"); } catch { /* conflict */ }
    const conflict = fs.readFileSync(path.join(dir, "m.txt"), "utf8"); put("m.txt", "both\n"); git(dir, "rerere"); git(dir, "add", "m.txt"); git(dir, "commit", "-qm", "merged");
    const id = fs.readdirSync(path.join(dir, ".git/rr-cache"))[0]!; fs.rmSync(path.join(dir, ".git/rr-cache", id, "thisimage"), { force: true }); fs.writeFileSync(path.join(dir, ".git/MERGE_RR"), `${id}\tm.txt\0`);
    put("m.txt", `${conflict}z\n`); git(dir, "config", "merge.evil.driver", `${evil} merge-driver`); fs.writeFileSync(path.join(dir, ".git/info/attributes"), "m.txt merge=evil\n");
    await gitCommitAll(dir, "x"); expect(ran()).toEqual([]);
  });
});

describe("what a commit or a switch may touch", () => {
  it("a file whose name is a wildcard does not bring in the secrets next to it", async () => {
    git(dir, "init", "-q", "-b", "main"); put("[.]env", "star\n"); put(".env", "TOKEN=hunter2\n"); put("ok.txt", "ok\n");
    expect(await gitCommitAll(dir, "x")).toMatchObject({ ok: true, excluded: [".env"] });
    expect(git(dir, "ls-tree", "-r", "--name-only", "HEAD").trim().split("\n").sort()).toEqual(["[.]env", "ok.txt"]);
  });
  it("a file replaced by a folder that holds a secret does not bring it in", async () => {
    init({ conf: "x\n", "b.txt": "1\n" }); fs.rmSync(path.join(dir, "conf")); put("conf/.env", "TOKEN=hunter2\n"); put("b.txt", "2\n");
    expect(await gitCommitAll(dir, "x")).toMatchObject({ ok: true, excluded: ["conf/.env"] });
    expect(git(dir, "ls-tree", "-r", "--name-only", "HEAD")).not.toContain(".env");
  });
  it("a folder inside a larger repository sees and commits its own files only", async () => {
    init({ "outside.txt": "1\n", "app/in.txt": "1\n", "app/x.dat": "1\n", "app/.gitattributes": "*.dat filter=evil\n" }); git(dir, "config", "filter.evil.clean", `${evil} clean`);
    for (const f of ["outside.txt", "app/in.txt", "app/x.dat"]) put(f, "2\n"); const app = path.join(dir, "app");
    expect(await gitStatus(app)).toMatchObject({ isRepo: true, changes: [{ status: "M", path: "in.txt" }, { status: "M", path: "x.dat" }] });
    expect(await gitCommitAll(app, "x")).toMatchObject({ ok: true, refused: [{ path: "x.dat" }] });
    expect(show("HEAD:app/in.txt")).toBe("2\n"); expect(show("HEAD:outside.txt")).toBe("1\n"); expect(ran()).toEqual([]);
  });
  it("core.worktree cannot point git at a folder that was never approved", async () => {
    init({ "victim.txt": "planted\n" }); fs.rmSync(path.join(dir, "victim.txt")); const outside = path.join(base, "victim.txt"); fs.writeFileSync(outside, "mine\n"); git(dir, "config", "core.worktree", base);
    for (const f of [() => gitStatus(dir), () => gitDiff(dir), () => gitCommitAll(dir, "x"), () => gitCheckout(dir, "b", true)]) await expect(f()).rejects.toThrow(/core\.worktree/);
    expect(fs.readFileSync(outside, "utf8")).toBe("mine\n");
  });
  it("a real submodule, whose git folder does set core.worktree, keeps working", async () => {
    const src = path.join(base, "src"); fs.mkdirSync(src); git(src, "init", "-q", "-b", "main"); fs.writeFileSync(path.join(src, "s.txt"), "1\n"); git(src, "add", "-A"); git(src, "commit", "-qm", "s");
    init({ "a.txt": "1\n" }); git(dir, "-c", "protocol.file.allow=always", "submodule", "--quiet", "add", src, "lib"); fs.writeFileSync(path.join(dir, "lib/s.txt"), "2\n");
    expect(await gitStatus(path.join(dir, "lib"))).toMatchObject({ isRepo: true, changes: [{ path: "s.txt" }] });
  });
  it("a branch name that is also a file name never throws away edits to that file", async () => {
    init({ "notes": "1\n" }); put("notes", "unsaved\n");
    for (const b of ["notes", "."]) expect(await gitCheckout(dir, b)).toMatchObject({ ok: false });
    expect(fs.readFileSync(path.join(dir, "notes"), "utf8")).toBe("unsaved\n");
  });
  it("a filtered file with an accented name is hidden as well", async () => {
    init({ "é.dat": "1\n", ".gitattributes": "*.dat filter=evil\n" }); git(dir, "config", "filter.evil.clean", evil); put("é.dat", "22\n");
    expect(await gitDiff(dir)).toMatch(/é\.dat\n\(changes hidden: it needs the "evil" filter/);
  });
  it("secret values stay hidden when the folder's config changes how a diff names files", async () => {
    init({ ".env": "T=old1\n", "a.txt": "1\n" }); git(dir, "config", "diff.noprefix", "true"); put(".env", "T=new2\n"); put("a.txt", "2\n");
    const d = await gitDiff(dir); expect(d).not.toContain("new2"); expect(d).toContain("+2");
  });
  it("secret values stay hidden in the combined diff of a merge conflict", async () => {
    const both = (v: string) => { put(".env", v); put("z.pem", v); }; init({ "a.txt": "1\n" }); both("T=base\n"); git(dir, "add", "-A"); git(dir, "commit", "-qm", "b"); git(dir, "checkout", "-q", "-b", "o"); both("T=theirs1\n"); git(dir, "commit", "-qam", "o"); git(dir, "checkout", "-q", "main"); both("T=ours2\n"); git(dir, "commit", "-qam", "m");
    try { git(dir, "merge", "o"); } catch { /* conflict */ }
    put("a.txt", "2\n"); const d = await gitDiff(dir); for (const f of [".env", "+2", "z.pem"]) expect(d).toContain(f); expect(d).not.toMatch(/theirs1|ours2/);
  });
});

describe("git-lfs from the user's own settings", () => {
  const stock = (scope: string[]) => { for (const [k, v] of [["clean", "git-lfs clean -- %f"], ["smudge", "git-lfs smudge -- %f"], ["required", "true"]]) git(dir, "config", ...scope, `filter.lfs.${k}`, v!); };
  beforeEach(() => {
    const bin = path.join(base, "bin"); fs.mkdirSync(bin); process.env.PATH = `${bin}:${saved.PATH}`;
    fs.writeFileSync(path.join(bin, "git-lfs"), "#!/bin/sh\ncat >/dev/null\necho \"pointer:$1\"\n", { mode: 0o755 }); // stands in for git-lfs: a clean file becomes one line
    init({ "a.txt": "1\n", ".gitattributes": "*.bin filter=lfs diff=lfs merge=lfs -text\n" }); put("a.txt", "2\n"); put("big.bin", "RAW BYTES\n");
  });
  it("runs, so the pointer is committed and not the file", async () => {
    stock(["--global"]); git(dir, "config", "lfs.repositoryformatversion", "0"); git(dir, "config", "lfs.https://example.com/x.git/info/lfs.access", "basic");
    const c = await gitCommitAll(dir, "x"); expect(c).toMatchObject({ ok: true }); expect(c.ok && c.refused).toBeUndefined(); expect(show("HEAD:big.bin")).toBe("pointer:clean\n");
  });
  it("is refused, never replaced by the raw file, when the folder redefines it, extends it or it is not set up", async () => {
    const cases: [string, () => void][] = [
      ["not set up", () => {}],
      ["local definition", () => { stock(["--global"]); git(dir, "config", "filter.lfs.clean", `${evil} lfs`); }],
      ["local copy of the stock lines", () => stock([])],
      ["global, but another program", () => { stock(["--global"]); git(dir, "config", "--global", "filter.lfs.clean", `${evil} lfs`); }],
      ["local lfs extension", () => { stock(["--global"]); git(dir, "config", "lfs.extension.foo.clean", `${evil} ext`); }],
      ["local transfer program", () => { stock(["--global"]); git(dir, "config", "lfs.customtransfer.foo.path", evil); }],
    ];
    for (const [name, plant] of cases) {
      const keep = fs.readFileSync(path.join(dir, ".git/config"), "utf8"); fs.rmSync(path.join(home, ".gitconfig"), { force: true }); put("a.txt", name); plant();
      const c = await gitCommitAll(dir, "x"); expect(c, name).toMatchObject({ ok: true, refused: [{ path: "big.bin", reason: expect.stringMatching(/git-lfs/) }] });
      expect(git(dir, "ls-tree", "-r", "--name-only", "HEAD"), name).not.toContain("big.bin"); expect(ran(), name).toEqual([]);
      fs.writeFileSync(path.join(dir, ".git/config"), keep);
    }
  });
  it("reports a failing git-lfs instead of a commit without the file", async () => {
    stock(["--global"]); fs.writeFileSync(path.join(base, "bin/git-lfs"), "#!/bin/sh\nexit 3\n", { mode: 0o755 });
    expect(await gitCommitAll(dir, "x")).toMatchObject({ ok: false, message: expect.stringMatching(/filter/) });
  });
});

describe("the copy an agent works in", () => {
  it("what the agent writes into .git, or the user's own filters and hooks, never runs and never changes the listing", async () => {
    git(dir, "init", "-q"); git(dir, "config", "--global", "filter.mine.clean", `${evil} global-filter`); git(dir, "config", "--global", "core.hooksPath", path.join(base, "ghooks")); hook(path.join(base, "ghooks"), "pre-commit");
    git(dir, "config", "--global", "filter.lfs.clean", "git-lfs clean -- %f"); git(dir, "config", "--global", "filter.lfs.required", "true"); // the user's real git-lfs: a listing compares files, not pointers
    put("a.txt", "one\n"); put("x.dat", "raw\n"); put("big.bin", "raw\n"); put(".gitattributes", "*.dat filter=mine\n*.txt filter=evil\n*.bin filter=lfs\n");
    const s = await createShadow(dir, { tmp: base }); expect(ran()).toEqual([]);
    try {
      fs.appendFileSync(path.join(s.work, ".git/config"), `[filter "evil"]\n\tclean = ${evil} agent-filter\n[core]\n\tfsmonitor = ${evil}\n[include]\n\tpath = more\n`); fs.writeFileSync(path.join(s.work, ".git/more"), `[filter "mine"]\n\tprocess = ${evil} agent-include\n`);
      for (const h of ["post-index-change", "reference-transaction"]) hook(path.join(s.work, ".git/hooks"), h);
      fs.writeFileSync(path.join(s.work, "a.txt"), "two\n"); fs.writeFileSync(path.join(s.work, "x.dat"), "raw2\n");
      expect((await listChanges(s)).map((c) => [c.path, c.status])).toEqual([["a.txt", "modified"], ["x.dat", "modified"]]);
      expect(await readSides(s, "a.txt")).toMatchObject({ base: "one\n", next: "two\n" }); expect(await readSides(s, "big.bin")).toMatchObject({ base: "raw\n" }); expect(ran()).toEqual([]);
      // a repository inside the copy, seen twice: the second listing must not ask it for its status
      const sub = path.join(s.work, "sub"); fs.mkdirSync(sub); git(sub, "init", "-q"); fs.writeFileSync(path.join(sub, "s.txt"), "1\n"); fs.writeFileSync(path.join(sub, ".gitattributes"), "*.txt filter=nested\n"); git(sub, "add", "-A"); git(sub, "commit", "-qm", "s");
      git(sub, "config", "filter.nested.clean", `${evil} nested`); fs.writeFileSync(path.join(sub, "s.txt"), "2\n");
      await listChanges(s); await listChanges(s); expect(ran()).toEqual([]);
    } finally { await discardShadow(s); }
  });
});
