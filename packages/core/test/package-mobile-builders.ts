/**
 * Writers for the binary formats the package parsers read, made from the format descriptions alone (AOSP ResourceTypes.h, the Dalvik
 * executable format page, Apple's cs_blobs.h, X.690) and sharing no code with the parsers, so a misreading shows up as a failing test.
 */
import { zipSync } from "fflate";
import type { ArchiveEntry } from "../src/analyze/archive";

const enc = new TextEncoder();
export const utf8 = (s: string) => enc.encode(s);
export const cat = (...parts: (Uint8Array | number[])[]) => { const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0)); let at = 0; for (const p of parts) { out.set(p, at); at += p.length; } return out; };
export const u16 = (...v: number[]) => v.flatMap((x) => [x & 255, (x >>> 8) & 255]);
export const u32 = (...v: number[]) => v.flatMap((x) => [x & 255, (x >>> 8) & 255, (x >>> 16) & 255, (x >>> 24) & 255]);
export const be32 = (...v: number[]) => v.flatMap((x) => [(x >>> 24) & 255, (x >>> 16) & 255, (x >>> 8) & 255, x & 255]);
export const u64 = (v: number) => [...u32(v % 2 ** 32), ...u32(Math.floor(v / 2 ** 32))];
export const pad4 = (b: Uint8Array) => (b.length % 4 ? cat(b, new Array(4 - (b.length % 4)).fill(0)) : b);
export const b64 = (s: string) => new Uint8Array(Buffer.from(s, "base64"));
export const entry = (path: string, data: Uint8Array | string): ArchiveEntry => { const d = typeof data === "string" ? utf8(data) : data; return { path, bytes: d.length, data: d }; };
export const zip = (files: Record<string, Uint8Array | string>) => zipSync(Object.fromEntries(Object.entries(files).map(([k, v]) => [k, typeof v === "string" ? utf8(v) : v])));

