/**
 * Decoder for .xz files (LZMA2) and the older .lzma format. Written from the file format descriptions; decodes only.
 * Every size, checksum and the index are compared, so a result is either the original bytes or a CodecError.
 */
import { sha256 } from "@noble/hashes/sha2.js";
import { CodecError, crc32, crc64, Output, u32le, type DecodeLimits } from "./common.js";

const bad = (what: string) => new CodecError(`Damaged XZ data: ${what}`);

/* ---------------- LZMA ---------------- */

// where each group of probabilities starts in one flat table
const IS_MATCH = 0, IS_REP = 192, IS_REP0 = 204, IS_REP1 = 216, IS_REP2 = 228, REP0_LONG = 240, DIST_SLOT = 432, DIST_SPECIAL = 688, DIST_ALIGN = 816;
const LEN_MATCH = 832, LEN_REP = 1346, LITERAL = 1860; // a length coder: choice, choice 2, 16 × 8 low, 16 × 8 middle, 256 high
const LONGEST = 273;

class Lzma {
  private probs = new Uint16Array(0); private lc = 0; private lpMask = 0; private pbMask = 0;
  private state = 0; private rep0 = 0; private rep1 = 0; private rep2 = 0; private rep3 = 0;
  private range = 0; private code = 0;
  pos = 0; /** The end marker was read. */ ended = false;
  constructor(private readonly src: Uint8Array) {}

  props(b: number): void {
    if (b >= 225) throw bad("the LZMA settings are not valid");
    const lc = b % 9, lp = Math.floor(b / 9) % 5; this.lc = lc; this.lpMask = (1 << lp) - 1; this.pbMask = (1 << Math.floor(b / 45)) - 1;
    const size = LITERAL + (0x300 << (lc + lp)); if (this.probs.length !== size) this.probs = new Uint16Array(size); // 6 MB at most
  }
  reset(): void { this.probs.fill(1024); this.state = this.rep0 = this.rep1 = this.rep2 = this.rep3 = 0; }
  start(at: number): void {
    if (this.src[at] !== 0) throw bad("a compressed chunk does not start as one");
    this.range = -1; this.code = (this.src[at + 1]! << 24) | (this.src[at + 2]! << 16) | (this.src[at + 3]! << 8) | this.src[at + 4]!; this.pos = at + 5;
  }
  /** True when the coder used exactly its bytes. */
  finished(end: number): boolean { this.normalize(); return this.pos === end && this.code === 0; }

  private normalize(): void { if (this.range >>> 24 === 0) { this.range <<= 8; this.code = (this.code << 8) | this.src[this.pos++]!; } }
  private bit(i: number): 0 | 1 {
    this.normalize(); const p = this.probs[i]!, bound = Math.imul(this.range >>> 11, p);
    if (this.code >>> 0 < bound >>> 0) { this.range = bound; this.probs[i] = p + ((2048 - p) >> 5); return 0; }
    this.range = (this.range - bound) | 0; this.code = (this.code - bound) | 0; this.probs[i] = p - (p >> 5); return 1;
  }
  private tree(base: number, bits: number): number { let m = 1; for (let i = 0; i < bits; i++) m = (m << 1) | this.bit(base + m); return m - (1 << bits); }
  private reverse(base: number, bits: number): number { let m = 1, v = 0; for (let i = 0; i < bits; i++) { const b = this.bit(base + m); m = (m << 1) | b; v |= b << i; } return v; }
  private length(base: number, posState: number): number {
    if (!this.bit(base)) return 2 + this.tree(base + 2 + (posState << 3), 3);
    return this.bit(base + 1) ? 18 + this.tree(base + 258, 8) : 10 + this.tree(base + 130 + (posState << 3), 3);
  }
  private distance(len: number): number {
    const slot = this.tree(DIST_SLOT + (Math.min(len - 2, 3) << 6), 6); if (slot < 4) return slot;
    const bits = (slot >> 1) - 1, top = ((2 | (slot & 1)) << bits) >>> 0; if (slot < 14) return top + this.reverse(DIST_SPECIAL + top - slot - 1, bits);
    let v = 0;
    for (let i = bits - 4; i > 0; i--) { this.normalize(); this.range >>>= 1; if (this.code >>> 0 >= this.range) { this.code = (this.code - this.range) | 0; v = (v << 1) | 1; } else v <<= 1; }
    return top + (v << 4 >>> 0) + this.reverse(DIST_ALIGN, 4);
  }

