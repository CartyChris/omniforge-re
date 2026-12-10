/**
 * USB device recognition (pure, isomorphic): a curated vendor table, a classifier that turns descriptor facts into a
 * `DeviceKind` + operating modes with plain-word reasons, and parsers for the USB IDs that browsers leak into
 * media-device labels and gamepad ids.
 *
 * Every vendor ID below is checked by `test/devices-usb.test.ts` against a fixture generated from usb.ids
 * (`scripts/devices/usb_vendor_fixture.py`); the two IDs that usb.ids does not list yet carry their source inline.
 */
import type { DeviceKind, UsbClassification, UsbFacts, UsbIface } from "./types";

/**
 * USB vendor ID → short display name. Curated for recognising consumer hardware (phones, cameras, capture, docks,
 * audio, controllers, storage, dev boards, probes, radios, printers, security keys, hubs). Short names, not legal names.
 * Keep keys as `0x` + 4 lowercase hex digits, one entry per ID: the fixture script parses this block.
 */
export const USB_VENDORS: Record<number, string> = {
  // ── Phones & tablets ──
  0x05ac: "Apple",
  0x04e8: "Samsung",
  0x18d1: "Google",
  0x0bb4: "HTC",
  0x22b8: "Motorola",
  0x17ef: "Lenovo",
  0x2006: "Lenovo (mobile)",
  0x1004: "LG",
  0x054c: "Sony",
  0x0fce: "Sony Mobile",
  0x2717: "Xiaomi",
  0x2a70: "OnePlus",
  0x12d1: "Huawei",
  0x22d9: "OPPO",
  0x19d2: "ZTE",
  0x0421: "Nokia",
  0x2e04: "HMD Global",
  0x0b05: "ASUS",
  0x0fca: "BlackBerry",
  0x0830: "Palm",
  0x2ae5: "Fairphone",
  0x2a45: "Meizu",
  0x1bbb: "Alcatel (TCL)",
  0x0409: "NEC",
  0x04dd: "Sharp",
  0x1949: "Amazon",
  0x0489: "Foxconn",
  0x0e8d: "MediaTek",
  0x05c6: "Qualcomm",
  0x1f3a: "Allwinner",
  0x2207: "Rockchip",
  // ── Cameras ──
  0x04a9: "Canon",
  0x04b0: "Nikon",
  0x04cb: "Fujifilm",
  0x07b4: "Olympus",
  0x04da: "Panasonic",
  0x0a17: "Pentax",
  0x25fb: "Pentax Ricoh Imaging",
  0x05ca: "Ricoh",
  0x1a98: "Leica",
  0x040a: "Kodak",
  0x07cf: "Casio",
  0x0546: "Polaroid",
  0x2672: "GoPro",
  0x4255: "GoPro",
  0x2ca3: "DJI",
  0x1edb: "Blackmagic Design",
  // ── Webcams & capture ──
  0x046d: "Logitech",
  0x045e: "Microsoft",
  0x1532: "Razer",
  0x07ca: "AVerMedia",
  0x0fd9: "Elgato",
  0x534d: "MacroSilicon",
  0x0c45: "Microdia (Sonix)",
  0x1bcf: "Sunplus Innovation",
  0x04fc: "Sunplus",
  0x0ac8: "Z-Star Microelectronics",
  0x05e1: "Syntek",
  0x1e4e: "Cubeternet",
  0x1871: "Aveo",
  0x2040: "Hauppauge",
  0x07d0: "Dazzle",
  0x0900: "Pinnacle",
  0xeb1a: "eMPIA",
  0x04f2: "Chicony",
  0x0408: "Quanta",
  // ── Displays, docks, USB-C silicon ──
  0x17e9: "DisplayLink",
  0x413c: "Dell",
  0x03f0: "HP",
  0x043e: "LG (monitors)",
  0x04a5: "BenQ",
  0x0502: "Acer",
  0x1e91: "OWC",
  0x050d: "Belkin",
  0x2230: "Plugable",
  0x14b0: "StarTech.com",
  0x1048: "Targus",
  0x047d: "Kensington",
  0x2109: "VIA Labs",
  0x05e3: "Genesys Logic",
  0x0bda: "Realtek",
  0x174c: "ASMedia",
  0x1d5c: "Fresco Logic",
  0x06cb: "Synaptics",
  0x04b4: "Cypress",
  0x04d8: "Microchip",
  0x0424: "Microchip (SMSC)",
  0x0451: "Texas Instruments",
  0x0955: "NVIDIA",
  // ── Audio & MIDI ──
  0x1235: "Focusrite-Novation",
  0x1397: "Behringer",
  0x0582: "Roland",
  0x0499: "Yamaha",
  0x0944: "Korg",
  0x17cc: "Native Instruments",
  0x0763: "M-Audio",
  0x09e8: "Akai Professional",
  0x194f: "PreSonus",
  0x07fd: "MOTU",
  0x2a39: "RME",
  0x0a4e: "Steinberg",
  0x1c75: "Arturia",
  0x14ed: "Shure",
  0x19f7: "Rode",
  0xb58e: "Blue Microphones",
  0x1395: "Sennheiser",
  0x05fc: "Harman",
  0x05a7: "Bose",
  0x1686: "Zoom",
  0x0644: "TEAC (TASCAM)",
  0x0e41: "Line 6",
  0x1935: "Elektron",
  0x2367: "Teenage Engineering",
  0x0dba: "Digidesign (Avid)",
  0x0c60: "Apogee",
  0x1220: "TC Electronic",
  0x2662: "Moog",
  0x0909: "Audio-Technica",
  0x041e: "Creative",
  0x047f: "Plantronics (Poly)",
  0x095d: "Polycom",
  0x0b0e: "GN Netcom (Jabra)",
  0x6993: "Yealink",
  0x0d8c: "C-Media",
  0x10f5: "Turtle Beach",
  0x1038: "SteelSeries",
  0x1b1c: "Corsair",
  0x1e7d: "ROCCAT",
  // ── Game controllers ──
  0x057e: "Nintendo",
  0x28de: "Valve",
  0x2dc8: "8BitDo",
  0x0e6f: "PDP",
  0x0f0d: "Hori",
  0x0738: "Mad Catz",
  0x044f: "Thrustmaster",
  0x146b: "BigBen (Nacon)",
  0x06a3: "Saitek",
  0x2e24: "Hyperkin",
  // ── Storage ──
  0x0781: "SanDisk",
  0x1058: "Western Digital",
  0x0bc2: "Seagate",
  0x0477: "Seagate",
  0x0951: "Kingston",
  0x8564: "Transcend",
  0x05dc: "Lexar",
  0x0930: "Toshiba",
  0x154b: "PNY",
  0x152d: "JMicron",
  0x059f: "LaCie",
  0x18a5: "Verbatim",
  0x090c: "Silicon Motion",
  0x13fe: "Phison",
  0x058f: "Alcor Micro",
  0x13fd: "Initio",
  0x125f: "ADATA",
  0x0dd8: "Netac",
  0x0411: "Buffalo",
  0x0634: "Micron (Crucial)",
  // ── Dev boards & USB-serial ──
  0x2341: "Arduino",
  0x2a03: "Arduino (.org)",
  // 0x303a is not in usb.ids 2024.03.18. Source: Espressif's own esptool-js (in this repo's lockfile, lib/esploader.js:
  // `ESPRESSIF_VID = 0x303a`, "Espressif USB vendor ID used by native USB-Serial/JTAG and USB-OTG") and Espressif's
  // PID registry github.com/espressif/usb-pids ("Espressif's USB VID 0x303A").
  0x303a: "Espressif",
  0x10c4: "Silicon Labs",
  0x1a86: "QinHeng (WCH)",
  0x0403: "FTDI",
  0x067b: "Prolific",
  // 0x2e8a is not in usb.ids 2024.03.18. Source: Raspberry Pi's PID registry github.com/raspberrypi/usb-pid
  // ("Raspberry Pi USB VID 0x2E8A") and the RP2040 datasheet, whose boot ROM enumerates as 2E8A:0003 ("RP2 Boot").
  0x2e8a: "Raspberry Pi",
  0x239a: "Adafruit",
  0x2886: "Seeed",
  0x1ffb: "Pololu",
  0x16c0: "Van Ooijen (Teensy, V-USB)",
  0x15ba: "Olimex",
  0x1915: "Nordic Semiconductor",
  0x0483: "STMicroelectronics",
  0x1fc9: "NXP",
  0x0d28: "NXP (Arm mbed DAPLink)",
  0x03eb: "Atmel",
  0x2047: "Texas Instruments (MSP430)",
  0x1cbe: "Luminary Micro (TI)",
  0x1209: "pid.codes (open hardware)",
  0x0525: "Netchip (Linux USB gadget)",
  0x1d6b: "Linux Foundation",
  // ── Debug probes ──
  0x1366: "SEGGER",
  0xc251: "Keil (Arm)",
  0x1d50: "OpenMoko (open hardware)",
  // ── TVs & streaming ──
  0x0471: "Philips",
  0x109b: "Hisense",
  // ── Bluetooth, Wi-Fi, Ethernet, cellular ──
  0x8087: "Intel",
  0x8086: "Intel",
  0x0a5c: "Broadcom",
  0x0cf3: "Qualcomm Atheros",
  0x0a12: "CSR (Cambridge Silicon Radio)",
  0x148f: "Ralink",
  0x1286: "Marvell",
  0x2357: "TP-Link",
  0x0846: "Netgear",
  0x2001: "D-Link",
  0x7392: "Edimax",
  0x13b1: "Linksys",
  0x13d3: "IMC Networks",
  0x04ca: "Lite-On",
  0x0b95: "ASIX",
  0x0a46: "Davicom",
  0x2c7c: "Quectel",
  0x1199: "Sierra Wireless",
  0x1e0e: "Qualcomm / Option",
  // ── Printers & label makers ──
  0x04b8: "Epson",
  0x04f9: "Brother",
  0x043d: "Lexmark",
  0x0a5f: "Zebra",
  0x0924: "Xerox",
  0x0482: "Kyocera",
  0x0922: "Dymo",
  // ── Smart cards & security keys ──
  0x1050: "Yubico",
  0x096e: "Feitian",
  0x08e6: "Gemalto (Thales)",
  0x04e6: "SCM Microsystems (Identiv)",
  0x076b: "OmniKey (HID Global)",
  0x072f: "ACS",
  0x20a0: "Clay Logic (Nitrokey)",
  0x2c97: "Ledger",
  0x534c: "SatoshiLabs (Trezor)",
  // ── Hubs ──
  0x1a40: "Terminus",
  // ── Input, wearables, XR, misc ──
  0x056a: "Wacom",
  0x28bd: "XP-Pen",
  0x046a: "Cherry",
  0x04d9: "Holtek",
  0x04f3: "Elan",
  0x091e: "Garmin",
  0x2687: "Fitbit",
  0x0da4: "Polar",
  0x1493: "Suunto",
  0x2237: "Kobo",
  0x2833: "Oculus (Meta)",
  0x0e0f: "VMware",
};

