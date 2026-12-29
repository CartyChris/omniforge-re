/**
 * Decoder for Zstandard (.zst), written from RFC 8878: raw, repeated and compressed blocks, Huffman and FSE coded literals and
 * sequences, repeat offsets, skippable frames and the XXH64 checksum. Decodes only; files made with a dictionary are refused.
 */
import { CodecError, Output, u32le, type DecodeLimits } from "./common.js";

const bad = (what: string) => new CodecError(`Damaged Zstandard data: ${what}`);
const EARLY = "it ends too early";
const MAX_BLOCK = 131_072;

/* ---------------- bits ---------------- */

/** `n` (at most 25) bits that start at bit `bit` of the bytes from `base`, lowest first. */
const peek = (b: Uint8Array, base: number, bit: number, n: number): number => { const i = base + (bit >> 3); return ((b[i]! | (b[i + 1]! << 8) | (b[i + 2]! << 16) | (b[i + 3]! << 24)) >>> (bit & 7)) & ((1 << n) - 1); };
/** Streams of codes are read from their end, where the highest set bit marks the start. Returns how many bits stand before it. */
function bitsBefore(b: Uint8Array, start: number, end: number): number { const last = end > start ? b[end - 1]! : 0; if (!last) throw bad("a stream of codes has no end mark"); return (end - start) * 8 - 1 - (Math.clz32(last) - 24); }

/* ---------------- FSE tables ---------------- */

interface Fse { log: number; /** For each state: the symbol, how many bits to read, and what to add to them for the next state. */ symbol: Uint8Array; bits: Uint8Array; next: Uint16Array }

function fseTable(counts: ArrayLike<number>, n: number, log: number): Fse {
  const size = 1 << log, t: Fse = { log, symbol: new Uint8Array(size), bits: new Uint8Array(size), next: new Uint16Array(size) }, seen = new Uint16Array(n); let high = size - 1;
  for (let s = 0; s < n; s++) { if (counts[s]! < 0) { t.symbol[high--] = s; seen[s] = 1; } else seen[s] = counts[s]!; }
  for (let s = 0, at = 0; s < n; s++) for (let i = counts[s]!; i > 0; i--) { t.symbol[at] = s; do at = (at + (size >> 1) + (size >> 3) + 3) & (size - 1); while (at > high); }
  for (let i = 0; i < size; i++) { const x = seen[t.symbol[i]!]!++, bits = log - (31 - Math.clz32(x)); t.bits[i] = bits; t.next[i] = (x << bits) - size; }
  return t;
}

/** A table as it is written in the file. Returns it with the position after it. */
function readFse(b: Uint8Array, start: number, end: number, maxLog: number, maxSymbols: number): [Fse, number] {
  const log = (start < end ? b[start]! & 15 : 0) + 5; if (log > maxLog) throw bad("a code table is too large");
  const counts = new Int16Array(maxSymbols); let bit = 4, left = 1 << log, s = 0;
  while (left > 0) {
    if (s >= maxSymbols || start + (bit >> 3) >= end) throw bad("a code table is not valid");
    const n = 32 - Math.clz32(left + 1), half = 1 << (n - 1), short = 2 * half - 2 - left; let v = peek(b, start, bit, n); // small values take one bit less
    if ((v & (half - 1)) < short) { v &= half - 1; bit += n - 1; } else { if (v >= half) v -= short; bit += n; }
    counts[s++] = v - 1; left -= Math.abs(v - 1);
    if (v === 1) for (let r = 3; r === 3; bit += 2) s += r = peek(b, start, bit, 2);
  }
  const at = start + ((bit + 7) >> 3); if (at > end) throw bad("a code table is not valid");
  return [fseTable(counts, s, log), at];
}

/* ---------------- Huffman ---------------- */

/** For each `log` bits: the symbol in the upper byte, the length of its code in the lower. */
interface Huffman { log: number; codes: Uint16Array }