  /**
   * Decode into `out` up to `end`. `first` is where the dictionary starts, `limit` where the input ends. With `open` it returns early
   * when the longest match might not fit, so the caller can make room and go on.
   */
  run(out: Uint8Array, o: number, end: number, first: number, dict: number, limit: number, open: boolean): number {
    const src = this.src, probs = this.probs, lc = this.lc, lpMask = this.lpMask, pbMask = this.pbMask;
    let { range, code, pos, state, rep0 } = this; // the fields are brought up to date before each call of a method
    while (o < end) {
      if (pos > limit) throw bad("it ends too early");
      if (open && end - o < LONGEST) break;
      const at = o - first, posState = at & pbMask, i = IS_MATCH + (state << 4) + posState;
      if (range >>> 24 === 0) { range <<= 8; code = (code << 8) | src[pos++]!; }
      let p = probs[i]!, bound = Math.imul(range >>> 11, p);
      if (code >>> 0 < bound >>> 0) {
        range = bound; probs[i] = p + ((2048 - p) >> 5);
        const lit = LITERAL + 0x300 * (((at & lpMask) << lc) + (at ? out[o - 1]! >> (8 - lc) : 0)); let sym = 1;
        if (state >= 7) { // after a match the byte there steers the first bits
          let match = out[o - rep0 - 1]!, off = 0x100;
          do {
            match <<= 1; const mb = match & off, k = lit + off + mb + sym;
            if (range >>> 24 === 0) { range <<= 8; code = (code << 8) | src[pos++]!; }
            p = probs[k]!; bound = Math.imul(range >>> 11, p);
            if (code >>> 0 < bound >>> 0) { range = bound; probs[k] = p + ((2048 - p) >> 5); sym <<= 1; off ^= mb; }
            else { range = (range - bound) | 0; code = (code - bound) | 0; probs[k] = p - (p >> 5); sym = (sym << 1) | 1; off = mb; }
          } while (sym < 0x100);
        } else do {
          const k = lit + sym;
          if (range >>> 24 === 0) { range <<= 8; code = (code << 8) | src[pos++]!; }
          p = probs[k]!; bound = Math.imul(range >>> 11, p);
          if (code >>> 0 < bound >>> 0) { range = bound; probs[k] = p + ((2048 - p) >> 5); sym <<= 1; }
          else { range = (range - bound) | 0; code = (code - bound) | 0; probs[k] = p - (p >> 5); sym = (sym << 1) | 1; }
        } while (sym < 0x100);
        out[o++] = sym; state = state < 4 ? 0 : state < 10 ? state - 3 : state - 6;
        continue;
      }
      this.range = (range - bound) | 0; this.code = (code - bound) | 0; this.pos = pos; probs[i] = p - (p >> 5);
      let len = 1;
      if (!this.bit(IS_REP + state)) {
        this.rep3 = this.rep2; this.rep2 = this.rep1; this.rep1 = rep0; len = this.length(LEN_MATCH, posState); rep0 = this.distance(len); state = state < 7 ? 7 : 10;
        if (rep0 === 0xffffffff) { this.ended = true; break; }
      } else {
        let short = false;
        if (!this.bit(IS_REP0 + state)) short = !this.bit(REP0_LONG + (state << 4) + posState);
        else {
          let d = this.rep1;
          if (this.bit(IS_REP1 + state)) { if (this.bit(IS_REP2 + state)) { d = this.rep3; this.rep3 = this.rep2; } else d = this.rep2; this.rep2 = this.rep1; }
          this.rep1 = rep0; rep0 = d;
        }
        if (short) state = state < 7 ? 9 : 11; else { len = this.length(LEN_REP, posState); state = state < 7 ? 8 : 11; }
      }
      if (rep0 >= o - first || rep0 >= dict) throw bad("a copy points before the start of the data");
      if (len > end - o) throw bad("a copy runs past the end of its chunk");
      for (let from = o - rep0 - 1, stop = o + len; o < stop;) out[o++] = out[from++]!;
      range = this.range; code = this.code; pos = this.pos;
    }
    if (!this.ended) { this.range = range; this.code = code; this.pos = pos; }
    this.state = state; this.rep0 = rep0; return o;
  }
}

