/**
 * Android binary XML (AndroidManifest.xml and res/xml/* inside an APK) and the protobuf XML of app bundles (AAB), both into one element
 * tree. Layout after AOSP's ResourceTypes.h and aapt2's Resources.proto. The string pool and typed-value formatting are shared with
 * resources.arsc.
 *
 * Android reads its own attributes by resource id and ignores their names, so apps that strip or fake the names still run. The names
 * here come from the id for that reason.
 */
import { Reader } from "../../binary/bytes.js";
import { clip } from "./shared.js";

export class AxmlError extends Error { constructor(message: string) { super(message); this.name = "AxmlError"; } }

export const ANDROID_NS = "http://schemas.android.com/apk/res/android";
const MAX_ELEMENTS = 200_000;
const MAX_ATTRIBUTES = 1_000_000;
const MAX_DEPTH = 256;
/** Longest string decoded, in bytes. Entries may overlap, so a small pool can describe the same long string many times. */
const MAX_STRING = 200_000;
/** Most string bytes decoded from one pool, for the same reason. The largest real resource tables stay well below this. */
const MAX_POOL_BYTES = 64_000_000;

/* ---------------- string pool and typed values (shared with arsc.ts) ---------------- */

export interface StringPool { count: number; get(i: number): string | undefined }

/** Read a RES_STRING_POOL_TYPE chunk. Strings are decoded when asked for: resources.arsc can hold hundreds of thousands. */
export function readStringPool(r: Reader, off: number, end: number): StringPool {
  const headerSize = r.u16(off + 2), declared = r.u32(off + 8), utf8 = (r.u32(off + 16) & 0x100) !== 0, start = off + r.u32(off + 20);
  const index = off + Math.max(headerSize, 28), count = Math.max(0, Math.min(declared, Math.floor((Math.min(end, r.length) - index) / 4)));
  const dec = new TextDecoder(utf8 ? "utf-8" : "utf-16le"), cache = new Map<number, string>();
  let budget = MAX_POOL_BYTES;
  /** A length is one unit, or two when the top bit of the first is set. */
  const len8 = (p: number): [number, number] => { const a = r.u8(p); return a & 0x80 ? [(a & 0x7f) << 8 | r.u8(p + 1), p + 2] : [a, p + 1]; };
  const decode = (i: number): string | undefined => {
    const at = start + r.u32(index + i * 4); if (!r.has(at, 2)) return undefined;
    let p: number, n: number;
    if (utf8) { [, p] = len8(at); [n, p] = len8(p); }
    else { const a = r.u16(at); if (a & 0x8000) { n = ((a & 0x7fff) << 16 | r.u16(at + 2)) * 2; p = at + 4; } else { n = a * 2; p = at + 2; } }
    n = Math.min(n, MAX_STRING); if (!r.has(p, n) || (budget -= n) < 0) return undefined;
    return dec.decode(r.slice(p, n));
  };
  return {
    count,
    get(i) {
      if (!(i >= 0 && i < count)) return undefined;
      const known = cache.get(i); if (known !== undefined) return known;
      let s: string | undefined; try { s = decode(i); } catch { return undefined; } // a length that runs past the end of the file
      if (s !== undefined && cache.size < 50_000) cache.set(i, s);
      return s;
    },
  };
}

