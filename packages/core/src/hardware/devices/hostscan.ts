/**
 * Scan this computer's connected hardware through a shell: the caller supplies `exec(command)` and this module chooses
 * read-only commands per platform, then hands their output to the tested parsers in inventory.ts / edid.ts.
 *
 * It exists for hosts that can run commands but cannot load Node modules — the Claude artifact installed as a desktop
 * app (`desktop.childProcess.exec`) — so it uses shell text only: no file APIs, no network. Every command only lists or
 * reads; nothing writes, claims a device or changes a setting. A missing tool is reported with its install command.
 */
import { edidToDevice, findEdidsInText, parseEdid } from "./edid.js";
import {
  ideviceToDevice, mergeDevices, mergeUsbRecords, parseAdbDevices, parseFastbootDevices, parseGphotoAutoDetect, parseIdeviceIds,
  parseIdeviceInfo, parseIoregUsb, parseLsblk, parseSpBluetooth, parseSpCameras, parseSpDisplays, parseSpThunderbolt, parseSpUsb,
  parseSysfsUsb, parseV4l2, parseWinPnp, usbRecordToDevice, WIN_PNP_COMMAND,
} from "./inventory.js";
import type { SensedDevice } from "./types.js";

export interface HostExecResult { stdout: string; stderr: string; code: number | null }
/** Run one shell command (sh on macOS/Linux, cmd.exe on Windows) and resolve with its output; reject only if it could not start. */
export type HostExec = (command: string, timeoutMs: number) => Promise<HostExecResult>;

export const HOST_SOURCES = ["usb", "displays", "cameras", "bluetooth", "thunderbolt", "storage", "android", "ios", "ptp"] as const;
export type HostSourceId = (typeof HOST_SOURCES)[number];
export interface HostSourceResult { id: HostSourceId; label: string; ok: boolean; count: number; ms: number; note?: string; install?: string; commands: string[] }
export interface HostScan { at: number; platform: string; devices: SensedDevice[]; sources: HostSourceResult[] }

export const HOST_SOURCE_LABEL: Record<HostSourceId, string> = {
  usb: "USB & USB-C devices", displays: "Displays & TVs (EDID)", cameras: "Cameras & capture cards", bluetooth: "Bluetooth", thunderbolt: "Thunderbolt / USB4",
  storage: "Removable drives", android: "Android phones (adb / fastboot)", ios: "iPhone & iPad (libimobiledevice)", ptp: "Still cameras over PTP (gphoto2)",
};

const INSTALL: Record<string, Partial<Record<string, string>>> = {
  adb: { darwin: "brew install --cask android-platform-tools", linux: "sudo apt install adb fastboot", win32: "winget install Google.PlatformTools" },
  idevice_id: { darwin: "brew install libimobiledevice", linux: "sudo apt install libimobiledevice-utils" },
  gphoto2: { darwin: "brew install gphoto2", linux: "sudo apt install gphoto2" },
  lsblk: { linux: "sudo apt install util-linux" },
  bluetoothctl: { linux: "sudo apt install bluez" },
};

/** Apps started from the Dock or a desktop launcher get a short PATH; add the usual Homebrew / Android SDK places. */
const POSIX_PATH = 'PATH="$PATH:/opt/homebrew/bin:/usr/local/bin:/usr/sbin:/sbin:$HOME/Library/Android/sdk/platform-tools:$HOME/Android/Sdk/platform-tools"';
const WIN_PATH = 'set "PATH=%PATH%;%LOCALAPPDATA%\\Android\\Sdk\\platform-tools" &&';
/** `sh` exits 127 for a missing command; cmd.exe exits 9009. */
const MISSING = 127;
const tool = (platform: string, name: string, args: string) =>
  platform === "win32" ? `${WIN_PATH} ${name} ${args}` : `${POSIX_PATH}; command -v ${name} >/dev/null 2>&1 || exit ${MISSING}; ${name} ${args}`;
