/**
 * Minimal EXIF reader for "which cameras/phones took the photos in this folder" — pure and isomorphic (no node: imports).
 * Handles JPEG (APP1 "Exif\0\0"), TIFF-based raw files (CR2, NEF, ARW, DNG, PEF, ORF "IIRO", RW2 "IIU\0") and HEIC/HEIF
 * (ISOBMFF meta → iinf finds the 'Exif' item, iloc locates it). Only the identity tags are read. Every offset is bounds-checked
 * and IFD loops are cut, so garbage in gives `null` (or a partial result), never an exception.
 *
 * Checked against Pillow's getexif()/get_ifd(0x8769) (see packages/core/test/fixtures/devices/exif/README.md).
 */
import type { DeviceKind, SensedDevice } from "./types";

export interface ExifInfo {
  container: "jpeg" | "tiff" | "heif";
  byteOrder: "II" | "MM";
  make?: string;
  model?: string;
  software?: string;
  /** IFD0 DateTime (last modification), "YYYY:MM:DD HH:MM:SS" as stored. */
  dateTime?: string;
  /** Exif DateTimeOriginal (capture time), as stored. */
  dateTimeOriginal?: string;
  bodySerialNumber?: string;
  lensMake?: string;
  lensModel?: string;
  /** 1–8 (TIFF orientation). */
  orientation?: number;
}

const T_MAKE = 0x010f, T_MODEL = 0x0110, T_ORIENT = 0x0112, T_SOFTWARE = 0x0131, T_DATETIME = 0x0132, T_EXIF_IFD = 0x8769;
const T_DTO = 0x9003, T_SERIAL = 0xa431, T_LENS_MAKE = 0xa433, T_LENS_MODEL = 0xa434;
const TYPE_SIZE: Record<number, number> = { 1: 1, 2: 1, 3: 2, 4: 4, 5: 8, 6: 1, 7: 1, 8: 2, 9: 4, 10: 8, 11: 4, 12: 8 };
const MAX_ENTRIES = 1000;

class Reader {
  constructor(readonly b: Uint8Array, readonly le: boolean) {}
  ok = (off: number, n: number) => off >= 0 && n >= 0 && off + n <= this.b.length;
  u16 = (o: number) => (this.le ? this.b[o]! | (this.b[o + 1]! << 8) : (this.b[o]! << 8) | this.b[o + 1]!);
  u32 = (o: number) => (this.le ? (this.b[o]! | (this.b[o + 1]! << 8) | (this.b[o + 2]! << 16) | (this.b[o + 3]! << 24)) >>> 0 : ((this.b[o]! << 24) | (this.b[o + 1]! << 16) | (this.b[o + 2]! << 8) | this.b[o + 3]!) >>> 0);
}

const be16 = (b: Uint8Array, o: number) => (b[o]! << 8) | b[o + 1]!;
const be32 = (b: Uint8Array, o: number) => ((b[o]! << 24) | (b[o + 1]! << 16) | (b[o + 2]! << 8) | b[o + 3]!) >>> 0;
const ascii4 = (b: Uint8Array, o: number) => String.fromCharCode(b[o]!, b[o + 1]!, b[o + 2]!, b[o + 3]!);

/** Read one IFD's entries we care about: tag → value (string for ASCII, number for SHORT/LONG). */
function readIfd(r: Reader, tiff: number, ifdOff: number, want: Set<number>): Map<number, string | number> {
  const out = new Map<number, string | number>();
  const at = tiff + ifdOff;
  if (!r.ok(at, 2)) return out;
  const n = Math.min(r.u16(at), MAX_ENTRIES);
  for (let i = 0; i < n; i++) {
    const e = at + 2 + i * 12;
    if (!r.ok(e, 12)) break;
    const tag = r.u16(e);
    if (!want.has(tag)) continue;
    const type = r.u16(e + 2), count = r.u32(e + 4);
    const size = (TYPE_SIZE[type] ?? 0) * count;
    if (!size || size > 1 << 20) continue;
    const vo = size <= 4 ? e + 8 : tiff + r.u32(e + 8);
    if (!r.ok(vo, size)) continue;
    if (type === 2 || type === 7 || type === 1) {
      let s = "";
      for (let k = 0; k < count; k++) { const c = r.b[vo + k]!; if (c === 0) break; s += String.fromCharCode(c); }
      // EXIF ASCII is 7-bit in theory, UTF-8 in practice: decode when it is valid UTF-8, keep Latin-1 otherwise
      try { s = new TextDecoder("utf-8", { fatal: true }).decode(Uint8Array.from(s, (ch) => ch.charCodeAt(0))); } catch { /* keep Latin-1 */ }
      const t = s.replace(/[\u0000-\u001f]/g, "").trim();
      if (t) out.set(tag, t);
    } else if (type === 3) out.set(tag, r.u16(vo));
    else if (type === 4) out.set(tag, r.u32(vo));
  }
  return out;
}