export type ResValueType = "null" | "reference" | "attribute" | "string" | "float" | "dimension" | "fraction" | "int" | "hex" | "boolean" | "color" | "unknown";
const VALUE_TYPES: Record<number, ResValueType> = { 0: "null", 1: "reference", 2: "attribute", 3: "string", 4: "float", 5: "dimension", 6: "fraction", 7: "reference", 8: "attribute", 0x10: "int", 0x11: "hex", 0x12: "boolean", 0x1c: "color", 0x1d: "color", 0x1e: "color", 0x1f: "color" };
export const valueType = (t: number): ResValueType => VALUE_TYPES[t] ?? "unknown";
const f32 = new DataView(new ArrayBuffer(4));
const short = (n: number) => String(Number(n.toFixed(4)));
/** 24-bit mantissa, then where the binary point sits, then the unit. */
const complex = (d: number, units: string[]) => `${short(((d & 0xffffff00) | 0) / 256 * [1, 2 ** -7, 2 ** -15, 2 ** -23][d >> 4 & 3]!)}${units[d & 0xf] ?? ""}`;
/** A Res_value as aapt prints it. String values need the pool they index. */
export function formatValue(type: number, data: number, pool?: StringPool): string {
  switch (valueType(type)) {
    case "null": return data === 1 ? "@empty" : "@null";
    case "reference": return data ? `@0x${data.toString(16).padStart(8, "0")}` : "@null";
    case "attribute": return `?0x${data.toString(16).padStart(8, "0")}`;
    case "string": return pool?.get(data) ?? "";
    case "float": f32.setUint32(0, data); return short(f32.getFloat32(0));
    case "dimension": return complex(data, ["px", "dp", "sp", "pt", "in", "mm"]);
    case "fraction": { const p = (data & 0xf) === 1; return `${short(((data & 0xffffff00) | 0) / 256 * [1, 2 ** -7, 2 ** -15, 2 ** -23][data >> 4 & 3]! * 100)}%${p ? "p" : ""}`; }
    case "int": return String(data | 0);
    case "hex": return `0x${data.toString(16)}`;
    case "boolean": return data ? "true" : "false";
    case "color": return `#${data.toString(16).padStart(8, "0")}`;
    default: return `(type 0x${type.toString(16)}) 0x${data.toString(16)}`;
  }
}

/* ---------------- element tree ---------------- */

export interface XmlAttribute { name: string; /** Namespace URI. */ ns?: string; value: string; type: ResValueType; /** The raw 32-bit value: a resource id for references. */ data: number; /** The attribute's own resource id. */ id?: number }
export interface XmlElement { name: string; ns?: string; attributes: XmlAttribute[]; children: XmlElement[]; text?: string }
export interface XmlDocument { root: XmlElement; namespaces: { prefix: string; uri: string }[]; /** What was damaged or left out. */ notes: string[] }

/** An `android:` attribute. An attribute of the same name outside Android's namespace is ignored, as Android ignores it. */
export const androidAttr = (e: XmlElement, name: string): XmlAttribute | undefined => e.attributes.find((a) => a.name === name && a.ns === ANDROID_NS);
/** An attribute without a namespace, such as the manifest's `package`. */
export const plainAttr = (e: XmlElement, name: string): string | undefined => e.attributes.find((a) => a.name === name && !a.ns)?.value;
export const childrenOf = (e: XmlElement, ...names: string[]): XmlElement[] => e.children.filter((c) => names.includes(c.name));

export const isAxml = (b: Uint8Array) => b.length >= 8 && b[0] === 3 && b[1] === 0 && b[2] === 8 && b[3] === 0;

/** Builds the tree from start/end events with the limits both formats share. */
class TreeBuilder {
  root?: XmlElement; notes: string[] = []; private stack: XmlElement[] = []; private elements = 0; private attrs = 0; private skipping = 0;
  open(e: XmlElement) {
    if (this.skipping || this.stack.length >= MAX_DEPTH) { this.skipping++; this.note("Elements nested deeper than 256 levels were left out."); return; }
    this.attrs += e.attributes.length;
    if (++this.elements > MAX_ELEMENTS || this.attrs > MAX_ATTRIBUTES) throw new AxmlError("too many XML elements");
    const parent = this.stack.at(-1);
    if (parent) parent.children.push(e); else if (!this.root) this.root = e; else this.note("The file holds more than one root element; the first one was read.");
    this.stack.push(e);
  }
  close() { if (this.skipping) this.skipping--; else this.stack.pop(); }
  text(s: string) { const e = this.stack.at(-1); if (e && !this.skipping && (e.text?.length ?? 0) < MAX_STRING) e.text = (e.text ?? "") + s; }
  note(s: string) { if (!this.notes.includes(s)) this.notes.push(s); }
}

