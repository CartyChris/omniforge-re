import { execFileSync } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { spawnPty } from "../src/bridge/pty";
import { TerminalHub } from "../src/bridge/terminal";
import { resetEnvKeyCache } from "../src/bridge/machine";
import { startBridge, type Bridge } from "../src/bridge/server";
import { connectWs } from "./wsclient";

const TOKEN = "terminal-test-token-0123456789abcdef";
const ORIGIN = "tauri://localhost";
const has = (b: string) => { try { execFileSync("which", [b], { stdio: "ignore" }); return true; } catch { return false; } };
const linux = process.platform === "linux";

let bridge: Bridge; let tmp: string;
const H = (extra: Record<string, string> = {}) => ({ authorization: `Bearer ${TOKEN}`, origin: ORIGIN, "content-type": "application/json", "x-omniforge-bridge": "1", ...extra });
const api = async (method: string, p: string, body?: unknown, headers = H()) => { const r = await fetch(bridge.url + p, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) }); return { status: r.status, j: await r.json().catch(() => null) as any }; };

beforeAll(async () => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), "omni-term-"));
  process.env.SHELL = "/bin/bash";
  bridge = await startBridge({ uiToken: TOKEN, jobsDir: path.join(tmp, "jobs"), reaDir: path.join(tmp, "rea"), ollamaUrl: "http://127.0.0.1:9" });
});
afterAll(async () => { await bridge.close(); fs.rmSync(tmp, { recursive: true, force: true }); });

describe.runIf(linux && has("script"))("PTY (script backend under Node) — real round trip", () => {
  it("spawn, echo $((6*7)) → 42, resize seen by stty, Ctrl-C interrupts, exit code is the shell's", async () => {
    const p = spawnPty({ file: "/bin/bash", args: ["--noprofile", "--norc", "-i"], cols: 80, rows: 24, env: { PATH: process.env.PATH!, TERM: "xterm-256color", PS1: "$ " } });
    expect(p.backend).toBe("script");
    let out = ""; p.onData((d) => (out += Buffer.from(d).toString()));
    const wait = (re: RegExp) => new Promise<void>((res, rej) => { const t = Date.now(); const i = setInterval(() => { if (re.test(out)) { clearInterval(i); res(); } else if (Date.now() - t > 8000) { clearInterval(i); rej(new Error(`timeout ${re}: ${JSON.stringify(out.slice(-300))}`)); } }, 20); });
    p.write("echo $((6*7))\n"); await wait(/(?:[\r\n]|\u001b\\)42\r?\n/);
    p.resize(132, 43); await new Promise((r) => setTimeout(r, 300)); p.write("stty size\n"); await wait(/43 132/);
    p.write("sleep 30\n"); await new Promise((r) => setTimeout(r, 300)); p.write("\x03"); p.write("echo after-int\n"); await wait(/[\r\n]after-int/);
    const code = await new Promise<number | null>((res) => { p.onExit(res); p.write("exit 7\n"); });
    expect(code).toBe(7);
  }, 20_000);
});

describe.runIf(has("bun"))("PTY (native Bun backend, as in the compiled engine)", () => {
  it("same round trip through Bun.spawn({ terminal })", () => {
    const out = execFileSync("bun", [path.join(__dirname, "fixtures/pty-bun-helper.ts")], { encoding: "utf8", timeout: 20_000 });
    expect(JSON.parse(out.trim().split("\n").pop()!)).toEqual({ backend: "bun", code: 7, ok: true });
  }, 25_000);
});