const IFD0_TAGS = new Set([T_MAKE, T_MODEL, T_ORIENT, T_SOFTWARE, T_DATETIME, T_EXIF_IFD]);
const EXIF_TAGS = new Set([T_DTO, T_SERIAL, T_LENS_MAKE, T_LENS_MODEL]);

/** Parse a TIFF structure ("II*\0", "MM\0*", or the ORF/RW2 variants) starting at `tiff`. */
function parseTiff(b: Uint8Array, tiff: number, container: ExifInfo["container"]): ExifInfo | null {
  if (tiff < 0 || tiff + 8 > b.length) return null;
  const o0 = b[tiff], o1 = b[tiff + 1];
  if (!((o0 === 0x49 && o1 === 0x49) || (o0 === 0x4d && o1 === 0x4d))) return null;
  const r = new Reader(b, o0 === 0x49);
  const magic = r.u16(tiff + 2);
  // 42 = TIFF (CR2, NEF, ARW, DNG, PEF…), 0x4f52 "RO" / 0x5352 "RS" = Olympus ORF, 0x55 "U" = Panasonic RW2
  if (magic !== 42 && magic !== 0x4f52 && magic !== 0x5352 && magic !== 0x55) return null;
  if (!r.ok(tiff + r.u32(tiff + 4), 2)) return null; // IFD0 outside the data (truncated file): nothing to report
  const ifd0 = readIfd(r, tiff, r.u32(tiff + 4), IFD0_TAGS);
  const info: ExifInfo = { container, byteOrder: r.le ? "II" : "MM" };
  const str = (m: Map<number, string | number>, t: number) => { const v = m.get(t); return typeof v === "string" ? v : undefined; };
  const set = <K extends keyof ExifInfo>(k: K, v: ExifInfo[K] | undefined) => { if (v !== undefined) info[k] = v; };
  set("make", str(ifd0, T_MAKE)); set("model", str(ifd0, T_MODEL)); set("software", str(ifd0, T_SOFTWARE)); set("dateTime", str(ifd0, T_DATETIME));
  const or = ifd0.get(T_ORIENT);
  if (typeof or === "number" && or >= 1 && or <= 8) info.orientation = or;
  const exifOff = ifd0.get(T_EXIF_IFD);
  if (typeof exifOff === "number" && exifOff !== r.u32(tiff + 4)) {
    const ex = readIfd(r, tiff, exifOff, EXIF_TAGS);
    set("dateTimeOriginal", str(ex, T_DTO)); set("bodySerialNumber", str(ex, T_SERIAL)); set("lensMake", str(ex, T_LENS_MAKE)); set("lensModel", str(ex, T_LENS_MODEL));
  }
  return info;
}

function fromJpeg(b: Uint8Array): ExifInfo | null {
  let p = 2;
  while (p + 4 <= b.length) {
    if (b[p] !== 0xff) return null;
    const marker = b[p + 1]!;
    if (marker === 0xff) { p++; continue; } // fill byte
    if (marker === 0xd8 || (marker >= 0xd0 && marker <= 0xd7) || marker === 0x01) { p += 2; continue; }
    if (marker === 0xda || marker === 0xd9) return null; // scan data / end: no EXIF before the image
    const len = be16(b, p + 2);
    if (len < 2) return null;
    if (marker === 0xe1 && len >= 8 && p + 10 <= b.length && ascii4(b, p + 4) === "Exif" && b[p + 8] === 0 && b[p + 9] === 0) {
      const r = parseTiff(b.subarray(0, Math.min(b.length, p + 2 + len)), p + 10, "jpeg");
      if (r) return r;
    }
    p += 2 + len;
  }
  return null;
}