/** Short vendor name for a USB vendor ID, from the curated table. */
export function usbVendor(vid?: number): string | undefined {
  if (vid === undefined || !Number.isInteger(vid)) return undefined;
  return Object.prototype.hasOwnProperty.call(USB_VENDORS, vid) ? USB_VENDORS[vid] : undefined;
}

// ── Vendor groups used by the classifier ──

/** Phone/tablet makers: a still-image (PTP) or MTP interface from one of these is a phone, not a camera. */
const PHONE_MAKERS = new Set([0x05ac, 0x04e8, 0x18d1, 0x0bb4, 0x22b8, 0x17ef, 0x2006, 0x1004, 0x0fce, 0x2717, 0x2a70, 0x12d1, 0x22d9, 0x19d2, 0x0421, 0x2e04, 0x0b05, 0x0fca, 0x0830, 0x2ae5, 0x2a45, 0x1bbb, 0x04dd, 0x1949, 0x0e8d, 0x05c6]);
/** Phone makers whose USB networking (RNDIS/ECM/NCM) is an Android phone tethering. Apple, Lenovo and ASUS are left out: their NCM/ECM is usually a Mac link or a dock's Ethernet. */
const TETHERING_PHONE_MAKERS = new Set([...PHONE_MAKERS].filter((v) => ![0x05ac, 0x17ef, 0x0b05, 0x04dd].includes(v)));
/** Camera makers: a PTP interface from these is a camera; UVC from these is a camera in USB-streaming mode. */
const CAMERA_MAKERS = new Set([0x04a9, 0x04b0, 0x04cb, 0x07b4, 0x04da, 0x0a17, 0x25fb, 0x05ca, 0x1a98, 0x040a, 0x07cf, 0x0546, 0x054c, 0x2672, 0x4255, 0x2ca3, 0x1edb]);
/** Capture-card makers: their UVC devices are HDMI/SDI capture, not webcams. */
const CAPTURE_MAKERS = new Set([0x534d, 0x0fd9, 0x07ca, 0x1edb, 0x2040, 0x07d0, 0x0900, 0xeb1a]);
/** Vendors whose HID devices are game controllers (they make little else that is HID). */
const GAMEPAD_MAKERS = new Set([0x057e, 0x28de, 0x2dc8, 0x0e6f, 0x0f0d, 0x0738, 0x044f, 0x146b, 0x06a3, 0x2e24]);
/** Sony gamepad PIDs (as labelled in usb.ids): DualShock 3, DualShock 4 v1/v2, DS4 wireless adapter, DualSense, DualSense Edge. */
const SONY_GAMEPAD_PIDS = new Set([0x0268, 0x05c4, 0x09cc, 0x0ba0, 0x0ce6, 0x0df2]);
/** Board makers: anything they ship (serial, UF2 drive, MIDI, HID) is a dev board. */
const BOARD_MAKERS = new Set([0x2341, 0x2a03, 0x303a, 0x2e8a, 0x239a, 0x2886, 0x1ffb, 0x16c0, 0x15ba, 0x1915]);
/** Microcontroller vendors whose CDC serial ports are usually a dev kit's or firmware's own port. */
const MCU_VENDORS = new Set([0x0483, 0x04d8, 0x1fc9, 0x0d28, 0x03eb, 0x2047, 0x1cbe, 0x1209, 0x10c4]);
/** USB-serial bridge chip vendors (FTDI, Silicon Labs CP210x, WCH CH34x, Prolific PL2303). */
const SERIAL_BRIDGES: Record<number, string> = { 0x0403: "FTDI", 0x10c4: "CP210x", 0x1a86: "CH34x", 0x067b: "PL2303" };
/** Media players that speak MTP without being phones (SanDisk Sansa/Clip, Microsoft Zune). */
const MTP_PLAYER_MAKERS = new Set([0x0781, 0x045e, 0x041e]);
/** Security-key vendors: their HID/CCID devices are tokens, not keyboards. */
const SECURITY_KEY_MAKERS = new Set([0x1050, 0x096e, 0x08e6, 0x04e6, 0x076b, 0x072f, 0x20a0, 0x2c97, 0x534c]);

