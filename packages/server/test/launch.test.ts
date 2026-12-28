import { execFileSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { imageHeaderProblem, imageInfoProblem, relayScreen, safeFileName, type LaunchHubOptions } from "../src/bridge/launch";
import { startBridge, type Bridge } from "../src/bridge/server";
import type { WsConn } from "../src/bridge/ws";
import { LAUNCH_POLICY } from "../../../apps/web/scripts/csp.mjs";
import { BOXEDWINE } from "../../core/src/launch/engines.generated";
import { boxedwineHandler } from "../src/unkernel-distro";
import { connectWs, type TestWs } from "./wsclient";

const TOKEN = "launch-test-token-0123456789abcdef";
const ORIGIN = "tauri://localhost";
const has = (b: string) => { try { execFileSync("which", [b], { stdio: "ignore" }); return true; } catch { return false; } };
const H = (extra: Record<string, string> = {}) => ({ authorization: `Bearer ${TOKEN}`, origin: ORIGIN, "content-type": "application/json", "x-omniforge-bridge": "1", ...extra });
const wait = async (ok: () => boolean, ms = 5000) => { const t = Date.now(); while (!ok()) { if (Date.now() - t > ms) throw new Error("timed out"); await new Promise((r) => setTimeout(r, 20)); } };

let tmp: string; const bridges: Bridge[] = [];
beforeAll(() => { tmp = fs.mkdtempSync(path.join(os.tmpdir(), "omni-launch-")); });
afterAll(async () => { for (const b of bridges) await b.close(); fs.rmSync(tmp, { recursive: true, force: true }); });

let n = 0;
async function start(launch: LaunchHubOptions = {}) {
  const dataDir = path.join(tmp, `data${n++}`);
  const bridge = await startBridge({ uiToken: TOKEN, jobsDir: path.join(tmp, "jobs"), reaDir: path.join(tmp, "rea"), launch: { dataDir, home: path.join(tmp, "home"), ...launch } }); bridges.push(bridge);
  const api = async (method: string, p: string, body?: unknown, headers: Record<string, string> = H()) => { const r = await fetch(bridge.url + p, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) }); return { status: r.status, j: await r.json().catch(() => null) as any }; };
  const put = async (name: string, data: Uint8Array | string, size: number | null = Buffer.byteLength(data)) => { const r = await fetch(`${bridge.url}/bridge/launch/files?name=${encodeURIComponent(name)}${size === null ? "" : `&size=${size}`}`, { method: "POST", headers: H({ "content-type": "application/octet-stream" }), body: data as string }); return { status: r.status, j: await r.json() as any }; };
  return { bridge, dataDir, api, put, stored: () => { try { return fs.readdirSync(path.join(dataDir, "files")); } catch { return []; } } };
}
/** An executable script. */
const script = (name: string, body: string) => { const p = path.join(tmp, name); fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, body, { mode: 0o755 }); return p; };
const node = (name: string, body: string) => script(name, `#!${process.execPath}\n${body}`);

/** A stand-in for QEMU: opens both sockets; `FAIL` makes it refuse a kind of acceleration, and it can ignore SIGTERM. */
const fakeQemu = (name: string, o: { failAccel?: string; stubborn?: boolean } = {}) => node(name, `
const net = require("net"), a = process.argv; const val = (k) => a[a.indexOf(k) + 1];
if (a.includes("--version")) { console.log("QEMU emulator version 9.1.0"); process.exit(0); }
if (val("-accel") === ${JSON.stringify(o.failAccel ?? "")}) { console.error("qemu: " + val("-accel") + ": not permitted"); process.exit(1); }
${o.stubborn ? "process.on('SIGTERM', () => {});" : ""}
net.createServer((s) => { s.on("error", () => {}); s.write("RFB 003.008\\n"); s.on("data", (d) => s.write(d)); }).listen(val("-vnc").slice(5));
net.createServer((s) => { s.write('{"QMP":{}}\\n'); s.on("data", (d) => { for (const l of String(d).trim().split("\\n")) { const m = JSON.parse(l); console.log("QMP " + m.execute); s.write(JSON.stringify({ return: {}, id: m.id }) + "\\n"); } }); }).listen(val("-qmp").slice(5).split(",")[0]);
`);
/** qemu-img that says what we want it to. */
const fakeImg = (name: string, info: object) => script(name, `#!/bin/sh\ncat <<'X'\n${JSON.stringify(info)}\nX\n`);

