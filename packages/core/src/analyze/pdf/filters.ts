/** Stream filters (ISO 32000-1, 7.4). Every decoder stops at the room the budget leaves and keeps what came out before an error. */
import { PdfError, type PdfBudget } from "./types.js";
import { hexVal, isSpace, PdfName, type PdfDict, type PdfObj } from "./objects.js";

/** Output that grows as needed and never past `max`. */
export class Out {
  buf: Uint8Array; n = 0; full = false;
  constructor(readonly max: number, start: number) { this.buf = new Uint8Array(Math.min(max, Math.max(256, start))); }
  private fit(more: number): number {
    const ok = Math.min(more, this.max - this.n);
    if (ok < more) this.full = true;
    if (this.n + ok > this.buf.length) { const b = new Uint8Array(Math.min(this.max, Math.max(this.n + ok, this.buf.length * 2))); b.set(this.buf.subarray(0, this.n)); this.buf = b; }
    return ok;
  }
  byte(v: number) { if (this.n === this.buf.length && !this.fit(1)) return; this.buf[this.n++] = v; }
  bytes(b: Uint8Array) { const ok = this.fit(b.length); this.buf.set(b.subarray(0, ok), this.n); this.n += ok; }
  /** Copy `n` bytes from `back` bytes ago; the two may overlap. */
  repeat(back: number, n: number) { const ok = this.fit(n), b = this.buf; for (let i = 0; i < ok; i++, this.n++) b[this.n] = b[this.n - back]!; }
  done(): Uint8Array { return this.buf.subarray(0, this.n); }
}

/* Deflate, written out here because a damaged stream must give back everything before the damage and a bomb must stop at an exact size. */
const LEN = [3, 4, 5, 6, 7, 8, 9, 10, 11, 13, 15, 17, 19, 23, 27, 31, 35, 43, 51, 59, 67, 83, 99, 115, 131, 163, 195, 227, 258], LEN_X = [0, 0, 0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 2, 2, 2, 2, 3, 3, 3, 3, 4, 4, 4, 4, 5, 5, 5, 5, 0];
const DIST = [1, 2, 3, 4, 5, 7, 9, 13, 17, 25, 33, 49, 65, 97, 129, 193, 257, 385, 513, 769, 1025, 1537, 2049, 3073, 4097, 6145, 8193, 12289, 16385, 24577], DIST_X = [0, 0, 0, 0, 1, 1, 2, 2, 3, 3, 4, 4, 5, 5, 6, 6, 7, 7, 8, 8, 9, 9, 10, 10, 11, 11, 12, 12, 13, 13];
const ORDER = [16, 17, 18, 0, 8, 7, 9, 6, 10, 5, 11, 4, 12, 3, 13, 2, 14, 1, 15];
interface Huffman { table: Uint16Array; bits: number }

/** Lookup table: the next `bits` bits → symbol << 4 | code length (0 = no such code). Null when the lengths ask for more codes than fit. */
function huffman(lengths: Uint8Array): Huffman | null {
  const count = new Uint16Array(16); let bits = 1;
  for (const l of lengths) if (l) { count[l]!++; if (l > bits) bits = l; }
  const next = new Uint32Array(17); for (let i = 1; i <= 15; i++) next[i + 1] = (next[i]! + count[i]!) << 1;
  if (count.reduce((n, c, l) => n + (l ? c * 2 ** -l : 0), 0) > 1) return null;
  const table = new Uint16Array(1 << bits);
  lengths.forEach((l, sym) => {
    if (!l) return;
    let c = next[l]!++, r = 0; for (let i = 0; i < l; i++) { r = (r << 1) | (c & 1); c >>= 1; }
    for (; r < table.length; r += 1 << l) table[r] = (sym << 4) | l;
  });
  return { table, bits };
}
let fixed: [Huffman, Huffman] | undefined;