/** Apple PIDs in firmware-restore modes, as labelled in usb.ids ("(DFU mode)", "(WTF mode)", "[Recovery Mode]"). */
const APPLE_DFU_PIDS = new Set([0x1223, 0x1224, 0x1225, 0x1227, 0x1231, 0x1240, 0x1255]);
const APPLE_WTF_PIDS = new Set([0x1242, 0x1243, 0x1245, 0x1246]);
const APPLE_RECOVERY_PIDS = new Set([0x1281]);
/** ST-LINK PIDs under 0x0483 (V1, V2, V2-1, V3 and its bootloader) — the set OpenOCD's stlink.cfg lists. */
const STLINK_PIDS = new Set([0x3744, 0x3748, 0x374b, 0x374d, 0x374e, 0x374f, 0x3752, 0x3753, 0x3754]);

const hex4 = (n: number) => n.toString(16).padStart(4, "0");

const RX = {
  mtp: /\bMTP\b/i,
  tablet: /\bipad\b|\btablet\b|\bgalaxy tab\b|\bmediapad\b|\bmatepad\b|\bnexus (?:7|9|10)\b|\bkindle\b|\bfire\b(?!\s*tv)|\blenovo tab\b|\btab [a-z]?\d/i,
  mediaPlayer: /\bapple ?tv\b|\bipod\b|\bfire ?tv\b|\bchromecast\b|\bgoogle tv\b|\bandroid tv\b|\bshield\b|\bstreaming stick\b/i,
  headset: /\bquest\b|\boculus\b/i,
  capture: /captur|\bhdmi\b|\busb ?3(?:\.0)? ?video\b|\bcam ?link\b|\bgrabber\b|\bsdi\b|\bvideo ?capture\b|\bezcap\b/i,
  webcamName: /\bwebcam\b|\bfacecam\b|\bweb ?camera\b/i,
  dock: /\bdock\b|\bdocking\b|\bstation\b|\bhub\b|\bmultiport\b|\badapter\b/i,
  display: /\bmonitor\b|\bdisplay\b|\bscreen\b|\bultrafine\b|\bultragear\b/i,
  gamepad: /\bgame ?pad\b|\bjoystick\b|\bjoy-?con\b|\bdualshock\b|\bdualsense\b|\bxbox\b|\b(?:game|wireless|pro|steam|switch|ps[2-5]|playstation|8bitdo|nintendo)\s+controller\b|\bfight ?stick\b|\barcade ?stick\b|\bracing wheel\b/i,
  securityKey: /\bfido\b|\bu2f\b|\bsecurity key\b|\byubikey\b|\bpasskey\b|\bccid\b|\bsmart ?card\b|\bnitrokey\b/i,
  modem: /\bmodem\b|\bdongle\b|\bhilink\b|\blte\b|\b[45]g\b|\bmobile broadband\b|\bwwan\b/i,
  probeStrong: /\bj-?link\b|\bst-?link\b|\bcmsis-?dap\b|\bdaplink\b|\bblack ?magic ?probe\b|\bdebug ?probe\b/i,
  probeWeak: /\bjtag\b|\bswd\b|\bdebugger\b|\bprogrammer\b/i,
  keyboardMouse: /\bkeyboard\b|\bmouse\b|\btrackpad\b|\btrackball\b|\btouchpad\b|\bkeypad\b/i,
  printer: /\bprinter\b|\blabel ?writer\b|\blaserjet\b|\bdeskjet\b|\bofficejet\b|\bpixma\b/i,
  network: /\bethernet\b|\blan\b|\bgigabit\b|\b2\.5g\b|\bwlan\b|\b802\.11|\bwi-?fi\b|\bwireless lan\b/i,
  bluetooth: /\bbluetooth\b/i,
  storage: /\bssd\b|\bhdd\b|\bflash drive\b|\bthumb ?drive\b|\bcard reader\b|\bmass storage\b|\bdisk\b|\bportable drive\b|\bexternal drive\b/i,
  serial: /\bserial\b|\buart\b|\bcom port\b|\btty\b/i,
  phone: /\bphone\b|\bandroid\b|\bgalaxy\b|\bpixel\b|\biphone\b/i,
  camera: /\bcamera\b|\bdslr\b|\bmirrorless\b|\beos\b|\bcoolpix\b|\blumix\b|\bgopro\b/i,
  audio: /\baudio\b|\bheadset\b|\bheadphones?\b|\bspeaker\b|\bmicrophone\b|\bsound ?card\b|\bdac\b/i,
  midi: /\bmidi\b/i,
};

