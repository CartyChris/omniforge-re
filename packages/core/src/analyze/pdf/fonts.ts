/** Fonts, as far as text needs them: character codes → Unicode text and advance widths. Glyph shapes are never looked at. */
import { decodeCode, glyphText, standardWidth, utf16, type BaseEncoding } from "./encodings.js";
import type { PdfDoc } from "./document.js";
import { cffEncoding, type1Encoding } from "./fontfile.js";
import { END, Lexer, PdfName, PdfOp, PdfStream, PdfString, type PdfDict } from "./objects.js";
import { PdfLimitError, type PdfBudget } from "./types.js";

export interface Glyph { text: string; /** advance in text space, for size 1 */ width: number; /** a one-byte code 32, which word spacing applies to */ space: boolean }

interface CodeMap { text: Map<number, string>; cid: Map<number, number>; ranges: { bytes: number; lo: number; hi: number }[] }

const code = (b: Uint8Array) => { let v = 0; for (const x of b.subarray(0, 4)) v = v * 256 + x; return v; };

/** A CMap program (ToUnicode, or the encoding of a composite font). */
export function parseCMap(data: Uint8Array, budget: PdfBudget): CodeMap {
  const out: CodeMap = { text: new Map(), cid: new Map(), ranges: [] }, lx = new Lexer(data);
  let args: unknown[] = [];
  for (;;) {
    let t: ReturnType<Lexer["next"]>; try { t = lx.next(); } catch { break; }
    if (t === END) break;
    if (!(t instanceof PdfOp)) { if (args.length < 100_000) args.push(t); continue; }
    const s = (i: number) => (args[i] instanceof PdfString ? (args[i] as PdfString).bytes : null);
    if (t.op === "endcodespacerange") for (let i = 0; i + 1 < args.length; i += 2) { const lo = s(i), hi = s(i + 1); if (lo && hi && lo.length === hi.length && lo.length >= 1 && lo.length <= 4 && out.ranges.length < 100) out.ranges.push({ bytes: lo.length, lo: code(lo), hi: code(hi) }); }
    else if (t.op === "endbfchar") for (let i = 0; i + 1 < args.length; i += 2) { const c = s(i), d = args[i + 1]; if (!c) continue; budget.entry(); out.text.set(code(c), d instanceof PdfString ? utf16(d.bytes) : d instanceof PdfName ? glyphText(d.name) : ""); }
    else if (t.op === "endbfrange") for (let i = 0; i + 2 < args.length; i += 3) {
      const a = s(i), b = s(i + 1), d = args[i + 2]; if (!a || !b) continue;
      const lo = code(a), hi = Math.min(code(b), lo + 65_535); if (hi < lo) continue;
      if (Array.isArray(d)) { for (let k = 0; k <= hi - lo && k < d.length; k++) { const x: unknown = d[k]; budget.entry(); if (x instanceof PdfString) out.text.set(lo + k, utf16(x.bytes)); } continue; }
      if (!(d instanceof PdfString) || !d.bytes.length) continue;
      budget.entry(hi - lo + 1);
      const text = utf16(d.bytes.length === 1 ? new Uint8Array([0, d.bytes[0]!]) : d.bytes), head = text.slice(0, -1), last = text.charCodeAt(text.length - 1);
      for (let k = 0; k <= hi - lo; k++) out.text.set(lo + k, head + String.fromCharCode((last + k) & 0xffff));
    }
    else if (t.op === "endcidchar") for (let i = 0; i + 1 < args.length; i += 2) { const c = s(i), d = args[i + 1]; if (c && typeof d === "number") { budget.entry(); out.cid.set(code(c), d); } }
    else if (t.op === "endcidrange") for (let i = 0; i + 2 < args.length; i += 3) { const a = s(i), b = s(i + 1), d = args[i + 2]; if (!a || !b || typeof d !== "number") continue; const lo = code(a), hi = Math.min(code(b), lo + 65_535); if (hi < lo) continue; budget.entry(hi - lo + 1); for (let k = 0; k <= hi - lo; k++) out.cid.set(lo + k, d + k); }
    args = [];
  }
  return out;
}