describe.runIf(linux && has("script"))("terminal over the bridge WebSocket", () => {
  it("authenticated session: ticket → WebSocket → 42 → resize → exit; the ticket is single-use", async () => {
    const r = await api("POST", "/bridge/term/sessions", { cols: 90, rows: 25 });
    expect(r.status).toBe(200); expect(r.j.wsPath).toBe("/bridge/term/ws"); expect(r.j.ticket).toMatch(/^[a-f0-9]{48}$/);
    const c = await connectWs(bridge.port, `/bridge/term/ws?ticket=${r.j.ticket}`, { origin: ORIGIN });
    expect(c.status).toBe(101); const ws = c.ws!;
    const hello = JSON.parse(await ws.waitText((t) => t.includes('"hello"')));
    expect(hello.session).toMatchObject({ id: r.j.session.id, kind: "host", exited: false });
    ws.sendJson({ type: "input", data: "echo $((6*7))\n" }); await ws.waitFor(/(?:[\r\n]|\u001b\\)42\r?\n/, 15_000);
    ws.sendJson({ type: "resize", cols: 111, rows: 33 }); await new Promise((res) => setTimeout(res, 300));
    ws.sendJson({ type: "input", data: "stty size\n" }); await ws.waitFor(/33 111/);
    expect((await api("GET", "/bridge/term/sessions")).j.sessions.find((s: any) => s.id === r.j.session.id)).toMatchObject({ attached: 1 });
    // a reused ticket is refused
    expect((await connectWs(bridge.port, `/bridge/term/ws?ticket=${r.j.ticket}`, { origin: ORIGIN })).status).toBe(401);
    // reconnect with a fresh ticket replays scrollback
    const t2 = await api("POST", `/bridge/term/sessions/${r.j.session.id}/ticket`);
    const c2 = await connectWs(bridge.port, `/bridge/term/ws?ticket=${t2.j.ticket}`, { origin: ORIGIN });
    await c2.ws!.waitFor(/42/);
    ws.sendJson({ type: "input", data: "exit 3\n" });
    expect(JSON.parse(await ws.waitText((t) => t.includes('"exit"')))).toEqual({ type: "exit", code: 3 });
    await ws.closed;
  }, 30_000);

  it("rejects: no ticket, bogus ticket, foreign Origin, ticket from another origin, bad Host, unknown path", async () => {
    expect((await connectWs(bridge.port, "/bridge/term/ws", { origin: ORIGIN })).status).toBe(401);
    expect((await connectWs(bridge.port, `/bridge/term/ws?ticket=${"ab".repeat(24)}`, { origin: ORIGIN })).status).toBe(401);
    const r = await api("POST", "/bridge/term/sessions", {});
    const evil = await connectWs(bridge.port, `/bridge/term/ws?ticket=${r.j.ticket}`, { origin: "https://evil.example" });
    expect(evil.status).toBe(403); expect(evil.body).toMatch(/Origin not allowed/);
    // http://localhost:1420 is a trusted app origin, but the ticket was minted for tauri://localhost
    const other = await connectWs(bridge.port, `/bridge/term/ws?ticket=${r.j.ticket}`, { origin: "http://localhost:1420" });
    expect(other.status).toBe(403); expect(other.body).toMatch(/different origin/);
    const r2 = await api("POST", "/bridge/term/sessions", {});
    expect((await connectWs(bridge.port, `/bridge/term/ws?ticket=${r2.j.ticket}`, { origin: ORIGIN, host: "evil.example:80" })).status).toBe(403);
    expect((await connectWs(bridge.port, "/bridge/other", { origin: ORIGIN })).status).toBe(404);
    await api("DELETE", `/bridge/term/sessions/${r.j.session.id}`); await api("DELETE", `/bridge/term/sessions/${r2.j.session.id}`);
  }, 20_000);

  it("only the desktop app may open terminals: no token → 401, a paired website → 403, missing CSRF header → 403", async () => {
    expect((await api("POST", "/bridge/term/sessions", {}, { origin: ORIGIN, "content-type": "application/json", "x-omniforge-bridge": "1" } as any)).status).toBe(401);
    const { code } = bridge.auth.newPairingCode(); const s = bridge.auth.pair(code, "https://omniforge.example");
    for (const scope of ["exec", "fs:read", "cli"] as const) bridge.auth.grantScope(s.sessionId, scope);
    const paired = await api("POST", "/bridge/term/sessions", {}, { authorization: `Bearer ${s.token}`, origin: "https://omniforge.example", "content-type": "application/json", "x-omniforge-bridge": "1" } as any);
    expect(paired.status).toBe(403); expect(paired.j.error).toMatch(/desktop app/);
    expect((await api("POST", "/bridge/term/sessions", {}, { authorization: `Bearer ${TOKEN}`, origin: ORIGIN, "content-type": "application/json" } as any)).status).toBe(403);
  });
});

describe.runIf(linux && has("script"))("terminal hub limits", () => {
  it("caps concurrent sessions and ends idle ones with no client attached", async () => {
    const hub = new TerminalHub({ maxSessions: 2, idleMs: 400 });
    const a = hub.create({ kind: "host", file: "/bin/sh", args: [] }); hub.create({ kind: "host", file: "/bin/sh", args: [] });
    expect(() => hub.create({ kind: "host", file: "/bin/sh", args: [] })).toThrow(/limit 2/);
    await new Promise((r) => setTimeout(r, 3500));
    expect(hub.list().every((s) => s.exited)).toBe(true);
    expect(hub.list().find((s) => s.id === a.id)).toBeTruthy();
    hub.create({ kind: "host", file: "/bin/sh", args: [] }); // room again once the idle ones ended
    await hub.closeAll();
  }, 10_000);
});