describe("who may use it", () => {
  it("every route needs the desktop app: 401 without a token, 403 for a paired site or without the CSRF header", async () => {
    const { bridge, api, stored } = await start(); const { code } = bridge.auth.newPairingCode(); const s = bridge.auth.pair(code, "https://site.example"); bridge.auth.grantScope(s.sessionId, "exec");
    const id = "ab".repeat(8);
    for (const [m, p] of [["GET", "host"], ["GET", "apps"], ["GET", "files"], ["POST", "files?name=x"], ["DELETE", `files/${id}`], ["POST", "disks"], ["GET", "machines"], ["POST", "machines"], ["DELETE", `machines/${id}`], ["POST", `machines/${id}/ticket`], ["POST", `machines/${id}/action`], ["GET", `machines/${id}/log`], ["POST", "native"]] as const) {
      const body = m === "POST" ? {} : undefined;
      expect((await api(m, `/bridge/launch/${p}`, body, { origin: ORIGIN, "x-omniforge-bridge": "1" })).status, `${m} ${p}`).toBe(401);
      expect((await api(m, `/bridge/launch/${p}`, body, { ...H(), authorization: `Bearer ${s.token}`, origin: "https://site.example" })).status, `${m} ${p}`).toBe(403);
      if (m !== "GET") expect((await api(m, `/bridge/launch/${p}`, body, { authorization: `Bearer ${TOKEN}`, origin: ORIGIN })).status, `${m} ${p}`).toBe(403);
    }
    expect(stored()).toEqual([]);
  });
});

describe("files", () => {
  it("streams an upload larger than the engine's 60 MB buffer limit to disk, private, and lists and removes it", async () => {
    const { api, put, dataDir } = await start(); const data = crypto.randomBytes(1 << 20); const big = Buffer.concat(Array.from({ length: 70 }, () => data));
    const r = await put("disk image.iso", big); expect(r).toEqual({ status: 200, j: { id: expect.stringMatching(/^[a-f0-9]{16}$/), name: "disk image.iso", size: 70 << 20 } });
    const p = path.join(dataDir, "files", r.j.id, "disk image.iso"); expect(fs.readFileSync(p).equals(big)).toBe(true); expect(fs.statSync(p).mode & 0o777).toBe(0o600);
    expect((await api("GET", "/bridge/launch/files")).j.files).toEqual([{ id: r.j.id, name: "disk image.iso", size: 70 << 20, createdAt: expect.any(Number), inUse: false }]);
    expect((await api("DELETE", `/bridge/launch/files/${r.j.id}`)).j).toEqual({ ok: true }); expect(fs.existsSync(path.dirname(p))).toBe(false);
    expect((await api("DELETE", `/bridge/launch/files/${r.j.id}`)).status).toBe(404);
  });
  it("a short, long or impossible upload is refused with the reason and leaves nothing", async () => {
    const { put, stored } = await start();
    expect(await put("a.iso", "hello", 9)).toMatchObject({ status: 400, j: { error: expect.stringMatching(/5 bytes instead of the 9/) } });
    expect(await put("a.iso", Buffer.alloc(5_000_000), 9)).toMatchObject({ status: 400, j: { error: expect.stringMatching(/longer than the 9/) } });
    expect(await put("a.iso", "hello", 9e14)).toMatchObject({ status: 507, j: { error: expect.stringMatching(/Not enough disk space/) } });
    expect(await put("a.iso", "hello", -1)).toMatchObject({ status: 400 });
    expect(stored()).toEqual([]);
    expect(await put("a.iso", "hello", null)).toMatchObject({ status: 200, j: { size: 5 } });
  });
  it("an upload that breaks off leaves nothing, and is not listed meanwhile", async () => {
    const { bridge, api, stored } = await start();
    const req = http.request(`${bridge.url}/bridge/launch/files?name=x.iso&size=1000000`, { method: "POST", headers: { ...H(), "content-length": "1000000" } }); req.on("error", () => {});
    req.write(Buffer.alloc(300_000)); await wait(() => stored().length === 1);
    expect((await api("GET", "/bridge/launch/files")).j.files).toEqual([]);
    req.destroy(); await wait(() => stored().length === 0);
  });
  it("names cannot leave the folder", async () => {
    const { put, dataDir } = await start();
    for (const [raw, name] of [["../../etc/passwd", "passwd"], ["..\\..\\evil.exe", "evil.exe"], ["/abs/x.iso", "x.iso"], ["..", "file"], ["", "file"], [".hidden", "hidden"], ["a\nb\0.iso", "ab.iso"], [".uploading", "uploading"]] as const) {
      const r = await put(raw, "x"); expect(r.j.name, JSON.stringify(raw)).toBe(name); expect(fs.readdirSync(path.join(dataDir, "files", r.j.id))).toEqual([name]);
    }
    expect(fs.readdirSync(dataDir)).toEqual(["files"]);
    const long = safeFileName("é".repeat(300) + ".qcow2"); expect(Buffer.byteLength(long)).toBeLessThanOrEqual(200); expect(long.endsWith(".qcow2")).toBe(true);
  });
});