/** The .lzma format has no signature: this asks whether the 13-byte header makes sense. */
export const isLzma = (b: Uint8Array): boolean => b.length > 17 && b[0]! < 225 && b[13] === 0 && (b[12] === 0 || b.subarray(5, 13).every((x) => x === 0xff));

/** A whole .lzma file ("LZMA alone"), as older .deb and .rpm files use it. The format carries no checksum. */
export function decodeLzma(src: Uint8Array, limits: DecodeLimits): Uint8Array {
  if (!isLzma(src)) throw bad("the .lzma header is not valid");
  const out = new Output(src.length, limits), lzma = new Lzma(src), known = src[12] === 0, size = known ? u32le(src, 5) + u32le(src, 9) * 2 ** 32 : 0, dict = Math.max(4096, u32le(src, 1));
  lzma.props(src[0]!); lzma.reset(); lzma.start(13);
  if (known) { out.reserve(size); out.length = lzma.run(out.bytes, 0, size, 0, dict, src.length, false); }
  else while (!lzma.ended) { if (out.room(1 << 20) < LONGEST) throw out.over(); out.length = lzma.run(out.bytes, out.length, out.bytes.length, 0, dict, src.length, true); }
  if (known ? out.length !== size : !lzma.ended) throw bad("it ends too early");
  if (!lzma.finished(src.length)) { // a file of known size may still have an end marker
    if (known && !lzma.ended) lzma.run(out.bytes, size, size + 1, 0, dict, src.length, false);
    if (!lzma.ended || !lzma.finished(src.length)) throw bad("the data does not end where the file does");
  }
  return out.done();
}

/* ---------------- LZMA2: chunks of LZMA or plain bytes ---------------- */

function lzma2(src: Uint8Array, at: number, out: Output, dict: number): number {
  const lzma = new Lzma(src); let first = out.length, needDict = true, needProps = true, needState = true;
  for (;;) {
    const control = src[at++]; if (control === undefined) throw bad("it ends too early"); if (control === 0) return at;
    if (control === 1 || control >= 0xe0) { first = out.length; needDict = false; needProps = true; } else if (needDict) throw bad("a chunk refers to data before its start");
    if (control < 3) {
      const n = ((src[at]! << 8) | src[at + 1]!) + 1, from = at + 2; at = from + n; if (!(at <= src.length)) throw bad("it ends too early");
      out.append(src.subarray(from, at)); continue;
    }
    if (control < 0x80) throw bad("an unknown kind of chunk");
    const size = (((control & 0x1f) << 16) | (src[at]! << 8) | src[at + 1]!) + 1, packed = ((src[at + 2]! << 8) | src[at + 3]!) + 1; at += 4;
    if (control >= 0xc0) { const b = src[at++]!; if ((b % 9) + (Math.floor(b / 9) % 5) > 4) throw bad("the LZMA settings are not valid"); lzma.props(b); needProps = needState = false; lzma.reset(); }
    else if (needProps) throw bad("a chunk has no LZMA settings");
    else if (control >= 0xa0) lzma.reset(); else if (needState) throw bad("a chunk refers to data before its start");
    const end = at + packed; if (!(end <= src.length) || packed < 5) throw bad("it ends too early");
    out.reserve(size); lzma.start(at); const to = out.length + size;
    out.length = lzma.run(out.bytes, out.length, to, first, dict, end, false);
    if (lzma.ended || out.length !== to || !lzma.finished(end)) throw bad("a chunk does not have the size it states");
    at = end;
  }
}

/* ---------------- the .xz container ---------------- */

const MAGIC = [0xfd, 0x37, 0x7a, 0x58, 0x5a, 0x00];
export const isXz = (b: Uint8Array, at = 0): boolean => MAGIC.every((x, i) => b[at + i] === x);
const CHECK_SIZE: Record<number, number> = { 0: 0, 1: 4, 4: 8, 10: 32 }; // none, CRC-32, CRC-64, SHA-256
const FILTERS: Record<number, string> = { 3: "Delta", 4: "x86", 5: "PowerPC", 6: "Itanium", 7: "ARM", 8: "ARM Thumb", 9: "SPARC", 10: "ARM64", 11: "RISC-V" };

