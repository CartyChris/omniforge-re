/**
 * EDID (VESA E-EDID 1.3/1.4) + CTA-861 extension decoder — pure and isomorphic (no node: imports), so it runs in the engine and in
 * the browser alike. It turns the bytes a display hands its source (read from macOS `ioreg`, Linux `/sys/class/drm/*\/edid`, Windows
 * registry, or a pasted hex dump) into identity, timing and capability facts, and guesses whether the sink is a TV or a computer display.
 *
 * Everything is bounds-checked: a truncated or corrupt blob yields a partial result with `errors`, never an exception.
 * Checked field-by-field against `edid-decode` on real EDIDs (see packages/core/test/fixtures/devices/edid/README.md).
 */
import type { SensedDevice, Transport } from "./types";

export interface EdidTiming {
  hActive: number;
  /** Frame lines: for an interlaced timing this is both fields (1080 for 1080i), like edid-decode prints it. */
  vActive: number;
  pixelClockKHz: number;
  /** Frame rate, or field rate for an interlaced timing, rounded to 2 decimals. */
  refreshHz: number;
  interlaced: boolean;
  hBlank: number;
  vBlank: number;
}

export interface EdidRangeLimits { minV: number; maxV: number; minHkHz: number; maxHkHz: number; maxPixelClockMHz?: number }

export interface CtaInfo {
  revision: number;
  underscan: boolean;
  basicAudio: boolean;
  ycbcr444: boolean;
  ycbcr422: boolean;
  nativeDtds: number;
  /** Short video descriptors in the order listed (VIC numbers). */
  vics: number[];
  /** VICs flagged native (bit 7 on VICs 1–64). */
  nativeVics: number[];
  audioDataBlock: boolean;
  /** HDMI 1.x vendor-specific data block (IEEE OUI 00-0C-03). */
  hdmi?: { physicalAddress: string; maxTmdsMHz?: number };
  /** HDMI Forum VSDB (OUI C4-5D-D8), or the HF-SCDB extended block carrying the same fields. */
  hdmiForum?: { source: "vsdb" | "scdb"; version: number; maxTmdsMHz?: number };
  /** HDR static metadata data block: supported transfer functions. */
  hdrStaticMetadata?: { eotfs: string[] };
}

export interface EdidExtension {
  index: number;
  tag: number;
  /** "CTA-861", "DisplayID", "Block Map", "VTB", … or "0xNN". */
  type: string;
  checksumOk: boolean;
  cta?: CtaInfo;
}

export type EdidKindHint = "tv" | "display";

export interface EdidInfo {
  length: number;
  headerOk: boolean;
  /** Base-block checksum. */
  checksumOk: boolean;
  /** Fewer bytes than the base block plus its declared extensions. */
  truncated: boolean;
  /** "1.3", "1.4" (and "1.1"/"1.2" on old sinks). */
  version?: string;
  /** 3-letter PNP ID (EISA manufacturer code). */
  manufacturerId?: string;
  /** Brand from OmniForge's curated table of UEFI PNP-registry codes (undefined when not listed). */
  manufacturerName?: string;
  productCode?: number;
  serialNumber?: number;
  /** 1–54; undefined when the year is all the EDID gives (week 0) or it is a model year (week 0xFF). */
  week?: number;
  year?: number;
  modelYear?: number;
  digital?: boolean;
  /** EDID 1.4 digital input: bits per primary colour. */
  bitDepth?: number;
  /** EDID 1.4 digital input interface ("DVI", "HDMI-a", "HDMI-b", "MDDI", "DisplayPort"). */
  interface?: string;
  screenCm?: { width: number; height: number };
  displayName?: string;
  serialText?: string;
  unspecifiedText: string[];
  rangeLimits?: EdidRangeLimits;
  preferred?: EdidTiming;
  /** Extension count the base block declares. */
  extensionCount: number;
  extensions: EdidExtension[];
  kindHint: EdidKindHint;
  /** Why `kindHint` came out as it did, in the order the checks ran. */
  reasons: string[];
  errors: string[];
}

const HEADER = [0x00, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0x00];

/**
 * TV/monitor/panel makers by PNP ID. Every code was checked against the PNP ID registry as shipped in hwdata's pnp.ids
 * (UEFI PNP ID list); the value is the brand people know, the registered company name is in the comment where it differs.
 */
