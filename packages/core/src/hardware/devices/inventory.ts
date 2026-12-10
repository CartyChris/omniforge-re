/**
 * Normalise what the operating system and device tools report into `SensedDevice`s, and diff two scans.
 * Pure parsers — the desktop engine runs the commands / reads the files and hands the text here.
 *
 * macOS USB: `ioreg -a -r -c IOUSBHostDevice -l` works on every release and includes interfaces; system_profiler's
 * SPUSBDataType answers an EMPTY list with exit 0 on macOS 26 (renamed SPUSBHostDataType with USBDeviceKey* keys), so
 * both are parsed and merged by location ID.
 */
import { classifyUsb, usbVendor } from "./usb.js";
import { parsePlist, type PlistValue } from "./plist.js";
import type { DeviceKind, SensedDevice, Transport, UsbFacts, UsbIface } from "./types.js";

/* ------------------------------ helpers ------------------------------ */

const hex4 = (n: number) => n.toString(16).padStart(4, "0");
/** "0x05ac", "0x05ac  (Apple Inc.)", "05ac", 1452, "apple_vendor_id" → number. */
export function parseUsbId(v: unknown): number | undefined {
  if (typeof v === "number" && Number.isInteger(v) && v >= 0 && v <= 0xffff) return v;
  if (typeof v === "bigint") return v >= 0n && v <= 0xffffn ? Number(v) : undefined;
  if (typeof v !== "string") return undefined;
  const s = v.trim();
  if (/apple_vendor_id/i.test(s)) return 0x05ac;
  const m = s.match(/^(?:0x)?([0-9a-f]{1,4})\b/i);
  return m ? parseInt(m[1]!, 16) : undefined;
}
const str = (v: unknown): string | undefined => {
  if (typeof v !== "string") return undefined;
  const s = v.replace(/\0+$/, "").trim();
  return s && !/^not provided$/i.test(s) ? s : undefined;
};
const intOf = (v: unknown): number | undefined => (typeof v === "number" ? v : typeof v === "bigint" ? Number(v) : typeof v === "string" && /^(0x[0-9a-f]+|\d+)$/i.test(v.trim()) ? Number(v.trim()) : undefined);

export interface UsbRecord extends UsbFacts { location?: string; speed?: string; usbVersion?: string; powerMa?: number; media?: { name: string; bsd?: string; size?: string; removable?: boolean }[]; source: string }

/** Turn one USB record into a SensedDevice using the shared classifier. */
export function usbRecordToDevice(r: UsbRecord): SensedDevice {
  const c = classifyUsb(r);
  const vendor = r.manufacturer ?? c.vendor ?? usbVendor(r.vendorId);
  const ids = r.vendorId !== undefined && r.productId !== undefined ? `${hex4(r.vendorId)}:${hex4(r.productId)}` : "unknown";
  const name = r.product ?? (vendor ? `${vendor} device` : `USB device ${ids}`);
  const details: Record<string, string> = {};
  if (r.vendorId !== undefined) details["USB ID"] = ids;
  if (r.speed) details.Speed = r.speed;
  if (r.usbVersion) details["USB version"] = r.usbVersion;
  if (r.location) details.Location = r.location;
  if (r.powerMa !== undefined) details["Power draw"] = `${r.powerMa} mA`;
  if (r.media?.length) details.Storage = r.media.map((m) => [m.name, m.size, m.bsd].filter(Boolean).join(" · ")).join("; ");
  return {
    id: `usb:${ids}:${r.serial ?? r.location ?? name}`, name, kind: c.kind, transport: "usb", via: [r.source],
    ...(vendor ? { vendor } : {}), ...(r.vendorId !== undefined ? { vendorId: r.vendorId } : {}), ...(r.productId !== undefined ? { productId: r.productId } : {}),
    ...(r.serial ? { serial: r.serial } : {}), modes: c.modes, details, reasons: c.reasons,
  };
}

/* ------------------------------ macOS ------------------------------ */

/** `system_profiler SPUSBDataType SPUSBHostDataType -json` (either or both keys; nested `_items`; macOS 26 key names). */
export function parseSpUsb(json: string): UsbRecord[] {
  let j: any; try { j = JSON.parse(json); } catch { return []; }
  const out: UsbRecord[] = [];
  const walk = (items: unknown, depth: number) => {
    if (!Array.isArray(items) || depth > 16) return;
    for (const it of items) {
      if (!it || typeof it !== "object") continue;
      const vid = parseUsbId(it.vendor_id ?? it.USBDeviceKeyVendorID);
      const pid = parseUsbId(it.product_id ?? it.USBDeviceKeyProductID);
      // buses/controllers carry no vendor/product id — only descend into them
      if (vid !== undefined || pid !== undefined) {
        const media = Array.isArray(it.Media) ? it.Media.map((m: any) => ({ name: String(m._name ?? "Media"), bsd: str(m.bsd_name), size: str(m.size), removable: m.removable_media === "yes" })) : undefined;
        const loc = str(it.location_id ?? it.USBKeyLocationID);
        out.push({
          source: "system_profiler", vendorId: vid, productId: pid,
          product: str(it._name ?? it.USBDeviceKeyProductName), manufacturer: str(it.manufacturer ?? it.USBDeviceKeyVendorName),
          serial: str(it.serial_num ?? it.USBDeviceKeySerialNumber), location: loc?.split(/\s*\/\s*/)[0],
          speed: str(it.device_speed ?? it.USBDeviceKeyLinkSpeed)?.replace(/_/g, " "),
          powerMa: intOf(it.bus_power_used ?? it.USBDeviceKeyCurrentRequired), ...(media?.length ? { media } : {}),
        });
      }
      walk(it._items, depth + 1);
    }
  };
  for (const k of ["SPUSBDataType", "SPUSBHostDataType"]) walk(j?.[k], 0);
  return out;
}

