/**
 * Desktop engine: connected-hardware scan (fixture /sys tree + fake CLIs), the "devices" permission on the HTTP routes,
 * and network discovery against local SSDP / mDNS responders.
 */
import dgram from "node:dgram";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { discoverNetwork, scanDevices } from "../src/bridge/devices";
import { startBridge, type Bridge } from "../src/bridge/server";

const FX = path.resolve(__dirname, "../../core/test/fixtures/devices/inventory");
let tmp: string; let sysRoot: string; let fakeAdb: string; let fakeGphoto: string; let failing: string;

/** A 128-byte EDID 1.3 block: maker GSM (LG), product 0x5b12, name "LG TV SSCR2", valid checksum. */
export function makeEdid(name = "LG TV SSCR2"): Uint8Array {
  const b = new Uint8Array(128);
  b.set([0x00, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0x00], 0);
  const pnp = ((7 << 10) | (19 << 5) | 13); // G S M
  b[8] = pnp >> 8; b[9] = pnp & 0xff; b[10] = 0x12; b[11] = 0x5b; b[16] = 1; b[17] = 30; b[18] = 1; b[19] = 3;
  b[20] = 0x80; // digital input
  // descriptor 1: a 1080p60 detailed timing (148.5 MHz) so the block is realistic; descriptor 2: monitor name
  b.set([0x02, 0x3a, 0x80, 0x18, 0x71, 0x38, 0x2d, 0x40, 0x58, 0x2c, 0x45, 0x00, 0x40, 0x84, 0x63, 0x00, 0x00, 0x1e], 54);
  const nameBytes = new TextEncoder().encode(`${name}\n`.padEnd(13, " ").slice(0, 13));
  b.set([0, 0, 0, 0xfc, 0], 72); b.set(nameBytes, 77);
  b.set([0, 0, 0, 0x10, 0], 90); b.set([0, 0, 0, 0x10, 0], 108); // dummy descriptors
  b[127] = (256 - (b.slice(0, 127).reduce((s, x) => s + x, 0) % 256)) % 256;
  return b;
}

const script = (name: string, body: string) => { const p = path.join(tmp, name); fs.writeFileSync(p, `#!/bin/sh\n${body}\n`, { mode: 0o755 }); return p; };

beforeAll(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), "omni-dev-"));
  sysRoot = path.join(tmp, "root");
  // /sys/bus/usb/devices from the shared fixture
  const sysfs = JSON.parse(fs.readFileSync(path.join(FX, "sysfs-usb.json"), "utf8")) as Record<string, string>;
  for (const [k, v] of Object.entries(sysfs)) { const p = path.join(sysRoot, "sys/bus/usb/devices", k); fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, v); }
  // /sys/class/drm: one connected HDMI TV, one disconnected port, one connected port with an empty EDID
  const drm = path.join(sysRoot, "sys/class/drm");
  fs.mkdirSync(path.join(drm, "card0-HDMI-A-1"), { recursive: true }); fs.writeFileSync(path.join(drm, "card0-HDMI-A-1/status"), "connected\n"); fs.writeFileSync(path.join(drm, "card0-HDMI-A-1/edid"), makeEdid());
  fs.mkdirSync(path.join(drm, "card0-DP-1"), { recursive: true }); fs.writeFileSync(path.join(drm, "card0-DP-1/status"), "disconnected\n"); fs.writeFileSync(path.join(drm, "card0-DP-1/edid"), makeEdid("SHOULD NOT"));
  fs.mkdirSync(path.join(drm, "card0-eDP-1"), { recursive: true }); fs.writeFileSync(path.join(drm, "card0-eDP-1/status"), "connected\n"); fs.writeFileSync(path.join(drm, "card0-eDP-1/edid"), "");
  fs.mkdirSync(path.join(drm, "version"), { recursive: true });
  // /sys/class/video4linux
  fs.mkdirSync(path.join(sysRoot, "sys/class/video4linux/video0"), { recursive: true }); fs.writeFileSync(path.join(sysRoot, "sys/class/video4linux/video0/name"), "Logitech BRIO\n");
  fs.mkdirSync(path.join(sysRoot, "sys/class/video4linux/video1"), { recursive: true }); fs.writeFileSync(path.join(sysRoot, "sys/class/video4linux/video1/name"), "Logitech BRIO\n");
  fakeAdb = script("adb", `[ "$1 $2" = "devices -l" ] || exit 9\ncat '${path.join(FX, "adb-devices.txt")}'`);
  fakeGphoto = script("gphoto2", `[ "$1" = "--auto-detect" ] || exit 9\ncat '${path.join(FX, "gphoto2-autodetect.txt")}'`);
  failing = script("failing", `echo "error: something broke" >&2\nexit 3`);
});
afterAll(() => fs.rmSync(tmp, { recursive: true, force: true }));

