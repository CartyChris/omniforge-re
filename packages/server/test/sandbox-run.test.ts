import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { startBridge, type Bridge } from "../src/bridge/server";
import { which } from "../src/bridge/detect";

let bridge: Bridge; let tmp: string;
const has = (b: string) => !!which(b);

type Ev = { event: string; data: any };
/** POST to the engine as the desktop UI; for SSE answers, collect every event until the stream ends. */
function call(p: string, body: unknown, o: { token?: string; onEvent?: (e: Ev) => void } = {}): Promise<{ status: number; json: any; events: Ev[] }> {
  return new Promise((resolve, reject) => {
    const data = JSON.stringify(body);
    const headers: Record<string, string> = { host: `127.0.0.1:${bridge.port}`, origin: "tauri://localhost", "x-omniforge-bridge": "1", "content-type": "application/json", "content-length": String(Buffer.byteLength(data)) };
    if (o.token !== "") headers.authorization = `Bearer ${o.token ?? bridge.auth.uiToken}`;
    const req = http.request({ host: "127.0.0.1", port: bridge.port, method: "POST", path: p, headers }, (res) => {
      let buf = ""; const events: Ev[] = []; let text = "";
      res.on("data", (c) => {
        text += c; buf += c; let i: number;
        while ((i = buf.indexOf("\n\n")) >= 0) {
          const block = buf.slice(0, i); buf = buf.slice(i + 2);
          const ev = block.match(/^event: (.+)$/m)?.[1]; const d = block.match(/^data: (.+)$/m)?.[1];
          if (ev && d) { const e = { event: ev, data: JSON.parse(d) }; events.push(e); o.onEvent?.(e); }
        }
      });
      res.on("end", () => { let j: any; try { j = JSON.parse(text); } catch { /* sse */ } resolve({ status: res.statusCode!, json: j, events }); });
    });
    req.on("error", reject); req.write(data); req.end();
  });
}
const run = (body: unknown, onEvent?: (e: Ev) => void) => call("/bridge/sandbox/run", body, { onEvent });
const text = (evs: Ev[], kind: string) => evs.filter((e) => e.event === kind).map((e) => e.data.text).join("");
const exitOf = (evs: Ev[]) => evs.find((e) => e.event === "exit")?.data;

beforeAll(async () => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), "omni-sandbox-"));
  process.env.FAKE_SECRET = "sk-should-never-leak-123";
  bridge = await startBridge({ jobsDir: path.join(tmp, "jobs"), reaDir: path.join(tmp, "rea") });
});
afterAll(async () => { delete process.env.FAKE_SECRET; await bridge?.close(); fs.rmSync(tmp, { recursive: true, force: true }); });