const IOKIT_SPEED: Record<number, string> = { 0: "low speed (1.5 Mb/s)", 1: "full speed (12 Mb/s)", 2: "high speed (480 Mb/s)", 3: "SuperSpeed (5 Gb/s)", 4: "SuperSpeed+ (10 Gb/s)", 5: "SuperSpeed+ (20 Gb/s)" };

/** `ioreg -a -r -c IOUSBHostDevice -l` (XML plist). Reads each node's OWN top-level properties only — `IOMatchedPersonality` can shadow them. */
export function parseIoregUsb(xml: string): UsbRecord[] {
  let root: PlistValue; try { root = parsePlist(xml); } catch { return []; }
  const out = new Map<string, UsbRecord>();
  const isObj = (v: PlistValue): v is { [k: string]: PlistValue } => !!v && typeof v === "object" && !Array.isArray(v) && !(v instanceof Uint8Array);
  const kids = (n: { [k: string]: PlistValue }) => (Array.isArray(n.IORegistryEntryChildren) ? n.IORegistryEntryChildren.filter(isObj) : []);
  const ifaces = (n: { [k: string]: PlistValue }, depth: number): UsbIface[] => {
    const res: UsbIface[] = [];
    if (depth > 4) return res;
    for (const k of kids(n)) {
      const cls = String(k.IOObjectClass ?? "");
      if (/IOUSB(Host)?Interface$/.test(cls) || intOf(k.bInterfaceClass) !== undefined) {
        const c = intOf(k.bInterfaceClass);
        if (c !== undefined) res.push({ class: c, subclass: intOf(k.bInterfaceSubClass) ?? 0, protocol: intOf(k.bInterfaceProtocol) ?? 0, ...(str(k.kUSBString ?? k["USB Interface Name"]) ? { name: str(k.kUSBString ?? k["USB Interface Name"])! } : {}) });
      } else if (!/IOUSB(Host)?Device$/.test(cls)) res.push(...ifaces(k, depth + 1)); // drivers/nubs between device and interface
    }
    return res;
  };
  const visit = (n: PlistValue, depth: number) => {
    if (depth > 32) return;
    if (Array.isArray(n)) { for (const x of n) visit(x, depth + 1); return; }
    if (!isObj(n)) return;
    const cls = String(n.IOObjectClass ?? "");
    const vid = intOf(n.idVendor); const pid = intOf(n.idProduct);
    if ((/IOUSB(Host)?Device$/.test(cls) || vid !== undefined) && vid !== undefined && pid !== undefined) {
      const loc = intOf(n.locationID);
      const location = loc !== undefined ? `0x${loc.toString(16).padStart(8, "0")}` : undefined;
      const key = `${location ?? ""}|${vid}|${pid}|${str(n["USB Serial Number"] ?? n.kUSBSerialNumberString) ?? ""}`;
      const spd = intOf(n.USBSpeed ?? n["Device Speed"]);
      const bcd = intOf(n.bcdUSB);
      if (!out.has(key)) out.set(key, {
        source: "ioreg", vendorId: vid, productId: pid,
        deviceClass: intOf(n.bDeviceClass), deviceSubclass: intOf(n.bDeviceSubClass), deviceProtocol: intOf(n.bDeviceProtocol),
        product: str(n["USB Product Name"] ?? n.kUSBProductString), manufacturer: str(n["USB Vendor Name"] ?? n.kUSBVendorString),
        serial: str(n["USB Serial Number"] ?? n.kUSBSerialNumberString), location,
        ...(spd !== undefined && IOKIT_SPEED[spd] ? { speed: IOKIT_SPEED[spd] } : {}),
        ...(bcd !== undefined ? { usbVersion: `${(bcd >> 8).toString(16)}.${((bcd >> 4) & 0xf).toString(16)}` } : {}),
        interfaces: ifaces(n, 0),
      });
    }
    for (const k of kids(n)) visit(k, depth + 1);
  };
  visit(root, 0);
  return [...out.values()];
}

/** Merge ioreg (interfaces, classes) with system_profiler (names, media) by location ID, then vendor:product:serial. */
export function mergeUsbRecords(...lists: UsbRecord[][]): UsbRecord[] {
  const out: UsbRecord[] = [];
  const same = (a: UsbRecord, b: UsbRecord) => a.vendorId === b.vendorId && a.productId === b.productId && (a.location && b.location ? a.location.toLowerCase() === b.location.toLowerCase() : (a.serial ?? "") === (b.serial ?? ""));
  for (const list of lists) for (const r of list) {
    const hit = out.find((x) => same(x, r));
    if (!hit) { out.push({ ...r }); continue; }
    for (const [k, v] of Object.entries(r)) if (v !== undefined && (hit as any)[k] === undefined) (hit as any)[k] = v;
    if (r.interfaces?.length && !hit.interfaces?.length) hit.interfaces = r.interfaces;
    if (!hit.source.split("+").includes(r.source)) hit.source = `${hit.source}+${r.source}`;
  }
  return out;
}