interface Box { type: string; start: number; body: number; end: number }

/** ISOBMFF boxes in [from, to). */
function boxes(b: Uint8Array, from: number, to: number): Box[] {
  const out: Box[] = [];
  let p = from;
  for (let guard = 0; p + 8 <= to && guard < 10_000; guard++) {
    let size = be32(b, p), hdr = 8;
    const type = ascii4(b, p + 4);
    if (size === 1) {
      if (p + 16 > to) break;
      const hi = be32(b, p + 8), lo = be32(b, p + 12);
      size = hi * 2 ** 32 + lo; hdr = 16;
    } else if (size === 0) size = to - p;
    if (size < hdr) break;
    const end = Math.min(p + size, to);
    out.push({ type, start: p, body: p + hdr, end });
    if (p + size > to) break;
    p += size;
  }
  return out;
}

function readUint(b: Uint8Array, o: number, size: number): number | undefined {
  if (size === 0) return 0;
  if (o + size > b.length) return undefined;
  if (size === 4) return be32(b, o);
  if (size === 8) return be32(b, o) * 2 ** 32 + be32(b, o + 4);
  if (size === 2) return be16(b, o);
  return undefined;
}

function fromHeif(b: Uint8Array): ExifInfo | null {
  const meta = boxes(b, 0, b.length).find((x) => x.type === "meta");
  if (!meta) return null;
  const kids = boxes(b, meta.body + 4, meta.end); // meta is a full box: skip version+flags
  const iinf = kids.find((x) => x.type === "iinf"), iloc = kids.find((x) => x.type === "iloc"), idat = kids.find((x) => x.type === "idat");
  if (!iinf || !iloc || iinf.body + 6 > iinf.end) return null;
  // iinf: version, flags, entry_count (u16 for v0, u32 otherwise), then infe boxes
  const exifIds: number[] = [];
  const iv = b[iinf.body]!;
  for (const infe of boxes(b, iinf.body + 4 + (iv === 0 ? 2 : 4), iinf.end)) {
    if (infe.type !== "infe" || infe.body + 4 > infe.end) continue;
    const v = b[infe.body]!;
    if (v < 2) continue; // v0/v1 items carry no item_type
    const idSize = v === 2 ? 2 : 4;
    const tOff = infe.body + 4 + idSize + 2;
    if (tOff + 4 > infe.end) continue;
    if (ascii4(b, tOff) === "Exif") exifIds.push(idSize === 2 ? be16(b, infe.body + 4) : be32(b, infe.body + 4));
  }
  if (!exifIds.length) return null;
  // iloc
  let p = iloc.body;
  const end = iloc.end;
  if (p + 8 > end) return null;
  const v = b[p]!; p += 4;
  const offSize = b[p]! >> 4, lenSize = b[p]! & 15, baseSize = b[p + 1]! >> 4, idxSize = v === 1 || v === 2 ? b[p + 1]! & 15 : 0;
  p += 2;
  const count = v < 2 ? be16(b, p) : be32(b, p); p += v < 2 ? 2 : 4;
  for (let i = 0; i < count && i < 10_000; i++) {
    const idLen = v < 2 ? 2 : 4;
    if (p + idLen > end) return null;
    const id = v < 2 ? be16(b, p) : be32(b, p); p += idLen;
    let method = 0;
    if (v === 1 || v === 2) { if (p + 2 > end) return null; method = be16(b, p) & 15; p += 2; }
    p += 2; // data_reference_index
    const base = readUint(b, p, baseSize); p += baseSize;
    if (base === undefined || p + 2 > end) return null;
    const extents = be16(b, p); p += 2;
    const ext: { off: number; len: number }[] = [];
    for (let k = 0; k < extents && k < 1000; k++) {
      p += idxSize;
      const off = readUint(b, p, offSize); p += offSize;
      const len = readUint(b, p, lenSize); p += lenSize;
      if (off === undefined || len === undefined || p > end) return null;
      ext.push({ off, len });
    }
    if (!exifIds.includes(id) || !ext.length || method > 1) continue;
    const origin = method === 1 ? (idat ? idat.body : -1) : 0;
    if (origin < 0) continue;
    // concatenate the extents (almost always one); a zero length means "to the end of the file"
    const parts = ext.map((x) => { const s = origin + base + x.off; return b.subarray(Math.min(s, b.length), Math.min(x.len ? s + x.len : b.length, b.length)); });
    const data = parts.length === 1 ? parts[0]! : Uint8Array.from(parts.flatMap((x) => Array.from(x)));
    if (data.length < 12) continue;
    // payload: u32 exif_tiff_header_offset, then (often) "Exif\0\0", then the TIFF header
    const skip = be32(data, 0);
    const found = parseTiff(data, 4 + skip, "heif") ?? (ascii4(data, 4) === "Exif" ? parseTiff(data, 10, "heif") : null) ?? parseTiff(data, 4, "heif");
    if (found) return found;
  }
  return null;
}

