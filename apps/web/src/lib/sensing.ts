/**
 * "Sense connected hardware" in the browser: each method is something the USER allows (and can revoke). Allowing a
 * method triggers that browser API's own permission prompt / chooser; afterwards OmniForge re-reads what the browser
 * already lets this site see and listens for plug/unplug events. Nothing here can see a device the user did not share,
 * and every reading is normalised into @omniforge/core's SensedDevice.
 */
import {
  adbIdentify, adbToSensed, cameraFromFolder, rsaKeyFromJwk, classifyUsb, mergeDevices, parseGamepadId, parseMediaDeviceLabel, readExif, readPtpIdentity, ptpDeviceToSensed, usbVendor,
  type SensedDevice, type UsbIface,
} from "@omniforge/core";
import type { Bridge } from "./bridge";

export type MethodId = "webusb" | "webserial" | "webhid" | "webbluetooth" | "media" | "screens" | "cast" | "midi" | "gamepad" | "nfc" | "folder" | "desktop" | "network";
export interface Support { ok: boolean; reason?: string }
export interface MethodDef {
  id: MethodId; label: string; what: string;
  /** how to take the permission back, beyond turning the switch off */
  revokeHint?: string;
  support(ctx: SenseCtx): Support;
  /** the browser prompt / chooser shown when the user allows the method (runs inside the click) */
  grant?(ctx: SenseCtx): Promise<void>;
  /** what is connected now; `note` explains partial results (a tool that is not installed, a source that failed) */
  collect(ctx: SenseCtx): Promise<SensedDevice[] | { devices: SensedDevice[]; note?: string }>;
  /** live updates; returns an unsubscribe function */
  watch?(ctx: SenseCtx, changed: () => void): () => void;
  /** forget everything the browser remembered for this site (where the API allows it) */
  revoke?(ctx: SenseCtx): Promise<void>;
}
export interface SenseCtx { nav: any; win: any; bridge: Bridge | null }

const hex4 = (n: number) => n.toString(16).padStart(4, "0");
const err = (e: unknown) => (e as Error)?.message ?? String(e);
const noGesture = (e: unknown) => /NotFoundError|AbortError/.test((e as Error)?.name ?? "");

/* ------------------------------ USB (WebUSB) ------------------------------ */

export function usbIfaces(d: any): UsbIface[] {
  const out: UsbIface[] = [];
  for (const c of d?.configurations ?? []) for (const itf of c.interfaces ?? []) for (const a of itf.alternates ?? []) out.push({ class: a.interfaceClass, subclass: a.interfaceSubclass, protocol: a.interfaceProtocol, ...(a.interfaceName ? { name: a.interfaceName } : {}) });
  // one entry per distinct triple+name: alternates of the same interface repeat it
  return out.filter((x, i) => out.findIndex((y) => y.class === x.class && y.subclass === x.subclass && y.protocol === x.protocol && y.name === x.name) === i);
}
export function webUsbToDevice(d: any): SensedDevice {
  const interfaces = usbIfaces(d);
  const c = classifyUsb({ vendorId: d.vendorId, productId: d.productId, deviceClass: d.deviceClass, deviceSubclass: d.deviceSubclass, deviceProtocol: d.deviceProtocol, interfaces, manufacturer: d.manufacturerName || undefined, product: d.productName || undefined, serial: d.serialNumber || undefined });
  const ids = `${hex4(d.vendorId)}:${hex4(d.productId)}`;
  const vendor = d.manufacturerName || c.vendor || usbVendor(d.vendorId);
  return {
    id: `usb:${ids}:${d.serialNumber || d.productName || ids}`, name: d.productName || (vendor ? `${vendor} device` : `USB device ${ids}`), kind: c.kind, transport: "usb", via: ["webusb"],
    ...(vendor ? { vendor } : {}), vendorId: d.vendorId, productId: d.productId, ...(d.serialNumber ? { serial: d.serialNumber } : {}), modes: c.modes, reasons: c.reasons,
    details: { "USB ID": ids, "USB version": `${d.usbVersionMajor}.${d.usbVersionMinor}`, ...(d.opened ? { State: "open" } : {}) },
  };
}

