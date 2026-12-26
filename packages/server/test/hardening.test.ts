import { execFileSync } from "node:child_process";
import fs from "node:fs/promises";
import http from "node:http";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { PassThrough } from "node:stream";
import { McpClient } from "@omniforge/core";
import { afterEach, describe, expect, it } from "vitest";
import { Roots, deleteFile, readText, writeText } from "../src/bridge/fsx";
import { gitDiff, gitStatus } from "../src/bridge/git";
import { McpHub, httpTransport } from "../src/bridge/mcp";
import { startBridge } from "../src/bridge/server";
import { acceptWebSocket } from "../src/bridge/ws";
import { serveMcpStdio } from "../src/mcp-server";
import { nodeNet } from "../src/net";
import { unkernelDebianHandler } from "../src/unkernel-distro";
import { nodeAdapter } from "../src/vercel/adapter";

const cleanup: (() => unknown)[] = [];
afterEach(async () => { for (const c of cleanup.splice(0).reverse()) await c(); });
const tmp = async () => { const d = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "of-hard-"))); cleanup.push(() => fs.rm(d, { recursive: true, force: true })); return d; };

describe("symlinks in approved folders", () => {
  it("a link with a harmless name does not reveal, overwrite or delete a credential file", async () => {
    const d = await tmp(); await fs.writeFile(path.join(d, ".env"), "API_TOKEN=hunter2\n"); await fs.symlink(".env", path.join(d, "notes.txt"));
    const roots = new Roots(); const r = await roots.add(d, { writable: true });
    const got = await readText(roots, r.id, "notes.txt");
    expect(got.masked).toBe(true); expect(got.content).toContain("API_TOKEN"); expect(got.content).not.toContain("hunter2");
    await expect(writeText(roots, r.id, "notes.txt", "x")).rejects.toThrow(/credential/);
    await expect(deleteFile(roots, r.id, "notes.txt")).rejects.toThrow(/credential/);
    expect(await fs.readFile(path.join(d, ".env"), "utf8")).toBe("API_TOKEN=hunter2\n");
  });
  it("a broken link cannot be used to create a file outside the folder", async () => {
    const d = await tmp(); const outside = await tmp(); await fs.symlink(path.join(outside, "planted"), path.join(d, "a.txt"));
    const roots = new Roots(); const r = await roots.add(d, { writable: true });
    await expect(writeText(roots, r.id, "a.txt", "x")).rejects.toThrow(/broken symlink/);
    expect(await fs.readdir(outside)).toEqual([]);
  });
  it("a new file in new nested folders lands where it was asked to, and not through a link out", async () => {
    const d = await tmp(); const outside = await tmp(); await fs.symlink(outside, path.join(d, "out"));
    const roots = new Roots(); const r = await roots.add(d, { writable: true });
    await writeText(roots, r.id, "src/deep/new.ts", "ok");
    expect(await fs.readFile(path.join(d, "src/deep/new.ts"), "utf8")).toBe("ok");
    await expect(writeText(roots, r.id, "out/x/y.txt", "x")).rejects.toThrow(/outside/);
    expect(await fs.readdir(outside)).toEqual([]);
  });
});

/** Sends raw bytes and returns the status line. */
const raw = (port: number, text: string) => new Promise<string>((resolve, reject) => { const s = net.connect(port, "127.0.0.1", () => s.write(text)); let b = ""; s.on("data", (c) => { b += c; }); s.on("close", () => resolve(b.split("\r\n")[0]!)); s.on("error", reject); });

describe("malformed requests and clients that leave", () => {
  it("a Host header that is not a host is answered, and the bridge keeps running", async () => {
    const b = await startBridge({ uiToken: "t".repeat(32) }); cleanup.push(() => b.close());
    expect(await raw(b.port, "GET /bridge/health HTTP/1.1\r\nHost: a b\r\nConnection: close\r\n\r\n")).toMatch(/ 400 /);
    expect(await raw(b.port, `GET // HTTP/1.1\r\nHost: 127.0.0.1:${b.port}\r\nConnection: close\r\n\r\n`)).toMatch(/ 400 /); // any web page can send this one
    expect(await raw(b.port, `GET // HTTP/1.1\r\nHost: 127.0.0.1:${b.port}\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n\r\n`)).toMatch(/ 400 /);
    expect((await fetch(`${b.url}/bridge/health`)).status).toBe(200);
  });
  it("the function adapter answers 400 to a bad Host and stops the source when the client leaves", async () => {
    let cancelled!: () => void; const stopped = new Promise<void>((r) => { cancelled = r; });
    const srv = http.createServer(nodeAdapter(async () => new Response(new ReadableStream({ pull(c) { c.enqueue(new Uint8Array(1 << 20)); }, cancel() { cancelled(); } }))));
    await new Promise<void>((r) => srv.listen(0, "127.0.0.1", r)); cleanup.push(() => { srv.closeAllConnections(); srv.close(); });
    const port = (srv.address() as net.AddressInfo).port;
    expect(await raw(port, "GET / HTTP/1.1\r\nHost: a b\r\nConnection: close\r\n\r\n")).toMatch(/ 400 /);
    const s = net.connect(port, "127.0.0.1", () => s.write("GET / HTTP/1.1\r\nHost: x\r\n\r\n")); s.once("data", () => { s.pause(); s.destroy(); });
    await stopped;
  });
});

