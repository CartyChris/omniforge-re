/** Where a clone may connect: only to the addresses that were checked, whatever DNS, redirects, the user's rewrite rules or the repository say afterwards. */
import { execFile, execFileSync } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { cloneRepo, pinArgs } from "../src/bridge/git";

const saved = { HOME: process.env.HOME, PATH: process.env.PATH, XDG_CONFIG_HOME: process.env.XDG_CONFIG_HOME };
const PUBLIC = "93.184.216.34";
let base = "", home = ""; const cleanup: (() => unknown)[] = [];
beforeEach(() => { base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "of-clone-"))); home = path.join(base, "home"); fs.mkdirSync(home); process.env.HOME = home; delete process.env.XDG_CONFIG_HOME; });
afterEach(async () => { for (const f of cleanup.splice(0)) await f(); for (const [k, v] of Object.entries(saved)) if (v === undefined) delete process.env[k]; else process.env[k] = v; fs.rmSync(base, { recursive: true, force: true }); });

const listen = async (srv: net.Server, host = "127.0.0.1") => { await new Promise<void>((r, no) => { srv.once("error", no); srv.listen(0, host, r); }); cleanup.push(() => new Promise<void>((r) => { (srv as http.Server).closeAllConnections?.(); srv.close(() => r()); })); return (srv.address() as net.AddressInfo).port; };
/** Counts connections and closes them. */
const trap = async () => { const t = { hits: 0, port: 0 }; t.port = await listen(net.createServer((s) => { t.hits++; s.on("error", () => {}); s.destroy(); })); return t; };
const plainGit = (...a: string[]) => new Promise<void>((r) => execFile("git", a, { env: { PATH: saved.PATH, HOME: home, GIT_CONFIG_NOSYSTEM: "1", GIT_TERMINAL_PROMPT: "0" }, timeout: 8000 }, () => r()));
/** A stand-in git that records its arguments and environment, and runs `body` for a clone. */
const fakeGit = (body: string, version = "2.43.0") => {
  const bin = path.join(base, "bin"); fs.mkdirSync(bin); process.env.PATH = `${bin}:${saved.PATH}`; const log = path.join(base, "calls");
  const real = execFileSync("sh", ["-c", "command -v git"], { encoding: "utf8", env: { PATH: saved.PATH } }).trim();
  fs.writeFileSync(path.join(bin, "git"), `#!/bin/sh\ncase " $* " in\n*" --version "*) echo "git version ${version}"; exit 0;;\n*" clone "*) printf '%s\\n' "ARGS $*" "$(env | grep ^GIT_ | sort)" >> "${log}"; for last; do :; done\n${body}\n;;\n*) exec "${real}" "$@";;\nesac\n`, { mode: 0o755 });
  return { calls: () => (fs.existsSync(log) ? fs.readFileSync(log, "utf8") : "") };
};