/** `system_profiler SPCameraDataType -json` — model-id looks like "UVC Camera VendorID_1452 ProductID_34068". */
export function parseSpCameras(json: string): SensedDevice[] {
  let j: any; try { j = JSON.parse(json); } catch { return []; }
  const list: any[] = Array.isArray(j?.SPCameraDataType) ? j.SPCameraDataType : [];
  return list.filter((c) => c && typeof c === "object").map((c) => {
    const model = str(c["spcamera_model-id"]) ?? "";
    const vid = model.match(/VendorID_(\d+)/)?.[1]; const pid = model.match(/ProductID_(\d+)/)?.[1];
    const name = str(c._name) ?? "Camera";
    const builtIn = /facetime|built-?in/i.test(name) || /^(?!.*VendorID)/.test(model) && /apple/i.test(model);
    const vendorId = vid ? Number(vid) : undefined; const productId = pid ? Number(pid) : undefined;
    const details: Record<string, string> = {}; if (model) details.Model = model; if (vendorId !== undefined && productId !== undefined) details["USB ID"] = `${hex4(vendorId)}:${hex4(productId)}`;
    const kind: DeviceKind = /capture|hdmi|cam link|usb3\.?0? video|usb video/i.test(name) ? "capture" : "webcam";
    return { id: str(c["spcamera_unique-id"]) ? `camera:${str(c["spcamera_unique-id"])}` : `camera:${name}`, name, kind, transport: builtIn ? "internal" : vendorId !== undefined ? "usb" : "unknown", via: ["system_profiler"], ...(vendorId !== undefined ? { vendorId, vendor: usbVendor(vendorId) } : {}), ...(productId !== undefined ? { productId } : {}), details } satisfies SensedDevice;
  });
}

/** Decode a 16-bit EDID/PNP manufacturer ID (e.g. 0x1e6d → "GSM"). */
export function pnpFromId(n: number): string | undefined {
  if (!Number.isInteger(n) || n <= 0 || n > 0x7fff) return undefined;
  const a = (n >> 10) & 31, b = (n >> 5) & 31, c = n & 31;
  if (!a || !b || !c || a > 26 || b > 26 || c > 26) return undefined;
  return String.fromCharCode(64 + a, 64 + b, 64 + c);
}

/** `system_profiler SPDisplaysDataType -json` → external/internal displays (TVs show up here over HDMI, USB-C/DisplayPort or AirPlay). */
export function parseSpDisplays(json: string): SensedDevice[] {
  let j: any; try { j = JSON.parse(json); } catch { return []; }
  const gpus: any[] = Array.isArray(j?.SPDisplaysDataType) ? j.SPDisplaysDataType : [];
  const out: SensedDevice[] = [];
  for (const g of gpus) for (const d of Array.isArray(g?.spdisplays_ndrvs) ? g.spdisplays_ndrvs : []) {
    if (!d || typeof d !== "object") continue;
    const name = str(d._name) ?? "Display";
    const conn = String(d.spdisplays_connection_type ?? "");
    const internal = /internal/i.test(conn) || d.spdisplays_display_type === "spdisplays_built-in_retinaLCD" || /built-?in/i.test(name);
    const airplay = /airplay/i.test(conn) || /airplay/i.test(String(d.spdisplays_display_type ?? ""));
    const vHex = str(d["_spdisplays_display-vendor-id"]); const pHex = str(d["_spdisplays_display-product-id"]); const serial = str(d["_spdisplays_display-serial-number"]);
    const pnp = vHex ? pnpFromId(parseInt(vHex, 16)) : undefined;
    const res = str(d._spdisplays_resolution ?? d.spdisplays_resolution) ?? str(d._spdisplays_pixels);
    const tvish = /\btv\b|bravia|vizio|roku|hisense|tcl|qled|oled/i.test(name) || /^(SNY|VIZ|HIS|TCL|HEC|PHL|SHP|TSB)$/.test(pnp ?? "");
    const details: Record<string, string> = {};
    if (res) details.Resolution = res.replace(/\s+/g, " ");
    if (pnp) details["Manufacturer ID"] = pnp;
    if (pHex) details["Product code"] = `0x${pHex}`;
    if (conn) details.Connection = conn.replace(/^spdisplays_/, "");
    if (d.spdisplays_main === "spdisplays_yes") details.Main = "yes";
    const transport: Transport = internal ? "internal" : airplay ? "network" : "unknown";
    out.push({ id: `display:${pnp ?? vHex ?? "?"}:${pHex ?? name}:${serial ?? ""}`, name, kind: internal ? "display" : tvish || airplay ? "tv" : "display", transport, via: ["system_profiler"], details, reasons: tvish ? ["name or manufacturer looks like a TV"] : airplay ? ["AirPlay display"] : [] });
  }
  return out;
}