describe("disk images that point at other files", () => {
  const qcow = (version: number, o: { backing?: bigint; features?: bigint } = {}) => { const b = Buffer.alloc(512); b.write("QFI\xfb", "latin1"); b.writeUInt32BE(version, 4); b.writeBigUInt64BE(o.backing ?? 0n, 8); b.writeBigUInt64BE(o.features ?? 0n, 72); return b; };
  it("are recognised from the header alone", () => {
    expect(imageHeaderProblem(qcow(3))).toBeNull(); expect(imageHeaderProblem(qcow(2))).toBeNull(); expect(imageHeaderProblem(Buffer.alloc(512))).toBeNull(); expect(imageHeaderProblem(Buffer.alloc(0))).toBeNull();
    for (const v of [1, 2, 3]) expect(imageHeaderProblem(qcow(v, { backing: 104n }))).toMatch(/another file/);
    expect(imageHeaderProblem(qcow(3, { features: 4n }))).toMatch(/another file/);
    expect(imageHeaderProblem(Buffer.from('# Disk DescriptorFile\nversion=1\nRW 8 FLAT "/etc/passwd" 0\n'))).toMatch(/another file/);
    expect(imageHeaderProblem(Buffer.concat([Buffer.from("KDMV"), Buffer.alloc(60)]))).toMatch(/another file/);
  });
  it("and from qemu-img's answer", () => {
    expect(imageInfoProblem({ format: "qcow2" }, "/a")).toBeNull();
    expect(imageInfoProblem({ format: "vmdk", "format-specific": { data: { extents: [{ filename: "/a" }] } } }, "/a")).toBeNull();
    for (const j of [{ "backing-filename": "/etc/passwd" }, { "full-backing-filename": "/x" }, { "format-specific": { data: { "data-file": "/x" } } }, { "format-specific": { data: { extents: [{ filename: "/a" }, { filename: "/b" }] } } }]) expect(imageInfoProblem(j, "/a")).toMatch(/another file/);
  });
  it("never start: the machine is refused before QEMU runs", async () => {
    const ran = path.join(tmp, "qemu-ran"); const qemu = script("bin/qemu-marks", `#!/bin/sh\ntouch ${ran}\n`);
    const a = await start({ bins: { "qemu-system-x86_64": qemu, "qemu-img": fakeImg("bin/img-clean", { format: "qcow2" }) } });
    const b = await start({ bins: { "qemu-system-x86_64": qemu, "qemu-img": fakeImg("bin/img-backing", { format: "qcow2", "backing-filename": "/etc/passwd" }) } });
    for (const [s, data] of [[a, qcow(3, { backing: 104n })], [b, qcow(3)]] as const) {
      const f = await s.put("d.qcow2", data);
      expect(await s.api("POST", "/bridge/launch/machines", { arch: "x86_64", diskIds: [f.j.id] })).toMatchObject({ status: 400, j: { error: expect.stringMatching(/another file/) } });
      expect((await s.api("GET", "/bridge/launch/machines")).j.machines).toEqual([]);
    }
    expect(fs.existsSync(ran)).toBe(false);
  });
});