describe("clone address pinning", () => {
  it("a name that points at this computer by the time git connects never gets a connection", async () => {
    const t = await trap(); const url = `https://rebind.example:${t.port}/x.git`;
    // the user-level entry stands in for DNS giving a second, private answer; the control shows that git would follow it
    fs.writeFileSync(path.join(home, ".gitconfig"), `[http]\n\tcurloptResolve = rebind.example:${t.port}:127.0.0.1\n`);
    await plainGit("ls-remote", url); expect(t.hits).toBeGreaterThan(0); t.hits = 0;
    for (const u of [url, `https://Rebind.Example.:${t.port}/x.git`]) await expect(cloneRepo(u, { resolver: async () => [PUBLIC], timeoutMs: 3000 })).rejects.toThrow(/git clone failed/);
    expect(t.hits).toBe(0);
  }, 30_000);
  it("a rewrite rule in the user's git config cannot send the clone somewhere else", async () => {
    const t = await trap(); fs.writeFileSync(path.join(home, ".gitconfig"), `[url "https://127.0.0.1:${t.port}/"]\n\tinsteadOf = https://site.example:${t.port}/\n`);
    await plainGit("ls-remote", `https://site.example:${t.port}/x.git`); expect(t.hits).toBeGreaterThan(0); t.hits = 0;
    await expect(cloneRepo(`https://site.example:${t.port}/x.git`, { resolver: async () => [PUBLIC], timeoutMs: 3000 })).rejects.toThrow(/git clone failed/);
    expect(t.hits).toBe(0);
  }, 30_000);
  it("git really connects to the pinned address, IPv4 and IPv6", async () => {
    for (const ip of ["127.0.0.1", "::1"]) {
      let host: string | undefined; const srv = http.createServer((q, s) => { host = q.headers.host; s.writeHead(404).end(); });
      let port: number; try { port = await listen(srv, ip); } catch { continue; } // no IPv6 here
      await plainGit(...pinArgs("pinned.example", String(port), [ip]), "ls-remote", `http://pinned.example:${port}/x.git`);
      expect(host, ip).toBe(`pinned.example:${port}`);
    }
    expect(pinArgs("h.example", "443", [PUBLIC, "2606:4700::1"]).at(-1)).toBe(`http.curloptResolve=h.example:443:${PUBLIC},[2606:4700::1]`);
  }, 30_000);
  it("refuses before git starts when any address is not public, or the lookup fails or is empty", async () => {
    const g = fakeGit("exit 1");
    for (const a of [[PUBLIC, "10.0.0.8"], ["::1"], ["169.254.169.254"], ["::ffff:127.0.0.1"], ["not-an-ip"]]) await expect(cloneRepo("https://a.example/x.git", { resolver: async () => a }), String(a)).rejects.toThrow(/non-public/);
    await expect(cloneRepo("https://a.example/x.git", { resolver: async () => [] })).rejects.toThrow(/No address/);
    await expect(cloneRepo("https://a.example/x.git", { resolver: async () => { throw new Error("ENOTFOUND"); } })).rejects.toThrow(/Could not look up a\.example/);
    expect(g.calls()).toBe("");
  });
  it("refuses with a git that would ignore the pin", async () => {
    for (const v of ["2.36.9", "1.99.0"]) { const g = fakeGit("exit 1", v); await expect(cloneRepo("https://a.example/x.git", { resolver: async () => [PUBLIC] })).rejects.toThrow(/needs git 2\.37 or newer \(found /); expect(g.calls()).toBe(""); fs.rmSync(path.join(base, "bin"), { recursive: true }); }
  });
});

describe("clone redirects and secrets", () => {
  const url = "https://a.example/old/x.git"; const answer = (location: string) => { const seen: { url: string; init: RequestInit }[] = []; return { seen, fetch: (async (u: string, init: RequestInit) => { seen.push({ url: u, init }); return new Response(null, { status: 301, headers: { location } }); }) as unknown as typeof fetch }; };
  const body = `case "$*" in *old/x.git*) echo "fatal: unable to access: The requested URL returned error: 301" >&2; exit 128;; *) mkdir -p "$last" && cd "$last" && exec git init -q;; esac`;
  it("git follows none itself; a repository renamed on the same host is cloned from there", async () => {
    const g = fakeGit(body); const a = answer("https://a.example/new/x.git/info/refs?service=git-upload-pack");
    const r = await cloneRepo(url, { resolver: async () => [PUBLIC], token: "tok_secret", fetch: a.fetch }); cleanup.push(() => fs.rmSync(r.dir, { recursive: true, force: true }));
    expect(a.seen.map((s) => [s.url, s.init.redirect])).toEqual([["https://a.example/old/x.git/info/refs?service=git-upload-pack", "manual"]]);
    const args = g.calls().split("\n").filter((l) => l.startsWith("ARGS ")); expect(args).toHaveLength(2); expect(args[1]).toContain("-- https://a.example/new/x.git ");
    for (const l of args) { expect(l).toContain("-c http.followRedirects=false"); expect(l).toContain(`-c http.curloptResolve= -c http.curloptResolve=a.example:443:${PUBLIC} `); expect(l).toContain("-c credential.helper= "); expect(l).not.toContain("Authorization"); }
    expect(g.calls()).toContain("GIT_ALLOW_PROTOCOL=https\n"); expect(g.calls()).toContain(`Authorization: Basic ${Buffer.from("x-access-token:tok_secret").toString("base64")}`); // in the environment, not in the arguments
  });
  it("a host written with a final dot is pinned, and asked for, without it", async () => {
    const g = fakeGit("exit 1"); await expect(cloneRepo("https://a.example./x.git", { resolver: async () => [PUBLIC] })).rejects.toThrow(); expect(g.calls()).toContain(`curloptResolve=a.example:443:${PUBLIC} `); expect(g.calls()).toContain("-- https://a.example/x.git ");
  });
  it("a redirect to another host, port or scheme, or with a sign-in in it, is refused", async () => {
    const g = fakeGit(body); const tail = "/new/x.git/info/refs?service=git-upload-pack";
    for (const to of [`https://b.example${tail}`, `https://a.example:8443${tail}`, `http://a.example${tail}`, `https://me:pw@a.example${tail}`, "https://a.example/login"]) await expect(cloneRepo(url, { resolver: async () => [PUBLIC], fetch: answer(to).fetch }), to).rejects.toThrow(/redirects/);
    expect(g.calls()).not.toContain("new/x.git");
  });
  it("git-lfs does not run for a clone: the repository would choose the address it contacts", async () => {
    const bin = path.join(base, "bin"); fs.mkdirSync(bin); process.env.PATH = `${bin}:${saved.PATH}`; const log = path.join(base, "lfs"); fs.writeFileSync(path.join(bin, "git-lfs"), `#!/bin/sh\necho "$1" >> "${log}"\ncat\n`, { mode: 0o755 });
    fs.writeFileSync(path.join(home, ".gitconfig"), '[filter "lfs"]\n\tclean = git-lfs clean -- %f\n\tsmudge = git-lfs smudge -- %f\n\trequired = true\n');
    const src = path.join(base, "src"); fs.mkdirSync(src); fs.writeFileSync(path.join(src, ".gitattributes"), "*.bin filter=lfs\n"); fs.writeFileSync(path.join(src, "a.bin"), "pointer\n");
    for (const a of [["init", "-q"], ["add", "-A"], ["-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qm", "x"]]) execFileSync("git", a, { cwd: src, env: { PATH: process.env.PATH, HOME: home, GIT_CONFIG_NOSYSTEM: "1" } });
    fs.rmSync(log, { force: true });
    const r = await cloneRepo(src, { allowLocalPath: true }); cleanup.push(() => fs.rmSync(r.dir, { recursive: true, force: true }));
    expect(fs.readFileSync(path.join(r.dir, "a.bin"), "utf8")).toBe("pointer\n"); expect(fs.existsSync(log)).toBe(false);
  });
});