/** `system_profiler SPBluetoothDataType -json` (macOS 12+: device_connected / device_not_connected; older: devices_list). */
export function parseSpBluetooth(json: string): SensedDevice[] {
  let j: any; try { j = JSON.parse(json); } catch { return []; }
  const out: SensedDevice[] = [];
  for (const ctl of Array.isArray(j?.SPBluetoothDataType) ? j.SPBluetoothDataType : []) {
    const groups: [string, unknown][] = [["connected", ctl?.device_connected], ["paired", ctl?.device_not_connected], ["paired", ctl?.devices_list]];
    for (const [state, list] of groups) for (const entry of Array.isArray(list) ? list : []) for (const [name, d] of Object.entries(entry ?? {})) {
      const x = d as any; const minor = str(x?.device_minorType ?? x?.device_minorClassOfDevice_string) ?? "";
      const conn = state === "connected" || x?.device_isconnected === "attrib_Yes" || x?.device_connected === "attrib_Yes";
      const kind: DeviceKind = /headphone|headset|speaker|audio/i.test(minor) ? "speaker" : /keyboard|mouse|trackpad|pointing/i.test(minor) ? "keyboard-mouse" : /phone/i.test(minor) ? "phone" : /gamepad|joystick|game/i.test(minor) ? "gamepad" : "bluetooth";
      const details: Record<string, string> = { State: conn ? "connected" : "paired, not connected" };
      if (minor) details.Type = minor;
      if (str(x?.device_batteryLevelMain ?? x?.device_batteryLevel)) details.Battery = str(x?.device_batteryLevelMain ?? x?.device_batteryLevel)!;
      if (str(x?.device_firmwareVersion)) details.Firmware = str(x?.device_firmwareVersion)!;
      const addr = str(x?.device_address);
      out.push({ id: `bt:${addr ?? name}`, name, kind, transport: "bluetooth", via: ["system_profiler"], ...(parseUsbId(x?.device_vendorID) !== undefined ? { vendorId: parseUsbId(x?.device_vendorID) } : {}), ...(parseUsbId(x?.device_productID) !== undefined ? { productId: parseUsbId(x?.device_productID) } : {}), details: { ...details, ...(addr ? { Address: addr } : {}) } });
    }
  }
  return out;
}

/** `system_profiler SPThunderboltDataType -json` → docks/displays/drives on Thunderbolt/USB4 (the Mac's own ports are skipped). */
export function parseSpThunderbolt(json: string): SensedDevice[] {
  let j: any; try { j = JSON.parse(json); } catch { return []; }
  const out: SensedDevice[] = [];
  const walk = (items: unknown, depth: number, isRoot: boolean) => {
    if (!Array.isArray(items) || depth > 8) return;
    for (const it of items) {
      if (!it || typeof it !== "object") continue;
      const name = str(it.device_name_key) ?? str(it._name);
      if (!isRoot && name) {
        const vendor = str(it.vendor_name_key);
        const kind: DeviceKind = /display|monitor|xdr/i.test(name) ? "display" : /dock|hub|station/i.test(name) ? "dock" : /ssd|drive|raid|disk/i.test(name) ? "storage"
          // Something that passes Thunderbolt on to further devices, or comes from a dock maker, is a dock.
          : (Array.isArray(it._items) && it._items.length) || /caldigit|owc|other world|belkin|kensington|plugable|sonnet|startech/i.test(vendor ?? "") ? "dock" : "other";
        out.push({ id: `tb:${str(it.switch_uid_key) ?? name}`, name, kind, transport: "thunderbolt", via: ["system_profiler"], ...(vendor ? { vendor } : {}), details: { ...(str(it.mode_key) ? { Mode: str(it.mode_key)! } : {}), ...(str(it.device_revision_key) ? { Revision: str(it.device_revision_key)! } : {}) } });
      }
      walk(it._items, depth + 1, false);
    }
  };
  walk(j?.SPThunderboltDataType, 0, true);
  return out;
}

/* ------------------------------ Linux ------------------------------ */

/**
 * /sys/bus/usb/devices as a { "<entry>/<attr>": text } map (the engine reads it). Device entries look like "1-1.2";
 * interface entries "1-1.2:1.0"; root hubs "usb1".
 */