/** Which deep identity read a WebUSB device supports: PTP/MTP (cameras, phones) or ADB (Android with USB debugging). */
export function identifyKind(d: any): "ptp" | "adb" | null {
  const ifs = usbIfaces(d);
  if (ifs.some((i) => i.class === 0xff && i.subclass === 0x42 && i.protocol === 0x01)) return "adb";
  if (ifs.some((i) => (i.class === 6 && i.subclass === 1) || (i.class === 0xff && /mtp/i.test(i.name ?? "")))) return "ptp";
  return null;
}

/** Claim one interface by predicate and hand out a bulk send/receive pair; always released + closed afterwards. */
async function withBulk<T>(d: any, pick: (a: any) => boolean, fn: (io: { send(b: Uint8Array): Promise<void>; receive(n: number): Promise<Uint8Array> }) => Promise<T>): Promise<T> {
  if (!d.opened) await d.open();
  if (!d.configuration) await d.selectConfiguration(d.configurations?.[0]?.configurationValue ?? 1);
  let itf: any, alt: any;
  for (const i of d.configuration.interfaces) for (const a of i.alternates) if (!itf && pick(a)) { itf = i; alt = a; }
  if (!itf) throw new Error("This device has no interface for that request.");
  try { await d.claimInterface(itf.interfaceNumber); }
  catch (e) { throw new Error(`The operating system is using this interface, so the browser cannot (${err(e)}). macOS: quit Image Capture/Photos/Android File Transfer. Windows: the built-in MTP/camera driver holds it. Linux: stop the gvfs MTP/gPhoto volume monitor or adb server. Then try again.`); }
  try {
    if (alt.alternateSetting) await d.selectAlternateInterface(itf.interfaceNumber, alt.alternateSetting);
    const out = alt.endpoints.find((e: any) => e.direction === "out" && e.type === "bulk"); const inn = alt.endpoints.find((e: any) => e.direction === "in" && e.type === "bulk");
    if (!out || !inn) throw new Error("The interface has no bulk endpoints.");
    return await fn({
      send: async (b) => { const r = await d.transferOut(out.endpointNumber, b); if (r.status !== "ok") throw new Error(`USB write ${r.status}`); },
      receive: async (n) => { const r = await d.transferIn(inn.endpointNumber, Math.max(n, inn.packetSize)); if (r.status !== "ok" || !r.data) throw new Error(`USB read ${r.status}`); return new Uint8Array(r.data.buffer, r.data.byteOffset, r.data.byteLength); },
    });
  } finally {
    try { await d.releaseInterface(itf.interfaceNumber); } catch { /* already gone */ }
    try { await d.close(); } catch { /* already closed */ }
  }
}