export function inflate(b: Uint8Array, start: number, out: Out) {
  let at = start, acc = 0, have = 0, tables = 0;
  const need = (n: number) => { while (have < n) { acc |= (b[at++] ?? 0) << have; have += 8; } }; // zeros after the end; `past` notices
  const past = () => at - (have >> 3) > b.length;
  const take = (n: number) => { need(n); const v = acc & ((1 << n) - 1); acc >>>= n; have -= n; return v; };
  const symbol = (h: Huffman) => { need(h.bits); const e = h.table[acc & ((1 << h.bits) - 1)]!; if (!(e & 15)) return -1; acc >>>= e & 15; have -= e & 15; return e >> 4; };
  for (let last = 0; !last && !out.full && !past();) {
    last = take(1);
    const type = take(2);
    if (type === 3) return;
    if (type === 0) {
      at -= have >> 3; acc = 0; have = 0;
      const n = (b[at] ?? 0) | ((b[at + 1] ?? 0) << 8); at += 4;
      out.bytes(b.subarray(at, at + n)); at += n; continue;
    }
    let lit: Huffman, dist: Huffman;
    if (type === 1) {
      fixed ??= [huffman(Uint8Array.from({ length: 288 }, (_, i) => (i < 144 ? 8 : i < 256 ? 9 : i < 280 ? 7 : 8)))!, huffman(new Uint8Array(30).fill(5))!];
      [lit, dist] = fixed;
    } else {
      if (++tables > 5_000 && out.n < tables * 64) return; // building tables for almost no output is only done to waste time
      const nl = take(5) + 257, nd = take(5) + 1, nc = take(4) + 4, cl = new Uint8Array(19);
      for (let i = 0; i < nc; i++) cl[ORDER[i]!] = take(3);
      const h = huffman(cl), lengths = new Uint8Array(nl + nd); if (!h) return;
      for (let i = 0; i < lengths.length;) {
        const s = symbol(h); if (s < 0 || past()) return;
        if (s < 16) { lengths[i++] = s; continue; }
        const v = s === 16 ? lengths[i - 1] ?? 0 : 0, n = s === 16 ? 3 + take(2) : s === 17 ? 3 + take(3) : 11 + take(7);
        for (let k = 0; k < n && i < lengths.length; k++) lengths[i++] = v;
      }
      const a = huffman(lengths.subarray(0, nl)), d = huffman(lengths.subarray(nl)); if (!a || !d) return;
      lit = a; dist = d;
    }
    while (!out.full) {
      const s = symbol(lit);
      if (s < 0 || past()) return;
      if (s < 256) { out.byte(s); continue; }
      if (s === 256) break;
      const l = LEN[s - 257]; if (l === undefined) return;
      const n = l + take(LEN_X[s - 257]!), ds = symbol(dist), d = DIST[ds];
      if (d === undefined) return;
      const back = d + take(DIST_X[ds]!);
      if (back > out.n || past()) return;
      out.repeat(back, n);
    }
  }
}

function flate(raw: Uint8Array, out: Out) {
  // skip the zlib header, unless the producer left it out; the checksum at the end is ignored, so a damaged tail does not lose the text before it
  inflate(raw, raw.length > 2 && (raw[0]! & 15) === 8 && ((raw[0]! << 8) | raw[1]!) % 31 === 0 ? 2 : 0, out);
}

function lzw(raw: Uint8Array, out: Out, early: number) {
  const prefix = new Int16Array(4096), suffix = new Uint8Array(4096), length = new Uint16Array(4096), word = new Uint8Array(4097);
  for (let i = 0; i < 256; i++) { suffix[i] = i; length[i] = 1; prefix[i] = -1; }
  let next = 258, width = 9, prev = -1, bits = 0, acc = 0;
  for (let i = 0; i < raw.length && !out.full;) {
    while (bits < width && i < raw.length) { acc = ((acc << 8) | raw[i++]!) & 0xffffff; bits += 8; }
    if (bits < width) break;
    const code = (acc >> (bits - width)) & ((1 << width) - 1); bits -= width;
    if (code === 256) { next = 258; width = 9; prev = -1; continue; }
    if (code === 257) break;
    if (code > next || (code === next && prev < 0) || (code >= 258 && prev < 0)) break; // not a valid sequence
    const known = code < next, len = known ? length[code]! : length[prev]! + 1;
    let p = known ? code : prev, at = known ? len : len - 1;
    while (p >= 0 && at > 0) { word[--at] = suffix[p]!; p = prefix[p]!; }
    if (!known) word[len - 1] = word[0]!;
    out.bytes(word.subarray(0, len));
    if (prev >= 0 && next < 4096) { prefix[next] = prev; suffix[next] = word[0]!; length[next] = length[prev]! + 1; next++; }
    if (next + early >= 1 << width && width < 12) width++;
    prev = code;
  }
}

function ascii85(raw: Uint8Array, out: Out) {
  let v = 0, n = 0;
  for (let i = 0; i < raw.length && !out.full; i++) {
    const c = raw[i]!;
    if (isSpace(c)) continue;
    if (c === 0x7e) break;
    if (c === 0x7a && n === 0) { out.byte(0); out.byte(0); out.byte(0); out.byte(0); continue; }
    if (c < 33 || c > 117) continue;
    v = v * 85 + c - 33;
    if (++n === 5) { out.byte((v / 16777216) & 255); out.byte((v >>> 16) & 255); out.byte((v >>> 8) & 255); out.byte(v & 255); v = 0; n = 0; }
  }
  if (n > 1) { for (let k = n; k < 5; k++) v = v * 85 + 84; const b = [(v / 16777216) & 255, (v >>> 16) & 255, (v >>> 8) & 255]; for (let k = 0; k < n - 1; k++) out.byte(b[k]!); }
}