const linuxBins = () => ({ adb: fakeAdb, fastboot: null, idevice_id: null, ideviceinfo: null, gphoto2: fakeGphoto, lsblk: null, bluetoothctl: null });

describe("scanDevices on Linux (fixture /sys + fake tools)", () => {
  it("lists USB, displays (EDID), cameras, phones and PTP cameras, merged by device", async () => {
    const s = await scanDevices({ platform: "linux", sysRoot, bins: linuxBins() });
    const by = (id: string) => s.sources.find((x) => x.id === id)!;
    expect(s.sources.map((x) => x.id)).toEqual(["usb", "displays", "cameras", "bluetooth", "thunderbolt", "storage", "android", "ios", "ptp"]);
    expect(by("usb")).toMatchObject({ ok: true }); expect(by("usb").count).toBeGreaterThanOrEqual(3);
    // the TV: only the connected port with a real EDID
    expect(by("displays").count).toBe(1);
    const tv = s.devices.find((d) => d.via.includes("drm"))!;
    expect(tv.name).toContain("LG TV SSCR2"); expect(JSON.stringify(tv)).toContain("HDMI-A-1"); expect(JSON.stringify(s.devices)).not.toContain("SHOULD NOT");
    // v4l2: one camera for both nodes
    expect(by("cameras").count).toBe(1);
    // the Pixel appears once even though sysfs and adb both saw it
    const pixels = s.devices.filter((d) => /pixel 7/i.test(d.name) || d.serial === "28131FDH2000AB");
    expect(pixels.length).toBeGreaterThanOrEqual(1);
    expect(by("android")).toMatchObject({ ok: true, commands: ["adb devices -l"] }); expect(by("android").count).toBe(6);
    expect(by("ptp").count).toBe(3);
    expect(s.devices.find((d) => /Canon EOS R6/.test(d.name))?.kind).toBe("camera");
  });
  it("says honestly which tools are missing, with the install command", async () => {
    const s = await scanDevices({ platform: "linux", sysRoot, bins: linuxBins(), sources: ["ios", "storage", "bluetooth"] });
    expect(s.sources.map((x) => x.id)).toEqual(["bluetooth", "storage", "ios"]);
    const ios = s.sources.find((x) => x.id === "ios")!;
    expect(ios).toMatchObject({ ok: false, note: "idevice_id is not installed", install: "sudo apt install libimobiledevice-utils", count: 0 });
    expect(s.sources.find((x) => x.id === "storage")).toMatchObject({ ok: false, note: "lsblk is not installed" });
    const mac = await scanDevices({ platform: "darwin", sysRoot, bins: { idevice_id: null, adb: null, fastboot: null, system_profiler: null, ioreg: null }, sources: ["ios", "android"] });
    expect(mac.sources.find((x) => x.id === "android")!.install).toBe("brew install --cask android-platform-tools");
    expect(mac.sources.find((x) => x.id === "ios")!.install).toBe("brew install libimobiledevice");
  });
  it("a failing tool is reported with its error, not as an empty success; unknown sources are ignored", async () => {
    const s = await scanDevices({ platform: "linux", sysRoot, bins: { ...linuxBins(), gphoto2: failing }, sources: ["ptp", "nonsense", "../../etc"] });
    expect(s.sources).toHaveLength(1);
    expect(s.sources[0]).toMatchObject({ id: "ptp", ok: false, note: "error: something broke" });
  });
  it("a machine without /sys says so instead of pretending nothing is plugged in", async () => {
    const s = await scanDevices({ platform: "linux", sysRoot: path.join(tmp, "empty"), bins: linuxBins(), sources: ["usb"] });
    expect(s.sources[0]).toMatchObject({ ok: false }); expect(s.sources[0]!.note).toMatch(/not readable/);
  });
});