const PNP_NAMES: Record<string, string> = {
  SAM: "Samsung", SEM: "Samsung", // Samsung Electric Company / Samsung Electronics Company Ltd
  SDC: "Samsung Display",
  GSM: "LG (Goldstar)", // LG Electronics
  LGD: "LG Display",
  SNY: "Sony", SON: "Sony",
  VIZ: "Vizio", // VIZIO, Inc
  TOL: "TCL", // TCL Corporation
  HEC: "Hisense", // Hisense Electric Co., Ltd.
  PHL: "Philips", // Philips Consumer Electronics Company
  SHP: "Sharp",
  TSB: "Toshiba", TTP: "Toshiba", // Toshiba America Info Systems / Toshiba Corporation
  MEI: "Panasonic", MAT: "Panasonic", MDO: "Panasonic", // Panasonic Industry Company / Panasonic Connect / Panasonic
  HCE: "Hitachi", // Hitachi Consumer Electronics
  HRE: "Haier", // Qingdao Haier Electronics
  CHG: "Changhong", // Sichuan Changhong Electric
  SKW: "Skyworth",
  VES: "Vestel",
  LOE: "Loewe", // Loewe Opta GmbH
  MCE: "Metz", // Metz-Werke GmbH & Co KG
  FNI: "Funai",
  JVC: "JVC",
  PIO: "Pioneer",
  SAN: "Sanyo",
  BNO: "Bang & Olufsen",
  DEL: "Dell",
  HPN: "HP", HWP: "HP", // HP Inc. / Hewlett Packard
  LEN: "Lenovo",
  ACR: "Acer",
  AUS: "ASUS", // ASUSTek COMPUTER INC
  VSC: "ViewSonic",
  ENC: "EIZO", // Eizo Nanao Corporation
  IVM: "iiyama", // Iiyama North America
  MSI: "MSI", // Microstep
  GBT: "Gigabyte",
  NEC: "NEC",
  APP: "Apple", // Apple Computer Inc
  HWV: "Huawei",
  GGL: "Google",
  AUO: "AU Optronics",
  BOE: "BOE",
  CMN: "Innolux", // Chimei Innolux Corporation
  INL: "Innolux", // InnoLux Display Corporation
  HSD: "HannStar",
  HKC: "HKC",
  SKG: "KTC", // Shenzhen KTC Technology Group
  SEC: "Epson", // Seiko Epson Corporation
  OTM: "Optoma",
};

/** Registered codes whose owner sells TVs (Samsung/LG/Philips also sell monitors — hence the two-signal rule in `kindOf`). */
const TV_MAKERS = new Set(["SAM", "SEM", "GSM", "SNY", "SON", "VIZ", "TOL", "HEC", "PHL", "SHP", "TSB", "TTP", "MEI", "MAT", "MDO", "HCE", "HRE", "CHG", "SKW", "VES", "LOE", "MCE", "FNI", "JVC", "PIO", "SAN", "BNO"]);
/**
 * Codes TV brands use in the wild without (or against) a registry entry, seen in the linuxhw/EDID corpus: TCL TVs say "TCL"
 * (registered to Technical Concepts Ltd), Hisense TVs "HIS" (registered to Hope Industrial Systems) or "HSE" (unregistered),
 * Xiaomi TVs "XMD" (unregistered). They count as a TV-maker signal but never get a `manufacturerName`.
 */
const TV_SQUATTERS: Record<string, string> = { TCL: "TCL", HIS: "Hisense", HSE: "Hisense", XMD: "Xiaomi" };

/** A "TV" word in the product name ("SAM-TV", "LG TV SSCR2", "Mi TV", "SONY TV  *30", "Philips FTV", "TV MONITOR") — not "TV080WUM" panel part numbers. */
const TV_NAME = /(?:^|[^A-Z0-9])F?TV(?:[^A-Z0-9]|$)/i;
/** Broadcast/consumer-video VICs monitors rarely list: 1080i60/50 (5, 20), 576i/480i (6, 7, 21, 22). */
const BROADCAST_VICS = new Set([5, 6, 7, 20, 21, 22]);
/** Image width at which a sink is TV-sized (≈ a 40" 16:9 diagonal). */
const TV_WIDTH_CM = 90;

