/**
 * Connected-hardware sensing for the desktop engine. Read-only: every command here only LISTS or IDENTIFIES devices
 * (no pushes, no shells on phones, no camera captures, no writes). Parsing lives in @omniforge/core (hardware/devices).
 *
 *  - USB / USB-C: macOS `ioreg` (all releases, with interfaces) + `system_profiler SPUSBDataType SPUSBHostDataType`
 *    (the old name answers an empty list on macOS 26); Linux /sys/bus/usb/devices.
 *  - Displays & TVs: system_profiler SPDisplaysDataType + EDID from ioreg; Linux /sys/class/drm/<connector>/edid.
 *  - Cameras: SPCameraDataType / video4linux; still cameras over PTP via gphoto2 --auto-detect.
 *  - Phones: adb devices -l, fastboot devices, idevice_id + ideviceinfo -s (simple mode: no pairing).
 *  - Bluetooth (macOS), Thunderbolt/USB4 docks (macOS), removable drives (lsblk).
 *  - Network media devices (smart TVs, Chromecast, AirPlay, Roku, printers): SSDP + mDNS for a few seconds, and UPnP
 *    descriptions fetched ONLY from the private-range address that answered.
 */
import dgram from "node:dgram";
import fs from "node:fs";
import path from "node:path";
import {
  decodeDnsMessage, edidToDevice, encodeDnsQuery, findEdidsInText, ideviceToDevice, MDNS_SERVICES, mdnsToDevices, mergeDevices, mergeUsbRecords, parseAdbDevices, parseEdid,
  parseFastbootDevices, parseGphotoAutoDetect, parseIdeviceIds, parseIdeviceInfo, parseIoregUsb, parseLsblk, parseSpBluetooth, parseSpCameras, parseSpDisplays, parseSpThunderbolt,
  parseSpUsb, parseSsdpMessage, parseSysfsUsb, parseUpnpDescription, parseV4l2, safeDescriptionUrl, SSDP_ADDR, SSDP_PORT, SSDP_TARGETS, ssdpSearchRequest, upnpToDevice,
  usbRecordToDevice, type DnsMessage, type SensedDevice,
} from "@omniforge/core";
import { exec, which } from "./detect.js";

export const DEVICE_SOURCES = ["usb", "displays", "cameras", "bluetooth", "thunderbolt", "storage", "android", "ios", "ptp"] as const;
export type DeviceSourceId = (typeof DEVICE_SOURCES)[number];
export interface DeviceSourceResult { id: string; label: string; ok: boolean; count: number; ms: number; note?: string; install?: string; commands: string[] }
export interface DeviceScan { at: number; platform: NodeJS.Platform; devices: SensedDevice[]; sources: DeviceSourceResult[] }

export interface ScanOptions {
  sources?: string[];
  /** tests only: replace the root used for /sys reads, and the binaries used for each tool (null = not installed) */
  sysRoot?: string; bins?: Partial<Record<string, string | null>>; platform?: NodeJS.Platform;
}

const INSTALL: Record<string, { darwin: string; linux: string }> = {
  adb: { darwin: "brew install --cask android-platform-tools", linux: "sudo apt install adb fastboot" },
  idevice_id: { darwin: "brew install libimobiledevice", linux: "sudo apt install libimobiledevice-utils" },
  gphoto2: { darwin: "brew install gphoto2", linux: "sudo apt install gphoto2" },
};
const LABEL: Record<DeviceSourceId, string> = { usb: "USB & USB-C devices", displays: "Displays & TVs (EDID)", cameras: "Cameras & capture cards", bluetooth: "Bluetooth", thunderbolt: "Thunderbolt / USB4", storage: "Removable drives", android: "Android phones (adb / fastboot)", ios: "iPhone & iPad (libimobiledevice)", ptp: "Still cameras over PTP (gphoto2)" };

const MAX_FILE = 64 * 1024;
const readSmall = (p: string): string | undefined => { try { const st = fs.statSync(p); if (!st.isFile() || st.size > MAX_FILE) return undefined; return fs.readFileSync(p, "utf8"); } catch { return undefined; } };
const readBytes = (p: string): Uint8Array | undefined => { try { const b = fs.readFileSync(p); return b.length ? new Uint8Array(b) : undefined; } catch { return undefined; } };
const listDir = (p: string): string[] => { try { return fs.readdirSync(p); } catch { return []; } };