function readHuffman(b: Uint8Array, start: number, end: number): [Huffman, number] {
  const head = start < end ? b[start]! : 0, weights = new Uint8Array(256); let n = 0, at = start + 1;
  if (head >= 128) { // written plainly, four bits each
    n = head - 127; at += (n + 1) >> 1; if (at > end) throw bad(EARLY);
    for (let i = 0; i < n; i++) weights[i] = i & 1 ? b[start + 1 + (i >> 1)]! & 15 : b[start + 1 + (i >> 1)]! >> 4;
  } else { // two interleaved FSE states
    at += head; if (at > end) throw bad(EARLY);
    const [t, from] = readFse(b, start + 1, at, 6, 256); let bit = bitsBefore(b, from, at);
    const read = (k: number) => { bit -= k; return bit >= 0 ? peek(b, from, bit, k) : bit > -k ? peek(b, from, 0, k + bit) << -bit : 0; }; // bits before the start count as zero
    const states = [read(t.log), read(t.log)] as [number, number]; if (bit < 0) throw bad("a Huffman table is not valid");
    for (let i: 0 | 1 = 0; ; i = i ? 0 : 1) {
      if (n >= 254) throw bad("a Huffman table is not valid");
      const s = states[i]; weights[n++] = t.symbol[s]!; states[i] = t.next[s]! + read(t.bits[s]!);
      if (bit < 0) { weights[n++] = t.symbol[states[i ? 0 : 1]]!; break; }
    }
  }
  let sum = 0; for (let i = 0; i < n; i++) { if (weights[i]! > 11) throw bad("a Huffman table is not valid"); sum += (1 << weights[i]!) >> 1; }
  const log = 32 - Math.clz32(sum), rest = (1 << log) - sum; if (!sum || log > 11 || rest & (rest - 1)) throw bad("a Huffman table is not valid");
  weights[n++] = 32 - Math.clz32(rest); // the last one is what is left over
  const codes = new Uint16Array(1 << log); let to = 0;
  for (let w = 1; w <= log; w++) for (let s = 0; s < n; s++) if (weights[s] === w) codes.fill((s << 8) | (log + 1 - w), to, (to += 1 << (w - 1)));
  return [{ log, codes }, at];
}

function huffmanStream(b: Uint8Array, start: number, end: number, { log, codes }: Huffman, out: Uint8Array, o: number, stop: number): void {
  let bit = bitsBefore(b, start, end); const mask = (1 << log) - 1;
  for (; bit >= 32 && o + 1 < stop; o += 2) { // 24 bits or more are loaded, which is enough for two codes
    const i = start + (bit >> 3) - 3, w = b[i]! | (b[i + 1]! << 8) | (b[i + 2]! << 16) | (b[i + 3]! << 24); let left = 24 + (bit & 7);
    const c = codes[(w >>> (left - log)) & mask]!; left -= c & 255; const d = codes[(w >>> (left - log)) & mask]!;
    out[o] = c >> 8; out[o + 1] = d >> 8; bit -= (c & 255) + (d & 255);
  }
  for (; o < stop && bit > 0; o++) { const c = codes[bit >= log ? peek(b, start, bit - log, log) : peek(b, start, 0, bit) << (log - bit)]!; out[o] = c >> 8; bit -= c & 255; }
  if (bit || o < stop) throw bad("a stream of literals does not have the size it states");
}

/* ---------------- frames and blocks ---------------- */

/** Codes for lengths: up to `first.length` extra-bit counts follow a run of codes that stand for themselves. */
const lengths = (from: number, plain: number, extra: number[]) => { const bits = new Uint8Array(plain + extra.length), base = new Int32Array(bits.length); let v = from; for (let i = 0; i < bits.length; i++) { base[i] = v; v += 1 << (bits[i] = extra[i - plain] ?? 0); } return { base, bits }; };
const spread = (runs: [value: number, times: number][]) => runs.flatMap(([v, n]) => Array<number>(n).fill(v));

function makeTables() {
  const predefined = (counts: number[], log: number) => fseTable(counts, counts.length, log);
  return {
    literal: { ...lengths(0, 16, [1, 1, 1, 1, 2, 2, 3, 3, 4, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16]), max: 9, normal: predefined([4, 3, ...spread([[2, 11], [1, 3], [2, 9]]), 3, 2, ...spread([[1, 5], [-1, 4]])], 6) },
    offset: { max: 8, normal: predefined(spread([[1, 6], [2, 3], [1, 15], [-1, 5]]), 5) },
    match: { ...lengths(3, 32, [1, 1, 1, 1, 2, 2, 3, 3, 4, 4, 5, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16]), max: 9, normal: predefined([1, 4, 3, ...spread([[2, 6], [1, 37], [-1, 7]])], 6) },
  };
}
let tables: ReturnType<typeof makeTables> | undefined;

class Frame {
  private huffman?: Huffman; private codes: (Fse | undefined)[] = []; private rep = [1, 4, 8]; private readonly literals = new Uint8Array(MAX_BLOCK);
  constructor(private readonly b: Uint8Array, private readonly out: Output, private readonly first: number, private readonly window: number) {}