/** Small seeded generator (mulberry32), so a failing fuzz case can be run again. */
export function rng(seed: number) { let a = seed; return () => { a = (a + 0x6d2b79f5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 2 ** 32; }; }

/** Every kind of damage a hostile or cut-off file shows: truncations, flipped bytes and 32-bit fields set to extreme values. */
export function* damaged(b: Uint8Array, cases = 400, seed = 7): Generator<Uint8Array> {
  const r = rng(seed); const extreme = [0, 1, 0x7fffffff, 0x80000000, 0xfffffffe, 0xffffffff];
  for (let i = 0; i < cases; i++) {
    if (i % 4 === 0) { yield b.slice(0, Math.floor(r() * b.length)); continue; }
    const c = b.slice();
    if (i % 4 === 1) { const at = Math.floor(r() * Math.max(1, c.length - 4)); c.set(u32(extreme[Math.floor(r() * extreme.length)]!), at); }
    else for (let k = 0; k < (i % 4 === 2 ? 1 : 12); k++) c[Math.floor(r() * c.length)] = Math.floor(r() * 256);
    yield c;
  }
}

/* ---------------- Android resources: string pool, binary XML, resources.arsc ---------------- */

/** RES_STRING_POOL_TYPE: header (28 bytes), one offset per string, then length-prefixed, NUL-terminated strings. */
export function stringPool(strings: string[], utf8Pool = false): Uint8Array {
  const offsets: number[] = []; let data = new Uint8Array(0);
  const l8 = (n: number) => (n > 127 ? [(n >> 8) | 0x80, n & 255] : [n]);
  for (const s of strings) {
    offsets.push(data.length);
    if (utf8Pool) { const b = utf8(s); data = cat(data, l8(s.length), l8(b.length), b, [0]); }
    else data = cat(data, s.length > 0x7fff ? u16((s.length >>> 16) | 0x8000, s.length & 0xffff) : u16(s.length), new Uint8Array(Buffer.from(s, "utf16le")), [0, 0]);
  }
  data = pad4(data);
  const start = 28 + strings.length * 4;
  return cat(u16(0x0001, 28), u32(start + data.length, strings.length, 0, utf8Pool ? 0x100 : 0, start, 0), u32(...offsets), data);
}

export const NS_ANDROID = "http://schemas.android.com/apk/res/android";
/** A few ids from AOSP's public-final.xml, typed in again here on purpose. */
export const ID = { theme: 0x01010000, label: 0x01010001, name: 0x01010003, permission: 0x01010006, readPermission: 0x01010007, protectionLevel: 0x01010009, debuggable: 0x0101000f, exported: 0x01010010, authorities: 0x01010018, value: 0x01010024, resource: 0x01010025, mimeType: 0x01010026, scheme: 0x01010027, host: 0x01010028, port: 0x01010029, path: 0x0101002a, pathPrefix: 0x0101002b, targetActivity: 0x01010202, minSdkVersion: 0x0101020c, versionCode: 0x0101021b, versionName: 0x0101021c, targetSdkVersion: 0x01010270, maxSdkVersion: 0x01010271, testOnly: 0x01010272, allowBackup: 0x01010280, usesCleartextTraffic: 0x010104ec, autoVerify: 0x010104ee, networkSecurityConfig: 0x01010527, enabled: 0x0101000e } as const;
export type Val = string | number | boolean | { ref: number } | { typed: [type: number, data: number] };
/** Element: name, attributes ("android:x" ones get their id), children. */
export type El = [name: string, attrs?: Record<string, Val>, children?: (El | string)[]];

export function axml(root: El, o: { utf8?: boolean; stripNames?: boolean; attrSize?: number } = {}): Uint8Array {
  // Attributes with ids come first in the pool, because the resource map is indexed like the pool.
  const withId: string[] = []; const rest: string[] = [];
  const seeAttr = (e: El) => { for (const k of Object.keys(e[1] ?? {})) if (k.startsWith("android:")) { const n = k.slice(8); if (!withId.includes(n)) withId.push(n); } for (const c of e[2] ?? []) if (typeof c !== "string") seeAttr(c); };
  seeAttr(root);
  const pooled = withId.map((n) => (o.stripNames ? "" : n));
  const S = (s: string) => { const i = rest.indexOf(s); return withId.length + (i >= 0 ? i : rest.push(s) - 1); };
  const NONE = 0xffffffff, nodes: Uint8Array[] = [], attrSize = o.attrSize ?? 20;
  const node = (type: number, body: number[]) => nodes.push(cat(u16(type, 16), u32(16 + body.length, 1, NONE), body));
  const emit = ([name, attrs = {}, kids = []]: El) => {
    const list = Object.entries(attrs).flatMap(([k, v]) => {
      const sys = k.startsWith("android:"); const [type, data, raw] = typeof v === "string" ? [3, S(v), S(v)] : typeof v === "number" ? [0x10, v, NONE] : typeof v === "boolean" ? [0x12, v ? NONE : 0, NONE] : "ref" in v ? [1, v.ref, NONE] : [v.typed[0], v.typed[1], NONE];
      return [...u32(sys ? S(NS_ANDROID) : NONE, sys ? withId.indexOf(k.slice(8)) : S(k), raw), ...u16(8), 0, type, ...u32(data), ...new Array(attrSize - 20).fill(0)];
    });
    node(0x0102, [...u32(NONE, S(name)), ...u16(20, attrSize, Object.keys(attrs).length, 0, 0, 0), ...list]);
    for (const c of kids) if (typeof c === "string") node(0x0104, [...u32(S(c)), ...u16(8), 0, 0, ...u32(0)]); else emit(c);
    node(0x0103, u32(NONE, S(name)));
  };
  node(0x0100, u32(S("android"), S(NS_ANDROID))); emit(root); node(0x0101, u32(S("android"), S(NS_ANDROID)));
  const ids = withId.map((n) => { const id = (ID as Record<string, number>)[n]; if (!id) throw new Error(`no id for ${n}`); return id; });
  const body = cat(stringPool([...pooled, ...rest], o.utf8), u16(0x0180, 8), u32(8 + ids.length * 4, ...ids), ...nodes);
  return cat(u16(0x0003, 8), u32(8 + body.length), body);
}

/* ---- protobuf (aapt.pb.XmlNode), as bundletool writes it ---- */
const varint = (n: number): number[] => (n < 128 ? [n] : [(n % 128) | 128, ...varint(Math.floor(n / 128))]);
const pb = (no: number, v: Uint8Array | string | number) => { if (typeof v === "number") return cat(varint(no * 8), varint(v)); const b = typeof v === "string" ? utf8(v) : v; return cat(varint(no * 8 + 2), varint(b.length), b); };
export function protoXml(root: El): Uint8Array {
  const node = ([name, attrs = {}, kids = []]: El, top = false): Uint8Array => pb(1, cat(
    ...(top ? [pb(1, cat(pb(1, "android"), pb(2, NS_ANDROID), pb(3, cat(pb(1, 2)))))] : []), pb(3, name),
    ...Object.entries(attrs).map(([k, v]) => { const sys = k.startsWith("android:"), n = sys ? k.slice(8) : k; return pb(4, cat(...(sys ? [pb(1, NS_ANDROID)] : []), pb(2, n), pb(3, String(v)), pb(4, cat(pb(1, 3))), ...(sys ? [pb(5, (ID as Record<string, number>)[n]!)] : []))); }),
    ...kids.map((c) => pb(5, typeof c === "string" ? pb(2, c) : cat(node(c), pb(3, pb(1, 4))))),
  ));
  return cat(node(root, true), pb(3, pb(1, 2)));
}

/* ---- resources.arsc ---- */
export type ResVal = string | number | boolean | { ref: number } | { style: true } | null;
export interface ResType { name: string; /** Resource names in order: entry 0 is id 0x7fTT0000. */ keys: string[]; /** One value list per configuration; "" is the default. */ configs: Record<string, ResVal[]>; layout?: "sparse" | "offset16" | "compact" }

/** ResTable_config with only the locale set (language and country as two letters each, or packed three-letter/three-digit codes). */
export function resConfig(locale: string, density = 0): number[] {
  const [lang = "", region = ""] = locale.split("-");
  const pack = (s: string, base: number) => { if (!s) return [0, 0]; if (s.length === 2) return [s.charCodeAt(0), s.charCodeAt(1)]; const [a, b, c] = [...s].map((x) => x.charCodeAt(0) - base) as [number, number, number]; return [0x80 | (c << 2) | (b >> 3), ((b & 7) << 5) | a]; };
  return [...u32(64), ...u16(0, 0), ...pack(lang, 97), ...pack(region, 48), 0, 0, ...u16(density), ...new Array(48).fill(0)];
}

export function arsc(types: ResType[], o: { id?: number; name?: string; utf8?: boolean; typeOffset?: number } = {}): Uint8Array {
  const values: string[] = [], keys = [...new Set(types.flatMap((t) => t.keys))];
  const val = (v: Exclude<ResVal, null | { style: true }>): [number, number] => { if (typeof v === "string") { let i = values.indexOf(v); if (i < 0) i = values.push(v) - 1; return [3, i]; } return typeof v === "number" ? [0x10, v] : typeof v === "boolean" ? [0x12, v ? 0xffffffff : 0] : [1, v.ref]; };
  const typeChunks = types.flatMap((t, ti) => {
    const id = ti + 1 + (o.typeOffset ?? 0);
    const spec = cat(u16(0x0202, 16), u32(16 + t.keys.length * 4), [id, 0, 0, 0], u32(t.keys.length, ...t.keys.map(() => 0)));
    return [spec, ...Object.entries(t.configs).map(([locale, vals]) => {
      const entries: Uint8Array[] = []; const offs: [number, number][] = []; let at = 0;
      vals.forEach((v, i) => {
        if (v === null) return; offs.push([i, at]); const key = keys.indexOf(t.keys[i]!);
        const e = typeof v === "object" && "style" in v ? cat(u16(16, 1), u32(key, 0, 0)) : t.layout === "compact" ? cat(u16(key, 8 | (val(v)[0] << 8)), u32(val(v)[1])) : cat(u16(8, 0), u32(key), u16(8), [0, val(v)[0]], u32(val(v)[1]));
        entries.push(e); at += e.length;
      });
      const at2 = new Map(offs);
      const index = t.layout === "sparse" ? cat(...offs.map(([i, x]) => u16(i, x / 4))) : t.layout === "offset16" ? pad4(cat(u16(...vals.map((_, i) => (at2.has(i) ? at2.get(i)! / 4 : 0xffff))))) : cat(u32(...vals.map((_, i) => at2.get(i) ?? 0xffffffff)));
      const cfg = locale.startsWith("dpi") ? resConfig("", Number(locale.slice(3))) : resConfig(locale), header = 20 + cfg.length;
      return cat(u16(0x0201, header), u32(header + index.length + at), [id, t.layout === "sparse" ? 1 : t.layout === "offset16" ? 2 : 0, 0, 0], u32(t.layout === "sparse" ? offs.length : vals.length, header + index.length), cfg, index, ...entries);
    })];
  });
  const typePool = stringPool(types.map((t) => t.name)), keyPool = stringPool(keys, true), name = new Uint8Array(256); name.set(new Uint8Array(Buffer.from(o.name ?? "com.example.app", "utf16le")));
  const body = cat(typePool, keyPool, ...typeChunks);
  const pkg = cat(u16(0x0200, 288), u32(288 + body.length, o.id ?? 0x7f), name, u32(288, types.length, 288 + typePool.length, keys.length, o.typeOffset ?? 0), body);
  const pool = stringPool(values, o.utf8 ?? true);
  return cat(u16(0x0002, 12), u32(12 + pool.length + pkg.length, 1), pool, pkg);
}

/* ---------------- dex ---------------- */

export interface DexSpec { classes: { name: string; superclass?: string; flags?: number; methods?: { name: string; flags: number }[] }[]; strings?: string[]; version?: string }

/** Modified UTF-8, one UTF-16 unit at a time. */
const mutf8 = (s: string): number[] => Array.from({ length: s.length }, (_, i) => s.charCodeAt(i)).flatMap((c) => (c !== 0 && c < 0x80 ? [c] : c < 0x800 ? [0xc0 | (c >> 6), 0x80 | (c & 0x3f)] : [0xe0 | (c >> 12), 0x80 | ((c >> 6) & 0x3f), 0x80 | (c & 0x3f)]));

/** A dex file: header, string/type/proto/method/class tables, then class data and string data. Checksum and signature are left zero. */
export function dex({ classes, strings: extra = [], version = "035" }: DexSpec): Uint8Array {
  const desc = (n: string) => `L${n.replace(/\./g, "/")};`;
  const names = new Set<string>(["V", ...extra]); for (const c of classes) { names.add(desc(c.name)); if (c.superclass !== "") names.add(desc(c.superclass ?? "java.lang.Object")); for (const m of c.methods ?? []) names.add(m.name); }
  const plain = new Set(extra), strings = [...names].sort((a, b) => (a < b ? -1 : 1)), S = new Map(strings.map((s, i) => [s, i]));
  const types = strings.filter((s) => s === "V" || (/^L.+;$/.test(s) && !plain.has(s))), T = new Map(types.map((t, i) => [t, i]));
  const methods = classes.flatMap((c) => (c.methods ?? []).map((m) => ({ c, m }))).sort((a, b) => T.get(desc(a.c.name))! - T.get(desc(b.c.name))! || S.get(a.m.name)! - S.get(b.m.name)!);
  const stringOff = 0x70, typeOff = stringOff + strings.length * 4, protoOff = typeOff + types.length * 4, methodOff = protoOff + 12, classOff = methodOff + methods.length * 8, dataOff = classOff + classes.length * 32;
  const data: number[] = [], methodsOf = new Map<unknown, { m: { flags: number }; i: number }[]>(); methods.forEach(({ c, m }, i) => methodsOf.set(c, [...(methodsOf.get(c) ?? []), { m, i }]));
  const classDefs = classes.flatMap((c) => {
    const own = methodsOf.get(c) ?? []; let at = 0;
    if (own.length) { at = dataOff + data.length; let prev = 0; data.push(0, 0, ...varint(own.length), 0); for (const { m, i } of own) { data.push(...varint(i - prev), ...varint(m.flags), 0); prev = i; } }
    return u32(T.get(desc(c.name))!, c.flags ?? 1, c.superclass === "" ? 0xffffffff : T.get(desc(c.superclass ?? "java.lang.Object"))!, 0, 0xffffffff, 0, at, 0);
  });
  const offs = strings.map((s) => { const at = dataOff + data.length; data.push(...varint(s.length), ...mutf8(s), 0); return at; });
  const size = dataOff + data.length;
  return cat(utf8(`dex\n${version}`), [0], new Array(24).fill(0), u32(size, 0x70, 0x12345678, 0, 0, 0, strings.length, stringOff, types.length, typeOff, 1, protoOff, 0, 0, methods.length, methods.length ? methodOff : 0, classes.length, classes.length ? classOff : 0, data.length, dataOff),
    u32(...offs), u32(...types.map((t) => S.get(t)!)), u32(S.get("V")!, T.get("V")!, 0), methods.flatMap(({ c, m }) => [...u16(T.get(desc(c.name))!, 0), ...u32(S.get(m.name)!)]), classDefs, data);
}

/* ---------------- code signatures ---------------- */

export interface SignSpec { identifier: string; team?: string; flags?: number; entitlements?: string; der?: boolean; cms?: Uint8Array }
/** An embedded code signature (cs_blobs.h): SuperBlob → CodeDirectory v2.2, entitlements, DER entitlements, CMS wrapper. */
export function superBlob(o: SignSpec): Uint8Array {
  const ident = cat(utf8(o.identifier), [0]), team = o.team ? cat(utf8(o.team), [0]) : new Uint8Array(0), head = 52;
  const cd = cat(be32(0xfade0c02, head + ident.length + team.length, 0x20200, o.flags ?? 0, head + ident.length + team.length, head, 0, 0, 0), [32, 2, 0, 12], be32(0, 0, o.team ? head + ident.length : 0), ident, team);
  const blobs: [number, Uint8Array][] = [[0, cd]]; const wrap = (magic: number, d: Uint8Array) => cat(be32(magic, 8 + d.length), d);
  if (o.entitlements) blobs.push([5, wrap(0xfade7171, utf8(o.entitlements))]);
  if (o.der) blobs.push([7, wrap(0xfade7172, new Uint8Array([0x70, 0]))]);
  if (o.cms) blobs.push([0x10000, wrap(0xfade0b01, o.cms)]);
  let at = 12 + blobs.length * 8; const index = blobs.flatMap(([t, d]) => { const x = be32(t, at); at += d.length; return x; });
  return cat(be32(0xfade0cc0, at, blobs.length), index, ...blobs.map((x) => x[1]));
}

/** A little-endian 64-bit Mach-O with dylib, version, encryption and signature load commands and named __TEXT sections. */
export function macho(o: { cpu?: number; dylibs?: string[]; platform?: number; minOs?: [number, number]; encrypted?: boolean; sections?: Record<string, Uint8Array | string>; sign?: SignSpec } = {}): Uint8Array {
  const pad = (s: string, n: number) => cat(utf8(s), new Uint8Array(n - s.length)), secs = Object.entries(o.sections ?? {}).map(([k, v]) => [k, typeof v === "string" ? utf8(v) : v] as const);
  const dylibs = (o.dylibs ?? []).map((d) => { const n = pad(d, Math.ceil((d.length + 1) / 8) * 8); return cat(u32(0xc, 24 + n.length, 24, 0, 0, 0), n); });
  const segSize = 72 + 80 * secs.length, cmdSize = segSize + dylibs.reduce((n, d) => n + d.length, 0) + 24 + 24 + (o.sign ? 16 : 0);
  let at = 32 + cmdSize; const heads: Uint8Array[] = []; for (const [k, d] of secs) { heads.push(cat(pad(k, 16), pad("__TEXT", 16), u64(at), u64(d.length), u32(at, 0, 0, 0, 0, 0, 0, 0))); at += d.length; }
  const seg = cat(u32(0x19, segSize), pad("__TEXT", 16), u64(0), u64(at), u64(0), u64(at), u32(5, 5, secs.length, 0), ...heads), sig = o.sign ? superBlob(o.sign) : undefined;
  const [major, minor] = o.minOs ?? [15, 0];
  const cmds = [seg, ...dylibs, cat(u32(0x32, 24, o.platform ?? 2, (major << 16) | (minor << 8), 18 << 16, 0)), cat(u32(0x2c, 24, 0, 0, o.encrypted ? 1 : 0, 0)), ...(sig ? [cat(u32(0x1d, 16, at, sig.length))] : [])];
  return cat(u32(0xfeedfacf, o.cpu ?? 0x0100000c, 0, 2, cmds.length, cmdSize, 0, 0), ...cmds, ...secs.map((x) => x[1]), sig ?? []);
}
export const fatMacho = (...slices: [cpu: number, bytes: Uint8Array][]) => { let at = 8 + 20 * slices.length; const heads = slices.flatMap(([cpu, d]) => { const x = be32(cpu, 0, at, d.length, 0); at += d.length; return x; }); return cat(be32(0xcafebabe, slices.length), heads, ...slices.map((s) => s[1])); };

/** Put an APK Signing Block with these signer certificates (per scheme id) before the central directory of a ZIP. */
export function signApk(apk: Uint8Array, certs: Record<number, Uint8Array>, extra: Record<number, Uint8Array> = {}): Uint8Array {
  const lp = (...d: Uint8Array[]) => { const x = cat(...d); return cat(u32(x.length), x); };
  const signer = (cert: Uint8Array) => {
    const digests = lp(lp(cat(u32(0x0103), lp(new Uint8Array(32))))), signedData = lp(digests, lp(lp(cert)), lp()), signatures = lp(), publicKey = lp();
    return lp(lp(signedData, signatures, publicKey)); // a list of signers with one signer in it
  };
  const values = [...Object.entries(certs).map(([id, c]) => [Number(id), signer(c)] as const), ...Object.entries(extra).map(([id, d]) => [Number(id), d] as const), [0x42726577, new Uint8Array(20)] as const];
  const pairs = cat(...values.map(([id, d]) => cat(u64(d.length + 4), u32(id), d))), size = pairs.length + 24;
  let eocd = apk.length - 22; while (apk[eocd] !== 0x50 || apk[eocd + 2] !== 5) eocd--;
  const dv = new DataView(apk.buffer, apk.byteOffset), cd = dv.getUint32(eocd + 16, true);
  const block = cat(u64(size), pairs, u64(size), utf8("APK Sig Block 42")), out = cat(apk.subarray(0, cd), block, apk.subarray(cd));
  out.set(u32(cd + block.length), eocd + block.length + 16); return out;
}