describe("machines (stand-in QEMU)", () => {
  const raw = { "qemu-img": "" }; beforeAll(() => { raw["qemu-img"] = fakeImg("bin/img-raw", { format: "raw" }); });
  it("tickets are single-use and bound to the page that asked; the screen is relayed both ways", async () => {
    const { bridge, api, put } = await start({ bins: { ...raw, "qemu-system-x86_64": fakeQemu("bin/qemu-a") } }); const cd = await put("a.iso", "x");
    const r = await api("POST", "/bridge/launch/machines", { arch: "x86_64", cdromId: cd.j.id, name: "Test PC" });
    expect(r.status).toBe(200); expect(r.j).toMatchObject({ machine: { id: expect.stringMatching(/^[a-f0-9]{16}$/), name: "Test PC", arch: "x86_64", state: "running", accel: "tcg" }, ticket: expect.stringMatching(/^[a-f0-9]{48}$/), wsPath: "/bridge/launch/ws" });
    const open = (ticket: string, origin = ORIGIN, headers = {}) => connectWs(bridge.port, `/bridge/launch/ws?ticket=${ticket}`, { origin, ...headers }); const id = r.j.machine.id; const fresh = async () => (await api("POST", `/bridge/launch/machines/${id}/ticket`)).j.ticket as string;
    const c = await open(r.j.ticket); expect(c.status).toBe(101); await wait(() => c.ws!.bytes().toString().startsWith("RFB 003.008\n"));
    c.ws!.sendBinary(Buffer.from([1, 2, 254, 255])); await wait(() => c.ws!.bytes().subarray(12).equals(Buffer.from([1, 2, 254, 255])));
    expect((await open(r.j.ticket)).status).toBe(401); // used
    expect((await connectWs(bridge.port, "/bridge/launch/ws", { origin: ORIGIN })).status).toBe(401);
    expect((await open(await fresh(), "https://evil.example")).status).toBe(403);
    const t = await fresh(); expect(await open(t, "http://localhost:1420")).toMatchObject({ status: 403, body: expect.stringMatching(/different origin/) }); expect((await open(t)).status).toBe(401); // burnt by the wrong page
    expect((await open(await fresh(), ORIGIN, { host: "evil.example:80" })).status).toBe(403);
    // a screen ticket opens no terminal
    expect((await connectWs(bridge.port, `/bridge/term/ws?ticket=${await fresh()}`, { origin: ORIGIN })).status).toBe(401);
    // the file is held while the machine runs, and stays when it ends
    expect((await api("DELETE", `/bridge/launch/files/${cd.j.id}`)).status).toBe(409);
    for (const [action, cmd, state] of [["pause", "stop", "paused"], ["resume", "cont", "running"], ["reset", "system_reset", "running"], ["powerdown", "system_powerdown", "running"], ["eject", "eject", "running"]]) { expect((await api("POST", `/bridge/launch/machines/${id}/action`, { action })).j, action).toEqual({ ok: true, state }); await wait(() => bridge.launch.log(id).includes(`QMP ${cmd}\n`)); }
    expect((await api("POST", `/bridge/launch/machines/${id}/action`, { action: "quit" })).status).toBe(400);
    expect((await api("POST", `/bridge/launch/machines/${id}/action`, { action: "stop" })).j).toEqual({ ok: true, state: "exited" }); await c.ws!.closed;
    expect((await api("GET", "/bridge/launch/machines")).j.machines).toEqual([]); expect((await api("GET", "/bridge/launch/files")).j.files).toMatchObject([{ id: cd.j.id, inUse: false }]);
  });
  it("hardware acceleration that will not start falls back to emulation once, and is only tried for the computer's own processor type", async () => {
    const q = fakeQemu("bin/qemu-hvf", { failAccel: "hvf" });
    const { api, put, bridge } = await start({ platform: "darwin", arch: "arm64", appDirs: [], bins: { ...raw, "qemu-system-x86_64": q, "qemu-system-aarch64": q, sysctl: script("bin/sysctl", "#!/bin/sh\necho 1\n") } }); const k = await put("Image", "x");
    const arm = await api("POST", "/bridge/launch/machines", { arch: "aarch64", kernelId: k.j.id }); expect(arm.j.machine).toMatchObject({ accel: "tcg", state: "running" });
    const log = bridge.launch.log(arm.j.machine.id); expect(log).toMatch(/-accel hvf -cpu host/); expect(log).toMatch(/hvf: not permitted/); expect(log).toMatch(/-accel tcg -cpu cortex-a72/);
    const x = await api("POST", "/bridge/launch/machines", { arch: "x86_64", kernelId: k.j.id, accel: "hvf" }); expect(bridge.launch.log(x.j.machine.id)).not.toMatch(/-accel hvf/);
    await api("DELETE", `/bridge/launch/machines/${arm.j.machine.id}`); await api("DELETE", `/bridge/launch/machines/${x.j.machine.id}`);
  });
  it("QEMU's own words when it does not start; the limit; one disk, one machine; a stubborn QEMU is killed; closing the engine ends all", async () => {
    const bad = await start({ bins: { ...raw, "qemu-system-x86_64": script("bin/qemu-bad", "#!/bin/sh\necho 'qemu: unsupported machine type' >&2; exit 1\n") } }); const f = await bad.put("a.iso", "x");
    expect(await bad.api("POST", "/bridge/launch/machines", { arch: "x86_64", cdromId: f.j.id })).toMatchObject({ status: 502, j: { error: expect.stringMatching(/unsupported machine type/) } }); expect((await bad.api("GET", "/bridge/launch/machines")).j.machines).toEqual([]);
    const s = await start({ maxMachines: 2, killAfterMs: 200, bins: { ...raw, "qemu-system-x86_64": fakeQemu("bin/qemu-stubborn", { stubborn: true }) } });
    const d = await s.put("d.img", "x"), cd = await s.put("a.iso", "x"); const go = (o: object) => s.api("POST", "/bridge/launch/machines", { arch: "x86_64", ...o });
    const m = await go({ diskIds: [d.j.id] }); expect(m.status).toBe(200); expect((await go({ diskIds: [d.j.id] })).status).toBe(409);
    expect((await go({ cdromId: cd.j.id })).status).toBe(200); expect(await go({ cdromId: cd.j.id })).toMatchObject({ status: 429, j: { error: expect.stringMatching(/limit 2/) } });
    const dirs = s.bridge.launch.machines().map((x) => /unix:(\S+)\/vnc/.exec(s.bridge.launch.log(x.id))![1]!); expect(dirs).toHaveLength(2); for (const x of dirs) { expect(fs.statSync(x).mode & 0o777).toBe(0o700); expect(x.length).toBeLessThan(90); }
    expect((await s.api("DELETE", `/bridge/launch/machines/${m.j.machine.id}`)).j).toEqual({ ok: true }); expect(fs.existsSync(dirs[0]!)).toBe(false);
    await s.bridge.launch.closeAll(); expect(fs.existsSync(dirs[1]!)).toBe(false); expect(() => execFileSync("pgrep", ["-f", dirs[1]!])).toThrow();
    expect((await go({ cdromId: cd.j.id })).status).toBe(503);
  });
  it("refuses what the request may not say", async () => {
    const { api, put } = await start({ bins: { ...raw, "qemu-system-x86_64": fakeQemu("bin/qemu-c"), "qemu-system-aarch64": fakeQemu("bin/nofw/qemu-d"), "qemu-system-ppc": null } }); const f = await put("a.iso", "x"); const go = (o: object) => api("POST", "/bridge/launch/machines", { arch: "x86_64", cdromId: f.j.id, ...o });
    for (const [o, re] of [[{ machine: "pc,dumpdtb=/x" }, /machine model/], [{ cpu: "max,x=1" }, /CPU model/], [{ memoryMb: "9x" }, /Memory/], [{ arch: "z80" }, /processor type/], [{ arch: "ppc" }, /was not found.*Install QEMU/], [{ cdromId: undefined }, /Add a CD/], [{ cdromId: "../../x" }, /No such file/], [{ append: "quiet" }, /kernel/], [{ diskIds: [f.j.id, f.j.id] }, /twice/]] as const) expect((await go(o)).j.error, JSON.stringify(o)).toMatch(re);
  });
  it("a page that stops reading pauses the machine's side instead of filling memory", async () => {
    const sock = path.join(tmp, "flood"); let sent = 0; const total = 40_000_000;
    const srv = net.createServer((s) => { s.on("error", () => {}); const pump = () => { while (sent < total) { sent += 65_536; if (!s.write(Buffer.alloc(65_536))) return void s.once("drain", pump); } s.end(); }; pump(); }); await new Promise<void>((r) => srv.listen(sock, r));
    let buffered = 0, got = 0, biggest = 0; let closed = false; const ws = { sendBinary: (b: Uint8Array) => { buffered += b.length; got += b.length; biggest = Math.max(biggest, b.length); }, close: () => { closed = true; }, onBinary() {}, onClose() {}, get buffered() { return buffered; } } as unknown as WsConn;
    relayScreen(net.connect(sock), ws); await wait(() => got > 2_000_000); await new Promise((r) => setTimeout(r, 200));
    expect(got).toBeLessThan(2_200_000); expect(sent).toBeLessThan(total / 2); expect(biggest).toBeLessThanOrEqual(256 * 1024);
    const drain = setInterval(() => (buffered = 0), 5); await wait(() => closed, 10_000); clearInterval(drain); expect(got).toBeGreaterThanOrEqual(total); srv.close();
  });
});