  /** Returns the literals as [bytes, where they start, how many] and the position after them. */
  private readLiterals(at: number, end: number, max: number): [Uint8Array, number, number, number] {
    const b = this.b, head = b[at]!, type = head & 3, format = (head >> 2) & 3;
    if (type < 2) {
      const n = format & 1 ? (format === 1 ? head | (b[at + 1]! << 8) : head | (b[at + 1]! << 8) | (b[at + 2]! << 16)) >> 4 : head >> 3; at += format & 1 ? (format + 3) >> 1 : 1;
      const next = at + (type ? 1 : n); if (n > max || next > end) throw bad("the literals do not fit their block");
      if (!type) return [b, at, n, next];
      this.literals.fill(b[at]!, 0, n); return [this.literals, 0, n, next];
    }
    const size = format < 2 ? 3 : format + 2, width = [10, 10, 14, 18][format]!, low = u32le(b, at); if (at + size > end) throw bad(EARLY);
    const n = (low >>> 4) & ((1 << width) - 1), packed = (width < 18 ? low >>> (4 + width) : (low >>> 22) | (b[at + 4]! << 10)) & ((1 << width) - 1);
    at += size; const next = at + packed; if (n > max || next > end) throw bad("the literals do not fit their block");
    if (type === 2) [this.huffman, at] = readHuffman(b, at, next); if (!this.huffman) throw bad("a block uses a code table that was not given");
    if (!format) huffmanStream(b, at, next, this.huffman, this.literals, 0, n);
    else {
      const each = (n + 3) >> 2; let from = at + 6; if (from > next || each * 3 > n) throw bad("the literals do not fit their block");
      for (let i = 0; i < 4; i++) { const to = i < 3 ? from + (b[at + i * 2]! | (b[at + i * 2 + 1]! << 8)) : next; if (to > next) throw bad("the literals do not fit their block"); huffmanStream(b, from, to, this.huffman, this.literals, each * i, i < 3 ? each * (i + 1) : n); from = to; }
    }
    return [this.literals, 0, n, next];
  }

  private table(i: number, mode: number, at: number, end: number, kind: { max: number; normal: Fse }, symbols: number): number {
    if (mode === 0) this.codes[i] = kind.normal;
    else if (mode === 1) { const s = at < end ? this.b[at++]! : 255; if (s >= symbols) throw bad("a code is not known"); this.codes[i] = { log: 0, symbol: Uint8Array.of(s), bits: new Uint8Array(1), next: new Uint16Array(1) }; }
    else if (mode === 2) [this.codes[i], at] = readFse(this.b, at, end, kind.max, symbols);
    else if (!this.codes[i]) throw bad("a block uses a code table that was not given");
    return at;
  }