describe("POST /bridge/sandbox/run", () => {
  it("is for the desktop UI only", async () => {
    const r = await call("/bridge/sandbox/run", { files: { "main.py": "print(1)" } }, { token: "" });
    expect(r.status).toBe(401);
  });

  it.skipIf(!has("python3"))("runs a Python script, streaming stdout and stderr, in a private scratch folder that is removed afterwards", async () => {
    const r = await run({ files: { "main.py": "import sys, os\nprint('hello from python')\nprint('oops', file=sys.stderr)\nprint('cwd', os.getcwd())\n" } });
    expect(r.status).toBe(200);
    const start = r.events.find((e) => e.event === "start")!.data;
    expect(start.runtime).toBe("python");
    expect(r.events.find((e) => e.event === "step")!.data.argv).toEqual(["python3", "-u", "main.py"]);
    expect(text(r.events, "stdout")).toContain("hello from python");
    expect(text(r.events, "stderr")).toContain("oops");
    expect(exitOf(r.events)).toMatchObject({ code: 0, ok: true, timedOut: false });
    const cwd = text(r.events, "stdout").match(/cwd (.+)/)![1]!.trim();
    expect(path.basename(cwd)).toMatch(/^omniforge-run-/);
    await new Promise((res) => setTimeout(res, 200));
    expect(fs.existsSync(cwd)).toBe(false);
  });

  it.skipIf(!has("python3"))("keep: true leaves the folder (mode 0700) for inspection; stdin is passed in", async () => {
    const r = await run({ files: { "main.py": "name = input()\nprint('hi ' + name)\n" }, stdin: "Ada\n", keep: true });
    expect(text(r.events, "stdout")).toContain("hi Ada");
    const dir = exitOf(r.events).dir as string;
    expect(fs.statSync(dir).mode & 0o777).toBe(0o700);
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it.skipIf(!has("node"))("runs a Node script", async () => {
    const r = await run({ files: { "index.js": "console.log('node says', 6 * 7)" } });
    expect(r.events.find((e) => e.event === "start")!.data.runtime).toBe("node");
    expect(text(r.events, "stdout")).toContain("node says 42");
    expect(exitOf(r.events)).toMatchObject({ code: 0, ok: true });
  });

  it.skipIf(!has("bash"))("kills a program that runs past its timeout (whole process group)", async () => {
    const t0 = Date.now();
    const r = await run({ files: { "run.sh": "echo started\nsleep 30 &\nsleep 30\necho never\n" }, timeoutMs: 1500 });
    expect(Date.now() - t0).toBeLessThan(10_000);
    expect(text(r.events, "stdout")).toContain("started");
    expect(text(r.events, "stdout")).not.toContain("never");
    expect(exitOf(r.events)).toMatchObject({ timedOut: true, ok: false });
  });

  it.skipIf(!has("bash"))("POST /bridge/sandbox/stop kills a running program", async () => {
    let stopped: Promise<unknown> | undefined; const r0: { id?: string } = {};
    const r = await run({ files: { "run.sh": "echo ready\nsleep 30\n" }, timeoutMs: 20_000 }, (e) => { if (e.event === "stdout" && e.data.text.includes("ready")) { const id = r0.id!; stopped = call("/bridge/sandbox/stop", { runId: id }); } if (e.event === "start") r0.id = e.data.runId; });
    expect(((await stopped) as any).json).toEqual({ ok: true });
    expect(exitOf(r.events)).toMatchObject({ stopped: true, ok: false });
  });

  it("rejects path traversal and absolute paths before writing anything", async () => {
    for (const bad of ["../evil.py", "a/../../evil.py", "/etc/evil.py", "C:\\evil.py"]) {
      const r = await run({ files: { "main.py": "print(1)", [bad]: "x" } });
      expect(r.status, bad).toBe(400);
      expect(r.json.error).toMatch(/Unsafe file path/);
    }
  });

  it("rejects an unknown runtime, and files it cannot tell how to run", async () => {
    const r = await run({ files: { "main.py": "print(1)" }, runtime: "cobol" });
    expect(r.status).toBe(400); expect(r.json.error).toMatch(/Unknown runtime/);
    const r2 = await run({ files: { "index.html": "<h1>hi</h1>" } });
    expect(r2.status).toBe(400); expect(r2.json.error).toMatch(/Could not tell how to run/);
  });

  it("enforces the file-count limit", async () => {
    const files: Record<string, string> = {}; for (let i = 0; i < 2001; i++) files[`f${i}.py`] = "";
    const r = await run({ files });
    expect(r.status).toBe(413);
  });

  const missing = [{ id: "deno", files: { "deno.json": "{}", "main.ts": "console.log(1)" }, bin: "deno" }, { id: "swift", files: { "Package.swift": "" }, bin: "swift" }, { id: "go", files: { "main.go": "" }, bin: "go" }].find((m) => !has(m.bin));
  it.skipIf(!missing)("a missing binary gives a clear install hint", async () => {
    const r = await run({ files: missing!.files });
    expect(r.status).toBe(424);
    expect(r.json.error).toContain(`needs ${missing!.bin}`);
    expect(r.json.error).toMatch(/Install .+: (brew|xcode-select)/);
    expect(r.json.missing).toEqual([missing!.bin]);
  });

  it.skipIf(!has("python3"))("the program does not see the engine's environment secrets", async () => {
    expect(process.env.FAKE_SECRET).toBeTruthy();
    const r = await run({ files: { "main.py": "import os\nprint('secret=' + repr(os.environ.get('FAKE_SECRET')))\nprint('keys=' + ','.join(sorted(os.environ)))\n" } });
    const out = text(r.events, "stdout");
    expect(out).toContain("secret=None");
    expect(out).not.toContain("sk-should-never-leak");
    expect(out).not.toMatch(/SSH_AUTH_SOCK|ANTHROPIC|OPENAI|GITHUB_TOKEN/);
  });

  it.skipIf(!has("python3"))("a tiny Python http.server reports a url event that serves the files", async () => {
    let body = ""; const r0: { id?: string } = {};
    const r = await run({ files: { "main.py": "import http.server, socketserver\nh = http.server.SimpleHTTPRequestHandler\nwith socketserver.TCPServer(('127.0.0.1', 0), h) as s:\n    print(f'listening on http://127.0.0.1:{s.server_address[1]}', flush=True)\n    s.serve_forever()\n", "hello.txt": "served-from-sandbox" }, timeoutMs: 15_000 }, (e) => {
      if (e.event === "url") void fetch(new URL("hello.txt", e.data.url)).then((x) => x.text()).then((t) => { body = t; }).finally(() => call("/bridge/sandbox/stop", { runId: r0.id }));
      if (e.event === "start") r0.id = e.data.runId;
    });
    const url = r.events.find((e) => e.event === "url")?.data.url;
    expect(url).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/$/);
    expect(body).toBe("served-from-sandbox");
    expect(exitOf(r.events)).toMatchObject({ stopped: true });
  });
});