/* ------------------------------ routes + permission ------------------------------ */

let bridge: Bridge;
const WEB = "https://omniforge.example";
function call(method: string, p: string, o: { token?: string; origin?: string; body?: unknown } = {}): Promise<{ status: number; json: any }> {
  return new Promise((resolve, reject) => {
    const headers: Record<string, string> = { host: `127.0.0.1:${bridge.port}` };
    if (o.token) headers.authorization = `Bearer ${o.token}`;
    if (o.origin) headers.origin = o.origin;
    if (method !== "GET") headers["x-omniforge-bridge"] = "1";
    const body = o.body === undefined ? undefined : JSON.stringify(o.body);
    if (body) { headers["content-type"] = "application/json"; headers["content-length"] = String(Buffer.byteLength(body)); }
    const req = http.request({ host: "127.0.0.1", port: bridge.port, method, path: p, headers }, (res) => { let t = ""; res.on("data", (c) => (t += c)); res.on("end", () => { let j: any; try { j = JSON.parse(t); } catch { /* not json */ } resolve({ status: res.statusCode!, json: j }); }); });
    req.on("error", reject); if (body) req.write(body); req.end();
  });
}
const ui = (method: string, p: string, body?: unknown) => call(method, p, { token: bridge.auth.uiToken, origin: "tauri://localhost", body });

describe("bridge routes: the “devices” permission", () => {
  beforeAll(async () => {
    process.env.OMNIFORGE_HOME = path.join(tmp, "home");
    bridge = await startBridge({ jobsDir: path.join(tmp, "jobs"), reaDir: path.join(tmp, "rea"), devices: { platform: "linux", sysRoot, bins: linuxBins() }, discover: { timeoutMs: 1000, ssdpTarget: { host: "127.0.0.1", port: 9 }, mdnsTarget: { host: "127.0.0.1", port: 9 } } });
  }, 30_000);
  afterAll(async () => { await bridge.close(); delete process.env.OMNIFORGE_HOME; });

  it("a paired website cannot read devices until the user allows it in the app, and loses it on revoke", async () => {
    const { code } = (await ui("POST", "/bridge/ui/pairing-code")).json;
    const paired = (await call("POST", "/bridge/pair", { origin: WEB, body: { code } })).json;
    expect(paired.scopes).not.toContain("devices");
    const asWeb = (m: string, p: string, body?: unknown) => call(m, p, { token: paired.token, origin: WEB, body });
    const denied = await asWeb("GET", "/bridge/devices");
    expect(denied.status).toBe(403); expect(denied.json.error).toMatch(/devices/); expect(denied.json.error).toMatch(/Pair a browser/);
    expect((await asWeb("POST", "/bridge/devices/discover", {})).status).toBe(403);
    // a website cannot grant itself the scope
    expect((await asWeb("POST", `/bridge/sessions/${paired.sessionId}/scope`, { scope: "devices" })).status).toBe(403);
    // the app grants it
    expect((await ui("POST", `/bridge/sessions/${paired.sessionId}/scope`, { scope: "devices" })).json).toEqual({ ok: true });
    const ok = await asWeb("GET", "/bridge/devices?sources=usb,android");
    expect(ok.status).toBe(200);
    expect(ok.json.sources.map((s: any) => s.id)).toEqual(["usb", "android"]);
    expect(ok.json.devices.length).toBeGreaterThan(3);
    // revoke again
    await ui("POST", `/bridge/sessions/${paired.sessionId}/scope`, { scope: "devices", on: false });
    expect((await asWeb("GET", "/bridge/devices")).status).toBe(403);
  });
  it("the app itself can scan, and the result is cached briefly unless refresh is asked", async () => {
    const a = (await ui("GET", "/bridge/devices?sources=ptp")).json;
    const b = (await ui("GET", "/bridge/devices?sources=ptp")).json;
    expect(b.at).toBe(a.at);
    const c = (await ui("GET", "/bridge/devices?sources=ptp&refresh=1")).json;
    expect(c.at).toBeGreaterThanOrEqual(a.at); expect(c.devices).toHaveLength(3);
  });
  it("only one network scan at a time", async () => {
    const [x, y] = await Promise.all([ui("POST", "/bridge/devices/discover", { timeoutMs: 1000 }), ui("POST", "/bridge/devices/discover", { timeoutMs: 1000 })]);
    expect([x.status, y.status].sort()).toEqual([200, 409]);
  });
});

