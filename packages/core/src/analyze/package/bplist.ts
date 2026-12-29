/**
 * Apple property lists as they are found inside app packages: the binary format ("bplist00", CoreFoundation's CFBinaryPList.c) and,
 * through `readPlist`, the XML one. Both come back as the same `PlistValue`: dates as ISO text, data as bytes, integers beyond 2^53 as
 * bigint, UIDs as `{ "CF$UID": n }` (the way `plutil` writes them in XML).
 */
import { parsePlist, PlistError, type PlistValue } from "../../hardware/devices/plist.js";

export type PlistDict = { [k: string]: PlistValue };

/** A shared child is built again for every parent, so a few hundred bytes could describe billions of values. This is the most we build. */
const MAX_VALUES = 500_000;
const MAX_DEPTH = 128;
const MAX_PLIST_BYTES = 32_000_000;
const APPLE_EPOCH_MS = Date.UTC(2001, 0, 1);

export const isBplist = (b: Uint8Array) => b.length >= 8 && String.fromCharCode(...b.subarray(0, 6)) === "bplist";
export const isDict = (v: PlistValue | undefined): v is PlistDict => !!v && typeof v === "object" && !Array.isArray(v) && !(v instanceof Uint8Array);

/** `{}` with a key called `__proto__` must hold that key, not change the object's prototype. */
const put = (o: PlistDict, k: string, v: PlistValue) => { if (k === "__proto__") Object.defineProperty(o, k, { value: v, enumerable: true, configurable: true, writable: true }); else o[k] = v; };