export async function scanDevices(o: ScanOptions = {}): Promise<DeviceScan> {
  const platform = o.platform ?? process.platform;
  const sys = (p: string) => path.join(o.sysRoot ?? "/", p);
  const bin = (cmd: string): string | null => (o.bins && cmd in o.bins ? o.bins[cmd] ?? null : which(cmd));
  const want = new Set((o.sources?.length ? o.sources : DEVICE_SOURCES).filter((s): s is DeviceSourceId => (DEVICE_SOURCES as readonly string[]).includes(s)));
  const results: DeviceSourceResult[] = [];
  const found: SensedDevice[][] = [];

  const run = async (id: DeviceSourceId, fn: (r: DeviceSourceResult) => Promise<SensedDevice[]>) => {
    if (!want.has(id)) return;
    const r: DeviceSourceResult = { id, label: LABEL[id], ok: true, count: 0, ms: 0, commands: [] };
    const t = Date.now();
    try { const d = await fn(r); r.count = d.length; found.push(d); } catch (e) { r.ok = false; r.note = (e as Error).message.slice(0, 300); }
    r.ms = Date.now() - t; results.push(r);
  };
  /** Run a tool; record it; honest "not installed" with the install command. */
  const tool = async (r: DeviceSourceResult, cmd: string, args: string[], timeoutMs = 15_000) => {
    const p = bin(cmd);
    r.commands.push([cmd, ...args].join(" "));
    if (!p) { r.ok = false; r.note = `${cmd} is not installed`; const i = INSTALL[cmd]; if (i) r.install = platform === "darwin" ? i.darwin : i.linux; return null; }
    const x = await exec(p, args, { timeoutMs });
    if (x.code !== 0 && !x.stdout.trim()) { r.ok = false; r.note = (x.stderr.trim().split("\n").pop() ?? `exit ${x.code}`).slice(0, 300); return null; }
    return x;
  };
  const mac = platform === "darwin";
  // one system_profiler call for every data type we need (it is slow to start)
  let sp: Promise<string> | null = null;
  const spJson = (r: DeviceSourceResult) => {
    r.commands.push("system_profiler -json …");
    sp ??= (async () => { const p = bin("system_profiler"); if (!p) return "{}"; const x = await exec(p, ["-json", "-detailLevel", "mini", "SPUSBDataType", "SPUSBHostDataType", "SPDisplaysDataType", "SPCameraDataType", "SPBluetoothDataType", "SPThunderboltDataType"], { timeoutMs: 30_000 }); return x.stdout || "{}"; })();
    return sp;
  };

  await Promise.all([
    run("usb", async (r) => {
      if (mac) {
        const io = await tool(r, "ioreg", ["-a", "-r", "-c", "IOUSBHostDevice", "-l"], 15_000);
        const recs = mergeUsbRecords(io ? parseIoregUsb(io.stdout) : [], parseSpUsb(await spJson(r)));
        if (recs.length) r.ok = true, r.note = undefined;
        return recs.map(usbRecordToDevice);
      }
      if (platform === "linux") {
        r.commands.push("/sys/bus/usb/devices");
        const root = sys("sys/bus/usb/devices"); const files: Record<string, string> = {};
        for (const e of listDir(root).slice(0, 512)) for (const a of ["idVendor", "idProduct", "manufacturer", "product", "serial", "bDeviceClass", "bDeviceSubClass", "bDeviceProtocol", "speed", "version", "bMaxPower", "bInterfaceClass", "bInterfaceSubClass", "bInterfaceProtocol", "interface"]) { const v = readSmall(path.join(root, e, a)); if (v !== undefined) files[`${e}/${a}`] = v; }
        if (!Object.keys(files).length) { r.ok = false; r.note = "/sys/bus/usb/devices is not readable here (container or VM without USB?)"; }
        return parseSysfsUsb(files).map(usbRecordToDevice);
      }
      r.ok = false; r.note = `not supported on ${platform} yet`; return [];
    }),
    run("displays", async (r) => {
      if (mac) {
        const out = [...parseSpDisplays(await spJson(r))];
        const io = await tool(r, "ioreg", ["-lw0", "-r", "-c", "IODisplayConnect"], 10_000);
        const io2 = await tool(r, "ioreg", ["-lw0", "-r", "-c", "IOMobileFramebufferShim"], 10_000);
        for (const b of findEdidsInText(`${io?.stdout ?? ""}\n${io2?.stdout ?? ""}`)) out.push(edidToDevice(parseEdid(b), { via: "ioreg" }));
        r.ok = true; r.note = out.length ? undefined : "no display reported";
        return out;
      }
      if (platform === "linux") {
        r.commands.push("/sys/class/drm/*/edid");
        const out: SensedDevice[] = []; const root = sys("sys/class/drm");
        for (const c of listDir(root)) {
          if (!/^card\d+-/.test(c)) continue;
          if ((readSmall(path.join(root, c, "status")) ?? "").trim() !== "connected") continue;
          const b = readBytes(path.join(root, c, "edid")); if (!b) continue;
          const connector = c.replace(/^card\d+-/, "");
          out.push(edidToDevice(parseEdid(b), { via: "drm", connector }));
        }
        return out;
      }
      r.ok = false; r.note = `not supported on ${platform} yet`; return [];
    }),
    run("cameras", async (r) => {
      if (mac) return parseSpCameras(await spJson(r));
      if (platform === "linux") { r.commands.push("/sys/class/video4linux/*/name"); const root = sys("sys/class/video4linux"); const names: Record<string, string> = {}; for (const v of listDir(root)) { const n = readSmall(path.join(root, v, "name")); if (n) names[v] = n; } return parseV4l2(names); }
      r.ok = false; r.note = `not supported on ${platform} yet`; return [];
    }),
    run("bluetooth", async (r) => {
      if (mac) return parseSpBluetooth(await spJson(r));
      if (platform === "linux") {
        const x = await tool(r, "bluetoothctl", ["devices", "Connected"], 8000);
        return (x?.stdout ?? "").split("\n").map((l) => l.match(/^Device\s+([0-9A-F:]{17})\s+(.+)$/i)).filter((m): m is RegExpMatchArray => !!m).map(([, addr, name]) => ({ id: `bt:${addr}`, name: name!.trim(), kind: "bluetooth" as const, transport: "bluetooth" as const, via: ["bluetoothctl"], details: { State: "connected", Address: addr! } }));
      }
      r.ok = false; r.note = `not supported on ${platform} yet`; return [];
    }),
    run("thunderbolt", async (r) => { if (mac) return parseSpThunderbolt(await spJson(r)); r.ok = false; r.note = "macOS only"; return []; }),
    run("storage", async (r) => {
      if (platform === "linux") { const x = await tool(r, "lsblk", ["-J", "-o", "NAME,TRAN,VENDOR,MODEL,SIZE,RM,MOUNTPOINTS,LABEL"], 8000); return x ? parseLsblk(x.stdout) : []; }
      r.note = mac ? "drives on USB are listed with their USB device" : `not supported on ${platform} yet`; r.ok = mac; return [];
    }),
    run("android", async (r) => {
      const a = await tool(r, "adb", ["devices", "-l"], 10_000);
      const out = a ? parseAdbDevices(a.stdout) : [];
      const fb = bin("fastboot");
      if (fb) { r.commands.push("fastboot devices"); const f = await exec(fb, ["devices"], { timeoutMs: 6000 }); out.push(...parseFastbootDevices(f.stdout)); }
      if (!a && fb) r.ok = true;
      return out;
    }),
    run("ios", async (r) => {
      const ids = await tool(r, "idevice_id", ["-l"], 8000);
      if (!ids) return [];
      const out: SensedDevice[] = [];
      const info = bin("ideviceinfo");
      for (const id of parseIdeviceIds(ids.stdout).slice(0, 8)) {
        let kv: Record<string, string> = {};
        if (info) { r.commands.push(`ideviceinfo -s -u ${id.udid}`); const x = await exec(info, ["-s", "-u", id.udid, ...(id.connection === "network" ? ["-n"] : [])], { timeoutMs: 8000 }); kv = parseIdeviceInfo(x.stdout); }
        out.push(ideviceToDevice(id, kv));
      }
      return out;
    }),
    run("ptp", async (r) => {
      const x = await tool(r, "gphoto2", ["--auto-detect"], 15_000);
      if (x && mac && /could not claim|ptpcamera/i.test(x.stderr)) r.note = "macOS's own camera service holds the camera; quit Image Capture/Photos (or `killall PTPCamera`) and scan again";
      return x ? parseGphotoAutoDetect(x.stdout) : [];
    }),
  ]);

  const order = DEVICE_SOURCES as readonly string[];
  results.sort((a, b) => order.indexOf(a.id) - order.indexOf(b.id));
  return { at: Date.now(), platform, devices: mergeDevices(...found), sources: results };
}