/** Parse Android binary XML. Damage after the root element started gives a partial tree with a note; without a root it throws AxmlError. */
export function parseAxml(b: Uint8Array): XmlDocument {
  if (!isAxml(b)) throw new AxmlError("not Android binary XML");
  const r = new Reader(b), t = new TreeBuilder(), namespaces: XmlDocument["namespaces"] = [];
  let pool: StringPool = { count: 0, get: () => undefined }, ids: number[] = [];
  const str = (i: number) => (i === 0xffffffff ? undefined : pool.get(i) || undefined);
  try {
    // The declared file size is not used: some packers falsify it and Android copes.
    for (let off = 8, size = 0; r.has(off, 8); off += size) {
      const type = r.u16(off), header = r.u16(off + 2), body = off + header; size = r.u32(off + 4);
      if (size < 8 || header < 8 || header > size) { t.note("Reading stopped at a damaged chunk."); break; }
      if (type === 0x0001) { if (!pool.count) pool = readStringPool(r, off, off + size); }
      else if (type === 0x0180) { const n = Math.min(Math.floor((size - header) / 4), 65_536); ids = []; for (let i = 0; i < n && r.has(body + i * 4, 4); i++) ids.push(r.u32(body + i * 4)); }
      else if (type === 0x0100) { const uri = str(r.u32(body + 4)); if (uri && namespaces.length < 100) namespaces.push({ prefix: str(r.u32(body)) ?? "", uri }); }
      else if (type === 0x0102) {
        const attributes: XmlAttribute[] = [], start = body + r.u16(body + 8), step = Math.max(20, r.u16(body + 10)), n = r.u16(body + 12);
        for (let i = 0; i < n; i++) {
          const a = start + i * step; if (!r.has(a, 20)) { t.note("An element's attributes run past the end of the file."); break; }
          const nameAt = r.u32(a + 4), id = ids[nameAt], vt = r.u8(a + 15), data = r.u32(a + 16), known = id === undefined ? undefined : ATTR_NAMES[id];
          const system = id !== undefined && id >>> 24 === 1;
          const value = valueType(vt) === "string" ? pool.get(data) ?? str(r.u32(a + 8)) ?? "" : formatValue(vt, data, pool);
          attributes.push({ name: known ?? str(nameAt) ?? (id ? `attr_0x${id.toString(16)}` : "?"), ns: system ? ANDROID_NS : str(r.u32(a)), value, type: valueType(vt), data, id });
        }
        t.open({ name: str(r.u32(body + 4)) ?? "?", ns: str(r.u32(body)), attributes, children: [] });
      }
      else if (type === 0x0103) t.close();
      else if (type === 0x0104) { const s = str(r.u32(body)); if (s) t.text(s); }
    }
  } catch (e) { if (e instanceof AxmlError || !t.root) throw new AxmlError((e as Error).message); t.note("The file ends in the middle of an element."); }
  if (!t.root) throw new AxmlError("the file holds no XML element");
  return { root: t.root, namespaces, notes: t.notes };
}