/** Parse a binary property list. Throws PlistError on anything malformed, circular, too deep or too large. */
export function parseBplist(b: Uint8Array): PlistValue {
  if (!isBplist(b)) throw new PlistError("not a binary property list");
  if (b[6] !== 0x30) throw new PlistError(`binary property list version “${String.fromCharCode(b[6]!, b[7]!)}” is not supported`);
  if (b.length < 8 + 32) throw new PlistError("binary property list is truncated");
  const dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
  const t = b.length - 32; // trailer: 6 unused bytes, offset size, reference size, then three 64-bit numbers
  const uint = (off: number, n: number): number => {
    if (off < 8 || off + n > b.length) throw new PlistError("binary property list points outside the file");
    let v = 0; for (let i = 0; i < n; i++) v = v * 256 + b[off + i]!;
    return v;
  };
  const offSize = b[t + 6]!, refSize = b[t + 7]!, count = uint(t + 8, 8), top = uint(t + 16, 8), table = uint(t + 24, 8);
  if (offSize < 1 || offSize > 8 || refSize < 1 || refSize > 8) throw new PlistError("binary property list has an invalid trailer");
  if (count < 1 || top >= count || table < 9 || table + count * offSize > t) throw new PlistError("binary property list has an invalid offset table");

  let budget = MAX_VALUES;
  const open = new Set<number>(); // containers being read right now: meeting one again is a cycle
  const scalars = new Map<number, PlistValue>();

  /** Object length: the low nibble, or a following integer object when that is 0xF. Returns [length, offset of the content]. */
  const sized = (off: number, low: number): [number, number] => {
    if (low !== 0xf) return [low, off + 1];
    const m = uint(off + 1, 1);
    if (m >> 4 !== 1 || (m & 0xf) > 3) throw new PlistError("binary property list has an invalid length");
    const n = 1 << (m & 0xf);
    return [uint(off + 2, n), off + 2 + n];
  };
  const bytes = (off: number, n: number) => { if (n > t - off) throw new PlistError("binary property list points outside the file"); return b.subarray(off, off + n); };

  const read = (ref: number, depth: number): PlistValue => {
    if (ref >= count) throw new PlistError("binary property list has an invalid reference");
    if (depth > MAX_DEPTH) throw new PlistError("plist nested too deeply");
    if (--budget < 0) throw new PlistError("binary property list expands to too many values");
    const known = scalars.get(ref); if (known !== undefined) return known;
    const off = uint(table + ref * offSize, offSize), marker = uint(off, 1), kind = marker >> 4, low = marker & 0xf;
    if (kind === 0xa || kind === 0xb || kind === 0xc) { // array, ordered set, set
      const [n, at] = sized(off, low); bytes(at, n * refSize);
      if (open.has(ref)) throw new PlistError("binary property list refers to itself");
      open.add(ref);
      const out: PlistValue[] = []; for (let i = 0; i < n; i++) out.push(read(uint(at + i * refSize, refSize), depth + 1));
      open.delete(ref); return out;
    }
    if (kind === 0xd) {
      const [n, at] = sized(off, low); bytes(at, 2 * n * refSize);
      if (open.has(ref)) throw new PlistError("binary property list refers to itself");
      open.add(ref);
      const out: PlistDict = {};
      for (let i = 0; i < n; i++) {
        const k = read(uint(at + i * refSize, refSize), depth + 1);
        if (typeof k !== "string") throw new PlistError("binary property list has a key that is not text");
        put(out, k, read(uint(at + (n + i) * refSize, refSize), depth + 1));
      }
      open.delete(ref); return out;
    }
    const v = scalar(off, kind, low); scalars.set(ref, v); return v;
  };

  const scalar = (off: number, kind: number, low: number): PlistValue => {
    switch (kind) {
      case 0x0: if (low === 0 || low === 0xf) return null; if (low === 8) return false; if (low === 9) return true; break;
      case 0x1: { // 1, 2 and 4 bytes are unsigned, 8 bytes signed, 16 bytes hold what does not fit in those
        if (low > 4) break;
        const n = 1 << low, raw = bytes(off + 1, n); if (n < 8) return uint(off + 1, n);
        let v = 0n; for (const x of raw) v = v << 8n | BigInt(x);
        v = BigInt.asIntN(n * 8, v);
        return v >= BigInt(Number.MIN_SAFE_INTEGER) && v <= BigInt(Number.MAX_SAFE_INTEGER) ? Number(v) : v;
      }
      case 0x2: if (low === 2) { bytes(off + 1, 4); return dv.getFloat32(off + 1); } if (low === 3) { bytes(off + 1, 8); return dv.getFloat64(off + 1); } break;
      case 0x3: {
        if (low !== 3) break;
        bytes(off + 1, 8); const ms = APPLE_EPOCH_MS + dv.getFloat64(off + 1) * 1000;
        if (!(Math.abs(ms) <= 8.64e15)) throw new PlistError("binary property list has an impossible date");
        return new Date(ms).toISOString().replace(/\.\d+Z$/, "Z");
      }
      case 0x4: { const [n, at] = sized(off, low); return bytes(at, n).slice(); }
      case 0x5: case 0x7: { const [n, at] = sized(off, low); return new TextDecoder().decode(bytes(at, n)); } // ASCII; 0x7 is UTF-8
      case 0x6: { const [n, at] = sized(off, low); return new TextDecoder("utf-16be").decode(bytes(at, n * 2)); }
      case 0x8: return { CF$UID: uint(off + 1, low + 1) };
    }
    throw new PlistError(`binary property list has an unknown value type 0x${(kind << 4 | low).toString(16)}`);
  };
  return read(top, 0);
}

/** Read a property list in either format. Every failure is a PlistError, so one catch covers a hostile or damaged file. */
export function readPlist(b: Uint8Array): PlistValue {
  if (b.length > MAX_PLIST_BYTES) throw new PlistError("property list is too large");
  if (isBplist(b)) return parseBplist(b);
  const enc = b[0] === 0xff && b[1] === 0xfe ? "utf-16le" : b[0] === 0xfe && b[1] === 0xff ? "utf-16be" : "utf-8";
  const text = new TextDecoder(enc).decode(b);
  if (!/<(?:\?xml|!DOCTYPE|plist)\b/i.test(text.slice(0, 1000))) throw new PlistError("neither a binary nor an XML property list");
  try { return parsePlist(text); }
  catch (e) { throw e instanceof PlistError ? e : new PlistError((e as Error).message); }
}