/** Interfaces plus the device-level class when it is not "per interface" / IAD (some devices declare their function only there). */
function interfacesOf(f: UsbFacts): UsbIface[] {
  const list = [...(f.interfaces ?? [])];
  const c = f.deviceClass;
  if (c !== undefined && c !== 0x00 && !(c === 0xef && f.deviceSubclass === 0x02 && f.deviceProtocol === 0x01)) {
    const s = f.deviceSubclass ?? 0, p = f.deviceProtocol ?? 0;
    if (!list.some((i) => i.class === c && i.subclass === s && i.protocol === p) && !(list.length && (c === 0xef || c === 0xff || c === 0x02))) list.push({ class: c, subclass: s, protocol: p });
  }
  return list;
}

/**
 * Decide what a USB device is from its class codes, interface triples, vendor/product IDs and (last) its name strings.
 * Priority, first match wins: firmware-restore modes → phone/tablet signals → debug probes → game controllers → dev
 * boards → still-image cameras → video → USB-C display/dock → security tokens → audio/MIDI → printers → network →
 * storage → serial → Bluetooth → HID → hubs → name keywords → vendor → "other". Modes are collected from every
 * interface regardless of which rule decides the kind.
 */
export function classifyUsb(f: UsbFacts): UsbClassification {
  const modes: string[] = [];
  const reasons: string[] = [];
  const mode = (m: string) => { if (!modes.includes(m)) modes.push(m); };
  const vid = f.vendorId, pid = f.productId;
  const vendor = usbVendor(vid);
  const ifs = interfacesOf(f);
  const has = (c: number, s?: number, p?: number) => ifs.some((i) => i.class === c && (s === undefined || i.subclass === s) && (p === undefined || i.protocol === p));
  const ifName = (c: number, s: number, p: number, re: RegExp) => ifs.some((i) => i.class === c && i.subclass === s && i.protocol === p && !!i.name && re.test(i.name));
  const productText = [f.manufacturer, f.product].filter(Boolean).join(" ");
  const allText = [productText, ...ifs.map((i) => i.name ?? "")].filter(Boolean).join(" ");
  const vendorIs = (set: Set<number>) => vid !== undefined && set.has(vid);
  const idText = vid !== undefined ? `${hex4(vid)}${pid !== undefined ? ":" + hex4(pid) : ""}` : "";
  const done = (kind: DeviceKind, why: string): UsbClassification => { reasons.push(why); return { kind, modes, reasons, ...(vendor ? { vendor } : {}) }; };

  if (vendor) reasons.push(`Vendor ID ${hex4(vid!)} is ${vendor}.`);
  else if (vid !== undefined) reasons.push(`Vendor ID ${hex4(vid)} is not in OmniForge's vendor table.`);

  // ── Signals (each adds a mode) ──
  const appleDfu = vid === 0x05ac && pid !== undefined && APPLE_DFU_PIDS.has(pid);
  const appleWtf = vid === 0x05ac && pid !== undefined && APPLE_WTF_PIDS.has(pid);
  const appleRecovery = vid === 0x05ac && pid !== undefined && APPLE_RECOVERY_PIDS.has(pid);
  if (appleDfu || appleWtf) mode("Apple DFU");
  if (appleRecovery) mode("Apple recovery");

  const usbmux = has(0xff, 0xfe, 0x02);
  const adb = has(0xff, 0x42, 0x01);
  const fastboot = has(0xff, 0x42, 0x03);
  const aoa = vid === 0x18d1 && pid !== undefined && pid >= 0x2d00 && pid <= 0x2d05;
  const mtp = ifName(0x06, 0x01, 0x01, RX.mtp) || ifName(0xff, 0xff, 0x00, RX.mtp) || (has(0x06, 0x01, 0x01) && RX.mtp.test(productText));
  const ptp = has(0x06, 0x01, 0x01) && !mtp;
  const stillImage = has(0x06);
  if (usbmux) mode("Apple usbmux");
  if (mtp) mode("MTP");
  if (ptp) mode("PTP");
  if (adb) mode("ADB");
  if (fastboot) mode("fastboot");
  if (aoa) mode("Android Open Accessory");

  const dfuMode = has(0xfe, 0x01, 0x02);
  const dfuRuntime = has(0xfe, 0x01, 0x01) || (has(0xfe, 0x01) && !dfuMode);
  if (dfuMode) mode("DFU"); else if (dfuRuntime) mode("DFU (runtime)");

  const uvc = has(0x0e);
  if (uvc) mode("UVC");
  const audioStreaming = has(0x01, 0x02);
  const audioControl = has(0x01, 0x01);
  const midi = has(0x01, 0x03);
  if (audioStreaming) mode("UAC");
  if (midi) mode("MIDI");
  const hid = has(0x03);
  const hidKeyboard = has(0x03, 0x01, 0x01), hidMouse = has(0x03, 0x01, 0x02);
  const xbox360 = has(0xff, 0x5d, 0x01), xboxGip = has(0xff, 0x47, 0xd0);
  if (xbox360) mode("Xbox 360 (XInput)");
  if (xboxGip) mode("Xbox One (GIP)");
  const storage = has(0x08);
  const uas = has(0x08, undefined, 0x62), bot = has(0x08, undefined, 0x50);
  if (uas) mode("UAS");
  if (bot) mode("BOT");
  if (storage && !uas && !bot) mode("mass storage");
  const printer = has(0x07);
  if (printer) mode("printer");
  const hub = has(0x09);
  const cdcAcm = has(0x02, 0x02) && !has(0x02, 0x02, 0xff);
  const rndis = has(0xe0, 0x01, 0x03) || has(0xef, 0x04, 0x01) || has(0x02, 0x02, 0xff);
  const ecm = has(0x02, 0x06), ncm = has(0x02, 0x0d);
  if (cdcAcm) mode("CDC ACM serial");
  if (rndis) mode("RNDIS");
  if (ecm) mode("CDC ECM");
  if (ncm) mode("CDC NCM");
  const net = rndis || ecm || ncm;
  const bluetooth = has(0xe0, 0x01, 0x01);
  if (bluetooth) mode("Bluetooth HCI");
  const smartcard = has(0x0b);
  if (smartcard) mode("CCID smart card");
  const billboard = has(0x11);
  if (billboard) mode("USB-C alternate mode (Billboard)");
  const typecBridge = has(0x12);
  if (typecBridge) mode("USB Type-C bridge");
  const diagnostic = has(0xdc);
  if (diagnostic) mode("USB diagnostic");
  const displaylink = vid === 0x17e9;
  if (displaylink) mode("DisplayLink");
  const jtagIface = ifs.some((i) => i.class === 0xff && !!i.name && /\bjtag\b/i.test(i.name)) || (vid === 0x303a && pid === 0x1001 && has(0xff, 0xff, 0x01));
  if (jtagIface) mode("JTAG");
  const bridge = vid !== undefined ? SERIAL_BRIDGES[vid] : undefined;
  if (bridge && !cdcAcm && (has(0xff) || ifs.length === 0)) mode(`USB-serial bridge (${bridge})`);

  // Debug probe identities.
  const cmsisDap = ifs.some((i) => !!i.name && /cmsis-?dap/i.test(i.name)) || /cmsis-?dap/i.test(productText);
  const stlink = vid === 0x0483 && pid !== undefined && STLINK_PIDS.has(pid);
  const jlink = vid === 0x1366;
  const bmp = (vid === 0x1d50 && (pid === 0x6017 || pid === 0x6018)) || /black ?magic ?probe/i.test(productText);
  const rpiProbe = vid === 0x2e8a && pid === 0x000c;
  if (cmsisDap) mode("CMSIS-DAP");
  if (stlink) mode("ST-LINK");
  if (jlink) mode("J-Link");
  if (bmp) mode("Black Magic Probe");

  const androidKind = (): DeviceKind => (RX.mediaPlayer.test(productText) ? "media-player" : RX.tablet.test(productText) ? "tablet" : "phone");

  // ── 1. Firmware-restore modes ──
  if (appleDfu || appleWtf) return done("dfu", `Apple product ID ${hex4(pid!)} is the DFU (device firmware upgrade) mode of an iPhone/iPad/iPod — the device is waiting for a restore.`);
  if (appleRecovery) return done("dfu", `Apple product ID ${hex4(pid!)} is Recovery mode — an iPhone/iPad waiting for a restore or update.`);
  if (dfuMode && !usbmux && !adb && !mtp) return done("dfu", "It exposes a DFU-mode interface (class FE/01/02) only: a device in its firmware-update bootloader.");

  // ── 2. Phone / tablet signals win over everything a phone can also expose (storage, network, audio, PTP) ──
  if (usbmux) {
    const k: DeviceKind = /\bipad\b/i.test(productText) ? "tablet" : RX.mediaPlayer.test(productText) ? "media-player" : "phone";
    return done(k, `It exposes Apple's usbmux interface (FF/FE/02), which only iPhone, iPad, iPod touch and Apple TV have${k === "tablet" ? " — the product name says iPad" : ""}.`);
  }
  if (adb || fastboot || aoa) {
    if (RX.headset.test(productText)) return done("other", "Android debugging interface on a VR headset (Android-based).");
    const what = [adb && "ADB (Android debugging, FF/42/01)", fastboot && "fastboot (Android bootloader, FF/42/03)", aoa && `Android Open Accessory product ID ${hex4(pid!)}`].filter(Boolean).join(" and ");
    const k = androidKind();
    return done(k, `It exposes ${what}, so it is an Android ${k === "media-player" ? "media device" : k}.`);
  }
  if (mtp) {
    if (vendorIs(CAMERA_MAKERS) && !vendorIs(PHONE_MAKERS)) return done("camera", `MTP from ${vendor}, a camera maker.`);
    if (vendorIs(MTP_PLAYER_MAKERS)) return done("media-player", `MTP from ${vendor}, which makes MTP media players, not phones.`);
    if (RX.headset.test(productText)) return done("other", "MTP on a VR headset (Android-based).");
    const k = androidKind();
    return done(k, `It exposes an MTP interface — what Android ${k === "tablet" ? "tablets" : "phones and tablets"} use for file transfer${vendorIs(PHONE_MAKERS) ? `, and ${vendor} makes phones` : ""}.`);
  }
  if (ptp && vendorIs(PHONE_MAKERS)) {
    const k = vid === 0x05ac ? (/\bipad\b/i.test(productText) ? "tablet" : "phone") : androidKind();
    return done(k, `It exposes a still-image (PTP) interface and ${vendor} makes phones, so it is a ${k} sharing its photos, not a camera.`);
  }
  if (net && vendorIs(TETHERING_PHONE_MAKERS) && !RX.modem.test(allText)) {
    mode(`USB tethering (${rndis ? "RNDIS" : ncm ? "NCM" : "ECM"})`);
    return done(androidKind(), `USB networking (${rndis ? "RNDIS" : ncm ? "CDC NCM" : "CDC ECM"}) from ${vendor}, a phone maker: an Android phone in USB tethering mode.`);
  }

  // ── 3. Debug probes (before storage/serial: ST-LINK and DAPLink also expose a drive and a serial port) ──
  if (stlink) return done("debug-probe", `STMicroelectronics product ID ${hex4(pid!)} is an ST-LINK debug probe.`);
  if (jlink) return done("debug-probe", "SEGGER's vendor ID: a J-Link debug probe.");
  if (bmp) return done("debug-probe", "Black Magic Probe (open-hardware ARM debugger).");
  if (rpiProbe) return done("debug-probe", "Raspberry Pi product ID 000c is the Raspberry Pi Debug Probe (CMSIS-DAP).");
  if (cmsisDap) return done("debug-probe", "An interface is named CMSIS-DAP — Arm's debug-probe protocol.");

  // ── 4. Game controllers (before audio: DualShock 4 / DualSense also expose a headset jack as USB audio) ──
  if (xbox360 || xboxGip) return done("gamepad", `It exposes Microsoft's ${xbox360 ? "Xbox 360 XInput (FF/5D/01)" : "Xbox One GIP (FF/47/D0)"} controller interface.`);
  if (hid && (RX.gamepad.test(allText) || vendorIs(GAMEPAD_MAKERS) || (vid === 0x054c && pid !== undefined && SONY_GAMEPAD_PIDS.has(pid)))) {
    const why = vid === 0x054c && pid !== undefined && SONY_GAMEPAD_PIDS.has(pid) ? `Sony product ID ${hex4(pid)} is a PlayStation controller` : RX.gamepad.test(allText) ? "the name says it is a game controller" : `${vendor} makes game controllers`;
    return done("gamepad", `HID device and ${why}.`);
  }

  // ── 5. Dev boards from board makers (their UF2 drive, MIDI or HID is still the board) ──
  if (vendorIs(BOARD_MAKERS) && (cdcAcm || storage || hid || audioControl || has(0xff) || jtagIface || ifs.length === 0)) {
    const extra = storage && !cdcAcm ? " (its drive is a bootloader/UF2 or CircuitPython volume)" : "";
    return done("dev-board", `${vendor} makes microcontroller boards${extra}.`);
  }

  // ── 6. Still-image camera (PTP wins over storage) ──
  if (ptp || stillImage) return done("camera", `It exposes a still-image (PTP) interface (class 06) and ${vendor ? `${vendor} is not a phone maker` : "nothing marks it as a phone"}, so it is a camera.`);

  // ── 7. Video (UVC wins over the webcam's microphone) ──
  if (uvc) {
    if (RX.webcamName.test(allText)) return done("webcam", "USB Video Class (UVC) device named as a webcam.");
    if (RX.capture.test(allText)) return done("capture", "USB Video Class (UVC) device whose name says capture/HDMI: a video capture card.");
    if (vendorIs(CAPTURE_MAKERS)) return done("capture", `USB Video Class (UVC) device from ${vendor}, a capture-card maker.`);
    if (vendorIs(CAMERA_MAKERS)) return done("camera", `USB Video Class (UVC) device from ${vendor}, a camera maker: a camera in USB-streaming (webcam) mode.`);
    return done("webcam", `USB Video Class (UVC) device${audioStreaming ? " with a microphone" : ""}: a webcam.`);
  }

  // ── 8. USB-C displays and docks ──
  if (displaylink || billboard || typecBridge) {
    const what = displaylink ? "DisplayLink's vendor ID (USB graphics for docks and adapters)" : billboard ? "a USB Billboard interface (class 11), which USB-C docks and displays expose to describe their DisplayPort/Thunderbolt alternate modes — or when alt-mode negotiation failed" : "a USB Type-C Bridge interface (class 12), which exposes a dock's USB-C/PD controller";
    if (RX.display.test(productText) && !RX.dock.test(productText)) return done("display", `It has ${what}, and the name says it is a display.`);
    return done("dock", `It has ${what}.`);
  }

  // ── 9. Security tokens ──
  if (smartcard) return done("smartcard", `Smart-card (CCID, class 0B) interface${vendorIs(SECURITY_KEY_MAKERS) ? ` from ${vendor}` : ""}: a card reader or security key.`);
  if (hid && (vendorIs(SECURITY_KEY_MAKERS) || RX.securityKey.test(allText))) { mode("FIDO"); return done("smartcard", `HID security key (FIDO/U2F)${vendor ? ` from ${vendor}` : ""}.`); }

  // ── 10. Audio & MIDI ──
  if (audioStreaming) return done("audio", `USB Audio Class streaming interface (${ifs.some((i) => i.class === 0x01 && i.protocol === 0x30) ? "UAC3" : ifs.some((i) => i.class === 0x01 && i.protocol === 0x20) ? "UAC2" : "UAC1"})${midi ? " plus MIDI" : ""}: an audio device.`);
  if (midi) return done("midi", "USB MIDI streaming interface (class 01/03) without audio streaming: a MIDI instrument or controller.");
  if (audioControl) return done("audio", "USB Audio Class control interface.");

  // ── 11. Printers ──
  if (printer) return done("printer", "USB printer-class interface (class 07).");

  // ── 12. Network ──
  if (net) return done("network", `USB networking (${[rndis && "RNDIS", ecm && "CDC ECM", ncm && "CDC NCM"].filter(Boolean).join(", ")}): a network adapter${RX.modem.test(allText) ? " / cellular modem" : ""}.`);
  if (has(0xff) && RX.network.test(allText) && !RX.bluetooth.test(allText)) return done("network", "Vendor-specific device whose name says Ethernet/Wi-Fi: a network adapter.");

  // ── 13. Storage ──
  if (storage) return done("storage", `USB mass-storage interface (class 08)${uas ? ", UAS-capable (protocol 62)" : bot ? ", Bulk-Only Transport (protocol 50)" : ""}.`);

  // ── 14. Serial ──
  if (cdcAcm) {
    if (RX.probeStrong.test(allText)) return done("debug-probe", "CDC serial port on a device whose name says it is a debug probe.");
    if (vendorIs(MCU_VENDORS) && !bridge) return done("dev-board", `CDC ACM serial port from ${vendor}, a microcontroller vendor: a dev kit or firmware's USB serial port.`);
    if (RX.modem.test(allText)) return done("network", "CDC ACM port on a device named as a modem.");
    return done("serial", "CDC ACM serial port (class 02/02).");
  }
  if (bridge) {
    if (RX.probeStrong.test(allText) || RX.probeWeak.test(allText)) return done("debug-probe", `${vendor} USB bridge whose name says JTAG/SWD/programmer: a debug probe.`);
    return done("serial", `${vendor} makes USB-serial bridge chips (${bridge}).`);
  }

  // ── 15. Bluetooth ──
  if (bluetooth) return done("bluetooth", "Wireless-controller class Bluetooth HCI interface (E0/01/01).");

  // ── 16. HID ──
  if (hidKeyboard || hidMouse) return done("keyboard-mouse", `HID boot-protocol ${hidKeyboard && hidMouse ? "keyboard and mouse" : hidKeyboard ? "keyboard" : "mouse"} interface.`);
  if (hid) {
    if (RX.keyboardMouse.test(allText)) return done("keyboard-mouse", "HID device whose name says keyboard/mouse.");
    return done("hid", "Human Interface Device (class 03) that is not a keyboard, mouse or game controller.");
  }

  // ── 17. Hubs ──
  if (hub) {
    if (/\bdock\b|\bdocking\b|\bstation\b/i.test(productText)) return done("dock", "USB hub whose name says it is a dock.");
    return done("hub", "USB hub (class 09).");
  }

  // ── 18. Name keywords (vendor-specific or class-less devices) ──
  const byName: [RegExp, DeviceKind, string][] = [
    [RX.probeStrong, "debug-probe", "debug probe"], [/\bipad\b|\btablet\b/i, "tablet", "tablet"], [RX.phone, "phone", "phone"],
    [RX.webcamName, "webcam", "webcam"], [RX.capture, "capture", "capture device"], [RX.camera, "camera", "camera"],
    [RX.gamepad, "gamepad", "game controller"], [RX.printer, "printer", "printer"], [RX.bluetooth, "bluetooth", "Bluetooth adapter"],
    [RX.network, "network", "network adapter"], [RX.modem, "network", "cellular modem"], [RX.storage, "storage", "storage device"],
    [RX.midi, "midi", "MIDI device"], [RX.audio, "audio", "audio device"], [RX.keyboardMouse, "keyboard-mouse", "keyboard/mouse"],
    [/\bdock\b|\bdocking\b/i, "dock", "dock"], [RX.display, "display", "display"], [RX.probeWeak, "debug-probe", "JTAG/SWD programmer"], [RX.serial, "serial", "serial adapter"],
  ];
  for (const [re, k, label] of byName) if (re.test(allText)) return done(k, `No class signal decided it; the name (“${allText.trim()}”) says ${label}.`);

  // ── 19. Vendor only ──
  if (vendorIs(CAPTURE_MAKERS)) return done("capture", `Only vendor-specific interfaces; ${vendor} makes capture devices.`);
  if (vendorIs(MCU_VENDORS)) return done("dev-board", `Only vendor-specific interfaces; ${vendor} is a microcontroller vendor.`);
  if (diagnostic) return done("other", "USB diagnostic-class interface (DC) only.");
  if (dfuRuntime) return done("dfu", "Only a DFU interface.");

  const why = ifs.length === 0 && !productText
    ? `No class, interface or name information${idText ? ` beyond the ID ${idText}` : ""}.`
    : "No class, interface, vendor or name signal identifies what it is.";
  return done("other", why);
}