/** Parse the protobuf XML that Android app bundles use (aapt.pb.XmlNode). Throws AxmlError when it is not that. */
export function parseProtoXml(b: Uint8Array): XmlDocument {
  const r = new Reader(b), t = new TreeBuilder(), namespaces: XmlDocument["namespaces"] = [];
  const dec = new TextDecoder();
  /** The fields of the message in [p, end): number, and either a length-delimited range or a varint. */
  function* fields(p: number, end: number): Generator<{ no: number; at: number; to: number; num: number }> {
    while (p < end) {
      let [tag, n] = r.uleb(p); p += n; const wire = tag % 8, no = Math.floor(tag / 8);
      if (wire === 0) { const [num, m] = r.uleb(p); p += m; yield { no, at: p, to: p, num }; }
      else if (wire === 2) { [tag, n] = r.uleb(p); p += n; if (p + tag > end) throw new AxmlError("not protobuf XML"); yield { no, at: p, to: p + tag, num: 0 }; p += tag; }
      else if (wire === 5) p += 4; else if (wire === 1) p += 8; else throw new AxmlError("not protobuf XML");
    }
  }
  const text = (f: { at: number; to: number }) => dec.decode(r.slice(f.at, Math.min(f.to - f.at, MAX_STRING)));
  const node = (from: number, to: number, depth: number) => {
    for (const f of fields(from, to)) {
      if (f.no === 2) { const s = text(f); if (s.trim()) t.text(s); }
      if (f.no !== 1) continue;
      const e: XmlElement = { name: "?", attributes: [], children: [] }, kids: [number, number][] = [];
      for (const g of fields(f.at, f.to)) {
        if (g.no === 1) { const ns = { prefix: "", uri: "" }; for (const h of fields(g.at, g.to)) { if (h.no === 1) ns.prefix = text(h); if (h.no === 2) ns.uri = text(h); } if (ns.uri && namespaces.length < 100) namespaces.push(ns); }
        else if (g.no === 2) e.ns = text(g) || undefined;
        else if (g.no === 3) e.name = text(g);
        else if (g.no === 4) {
          const a: XmlAttribute = { name: "?", value: "", type: "string", data: 0 };
          for (const h of fields(g.at, g.to)) { if (h.no === 1) a.ns = text(h) || undefined; if (h.no === 2) a.name = text(h); if (h.no === 3) a.value = text(h); if (h.no === 5 && h.num) a.id = h.num; }
          e.attributes.push(a); if (e.attributes.length > 65_535) throw new AxmlError("too many XML attributes");
        }
        else if (g.no === 5) kids.push([g.at, g.to]);
      }
      t.open(e);
      if (depth < MAX_DEPTH) for (const [a, z] of kids) node(a, z, depth + 1); else if (kids.length) t.note("Elements nested deeper than 256 levels were left out.");
      t.close();
    }
  };
  try { node(0, b.length, 1); } catch (e) { throw e instanceof AxmlError ? e : new AxmlError("not protobuf XML"); }
  if (!t.root || !/^[\w.:-]+$/.test(t.root.name)) throw new AxmlError("not protobuf XML");
  return { root: t.root, namespaces, notes: t.notes };
}

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };
const unescapeXml = (s: string) => s.replace(/&(?:#(\d{1,7})|#x([0-9a-f]{1,6})|(amp|lt|gt|quot|apos));/gi, (all, dec?: string, hex?: string, name?: string) => { if (name) return ENTITIES[name.toLowerCase()]!; const c = dec ? parseInt(dec, 10) : parseInt(hex!, 16); return c > 0 && c <= 0x10ffff ? String.fromCodePoint(c) : all; });

/** Parse a manifest written as ordinary XML, as Android libraries (AAR) keep it. Entities a DOCTYPE declares are never expanded. */
export function parseTextXml(b: Uint8Array): XmlDocument {
  const text = new TextDecoder().decode(b.subarray(0, 4_000_000)), t = new TreeBuilder(), namespaces: XmlDocument["namespaces"] = [];
  // "<" ends every part and a name is taken whole, so no text makes this look at the same characters twice
  const TAG = /<!--[\s\S]*?(?:-->|$)|<[!?][^<>]*|<(\/?)([\w.:-]+)(?![\w.:-])((?:[^<>"']|"[^<"]*"|'[^<']*')*)>/g;
  for (let m = TAG.exec(text); m; m = TAG.exec(text)) {
    if (!m[2]) continue; if (m[1]) { t.close(); continue; }
    const pairs = [...m[3]!.matchAll(/(?<![\w.:-])([\w.:-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)].map((a) => [a[1]!, unescapeXml(a[2] ?? a[3] ?? "")] as const);
    for (const [k, uri] of pairs) if (k.startsWith("xmlns:") && namespaces.length < 100) namespaces.push({ prefix: k.slice(6), uri });
    const attributes = pairs.filter(([k]) => !/^xmlns(?::|$)/.test(k)).map(([k, value]): XmlAttribute => { const i = k.indexOf(":"); return { name: k.slice(i + 1), ns: i > 0 ? namespaces.find((n) => n.prefix === k.slice(0, i))?.uri : undefined, value, type: "string", data: 0 }; });
    t.open({ name: m[2], attributes, children: [] }); if (m[3]!.endsWith("/")) t.close();
  }
  if (!t.root) throw new AxmlError("the file holds no XML element");
  return { root: t.root, namespaces, notes: t.notes };
}

const escapeXml = (s: string) => s.replace(/[&<>"\u0000-\u001f]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "\n": "&#10;", "\t": "&#9;", "\r": "&#13;" })[c] ?? "");
/** Names come from the file too, so whatever could break out of a tag is dropped. */
const safeName = (s: string) => clip(s, 200).replace(/[^\p{L}\p{N}_.:-]/gu, "_") || "_";

/** The tree as ordinary, indented XML text. `limit` caps the length: the rest is replaced by a comment. */
export function xmlToText(doc: XmlDocument, limit = 2_000_000): string {
  const prefixes = new Map(doc.namespaces.map((n) => [n.uri, n.prefix])); if (!prefixes.get(ANDROID_NS)) prefixes.set(ANDROID_NS, "android");
  const qualified = (ns: string | undefined, name: string) => { const p = ns && prefixes.get(ns); return safeName(p ? `${p}:${name}` : name); };
  const out: string[] = ['<?xml version="1.0" encoding="utf-8"?>']; let size = 0, cut = false;
  const line = (depth: number, s: string) => { if (cut) return; if ((size += s.length + depth * 2 + 1) > limit) { cut = true; out.push("<!-- the rest was left out: too long -->"); return; } out.push("  ".repeat(depth) + s); };
  const walk = (e: XmlElement, depth: number, extra = "") => {
    if (cut) return;
    let attrs = ""; for (const a of e.attributes) { if (attrs.length > limit) break; attrs += ` ${qualified(a.ns, a.name)}="${escapeXml(a.value)}"`; }
    const name = qualified(e.ns, e.name), text = e.text?.trim() ? escapeXml(e.text.trim()) : "";
    if (!e.children.length) { line(depth, text ? `<${name}${extra}${attrs}>${text}</${name}>` : `<${name}${extra}${attrs}/>`); return; }
    line(depth, `<${name}${extra}${attrs}>${text}`); for (const c of e.children) walk(c, depth + 1); line(depth, `</${name}>`);
  };
  walk(doc.root, 0, [...prefixes].map(([uri, p]) => ` xmlns${p ? `:${safeName(p)}` : ""}="${escapeXml(uri)}"`).join(""));
  return out.join("\n") + "\n";
}

/** Public ids of the attributes that manifests and network security files use (AOSP core/res/res/values/public-final.xml). */
export const ATTR_NAMES: Record<number, string> = {
  0x01010000: "theme", 0x01010001: "label", 0x01010002: "icon", 0x01010003: "name", 0x01010004: "manageSpaceActivity", 0x01010005: "allowClearUserData", 0x01010006: "permission",
  0x01010007: "readPermission", 0x01010008: "writePermission", 0x01010009: "protectionLevel", 0x0101000a: "permissionGroup", 0x0101000b: "sharedUserId", 0x0101000c: "hasCode",
  0x0101000d: "persistent", 0x0101000e: "enabled", 0x0101000f: "debuggable", 0x01010010: "exported", 0x01010011: "process", 0x01010012: "taskAffinity", 0x01010013: "multiprocess",
  0x01010017: "excludeFromRecents", 0x01010018: "authorities", 0x01010019: "syncable", 0x0101001a: "initOrder", 0x0101001b: "grantUriPermissions", 0x0101001c: "priority", 0x0101001d: "launchMode",
  0x0101001e: "screenOrientation", 0x0101001f: "configChanges", 0x01010020: "description", 0x01010021: "targetPackage", 0x01010023: "functionalTest", 0x01010024: "value", 0x01010025: "resource",
  0x01010026: "mimeType", 0x01010027: "scheme", 0x01010028: "host", 0x01010029: "port", 0x0101002a: "path", 0x0101002b: "pathPrefix", 0x0101002c: "pathPattern", 0x010101ea: "order",
  0x01010202: "targetActivity", 0x01010204: "allowTaskReparenting", 0x0101020c: "minSdkVersion", 0x0101021b: "versionCode", 0x0101021c: "versionName", 0x01010225: "settingsActivity",
  0x0101022b: "windowSoftInputMode", 0x0101022d: "noHistory", 0x0101026c: "anyDensity", 0x01010270: "targetSdkVersion", 0x01010271: "maxSdkVersion", 0x01010272: "testOnly", 0x0101027f: "backupAgent",
  0x01010280: "allowBackup", 0x01010281: "glEsVersion", 0x01010284: "smallScreens", 0x01010285: "normalScreens", 0x01010286: "largeScreens", 0x0101028e: "required", 0x0101029c: "killAfterRestore",
  0x010102b7: "installLocation", 0x010102ba: "restoreAnyVersion", 0x010102bf: "xlargeScreens", 0x010102d3: "hardwareAccelerated", 0x0101035a: "largeHeap", 0x0101036a: "stopWithTask",
  0x01010380: "accessibilityEventTypes", 0x01010382: "accessibilityFeedbackType", 0x01010383: "notificationTimeout", 0x01010384: "accessibilityFlags", 0x01010385: "canRetrieveWindowContent",
  0x010103a7: "parentActivityName", 0x010103a9: "isolatedProcess", 0x010103af: "supportsRtl", 0x010103bf: "singleUser", 0x010103d9: "canRequestFilterKeyEvents", 0x010103e3: "ssp",
  0x010103e4: "sspPrefix", 0x010103e5: "sspPattern", 0x010103f2: "banner", 0x010103f4: "isGame", 0x01010445: "documentLaunchMode", 0x01010447: "autoRemoveFromRecents", 0x01010473: "fullBackupOnly",
  0x010104ea: "extractNativeLibs", 0x010104eb: "fullBackupContent", 0x010104ec: "usesCleartextTraffic", 0x010104ee: "autoVerify", 0x010104f6: "resizeableActivity",
  0x010104f7: "supportsPictureInPicture", 0x01010505: "directBootAware", 0x0101050d: "canPerformGestures", 0x01010527: "networkSecurityConfig", 0x01010528: "shortcutId",
  0x01010529: "shortcutShortLabel", 0x0101052a: "shortcutLongLabel", 0x0101052c: "roundIcon", 0x01010545: "appCategory", 0x0101055b: "isFeatureSplit", 0x01010572: "compileSdkVersion",
  0x01010573: "compileSdkVersionCodename", 0x01010576: "versionCodeMajor", 0x0101057a: "appComponentFactory", 0x01010591: "isSplitRequired", 0x01010599: "foregroundServiceType",
  0x0101059a: "hasFragileUserData", 0x01010601: "allowAudioPlaybackCapture", 0x01010603: "requestLegacyExternalStorage", 0x0101060f: "canTakeScreenshot", 0x01010612: "allowNativeHeapPointerTagging",
  0x01010614: "preserveLegacyExternalStorage", 0x0101061e: "pathSuffix", 0x01010620: "pathAdvancedPattern", 0x0101062a: "knownCerts", 0x0101063e: "dataExtractionRules",
  0x01010644: "usesPermissionFlags", 0x0101064e: "requiredSplitTypes", 0x0101064f: "splitTypes", 0x0101065b: "localeConfig", 0x0101066c: "enableOnBackInvokedCallback",
};