const INTERFACES = ["", "DVI", "HDMI-a", "HDMI-b", "MDDI", "DisplayPort"];
const BIT_DEPTHS = [0, 6, 8, 10, 12, 14, 16, 0];
const EXT_TYPES: Record<number, string> = { 0x02: "CTA-861", 0x10: "VTB", 0x40: "DI", 0x50: "LS", 0x60: "DPVL", 0x70: "DisplayID", 0xf0: "Block Map", 0xff: "Manufacturer" };
const EOTFS = ["SDR", "HDR (traditional gamma)", "SMPTE ST2084 (PQ)", "HLG"];

const sumOk = (b: Uint8Array, off: number) => {
  if (off + 128 > b.length) return false;
  let s = 0;
  for (let i = off; i < off + 128; i++) s += b[i]!;
  return (s & 0xff) === 0;
};

function descriptorText(b: Uint8Array, off: number): string {
  let s = "";
  for (let i = off + 5; i < off + 18; i++) {
    const c = b[i]!;
    if (c === 0x0a) break;
    s += c >= 0x20 && c < 0x7f ? String.fromCharCode(c) : "";
  }
  return s.trim();
}

function parseDtd(b: Uint8Array, off: number): EdidTiming | undefined {
  if (off + 18 > b.length) return undefined;
  const clk = (b[off]! | (b[off + 1]! << 8)) * 10;
  if (!clk) return undefined;
  const hActive = b[off + 2]! | ((b[off + 4]! & 0xf0) << 4);
  const hBlank = b[off + 3]! | ((b[off + 4]! & 0x0f) << 8);
  const vField = b[off + 5]! | ((b[off + 7]! & 0xf0) << 4);
  const vBlank = b[off + 6]! | ((b[off + 7]! & 0x0f) << 8);
  const interlaced = (b[off + 17]! & 0x80) !== 0;
  const hTotal = hActive + hBlank;
  // interlaced: a frame is two fields plus the half line, and the rate edid-decode reports is the field rate
  const refresh = !hTotal ? 0 : interlaced ? (2 * clk * 1000) / (hTotal * (2 * (vField + vBlank) + 1)) : (clk * 1000) / (hTotal * (vField + vBlank || 1));
  return { hActive, vActive: interlaced ? vField * 2 : vField, pixelClockKHz: clk, refreshHz: Math.round(refresh * 100) / 100, interlaced, hBlank, vBlank };
}

function parseCta(b: Uint8Array, off: number): CtaInfo {
  const rev = b[off + 1]!;
  const d = b[off + 2]!;
  const flags = rev >= 2 ? b[off + 3]! : 0;
  const c: CtaInfo = {
    revision: rev, underscan: (flags & 0x80) !== 0, basicAudio: (flags & 0x40) !== 0, ycbcr444: (flags & 0x20) !== 0, ycbcr422: (flags & 0x10) !== 0,
    nativeDtds: flags & 0x0f, vics: [], nativeVics: [], audioDataBlock: false,
  };
  // the data block collection exists from CEA-861-B (revision 3) on; it runs from byte 4 to the first DTD at offset d
  const end = rev >= 3 ? Math.min(off + (d >= 4 ? d : 4), off + 127) : off + 4;
  for (let p = off + 4; p < end;) {
    const tag = b[p]! >> 5, len = b[p]! & 0x1f;
    const s = p + 1, e = Math.min(s + len, end);
    if (tag === 2) {
      for (let i = s; i < e; i++) {
        const v = b[i]!;
        const low = v & 0x7f;
        if (v & 0x80 && low >= 1 && low <= 64) { c.vics.push(low); c.nativeVics.push(low); }
        else if (v !== 0 && v !== 128 && v !== 254 && v !== 255) c.vics.push(v);
      }
    } else if (tag === 1) c.audioDataBlock = true;
    else if (tag === 3 && e - s >= 3) {
      const oui = b[s]! | (b[s + 1]! << 8) | (b[s + 2]! << 16);
      if (oui === 0x000c03 && e - s >= 5) {
        const pa = `${b[s + 3]! >> 4}.${b[s + 3]! & 15}.${b[s + 4]! >> 4}.${b[s + 4]! & 15}`;
        c.hdmi = { physicalAddress: pa, ...(e - s >= 7 && b[s + 6] ? { maxTmdsMHz: b[s + 6]! * 5 } : {}) };
      } else if (oui === 0xc45dd8 && e - s >= 5) {
        c.hdmiForum = { source: "vsdb", version: b[s + 3]!, ...(b[s + 4] ? { maxTmdsMHz: b[s + 4]! * 5 } : {}) };
      }
    } else if (tag === 7 && e - s >= 1) {
      const ext = b[s]!;
      if (ext === 6 && e - s >= 2) {
        const bits = b[s + 1]!;
        c.hdrStaticMetadata = { eotfs: EOTFS.filter((_, i) => bits & (1 << i)) };
      } else if (ext === 0x79 && e - s >= 5 && !c.hdmiForum) {
        c.hdmiForum = { source: "scdb", version: b[s + 3]!, ...(b[s + 4] ? { maxTmdsMHz: b[s + 4]! * 5 } : {}) };
      }
    }
    p = s + len;
  }
  return c;
}

