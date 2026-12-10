import { execFile } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  hostScan, LINUX_DRM_EDID_COMMAND, LINUX_SYSFS_USB_COMMAND, LINUX_V4L_COMMAND, MAC_SP_COMMAND, parseDrmEdidLines, parseKeyValueLines, WIN_PNP_COMMAND,
  type HostExec,
} from "../src/index.js";

const FX = path.join(__dirname, "fixtures/devices/inventory");
const fx = (f: string) => fs.readFileSync(path.join(FX, f), "utf8");
const EDID_TV = path.join(__dirname, "fixtures/devices/edid/tv-lg-gsm0001-1e5a343a6beb.bin");

/** Fake exec: the first rule whose test matches answers; anything else is "command not found". */
const fake = (rules: [RegExp, Partial<{ stdout: string; stderr: string; code: number }>][], seen: string[] = []): HostExec => async (cmd) => {
  seen.push(cmd);
  for (const [re, r] of rules) if (re.test(cmd)) return { stdout: r.stdout ?? "", stderr: r.stderr ?? "", code: r.code ?? 0 };
  return { stdout: "", stderr: "not found", code: 127 };
};

/** Run the real command with sh, with /sys/ pointed at a fixture tree. */
const shellAt = (root: string): HostExec => (cmd, timeout) => new Promise((resolve) => {
  execFile("/bin/sh", ["-c", cmd.replaceAll("/sys/", `${root}/sys/`)], { timeout, env: { ...process.env, PATH: "/usr/bin:/bin" } }, (err, stdout, stderr) =>
    resolve({ stdout: String(stdout), stderr: String(stderr), code: err ? (typeof (err as NodeJS.ErrnoException & { code?: unknown }).code === "number" ? (err as unknown as { code: number }).code : 1) : 0 }));
});

describe("hostScan: Linux, real shell commands against a fixture /sys", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "of-hostscan-"));
  const sysfs = JSON.parse(fx("sysfs-usb.json")) as Record<string, string>;
  for (const [k, v] of Object.entries(sysfs)) { const p = path.join(root, "sys/bus/usb/devices", k); fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, v); }
  const drm = path.join(root, "sys/class/drm");
  fs.mkdirSync(path.join(drm, "card0-HDMI-A-1"), { recursive: true }); fs.writeFileSync(path.join(drm, "card0-HDMI-A-1/status"), "connected\n"); fs.copyFileSync(EDID_TV, path.join(drm, "card0-HDMI-A-1/edid"));
  fs.mkdirSync(path.join(drm, "card0-DP-1"), { recursive: true }); fs.writeFileSync(path.join(drm, "card0-DP-1/status"), "disconnected\n"); fs.copyFileSync(EDID_TV, path.join(drm, "card0-DP-1/edid")); // stale EDID on an unplugged port must not count
  for (const [n, name] of [["video0", "HD Pro Webcam C920"], ["video1", "HD Pro Webcam C920"], ["video2", "USB3.0 Video: USB3.0 Video"]]) { fs.mkdirSync(path.join(root, "sys/class/video4linux", n!), { recursive: true }); fs.writeFileSync(path.join(root, "sys/class/video4linux", n!, "name"), `${name}\n`); }

  it("the sysfs dump round-trips through parseKeyValueLines to the same parse as the engine's file reads", async () => {
    const x = await shellAt(root)(LINUX_SYSFS_USB_COMMAND, 10_000);
    expect(x.code).toBe(0);
    const kv = parseKeyValueLines(x.stdout);
    for (const [k, v] of Object.entries(sysfs)) expect(kv[k], k).toBe(v.replace(/\n/g, ""));
  });
  it("EDID over od: only connected outputs, bytes identical to the file", async () => {
    const x = await shellAt(root)(LINUX_DRM_EDID_COMMAND, 10_000);
    const e = parseDrmEdidLines(x.stdout);
    expect(e.map((y) => y.connector)).toEqual(["HDMI-A-1"]);
    expect(Buffer.from(e[0]!.bytes).equals(fs.readFileSync(EDID_TV))).toBe(true);
  });
  it("full scan: phone, dev board and drive from sysfs, the LG TV from EDID, webcams; missing tools reported with install commands", async () => {
    const r = await hostScan({ platform: "linux", exec: shellAt(root) });
    const by = (id: string) => r.sources.find((s) => s.id === id)!;
    expect(r.sources.map((s) => s.id)).toEqual(["usb", "displays", "cameras", "bluetooth", "thunderbolt", "storage", "android", "ios", "ptp"]);
    expect(by("usb")).toMatchObject({ ok: true, count: 3 });
    expect(r.devices.filter((d) => d.via.includes("sysfs")).map((d) => d.kind).sort()).toEqual(["dev-board", "phone", "storage"]);
    const tv = r.devices.find((d) => d.via.includes("drm"))!;
    expect(tv).toMatchObject({ kind: "tv", vendor: expect.stringMatching(/LG/i) });
    expect(by("cameras").count).toBe(2);
    expect(r.devices.filter((d) => d.via.includes("v4l2")).map((d) => d.kind)).toEqual(["webcam", "capture"]);
    // the test PATH has no adb/gphoto2/idevice_id: each one says so and how to install it
    for (const [id, cmd] of [["android", "adb"], ["ptp", "gphoto2"], ["ios", "idevice_id"]] as const) {
      if (fs.existsSync(`/usr/bin/${cmd}`)) continue;
      expect(by(id)).toMatchObject({ ok: false, note: `${cmd} is not installed`, install: expect.stringContaining("apt install") });
    }
    expect(by("thunderbolt")).toMatchObject({ ok: false, note: "macOS only" });
    // commands are recorded without the PATH preamble, so they read as what was run
    expect(by("android").commands).toEqual(["adb devices -l"]);
  });
  it("an unreadable /sys is an honest note, not an empty success", async () => {
    const r = await hostScan({ platform: "linux", exec: shellAt(path.join(root, "nope")), sources: ["usb"] });
    expect(r.sources[0]).toMatchObject({ id: "usb", ok: false, count: 0 });
    // the user sees what is wrong, never the script's private exit code
    expect(r.sources[0]!.note).toBe("/sys/bus/usb/devices is not readable here (container or VM without USB?)");
  });
});