export function parseSysfsUsb(files: Record<string, string>): UsbRecord[] {
  const entries = new Map<string, Record<string, string>>();
  for (const [p, v] of Object.entries(files)) {
    const slash = p.lastIndexOf("/"); if (slash < 1) continue;
    const e = p.slice(0, slash); const a = p.slice(slash + 1);
    if (!entries.has(e)) entries.set(e, {});
    entries.get(e)![a] = v.trim();
  }
  const out: UsbRecord[] = [];
  for (const [e, a] of entries) {
    if (e.includes(":") || !a.idVendor) continue;
    const vid = parseInt(a.idVendor, 16); const pid = parseInt(a.idProduct ?? "", 16);
    if (!Number.isFinite(vid) || !Number.isFinite(pid)) continue;
    if (/^usb\d+$/.test(e) && vid === 0x1d6b) continue; // Linux Foundation root hubs: the controller, not a device
    const interfaces: UsbIface[] = [];
    for (const [ie, ia] of entries) if (ie.startsWith(`${e}:`) && ia.bInterfaceClass) interfaces.push({ class: parseInt(ia.bInterfaceClass, 16), subclass: parseInt(ia.bInterfaceSubClass ?? "0", 16), protocol: parseInt(ia.bInterfaceProtocol ?? "0", 16), ...(ia.interface ? { name: ia.interface } : {}) });
    const sp = Number(a.speed);
    const speed = !sp ? undefined : sp >= 20000 ? "SuperSpeed+ (20 Gb/s)" : sp >= 10000 ? "SuperSpeed+ (10 Gb/s)" : sp >= 5000 ? "SuperSpeed (5 Gb/s)" : sp >= 480 ? "high speed (480 Mb/s)" : sp >= 12 ? "full speed (12 Mb/s)" : "low speed (1.5 Mb/s)";
    const ma = a.bMaxPower?.match(/(\d+)\s*mA/i)?.[1];
    out.push({
      source: "sysfs", vendorId: vid, productId: pid,
      deviceClass: a.bDeviceClass ? parseInt(a.bDeviceClass, 16) : undefined, deviceSubclass: a.bDeviceSubClass ? parseInt(a.bDeviceSubClass, 16) : undefined, deviceProtocol: a.bDeviceProtocol ? parseInt(a.bDeviceProtocol, 16) : undefined,
      product: str(a.product), manufacturer: str(a.manufacturer), serial: str(a.serial), location: e,
      ...(speed ? { speed } : {}), ...(a.version ? { usbVersion: a.version.trim() } : {}), ...(ma ? { powerMa: Number(ma) } : {}),
      interfaces: interfaces.sort((x, y) => x.class - y.class),
    });
  }
  return out.sort((a, b) => (a.location ?? "").localeCompare(b.location ?? "", undefined, { numeric: true }));
}

/** `lsblk -J -o NAME,TRAN,VENDOR,MODEL,SIZE,RM,MOUNTPOINTS,LABEL` → removable/USB drives (cards from cameras, phones in mass-storage mode). */
export function parseLsblk(json: string): SensedDevice[] {
  let j: any; try { j = JSON.parse(json); } catch { return []; }
  const out: SensedDevice[] = [];
  for (const d of Array.isArray(j?.blockdevices) ? j.blockdevices : []) {
    const tran = String(d?.tran ?? "").toLowerCase(); const rm = d?.rm === true || d?.rm === "1" || d?.rm === 1;
    if (!(tran === "usb" || (rm && tran !== "sata" && tran !== "nvme"))) continue;
    const mounts: string[] = [];
    const collect = (n: any, depth: number) => { if (depth > 4) return; for (const m of [...(Array.isArray(n?.mountpoints) ? n.mountpoints : []), n?.mountpoint]) if (typeof m === "string" && m) mounts.push(m); for (const c of Array.isArray(n?.children) ? n.children : []) collect(c, depth + 1); };
    collect(d, 0);
    const name = [str(d.vendor), str(d.model)].filter(Boolean).join(" ") || `/dev/${d.name}`;
    out.push({ id: `blk:${d.name}:${str(d.model) ?? ""}`, name, kind: "storage", transport: tran === "usb" ? "usb" : "unknown", via: ["lsblk"], details: { Device: `/dev/${d.name}`, ...(str(d.size) ? { Size: str(d.size)! } : {}), ...(mounts.length ? { Mounted: [...new Set(mounts)].join(", ") } : {}), ...(rm ? { Removable: "yes" } : {}) } });
  }
  return out;
}

/* ------------------------------ phone & camera tools ------------------------------ */

/** `adb devices -l`. States: device, unauthorized (accept the prompt on the phone), offline, recovery, sideload, bootloader, "no permissions". */
export function parseAdbDevices(text: string): SensedDevice[] {
  const out: SensedDevice[] = [];
  for (const line of text.split(/\r?\n/)) {
    const l = line.trim();
    if (!l || /^list of devices/i.test(l) || l.startsWith("*")) continue;
    const m = l.match(/^(\S+)\s+(no permissions(?:\s*\([^)]*\))?|unauthorized|device|offline|recovery|sideload|bootloader|host|rescue|authorizing|connecting|unknown)(?=\s|$)(.*)$/i);
    if (!m) continue;
    const [, serial, stateRaw, rest] = m as unknown as [string, string, string, string];
    const kv: Record<string, string> = {};
    for (const t of rest.trim().split(/\s+/)) { const i = t.indexOf(":"); if (i > 0) kv[t.slice(0, i)] = t.slice(i + 1); }
    const state = stateRaw.toLowerCase().startsWith("no permissions") ? "no permissions" : stateRaw.toLowerCase();
    const network = /^[\d.]+:\d+$|^adb-.*\._adb-tls-connect\._tcp/.test(serial);
    const emulator = serial.startsWith("emulator-");
    const model = kv.model?.replace(/_/g, " ");
    const hint = state === "unauthorized" ? "Unlock the phone and accept “Allow USB debugging?”" : state === "no permissions" ? "Linux: add a udev rule for this phone (plugdev group) and replug" : state === "offline" ? "Replug the cable or restart adb (adb kill-server)" : undefined;
    out.push({ id: `adb:${serial}`, name: model ?? (emulator ? "Android emulator" : "Android device"), kind: kv.device && /tablet|tab/i.test(kv.device) ? "tablet" : "phone", transport: network ? "network" : emulator ? "internal" : "usb", via: ["adb"], serial, modes: ["ADB"], details: { State: state, ...(kv.product ? { Product: kv.product } : {}), ...(kv.device ? { Codename: kv.device } : {}), ...(kv.usb ? { Port: `usb:${kv.usb}` } : {}), ...(hint ? { "What to do": hint } : {}) } });
  }
  return out;
}