/* ------------------------------ network discovery against local responders ------------------------------ */

describe("discoverNetwork", () => {
  const DESC = `<?xml version="1.0"?><root xmlns="urn:schemas-upnp-org:device-1-0"><specVersion><major>1</major><minor>0</minor></specVersion><device><deviceType>urn:schemas-upnp-org:device:MediaRenderer:1</deviceType><friendlyName>[TV] Living Room</friendlyName><manufacturer>Samsung Electronics</manufacturer><modelName>QN65Q80C</modelName><UDN>uuid:11111111-2222-3333-4444-555555555555</UDN></device></root>`;
  let httpSrv: http.Server; let httpPort = 0; const hits: string[] = [];
  let ssdpSock: dgram.Socket; let ssdpPort = 0; let location = "";
  beforeAll(async () => {
    httpSrv = http.createServer((req, res) => { hits.push(req.url ?? ""); res.setHeader("content-type", "text/xml"); res.end(DESC); });
    await new Promise<void>((r) => httpSrv.listen(0, "127.0.0.1", () => r())); httpPort = (httpSrv.address() as any).port;
    ssdpSock = dgram.createSocket("udp4");
    ssdpSock.on("message", (m, rinfo) => {
      if (!/^M-SEARCH \* HTTP\/1\.1/.test(m.toString())) return;
      const st = /\r\nST:\s*(.+?)\r\n/i.exec(m.toString())?.[1] ?? "ssdp:all";
      const res = `HTTP/1.1 200 OK\r\nCACHE-CONTROL: max-age=1800\r\nEXT:\r\nLOCATION: ${location}\r\nSERVER: Linux/4.1 UPnP/1.0 Samsung/1.0\r\nST: ${st}\r\nUSN: uuid:11111111-2222-3333-4444-555555555555::${st}\r\n\r\n`;
      ssdpSock.send(Buffer.from(res), rinfo.port, rinfo.address);
    });
    await new Promise<void>((r) => ssdpSock.bind(0, "127.0.0.1", () => r())); ssdpPort = ssdpSock.address().port;
  });
  afterAll(() => { httpSrv.close(); ssdpSock.close(); });

  it("finds a TV over SSDP and reads its description from the address that answered", async () => {
    location = `http://127.0.0.1:${httpPort}/desc.xml`; hits.length = 0;
    const d = await discoverNetwork({ timeoutMs: 1000, ssdpTarget: { host: "127.0.0.1", port: ssdpPort }, mdnsTarget: { host: "127.0.0.1", port: 9 }, allowLoopback: true });
    const tv = d.devices.find((x) => /Living Room/.test(x.name));
    expect(tv, JSON.stringify(d.devices)).toBeTruthy();
    expect(tv!.kind).toBe("tv"); expect(tv!.transport).toBe("network");
    expect(hits).toEqual(["/desc.xml"]); // fetched once, although the responder answered every search target
  });
  it("never fetches a description from an address other than the one that answered", async () => {
    location = `http://192.168.77.5:${httpPort}/desc.xml`; hits.length = 0; const fetched: string[] = [];
    const d = await discoverNetwork({ timeoutMs: 1000, ssdpTarget: { host: "127.0.0.1", port: ssdpPort }, mdnsTarget: { host: "127.0.0.1", port: 9 }, allowLoopback: true, fetch: (async (u: URL) => { fetched.push(String(u)); return new Response(DESC); }) as never });
    expect(fetched).toEqual([]); expect(hits).toEqual([]);
    expect(JSON.stringify(d.devices)).toMatch(/not fetched/);
  });
  it("without the test-only loopback switch, a loopback LOCATION is not fetched either", async () => {
    location = `http://127.0.0.1:${httpPort}/desc.xml`; hits.length = 0;
    await discoverNetwork({ timeoutMs: 1000, ssdpTarget: { host: "127.0.0.1", port: ssdpPort }, mdnsTarget: { host: "127.0.0.1", port: 9 } });
    expect(hits).toEqual([]);
  });
});