/** A whole .xz file: one or more streams, each of blocks followed by an index of them. */
export function decodeXz(src: Uint8Array, limits: DecodeLimits): Uint8Array {
  const out = new Output(src.length, limits); let at = 0;
  /** A number of up to 63 bits, seven a byte. */
  const vli = (): number => { let v = 0; for (let i = 0; i < 9; i++) { const b = src[at++]; if (b === undefined) break; v += (b & 0x7f) * 2 ** (7 * i); if (b < 0x80) { if ((!b && i) || v > Number.MAX_SAFE_INTEGER) break; return v; } } throw bad("a number in it is not valid"); };
  const zeros = (to: number) => { if (to > src.length) throw bad("it ends too early"); while (at < to) if (src[at++]) throw bad("padding is not empty"); };
  const crcAt = (from: number, to: number) => { if (to + 4 > src.length) throw bad("it ends too early"); if (crc32(src, from, to) !== u32le(src, to)) throw bad("a header does not match its checksum"); };

  do {
    const stream = at; if (!isXz(src, at)) throw bad("the signature is missing");
    crcAt(at + 6, at + 8); const check = src[at + 7]!, checkSize = CHECK_SIZE[check];
    if (src[at + 6] || checkSize === undefined) throw new CodecError("This XZ file uses an option this reader does not know"); at += 12;

    const blocks: [unpadded: number, size: number][] = [];
    while (src[at]) {
      const start = at, head = start + src[at]! * 4; crcAt(start, head); const flags = src[at + 1]!; at += 2; if (flags & 0x3c) throw new CodecError("This XZ file uses an option this reader does not know");
      const packed = flags & 0x40 ? vli() : -1, size = flags & 0x80 ? vli() : -1; let dict = 0;
      for (let i = flags & 3; i >= 0; i--) {
        const id = vli(), n = vli(); if (id !== 0x21) throw new CodecError(`This XZ file uses the ${FILTERS[id] ?? "unknown"} filter, which is not supported here`);
        const bits = src[at]!; if (i || n !== 1 || bits > 40) throw bad("the LZMA2 settings are not valid"); at++; dict = bits === 40 ? 0xffffffff : (2 | (bits & 1)) * 2 ** ((bits >> 1) + 11);
      }
      if (at > head) throw bad("a block header is too short"); zeros(head); at = head + 4;
      const data = at, from = out.length; at = lzma2(src, at, out, dict); const length = out.length - from;
      if ((packed >= 0 && packed !== at - data) || (size >= 0 && size !== length)) throw bad("a block does not have the size it states");
      blocks.push([at - start + checkSize, length]); zeros(at + (-(at - start) & 3));
      if (at + checkSize > src.length) throw bad("it ends too early");
      if (check === 1 ? crc32(out.bytes, from, out.length) !== u32le(src, at) : check === 4 ? crc64(out.bytes, from, out.length).some((x, i) => x !== u32le(src, at + i * 4)) : check === 10 && sha256(out.bytes.subarray(from, out.length)).some((x, i) => x !== src[at + i])) throw bad("the data does not match its checksum");
      at += checkSize;
    }

    const index = at++; if (index >= src.length) throw bad("it ends too early"); if (vli() !== blocks.length) throw bad("its index does not match");
    for (const [unpadded, size] of blocks) if (vli() !== unpadded || vli() !== size) throw bad("its index does not match");
    zeros(at + (-(at - index) & 3)); crcAt(index, at); at += 4;
    // the footer: checksum, size of the index, the flags of the stream header again, "YZ"
    if (at + 12 > src.length) throw bad("it ends too early");
    if (crc32(src, at + 4, at + 10) !== u32le(src, at) || (u32le(src, at + 4) + 1) * 4 !== at - index || src[at + 8] !== src[stream + 6] || src[at + 9] !== check || src[at + 10] !== 0x59 || src[at + 11] !== 0x5a) throw bad("its footer does not match");
    at += 12; const end = at; while (src[at] === 0) at++; if ((at - end) & 3) throw bad("padding is not whole"); // allowed between and after streams
  } while (at < src.length);
  return out.done();
}