const missing = (x: HostExecResult) => x.code === MISSING || x.code === 9009 || /is not recognized as an internal or external command/i.test(x.stderr);

const SYSFS_ATTRS = "idVendor idProduct manufacturer product serial bDeviceClass bDeviceSubClass bDeviceProtocol speed version bMaxPower bInterfaceClass bInterfaceSubClass bInterfaceProtocol interface";
/** One "<entry>/<attr>=<value>" line per readable attribute of /sys/bus/usb/devices (values are single-line in sysfs). */
export const LINUX_SYSFS_USB_COMMAND = `cd /sys/bus/usb/devices 2>/dev/null || exit 3; for e in *; do for a in ${SYSFS_ATTRS}; do [ -f "$e/$a" ] && [ -r "$e/$a" ] && printf '%s/%s=%s\\n' "$e" "$a" "$(head -c 256 "$e/$a" | tr -d '\\n')"; done; done; exit 0`;
/** "<connector> <hex edid>" per connected DRM output. */
export const LINUX_DRM_EDID_COMMAND = `for c in /sys/class/drm/card*-*; do [ "$(cat "$c/status" 2>/dev/null)" = connected ] || continue; [ -s "$c/edid" ] || continue; printf '%s ' "\${c##*/}"; od -An -v -tx1 "$c/edid" | tr -d ' \\n'; echo; done; exit 0`;
export const LINUX_V4L_COMMAND = `for v in /sys/class/video4linux/*; do [ -r "$v/name" ] && printf '%s=%s\\n' "\${v##*/}" "$(head -c 200 "$v/name" | tr -d '\\n')"; done; exit 0`;
export const MAC_SP_COMMAND = "system_profiler -json -detailLevel mini SPUSBDataType SPUSBHostDataType SPDisplaysDataType SPCameraDataType SPBluetoothDataType SPThunderboltDataType";