describe("hostScan: macOS (recorded tool output)", () => {
  it("merges ioreg + system_profiler; one system_profiler run shared by every source; adb + gphoto2 parsed", async () => {
    const seen: string[] = [];
    const exec = fake([
      [/^ioreg -a -r -c IOUSBHostDevice/, { stdout: fx("ioreg-usb.plist") }],
      [/^system_profiler /, { stdout: JSON.stringify({ ...JSON.parse(fx("spusb-host-macos26.json")), ...JSON.parse(fx("spdisplays.json")), ...JSON.parse(fx("spcamera.json")), ...JSON.parse(fx("spbluetooth.json")), ...JSON.parse(fx("spthunderbolt.json")) }) }],
      [/^ioreg -lw0/, { stdout: "" }],
      [/adb devices -l$/, { stdout: fx("adb-devices.txt") }],
      [/fastboot devices$/, { stdout: "" }],
      [/gphoto2 --auto-detect$/, { stdout: fx("gphoto2-autodetect.txt") }],
    ], seen);
    const r = await hostScan({ platform: "darwin", exec });
    expect(seen.filter((c) => c === MAC_SP_COMMAND)).toHaveLength(1);
    const by = (id: string) => r.sources.find((s) => s.id === id)!;
    expect(by("usb").ok).toBe(true);
    expect(by("usb").count).toBeGreaterThan(0);
    expect(by("android").count).toBe(6);
    expect(by("ptp").count).toBe(3);
    expect(by("ios")).toMatchObject({ ok: false, note: "idevice_id is not installed", install: "brew install libimobiledevice" });
    expect(r.devices.some((d) => d.kind === "dock")).toBe(true);
    // every PATH-extended command still runs the tool only if it exists
    for (const c of seen.filter((x) => x.includes("adb devices"))) expect(c).toMatch(/command -v adb >\/dev\/null 2>&1 \|\| exit 127; adb devices -l$/);
    expect(seen.every((c) => !/\b(rm|mv|dd|kill|>\s*\/)\b/.test(c.replace(/2>&1|>\/dev\/null|2>\/dev\/null/g, "")))).toBe(true);
  });
});

describe("hostScan: Windows (constructed Get-PnpDevice output)", () => {
  it("one PowerShell run feeds USB and displays; cmd.exe 9009 = adb not installed", async () => {
    const seen: string[] = [];
    const exec = fake([[/Get-PnpDevice/, { stdout: fx("win-pnp.json") }], [/adb devices -l$/, { stderr: "", code: 9009 }]], seen);
    const r = await hostScan({ platform: "win32", exec });
    expect(seen.filter((c) => c === WIN_PNP_COMMAND)).toHaveLength(1);
    const by = (id: string) => r.sources.find((s) => s.id === id)!;
    expect(by("usb").count).toBe(6);
    expect(by("displays").count).toBe(2);
    expect(r.devices.find((d) => d.kind === "tv")?.vendorId).toBeUndefined();
    expect(by("android")).toMatchObject({ ok: false, note: "adb is not installed", install: "winget install Google.PlatformTools" });
    expect(seen.find((c) => c.includes("adb"))).toMatch(/^set "PATH=%PATH%;%LOCALAPPDATA%\\Android\\Sdk\\platform-tools" && adb devices -l$/);
  });
  it("cmd.exe's 'is not recognized' text alone also means not installed", async () => {
    const r = await hostScan({ platform: "win32", exec: fake([[/adb/, { stderr: "'adb' is not recognized as an internal or external command,", code: 1 }]]), sources: ["android"] });
    expect(r.sources[0]).toMatchObject({ ok: false, note: "adb is not installed" });
  });
  it("PowerShell blocked → usb says so", async () => {
    const r = await hostScan({ platform: "win32", exec: fake([]), sources: ["usb"] });
    expect(r.sources[0]).toMatchObject({ ok: false, note: expect.stringMatching(/PowerShell/) });
  });
});

describe("helpers", () => {
  it("parseDrmEdidLines rejects odd/short hex; parseKeyValueLines keeps '=' in values", () => {
    expect(parseDrmEdidLines("card0-HDMI-A-1 abc\ncard1-DP-2 00ff")).toEqual([]);
    expect(parseKeyValueLines("a/b=x=y\nnoeq\n=v")).toEqual({ "a/b": "x=y" });
  });
  it("an exec that throws marks the source failed, and the rest still run", async () => {
    const exec: HostExec = async (c) => { if (c.startsWith("ioreg -a")) throw new Error("ENOTSUP: not installed as app"); return { stdout: "", stderr: "", code: 0 }; };
    const r = await hostScan({ platform: "darwin", exec, sources: ["usb", "thunderbolt"] });
    expect(r.sources.map((s) => s.id)).toEqual(["usb", "thunderbolt"]);
    expect(r.sources[0]!.note).toMatch(/ENOTSUP/);
  });
});