/** Some programs write the map's text low byte first, so "M" (004D) stands there as 4D00. Told by every entry being a plain letter that way round. */
function unswapped(map: Map<number, string>): Map<number, string> {
  if (map.size < 4 || ![...map.values()].every((t) => /^[\u2000-\u7e00]$/.test(t) && (t.charCodeAt(0) & 0xff) === 0)) return map;
  return new Map([...map].map(([k, t]) => [k, String.fromCharCode(t.charCodeAt(0) >> 8)]));
}

const LIGATURES = ["ff", "fi", "fl", "ffi", "ffl", "st", "st"];
/** Ligature characters as their letters, so that a search for "file" finds "ﬁle"; control characters are not text. */
export const cleanText = (s: string) => s.replace(/[\ufb00-\ufb06]/g, (c) => LIGATURES[c.charCodeAt(0) - 0xfb00]!).replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f\ufeff\ufffe\uffff]/g, "").replace(/[\u00a0\u2000-\u200a\u202f\u3000\t\n]/g, " ");

export class PdfFont {
  readonly bold: boolean;
  /** Why this font's codes cannot be turned into text, if they cannot. */
  problem?: string;
  private toUnicode: Map<number, string> | null = null;
  private names = new Map<number, string>();
  private base: BaseEncoding = "standard";
  /** What the embedded font program itself says, used where the PDF names no base encoding. */
  private builtin: Map<number, string> | null = null;
  private widths = new Map<number, number>();
  private fallback: number | null = null;
  private wide: { ranges: CodeMap["ranges"]; cid: Map<number, number> | null; unicode: boolean } | null = null;
  private scale = 0.001;
  private readonly name: string;
  private readonly memo = new Map<number, Glyph>();

  constructor(doc: PdfDoc, d: PdfDict) {
    const type = doc.name(d.get("Subtype")), kid = type === "Type0" ? doc.dict(doc.array(d.get("DescendantFonts"))[0]) : null;
    this.name = (doc.name(d.get("BaseFont")) ?? "").replace(/^[A-Z]{6}\+/, "");
    const desc = doc.dict((kid ?? d).get("FontDescriptor"));
    this.bold = /bold|black|heavy|semib|demi/i.test(this.name) || ((doc.num(desc?.get("Flags")) ?? 0) & 262_144) !== 0 || (doc.num(desc?.get("FontWeight")) ?? 0) >= 600;
    const map = doc.get(d.get("ToUnicode"));
    if (map instanceof PdfStream) try { this.toUnicode = unswapped(parseCMap(doc.data(map), doc.budget).text); } catch (e) { if (e instanceof PdfLimitError) throw e; }
    if (type === "Type0") this.composite(doc, d, kid ?? new Map());
    else this.simple(doc, d, type, desc);
  }

  private composite(doc: PdfDoc, d: PdfDict, kid: PdfDict) {
    const enc = doc.get(d.get("Encoding")), name = enc instanceof PdfName ? enc.name : "";
    this.wide = { ranges: [{ bytes: 2, lo: 0, hi: 0xffff }], cid: null, unicode: /-(?:UCS2|UTF16)-/.test(name) };
    if (enc instanceof PdfStream) try { const m = parseCMap(doc.data(enc), doc.budget); if (m.ranges.length) this.wide.ranges = m.ranges; this.wide.cid = m.cid; } catch (e) { if (e instanceof PdfLimitError) throw e; }
    if (!this.toUnicode?.size && !this.wide.unicode) this.problem = `the font ${this.name || "without a name"} has no character map`;
    this.fallback = (doc.num(kid.get("DW")) ?? 1000) / 1000;
    const w = doc.array(kid.get("W"));
    for (let i = 0; i < w.length;) {
      const from = doc.num(w[i]), second = doc.get(w[i + 1]);
      if (from === null) { i++; continue; }
      if (Array.isArray(second)) { doc.budget.entry(second.length); second.forEach((x, k) => { const v = doc.num(x); if (v !== null) this.widths.set(from + k, v / 1000); }); i += 2; continue; }
      const v = doc.num(w[i + 2]);
      if (typeof second === "number" && v !== null) { const to = Math.min(second, from + 65_535); if (to >= from) { doc.budget.entry(to - from + 1); for (let c = from; c <= to; c++) this.widths.set(c, v / 1000); } }
      i += 3;
    }
  }

