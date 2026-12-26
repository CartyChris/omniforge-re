import fs from "node:fs/promises";
import http from "node:http";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { Roots, deleteFile, readText, writeText } from "../src/bridge/fsx";
import { startBridge } from "../src/bridge/server";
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
    for (const h of [{ "sec-fetch-site": "cross-site" }, { "sec-fetch-site": "same-site" }, { origin: "https://evil.example" }, { origin: "null" }]) { const { r, calls } = await run(h as Record<string, string>); expect([r.status, calls]).toEqual([403, 0]); }
    for (const h of [{ "sec-fetch-site": "same-origin" }, { origin: "https://app.example" }, {}]) expect((await run(h as Record<string, string>)).r.status).toBe(206);
    expect((await run({ "sec-fetch-site": "cross-site" }, "", { sameOrigin: false })).r.status).toBe(206);
  });
  it("caches for good only when the URL names the exact image", async () => {
    const good = (await run({}, `?v=${SHA}`)).r; expect(good.headers.get("cache-control")).toBe("public, max-age=31536000, immutable"); expect(good.headers.get("vary")).toBe("Range");
    const old = await run({}, "?v=0123"); expect([old.r.status, old.calls]).toEqual([404, 0]);
    expect((await run({})).r.headers.get("cache-control")).toBe("no-store");
  });
  it("gives up on an upstream that never answers", async () => {
    const hang = ((_u: string, i: RequestInit) => new Promise((_, no) => i.signal!.addEventListener("abort", () => no(i.signal!.reason)))) as unknown as typeof fetch;
    expect((await run({}, "", { fetch: hang, timeoutMs: 30 })).r.status).toBe(502);
  });
});