/** EXIF identity tags from a JPEG, TIFF-based raw file or HEIC/HEIF; `null` when there is no readable EXIF. Never throws. */
export function readExif(bytes: Uint8Array): ExifInfo | null {
  try {
    const b = bytes;
    if (b.length < 8) return null;
    if (b[0] === 0xff && b[1] === 0xd8) return fromJpeg(b);
    if ((b[0] === 0x49 && b[1] === 0x49) || (b[0] === 0x4d && b[1] === 0x4d)) return parseTiff(b, 0, "tiff");
    if (ascii4(b, 4) === "ftyp") return fromHeif(b);
    return null;
  } catch {
    return null; // belt and braces: every access above is bounds-checked
  }
}

// ---- grouping photos into devices ----

/** Make spellings → brand. Keys are lower-case, already stripped of company suffixes by `normMake`. */
const MAKE_ALIASES: Record<string, string> = {
  nikon: "Nikon", canon: "Canon", sony: "Sony", fujifilm: "Fujifilm", fuji: "Fujifilm", olympus: "Olympus", "om digital solutions": "OM System",
  panasonic: "Panasonic", pentax: "Pentax", "ricoh imaging": "Ricoh", ricoh: "Ricoh", leica: "Leica", "leica camera": "Leica", sigma: "Sigma",
  hasselblad: "Hasselblad", "samsung techwin": "Samsung", gopro: "GoPro", dji: "DJI", "konica minolta": "Konica Minolta", minolta: "Minolta", "eastman kodak": "Kodak", kodak: "Kodak",
  apple: "Apple", google: "Google", samsung: "Samsung", xiaomi: "Xiaomi", oneplus: "OnePlus", huawei: "Huawei", honor: "Honor", oppo: "OPPO",
  vivo: "vivo", realme: "realme", motorola: "Motorola", "hmd global": "HMD", nokia: "Nokia", "lg electronics": "LG", lge: "LG", zte: "ZTE",
  nothing: "Nothing", fairphone: "Fairphone", meizu: "Meizu", asus: "ASUS", essential: "Essential", tecno: "TECNO", infinix: "Infinix",
};
/** Brands whose photos come from phones (Samsung and Sony also made cameras: decided per model below). */
const PHONE_BRANDS = new Set(["Apple", "Google", "Xiaomi", "OnePlus", "Huawei", "Honor", "OPPO", "vivo", "realme", "Motorola", "HMD", "Nokia", "LG", "ZTE", "Nothing", "Fairphone", "Meizu", "Essential", "TECNO", "Infinix"]);

const COMPANY_SUFFIX = /(?:,\s*|\s+)(?:corporation|corp\.?|co\.?,?\s*ltd\.?|company|limited|ltd\.?|inc\.?|imaging|gmbh|ag|s\.a\.?)$/i;

function normMake(raw: string): string {
  let s = raw.replace(/\s+/g, " ").trim();
  for (let i = 0; i < 3 && COMPANY_SUFFIX.test(s); i++) s = s.replace(COMPANY_SUFFIX, "").trim(); // "RICOH IMAGING COMPANY, LTD." → "RICOH"
  return MAKE_ALIASES[s.toLowerCase()] ?? s;
}