function asciiHex(raw: Uint8Array, out: Out) {
  let hi = -1;
  for (const c of raw) { if (c === 0x3e) break; const v = hexVal(c); if (v < 0) continue; if (hi < 0) hi = v; else { out.byte(hi * 16 + v); hi = -1; } }
  if (hi >= 0) out.byte(hi * 16);
}

function runLength(raw: Uint8Array, out: Out) {
  for (let i = 0; i < raw.length && !out.full;) {
    const n = raw[i++]!;
    if (n === 128) break;
    if (n < 128) { out.bytes(raw.subarray(i, i + n + 1)); i += n + 1; } else { const v = raw[i++]; if (v === undefined) break; for (let k = 0; k < 257 - n; k++) out.byte(v); }
  }
}

const num = (v: PdfObj | undefined, d: number) => (typeof v === "number" ? v : d);

/** Undo the PNG or TIFF row prediction applied before compression. */
export function unpredict(data: Uint8Array, parms: PdfDict): Uint8Array {
  const predictor = num(parms.get("Predictor"), 1);
  if (predictor < 2) return data;
  const colors = num(parms.get("Colors"), 1), bpc = num(parms.get("BitsPerComponent"), 8), columns = num(parms.get("Columns"), 1);
  if (!(colors >= 1 && colors <= 32 && [1, 2, 4, 8, 16].includes(bpc) && columns >= 1 && columns <= 1_000_000)) throw new PdfError("impossible predictor settings");
  const bpp = Math.max(1, (colors * bpc) >> 3), row = Math.ceil((colors * bpc * Math.floor(columns)) / 8);
  if (predictor === 2) {
    if (bpc !== 8) return data; // other depths only occur in images, which are not read
    const out = data.slice();
    for (let r = 0; r < out.length; r += row) for (let i = r + bpp; i < Math.min(r + row, out.length); i++) out[i] = (out[i]! + out[i - bpp]!) & 255;
    return out;
  }
  const rows = Math.ceil(data.length / (row + 1)), out = new Uint8Array(rows * row); let n = 0;
  for (let r = 0; r < rows; r++) {
    const at = r * (row + 1), type = data[at]!, src = data.subarray(at + 1, at + 1 + row), o = r * row;
    for (let i = 0; i < src.length; i++) {
      const left = i >= bpp ? out[o + i - bpp]! : 0, up = r ? out[o + i - row]! : 0;
      let add = 0;
      if (type === 1) add = left; else if (type === 2) add = up; else if (type === 3) add = (left + up) >> 1;
      else if (type === 4) { const ul = r && i >= bpp ? out[o + i - row - bpp]! : 0, p = left + up - ul, a = Math.abs(p - left), b = Math.abs(p - up), c = Math.abs(p - ul); add = a <= b && a <= c ? left : b <= c ? up : ul; }
      out[o + i] = (src[i]! + add) & 255;
    }
    n = o + src.length;
  }
  return out.subarray(0, n);
}

/** Decode a stream through its filter chain. `get` resolves references inside the stream dictionary. */
export function decodeStream(dict: PdfDict, raw: Uint8Array, get: (o: PdfObj | undefined) => PdfObj, budget: PdfBudget): Uint8Array {
  const list = (v: PdfObj) => (Array.isArray(v) ? v.map(get) : v === null ? [] : [v]);
  const filters = list(get(dict.get("Filter") ?? dict.get("F"))), parms = list(get(dict.get("DecodeParms") ?? dict.get("DP")));
  if (filters.length > 8) throw new PdfError("too many filters on one stream");
  let data = raw;
  for (const [i, f] of filters.entries()) {
    const name = f instanceof PdfName ? f.name : "", p = parms[i], parm: PdfDict = p instanceof Map ? new Map([...p].map(([k, v]) => [k, get(v)])) : new Map();
    if (name === "Crypt") continue; // only /Identity is allowed here in practice
    const out = new Out(budget.room(), data.length * 3);
    if (name === "FlateDecode" || name === "Fl") flate(data, out);
    else if (name === "LZWDecode" || name === "LZW") lzw(data, out, num(parm.get("EarlyChange"), 1) ? 1 : 0);
    else if (name === "ASCII85Decode" || name === "A85") ascii85(data, out);
    else if (name === "ASCIIHexDecode" || name === "AHx") asciiHex(data, out);
    else if (name === "RunLengthDecode" || name === "RL") runLength(data, out);
    else throw new PdfError(`${name || "unknown"} streams are not read`);
    budget.spend(out.n);
    if (out.full) budget.notes.add(`a compressed part was cut at ${Math.round(out.n / 1e6)} MB`);
    data = out.done();
    if (name[0] === "F" || name[0] === "L") data = unpredict(data, parm);
  }
  return data;
}