describe("what is installed, and native programs (stand-in Mac)", () => {
  it("reports only what is on disk and starts it with plain arguments", async () => {
    const apps = path.join(tmp, "Applications"), home = path.join(tmp, "home"); const calls = path.join(tmp, "calls"); const record = (name: string, code = 0) => node(name, `require("fs").appendFileSync(${JSON.stringify(calls)}, JSON.stringify(process.argv.slice(2)) + "\\n"); if (${code}) { console.error("no bottle here"); process.exit(${code}); }`);
    for (const a of ["Dolphin", "PCSX2-v2.2.0", "Dolphinarium", "xemu", "UTM", "Safari"]) fs.mkdirSync(path.join(apps, `${a}.app/Contents`), { recursive: true });
    record("Applications/CrossOver.app/Contents/SharedSupport/CrossOver/bin/wine"); record("Applications/Wine Stable.app/Contents/Resources/wine/bin/wine", 3); script("Applications/Whisky.app/Contents/Resources/WhiskyCmd", "");
    fs.mkdirSync(path.join(home, "Library/Application Support/CrossOver/Bottles/Games"), { recursive: true }); fs.writeFileSync(path.join(home, "Library/Application Support/CrossOver/Bottles/Games/cxbottle.conf"), "");
    const s = await start({ platform: "darwin", arch: "arm64", appDirs: [apps, path.join(tmp, "missing")], which: () => null, bins: { open: record("bin/open"), xattr: record("bin/xattr"), plutil: script("bin/plutil", '#!/bin/sh\ncase "$6" in *Safari*) echo "<plist><string>com.apple.Safari</string></plist>";; *) exit 1;; esac\n'), sysctl: script("bin/sysctl0", "#!/bin/sh\necho 0\n") } });
    const h = (await s.api("GET", "/bridge/launch/host")).j;
    expect(h).toMatchObject({ platform: "darwin", arch: "arm64", accel: ["tcg"], qemu: { installed: [], img: null, hint: expect.stringMatching(/brew install qemu/) }, openSupported: true });
    expect(h.wine.map((w: any) => [w.id, w.bottles])).toEqual([["crossover", ["Games"]], ["whisky", undefined], ["wine-stable", undefined]]);
    expect(h.emulators.map((e: any) => [e.id, path.basename(e.path)])).toEqual([["dolphin", "Dolphin.app"], ["pcsx2", "PCSX2-v2.2.0.app"], ["xemu", "xemu.app"], ["utm", "UTM.app"]]); expect(h.emulators[0].handles).toEqual(expect.arrayContaining(["gcm", "iso", "wbfs", "rvz", "ciso", "wad"]));
    const list = (await s.api("GET", "/bridge/launch/apps")).j.apps; expect(list).toHaveLength(9); expect(list.find((a: any) => a.name === "Safari")).toEqual({ name: "Safari", path: path.join(apps, "Safari.app"), bundleId: "com.apple.Safari" }); expect(list[0]).not.toHaveProperty("bundleId");

    const run = async (body: object) => { fs.rmSync(calls, { force: true }); const r = await s.api("POST", "/bridge/launch/native", body); return { ...r, calls: fs.existsSync(calls) ? fs.readFileSync(calls, "utf8").trim().split("\n").map((l) => JSON.parse(l)) : [] }; };
    const put = async (name: string, data: string | Buffer = "data") => { const r = await s.put(name, data); return { id: r.j.id as string, path: path.join(s.dataDir, "files", r.j.id, r.j.name) }; };
    const exe = await put("$(touch x); game.exe"), iso = await put("g.iso"), txt = await put("a.txt");
    expect(await run({ kind: "app", path: path.join(apps, "Safari.app") })).toMatchObject({ status: 200, j: { ok: true, note: expect.stringMatching(/its own window next to OmniForge/) }, calls: [["-a", path.join(apps, "Safari.app")]] });
    expect((await run({ kind: "emulator", runner: "dolphin", fileId: iso.id })).calls).toEqual([["-a", path.join(apps, "Dolphin.app"), iso.path]]);
    expect((await run({ kind: "emulator", runner: "xemu", fileId: iso.id })).calls).toEqual([["-n", "-a", path.join(apps, "xemu.app"), "--args", "-dvd_path", iso.path]]);
    expect(await run({ kind: "wine", runner: "crossover", fileId: exe.id, args: ["-w", "a b; rm"] })).toMatchObject({ status: 200, calls: [["--bottle", "Games", exe.path, "-w", "a b; rm"]] });
    expect((await run({ kind: "wine", runner: "whisky", fileId: exe.id })).calls).toEqual([["-a", path.join(apps, "Whisky.app"), exe.path]]);
    expect(await run({ kind: "wine", runner: "wine-stable", fileId: exe.id })).toMatchObject({ status: 502, j: { error: expect.stringMatching(/no bottle here/) } });
    const opened = await run({ kind: "open", fileId: txt.id }); expect(opened.status).toBe(200); expect(opened.calls).toEqual([["-w", "com.apple.quarantine", expect.stringMatching(/^0081;[0-9a-f]{8};OmniForge;[0-9A-F-]{36}$/), txt.path], [txt.path]]);

    const refused: [object, number, RegExp][] = [
      [{ kind: "app", path: "/bin/sh" }, 404, /not in the list/], [{ kind: "app", path: `${apps}/../Applications/Safari.app` }, 404, /not in the list/], [{ kind: "app", path: ["-a"] }, 404, /not in the list/],
      [{ kind: "wine", runner: "/bin/sh", fileId: exe.id }, 404, /not installed/], [{ kind: "wine", runner: "crossover", fileId: iso.id }, 400, /not a Windows program/], [{ kind: "wine", runner: "crossover", fileId: exe.id, bottle: "../x" }, 400, /no such bottle/], [{ kind: "wine", runner: "crossover", fileId: exe.id, args: "x" }, 400, /options/],
      [{ kind: "emulator", runner: "duckstation", fileId: iso.id }, 404, /not installed/], [{ kind: "emulator", runner: "dolphin", fileId: txt.id }, 400, /does not open \.txt/], [{ kind: "emulator", runner: "utm", fileId: iso.id }, 400, /own library/],
      [{ kind: "open", fileId: "../../etc" }, 404, /No such file/], [{ kind: "shell", cmd: "id" }, 400, /Unknown kind/],
    ];
    for (const name of ["x.command", "x.sh", "X.PKG", "x.app", "Makefile", "x.terminal", "x.exe"]) refused.push([{ kind: "open", fileId: (await put(name)).id }, 403, /not opened directly/]);
    for (const d of [Buffer.from("cffaedfe0000", "hex"), "#!/bin/sh\n"]) refused.push([{ kind: "open", fileId: (await put("photo.png", d)).id }, 403, /not opened directly/]);
    for (const [body, status, re] of refused) { const r = await run(body); expect(r, JSON.stringify(body)).toMatchObject({ status, j: { error: expect.stringMatching(re) } }); expect(r.calls).toEqual([]); }
  });
});