/** Drop a repeated brand from the model ("NIKON D750" → "D750", "Canon EOS R6" → "EOS R6", "PENTAX K10D" → "K10D"). */
function normModel(make: string, rawMake: string, model: string): string {
  let m = model.replace(/\s+/g, " ").trim();
  for (const prefix of [make, rawMake.split(/\s+/)[0] ?? ""]) {
    if (prefix && m.toLowerCase().startsWith(prefix.toLowerCase() + " ")) { m = m.slice(prefix.length + 1).trim(); break; }
  }
  return m || model.trim();
}

function kindFor(make: string, model: string): DeviceKind {
  if (make === "Apple") return /ipad/i.test(model) ? "tablet" : "phone";
  if (make === "Samsung") return /^(SM-|GT-|SCH-|SGH-|SC-|Galaxy)/i.test(model) ? (/^SM-[TX]/i.test(model) ? "tablet" : "phone") : "camera";
  if (make === "Sony") return /^(XQ-|SO-|SOG|Xperia|[CDEFG]\d{4}\b)/i.test(model) ? "phone" : "camera";
  return PHONE_BRANDS.has(make) ? "phone" : "camera";
}

/** "YYYY:MM:DD HH:MM:SS" → "YYYY-MM-DDTHH:MM:SS" (local camera time, no zone); undefined when it does not look like a date. */
export function exifDateToIso(s?: string): string | undefined {
  const m = s && /^(\d{4})[:-](\d{2})[:-](\d{2})[ T](\d{2}):(\d{2}):(\d{2})/.exec(s);
  if (!m || m[1] === "0000") return undefined;
  return `${m[1]}-${m[2]}-${m[3]}T${m[4]}:${m[5]}:${m[6]}`;
}

/** DCIM folder names cameras/phones create (DCF "nnnXXXXX" directories), for files without EXIF. */
const DCIM_HINTS: { re: RegExp; make: string; kind: DeviceKind }[] = [
  { re: /^\d{3}CANON$/i, make: "Canon", kind: "camera" },
  { re: /^\d{3}NIKON$/i, make: "Nikon", kind: "camera" },
  { re: /^\d{3}MSDCF$/i, make: "Sony", kind: "camera" },
  { re: /^\d{3}OLYMP$/i, make: "Olympus", kind: "camera" },
  { re: /^\d{3}_FUJI$/i, make: "Fujifilm", kind: "camera" },
  { re: /^\d{3}GOPRO$/i, make: "GoPro", kind: "camera" },
  { re: /^DJI_\d{3}$/i, make: "DJI", kind: "camera" },
  { re: /^\d{3}APPLE$/i, make: "Apple", kind: "phone" },
];

function dcimHint(path: string): { make: string; kind: DeviceKind; folder: string } | undefined {
  const parts = path.split(/[\\/]+/).filter(Boolean);
  parts.pop(); // file name
  for (let i = parts.length - 1; i >= 0; i--) {
    const seg = parts[i]!;
    const h = DCIM_HINTS.find((x) => x.re.test(seg));
    if (h) return { make: h.make, kind: h.kind, folder: seg };
    if (/^camera$/i.test(seg) && /^dcim$/i.test(parts[i - 1] ?? "")) return { make: "Android", kind: "phone", folder: "DCIM/Camera" };
  }
  return undefined;
}

interface Group {
  make: string; model: string; serial?: string; kind: DeviceKind; count: number; dates: string[];
  lenses: Set<string>; software: Set<string>; folders: Set<string>; reasons: string[]; fromHint?: boolean;
}

const slug = (s: string) => s.toLowerCase().replace(/\s+/g, "-");

/**
 * Cameras and phones behind a folder of photos: one device per Make+Model (and body serial when the photos carry one), with
 * how many photos, first/last capture time, lenses and software seen. Photos without EXIF still count when their DCIM folder
 * name gives the brand away (100CANON, 100NIKON, 100MSDCF, 100OLYMP, 100_FUJI, 100GOPRO, DJI_001, 100APPLE, DCIM/Camera).
 */