const ADB_STORAGE_SLOT = "omniforge.adbKey.v1";
/** The browser's ADB key (RSA-2048, made here, kept in this browser's storage; the phone remembers it after "Always allow"). */
async function adbKey(): Promise<JsonWebKey> {
  try { const s = localStorage.getItem(ADB_STORAGE_SLOT); if (s) return JSON.parse(s); } catch { /* storage blocked */ }
  const k = await crypto.subtle.generateKey({ name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-1" }, true, ["sign", "verify"]);
  const jwk = await crypto.subtle.exportKey("jwk", (k as CryptoKeyPair).privateKey);
  try { localStorage.setItem(ADB_STORAGE_SLOT, JSON.stringify(jwk)); } catch { /* the key then lives for this page only */ }
  return jwk;
}
export const forgetAdbKey = () => { try { localStorage.removeItem(ADB_STORAGE_SLOT); } catch { /* blocked */ } };

/** Read a picked device's identity: PTP GetDeviceInfo (+ storages), or the ADB banner (phone shows "Allow USB debugging?" the first time). Read-only. */
export async function identifyUsbDevice(d: any, o: { onPrompt?: () => void } = {}): Promise<SensedDevice> {
  const kind = identifyKind(d);
  const base = webUsbToDevice(d);
  if (kind === "ptp") {
    const id = await withBulk(d, (a) => (a.interfaceClass === 6 && a.interfaceSubclass === 1) || (a.interfaceClass === 0xff && /mtp/i.test(a.interfaceName ?? "")), (io) => readPtpIdentity(io));
    const dev = ptpDeviceToSensed(id.deviceInfo, { vendorId: d.vendorId, productId: d.productId }, id.storages);
    return mergeDevices([{ ...base, ...(dev.kind !== "other" ? { kind: dev.kind } : {}), name: dev.name || base.name, details: { ...base.details, ...dev.details }, modes: [...new Set([...(base.modes ?? []), ...(dev.modes ?? [])])], via: ["webusb", "ptp"] }])[0]!;
  }
  if (kind === "adb") {
    const id = await withBulk(d, (a) => a.interfaceClass === 0xff && a.interfaceSubclass === 0x42 && a.interfaceProtocol === 0x01, async (io) => adbIdentify(io, rsaKeyFromJwk(await adbKey()), { onPrompt: o.onPrompt, timeoutMs: 5_000, promptTimeoutMs: 60_000, keyComment: "omniforge@browser" }));
    const dev = adbToSensed(id, { vendorId: d.vendorId, productId: d.productId, serial: d.serialNumber || undefined, manufacturer: d.manufacturerName || undefined });
    return { ...base, kind: base.kind === "other" || base.kind === "hid" ? dev.kind : base.kind, name: dev.name || base.name, via: ["webusb", "adb"], modes: [...new Set([...(base.modes ?? []), ...(dev.modes ?? [])])], details: { ...base.details, ...dev.details }, reasons: [...(base.reasons ?? []), ...(dev.reasons ?? [])] };
  }
  throw new Error("This device has no camera/phone identity interface (PTP, MTP or ADB).");
}

/* ------------------------------ other browser APIs ------------------------------ */

const hidKind = (d: any): SensedDevice["kind"] => {
  const c = (d.collections ?? []).map((x: any) => `${x.usagePage}:${x.usage}`);
  if (c.some((u: string) => u === "1:4" || u === "1:5")) return "gamepad";
  if (c.some((u: string) => u === "1:6" || u === "1:2")) return "keyboard-mouse";
  return classifyUsb({ vendorId: d.vendorId, productId: d.productId, product: d.productName, interfaces: [{ class: 3, subclass: 0, protocol: 0 }] }).kind;
};
const looksTv = (s: string) => /\b(tv|television|bravia|vizio|roku|hisense|tcl|qled|oled|aquos|regza|viera|webos)\b/i.test(s);

export const METHODS: MethodDef[] = [
  {
    id: "webusb", label: "USB & USB-C (WebUSB)", what: "Phones, cameras, dev boards, docks and other USB devices you pick in the browser's chooser. Can read a camera's or Android phone's identity.",
    revokeHint: "Turning this off makes the browser forget every USB device you shared.",
    support: ({ nav }) => (nav.usb ? { ok: true } : { ok: false, reason: "WebUSB needs Chrome or Edge (desktop or Android). Safari, Firefox and the Mac app's WebKit view don't have it — use the desktop scan instead." }),
    grant: async ({ nav }) => { try { await nav.usb.requestDevice({ filters: [] }); } catch (e) { if (!noGesture(e)) throw e; } },
    collect: async ({ nav }) => (await nav.usb.getDevices()).map(webUsbToDevice),
    watch: ({ nav }, changed) => { nav.usb.addEventListener("connect", changed); nav.usb.addEventListener("disconnect", changed); return () => { nav.usb.removeEventListener("connect", changed); nav.usb.removeEventListener("disconnect", changed); }; },
    revoke: async ({ nav }) => { for (const d of await nav.usb.getDevices()) await d.forget?.().catch(() => {}); },
  },
  {
    id: "webserial", label: "Serial ports (Web Serial)", what: "USB-serial boards (Arduino, ESP32, Pico), modems and old phones/cameras with serial-over-USB.",
    revokeHint: "Turning this off makes the browser forget every port you shared.",
    support: ({ nav }) => (nav.serial ? { ok: true } : { ok: false, reason: "Web Serial needs Chrome or Edge on desktop (Android: Chrome 138+ over USB-OTG/Bluetooth)." }),
    grant: async ({ nav }) => { try { await nav.serial.requestPort(); } catch (e) { if (!noGesture(e)) throw e; } },
    collect: async ({ nav }) => (await nav.serial.getPorts()).map((p: any, i: number) => {
      const info = p.getInfo?.() ?? {}; const vid = info.usbVendorId as number | undefined; const pid = info.usbProductId as number | undefined;
      const c = vid !== undefined ? classifyUsb({ vendorId: vid, productId: pid, interfaces: [{ class: 2, subclass: 2, protocol: 1 }] }) : null;
      const vendor = vid !== undefined ? usbVendor(vid) : undefined;
      return { id: vid !== undefined ? `usb:${hex4(vid)}:${hex4(pid ?? 0)}:serial${i}` : `serial:${info.bluetoothServiceClassId ?? i}`, name: vendor ? `${vendor} serial port` : info.bluetoothServiceClassId ? "Bluetooth serial port" : "Serial port", kind: c?.kind === "dev-board" ? "dev-board" : "serial", transport: vid !== undefined ? "usb" : info.bluetoothServiceClassId ? "bluetooth" : "unknown", via: ["webserial"], ...(vendor ? { vendor } : {}), ...(vid !== undefined ? { vendorId: vid } : {}), ...(pid !== undefined ? { productId: pid } : {}), details: vid !== undefined ? { "USB ID": `${hex4(vid)}:${hex4(pid ?? 0)}` } : {} } satisfies SensedDevice;
    }),
    watch: ({ nav }, changed) => { nav.serial.addEventListener("connect", changed); nav.serial.addEventListener("disconnect", changed); return () => { nav.serial.removeEventListener("connect", changed); nav.serial.removeEventListener("disconnect", changed); }; },
    revoke: async ({ nav }) => { for (const p of await nav.serial.getPorts()) await p.forget?.().catch(() => {}); },
  },
  {
    id: "webhid", label: "HID (WebHID)", what: "Game controllers, macro pads, drawing tablets, UPS units and other HID gadgets (keyboards and mice are hidden by the browser).",
    revokeHint: "Turning this off makes the browser forget every HID device you shared.",
    support: ({ nav }) => (nav.hid ? { ok: true } : { ok: false, reason: "WebHID needs Chrome or Edge on desktop." }),
    grant: async ({ nav }) => { try { await nav.hid.requestDevice({ filters: [] }); } catch (e) { if (!noGesture(e)) throw e; } },
    collect: async ({ nav }) => (await nav.hid.getDevices()).map((d: any) => ({ id: `usb:${hex4(d.vendorId)}:${hex4(d.productId)}:${d.productName}`, name: d.productName || "HID device", kind: hidKind(d), transport: "usb", via: ["webhid"], vendorId: d.vendorId, productId: d.productId, ...(usbVendor(d.vendorId) ? { vendor: usbVendor(d.vendorId) } : {}), details: { "USB ID": `${hex4(d.vendorId)}:${hex4(d.productId)}` } }) satisfies SensedDevice),
    watch: ({ nav }, changed) => { nav.hid.addEventListener("connect", changed); nav.hid.addEventListener("disconnect", changed); return () => { nav.hid.removeEventListener("connect", changed); nav.hid.removeEventListener("disconnect", changed); }; },
    revoke: async ({ nav }) => { for (const d of await nav.hid.getDevices()) await d.forget?.().catch(() => {}); },
  },
  {
    id: "webbluetooth", label: "Bluetooth LE (Web Bluetooth)", what: "Bluetooth Low Energy gadgets you pick: watches, sensors, heart-rate straps, smart lights.",
    revokeHint: "Turning this off makes the browser forget the Bluetooth devices you shared (where it supports forgetting).",
    support: ({ nav }) => (nav.bluetooth ? { ok: true } : { ok: false, reason: "Web Bluetooth needs Chrome or Edge (desktop or Android)." }),
    grant: async ({ nav }) => { try { await nav.bluetooth.requestDevice({ acceptAllDevices: true }); } catch (e) { if (!noGesture(e)) throw e; } },
    collect: async ({ nav }) => (nav.bluetooth.getDevices ? await nav.bluetooth.getDevices() : []).map((d: any) => ({ id: `ble:${d.id}`, name: d.name || "Bluetooth device", kind: "bluetooth", transport: "bluetooth", via: ["webbluetooth"], details: { State: d.gatt?.connected ? "connected" : "remembered" } }) satisfies SensedDevice),
    revoke: async ({ nav }) => { for (const d of nav.bluetooth.getDevices ? await nav.bluetooth.getDevices() : []) await d.forget?.().catch(() => {}); },
  },
  {
    id: "media", label: "Cameras & microphones", what: "Webcams, capture cards (an HDMI capture stick shows a TV, console or old camcorder), USB/Bluetooth microphones and speakers. USB IDs come from the labels Chrome adds.",
    revokeHint: "To take back camera/microphone access, use the site settings in your browser's address bar.",
    support: ({ nav }) => (nav.mediaDevices?.enumerateDevices ? { ok: true } : { ok: false, reason: "This browser cannot list media devices (needs HTTPS)." }),
    grant: async ({ nav }) => { const s = await nav.mediaDevices.getUserMedia({ video: true, audio: true }).catch(() => nav.mediaDevices.getUserMedia({ video: true })); for (const t of s.getTracks()) t.stop(); },
    collect: async ({ nav }) => {
      const list: any[] = await nav.mediaDevices.enumerateDevices();
      const out: SensedDevice[] = [];
      for (const m of list) {
        if (!m.label || m.deviceId === "default" || m.deviceId === "communications") continue; // unlabeled = not yet allowed
        const p = parseMediaDeviceLabel(m.label);
        const kind: SensedDevice["kind"] = m.kind === "videoinput" ? (/capture|hdmi|cam link|usb3\.?0? video|usb video/i.test(p.name) ? "capture" : "webcam") : m.kind === "audiooutput" ? "speaker" : "audio";
        const builtIn = /built-?in|facetime|integrated|internal/i.test(p.name);
        out.push({ id: p.vendorId !== undefined ? `usb:${hex4(p.vendorId)}:${hex4(p.productId ?? 0)}:${m.kind}:${p.name}` : `media:${m.kind}:${m.groupId || p.name}`, name: p.name, kind, transport: builtIn ? "internal" : p.vendorId !== undefined ? "usb" : /bluetooth|airpods|buds/i.test(p.name) ? "bluetooth" : "unknown", via: ["media"], ...(p.vendorId !== undefined ? { vendorId: p.vendorId, vendor: usbVendor(p.vendorId) } : {}), ...(p.productId !== undefined ? { productId: p.productId } : {}), details: { Type: m.kind === "videoinput" ? "camera" : m.kind === "audioinput" ? "microphone" : "speaker/headphones", ...(p.vendorId !== undefined ? { "USB ID": `${hex4(p.vendorId)}:${hex4(p.productId ?? 0)}` } : {}) } });
      }
      return out;
    },
    watch: ({ nav }, changed) => { nav.mediaDevices.addEventListener("devicechange", changed); return () => nav.mediaDevices.removeEventListener("devicechange", changed); },
  },
  {
    id: "screens", label: "Displays & TVs (Window Management)", what: "Every screen attached to this computer — monitors and TVs over HDMI, DisplayPort or USB-C — with names, sizes and which one is built in.",
    revokeHint: "To take back window-management access, use the site settings in your browser's address bar.",
    support: ({ win }) => (win.getScreenDetails ? { ok: true } : { ok: false, reason: "The Window Management API needs Chrome or Edge on desktop. This browser only reports the current screen." }),
    grant: async ({ win }) => { await win.getScreenDetails(); },
    collect: async ({ win }) => {
      const d = await win.getScreenDetails();
      return d.screens.map((s: any, i: number) => ({ id: `screen:${s.label || i}:${s.width}x${s.height}`, name: s.label || (s.isInternal ? "Built-in display" : `Display ${i + 1}`), kind: !s.isInternal && looksTv(s.label ?? "") ? "tv" : "display", transport: s.isInternal ? "internal" : "unknown", via: ["screens"], details: { Size: `${s.width} × ${s.height}`, "Pixel ratio": String(s.devicePixelRatio), ...(s.isPrimary ? { Primary: "yes" } : {}), ...(s.isInternal ? { "Built in": "yes" } : {}), "Color depth": `${s.colorDepth}-bit` } }) satisfies SensedDevice);
    },
    watch: ({ win }, changed) => { let det: any; let off = false; void win.getScreenDetails().then((d: any) => { if (off) return; det = d; d.addEventListener("screenschange", changed); }).catch(() => {}); return () => { off = true; det?.removeEventListener("screenschange", changed); }; },
  },
  {
    id: "cast", label: "Cast-capable TVs (Presentation / Remote Playback)", what: "Whether a Chromecast, smart TV or other cast receiver is reachable from this browser. The browser reports only yes/no, never names.",
    support: ({ win }) => (win.PresentationRequest ? { ok: true } : { ok: false, reason: "The Presentation API needs Chrome or Edge." }),
    collect: async ({ win }) => {
      const out: SensedDevice[] = [];
      try { const a = await new win.PresentationRequest(["about:blank"]).getAvailability(); if (a.value) out.push({ id: "cast:presentation", name: "A cast-capable display is available", kind: "tv", transport: "network", via: ["cast"], details: { Source: "Presentation API" } }); } catch { /* not allowed here */ }
      return out;
    },
  },
  {
    id: "midi", label: "MIDI instruments", what: "USB and Bluetooth MIDI keyboards, drum pads, synths and controllers.",
    revokeHint: "To take back MIDI access, use the site settings in your browser's address bar.",
    support: ({ nav }) => (nav.requestMIDIAccess ? { ok: true } : { ok: false, reason: "Web MIDI is not available in this browser." }),
    grant: async ({ nav }) => { await nav.requestMIDIAccess({ sysex: false }); },
    collect: async ({ nav }) => {
      const a = await nav.requestMIDIAccess({ sysex: false }); const byName = new Map<string, SensedDevice>();
      for (const [dir, map] of [["in", a.inputs], ["out", a.outputs]] as const) for (const p of map.values()) {
        const key = `${p.manufacturer ?? ""}|${p.name ?? ""}`; const prev = byName.get(key);
        if (prev) { prev.details!.Ports = `${prev.details!.Ports}, ${dir}`; continue; }
        byName.set(key, { id: `midi:${key}`, name: p.name || "MIDI device", kind: "midi", transport: /bluetooth|ble/i.test(p.name ?? "") ? "bluetooth" : "unknown", via: ["midi"], ...(p.manufacturer ? { vendor: p.manufacturer } : {}), details: { Ports: dir, State: p.state } });
      }
      return [...byName.values()];
    },
    watch: ({ nav }, changed) => { let acc: any; let off = false; void nav.requestMIDIAccess({ sysex: false }).then((a: any) => { if (off) return; acc = a; a.addEventListener("statechange", changed); }).catch(() => {}); return () => { off = true; acc?.removeEventListener("statechange", changed); }; },
  },
  {
    id: "gamepad", label: "Game controllers", what: "USB and Bluetooth controllers (Xbox, PlayStation, Switch, 8BitDo…). Press any button on the controller once so the browser shows it.",
    support: ({ nav }) => (nav.getGamepads ? { ok: true } : { ok: false, reason: "The Gamepad API is not available here." }),
    collect: async ({ nav }) => [...(nav.getGamepads() ?? [])].filter(Boolean).map((g: any) => { const p = parseGamepadId(g.id); return { id: p.vendorId !== undefined ? `usb:${hex4(p.vendorId)}:${hex4(p.productId ?? 0)}:pad${g.index}` : `gamepad:${g.index}:${p.name}`, name: p.name, kind: "gamepad", transport: "unknown", via: ["gamepad"], ...(p.vendorId !== undefined ? { vendorId: p.vendorId, vendor: usbVendor(p.vendorId) } : {}), ...(p.productId !== undefined ? { productId: p.productId } : {}), details: { Buttons: String(g.buttons.length), Axes: String(g.axes.length), Mapping: g.mapping || "non-standard" } } satisfies SensedDevice; }),
    watch: ({ win }, changed) => { win.addEventListener("gamepadconnected", changed); win.addEventListener("gamepaddisconnected", changed); return () => { win.removeEventListener("gamepadconnected", changed); win.removeEventListener("gamepaddisconnected", changed); }; },
    watch: ({ win }, changed) => { win.addEventListener("gamepadconnected", changed); win.addEventListener("gamepaddisconnected", changed); return () => { win.removeEventListener("gamepadconnected", changed); win.removeEventListener("gamepaddisconnected", changed); }; },
  },
  {
    id: "nfc", label: "NFC tags (Web NFC)", what: "Tap an NFC tag, card or phone to the back of an Android phone to read its serial number and NDEF records.",
    revokeHint: "To take back NFC access, use the site settings in your browser.",
    support: ({ win }) => (win.NDEFReader ? { ok: true } : { ok: false, reason: "Web NFC works only in Chrome on Android." }),
    collect: async () => [],
  },
  {
    id: "folder", label: "Memory card or phone folder (photo metadata)", what: "Pick a camera's SD card, a phone's DCIM folder or any photo folder: the camera and phone models that took the photos are read from EXIF. Nothing is uploaded.",
    support: ({ win }) => (win.showDirectoryPicker || typeof document !== "undefined" ? { ok: true } : { ok: false, reason: "No folder picker here." }),
    collect: async () => [],
  },
  {
    id: "desktop", label: "This computer's own device list (desktop app)", what: "The Mac app lists every USB/USB-C device (with interfaces), displays and TVs with EDID, cameras, Bluetooth, Thunderbolt docks, Android phones (adb/fastboot), iPhones (libimobiledevice) and PTP cameras (gphoto2).",
    support: ({ bridge }) => (!bridge ? { ok: false, reason: "Needs the OmniForge desktop app (or this browser paired with it — then tick “Connected hardware” for this site in the app's Integrations → Pair a browser)." } : { ok: true }),
    collect: async ({ bridge }) => {
      const r = await bridge!.get<{ devices: SensedDevice[]; sources: { label: string; ok: boolean; note?: string; install?: string }[] }>("/bridge/devices");
      // say which sources could not look, and how to fix it (e.g. "adb is not installed — brew install --cask android-platform-tools")
      const gaps = (r.sources ?? []).filter((x) => !x.ok && x.note).map((x) => `${x.label}: ${x.note}${x.install ? ` — install with: ${x.install}` : ""}`);
      return { devices: r.devices, ...(gaps.length ? { note: gaps.join(" · ") } : {}) };
    },
  },
  {
    id: "network", label: "TVs & media devices on your network (desktop app)", what: "Smart TVs, Chromecast/Google TV, AirPlay, Roku, Fire TV, Sonos and printers that announce themselves with UPnP/DLNA (SSDP) or Bonjour (mDNS). Runs only when you press Scan.",
    support: ({ bridge }) => (!bridge ? { ok: false, reason: "Browsers cannot send multicast discovery; needs the OmniForge desktop app (or this browser paired with it)." } : { ok: true }),
    collect: async () => [],
  },
];
export const methodById = (id: MethodId) => METHODS.find((m) => m.id === id)!;

/* ------------------------------ folder EXIF ------------------------------ */

const PHOTO = /\.(jpe?g|heic|heif|tiff?|dng|cr2|cr3|nef|arw|orf|rw2|raf|pef|srw)$/i;
/** Read the first 256 KB of up to `limit` photos (metadata lives at the start) and group by camera. */
export async function camerasFromFiles(files: { path: string; file: Blob }[], limit = 400): Promise<{ devices: SensedDevice[]; scanned: number; withExif: number }> {
  const picked = files.filter((f) => PHOTO.test(f.path)).slice(0, limit);
  const rows: { path: string; exif: ReturnType<typeof readExif> }[] = [];
  for (const f of picked) { try { rows.push({ path: f.path, exif: readExif(new Uint8Array(await f.file.slice(0, 256 * 1024).arrayBuffer())) }); } catch { rows.push({ path: f.path, exif: null }); } }
  // folder names alone are hints too (100CANON, 100APPLE…), even for videos
  for (const f of files) if (!PHOTO.test(f.path) && rows.length < limit && /\/(\d{3}[A-Z_]{5}|DCIM\/Camera)\//i.test(`/${f.path}`)) rows.push({ path: f.path, exif: null });
  return { devices: cameraFromFolder(rows), scanned: picked.length, withExif: rows.filter((r) => r.exif).length };
}
/** Walk a directory handle (File System Access API), depth- and count-limited. */
export async function filesFromDirectory(dir: any, max = 4000): Promise<{ path: string; file: File }[]> {
  const out: { path: string; file: File }[] = [];
  const walk = async (d: any, prefix: string, depth: number) => {
    if (depth > 6 || out.length >= max) return;
    for await (const [name, h] of d.entries()) {
      if (out.length >= max) return;
      if (name.startsWith(".")) continue;
      if (h.kind === "file") { if (PHOTO.test(name) || /^\d{3}[A-Z_]{5}$/i.test(prefix.split("/").slice(-2, -1)[0] ?? "")) out.push({ path: `${prefix}${name}`, file: await h.getFile() }); }
      else await walk(h, `${prefix}${name}/`, depth + 1);
    }
  };
  await walk(dir, `${dir.name}/`, 0);
  return out;
}