/** "<key>=<value>" lines → map (first "=" splits; later ones stay in the value). */
export function parseKeyValueLines(text: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const l of text.split(/\r?\n/)) { const i = l.indexOf("="); if (i > 0) out[l.slice(0, i)] = l.slice(i + 1); }
  return out;
}
/** Output of LINUX_DRM_EDID_COMMAND → [{ connector, bytes }]. Lines that are not even-length hex are skipped. */
export function parseDrmEdidLines(text: string): { connector: string; bytes: Uint8Array }[] {
  const out: { connector: string; bytes: Uint8Array }[] = [];
  for (const l of text.split(/\r?\n/)) {
    const m = l.trim().match(/^(\S+)\s+([0-9a-f]+)$/i); if (!m || m[2]!.length % 2 || m[2]!.length < 256) continue;
    const hex = m[2]!; const bytes = new Uint8Array(hex.length / 2);
    for (let i = 0; i < bytes.length; i++) bytes[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
    out.push({ connector: m[1]!.replace(/^card\d+-/, ""), bytes });
  }
  return out;
}

export async function hostScan(o: { platform: string; exec: HostExec; sources?: readonly string[]; now?: () => number }): Promise<HostScan> {
  const { platform, exec } = o;
  const now = o.now ?? Date.now;
  const want = new Set((o.sources?.length ? o.sources : HOST_SOURCES).filter((s): s is HostSourceId => (HOST_SOURCES as readonly string[]).includes(s)));
  const mac = platform === "darwin", linux = platform === "linux", win = platform === "win32";
  const results: HostSourceResult[] = []; const found: SensedDevice[][] = [];

  /** Run a command for a source: records it; a missing tool → honest note + install command, and null. */
  const run = async (r: HostSourceResult, command: string, timeoutMs: number, toolName?: string): Promise<HostExecResult | null> => {
    r.commands.push(command.replace(/^PATH="[^"]*"; command -v \S+ >\/dev\/null 2>&1 \|\| exit 127; /, "").replace(/^set "PATH=[^"]*" && /, ""));
    let x: HostExecResult;
    try { x = await exec(command, timeoutMs); } catch (e) { r.ok = false; r.note = String((e as Error)?.message ?? e).slice(0, 300); return null; }
    if (toolName && missing(x)) { r.ok = false; r.note = `${toolName} is not installed`; const i = INSTALL[toolName]?.[platform]; if (i) r.install = i; return null; }
    if (x.code !== 0 && !x.stdout.trim()) { r.ok = false; r.note = (x.stderr.trim().split(/\r?\n/).pop() || `exit ${x.code}`).slice(0, 300); return null; }
    return x;
  };
  const source = async (id: HostSourceId, fn: (r: HostSourceResult) => Promise<SensedDevice[]>) => {
    if (!want.has(id)) return;
    const r: HostSourceResult = { id, label: HOST_SOURCE_LABEL[id], ok: true, count: 0, ms: 0, commands: [] };
    const t = now();
    try { const d = await fn(r); r.count = d.length; found.push(d); } catch (e) { r.ok = false; r.note = String((e as Error)?.message ?? e).slice(0, 300); }
    r.ms = now() - t; results.push(r);
  };
  const unsupported = (r: HostSourceResult) => { r.ok = false; r.note = `not supported on ${platform} yet`; return [] as SensedDevice[]; };

  // shared, slow-to-start reports: run once, used by several sources
  let sp: Promise<string> | null = null;
  const spJson = (r: HostSourceResult) => { r.commands.push(MAC_SP_COMMAND); sp ??= exec(MAC_SP_COMMAND, 45_000).then((x) => x.stdout || "{}", () => "{}"); return sp; };
  let pnp: Promise<ReturnType<typeof parseWinPnp> | null> | null = null;
  const winPnp = (r: HostSourceResult) => { r.commands.push(WIN_PNP_COMMAND); pnp ??= exec(WIN_PNP_COMMAND, 45_000).then((x) => (x.stdout.trim() ? parseWinPnp(x.stdout) : null), () => null); return pnp; };

  await Promise.all([
    source("usb", async (r) => {
      if (mac) {
        const io = await run(r, "ioreg -a -r -c IOUSBHostDevice -l", 20_000);
        const recs = mergeUsbRecords(io ? parseIoregUsb(io.stdout) : [], parseSpUsb(await spJson(r)));
        if (recs.length) { r.ok = true; r.note = undefined; }
        return recs.map(usbRecordToDevice);
      }
      if (linux) {
        const x = await run(r, LINUX_SYSFS_USB_COMMAND, 15_000);
        const files = x ? parseKeyValueLines(x.stdout) : {};
        // exit 3 is LINUX_SYSFS_USB_COMMAND's own "no /sys/bus/usb/devices": say that, not the code; keep any other real error
        if (!Object.keys(files).length) { r.ok = false; if (!r.note || r.note === "exit 3") r.note = "/sys/bus/usb/devices is not readable here (container or VM without USB?)"; }
        return parseSysfsUsb(files).map(usbRecordToDevice);
      }
      if (win) {
        const p = await winPnp(r);
        if (!p) { r.ok = false; r.note = "Get-PnpDevice gave no output (PowerShell blocked?)"; return []; }
        return p.usb.map(usbRecordToDevice);
      }
      return unsupported(r);
    }),
    source("displays", async (r) => {
      if (mac) {
        const out = [...parseSpDisplays(await spJson(r))];
        const io = await run(r, "ioreg -lw0 -r -c IODisplayConnect; ioreg -lw0 -r -c IOMobileFramebufferShim", 20_000);
        for (const b of findEdidsInText(io?.stdout ?? "")) { try { out.push(edidToDevice(parseEdid(b), { via: "ioreg" })); } catch { /* malformed block: skip it */ } }
        r.ok = true; r.note = out.length ? undefined : "no display reported";
        return out;
      }
      if (linux) {
        const x = await run(r, LINUX_DRM_EDID_COMMAND, 10_000);
        const out: SensedDevice[] = [];
        for (const e of parseDrmEdidLines(x?.stdout ?? "")) { try { out.push(edidToDevice(parseEdid(e.bytes), { via: "drm", connector: e.connector })); } catch { /* skip */ } }
        return out;
      }
      if (win) { const p = await winPnp(r); return p?.displays ?? []; }
      return unsupported(r);
    }),
    source("cameras", async (r) => {
      if (mac) return parseSpCameras(await spJson(r));
      if (linux) { const x = await run(r, LINUX_V4L_COMMAND, 8000); return parseV4l2(parseKeyValueLines(x?.stdout ?? "")); }
      if (win) { r.note = "webcams and cameras are listed with their USB device"; return []; }
      return unsupported(r);
    }),
    source("bluetooth", async (r) => {
      if (mac) return parseSpBluetooth(await spJson(r));
      if (linux) {
        const x = await run(r, tool(platform, "bluetoothctl", "devices Connected"), 8000, "bluetoothctl");
        return (x?.stdout ?? "").split(/\r?\n/).map((l) => l.match(/^Device\s+([0-9A-F:]{17})\s+(.+)$/i)).filter((m): m is RegExpMatchArray => !!m)
          .map(([, addr, name]) => ({ id: `bt:${addr}`, name: name!.trim(), kind: "bluetooth" as const, transport: "bluetooth" as const, via: ["bluetoothctl"], details: { State: "connected", Address: addr! } }));
      }
      return unsupported(r);
    }),
    source("thunderbolt", async (r) => { if (mac) return parseSpThunderbolt(await spJson(r)); r.ok = false; r.note = "macOS only"; return []; }),
    source("storage", async (r) => {
      if (linux) { const x = await run(r, tool(platform, "lsblk", "-J -o NAME,TRAN,VENDOR,MODEL,SIZE,RM,MOUNTPOINTS,LABEL"), 8000, "lsblk"); return x ? parseLsblk(x.stdout) : []; }
      if (mac || win) { r.note = "drives on USB are listed with their USB device"; return []; }
      return unsupported(r);
    }),
    source("android", async (r) => {
      const a = await run(r, tool(platform, "adb", "devices -l"), 12_000, "adb");
      const out = a ? parseAdbDevices(a.stdout) : [];
      if (a) { const f = await run({ ...r, commands: r.commands }, tool(platform, "fastboot", "devices"), 6000, "fastboot"); if (f) out.push(...parseFastbootDevices(f.stdout)); }
      return out;
    }),
    source("ios", async (r) => {
      if (win) { r.note = "use iTunes / Apple Devices on Windows; libimobiledevice is not set up here"; r.ok = false; return []; }
      const ids = await run(r, tool(platform, "idevice_id", "-l"), 8000, "idevice_id");
      if (!ids) return [];
      const out: SensedDevice[] = [];
      for (const id of parseIdeviceIds(ids.stdout).slice(0, 8)) {
        // the UDID regex in parseIdeviceIds admits only hex and "-": safe to put on a command line
        const x = await run({ ...r, commands: r.commands }, tool(platform, "ideviceinfo", `-s -u ${id.udid}${id.connection === "network" ? " -n" : ""}`), 8000, "ideviceinfo");
        out.push(ideviceToDevice(id, x ? parseIdeviceInfo(x.stdout) : {}));
      }
      return out;
    }),
    source("ptp", async (r) => {
      if (win) { r.note = "cameras in PTP/MTP mode are listed with their USB device (Windows Portable Devices)"; return []; }
      const x = await run(r, tool(platform, "gphoto2", "--auto-detect"), 15_000, "gphoto2");
      if (x && mac && /could not claim|ptpcamera/i.test(x.stderr)) r.note = "macOS's own camera service holds the camera; quit Image Capture/Photos and scan again";
      return x ? parseGphotoAutoDetect(x.stdout) : [];
    }),
  ]);

  results.sort((a, b) => HOST_SOURCES.indexOf(a.id) - HOST_SOURCES.indexOf(b.id));
  return { at: now(), platform, devices: mergeDevices(...found), sources: results };
}