export function cameraFromFolder(files: { path: string; exif: ExifInfo | null }[]): SensedDevice[] {
  const groups = new Map<string, Group>();
  const noExif: { path: string }[] = [];
  for (const f of files) {
    const e = f.exif;
    if (!e?.make && !e?.model) { noExif.push(f); continue; }
    const rawMake = e.make ?? "";
    const make = rawMake ? normMake(rawMake) : "Unknown";
    const model = e.model ? normModel(make, rawMake, e.model) : "Unknown";
    const base = `${slug(make)}:${slug(model)}`;
    const key = e.bodySerialNumber ? `${base}:${e.bodySerialNumber}` : base;
    let g = groups.get(key);
    if (!g) {
      g = { make, model, kind: kindFor(make, model), count: 0, dates: [], lenses: new Set(), software: new Set(), folders: new Set(), reasons: [] };
      if (e.bodySerialNumber) g.serial = e.bodySerialNumber;
      g.reasons.push(`EXIF Make “${rawMake}”, Model “${e.model ?? ""}”`);
      groups.set(key, g);
    }
    g.count++;
    const d = exifDateToIso(e.dateTimeOriginal) ?? exifDateToIso(e.dateTime);
    if (d) g.dates.push(d);
    const lens = e.lensModel ?? e.lensMake;
    if (lens) g.lenses.add(lens);
    if (e.software) g.software.add(e.software);
    const dir = f.path.split(/[\\/]+/).slice(0, -1).pop();
    if (dir) g.folders.add(dir);
  }
  // photos without a serial join the one same-model body that has a serial
  for (const [key, g] of groups) {
    if (g.serial) continue;
    const bodies = [...groups.entries()].filter(([k, o]) => o.serial && k.startsWith(key + ":"));
    if (bodies.length !== 1) continue;
    const body = bodies[0]![1];
    body.count += g.count; body.dates.push(...g.dates); g.lenses.forEach((x) => body.lenses.add(x)); g.software.forEach((x) => body.software.add(x)); g.folders.forEach((x) => body.folders.add(x));
    groups.delete(key);
  }
  // DCIM folder hints for photos without EXIF
  for (const f of noExif) {
    const h = dcimHint(f.path);
    if (!h) continue;
    const same = [...groups.values()].filter((g) => !g.fromHint && g.make === h.make);
    const g: Group = same.length === 1 ? same[0]! : groups.get(`dcim:${slug(h.make)}`) ?? (() => {
      const n: Group = { make: h.make, model: "", kind: h.kind, count: 0, dates: [], lenses: new Set(), software: new Set(), folders: new Set(), reasons: [], fromHint: true };
      groups.set(`dcim:${slug(h.make)}`, n);
      return n;
    })();
    g.count++;
    g.folders.add(h.folder);
    const why = `DCIM folder ${h.folder} is ${h.make}'s naming (photo without EXIF)`;
    if (!g.reasons.includes(why)) g.reasons.push(why);
  }

  return [...groups.values()].map((g) => {
    const dates = [...g.dates].sort();
    const details: Record<string, string> = { photos: String(g.count) };
    if (dates.length) { details.firstPhoto = dates[0]!; details.lastPhoto = dates[dates.length - 1]!; }
    if (g.lenses.size) details.lenses = [...g.lenses].join(", ");
    if (g.software.size) details.software = [...g.software].join(", ");
    if (g.folders.size) details.folders = [...g.folders].join(", ");
    const hint = g.fromHint;
    const what = g.kind === "phone" ? "phone" : g.kind === "tablet" ? "tablet" : "camera";
    return {
      id: hint ? `exif:${slug(g.make)}:dcim` : `exif:${slug(g.make)}:${slug(g.model)}${g.serial ? `:${g.serial}` : ""}`,
      name: hint ? `${g.make} ${what}` : g.model.toLowerCase().startsWith(g.make.toLowerCase()) ? g.model : `${g.make} ${g.model}`,
      kind: g.kind,
      transport: "unknown",
      via: ["folder-exif"],
      vendor: g.make,
      ...(g.serial ? { serial: g.serial } : {}),
      details,
      reasons: g.reasons,
    } satisfies SensedDevice;
  });
}
