/** PDF syntax: tokens and objects (ISO 32000-1, 7.2 and 7.3). Works on file bytes and on decoded content streams alike. */
import { PdfError } from "./types.js";

export class PdfName { constructor(readonly name: string) {} }
export class PdfRef { constructor(readonly num: number, readonly gen: number) {} }
export class PdfString { constructor(readonly bytes: Uint8Array) {} }
export type PdfDict = Map<string, PdfObj>;
export class PdfStream { constructor(readonly dict: PdfDict, readonly raw: Uint8Array, readonly num: number, readonly gen: number) {} }
/** A bare word: an operator in a content stream, or `obj`, `endobj`, `]`, `>>`… in a file body. */
export class PdfOp { constructor(readonly op: string) {} }
export type PdfObj = null | boolean | number | PdfName | PdfRef | PdfString | PdfStream | PdfDict | PdfObj[];
export const END = Symbol("end of data");

const MAX_DEPTH = 100, MAX_ITEMS = 1_000_000;

// 1 = white space, 2 = delimiter, 0 = regular character
const CLASS = new Uint8Array(256);
for (const c of [0, 9, 10, 12, 13, 32]) CLASS[c] = 1;
for (const c of "()<>[]{}/%") CLASS[c.charCodeAt(0)] = 2;
export const isSpace = (c: number | undefined) => c !== undefined && CLASS[c] === 1;
export const isRegular = (c: number | undefined) => c !== undefined && CLASS[c] === 0;
export const hexVal = (c: number | undefined) => (c === undefined ? -1 : c >= 48 && c <= 57 ? c - 48 : c >= 65 && c <= 70 ? c - 55 : c >= 97 && c <= 102 ? c - 87 : -1);

export function latin1(b: Uint8Array, from = 0, to = b.length): string {
  let s = "";
  for (let i = from; i < to; i += 8192) s += String.fromCharCode(...b.subarray(i, Math.min(to, i + 8192)));
  return s;
}

export class Lexer {
  constructor(readonly buf: Uint8Array, public pos = 0) {}

  skipSpace() {
    const b = this.buf;
    while (this.pos < b.length) {
      const c = b[this.pos]!;
      if (CLASS[c] === 1) this.pos++;
      else if (c === 0x25) while (this.pos < b.length && b[this.pos] !== 10 && b[this.pos] !== 13) this.pos++;
      else break;
    }
  }

  /** The next object or bare word; END at the end of the data. `n g R` becomes a reference only inside arrays and dictionaries, and in `value()`. */
  next(depth = 0): PdfObj | PdfOp | typeof END {
    this.skipSpace();
    const b = this.buf, c = b[this.pos];
    if (c === undefined) return END;
    if ((c >= 48 && c <= 57) || c === 0x2b || c === 0x2d || c === 0x2e) return this.number();
    if (c === 0x2f) return this.name();
    if (c === 0x28) return this.literal();
    if (c === 0x3c) { if (b[this.pos + 1] === 0x3c) { this.pos += 2; return this.dict(depth + 1); } return this.hex(); }
    if (c === 0x5b) { this.pos++; return this.items("]", depth + 1); }
    if (CLASS[c] === 2) {
      const two = c === 0x3e && b[this.pos + 1] === 0x3e;
      this.pos += two ? 2 : 1;
      return new PdfOp(two ? ">>" : String.fromCharCode(c));
    }
    const from = this.pos;
    while (CLASS[b[this.pos] ?? 32] === 0) this.pos++;
    const w = latin1(b, from, Math.min(this.pos, from + 64));
    return w === "true" ? true : w === "false" ? false : w === "null" ? null : new PdfOp(w);
  }

  /** One value as it stands in a file body, where `12 0 R` is a reference. */
  value(): PdfObj {
    const v = this.next();
    if (v === END || v instanceof PdfOp) return null;
    if (typeof v === "number" && Number.isInteger(v) && v >= 0) {
      const back = this.pos, g = this.next(), r = g === END ? g : this.next();
      if (typeof g === "number" && r instanceof PdfOp && r.op === "R") return new PdfRef(v, g);
      this.pos = back;
    }
    return v;
  }

