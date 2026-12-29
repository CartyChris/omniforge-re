/** What the decoders share: their error, the output buffer that grows under a hard cap, and the CRCs of the .xz format. */

/** Damaged, unsupported or over-limit input. Nothing else escapes from a decoder. */
export class CodecError extends Error {}

export interface DecodeLimits {
  /** Hard cap on the decoded size. */
  maxBytes: number;
  /** Most output bytes for one input byte (default 1000). Only asked once the output is large: small files of zeros are harmless. */
  maxRatio?: number;
}
const RATIO_FLOOR = 16_000_000;

/**
 * Decoded bytes in one piece. Matches copy from here, so there is no second window to allocate: a header that asks for a 4 GB
 * dictionary costs nothing, and memory is bounded by the cap below, which also grows with the input and not with what a header says.
 */
export class Output {
  bytes: Uint8Array; length = 0;
  private readonly max: number; private readonly why: string;
  constructor(input: number, { maxBytes, maxRatio = 1000 }: DecodeLimits) {
    const byRatio = Math.max(RATIO_FLOOR, input * maxRatio); this.max = Math.min(maxBytes, byRatio);
    this.why = byRatio < maxBytes ? `Decompressed data is more than ${maxRatio} times the size of the file (possible bomb); aborted` : `Decompressed data exceeds budget ${maxBytes} bytes; aborted`;
    this.bytes = new Uint8Array(Math.min(this.max, Math.max(65_536, input * 3)));
  }
  over(): CodecError { return new CodecError(this.why); }
  /** Make room for up to `n` more bytes; returns how many the cap leaves. */
  room(n: number): number {
    const fits = Math.min(n, this.max - this.length), need = this.length + fits;
    if (need > this.bytes.length) { const b = new Uint8Array(Math.min(this.max, Math.max(need, this.bytes.length * 2))); b.set(this.bytes.subarray(0, this.length)); this.bytes = b; }
    return fits;
  }
  /** Room for exactly `n` more bytes, or an error. */
  reserve(n: number): void { if (n > this.max - this.length) throw this.over(); this.room(n); }
  append(b: Uint8Array): void { this.reserve(b.length); this.bytes.set(b, this.length); this.length += b.length; }
  done(): Uint8Array { return this.length === this.bytes.length ? this.bytes : this.bytes.slice(0, this.length); }
}

/** Both CRCs are the reflected kind, so CRC-32 runs as a 64-bit one whose upper half is always zero. Four bytes a step. */
function crcTables(polyLo: number, polyHi: number): Int32Array {
  const t = new Int32Array(2048); // [step 0..3][byte], lower halves; then the upper halves
  for (let b = 0; b < 256; b++) {
    let lo = b, hi = 0;
    for (let k = 0; k < 8; k++) { const bit = lo & 1; lo = (lo >>> 1) | (hi << 31); hi >>>= 1; if (bit) { lo ^= polyLo; hi ^= polyHi; } }
    t[b] = lo; t[1024 + b] = hi;
  }
  for (let i = 256; i < 1024; i++) { const lo = t[i - 256]!, hi = t[768 + i]!; t[i] = ((lo >>> 8) | (hi << 24)) ^ t[lo & 255]!; t[1024 + i] = (hi >>> 8) ^ t[1024 + (lo & 255)]!; }
  return t;
}
function crc(t: Int32Array, b: Uint8Array, from: number, to: number, hi: number): [lo: number, hi: number] {
  let lo = -1, i = from;
  for (; i + 4 <= to; i += 4) {
    const x = lo ^ (b[i]! | (b[i + 1]! << 8) | (b[i + 2]! << 16) | (b[i + 3]! << 24)), p = 768 + (x & 255), q = 512 + ((x >>> 8) & 255), r = 256 + ((x >>> 16) & 255), s = x >>> 24;
    lo = hi ^ t[p]! ^ t[q]! ^ t[r]! ^ t[s]!; hi = t[1024 + p]! ^ t[1024 + q]! ^ t[1024 + r]! ^ t[1024 + s]!;
  }
  for (; i < to; i++) { const k = (lo ^ b[i]!) & 255; lo = ((lo >>> 8) | (hi << 24)) ^ t[k]!; hi = (hi >>> 8) ^ t[1024 + k]!; }
  return [lo, hi];
}
let t32: Int32Array | undefined, t64: Int32Array | undefined;
export const crc32 = (b: Uint8Array, from = 0, to = b.length): number => ~crc((t32 ??= crcTables(0xedb88320, 0)), b, from, to, 0)[0] >>> 0;
export function crc64(b: Uint8Array, from = 0, to = b.length): [lo: number, hi: number] { const [lo, hi] = crc((t64 ??= crcTables(0xd7870f42, 0xc96c5795)), b, from, to, -1); return [~lo >>> 0, ~hi >>> 0]; }

export const u32le = (b: Uint8Array, o: number): number => (b[o]! | (b[o + 1]! << 8) | (b[o + 2]! << 16) | (b[o + 3]! << 24)) >>> 0;
