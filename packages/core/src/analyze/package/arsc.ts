/**
 * resources.arsc: enough of Android's resource table (AOSP ResourceTypes.h) to turn a reference such as @0x7f0a0001 into its name and its
 * value in the default configuration, and to list the default strings. Values are looked up on demand: a large app has 100,000 and more.
 */
import { Reader } from "../../binary/bytes.js";
import { formatValue, readStringPool, valueType, type ResValueType, type StringPool } from "./axml.js";

export class ArscError extends Error { constructor(message: string) { super(message); this.name = "ArscError"; } }

const MAX_CHUNKS = 100_000;
const MAX_REFERENCES = 10;

/** One RES_TABLE_TYPE chunk: the entries of a resource type in one configuration. */
interface TypeChunk { off: number; end: number; entries: number; count: number; sparse: boolean; offset16: boolean; config: string }
export interface ResPackage { id: number; name: string; types: StringPool; keys: StringPool; /** Split APKs number their types from here. */ typeOffset: number; chunks: Map<number, TypeChunk[]> }
export interface ResValue { /** "string/app_name". */ name: string; type: ResValueType; value: string; /** Resource id, for references. */ ref?: number; /** Configuration the value came from; "" is the default one. */ config: string }

export interface ResourceTable {
  packages: ResPackage[];
  /** Locales the app has resources for, e.g. "de" or "pt-BR". */
  locales: string[];
  notes: string[];
  /** The raw entry of a resource id: the default configuration's, else the first one that has it. */
  entry(id: number): ResValue | undefined;
  /** Follow references to a plain value. */
  resolve(id: number): string | undefined;
  /** The simple string resources of the default configuration. */
  strings(limit?: number): Generator<{ name: string; value: string }>;
}

/** Two letters as they are, or a three-letter code packed into 15 bits. */
const letters = (a: number, b: number, base: number) => (!a ? "" : a & 0x80 ? String.fromCharCode((b & 0x1f) + base, ((b & 0xe0) >> 5 | (a & 3) << 3) + base, ((a & 0x7c) >> 2) + base) : String.fromCharCode(a, b));

/** A stable name for a configuration: "" for the default, the locale when only that is set, else the locale plus "+". */
function configName(r: Reader, off: number, end: number): { name: string; locale: string } {
  const size = Math.min(r.u32(off), end - off, 256), byte = (i: number) => (i < size ? r.u8(off + i) : 0);
  const lang = letters(byte(8), byte(9), 97), region = letters(byte(10), byte(11), 48), locale = /^[a-z]{2,3}$/.test(lang) ? lang + (region.trim() ? `-${region}` : "") : "";
  let other = false; for (let i = 4; i < size; i++) if (byte(i) && (i < 8 || i > 11)) other = true;
  return { name: other ? `${locale}+` : locale, locale };
}