/* ------------------------------ network discovery ------------------------------ */

export interface DiscoverOptions {
  timeoutMs?: number; fetch?: typeof fetch;
  /** tests only: send to a local responder instead of the multicast groups, and allow its loopback description URL */
  ssdpTarget?: { host: string; port: number }; mdnsTarget?: { host: string; port: number }; allowLoopback?: boolean;
}
export interface Discovery { at: number; devices: SensedDevice[]; sources: DeviceSourceResult[] }

const MAX_DESC = 256 * 1024;

async function fetchCapped(f: typeof fetch, url: URL, timeoutMs: number): Promise<string | null> {
  const ctrl = new AbortController(); const t = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const r = await f(url, { signal: ctrl.signal, redirect: "error", headers: { accept: "text/xml, application/xml" } });
    if (!r.ok || !r.body) return null;
    const reader = r.body.getReader(); const chunks: Uint8Array[] = []; let n = 0;
    for (;;) { const { value, done } = await reader.read(); if (done) break; n += value.length; if (n > MAX_DESC) { await reader.cancel(); return null; } chunks.push(value); }
    return new TextDecoder().decode(Buffer.concat(chunks));
  } catch { return null; } finally { clearTimeout(t); }
}

/** SSDP + mDNS for `timeoutMs` (1–8 s). Only listens for answers to our own queries; nothing is sent to the devices beyond that. */
export async function discoverNetwork(o: DiscoverOptions = {}): Promise<Discovery> {
  const timeoutMs = Math.max(1000, Math.min(8000, o.timeoutMs ?? 3500));
  const f = o.fetch ?? fetch;
  const sources: DeviceSourceResult[] = [];

  const ssdp = async (): Promise<SensedDevice[]> => {
    const r: DeviceSourceResult = { id: "ssdp", label: "UPnP / DLNA / DIAL (SSDP)", ok: true, count: 0, ms: 0, commands: [`M-SEARCH ×${SSDP_TARGETS.length} → ${o.ssdpTarget ? `${o.ssdpTarget.host}:${o.ssdpTarget.port}` : `${SSDP_ADDR}:${SSDP_PORT}`}`] };
    const t0 = Date.now();
    const answers = new Map<string, { address: string; headers: Record<string, string> }>();
    try {
      await new Promise<void>((resolve, reject) => {
        const s = dgram.createSocket({ type: "udp4", reuseAddr: true });
        // Timers are cleared on close: a retry scheduled past a short scan timeout must not send on a closed socket.
        const timers: ReturnType<typeof setTimeout>[] = [];
        let closed = false;
        const close = () => { if (closed) return; closed = true; for (const t of timers) clearTimeout(t); try { s.close(); } catch { /* closed */ } };
        const send = (q: Uint8Array, port: number, host: string) => { if (closed) return; try { s.send(Buffer.from(q), port, host, () => {}); } catch { /* socket gone */ } };
        s.on("error", (e) => { close(); reject(e); });
        s.on("message", (buf, rinfo) => {
          if (answers.size >= 128) return;
          const m = parseSsdpMessage(buf.toString("utf8").slice(0, 8192));
          if (m.kind !== "response") return;
          const loc = m.headers.location ?? ""; const usn = m.headers.usn ?? "";
          const key = `${rinfo.address}|${loc || usn}`;
          if (!answers.has(key)) answers.set(key, { address: rinfo.address, headers: m.headers });
        });
        s.bind(0, () => {
          try { if (!o.ssdpTarget) { s.setMulticastTTL(2); s.setBroadcast(true); } } catch { /* platform without multicast */ }
          const host = o.ssdpTarget?.host ?? SSDP_ADDR; const port = o.ssdpTarget?.port ?? SSDP_PORT;
          SSDP_TARGETS.forEach((st, i) => timers.push(setTimeout(() => send(new TextEncoder().encode(ssdpSearchRequest(st, 2)), port, host), i * 120)));
          timers.push(setTimeout(() => { close(); resolve(); }, timeoutMs));
        });
      });
    } catch (e) { r.ok = false; r.note = (e as Error).message; }
    // fetch each distinct description once, only from the private address that answered
    const devices: SensedDevice[] = [];
    const byLoc = new Map<string, { address: string; headers: Record<string, string> }>();
    for (const a of answers.values()) { const k = a.headers.location ?? `${a.address}|${a.headers.usn ?? ""}`; if (!byLoc.has(k)) byLoc.set(k, a); }
    await Promise.all([...byLoc.values()].slice(0, 24).map(async (a) => {
      const loc = a.headers.location;
      let url: URL | null = loc ? safeDescriptionUrl(loc, a.address) : null;
      if (!url && loc && o.allowLoopback) { try { const u = new URL(loc); if (u.protocol === "http:" && u.hostname === a.address) url = u; } catch { /* bad URL */ } }
      const xml = url ? await fetchCapped(f, url, 2500) : null;
      const desc = xml ? parseUpnpDescription(xml) : null;
      if (desc) devices.push(upnpToDevice(desc, { address: a.address, location: loc, st: a.headers.st, server: a.headers.server }));
      else devices.push({ id: `net:${a.headers.usn?.split("::")[0] ?? a.address}`, name: a.headers.server ?? `UPnP device at ${a.address}`, kind: /roku/i.test(a.headers.st ?? a.headers.server ?? "") ? "media-player" : "other", transport: "network", via: ["ssdp"], details: { Address: a.address, ...(a.headers.st ? { "Search target": a.headers.st } : {}), ...(loc && !url ? { Description: "not fetched (not a private address of the responder)" } : {}) } });
    }));
    const merged = mergeDevices(devices);
    r.count = merged.length; r.ms = Date.now() - t0; sources.push(r);
    return merged;
  };

  const mdns = async (): Promise<SensedDevice[]> => {
    const r: DeviceSourceResult = { id: "mdns", label: "Bonjour / mDNS (Chromecast, AirPlay, printers…)", ok: true, count: 0, ms: 0, commands: [`PTR ×${MDNS_SERVICES.length} → ${o.mdnsTarget ? `${o.mdnsTarget.host}:${o.mdnsTarget.port}` : "224.0.0.251:5353"}`] };
    const t0 = Date.now();
    const msgs: { from: string; msg: DnsMessage }[] = [];
    try {
      await new Promise<void>((resolve, reject) => {
        const s = dgram.createSocket({ type: "udp4", reuseAddr: true });
        // Timers are cleared on close: a retry scheduled past a short scan timeout must not send on a closed socket.
        const timers: ReturnType<typeof setTimeout>[] = [];
        let closed = false;
        const close = () => { if (closed) return; closed = true; for (const t of timers) clearTimeout(t); try { s.close(); } catch { /* closed */ } };
        const send = (q: Uint8Array, port: number, host: string) => { if (closed) return; try { s.send(Buffer.from(q), port, host, () => {}); } catch { /* socket gone */ } };
        s.on("error", (e) => { close(); reject(e); });
        s.on("message", (buf, rinfo) => { if (msgs.length >= 256) return; try { msgs.push({ from: rinfo.address, msg: decodeDnsMessage(new Uint8Array(buf)) }); } catch { /* malformed answer: ignore */ } });
        // A query from a port other than 5353 is a "legacy unicast" query: responders answer straight to our port (RFC 6762 §6.7), so 5353 need not be free.
        s.bind(0, () => {
          try { if (!o.mdnsTarget) s.setMulticastTTL(255); } catch { /* no multicast */ }
          const host = o.mdnsTarget?.host ?? "224.0.0.251"; const port = o.mdnsTarget?.port ?? 5353;
          const names = MDNS_SERVICES.map((x) => `${x.service}.local`);
          // split into a few packets so each stays well under the 1472-byte safe UDP payload
          for (let i = 0, k = 0; i < names.length; i += 8, k++) {
            const q = encodeDnsQuery(names.slice(i, i + 8).map((name) => ({ name, type: 12, unicastResponse: true })));
            timers.push(setTimeout(() => send(q, port, host), k * 80));
            timers.push(setTimeout(() => send(q, port, host), 1000 + k * 80)); // one retry: mDNS is lossy
          }
          timers.push(setTimeout(() => { close(); resolve(); }, timeoutMs));
        });
      });
    } catch (e) { r.ok = false; r.note = (e as Error).message; }
    const devices = mdnsToDevices(msgs);
    r.count = devices.length; r.ms = Date.now() - t0; sources.push(r);
    return devices;
  };

  const [a, b] = await Promise.all([ssdp(), mdns()]);
  if (process.platform === "darwin") for (const s of sources) if (s.ok && !s.count) s.note = "Nothing answered. If macOS asked to let OmniForge find devices on your local network, allow it (System Settings → Privacy & Security → Local Network).";
  return { at: Date.now(), devices: mergeDevices(a, b), sources };
}