// ── Browser label / id parsers ──

/**
 * Chrome (and Edge) append " (vvvv:pppp)" to USB camera and microphone labels from `enumerateDevices()`, e.g.
 * "HD Pro Webcam C920 (046d:082d)". Splits that suffix into IDs. Also drops the "Default - " / "Communications - "
 * prefix Chrome uses for the duplicated default entries. Labels without IDs come back with just a trimmed name.
 */
export function parseMediaDeviceLabel(label: string): { name: string; vendorId?: number; productId?: number } {
  let name = (label ?? "").trim().replace(/^(?:Default|Communications) - /, "");
  const m = /\s*\(([0-9a-f]{4}):([0-9a-f]{4})\)\s*$/i.exec(name);
  if (!m) return { name: name.trim() };
  name = name.slice(0, m.index).trim();
  return { name: name || label.trim(), vendorId: parseInt(m[1]!, 16), productId: parseInt(m[2]!, 16) };
}

/**
 * `Gamepad.id` differs per browser:
 *  - Chrome/Edge: "Wireless Controller (STANDARD GAMEPAD Vendor: 054c Product: 09cc)", "USB Gamepad (Vendor: 0079 Product: 0011)",
 *    "Xbox 360 Controller (XInput STANDARD GAMEPAD)" (XInput hides the IDs);
 *  - Firefox: "054c-09cc-Wireless Controller" (hex, not always zero-padded: "45e-2ea-…");
 *  - Safari: just the product name.
 */
export function parseGamepadId(id: string): { name: string; vendorId?: number; productId?: number } {
  const raw = (id ?? "").trim();
  const chrome = /^(.*?)\s*\((?:[^()]*?\s)?Vendor:\s*([0-9a-f]{1,4})\s+Product:\s*([0-9a-f]{1,4})\s*\)$/i.exec(raw);
  if (chrome) return { name: chrome[1]!.trim() || raw, vendorId: parseInt(chrome[2]!, 16), productId: parseInt(chrome[3]!, 16) };
  const xinput = /^(.*?)\s*\((?:XInput\s+)?STANDARD GAMEPAD\)$/i.exec(raw);
  if (xinput) return { name: xinput[1]!.trim() || raw };
  const firefox = /^([0-9a-f]{1,4})-([0-9a-f]{1,4})-(.+)$/i.exec(raw);
  if (firefox && firefox[3]!.trim()) return { name: firefox[3]!.trim(), vendorId: parseInt(firefox[1]!, 16), productId: parseInt(firefox[2]!, 16) };
  return { name: raw };
}
