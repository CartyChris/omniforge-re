/**
 * The encoding inside an embedded font program: which glyph a code draws when the PDF itself does not say. TeX's mathematics fonts
 * depend on it: in CMSY10 code 0x32 is "element", not "2". Only the encoding and the glyph names are read, never the shapes.
 */
import { Reader } from "../../binary/bytes.js";

/** Adobe's standard strings 1 to 228 (Compact Font Format, appendix A); the later ones are ornaments, except three ligatures. */
const STANDARD = ("space exclam quotedbl numbersign dollar percent ampersand quoteright parenleft parenright asterisk plus comma hyphen period slash zero one two three four five six seven eight nine colon semicolon less equal greater question at A B C D E F G H I J K L M N O P Q R S T U V W X Y Z bracketleft backslash bracketright asciicircum underscore quoteleft a b c d e f g h i j k l m n o p q r s t u v w x y z braceleft bar braceright asciitilde exclamdown cent sterling fraction yen florin section currency quotesingle quotedblleft guillemotleft guilsinglleft guilsinglright fi fl endash dagger daggerdbl periodcentered paragraph bullet quotesinglbase quotedblbase quotedblright guillemotright ellipsis perthousand questiondown grave acute circumflex tilde macron breve dotaccent dieresis ring cedilla hungarumlaut ogonek caron emdash AE ordfeminine Lslash Oslash OE ordmasculine ae dotlessi lslash oslash oe germandbls onesuperior logicalnot mu trademark Eth onehalf plusminus Thorn onequarter divide brokenbar degree thorn threequarters twosuperior registered minus eth multiply threesuperior copyright Aacute Acircumflex Adieresis Agrave Aring Atilde Ccedilla Eacute Ecircumflex Edieresis Egrave Iacute Icircumflex Idieresis Igrave Ntilde Oacute Ocircumflex Odieresis Ograve Otilde Scaron Uacute Ucircumflex Udieresis Ugrave Yacute Ydieresis Zcaron aacute acircumflex adieresis agrave aring atilde ccedilla eacute ecircumflex edieresis egrave iacute icircumflex idieresis igrave ntilde oacute ocircumflex odieresis ograve otilde scaron uacute ucircumflex udieresis ugrave yacute ydieresis zcaron").split(" ");
const LATER: Record<number, string> = { 266: "ff", 267: "ffi", 268: "ffl" };
const MAX_HEAD = 300_000;

/** The `/Encoding` array in the readable part of a Type 1 font. Null when it names StandardEncoding or has none. */
export function type1Encoding(b: Uint8Array): Map<number, string> | null {
  const text = new TextDecoder("latin1").decode(b.subarray(0, MAX_HEAD)), from = text.indexOf("/Encoding"); if (from < 0) return null;
  const end = text.indexOf("eexec", from), head = text.slice(from + 9, end < 0 ? undefined : end), out = new Map<number, string>();
  if (/^\s{0,20}StandardEncoding\b/.test(head)) return null;
  for (const m of head.matchAll(/\bdup\s{1,20}(\d{1,3})\s{0,20}\/([\w.-]{1,60})\s{1,20}put\b/g)) { const c = Number(m[1]); if (c < 256 && m[2] !== ".notdef") out.set(c, m[2]!); }
  return out.size ? out : null;
}

/** Start of each item of a CFF INDEX, with the end of the last one, and where the INDEX ends. */
function index(r: Reader, at: number): { offs: number[]; end: number } {
  const n = r.u16(at); if (!n) return { offs: [], end: at + 2 };
  const size = r.u8(at + 2), base = at + 3 + (n + 1) * size - 1, offs: number[] = [];
  if (size < 1 || size > 4) throw new Error("bad offset size");
  for (let i = 0; i <= n; i++) { let v = 0; for (let k = 0; k < size; k++) v = v * 256 + r.u8(at + 3 + i * size + k); offs.push(base + v); }
  return { offs, end: offs[n]! };
}

/** The encoding of a bare CFF font (FontFile3 of type Type1C). Null when it is one of the predefined ones, or a CID font. Throws on damage. */
export function cffEncoding(b: Uint8Array): Map<number, string> | null {
  const r = new Reader(b, false), top = index(r, index(r, r.u8(2)).end), strings = index(r, top.end);
  // top DICT: operands, then an operator; only the offsets of the charset (15), encoding (16) and glyphs (17) matter
  const dict = new Map<number, number>(); let last = 0;
  for (let o = top.offs[0] ?? 0; o < (top.offs[1] ?? 0);) {
    const v = r.u8(o++);
    if (v <= 21) { const op = v === 12 ? 1200 + r.u8(o++) : v; dict.set(op, last); }
    else if (v === 28) { last = r.u16(o); o += 2; } else if (v === 29) { last = r.u32(o); o += 4; }
    else if (v === 30) { while ((r.u8(o) & 15) !== 15 && r.u8(o) >> 4 !== 15) o++; o++; }
    else if (v >= 32 && v <= 246) last = v - 139; else if (v >= 247 && v <= 250) last = (v - 247) * 256 + r.u8(o++) + 108; else if (v >= 251 && v <= 254) last = -(v - 251) * 256 - r.u8(o++) - 108;
  }
  const enc = dict.get(16) ?? 0, set = dict.get(15) ?? 0; if (dict.has(1230) || enc <= 1) return null;
  const name = (sid: number) => { if (sid < 391) return STANDARD[sid - 1] ?? LATER[sid] ?? ""; const s = strings.offs, i = sid - 391; return i + 1 < s.length ? String.fromCharCode(...r.slice(s[i]!, Math.max(0, Math.min(60, s[i + 1]! - s[i]!)))) : ""; };
  // charset: the name of each glyph after glyph 0, or ISOAdobe (0), where glyph and name numbers are the same
  const glyphs = Math.min(65_535, r.u16(dict.get(17) ?? 0)), sids: number[] = [0];
  if (set <= 2) { if (set) return null; for (let g = 1; g < glyphs && g <= 228; g++) sids.push(g); }
  else { const f = r.u8(set); let o = set + 1; while (sids.length < glyphs) { const first = r.u16(o); o += 2; let left = 0; if (f === 1) left = r.u8(o++); else if (f === 2) { left = r.u16(o); o += 2; } else if (f) throw new Error("bad charset"); for (let k = 0; k <= left && sids.length < glyphs; k++) sids.push(first + k); } }
  const out = new Map<number, string>(), put = (c: number, sid: number | undefined) => { const n = sid ? name(sid) : ""; if (n && c < 256) out.set(c, n); };
  const format = r.u8(enc), n = r.u8(enc + 1); let o = enc + 2, g = 1;
  if ((format & 127) === 0) for (let i = 0; i < n; i++) put(r.u8(o++), sids[g++]);
  else if ((format & 127) === 1) for (let i = 0; i < n; i++, o += 2) { const first = r.u8(o), left = r.u8(o + 1); for (let k = 0; k <= left; k++) put(first + k, sids[g++]); }
  else throw new Error("bad encoding");
  if (format & 128) { const extra = r.u8(o++); for (let i = 0; i < extra; i++, o += 3) put(r.u8(o), r.u16(o + 1)); }
  return out.size ? out : null;
}