function emptyInfo(len: number, errors: string[]): EdidInfo {
  return { length: len, headerOk: false, checksumOk: false, truncated: len < 128, unspecifiedText: [], extensionCount: 0, extensions: [], kindHint: "display", reasons: [], errors };
}

/** Decode an EDID (base block + extensions). Never throws; check `headerOk`, `checksumOk`, `truncated` and `errors`. */
export function parseEdid(bytes: Uint8Array): EdidInfo {
  const b = bytes;
  const errors: string[] = [];
  if (b.length < 8 || HEADER.some((v, i) => b[i] !== v)) return emptyInfo(b.length, [b.length < 8 ? "shorter than the EDID header" : "no EDID header (00 FF FF FF FF FF FF 00)"]);
  if (b.length < 128) return { ...emptyInfo(b.length, [`only ${b.length} bytes; the base block is 128`]), headerOk: true };

  const info: EdidInfo = { length: b.length, headerOk: true, checksumOk: sumOk(b, 0), truncated: false, unspecifiedText: [], extensionCount: b[126]!, extensions: [], kindHint: "display", reasons: [], errors };
  if (!info.checksumOk) errors.push("base block checksum mismatch");
  const m = (b[8]! << 8) | b[9]!;
  info.manufacturerId = [(m >> 10) & 31, (m >> 5) & 31, m & 31].map((x) => String.fromCharCode(64 + x)).join("");
  info.manufacturerName = PNP_NAMES[info.manufacturerId];
  info.productCode = b[10]! | (b[11]! << 8);
  info.serialNumber = (b[12]! | (b[13]! << 8) | (b[14]! << 16) | (b[15]! << 24)) >>> 0;
  const week = b[16]!, year = 1990 + b[17]!;
  if (week === 0xff) info.modelYear = year;
  else { info.year = year; if (week) info.week = week; }
  info.version = `${b[18]}.${b[19]}`;
  const input = b[20]!;
  info.digital = (input & 0x80) !== 0;
  if (info.digital && b[18] === 1 && b[19]! >= 4) {
    const depth = BIT_DEPTHS[(input >> 4) & 7]; if (depth) info.bitDepth = depth;
    const ifc = INTERFACES[input & 0x0f]; if (ifc) info.interface = ifc;
  }
  if (b[21] && b[22]) info.screenCm = { width: b[21]!, height: b[22]! };

  for (let d = 54; d < 126; d += 18) {
    if (b[d] || b[d + 1]) { if (d === 54) info.preferred = parseDtd(b, d); continue; }
    const tag = b[d + 3]!;
    if (tag === 0xfc) info.displayName ??= descriptorText(b, d);
    else if (tag === 0xff) info.serialText = descriptorText(b, d);
    else if (tag === 0xfe) info.unspecifiedText.push(descriptorText(b, d));
    else if (tag === 0xfd) {
      const f = b[18] === 1 && b[19]! >= 4 ? b[d + 4]! : 0;
      const minV = b[d + 5]! + ((f & 3) === 3 ? 255 : 0), maxV = b[d + 6]! + (f & 2 ? 255 : 0);
      const minH = b[d + 7]! + ((f & 12) === 12 ? 255 : 0), maxH = b[d + 8]! + (f & 8 ? 255 : 0);
      info.rangeLimits = { minV, maxV, minHkHz: minH, maxHkHz: maxH, ...(b[d + 9] && b[d + 9] !== 0xff ? { maxPixelClockMHz: b[d + 9]! * 10 } : {}) };
    }
  }

  const want = 128 * (1 + info.extensionCount);
  if (b.length < want) { info.truncated = true; errors.push(`declares ${info.extensionCount} extension block(s) but only ${Math.floor((b.length - 128) / 128)} complete one(s) present`); }
  for (let i = 1; i <= info.extensionCount && (i + 1) * 128 <= b.length; i++) {
    const off = i * 128, tag = b[off]!;
    const ext: EdidExtension = { index: i, tag, type: EXT_TYPES[tag] ?? `0x${tag.toString(16).padStart(2, "0")}`, checksumOk: sumOk(b, off) };
    if (!ext.checksumOk) errors.push(`extension block ${i} checksum mismatch`);
    if (tag === 0x02) ext.cta = parseCta(b, off);
    info.extensions.push(ext);
  }
  const k = kindOf(info);
  info.kindHint = k.kind; info.reasons = k.reasons;
  return info;
}