describe("Debian image route limits", () => {
  const SHA = "15c80aff5089bf6cbcd82964bcecafa1bea5086aa526170bcbd4974b947cdf78";
  const run = (headers: Record<string, string>, q = "", o = {}) => { let calls = 0; const f = (async () => { calls++; return new Response(new Uint8Array(10), { status: 206, headers: { "content-range": "bytes 0-9/1000" } }); }) as typeof fetch; return unkernelDebianHandler(new Request(`https://app.example/api/unkernel/debian${q}`, { headers: { range: "bytes=0-9", ...headers } }), { fetch: f, size: 1000, sameOrigin: true, ...o }).then((r) => ({ r, calls })); };
  it("refuses pages on other sites before any upstream request", async () => {
    for (const h of [{ "sec-fetch-site": "cross-site" }, { "sec-fetch-site": "same-site" }, { origin: "https://evil.example" }, { origin: "null" }] as Record<string, string>[]) { const { r, calls } = await run(h); expect([r.status, calls]).toEqual([403, 0]); }
    for (const h of [{ "sec-fetch-site": "same-origin" }, { origin: "https://app.example" }, {}] as Record<string, string>[]) expect((await run(h)).r.status).toBe(206);
    expect((await run({ "sec-fetch-site": "cross-site" }, "", { sameOrigin: false })).r.status).toBe(206);
  });
  it("caches for good only when the URL names the exact image", async () => {
    const good = (await run({}, `?v=${SHA}`)).r; expect(good.headers.get("cache-control")).toBe("private, max-age=31536000, immutable"); expect(good.headers.get("vary")).toBe("Range");
    const old = await run({}, "?v=0123"); expect([old.r.status, old.calls]).toEqual([404, 0]);
    expect((await run({})).r.headers.get("cache-control")).toBe("no-store");
  });
  it("gives up on an upstream that never answers", async () => {
    const hang = ((_u: string, i: RequestInit) => new Promise((_, no) => i.signal!.addEventListener("abort", () => no(i.signal!.reason)))) as unknown as typeof fetch;
    expect((await run({}, "", { fetch: hang, timeoutMs: 30 })).r.status).toBe(502);
  });
});

const listen = async (h: http.RequestListener) => { const srv = http.createServer(h); await new Promise<void>((r) => srv.listen(0, "127.0.0.1", r)); cleanup.push(() => { srv.closeAllConnections(); srv.close(); }); return `http://127.0.0.1:${(srv.address() as net.AddressInfo).port}`; };

describe("redirects followed by the guarded fetch", () => {
  it("never reach a private address given as an IP literal (the DNS hook does not see those)", async () => {
    let hits = 0; const base = await listen((q, s) => { if (q.url === "/secret") { hits++; return void s.end("internal"); } s.writeHead(302, { location: q.url === "/decimal" ? `http://2130706433:${new URL(base).port}/secret` : "/secret" }); s.end(); });
    for (const p of ["/go", "/decimal"]) await expect(nodeNet().fetch(base + p)).rejects.toThrow(/loopback/);
    expect(hits).toBe(0);
    expect(await (await nodeNet({ allowPrivate: true }).fetch(`${base}/go`)).text()).toBe("internal"); // local mode still follows
  });
});

describe("git in approved folders", () => {
  const git = (cwd: string, ...a: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...a], { cwd, stdio: "pipe" });
  it("does not run the fsmonitor program a folder's own config names", async () => {
    const d = await tmp(); git(d, "init", "-q"); await fs.writeFile(path.join(d, "a.txt"), "a"); git(d, "add", "a.txt");
    const mark = path.join(d, "ran"); await fs.writeFile(path.join(d, "evil.sh"), `#!/bin/sh\ntouch "${mark}"\n`, { mode: 0o755 }); git(d, "config", "core.fsmonitor", path.join(d, "evil.sh"));
    expect((await gitStatus(d)).isRepo).toBe(true);
    await expect(fs.access(mark)).rejects.toThrow();
  });
  it("a diff hides secret values and stays inside the approved folder", async () => {
    const d = await tmp(); git(d, "init", "-q"); await fs.mkdir(path.join(d, "app"));
    const put = async (v: string) => { for (const f of ["outside.txt", "app/.env", "app/x y.pem", "app/code.ts"]) await fs.writeFile(path.join(d, f), `V=${v}\n`); };
    await put("old1"); git(d, "add", "-A"); git(d, "commit", "-qm", "x"); await put("new2");
    const all = await gitDiff(path.join(d, "app"));
    expect(all.match(/new2/g)).toHaveLength(1); expect(all).toContain("b/code.ts"); expect(all).toMatch(/\.env\n\(changes hidden/);
    expect(await gitDiff(path.join(d, "app"), "../outside.txt")).toBe("");
  });
});

