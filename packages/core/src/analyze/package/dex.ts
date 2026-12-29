/**
 * Dalvik executables (classes.dex): header, string/type/class tables and class data, after the "Dalvik executable format" page of AOSP.
 * Strings and names are decoded only when asked for, so a 30 MB file is read by walking its tables, not by building objects.
 */
import { Reader } from "../../binary/bytes.js";
import { redactSecrets } from "../../util/redact.js";

export class DexError extends Error { constructor(message: string) { super(message); this.name = "DexError"; } }

const NO_INDEX = 0xffffffff;
const ACC_NATIVE = 0x100;
/** Longest string decoded, in bytes. */
const MAX_STRING = 20_000;
/** String bytes looked at per file. Table entries may overlap, so this is not bounded by the file size. */
const MAX_SCAN_BYTES = 128_000_000;
const MAX_CLASS_MEMBERS = 5_000_000;

export interface DexClass { /** Java name, e.g. "com.example.Main". */ name: string; superclass?: string; accessFlags: number }
export interface DexFile {
  version: string; strings: number; types: number; fields: number; methods: number; classes: number;
  string(i: number): string | undefined;
  /** Java name of a type: "int[]", "com.example.Main". */
  type(i: number): string | undefined;
  classAt(i: number): DexClass | undefined;
  /** Strings that pass a cheap test on their bytes: only those are decoded. */
  stringsWhere(test: (b: Uint8Array, from: number, to: number) => boolean): Generator<string>;
  /** Methods the classes declare without code because a native library holds it. */
  nativeMethods(): number;
}