  private number(): number {
    const b = this.buf; let sign = 1, v = 0, scale = 0;
    for (; b[this.pos] === 0x2b || b[this.pos] === 0x2d; this.pos++) if (b[this.pos] === 0x2d) sign = -1;
    for (; this.pos < b.length; this.pos++) {
      const c = b[this.pos]!;
      if (c >= 48 && c <= 57) { if (scale) { if (scale < 1e12) { scale *= 10; v += (c - 48) / scale; } } else v = v * 10 + c - 48; }
      else if (c === 0x2e && !scale) scale = 1;
      else break;
    }
    while (CLASS[b[this.pos] ?? 32] === 0 && !/[A-Za-z'"*]/.test(String.fromCharCode(b[this.pos]!))) this.pos++; // "12-34", "1.2.3": keep the first number
    return Number.isFinite(v) ? sign * v : 0;
  }

  private name(): PdfName {
    const b = this.buf, from = ++this.pos; let escaped = false;
    while (CLASS[b[this.pos] ?? 32] === 0) if (b[this.pos++] === 0x23) escaped = true;
    const s = latin1(b, from, Math.min(this.pos, from + 512));
    return new PdfName(escaped ? s.replace(/#([0-9a-fA-F]{2})/g, (_, h: string) => String.fromCharCode(parseInt(h, 16))) : s);
  }

  private literal(): PdfString {
    const b = this.buf, from = ++this.pos; let depth = 1, plain = true;
    let i = from;
    for (; i < b.length; i++) {
      const c = b[i];
      if (c === 0x5c) { plain = false; i++; } else if (c === 0x0d) plain = false;
      else if (c === 0x28) depth++; else if (c === 0x29 && --depth === 0) break;
    }
    const end = Math.min(i, b.length); this.pos = Math.min(i + 1, b.length);
    if (plain) return new PdfString(b.slice(from, end));
    const out = new Uint8Array(end - from); let n = 0;
    for (let p = from; p < end; p++) {
      let c = b[p]!;
      if (c === 0x0d) { if (b[p + 1] === 0x0a) p++; c = 0x0a; }
      else if (c === 0x5c) {
        c = b[++p] ?? 0;
        if (p >= end) break;
        if (c === 0x0d || c === 0x0a) { if (c === 0x0d && b[p + 1] === 0x0a) p++; continue; } // a line continued in the source
        if (c >= 48 && c <= 55) { let v = 0; for (let k = 0; k < 3 && p < end && b[p]! >= 48 && b[p]! <= 55; k++) v = v * 8 + b[p++]! - 48; p--; c = v & 255; }
        else c = c === 0x6e ? 10 : c === 0x72 ? 13 : c === 0x74 ? 9 : c === 0x62 ? 8 : c === 0x66 ? 12 : c;
      }
      out[n++] = c;
    }
    return new PdfString(out.slice(0, n));
  }

  private hex(): PdfString {
    const b = this.buf, from = ++this.pos;
    while (this.pos < b.length && b[this.pos] !== 0x3e) this.pos++;
    const out = new Uint8Array(((this.pos - from) >> 1) + 1); let n = 0, hi = -1;
    for (let i = from; i < this.pos; i++) { const v = hexVal(b[i]); if (v < 0) continue; if (hi < 0) hi = v; else { out[n++] = hi * 16 + v; hi = -1; } }
    if (hi >= 0) out[n++] = hi * 16;
    this.pos++;
    return new PdfString(out.slice(0, n));
  }

  private items(close: string, depth: number): PdfObj[] {
    if (depth > MAX_DEPTH) throw new PdfError("objects nested too deeply");
    const out: PdfObj[] = [];
    for (;;) {
      const v = this.next(depth);
      if (v === END) break;
      if (v instanceof PdfOp) {
        if (v.op === close) break;
        const g = out[out.length - 1], n = out[out.length - 2];
        if (v.op === "R" && typeof g === "number" && typeof n === "number") out.splice(-2, 2, new PdfRef(n, g));
        else if (v.op === "endobj" || v.op === "stream" || v.op === "endstream") { this.pos -= v.op.length; break; } // the closing bracket is missing
        continue;
      }
      if (out.length < MAX_ITEMS) out.push(v);
    }
    return out;
  }

  private dict(depth: number): PdfDict {
    const flat = this.items(">>", depth), d: PdfDict = new Map();
    for (let i = 0; i < flat.length;) {
      const k = flat[i++];
      if (!(k instanceof PdfName)) continue; // resynchronise on the next key
      const v = flat[i++];
      if (v !== undefined) d.set(k.name, v);
    }
    return d;
  }
}