/**
 * TV or computer display? A heuristic, with its evidence in `reasons`:
 *  1. A "TV" word in the product name (SAM-TV, LG TV, Mi TV, Philips FTV…) → TV, even without HDMI data (old TVs).
 *  2. Otherwise a TV needs an HDMI 1.x VSDB (OUI 00-0C-03) and at least TWO of:
 *       a. a TV maker's PNP ID (registered TV brands, plus the codes TCL/Hisense/Xiaomi TVs use unofficially),
 *       b. a TV-sized image (≥ 90 cm wide, ~40"),
 *       c. broadcast VICs (1080i, 576i/480i) in the video data block.
 *  The "underscan IT formats" flag is recorded but not counted: monitors set it too (the Dell D1918H, BenQ GW2490T and
 *  Samsung C24F390 fixtures do), and one signal alone is not enough because Samsung, LG and Philips also sell monitors.
 */
function kindOf(info: EdidInfo): { kind: EdidKindHint; reasons: string[] } {
  const reasons: string[] = [];
  const cta = info.extensions.find((e) => e.cta)?.cta;
  if (info.displayName && TV_NAME.test(info.displayName)) {
    reasons.push(`product name “${info.displayName}” says TV`);
    return { kind: "tv", reasons };
  }
  if (!cta?.hdmi) {
    reasons.push(cta ? "CTA-861 block without an HDMI VSDB" : "no CTA-861 extension (no HDMI audio/video capabilities)");
    return { kind: "display", reasons };
  }
  reasons.push(`HDMI VSDB present (physical address ${cta.hdmi.physicalAddress})`);
  let signals = 0;
  const id = info.manufacturerId ?? "";
  if (TV_MAKERS.has(id)) { signals++; reasons.push(`${id} (${info.manufacturerName}) makes TVs`); }
  else if (TV_SQUATTERS[id]) { signals++; reasons.push(`${id} is the code ${TV_SQUATTERS[id]} TVs use (not its registered owner)`); }
  if (info.screenCm && info.screenCm.width >= TV_WIDTH_CM) { signals++; reasons.push(`TV-sized image (${info.screenCm.width} × ${info.screenCm.height} cm)`); }
  const broadcast = cta.vics.filter((v) => BROADCAST_VICS.has(v));
  if (broadcast.length) { signals++; reasons.push(`broadcast video formats (VIC ${broadcast.join(", ")})`); }
  if (cta.underscan) reasons.push("underscans IT formats by default (weak: monitors do it too, not counted)");
  const kind: EdidKindHint = signals >= 2 ? "tv" : "display";
  reasons.push(kind === "tv" ? `${signals} TV signals → TV` : `${signals} TV signal(s), 2 needed → display`);
  return { kind, reasons };
}

/**
 * Pull every EDID out of free text: macOS `ioreg -lw0` (`"IODisplayEDID" = <00ffffffffffff00…>`, Apple-silicon `"EDID" = <…>`),
 * `xrandr --verbose` (32-hex-digit lines), edid-decode / linuxhw hex dumps ("00 ff ff …"), or any whitespace-separated hex.
 * Each blob must start with the EDID header; it is cut to 128 × (1 + extension count) bytes when that many are present (dumps that
 * read the EEPROM twice are common) and duplicates are dropped.
 */