  /** `max`: the most a block may hold; `left`: what the frame still has to give, where its header says so. */
  block(at: number, end: number, max: number, left: number): void {
    const b = this.b, t = (tables ??= makeTables()); const [lit, litStart, litCount, next] = this.readLiterals(at, end, max); let l = litStart; const litEnd = litStart + litCount; at = next;
    if (at >= end) throw bad(EARLY);
    let count = b[at++]!; if (count >= 128) { if (count === 255) { count = (b[at]! | (b[at + 1]! << 8)) + 0x7f00; at += 2; } else count = ((count - 128) << 8) | b[at++]!; }
    const start = this.out.length, fits = Math.min(max, left), room = this.out.room(fits), out = this.out.bytes, stop = start + room, full = () => (room < fits ? this.out.over() : bad("a block is larger than allowed")); let o = start;
    if (count) {
      const modes = b[at++]!; if (at > end || modes & 3) throw bad("a block header is not valid");
      at = this.table(0, modes >> 6, at, end, t.literal, 36); at = this.table(1, (modes >> 4) & 3, at, end, t.offset, 32); at = this.table(2, (modes >> 2) & 3, at, end, t.match, 53);
      const [L, O, M] = this.codes as [Fse, Fse, Fse], { base: litBase, bits: litBits } = t.literal, { base: matchBase, bits: matchBits } = t.match; let [r0, r1, r2] = this.rep as [number, number, number];
      let bit = bitsBefore(b, at, end) - L.log; let ls = peek(b, at, bit, L.log); bit -= O.log; let os = peek(b, at, bit, O.log); bit -= M.log; let ms = peek(b, at, bit, M.log);
      for (let i = count; ;) {
        if (bit < 0) throw bad("a block ends in the middle of a sequence");
        const oc = O.symbol[os]!, mc = M.symbol[ms]!, lc = L.symbol[ls]!; let offset = 1, x = oc;
        if (x > 30) throw bad("a copy points before the start of the data"); // over a gigabyte back
        if (x > 24) { bit -= x - 24; offset = (1 << (x - 24)) + peek(b, at, bit, x - 24); x = 24; }
        bit -= x; offset = offset * (1 << x) + peek(b, at, bit, x);
        const mb = matchBits[mc]!, lb = litBits[lc]!; bit -= mb; const match = matchBase[mc]! + peek(b, at, bit, mb); bit -= lb; const n = litBase[lc]! + peek(b, at, bit, lb);
        if (offset > 3) { offset -= 3; r2 = r1; r1 = r0; r0 = offset; }
        else { // 1 to 3 name one of the last three distances; without literals before it the first of them would be pointless, so they shift by one
          const k = n ? offset - 1 : offset; offset = k === 0 ? r0 : k === 1 ? r1 : k === 2 ? r2 : r0 - 1;
          if (k > 1) r2 = r1; if (k) { r1 = r0; r0 = offset; }
        }
        if (l + n > litEnd) throw bad("a block uses more literals than it has"); if (o + n + match > stop) throw full();
        if (n < 32) for (const to = o + n; o < to;) out[o++] = lit[l++]!; else { out.set(lit.subarray(l, l + n), o); o += n; l += n; }
        if (offset < 1 || offset > o - this.first || offset > this.window) throw bad("a copy points before the start of the data");
        if (match > 64 && offset >= match) { out.copyWithin(o, o - offset, o - offset + match); o += match; } else for (let from = o - offset, to = o + match; o < to;) out[o++] = out[from++]!;
        if (!--i) break;
        let k = L.bits[ls]!; bit -= k; ls = L.next[ls]! + peek(b, at, bit, k); k = M.bits[ms]!; bit -= k; ms = M.next[ms]! + peek(b, at, bit, k); k = O.bits[os]!; bit -= k; os = O.next[os]! + peek(b, at, bit, k);
      }
      if (bit) throw bad("a block does not have the size it states"); this.rep = [r0, r1, r2];
    } else if (at !== end) throw bad("a block does not have the size it states");
    if (o + litEnd - l > stop) throw full(); out.set(lit.subarray(l, litEnd), o); this.out.length = o + litEnd - l;
  }
}

const MAGIC = 0xfd2fb528, isSkippable = (magic: number) => (magic & 0xfffffff0) >>> 0 === 0x184d2a50;
export const isZstd = (b: Uint8Array): boolean => b.length >= 8 && (u32le(b, 0) === MAGIC || isSkippable(u32le(b, 0)));

/** A whole .zst file: any number of frames, one after the other. */
export function decodeZstd(b: Uint8Array, limits: DecodeLimits): Uint8Array {
  const out = new Output(b.length, limits); let at = 0; const need = (n: number) => { if (at + n > b.length) throw bad(EARLY); };
  do {
    need(8); const magic = u32le(b, at); if (isSkippable(magic)) { at += 8 + u32le(b, at + 4); need(0); continue; }
    if (magic !== MAGIC) throw bad("the signature is missing"); at += 4;
    const flags = b[at++]!, single = flags & 0x20, idSize = [0, 1, 2, 4][flags & 3]!, sizeSize = [single ? 1 : 0, 2, 4, 8][flags >> 6]!; if (flags & 8) throw bad("a frame header is not valid");
    need((single ? 0 : 1) + idSize + sizeSize + 3); let window = 0; const number = (n: number) => { let v = 0; for (let i = 0; i < n; i++) v += b[at++]! * 2 ** (8 * i); return v; };
    if (!single) { const w = b[at++]!; window = 2 ** (10 + (w >> 3)) * (1 + (w & 7) / 8); }
    if (number(idSize)) throw new CodecError("This Zstandard file was made with a dictionary, which is not part of the file, so it cannot be opened");
    const size = sizeSize ? number(sizeSize) + (sizeSize === 2 ? 256 : 0) : -1; if (single) window = size; if (size > 0) out.reserve(size);
    const first = out.length, max = Math.min(window, MAX_BLOCK), frame = new Frame(b, out, first, window);
    for (let last = 0; !last;) {
      need(3); const head = number(3), type = (head >> 1) & 3, n = head >> 3; last = head & 1; if (type === 3 || n > (type === 2 ? MAX_BLOCK : max)) throw bad("a block header is not valid");
      need(type === 1 ? 1 : n);
      if (type === 0) { out.append(b.subarray(at, at + n)); at += n; }
      else if (type === 1) { out.reserve(n); out.bytes.fill(b[at++]!, out.length, out.length + n); out.length += n; }
      else { frame.block(at, at + n, max, size < 0 ? max : size - (out.length - first)); at += n; }
    }
    if (size >= 0 && out.length - first !== size) throw bad("it does not have the size it states");
    if (flags & 4) { need(4); if (xxh64Low(out.bytes, first, out.length) !== u32le(b, at)) throw bad("the data does not match its checksum"); at += 4; }
  } while (at < b.length);
  return out.done();
}