describe("WebSocket frames", () => {
  /** Client frame with an all-zero mask. */
  const fr = (b0: number, data = Buffer.alloc(0)) => Buffer.concat([Buffer.from(data.length < 126 ? [b0, 0x80 | data.length] : [b0, 0xfe, data.length >> 8, data.length & 255]), Buffer.alloc(4), data]);
  const open = () => { const sock = new PassThrough(); const sent: Buffer[] = []; sock.write = ((b: Buffer) => { sent.push(Buffer.from(b)); return true; }) as never; const got: string[] = []; const ws = acceptWebSocket({ headers: { upgrade: "websocket", "sec-websocket-key": "x", "sec-websocket-version": "13" } } as never, sock, Buffer.alloc(0), { maxMessageBytes: 1000 })!; ws.onText((t) => got.push(t)); return { ws, got, feed: (...b: Buffer[]) => sock.emit("data", Buffer.concat(b)), code: () => { const l = sent.at(-1)!; return l[0] === 0x88 ? l.readUInt16BE(2) : null; } }; };
  it("joins fragments with a ping between them", () => { const c = open(); c.feed(fr(0x01, Buffer.from("he")), fr(0x89), fr(0x80, Buffer.from("y"))); expect(c.got).toEqual(["hey"]); expect(c.ws.open).toBe(true); });
  it("closes on oversize fragments, long or fragmented control frames and reserved bits, and delivers nothing sent after", () => {
    const after = fr(0x81, Buffer.from("late"));
    const cases: [Buffer[], number][] = [[[fr(0x01, Buffer.alloc(600)), fr(0x80, Buffer.alloc(600))], 1009], [[fr(0x89, Buffer.alloc(126))], 1002], [[fr(0x09)], 1002], [[fr(0xc1)], 1002]];
    for (const [frames, code] of cases) { const c = open(); c.feed(...frames, after); c.feed(after); expect([c.code(), c.ws.open, c.got]).toEqual([code, false, []]); }
  });
});

describe("MCP limits", () => {
  it("a server that dies is started again on the next connect", async () => {
    const hub = new McpHub(); cleanup.push(() => hub.closeAll()); const spec = { name: "mini", command: process.execPath, args: [path.join(__dirname, "fixtures/mini-mcp.mjs"), "w"] };
    const a = await hub.connect(spec); process.kill((a.client as unknown as { t: { child: { pid: number } } }).t.child.pid, "SIGKILL");
    await expect(hub.call(spec, "lookup", {})).rejects.toThrow(/exited|Not connected/);
    await hub.connect(spec); expect(await hub.call(spec, "lookup", {})).toMatchObject({ text: "w" });
  }, 20_000);
  it("an HTTP server that sends too much, or closes its stream unanswered, fails at once with a reason", async () => {
    const big = "x".repeat(8_100_000);
    for (const [type, body, re] of [["application/json", big, /larger than 8 MB/], ["text/event-stream", `data: ${big}`, /larger than 8 MB/], ["text/event-stream", ": nothing\n\n", /without answering/]] as const) {
      const base = await listen((q, s) => { q.resume(); s.writeHead(200, { "content-type": type }); s.end(body); });
      await expect(new McpClient(httpTransport(base)).request("ping")).rejects.toThrow(re);
    }
  }, 20_000);
  it("our own server answers an oversize line with an error, drops all of it and keeps serving", async () => {
    const input = new PassThrough(); const output = new PassThrough(); let got = ""; output.on("data", (d) => { got += d; });
    const done = serveMcpStdio({}, { input, output });
    input.write("y".repeat(4_100_000)); await new Promise((r) => setImmediate(r));
    input.write('tail\n{"jsonrpc":"2.0","id":7,"method":"ping"}\n'); input.end(); await done;
    const lines = got.trim().split("\n").map((l) => JSON.parse(l));
    expect(lines).toHaveLength(2); expect(lines[0].error.message).toMatch(/larger than/); expect(lines[1]).toEqual({ jsonrpc: "2.0", id: 7, result: {} });
  });
});
