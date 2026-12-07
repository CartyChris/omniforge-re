import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { detectContainerRuntimes } from "../src/bridge/machine";
import { startBridge, type Bridge } from "../src/bridge/server";
import { connectWs } from "./wsclient";

const TOKEN = "container-test-token-0123456789abcdef";
const ORIGIN = "tauri://localhost";
const dockerUp = (() => { try { return JSON.parse(execFileSync("docker", ["version", "--format", "json"], { encoding: "utf8", timeout: 8000, stdio: ["ignore", "pipe", "ignore"] })).Server != null; } catch { return false; } })();
const H = { authorization: `Bearer ${TOKEN}`, origin: ORIGIN, "content-type": "application/json", "x-omniforge-bridge": "1" };
let bridge: Bridge; let tmp: string;
beforeAll(async () => { tmp = fs.mkdtempSync(path.join(os.tmpdir(), "omni-ctr-")); bridge = await startBridge({ uiToken: TOKEN, jobsDir: path.join(tmp, "jobs") }); });
afterAll(async () => { await bridge.close(); fs.rmSync(tmp, { recursive: true, force: true }); });

const sseEvents = async (r: Response) => { const t = await r.text(); return t.split("\n\n").filter(Boolean).map((b) => ({ event: /^event: (.+)$/m.exec(b)?.[1], data: JSON.parse(/^data: (.+)$/m.exec(b)?.[1] ?? "null") })); };

describe("container runtime detection (honest states)", () => {
  it("no runtime installed → nothing active, install help offered", async () => {
    const st = await detectContainerRuntimes({ bins: { docker: null, podman: null, apple: null } });
    expect(st.active).toBeNull();
    expect(st.runtimes.find((r) => r.id === "docker")).toMatchObject({ installed: false, running: false });
    expect(st.install.map((i) => i.label).join(" ")).toMatch(/OrbStack.*Docker Desktop.*Colima.*Podman/);
  });
  it("docker CLI present but no engine answering → installed, not running, with a reason", async () => {
    const fake = path.join(tmp, "docker"); fs.writeFileSync(fake, "#!/bin/sh\necho 'failed to connect to the docker API at unix:///var/run/docker.sock' >&2\nexit 1\n", { mode: 0o755 });
    const st = await detectContainerRuntimes({ bins: { docker: fake, podman: null, apple: null } });
    expect(st.active).toBeNull();
    expect(st.runtimes[0]).toMatchObject({ id: "docker", installed: true, running: false, detail: expect.stringMatching(/no engine is answering/) });
  });
  it("start is refused clearly when no runtime is usable", async () => {
    const b = await startBridge({ uiToken: TOKEN, jobsDir: path.join(tmp, "jobs2"), containerBins: { docker: null, podman: null, apple: null } });
    const r = await fetch(b.url + "/bridge/containers/start", { method: "POST", headers: H, body: JSON.stringify({ preset: "alpine" }) });
    expect(r.status).toBe(400); expect((await r.json()).error).toMatch(/No container runtime is installed/);
    expect((await (await fetch(b.url + "/bridge/containers", { headers: H })).json()).active).toBeNull();
    await b.close();
  });
});

describe.runIf(dockerUp)("real Docker: disposable container with the folder at /work, network off, limits, PTY shell", () => {
  it("starts alpine with --network none, reads/writes /work through a WebSocket terminal, then stops it", async () => {
    const proj = fs.mkdtempSync(path.join(os.tmpdir(), "omni-proj-")); fs.writeFileSync(path.join(proj, "marker.txt"), "from-the-host\n");
    const root = await (await fetch(bridge.url + "/bridge/roots", { method: "POST", headers: H, body: JSON.stringify({ path: proj, writable: true }) })).json();
    const st = await (await fetch(bridge.url + "/bridge/containers", { headers: H })).json();
    expect(st.active).toMatchObject({ id: "docker", running: true });
    const imgs = await (await fetch(bridge.url + "/bridge/containers/images", { headers: H })).json();
    expect(imgs.images.length).toBeGreaterThan(0);
    const ev = await sseEvents(await fetch(bridge.url + "/bridge/containers/start", { method: "POST", headers: H, body: JSON.stringify({ preset: "alpine", root: root.id, network: false, cpus: 1, memoryMb: 256 }) }));
    const started = ev.find((e) => e.event === "started")?.data; expect(started, JSON.stringify(ev)).toBeTruthy();
    const inspect = JSON.parse(execFileSync("docker", ["inspect", started.id], { encoding: "utf8" }))[0];
    expect(inspect.HostConfig.NetworkMode).toBe("none"); expect(inspect.HostConfig.NanoCpus).toBe(1e9); expect(inspect.HostConfig.Memory).toBe(256 * 1024 * 1024);
    expect(inspect.Config.Labels["dev.omniforge.sandbox"]).toBe("1");
    const s = await (await fetch(bridge.url + "/bridge/term/sessions", { method: "POST", headers: H, body: JSON.stringify({ container: { id: started.id }, cols: 100, rows: 30 }) })).json();
    expect(s.session.kind).toBe("container");
    const { ws } = await connectWs(bridge.port, `/bridge/term/ws?ticket=${s.ticket}`, { origin: ORIGIN });
    ws!.sendJson({ type: "input", data: "cat /work/marker.txt; echo made-inside > /work/inside.txt; wget -q -T 3 -O- http://example.com >/dev/null 2>&1 || echo NO-NET; echo $((6*7))\n" });
    await ws!.waitFor(/from-the-host[\s\S]*NO-NET[\s\S]*[\r\n]42\r?\n/, 20_000);
    expect(fs.readFileSync(path.join(proj, "inside.txt"), "utf8")).toBe("made-inside\n");
    ws!.sendJson({ type: "input", data: "exit\n" }); await ws!.closed;
    expect((await (await fetch(bridge.url + `/bridge/containers/${started.id}/stop`, { method: "POST", headers: H, body: "{}" })).json()).ok).toBe(true);
    expect(execFileSync("docker", ["ps", "-q", "--filter", `id=${started.id}`], { encoding: "utf8" }).trim()).toBe("");
    fs.rmSync(proj, { recursive: true, force: true });
  }, 180_000);
  it("a read-only folder is not mounted read-write", async () => {
    const proj = fs.mkdtempSync(path.join(os.tmpdir(), "omni-ro-"));
    const root = await (await fetch(bridge.url + "/bridge/roots", { method: "POST", headers: H, body: JSON.stringify({ path: proj }) })).json();
    const r = await fetch(bridge.url + "/bridge/containers/start", { method: "POST", headers: H, body: JSON.stringify({ preset: "alpine", root: root.id }) });
    expect(r.status).toBe(403);
    fs.rmSync(proj, { recursive: true, force: true });
  });
});