/** `fastboot devices` → "<serial>\tfastboot" (bootloader mode). */
export function parseFastbootDevices(text: string): SensedDevice[] {
  return text.split(/\r?\n/).map((l) => l.trim().match(/^(\S+)\s+(fastboot|fastbootd)\b/)).filter((m): m is RegExpMatchArray => !!m)
    .map(([, serial, mode]) => ({ id: `adb:${serial}`, name: "Android device (bootloader)", kind: "phone" as const, transport: "usb" as const, via: ["fastboot"], serial: serial!, modes: [mode === "fastbootd" ? "fastbootd" : "fastboot"], details: { State: mode === "fastbootd" ? "userspace fastboot" : "bootloader" } }));
}

/** `idevice_id -l` (UDIDs) or `idevice_id` ("<udid> (USB)" / "(Network)"). */
export function parseIdeviceIds(text: string): { udid: string; connection: "usb" | "network" }[] {
  const out: { udid: string; connection: "usb" | "network" }[] = [];
  for (const l of text.split(/\r?\n/)) { const m = l.trim().match(/^([0-9a-f]{8}-[0-9a-f]{16}|[0-9a-f]{40})(?:\s+\((USB|Network)\))?$/i); if (m) out.push({ udid: m[1]!, connection: m[2]?.toLowerCase() === "network" ? "network" : "usb" }); }
  return out;
}

/** `ideviceinfo -s -u <udid>` → "Key: Value" lines (simple mode works before the phone trusts this Mac). */
export function parseIdeviceInfo(text: string): Record<string, string> {
  const kv: Record<string, string> = {};
  for (const l of text.split(/\r?\n/)) { const i = l.indexOf(": "); if (i > 0 && !/^\s/.test(l)) kv[l.slice(0, i).trim()] = l.slice(i + 2).trim(); }
  return kv;
}
export function ideviceToDevice(id: { udid: string; connection: "usb" | "network" }, info: Record<string, string>): SensedDevice {
  const cls = info.DeviceClass ?? ""; const type = info.ProductType ?? "";
  const kind: DeviceKind = /ipad/i.test(cls + type) ? "tablet" : /watch/i.test(cls + type) ? "other" : /appletv/i.test(cls + type) ? "media-player" : "phone";
  const details: Record<string, string> = {};
  for (const [k, label] of [["ProductType", "Model identifier"], ["ProductVersion", "iOS version"], ["BuildVersion", "Build"], ["DeviceClass", "Class"], ["HardwareModel", "Board"], ["ModelNumber", "Model number"]] as const) if (info[k]) details[label] = info[k]!;
  return { id: `ios:${id.udid}`, name: info.DeviceName ?? (cls || "Apple device"), kind, transport: id.connection, via: ["libimobiledevice"], vendor: "Apple", vendorId: 0x05ac, serial: id.udid, modes: ["Apple usbmux"], details };
}

/** `gphoto2 --auto-detect` → cameras speaking PTP/MTP (read-only identification). */
export function parseGphotoAutoDetect(text: string): SensedDevice[] {
  const lines = text.split(/\r?\n/);
  const start = lines.findIndex((l) => /^-{5,}/.test(l.trim()));
  if (start < 0) return [];
  return lines.slice(start + 1).map((l) => l.replace(/\s+$/, "").match(/^(.*?)\s{2,}(usb:\S*|ptpip:\S*|serial:\S*|disk:\S*)$/)).filter((m): m is RegExpMatchArray => !!m)
    .map(([, model, port]) => {
      const phone = /android|mtp device|iphone|samsung|pixel|xiaomi|oneplus|huawei|motorola|nokia|\bsony xperia/i.test(model!);
      return { id: `gphoto:${model!.trim()}:${port}`, name: model!.trim(), kind: phone ? "phone" as const : "camera" as const, transport: port!.startsWith("ptpip:") ? "network" as const : port!.startsWith("usb:") ? "usb" as const : "unknown" as const, via: ["gphoto2"], modes: [phone ? "MTP" : "PTP"], details: { Port: port! } };
    });
}

/** /sys/class/video4linux/<videoN>/name map → webcams / capture cards. */
export function parseV4l2(names: Record<string, string>): SensedDevice[] {
  const seen = new Set<string>(); const out: SensedDevice[] = [];
  for (const [node, raw] of Object.entries(names).sort(([a], [b]) => a.localeCompare(b, undefined, { numeric: true }))) {
    const name = raw.trim(); if (!name || seen.has(name)) continue; // one camera exposes several /dev/video nodes
    seen.add(name);
    out.push({ id: `v4l2:${name}`, name, kind: /capture|hdmi|cam link|usb3\.?0? video|ms2109|usb video/i.test(name) ? "capture" : "webcam", transport: "unknown", via: ["v4l2"], details: { Node: `/dev/${node}` } });
  }
  return out;
}

/* ------------------------------ merge & diff ------------------------------ */