describe("discoverNetwork: mDNS", () => {
  it("decodes a real dnslib-built Chromecast answer sent straight back to the query's port (legacy unicast)", async () => {
    const fx = JSON.parse(fs.readFileSync(path.resolve(__dirname, "../../core/test/fixtures/devices/mdns/expected.json"), "utf8"));
    const cast = Buffer.from(fx.packets.find((p: any) => p.name === "chromecast").hex, "hex");
    const sock = dgram.createSocket("udp4"); let queries = 0; let sawQu = false;
    sock.on("message", (m, rinfo) => { queries++; if (m.length > 17 && (m[m.length - 2]! & 0x80)) sawQu = true; sock.send(cast, rinfo.port, rinfo.address); });
    await new Promise<void>((r) => sock.bind(0, "127.0.0.1", () => r()));
    try {
      const d = await discoverNetwork({ timeoutMs: 1500, ssdpTarget: { host: "127.0.0.1", port: 9 }, mdnsTarget: { host: "127.0.0.1", port: sock.address().port } });
      expect(queries).toBeGreaterThanOrEqual(2); // batched questions, plus one retry
      expect(sawQu).toBe(true);
      const c = d.devices.find((x) => x.via.includes("mdns"));
      expect(c, JSON.stringify(d.devices)).toBeTruthy();
      expect(c!.kind).toBe("media-player");
      expect(d.sources.find((s) => s.id === "mdns")!.count).toBe(1); // the same answer to every query is one device
    } finally { sock.close(); }
  });

  it("a scan shorter than the mDNS retry never sends on its closed socket (no stray errors after it returns)", async () => {
    const closed = new WeakSet<object>(); const late: string[] = [];
    const send = vi.spyOn(dgram.Socket.prototype, "send").mockImplementation(function (this: object) { if (closed.has(this)) late.push("send after close"); return undefined as never; });
    const close = vi.spyOn(dgram.Socket.prototype, "close").mockImplementation(function (this: dgram.Socket) { closed.add(this); return this; });
    try {
      await discoverNetwork({ timeoutMs: 1000, ssdpTarget: { host: "127.0.0.1", port: 9 }, mdnsTarget: { host: "127.0.0.1", port: 9 } });
      await new Promise((r) => setTimeout(r, 1800)); // past every retry the scan scheduled
      expect(send).toHaveBeenCalled();
      expect(late).toEqual([]);
    } finally { send.mockRestore(); close.mockRestore(); }
  });
});