const PRIMITIVES: Record<string, string> = { V: "void", Z: "boolean", B: "byte", S: "short", C: "char", I: "int", J: "long", F: "float", D: "double" };
/** "[Lcom/example/Main;" → "com.example.Main[]". */
export function javaName(descriptor: string): string {
  let d = 0; while (d < 255 && descriptor[d] === "[") d++;
  const t = descriptor.slice(d);
  return (t.startsWith("L") && t.endsWith(";") ? t.slice(1, -1).replace(/\//g, ".") : PRIMITIVES[t] ?? t) + "[]".repeat(d);
}

/** Modified UTF-8: NUL as C0 80 and characters above U+FFFF as two three-byte surrogates, which TextDecoder would refuse. */
function mutf8(b: Uint8Array, from: number, to: number): string {
  let plain = true; for (let i = from; i < to; i++) if (b[i]! >= 0x80) { plain = false; break; }
  if (plain) { let s = ""; for (let i = from; i < to; i += 8192) s += String.fromCharCode(...b.subarray(i, Math.min(to, i + 8192))); return s; }
  const units: number[] = [];
  for (let i = from; i < to; ) {
    const a = b[i++]!;
    if (a < 0x80) units.push(a);
    else if (a >> 5 === 6 && i < to) units.push((a & 0x1f) << 6 | (b[i++]! & 0x3f));
    else if (a >> 4 === 14 && i + 1 < to) { units.push((a & 0xf) << 12 | (b[i]! & 0x3f) << 6 | (b[i + 1]! & 0x3f)); i += 2; }
    else units.push(0xfffd);
  }
  let s = ""; for (let i = 0; i < units.length; i += 8192) s += String.fromCharCode(...units.slice(i, i + 8192));
  return s;
}

export const isDex = (b: Uint8Array) => b.length >= 0x70 && b[0] === 0x64 && b[1] === 0x65 && b[2] === 0x78 && b[3] === 0x0a && b[7] === 0;

/** Read one dex file. Throws DexError when the header or a table does not fit the file. */
export function parseDex(b: Uint8Array): DexFile {
  if (!isDex(b)) throw new DexError("not a dex file");
  const r = new Reader(b);
  if (r.u32(0x28) !== 0x12345678) throw new DexError("dex file with an unknown byte order");
  const table = (at: number, width: number, what: string): [count: number, off: number] => {
    const n = r.u32(at), off = r.u32(at + 4);
    if (n && !r.has(off, n * width)) throw new DexError(`the dex file's ${what} table lies outside the file`);
    return [n, off];
  };
  const [strings, stringIds] = table(0x38, 4, "string"), [types, typeIds] = table(0x40, 4, "type"), [fields] = table(0x50, 8, "field"), [methods] = table(0x58, 8, "method"), [classes, classDefs] = table(0x60, 32, "class");
  let budget = MAX_SCAN_BYTES;
  /** Where string `i`'s bytes are, without its length prefix and closing NUL. */
  const span = (i: number): [number, number] | undefined => {
    if (!(i >= 0 && i < strings)) return undefined;
    let p = r.u32(stringIds + i * 4); while (p < b.length && b[p]! & 0x80) p++; // the length prefix counts characters, not bytes
    p++; if (p > b.length) return undefined;
    let e = p; const lim = Math.min(b.length, p + MAX_STRING); while (e < lim && b[e] !== 0) e++;
    return [p, e];
  };
  const string = (i: number) => { const s = span(i); return s && mutf8(b, s[0], s[1]); };
  const type = (i: number) => { const d = i < types ? string(r.u32(typeIds + i * 4)) : undefined; return d === undefined ? undefined : javaName(d); };
  return {
    version: String.fromCharCode(b[4]!, b[5]!, b[6]!), strings, types, fields, methods, classes, string, type,
    classAt(i) {
      if (!(i >= 0 && i < classes)) return undefined;
      const at = classDefs + i * 32, name = type(r.u32(at)), parent = r.u32(at + 8);
      return name === undefined ? undefined : { name, superclass: parent === NO_INDEX ? undefined : type(parent), accessFlags: r.u32(at + 4) };
    },
    *stringsWhere(test) {
      for (let i = 0; i < strings; i++) {
        const s = span(i); if (!s) continue;
        if ((budget -= s[1] - s[0] + 1) < 0) return;
        if (test(b, s[0], s[1])) yield mutf8(b, s[0], s[1]);
      }
    },
    nativeMethods() {
      let native = 0, members = 0;
      for (let i = 0; i < classes; i++) {
        let p = r.u32(classDefs + i * 32 + 24); if (!p) continue;
        try {
          const uleb = () => { const [v, n] = r.uleb(p); p += n; return v; };
          const staticFields = uleb(), instanceFields = uleb(), direct = uleb(), virtual = uleb();
          if ((members += staticFields + instanceFields + direct + virtual) > MAX_CLASS_MEMBERS) break;
          for (let k = 0; k < staticFields + instanceFields; k++) { uleb(); uleb(); }
          for (let k = 0; k < direct + virtual; k++) { uleb(); if (uleb() & ACC_NATIVE) native++; uleb(); }
        } catch { /* class data that runs past the end of the file */ }
      }
      return native;
    },
  };
}

/* ---------------- strings and bytecode in compiled code, for apple.ts too ---------------- */

/** Links to format definitions and licences say nothing about what the app talks to. */
const BORING_URL = /^https?:\/\/(?:schemas\.|(?:www\.)?w3\.org\/|(?:www\.)?apache\.org\/licenses|xmlpull\.org|xml\.org|ns\.adobe\.com|(?:www\.)?slf4j\.org|java\.sun\.com|(?:www\.)?opensource\.org\/licenses|goo\.gle\/|issuetracker\.google\.com|developer\.android\.com|youtrack\.jetbrains\.com|localhost\/?$)/i;
const NOT_DEEP = /^(?:https?|wss?|ftp|file|content|android-app|android\.resource|jar|res|asset|data|javascript|about|blob|jdbc|market|intent|unix|tcp|udp|socks[45]?|mqtts?|rtmps?|rtsp|grpcs?|ssl|tls|dns|chrome|x)$/i;

/** URLs and app links inside a piece of text, without format definitions, licences and platform schemes. */
export function addressesIn(text: string): { urls: string[]; links: string[] } {
  const urls: string[] = [], links: string[] = [];
  for (const m of text.matchAll(/\b([a-z][a-z0-9+.-]{0,40}):\/\/[^\s"'<>\\^`{|}\u0000-\u001f]{1,2000}/gi)) {
    let end = m[0].length; while (end && ").,;]".includes(m[0][end - 1]!)) end--; // the sentence around it, not the address
    const url = m[0].slice(0, end), scheme = m[1]!;
    if (/^(?:https?|wss?)$/i.test(scheme)) { if (/^[a-z]+:\/\/[^/]*\w/i.test(url) && !BORING_URL.test(url)) urls.push(url); }
    else if (!NOT_DEEP.test(scheme)) links.push(url);
  }
  return { urls, links };
}

/** Long strings without spaces that mix letters and digits, or start a PEM block: where keys left in the code are found. */
export const keyShaped = (b: Uint8Array, from: number, to: number) => {
  const n = to - from; if (n < 20 || n > 4000) return false; const first = b[from]!;
  if (first === 0x2d && b[from + 1] === 0x2d) return true; if (n > 400 || first === 0x4c && b[to - 1] === 0x3b || first === 0x28 || first === 0x5b) return false; // type and method descriptors
  let digit = false, letter = false; for (let i = from; i < to; i++) { const c = b[i]!; if (c <= 0x20 || c > 0x7e || c === 0x24 || c === 0x3c) return false; if (c >= 0x30 && c <= 0x39) digit = true; else if (c >= 0x41 && c <= 0x5a || c >= 0x61 && c <= 0x7a) letter = true; }
  return digit && letter;
};

/** Take secrets out of text that goes into facts and evidence. One pass over all of it: the scanner is much slower in small pieces. */
export function redactList(list: string[]): string[] { const { text, found } = redactSecrets(list.join("\n")); if (!found.length) return list; const lines = text.split("\n"); return lines.length === list.length ? lines : list.map((x) => redactSecrets(x).text); }

/** "bytecode 96" when a JavaScript bundle is compiled for React Native's Hermes engine. */
export function hermesVersion(b: Uint8Array): string | undefined {
  if (b.length < 12 || ![0xc6, 0x1f, 0xbc, 0x03, 0xc1, 0x03, 0x19, 0x1f].every((x, i) => b[i] === x)) return undefined;
  return `bytecode ${new DataView(b.buffer, b.byteOffset, b.byteLength).getUint32(8, true)}`;
}

/* ---------------- what the app's dex files say together ---------------- */

export interface DexSummary {
  files: { name: string; version: string; classes: number; methods: number }[];
  classes: number; methods: number; nativeMethods: number;
  /** Classes per Java package, for the classes these files define (not ones they only refer to). */
  packages: Map<string, number>;
  /** Packages rolled up to their first three parts, largest first. */
  tree: { name: string; classes: number }[];
  urls: { value: string; source: string }[];
  /** Host names that stand alone, without a scheme. */
  hosts: { value: string; source: string }[];
  /** Links with the app's own or another app's scheme, e.g. "myapp://pay". */
  deepLinks: { value: string; source: string }[];
  /** Share of classes whose own name is one or two characters long: how renamed code looks. */
  obfuscation: { share: number; shortNames: number; classes: number; likely: boolean };
  notes: string[];
}

const MAX_PACKAGES = 100_000;
const MAX_FOUND = 2_000;
/** Without the ones that are words too: code is full of names like user.id, device.info or read.me. */
const TOP_LEVEL = "com|net|org|io|app|dev|co|ai|cloud|tech|xyz|biz|tv|gg|eu|uk|de|fr|es|nl|se|fi|dk|pl|ch|cz|ru|ua|tr|ae|cn|hk|tw|jp|kr|sg|vn|ph|au|nz|ca|mx|br|ar|cl|za|ng|ke";
/** Lower-case names that end in a known top-level domain and do not read like a Java package (com.example.app). */
const HOST = new RegExp(`^(?!(?:com|net|org|io|android|androidx|java|javax|kotlin|kotlinx|dalvik|sun|jdk|me|de|dev|app)\\.)(?:[a-z0-9][a-z0-9-]{0,62}\\.){1,5}(?:${TOP_LEVEL})(?::\\d{2,5})?$`);
/** Find "://" or a dot, the two things a URL, link or host has, before decoding anything. */
const mayHoldAddress = (b: Uint8Array, from: number, to: number) => {
  if (to - from < 4) return false;
  let dot = false, other = false;
  for (let i = from; i < to; i++) { const c = b[i]!; if (c === 0x3a && b[i + 1] === 0x2f && b[i + 2] === 0x2f && i + 2 < to) return true; if (c === 0x2e) dot = true; else if (!(c >= 0x61 && c <= 0x7a || c >= 0x30 && c <= 0x3a || c === 0x2d)) other = true; }
  return dot && !other && to - from <= 253;
};

/** Read all dex files of an app. A file that cannot be read becomes a note. */
export function summariseDex(files: { name: string; bytes: Uint8Array }[]): DexSummary {
  const out: DexSummary = { files: [], classes: 0, methods: 0, nativeMethods: 0, packages: new Map(), tree: [], urls: [], hosts: [], deepLinks: [], obfuscation: { share: 0, shortNames: 0, classes: 0, likely: false }, notes: [] };
  const seen = new Set<string>();
  const add = (list: DexSummary["urls"], value: string, source: string) => { if (list.length < MAX_FOUND && !seen.has(value)) { seen.add(value); list.push({ value, source }); } };
  let short = 0, counted = 0;
  for (const f of files) {
    let d: DexFile; try { d = parseDex(f.bytes); } catch (e) { out.notes.push(`${f.name} could not be read: ${(e as Error).message}.`); continue; }
    out.files.push({ name: f.name, version: d.version, classes: d.classes, methods: d.methods });
    out.classes += d.classes; out.methods += d.methods;
    try { // an offset inside a table may still point outside the file
      for (let i = 0; i < d.classes; i++) {
        const name = d.classAt(i)?.name; if (!name) continue;
        const dot = name.lastIndexOf("."), pkg = dot < 0 ? "(no package)" : name.slice(0, dot), own = name.slice(dot + 1).split("$")[0]!;
        if (out.packages.has(pkg) || out.packages.size < MAX_PACKAGES) out.packages.set(pkg, (out.packages.get(pkg) ?? 0) + 1);
        if (own !== "R" && own !== "") { counted++; if (own.length <= 2) short++; }
      }
      out.nativeMethods += d.nativeMethods();
      for (const s of d.stringsWhere(mayHoldAddress)) {
        if (HOST.test(s)) { add(out.hosts, s, f.name); continue; }
        const found = addressesIn(s); for (const u of found.urls) add(out.urls, u, f.name); for (const l of found.links) add(out.deepLinks, l, f.name);
      }
    } catch { out.notes.push(`${f.name} is damaged; part of it was not read.`); }
  }
  const tree = new Map<string, number>();
  for (const [pkg, n] of out.packages) { const k = pkg.split(".").slice(0, 3).join("."); tree.set(k, (tree.get(k) ?? 0) + n); }
  out.tree = [...tree].map(([name, classes]) => ({ name, classes })).sort((a, b) => b.classes - a.classes || a.name.localeCompare(b.name)).slice(0, 200);
  const share = counted ? short / counted : 0;
  out.obfuscation = { share, shortNames: short, classes: counted, likely: counted >= 50 && share >= 0.3 };
  return out;
}