/** Combine every method's devices: same id → one entry (union of via/modes, details merged, first name wins). */
export function mergeDevices(...lists: SensedDevice[][]): SensedDevice[] {
  const map = new Map<string, SensedDevice>();
  for (const list of lists) for (const d of list) {
    const hit = map.get(d.id);
    if (!hit) { map.set(d.id, { ...d, via: [...d.via], ...(d.modes ? { modes: [...d.modes] } : {}), ...(d.details ? { details: { ...d.details } } : {}) }); continue; }
    hit.via = [...new Set([...hit.via, ...d.via])];
    if (d.modes?.length) hit.modes = [...new Set([...(hit.modes ?? []), ...d.modes])];
    if (d.details) hit.details = { ...d.details, ...hit.details };
    if (hit.kind === "other" && d.kind !== "other") hit.kind = d.kind;
    for (const k of ["vendor", "vendorId", "productId", "serial"] as const) if (hit[k] === undefined && d[k] !== undefined) (hit as any)[k] = d[k];
  }
  return [...map.values()];
}

/* ------------------------------ Windows ------------------------------ */

/** The PowerShell command whose output parseWinPnp reads (read-only: it only lists present devices). */
export const WIN_PNP_COMMAND = "powershell -NoProfile -Command \"Get-PnpDevice -PresentOnly | Select-Object FriendlyName,Class,InstanceId,Manufacturer,Status | ConvertTo-Json -Compress\"";

/** A Windows device class on an interface (USB\\VID_x&PID_y&MI_nn) → the USB interface class it stands for. */
const WIN_CLASS_IFACE: Record<string, { class: number; subclass: number; protocol: number; name?: string }> = {
  image: { class: 6, subclass: 1, protocol: 1 }, wpd: { class: 6, subclass: 1, protocol: 1, name: "MTP" }, camera: { class: 14, subclass: 1, protocol: 0 },
  media: { class: 1, subclass: 1, protocol: 0 }, audioendpoint: { class: 1, subclass: 2, protocol: 0 }, ports: { class: 2, subclass: 2, protocol: 1 },
  hidclass: { class: 3, subclass: 0, protocol: 0 }, keyboard: { class: 3, subclass: 1, protocol: 1 }, mouse: { class: 3, subclass: 1, protocol: 2 },
  diskdrive: { class: 8, subclass: 6, protocol: 0x50 }, printer: { class: 7, subclass: 1, protocol: 2 }, smartcardreader: { class: 11, subclass: 0, protocol: 0 },
  bluetooth: { class: 0xe0, subclass: 1, protocol: 1 }, net: { class: 2, subclass: 13, protocol: 0 }, androidusbdeviceclass: { class: 0xff, subclass: 0x42, protocol: 1, name: "ADB Interface" },
};

/**
 * `Get-PnpDevice -PresentOnly | ConvertTo-Json` → USB records (one per VID/PID/serial, its MI_nn children folded in as
 * interfaces) plus monitors (DISPLAY\\<PNP><product>\\…). Everything else (PCI, ACPI, software devices) is skipped.
 */
