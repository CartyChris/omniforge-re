/** Bounds-checked little/big-endian reader over a byte array. Every read past the end throws a BinaryParseError. */
import { BinaryParseError } from "./types.js";

export class Reader {
  readonly dv: DataView;
  constructor(readonly bytes: Uint8Array, public le = true) { this.dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength); }
  get length() { return this.bytes.length; }
  private need(off: number, n: number) { if (off < 0 || off + n > this.bytes.length || !Number.isFinite(off)) throw new BinaryParseError(`Read of ${n} bytes at 0x${off.toString(16)} is outside the file (${this.bytes.length} bytes)`); }
  u8(off: number) { this.need(off, 1); return this.bytes[off]!; }
  u16(off: number) { this.need(off, 2); return this.dv.getUint16(off, this.le); }
  u32(off: number) { this.need(off, 4); return this.dv.getUint32(off, this.le); }
  i32(off: number) { this.need(off, 4); return this.dv.getInt32(off, this.le); }
  /** 64-bit as a number (exact below 2^53, which covers every real address/offset). */
  u64(off: number) { this.need(off, 8); return Number(this.dv.getBigUint64(off, this.le)); }
  /** Read a pointer-sized unsigned value. */
  ptr(off: number, bits: 32 | 64) { return bits === 64 ? this.u64(off) : this.u32(off); }
  slice(off: number, n: number) { this.need(off, n); return this.bytes.subarray(off, off + n); }
  has(off: number, n: number) { return off >= 0 && n >= 0 && off + n <= this.bytes.length; }
  /** NUL-terminated string (latin1/utf8-ish), at most `max` bytes. */
  cstr(off: number, max = 4096) {
    if (off < 0 || off >= this.bytes.length) return "";
    let end = off; const lim = Math.min(this.bytes.length, off + max);
    while (end < lim && this.bytes[end] !== 0) end++;
    return utf8(this.bytes.subarray(off, end));
  }
  /** Fixed-width, NUL-padded string (section names). */
  fixed(off: number, n: number) { const s = this.slice(off, n); let e = s.indexOf(0); if (e < 0) e = n; return utf8(s.subarray(0, e)); }
  uleb(off: number): [number, number] {
    let result = 0, shift = 0, pos = off;
    for (;;) { const b = this.u8(pos++); result += (b & 0x7f) * 2 ** shift; if (!(b & 0x80)) break; shift += 7; if (shift > 63) throw new BinaryParseError("LEB128 value is too long"); }
    return [result, pos - off];
  }
  sleb(off: number): [number, number] {
    let result = 0, shift = 0, pos = off, b = 0;
    do { b = this.u8(pos++); result += (b & 0x7f) * 2 ** shift; shift += 7; } while (b & 0x80 && shift < 70);
    if (b & 0x40) result -= 2 ** shift;
    return [result, pos - off];
  }
}

const dec = new TextDecoder("utf-8", { fatal: false });
export const utf8 = (b: Uint8Array) => dec.decode(b);