  private simple(doc: PdfDoc, d: PdfDict, type: string | null, desc: PdfDict | null) {
    const enc = doc.get(d.get("Encoding")), known = (n: string | null): BaseEncoding | null => (n === "WinAnsiEncoding" ? "win" : n === "MacRomanEncoding" ? "mac" : n === "StandardEncoding" ? "standard" : null);
    this.base = /^symbol/i.test(this.name) ? "symbol" : /dingbats/i.test(this.name) ? "dingbats" : type === "TrueType" ? "win" : "standard";
    const stated = known(enc instanceof PdfName ? enc.name : enc instanceof Map ? doc.name(enc.get("BaseEncoding")) : null);
    this.base = stated ?? this.base;
    if (!stated) this.builtin = this.embedded(doc, desc);
    if (enc instanceof Map) {
      let c = 0;
      for (const x of doc.array(enc.get("Differences")).slice(0, 4_096)) { const v = doc.get(x); if (typeof v === "number") c = v; else if (v instanceof PdfName) this.names.set(c++, v.name); }
    }
    if (type === "Type3") { this.scale = Math.abs(doc.num(doc.array(d.get("FontMatrix"))[0]) ?? 0.001) || 0.001; }
    const first = doc.num(d.get("FirstChar")) ?? 0, w = doc.array(d.get("Widths")).slice(0, 256);
    w.forEach((x, i) => { const v = doc.num(x); if (v !== null) this.widths.set(first + i, v * this.scale); });
    if (w.length) this.fallback = (doc.num(desc?.get("MissingWidth")) ?? 0) * this.scale;
  }

  private embedded(doc: PdfDoc, desc: PdfDict | null): Map<number, string> | null {
    const one = doc.get(desc?.get("FontFile")), three = doc.get(desc?.get("FontFile3"));
    try { return one instanceof PdfStream ? type1Encoding(doc.data(one)) : three instanceof PdfStream && doc.name(three.dict.get("Subtype")) === "Type1C" ? cffEncoding(doc.data(three)) : null; }
    catch (e) { if (e instanceof PdfLimitError) throw e; return null; }
  }

  /** The text of a one-byte code. A glyph name that is only a number (`G41`) says nothing, so there the code is read as usual. */
  private simpleText(c: number): string {
    const given = this.names.get(c); if (given !== undefined) return glyphText(given);
    const own = this.builtin?.get(c), numbered = own !== undefined && /^[A-Za-z]{0,3}\d+$/.test(own);
    return this.builtin && c !== 32 && !numbered ? glyphText(own ?? "") : (numbered && glyphText(own)) || decodeCode(this.base, c);
  }

  private glyph(c: number, bytes: number): Glyph {
    const hit = this.memo.get(c); if (hit) return hit;
    let text = cleanText(this.toUnicode?.get(c) ?? "");
    let width: number | undefined;
    if (this.wide) {
      if (!text && this.wide.unicode) text = cleanText(String.fromCharCode(c & 0xffff));
      width = this.widths.get(this.wide.cid?.get(c) ?? c);
    } else {
      if (!text) text = cleanText(this.simpleText(c));
      width = this.widths.get(c);
    }
    const g: Glyph = { text, width: width ?? this.fallback ?? standardWidth(this.name, this.bold, c) / 1000, space: bytes === 1 && c === 32 };
    if (this.memo.size < 70_000) this.memo.set(c, g);
    return g;
  }

  /** The glyphs of one shown string. */
  *glyphs(b: Uint8Array): Generator<Glyph> {
    if (!this.wide) { for (const c of b) yield this.glyph(c, 1); return; }
    for (let i = 0; i < b.length;) {
      let v = 0, n = 0, len = 0;
      while (n < 4 && i + n < b.length) { v = v * 256 + b[i + n++]!; if (this.wide.ranges.some((r) => r.bytes === n && v >= r.lo && v <= r.hi)) { len = n; break; } }
      if (!len) { len = Math.min(this.wide.ranges[0]?.bytes ?? 2, b.length - i); v = code(b.subarray(i, i + len)); }
      yield this.glyph(v, len); i += len;
    }
  }
}