export function parseWinPnp(json: string): { usb: UsbRecord[]; displays: SensedDevice[] } {
  let j: any; try { j = JSON.parse(json.replace(/^\uFEFF/, "")); } catch { return { usb: [], displays: [] }; }
  const rows: any[] = (Array.isArray(j) ? j : j && typeof j === "object" ? [j] : []).slice(0, 4000);
  const usb = new Map<string, UsbRecord & { _ifaces: Map<string, UsbIface> }>(); const displays: SensedDevice[] = [];
  const pending: { key: string; iface: UsbIface; label?: string }[] = []; const disks: { serial: string; name: string }[] = [];
  for (const r of rows) {
    const id = str(r?.InstanceId); if (!id) continue;
    const name = str(r?.FriendlyName); const cls = (str(r?.Class) ?? "").toLowerCase();
    // -PresentOnly: every row is plugged in; "Unknown"/"Error" only means Windows has no working driver for it, so it still counts
    const m = /^USB\\VID_([0-9A-F]{4})&PID_([0-9A-F]{4})(&MI_([0-9A-F]{2}))?\\(.+)$/i.exec(id);
    if (m) {
      const vendorId = parseInt(m[1]!, 16), productId = parseInt(m[2]!, 16);
      const key = `${hex4(vendorId)}:${hex4(productId)}`;
      if (m[3]) { const base = WIN_CLASS_IFACE[cls]; if (base) pending.push({ key, iface: { ...base, ...(name ? { name: base.name ?? name } : {}) }, ...(name && /^(wpd|camera|image)$/.test(cls) ? { label: name } : {}) }); continue; }
      if (cls === "usb" && /hub|host controller/i.test(name ?? "") && vendorId === 0) continue;
      const serial = /&/.test(m[5]!) ? undefined : m[5]!; // "6&1a2b3c&0&2" is a location-derived id, not a serial number
      const rec = usb.get(`${key}:${serial ?? id}`) ?? ({ vendorId, productId, source: "Get-PnpDevice", interfaces: [], _ifaces: new Map<string, UsbIface>() } as UsbRecord & { _ifaces: Map<string, UsbIface> });
      if (name && !/^USB Composite Device$|^USB Input Device$|^USB Mass Storage Device$/i.test(name)) rec.product ??= name;
      if (str(r?.Manufacturer) && !/^\(Standard|Microsoft$|Compatible/i.test(str(r?.Manufacturer)!)) rec.manufacturer ??= str(r?.Manufacturer);
      if (serial) rec.serial = serial;
      const own = WIN_CLASS_IFACE[cls]; if (own) rec._ifaces.set(`${own.class}:${own.subclass}:${own.protocol}`, own);
      if (cls === "usb" && /hub/i.test(name ?? "")) rec.deviceClass = 9;
      if (cls === "usb" && /mass storage/i.test(name ?? "")) rec._ifaces.set("8:6:80", { class: 8, subclass: 6, protocol: 0x50 });
      usb.set(`${key}:${serial ?? id}`, rec);
      continue;
    }
    // the disk of a USB drive: USBSTOR\DISK&VEN_…\<the USB serial>&0 gives the drive its model name
    const st = /^USBSTOR\\[^\\]+\\(.+?)&\d+$/i.exec(id);
    if (st) { if (name) disks.push({ serial: st[1]!, name: name.replace(/\s+USB Device$/i, "") }); continue; }
    const d = /^DISPLAY\\([A-Z]{3})([0-9A-F]{4})\\/i.exec(id);
    if (d && cls === "monitor") {
      const pnp = d[1]!.toUpperCase(); const name2 = name && !/^Generic (PnP|Non-PnP) Monitor$/i.test(name) ? name : `${pnp} display`;
      const tvish = /\btv\b|bravia|vizio|roku|hisense|qled|oled/i.test(name2) || /^(SNY|VIZ|HIS|TCL|HEC|PHL|SHP|TSB)$/.test(pnp);
      displays.push({ id: `display:${pnp}:${d[2]!.toLowerCase()}`, name: name2, kind: tvish ? "tv" : "display", transport: "unknown", via: ["pnp"], details: { "Manufacturer ID": pnp, "Product code": `0x${d[2]!.toLowerCase()}` } });
    }
  }
  // a composite parent is "USB Composite Device"; the phone's or camera's own name sits on its MTP/camera interface
  for (const p of pending) for (const [k, rec] of usb) if (k.startsWith(`${p.key}:`)) { rec._ifaces.set(`${p.iface.class}:${p.iface.subclass}:${p.iface.protocol}`, p.iface); if (p.label) rec.product ??= p.label; }
  for (const dk of disks) for (const rec of usb.values()) if (rec.serial?.toLowerCase() === dk.serial.toLowerCase()) { rec.product ??= dk.name; rec._ifaces.set("8:6:80", { class: 8, subclass: 6, protocol: 0x50 }); }
  const out: UsbRecord[] = [];
  for (const rec of usb.values()) { const { _ifaces, ...r } = rec; r.interfaces = [..._ifaces.values()]; out.push(r); }
  return { usb: out, displays };
}

export interface InventoryDiff { added: SensedDevice[]; removed: SensedDevice[]; changed: { before: SensedDevice; after: SensedDevice; fields: string[] }[] }
/** Hot-plug view between two scans: by id; "changed" lists the fields that differ (name, kind, modes, state). */
export function diffInventory(before: SensedDevice[], after: SensedDevice[]): InventoryDiff {
  const b = new Map(before.map((d) => [d.id, d])); const a = new Map(after.map((d) => [d.id, d]));
  const added = after.filter((d) => !b.has(d.id)); const removed = before.filter((d) => !a.has(d.id));
  const changed: InventoryDiff["changed"] = [];
  for (const [id, x] of a) {
    const y = b.get(id); if (!y) continue;
    const fields: string[] = [];
    if (x.name !== y.name) fields.push("name");
    if (x.kind !== y.kind) fields.push("kind");
    if ((x.modes ?? []).join(",") !== (y.modes ?? []).join(",")) fields.push("modes");
    if ((x.details?.State ?? "") !== (y.details?.State ?? "")) fields.push("state");
    if (fields.length) changed.push({ before: y, after: x, fields });
  }
  return { added, removed, changed };
}

/** Group label + order for display. */
export const KIND_LABEL: Record<DeviceKind, string> = {
  phone: "Phones", tablet: "Tablets", camera: "Cameras", webcam: "Webcams", capture: "Capture devices", display: "Displays", tv: "TVs", "media-player": "Streaming & media players", speaker: "Speakers & audio receivers",
  storage: "Storage", audio: "Audio interfaces", midi: "MIDI", gamepad: "Game controllers", "keyboard-mouse": "Keyboards & mice", hid: "HID devices", serial: "Serial devices", "dev-board": "Dev boards", "debug-probe": "Debug probes",
  printer: "Printers & scanners", network: "Network adapters", bluetooth: "Bluetooth", hub: "Hubs", dock: "Docks & USB-C adapters", smartcard: "Smart cards & security keys", dfu: "Firmware-update mode", other: "Other",
};
export const KIND_ORDER: DeviceKind[] = ["phone", "tablet", "camera", "tv", "display", "media-player", "speaker", "webcam", "capture", "storage", "dock", "audio", "midi", "gamepad", "dev-board", "debug-probe", "serial", "printer", "keyboard-mouse", "hid", "smartcard", "network", "bluetooth", "dfu", "hub", "other"];