/* ---------------- XXH64 ---------------- */

const P1 = 0x9e3779b185ebca87n, P2 = 0xc2b2ae3d27d4eb4fn, P3 = 0x165667b19e3779f9n, P4 = 0x85ebca77c2b2ae63n, P5 = 0x27d4eb2f165667c5n;
const u64 = (x: bigint) => BigInt.asUintN(64, x), rotl = (x: bigint, n: bigint) => u64((x << n) | (x >> (64n - n)));
/** High half of the 64-bit product of two unsigned 32-bit numbers. */
const mulHigh = (a: number, b: number): number => {
  const a0 = a & 0xffff, a1 = a >>> 16, b0 = b & 0xffff, b1 = b >>> 16, x = (Math.imul(a1, b0) + (Math.imul(a0, b0) >>> 16)) | 0, y = (Math.imul(a0, b1) + (x & 0xffff)) | 0;
  return (Math.imul(a1, b1) + (x >>> 16) + (y >>> 16)) | 0;
};

/** One of the four lanes over the whole of the data, in 32-bit halves: BigInt would take a second for 50 MB. */
function lane(b: Uint8Array, from: number, to: number, seed: bigint): bigint {
  let lo = Number(seed & 0xffffffffn) | 0, hi = Number(seed >> 32n) | 0;
  for (let i = from; i < to; i += 32) {
    const x = b[i]! | (b[i + 1]! << 8) | (b[i + 2]! << 16) | (b[i + 3]! << 24), y = b[i + 4]! | (b[i + 5]! << 8) | (b[i + 6]! << 16) | (b[i + 7]! << 24);
    const p = Math.imul(x, 0x27d4eb4f), s = (lo + p) | 0; hi = (hi + mulHigh(x, 0x27d4eb4f) + Math.imul(x, 0xc2b2ae3d) + Math.imul(y, 0x27d4eb4f) + (s >>> 0 < p >>> 0 ? 1 : 0)) | 0; // + input × P2
    const rl = (s << 31) | (hi >>> 1), rh = (hi << 31) | (s >>> 1); // rotated by 31
    lo = Math.imul(rl, 0x85ebca87); hi = (mulHigh(rl, 0x85ebca87) + Math.imul(rl, 0x9e3779b1) + Math.imul(rh, 0x85ebca87)) | 0; // × P1
  }
  return (BigInt(hi >>> 0) << 32n) | BigInt(lo >>> 0);
}

/** The lower 32 bits of the hash, which is what a frame stores. */
function xxh64Low(b: Uint8Array, from: number, to: number): number {
  const round = (h: bigint, x: bigint) => u64(rotl(u64(h + x * P2), 31n) * P1), end = from + ((to - from) & ~31); let h = P5;
  if (end > from) {
    const v = [P1 + P2, P2, 0n, -P1].map((s, i) => lane(b, from + i * 8, end + i * 8, u64(s))) as [bigint, bigint, bigint, bigint];
    h = u64(rotl(v[0], 1n) + rotl(v[1], 7n) + rotl(v[2], 12n) + rotl(v[3], 18n)); for (const x of v) h = u64((h ^ round(0n, x)) * P1 + P4);
  }
  h = u64(h + BigInt(to - from)); let i = end;
  for (; i + 8 <= to; i += 8) h = u64(rotl(h ^ round(0n, BigInt(u32le(b, i)) | (BigInt(u32le(b, i + 4)) << 32n)), 27n) * P1 + P4);
  if (i + 4 <= to) { h = u64(rotl(h ^ u64(BigInt(u32le(b, i)) * P1), 23n) * P2 + P3); i += 4; }
  for (; i < to; i++) h = u64(rotl(h ^ u64(BigInt(b[i]!) * P5), 11n) * P1);
  h ^= h >> 33n; h = u64(h * P2); h ^= h >> 29n; h = u64(h * P3); h ^= h >> 32n;
  return Number(h & 0xffffffffn);
}