/** Reads an RFB byte stream from the WebSocket. */
function reader(ws: TestWs) { let at = 0; return async (len: number) => { await wait(() => ws.bytes().length >= at + len, 15_000); const b = ws.bytes().subarray(at, at + len); at += len; return b; }; }

describe.runIf(has("qemu-system-x86_64") && has("qemu-img"))("REAL QEMU", () => {
  // mov ax,b800 / mov es,ax / xor di,di / cld / mov cx,2000 / mov ax,1f41 ("A", white on blue) / rep stosw / cli / hlt / jmp $-1
  const boot = Buffer.alloc(512); Buffer.from("b800b88ec031fffcb9d007b8411ff3abfaf4ebfd", "hex").copy(boot); boot[510] = 0x55; boot[511] = 0xaa;

  it("boots a floppy and shows its screen through the bridge; stopping ends the process and removes the sockets", async () => {
    const { bridge, api, put } = await start(); const f = await put("boot, sector.img", boot);
    const h = (await api("GET", "/bridge/launch/host")).j; expect(h.qemu.installed.find((q: any) => q.arch === "x86_64")).toMatchObject({ bin: expect.stringMatching(/qemu-system-x86_64$/), version: expect.stringMatching(/^\d+\.\d+/) }); expect(h.accel).toContain("tcg");
    const r = await api("POST", "/bridge/launch/machines", { arch: "x86_64", floppyId: f.j.id, memoryMb: 32, name: "Blue" }); expect(r.j.error).toBeUndefined(); const id = r.j.machine.id;
    const dir = /unix:(\S+)\/vnc/.exec((await api("GET", `/bridge/launch/machines/${id}/log`)).j.log)![1]!; const pids = () => { try { return execFileSync("pgrep", ["-f", dir], { encoding: "utf8" }).trim().split("\n"); } catch { return []; } }; expect(pids()).toHaveLength(1); expect(fs.readdirSync(dir).sort()).toEqual(["qmp", "vnc"]);
    const { ws } = await connectWs(bridge.port, `/bridge/launch/ws?ticket=${r.j.ticket}`, { origin: ORIGIN }); const read = reader(ws!);
    expect((await read(12)).toString()).toBe("RFB 003.008\n"); ws!.sendBinary(Buffer.from("RFB 003.008\n"));
    const types = await read((await read(1))[0]!); expect([...types]).toContain(1); ws!.sendBinary(Buffer.from([1])); expect((await read(4)).readUInt32BE(0)).toBe(0); // security type None, accepted
    ws!.sendBinary(Buffer.from([1])); const init = Buffer.from(await read(24)); const w = init.readUInt16BE(0), hgt = init.readUInt16BE(2); await read(init.readUInt32BE(20));
    expect(w).toBeGreaterThanOrEqual(320); expect(hgt).toBeGreaterThanOrEqual(200);
    ws!.sendBinary(Buffer.from([0, 0, 0, 0, 32, 24, 0, 1, 0, 255, 0, 255, 0, 255, 16, 8, 0, 0, 0, 0])); ws!.sendBinary(Buffer.from([2, 0, 0, 1, 0, 0, 0, 0])); // 32-bit little-endian RGB, raw rectangles only
    let blue = 0, colours = new Set<number>();
    for (const until = Date.now() + 25_000; blue < 0.5 && Date.now() < until; ) {
      const ask = Buffer.alloc(10); ask[0] = 3; ask.writeUInt16BE(w, 6); ask.writeUInt16BE(hgt, 8); ws!.sendBinary(ask);
      const head = Buffer.from(await read(4)); expect(head[0]).toBe(0); const px = new Map<number, number>(); let total = 0;
      for (let i = 0; i < head.readUInt16BE(2); i++) { const q = Buffer.from(await read(12)); expect(q.readInt32BE(8)).toBe(0); const data = await read(q.readUInt16BE(4) * q.readUInt16BE(6) * 4); for (let p = 0; p < data.length; p += 4) { const c = data.readUInt32LE(p) & 0xffffff; px.set(c, (px.get(c) ?? 0) + 1); total++; } }
      blue = (px.get(0x0000aa) ?? px.get(0x0000a8) ?? 0) / Math.max(1, total); colours = new Set(px.keys()); if (blue < 0.5) await new Promise((x) => setTimeout(x, 300));
    }
    expect(blue).toBeGreaterThan(0.5); expect(colours.size).toBeGreaterThan(1); // the blue background our boot sector painted, with letters on it
    expect((await api("POST", `/bridge/launch/machines/${id}/action`, { action: "pause" })).j).toEqual({ ok: true, state: "paused" }); expect((await api("GET", "/bridge/launch/machines")).j.machines[0].state).toBe("paused"); expect((await api("POST", `/bridge/launch/machines/${id}/action`, { action: "resume" })).j.state).toBe("running"); expect((await api("POST", `/bridge/launch/machines/${id}/action`, { action: "reset" })).status).toBe(200); expect((await api("POST", `/bridge/launch/machines/${id}/action`, { action: "eject" })).status).toBe(400);
    expect((await api("DELETE", `/bridge/launch/machines/${id}`)).j).toEqual({ ok: true }); expect(pids()).toEqual([]); expect(fs.existsSync(dir)).toBe(false); await ws!.closed;
    expect((await api("GET", "/bridge/launch/files")).j.files).toMatchObject([{ id: f.j.id, size: 512, inUse: false }]);
  }, 60_000);

  it("the real qemu-img: a new disk works on every PC layout; backing, external-data and descriptor images are refused; a self-contained VMDK is not", async () => {
    const { api, put, dataDir, bridge } = await start(); const d = await api("POST", "/bridge/launch/disks", { name: "../my, disk", gb: 20 }); expect(d.j).toEqual({ id: expect.any(String), name: "my, disk.qcow2", size: expect.any(Number) }); expect(d.j.size).toBeLessThan(1_000_000); expect((await api("POST", "/bridge/launch/disks", { name: "x", gb: 4000 })).status).toBe(400);
    const cd = await put("cd.iso", Buffer.alloc(65_536)); const ids = { diskIds: [d.j.id], cdromId: cd.j.id };
    for (const o of [{ arch: "x86_64", machine: "pc", readOnly: true }, { arch: "x86_64", machine: "q35", network: true, boot: "disk", cpus: 2 }, ...(has("qemu-system-i386") ? [{ arch: "i386", network: true, usbTablet: false }] : [])]) {
      const r = await api("POST", "/bridge/launch/machines", { ...ids, memoryMb: 64, ...o }); expect(r.j, JSON.stringify(o)).toMatchObject({ machine: { state: "running" } }); expect((await api("POST", `/bridge/launch/machines/${r.j.machine.id}/action`, { action: "eject" })).j.ok).toBe(true);
      expect(bridge.launch.log(r.j.machine.id)).toMatch(/format=qcow2/); await api("DELETE", `/bridge/launch/machines/${r.j.machine.id}`);
    }
    const work = path.join(tmp, "img"); fs.mkdirSync(work); const img = (...a: string[]) => execFileSync("qemu-img", a, { cwd: work, stdio: "pipe" }); fs.writeFileSync(path.join(work, "secret"), Buffer.alloc(65_536, 7));
    img("create", "-f", "qcow2", "-b", "secret", "-F", "raw", "backing.qcow2"); img("create", "-f", "qcow2", "-o", "data_file=ext.raw", "data.qcow2", "1M"); img("create", "-f", "vmdk", "-o", "subformat=monolithicFlat", "flat.vmdk", "1M"); img("create", "-f", "vmdk", "ok.vmdk", "1M");
    const go = async (name: string) => { const f = await put(name, fs.readFileSync(path.join(work, name))); const r = await api("POST", "/bridge/launch/machines", { arch: "x86_64", memoryMb: 32, diskIds: [f.j.id] }); return { ...r, path: path.join(dataDir, "files", f.j.id, name) }; };
    for (const name of ["backing.qcow2", "data.qcow2", "flat.vmdk"]) expect(await go(name), name).toMatchObject({ status: 400, j: { error: expect.stringMatching(/another file/) } });
    const ok = await go("ok.vmdk"); expect(ok.j).toMatchObject({ machine: { state: "running" } });
    // the machine dies by itself: it is listed as ended, its log stays, its sockets go
    const log = bridge.launch.log(ok.j.machine.id); expect(log).toContain(ok.path); const dir = /unix:(\S+)\/vnc/.exec(log)![1]!; execFileSync("pkill", ["-9", "-f", dir]); await wait(() => bridge.launch.machines()[0]!.state === "exited" && !fs.existsSync(dir));
    expect((await api("POST", `/bridge/launch/machines/${ok.j.machine.id}/ticket`)).status).toBe(409); expect((await api("GET", `/bridge/launch/machines/${ok.j.machine.id}/log`)).status).toBe(200); expect((await api("DELETE", `/bridge/launch/machines/${ok.j.machine.id}`)).status).toBe(200);
    const err = await api("POST", "/bridge/launch/machines", { arch: "x86_64", memoryMb: 32, machine: "no-such-board", cdromId: cd.j.id }); expect(err).toMatchObject({ status: 502, j: { error: expect.stringMatching(/unsupported machine type/) } });
  }, 60_000);
});