describe("hardware endpoint (real commands on this machine)", () => {
  it("GET /bridge/system/hardware: CPU, memory, disks from this machine; Ollama not running at a closed port", async () => {
    const r = await api("GET", "/bridge/system/hardware");
    expect(r.status).toBe(200);
    expect(r.j.cpu.threads).toBe(os.cpus().length);
    expect(r.j.cpu.model.length).toBeGreaterThan(2);
    expect(Math.abs(r.j.memoryBytes - os.totalmem())).toBeLessThan(64 * 1024 * 1024);
    expect(r.j.disks.some((d: any) => d.mount === "/" && d.totalBytes > 0)).toBe(true);
    expect(r.j.arch).toBe(os.arch());
    expect(r.j.ollama).toMatchObject({ running: false, models: [] });
    expect(Array.isArray(r.j.gpus)).toBe(true);
    expect(r.j.sources.length).toBeGreaterThan(2);
    expect((await api("GET", "/bridge/system/hardware", undefined, { origin: ORIGIN } as any)).status).toBe(401);
  });
  it("Ollama models are listed when a server answers /api/tags", async () => {
    const srv = http.createServer((q, s) => { s.writeHead(200, { "content-type": "application/json" }); s.end(JSON.stringify({ models: [{ name: "llama3.2:3b", size: 2019393189 }] })); });
    await new Promise<void>((r) => srv.listen(0, "127.0.0.1", r));
    const b2 = await startBridge({ uiToken: TOKEN, jobsDir: path.join(tmp, "jobs2"), ollamaUrl: `http://127.0.0.1:${(srv.address() as any).port}` });
    const j = await (await fetch(b2.url + "/bridge/system/hardware", { headers: H() })).json();
    expect(j.ollama).toMatchObject({ running: true, models: [{ name: "llama3.2:3b", sizeBytes: 2019393189 }] });
    await b2.close(); srv.close();
  });
});

describe.runIf(has("bash"))("env-key sync from the login shell", () => {
  it("reads only known names from `$SHELL -ilc`, masks on GET, returns values only on POST, never logs them", async () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), "omni-home-"));
    const key = ["sk", "proj", "Zx9Yw8Vu7Ts6Rq5Po4Nm3Lk2"].join("-"); const hf = ["hf", "AbCdEfGhIjKlMnOpQrStUv"].join("_");
    fs.writeFileSync(path.join(home, ".bash_profile"), `echo "Welcome banner OPENAI_API_KEY=not-this"\nexport OPENAI_API_KEY='${key}'\nexport HF_TOKEN='${hf}'\nexport UNRELATED_SECRET=nope\n`);
    const prevHome = process.env.HOME; process.env.HOME = home; resetEnvKeyCache();
    const logs: string[] = []; const orig = console.error; console.error = (...a: unknown[]) => { logs.push(a.join(" ")); };
    try {
      const b = await startBridge({ uiToken: TOKEN, jobsDir: path.join(tmp, "jobs3"), envShell: "/bin/bash" });
      const g = await (await fetch(b.url + "/bridge/sync/env-keys", { headers: H() })).json();
      expect(g.keys.find((k: any) => k.name === "OPENAI_API_KEY")).toEqual({ name: "OPENAI_API_KEY", provider: "openai", present: true, masked: "sk-proj-…3Lk2" });
      expect(g.keys.find((k: any) => k.name === "HF_TOKEN")).toMatchObject({ provider: "huggingface", present: true, masked: "hf_…StUv" });
      expect(g.keys.find((k: any) => k.name === "GROQ_API_KEY")).toEqual({ name: "GROQ_API_KEY", provider: "groq", present: false });
      expect(JSON.stringify(g)).not.toContain(key); expect(JSON.stringify(g)).not.toContain("UNRELATED");
      const p = await (await fetch(b.url + "/bridge/sync/env-keys", { method: "POST", headers: H(), body: JSON.stringify({ names: ["OPENAI_API_KEY", "GROQ_API_KEY"] }) })).json();
      expect(p).toEqual({ keys: [{ name: "OPENAI_API_KEY", value: key }] });
      const bad = await fetch(b.url + "/bridge/sync/env-keys", { method: "POST", headers: H(), body: JSON.stringify({ names: ["UNRELATED_SECRET"] }) });
      expect(bad.status).toBe(400);
      // a paired website cannot read keys, not even masked
      const { code } = b.auth.newPairingCode(); const s = b.auth.pair(code, "https://site.example");
      expect((await fetch(b.url + "/bridge/sync/env-keys", { headers: { authorization: `Bearer ${s.token}`, origin: "https://site.example" } })).status).toBe(403);
      expect((await fetch(b.url + "/bridge/sync/env-keys", { method: "POST", headers: { ...H(), authorization: `Bearer ${s.token}`, origin: "https://site.example" }, body: JSON.stringify({ names: ["OPENAI_API_KEY"] }) })).status).toBe(403);
      await b.close();
      expect(logs.join("\n")).not.toContain(key);
      // nothing written to disk under the engine's folders
      const files = (d: string): string[] => fs.readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? files(path.join(d, e.name)) : [path.join(d, e.name)]));
      for (const f of files(tmp)) expect(fs.readFileSync(f, "utf8").includes(key), f).toBe(false);
    } finally { console.error = orig; process.env.HOME = prevHome; resetEnvKeyCache(); fs.rmSync(home, { recursive: true, force: true }); }
  }, 30_000);
});