export function findEdidsInText(text: string): Uint8Array[] {
  const out: Uint8Array[] = [];
  const seen = new Set<string>();
  const header = /00\s*ff\s*ff\s*ff\s*ff\s*ff\s*ff\s*00/gi;
  const isHex = (c: string) => /[0-9a-f]/i.test(c);
  for (let m = header.exec(text); m; m = header.exec(text)) {
    let hex = "", run = "";
    let i = m.index;
    for (; i <= text.length; i++) {
      const c = text[i] ?? "\0";
      if (isHex(c)) { run += c; continue; }
      if (run.length % 2) break; // an odd run (a word like "Brightness" or "a") ends the dump
      hex += run; run = "";
      if (!/\s/.test(c)) break;
    }
    header.lastIndex = m.index + 1;
    if (hex.length < 256) continue;
    const bytes = new Uint8Array(hex.length / 2);
    for (let j = 0; j < bytes.length; j++) bytes[j] = parseInt(hex.slice(j * 2, j * 2 + 2), 16);
    const want = 128 * (1 + bytes[126]!);
    const blob = bytes.length >= want ? bytes.slice(0, want) : bytes.slice(0, Math.floor(bytes.length / 128) * 128);
    const key = Array.from(blob, (x) => x.toString(16).padStart(2, "0")).join("");
    if (seen.has(key)) continue;
    seen.add(key); out.push(blob);
  }
  return out;
}

function transportOf(connector?: string): Transport {
  if (!connector) return "unknown";
  if (/hdmi/i.test(connector)) return "hdmi";
  if (/\b(e-?DP|LVDS|DSI)\b|built-?in|internal/i.test(connector)) return "internal";
  if (/\bDP\b|DP-?\d|display\s*port|usb-?c|thunderbolt/i.test(connector)) return "displayport";
  return "unknown";
}

/** A sensed display/TV from a decoded EDID. `connector` is the port name the OS reported ("HDMI-A-1", "DP-2", "eDP-1", "USB-C"…). */
export function edidToDevice(info: EdidInfo, extra: { connector?: string; via: string }): SensedDevice {
  const mfg = info.manufacturerId ?? "???";
  const product = (info.productCode ?? 0).toString(16).padStart(4, "0");
  const serial = info.serialText || (info.serialNumber ? String(info.serialNumber) : "");
  const vendor = info.manufacturerName ?? info.manufacturerId;
  const details: Record<string, string> = {};
  const p = info.preferred;
  if (p) details.resolution = `${p.hActive}x${p.vActive}${p.interlaced ? "i" : ""} @ ${p.refreshHz.toFixed(2)} Hz`;
  if (info.screenCm) details.size = `${info.screenCm.width} × ${info.screenCm.height} cm (${(Math.hypot(info.screenCm.width, info.screenCm.height) / 2.54).toFixed(1)}")`;
  if (info.modelYear) details.modelYear = String(info.modelYear);
  else if (info.year) details.made = info.week ? `week ${info.week} of ${info.year}` : String(info.year);
  if (info.version) details.edid = info.version;
  if (info.interface) details.interface = info.interface + (info.bitDepth ? `, ${info.bitDepth} bpc` : "");
  if (extra.connector) details.connector = extra.connector;
  const cta = info.extensions.find((e) => e.cta)?.cta;
  const modes: string[] = [];
  if (cta?.hdmi) { details.hdmiPhysicalAddress = cta.hdmi.physicalAddress; modes.push("HDMI"); }
  if (cta?.hdmiForum?.maxTmdsMHz) { details.maxTmds = `${cta.hdmiForum.maxTmdsMHz} MHz`; modes.push("HDMI 2.x"); }
  if (cta?.hdrStaticMetadata) {
    const e = cta.hdrStaticMetadata.eotfs;
    if (e.some((x) => x.startsWith("SMPTE"))) modes.push("HDR10 (PQ)");
    if (e.includes("HLG")) modes.push("HLG");
  }
  if (info.serialText) details.serial = info.serialText;
  return {
    id: `display:${mfg}:${product}:${serial}`,
    name: info.displayName || `${vendor ?? "Unknown"} ${info.kindHint === "tv" ? "TV" : "display"} ${product}`,
    kind: info.kindHint,
    transport: transportOf(extra.connector),
    via: [extra.via],
    ...(vendor ? { vendor } : {}),
    ...(info.productCode !== undefined ? { productId: info.productCode } : {}),
    ...(serial ? { serial } : {}),
    ...(modes.length ? { modes } : {}),
    details,
    reasons: info.reasons,
  };
}