/** Parse resources.arsc. Throws ArscError when there is no readable table; damage further in is reported in `notes`. */
export function parseArsc(b: Uint8Array): ResourceTable {
  const r = new Reader(b), packages: ResPackage[] = [], notes: string[] = [], locales = new Set<string>();
  const note = (s: string) => { if (!notes.includes(s)) notes.push(s); };
  let values: StringPool = { count: 0, get: () => undefined }, seen = 0;
  if (!r.has(0, 12) || r.u16(0) !== 0x0002) throw new ArscError("not an Android resource table");
  /** Visit the chunks in [from, end). A chunk must be at least its header long, so this always moves on. */
  const chunks = (from: number, end: number, visit: (type: number, off: number, header: number, end: number) => void) => {
    for (let off = from; off + 8 <= end && r.has(off, 8); ) {
      const type = r.u16(off), header = r.u16(off + 2), size = r.u32(off + 4);
      if (size < 8 || header < 8 || header > size) { note("Reading resources.arsc stopped at a damaged chunk."); return; }
      if (++seen > MAX_CHUNKS) { note("resources.arsc holds too many chunks; the rest was not read."); return; }
      try { visit(type, off, header, Math.min(off + size, end)); } catch { note("Part of resources.arsc is damaged and was skipped."); }
      off += size;
    }
  };
  chunks(Math.max(12, r.u16(2)), b.length, (type, off, header, end) => {
    if (type === 0x0001) { if (!values.count) values = readStringPool(r, off, end); return; }
    if (type !== 0x0200 || packages.length >= 100) return;
    const name = new TextDecoder("utf-16le").decode(r.slice(off + 12, 256)).split("\0")[0]!;
    const typesAt = off + r.u32(off + 268), keysAt = off + r.u32(off + 276);
    const none: StringPool = { count: 0, get: () => undefined };
    const p: ResPackage = { id: r.u32(off + 8), name, types: none, keys: none, typeOffset: header >= 288 ? r.u32(off + 284) : 0, chunks: new Map() };
    chunks(off + header, end, (t, at, h, stop) => {
      if (t === 0x0001) { if (at === typesAt) p.types = readStringPool(r, at, stop); else if (at === keysAt) p.keys = readStringPool(r, at, stop); return; }
      if (t !== 0x0201) return;
      const id = r.u8(at + 8), flags = r.u8(at + 9), cfg = configName(r, at + 20, stop), sparse = (flags & 1) !== 0, offset16 = (flags & 2) !== 0;
      if (cfg.locale && locales.size < 500) locales.add(cfg.locale);
      const chunk: TypeChunk = { off: at + h, end: stop, entries: at + r.u32(at + 16), count: Math.min(r.u32(at + 12), 65_536, Math.floor((stop - at - h) / (sparse || !offset16 ? 4 : 2))), sparse, offset16, config: cfg.name };
      const list = p.chunks.get(id); if (!list) p.chunks.set(id, [chunk]); else if (chunk.config === "") list.unshift(chunk); else list.push(chunk);
    });
    packages.push(p);
  });
  if (!packages.length && r.u32(8)) throw new ArscError("the resource table holds no package"); // a test APK without resources says 0 itself

  /** Offset of entry `i` in a chunk. */
  const locate = (c: TypeChunk, i: number): number | undefined => {
    if (c.sparse) { // sorted pairs of index and offset / 4
      let lo = 0, hi = c.count - 1;
      while (lo <= hi) { const m = (lo + hi) >> 1, k = r.u16(c.off + m * 4); if (k === i) return c.entries + r.u16(c.off + m * 4 + 2) * 4; if (k < i) lo = m + 1; else hi = m - 1; }
      return undefined;
    }
    if (i >= c.count) return undefined;
    if (c.offset16) { const o = r.u16(c.off + i * 2); return o === 0xffff ? undefined : c.entries + o * 4; }
    const o = r.u32(c.off + i * 4); return o === 0xffffffff ? undefined : c.entries + o;
  };
  const readEntry = (p: ResPackage, typeId: number, c: TypeChunk, at: number): ResValue | undefined => {
    if (at + 8 > c.end) return undefined;
    const flags = r.u16(at + 2), typeName = p.types.get(typeId - 1 - p.typeOffset) ?? `type${typeId}`;
    const named = (key: number) => `${typeName}/${p.keys.get(key) ?? "?"}`;
    const value = (key: number, type: number, data: number): ResValue => ({ name: named(key), type: valueType(type), value: formatValue(type, data, values), ...(valueType(type) === "reference" ? { ref: data } : {}), config: c.config });
    if (flags & 8) return value(r.u16(at), flags >> 8, r.u32(at + 4)); // compact entry: key, flags with the type on top, data
    const key = r.u32(at + 4); if (flags & 1) return { name: named(key), type: "unknown", value: "", config: c.config }; // a style, array or plural
    const v = at + r.u16(at); if (v + 8 > c.end) return undefined;
    return value(key, r.u8(v + 3), r.u32(v + 4));
  };
  const entry = (id: number): ResValue | undefined => {
    const p = packages.find((x) => x.id === id >>> 24) ?? (id >>> 24 === 0 ? packages[0] : undefined), typeId = id >>> 16 & 0xff;
    try { for (const c of p?.chunks.get(typeId) ?? []) { const at = locate(c, id & 0xffff); const v = at === undefined ? undefined : readEntry(p!, typeId, c, at); if (v) return v; } } catch { /* an offset outside the file */ }
    return undefined;
  };
  return {
    packages, notes, locales: [...locales].sort(), entry,
    resolve(id) {
      let e = entry(id);
      for (let i = 0; e?.ref && i < MAX_REFERENCES; i++) e = entry(e.ref);
      return !e || e.ref || e.type === "unknown" || e.type === "null" ? undefined : e.value;
    },
    *strings(limit = 200_000) {
      let n = 0;
      for (const p of packages) for (const [typeId, list] of p.chunks) {
        if (p.types.get(typeId - 1 - p.typeOffset) !== "string") continue;
        const c = list[0]!; if (c.config !== "") continue;
        for (let i = 0; i < c.count; i++) {
          let v: ResValue | undefined;
          try { const at = c.sparse ? c.entries + r.u16(c.off + i * 4 + 2) * 4 : locate(c, i); v = at === undefined ? undefined : readEntry(p, typeId, c, at); } catch { continue; }
          if (v?.type !== "string") continue;
          if (n++ >= limit) return;
          yield { name: v.name, value: v.value };
        }
      }
    },
  };
}