describe("what programs in the page run on", () => {
  it("the Mac app's copy of the frame is the web app's file, sandboxed without a network and framed only by the app", async () => {
    execFileSync(process.execPath, [path.resolve(__dirname, "../../../scripts/launch-frame.mjs"), "--check"], { stdio: "pipe" });
    const { bridge } = await start(); const r = await fetch(`${bridge.url}/bridge/launch/frame`); const csp = r.headers.get("content-security-policy")!;
    expect(await r.text()).toBe(fs.readFileSync(path.resolve(__dirname, "../../../apps/web/public/launch-frame.html"), "utf8"));
    expect(csp.startsWith(LAUNCH_POLICY)).toBe(true); expect(csp).toMatch(/^sandbox allow-scripts/); expect(csp).not.toMatch(/allow-same-origin|https?:\/\/(?!launch\.invalid|tauri\.localhost)/); expect(csp).toMatch(/connect-src blob: data:;/); expect(csp).toMatch(/frame-ancestors tauri:\/\/localhost /);
  });
  it("the Windows engine proxy reads only its one pinned file, by range, and refuses a different one", async () => {
    const asked: string[] = []; const up = (total: number) => (async (u: string | URL, i?: RequestInit) => { asked.push(String(u)); const [a, b] = /(\d+)-(\d+)/.exec(new Headers(i?.headers).get("range") ?? "")!.slice(1).map(Number) as [number, number]; return new Response(new Uint8Array(b - a + 1).fill(7), { status: 206, headers: { "content-range": `bytes ${a}-${b}/${total}`, "content-length": String(b - a + 1) } }); }) as typeof fetch;
    const req = () => new Request("http://app/api/launch/boxedwine?url=https://evil.example/x", { headers: { range: "bytes=0-99" } });
    const ok = await boxedwineHandler(req(), { fetch: up(BOXEDWINE.size) }); expect(ok.status).toBe(206); expect((await ok.arrayBuffer()).byteLength).toBe(100); expect(asked).toEqual([BOXEDWINE.url]);
    expect((await boxedwineHandler(req(), { fetch: up(BOXEDWINE.size + 1) })).status).toBe(502);
    expect((await boxedwineHandler(new Request("http://app/x", { method: "POST" }), { fetch: up(BOXEDWINE.size) })).status).toBe(405);
  });
});
