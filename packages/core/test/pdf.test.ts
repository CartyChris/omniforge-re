/** The PDF reader: real files from ReportLab and LibreOffice against the text they were made from, hand-built files for each part of the format, and hostile input. */
import { readFileSync } from "node:fs";
import { deflateRawSync, deflateSync, constants } from "node:zlib";
import { describe, expect, it } from "vitest";
import { extractPdf, pageRanges, type PdfText } from "../src/analyze/pdf/index";
import { aesCbc, rc4 } from "../src/analyze/pdf/crypt";
import { decodeStream, inflate, Out, unpredict } from "../src/analyze/pdf/filters";
import { glyphText, textString } from "../src/analyze/pdf/encodings";
import { parseCMap } from "../src/analyze/pdf/fonts";
import { Lexer, PdfName, PdfString, type PdfDict, type PdfObj } from "../src/analyze/pdf/objects";
import { PdfBudget } from "../src/analyze/pdf/types";

const file = (name: string) => new Uint8Array(readFileSync(new URL(`./fixtures/documents/${name}`, import.meta.url)));
const source = (name: string) => readFileSync(new URL(`./fixtures/documents/${name}`, import.meta.url), "utf8");
const bytes = (s: string) => Uint8Array.from(s, (c) => c.charCodeAt(0) & 255);
const hex = (s: string) => Uint8Array.from(s.replace(/\s/g, "").match(/../g)!, (h) => parseInt(h, 16));
const toHex = (b: Uint8Array) => Buffer.from(b).toString("hex");
const words = (s: string) => s.split(/\s+/).filter(Boolean);
const allText = (r: PdfText) => r.blocks.map((b) => (b.kind === "table" ? b.rows.flat().join(" ") : b.text)).join("\n");
const id = (o: PdfObj | undefined) => o ?? null;

/* ---- a small PDF writer ---- */
type Obj = string | { dict: string; data: string | Uint8Array };
const FONT = "<</Type/Font/Subtype/Type1/BaseFont/Helvetica/Encoding/WinAnsiEncoding>>";
/** Objects 1 catalogue, 2 page tree, 3 page, 4 content, 5 font; `extra` starts at 6. */
const simple = (content: string | { dict: string; data: string | Uint8Array }, o: { page?: string; resources?: string; font?: string; extra?: Obj[] } = {}): Obj[] => [
  "<</Type/Catalog/Pages 2 0 R>>", "<</Type/Pages/Kids[3 0 R]/Count 1>>",
  `<</Type/Page/Parent 2 0 R/MediaBox[0 0 400 400]/Contents 4 0 R/Resources<</Font<</F 5 0 R>>${o.resources ?? ""}>>${o.page ?? ""}>>`,
  typeof content === "string" ? { dict: "", data: content } : content, o.font ?? FONT, ...(o.extra ?? [])];
const body = (o: Obj, n: number) => (typeof o === "string" ? `${n} 0 obj\n${o}\nendobj\n` : `${n} 0 obj\n<<${o.dict.includes("/Length") ? "" : `/Length ${o.data.length}`}${o.dict}>>\nstream\n${typeof o.data === "string" ? o.data : String.fromCharCode(...o.data)}\nendstream\nendobj\n`);
function build(objs: Obj[], trailer = "", lie = 0): Uint8Array {
  let s = "%PDF-1.4\n"; const at: number[] = [];
  objs.forEach((o, i) => { at.push(s.length); s += body(o, i + 1); });
  const x = s.length;
  s += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${at.map((a) => `${String(a + lie).padStart(10, "0")} 00000 n \n`).join("")}trailer\n<</Size ${objs.length + 1}/Root 1 0 R${trailer}>>\nstartxref\n${x}\n%%EOF`;
  return bytes(s);
}
const text = async (b: Uint8Array, o = {}) => allText(await extractPdf(b, o));
const say = (s: string, y = 300) => `BT /F 10 Tf 20 ${y} Td (${s}) Tj ET\n`;

describe("PDF text from real producers", () => {
  it("reads a specification in order: headings, lists, table, links, bookmarks, properties", async () => {
    const want = JSON.parse(source("spec.json")) as { title: string; header: string; sections: { level: number; heading: string; paragraphs?: string[]; items?: string[]; link?: { text: string; url: string }; table?: string[][] }[] };
    const r = await extractPdf(file("spec.pdf"));
    expect(r.status).toBe("text"); expect(r.pages).toBe(3); expect(r.read).toBe(3);
    const expected = [want.header, want.title, ...want.sections.flatMap((s) => [s.heading, ...(s.paragraphs ?? []), ...(s.link ? [s.link.text] : []), ...(s.items ?? []), ...(s.table ? [s.table.flat().join(" ")] : [])])];
    expect(words(allText(r))).toEqual(words(expected.join(" ")));
    expect(r.blocks.filter((b) => b.kind === "heading").map((b) => [b.level, b.text])).toEqual([[1, want.title], ...want.sections.map((s) => [s.level + 1, s.heading])]);
    expect(r.blocks.filter((b) => b.kind === "item").map((b) => b.text)).toEqual(want.sections.flatMap((s) => s.items ?? []));
    expect(r.blocks.filter((b) => b.kind === "table").map((b) => b.rows)).toEqual([want.sections[3]!.table!]);
    expect(r.links).toEqual([{ text: "Public notes", url: "https://example.com/notes?lang=en", page: 1 }]);
    expect(r.outline.map((o) => [o.level, o.title])).toEqual(want.sections.map((s) => [s.level, s.heading]));
    expect(r.outline.map((o) => o.page)).toEqual([1, 1, 1, 2, 2]);
    expect(r.info).toMatchObject({ title: "Parcel tracker", author: "The parcel office", created: "2000-01-01" });
    expect(r.blocks.find((b) => b.kind === "heading" && /Parcel service/.test(b.text))?.page).toBe(2);
    expect(r.notes.join()).toMatch(/repeat on most pages are kept once/);
  });
  it("reads two columns one after the other", async () => {
    const r = await extractPdf(file("columns.pdf")), paragraphs = source("columns.txt").trim().split("\n");
    expect(r.blocks.map((b) => (b.kind === "table" ? "" : b.text))).toEqual(["The keepers of the light", ...paragraphs]);
  });
  it("reads Greek, Cyrillic, Japanese, accents and ligatures, and a bordered table", async () => {
    const r = await extractPdf(file("languages.pdf"));
    const html = source("languages.html").replace(/^[\s\S]*<body[^>]*>/, "").replace(/<[^>]+>/g, " ");
    expect(words(allText(r))).toEqual(words(html));
    expect(r.blocks.filter((b) => b.kind === "table").map((b) => b.rows)).toEqual([[["Country", "Capital", "People"], ["Norway", "Oslo", "5 million"], ["Japan", "Tokyo", "124 million"]]]);
    expect(r.blocks.filter((b) => b.kind === "item").map((b) => b.text)).toEqual(["First point", "Second point"]);
  });
  it("says plainly that a scan has no text", async () => {
    const r = await extractPdf(file("scan.pdf"));
    expect(r.status).toBe("pictures"); expect(r.blocks).toEqual([]); expect(r.images).toBe(1); expect(r.picturePages).toEqual([1]);
    expect(r.notes[0]).toMatch(/this PDF is pictures; there is no text layer/);
  });
  it.each(["rc4-40", "rc4-128", "aes-128", "aes-256-r5", "aes-256"])("opens a file encrypted with an empty password (%s)", async (alg) => {
    const r = await extractPdf(file(`encrypted-${alg}.pdf`));
    expect(allText(r)).toBe("The vault opens without a password."); expect(r.encrypted).toBe(true);
    expect(r.info.title).toBe("Sealed"); // strings are decrypted too, not only streams
  });
  it("does not guess a password", async () => {
    const r = await extractPdf(file("locked.pdf"));
    expect(r.status).toBe("locked"); expect(r.blocks).toEqual([]); expect(r.notes[0]).toMatch(/needs a password/);
  });
});

describe("file structure", () => {
  it("reads a classic file, also with bytes in front of the header", async () => {
    expect(await text(build(simple(say("Hello there"))))).toBe("Hello there");
    const b = build(simple(say("Hello there"))), junk = new Uint8Array(b.length + 7); junk.set(b, 7);
    expect(await text(junk)).toBe("Hello there");
  });
  it("finds the objects by scanning when the table points at the wrong places, and says so", async () => {
    const r = await extractPdf(build(simple(say("Still here")), "", 13));
    expect(allText(r)).toBe("Still here"); expect(r.notes.join()).toMatch(/index is damaged/);
    const cut = build(simple(say("Still here"))); const s = Buffer.from(cut).toString("latin1");
    expect(await text(bytes(s.slice(0, s.indexOf("xref\n"))))).toBe("Still here"); // no table and no trailer at all
  });
  it("copes with a wrong stream length and an indirect one", async () => {
    expect(await text(build(simple({ dict: "/Length 3", data: say("Longer than it says") })))).toBe("Longer than it says");
    const c = say("By reference"); expect(await text(build(simple({ dict: "/Length 6 0 R", data: c }, { extra: [String(c.length)] })))).toBe("By reference");
  });
  it("uses the newest version after an incremental update", async () => {
    const b = Buffer.from(build(simple(say("Old text")))).toString("latin1"), prev = /startxref\n(\d+)/.exec(b)![1]!;
    const at = b.length + 1, obj = body({ dict: "", data: say("New text") }, 4);
    const s = `${b}\n${obj}xref\n4 1\n${String(at).padStart(10, "0")} 00000 n \ntrailer\n<</Size 6/Root 1 0 R/Prev ${prev}>>\nstartxref\n${at + obj.length}\n%%EOF`;
    const r = await extractPdf(bytes(s)); expect(allText(r)).toBe("New text"); expect(r.notes).toEqual([]);
  });
  /** Catalogue, pages and font packed in an object stream; cross-reference stream with a PNG predictor. */
  const packed = (o: { hybrid?: boolean; badStart?: boolean } = {}) => {
    const objs = simple(say("Packed away")), inside = [1, 2, 3, 5], parts = inside.map((n) => objs[n - 1] as string);
    let head = "", off = 0; parts.forEach((p, i) => { head += `${inside[i]} ${off} `; off += p.length + 1; });
    const z = (s: string | Uint8Array) => new Uint8Array(deflateSync(typeof s === "string" ? bytes(s) : s));
    let s = "%PDF-1.5\n"; const at4 = s.length; s += body(objs[3]!, 4);
    const at6 = s.length; s += body({ dict: `/Type/ObjStm/N 4/First ${head.length}/Filter/FlateDecode`, data: z(head + parts.join(" ")) }, 6);
    const at7 = s.length, rows = [[0, 0, 0], [2, 6, 0], [2, 6, 1], [2, 6, 2], [1, at4, 0], [2, 6, 3], [1, at6, 0], [1, at7, 0]].map(([t, a, b]) => [t!, a! >> 8, a! & 255, b!]);
    const up = rows.flatMap((r, i) => [2, ...r.map((v, k) => (v - (i ? rows[i - 1]![k]! : 0)) & 255)]);
    s += body({ dict: `/Type/XRef/Size 8/W[1 2 1]${o.hybrid ? "" : "/Root 1 0 R"}/Filter/FlateDecode/DecodeParms<</Predictor 12/Columns 4>>`, data: z(new Uint8Array(up)) }, 7);
    if (!o.hybrid) return bytes(`${s}startxref\n${o.badStart ? 5 : at7}\n%%EOF`);
    const x = s.length; return bytes(`${s}xref\n0 1\n0000000000 65535 f \ntrailer\n<</Size 8/Root 1 0 R/XRefStm ${at7}>>\nstartxref\n${x}\n%%EOF`);
  };
  it("reads cross-reference streams and object streams, hybrid files, and both after damage", async () => {
    const r = await extractPdf(packed()); expect(allText(r)).toBe("Packed away"); expect(r.notes).toEqual([]);
    const h = await extractPdf(packed({ hybrid: true })); expect(allText(h)).toBe("Packed away"); expect(h.notes).toEqual([]);
    const d = await extractPdf(packed({ badStart: true })); expect(allText(d)).toBe("Packed away"); expect(d.notes.join()).toMatch(/index is damaged/);
  });
});

describe("filters", () => {
  const run = (name: string, data: Uint8Array, parms?: PdfDict, limits = {}) => { const d: PdfDict = new Map<string, PdfObj>([["Filter", new PdfName(name)]]); if (parms) d.set("DecodeParms", parms); return decodeStream(d, data, id, new PdfBudget(limits)); };
  let seed = 7; const rnd = () => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff;
  const noise = Uint8Array.from({ length: 70_000 }, () => rnd() * 256), prose = bytes("The quick brown fox jumps over the lazy dog, again and again. ".repeat(900) + "End.");
  it("inflates what zlib packs, at every level and strategy", () => {
    for (const data of [new Uint8Array(0), bytes("a"), prose, noise, new Uint8Array(100_000)]) for (const o of [{ level: 0 }, { level: 1 }, { level: 9 }, { strategy: constants.Z_FIXED }, { strategy: constants.Z_HUFFMAN_ONLY }]) {
      expect(Buffer.compare(run("FlateDecode", new Uint8Array(deflateSync(data, o))), data)).toBe(0);
      const out = new Out(1e6, 0); inflate(new Uint8Array(deflateRawSync(data, o)), 0, out); expect(Buffer.compare(out.done(), data)).toBe(0);
    }
  });
  it("keeps what comes before damage", () => {
    const back = new Out(100, 0); inflate(new Uint8Array([0b00000011, 0b00000010, 0]), 0, back); expect(back.n).toBe(0); // "repeat 3 bytes from 1 back" before there are any
    const z = new Uint8Array(deflateSync(prose)), half = run("FlateDecode", z.subarray(0, z.length >> 1));
    expect(half.length).toBeGreaterThan(1_000); expect(Buffer.compare(half, prose.subarray(0, half.length))).toBe(0);
  });
  it("stops at the size limits", () => {
    const bomb = new Uint8Array(deflateSync(new Uint8Array(5_000_000)));
    expect(run("FlateDecode", bomb, undefined, { maxStreamBytes: 10_000 }).length).toBe(10_000);
    const b = new PdfBudget({ maxTotalBytes: 12_000, maxStreamBytes: 10_000 }), d: PdfDict = new Map([["Filter", new PdfName("FlateDecode")]]);
    expect(decodeStream(d, bomb, id, b).length).toBe(10_000); expect(decodeStream(d, bomb, id, b).length).toBe(2_000);
    expect(() => decodeStream(d, bomb, id, b)).toThrow(/unpack to more than/);
  });
  it("is not kept busy by blocks that only build code tables", () => {
    // one block: literals 0–14 with code lengths 1–15, end-of-block with length 15, and then only end-of-block; all with 5-bit length codes
    const order = [16, 17, 18, 0, 8, 7, 9, 6, 10, 5, 11, 4, 12, 3, 13, 2, 14, 1, 15], used = [...Array(16).keys(), 18], code = new Map(used.map((v, i) => [v, i]));
    const lsb = (v: number, n: number) => Array.from({ length: n }, (_, i) => (v >> i) & 1), msb = (v: number, n: number) => lsb(v, n).reverse(), sym = (v: number) => msb(code.get(v)!, 5);
    const block = [0, ...lsb(2, 2), ...lsb(0, 5), ...lsb(0, 5), ...lsb(15, 4), ...order.flatMap((v) => lsb(code.has(v) ? 5 : 0, 3)), ...Array.from({ length: 15 }, (_, i) => sym(i + 1)).flat(), ...sym(18), ...lsb(127, 7), ...sym(18), ...lsb(92, 7), ...sym(15), ...sym(0), ...msb(0x7fff, 15)];
    const bits = Array.from({ length: 8 }, () => block).flat(), unit = Uint8Array.from({ length: bits.length / 8 }, (_, i) => parseInt(bits.slice(i * 8, i * 8 + 8).reverse().join(""), 2)), data = new Uint8Array(unit.length * 25_000);
    for (let i = 0; i < 25_000; i++) data.set(unit, i * unit.length);
    const one = new Out(100, 0); inflate(new Uint8Array([...unit, 1, 1, 0, 254, 255, 65]), 0, one); expect([...one.done()]).toEqual([65]); // the blocks are valid: a stored "A" after them is reached
    const t = performance.now(), out = new Out(1e6, 0); inflate(data, 0, out); expect(out.n).toBe(0); expect(performance.now() - t).toBeLessThan(2_500);
  });
  it("decodes LZW: the example of the standard, and a long text that fills the code table", () => {
    expect([...run("LZWDecode", hex("800B6050220C0C8501"))]).toEqual([45, 45, 45, 45, 45, 65, 45, 45, 45, 66]);
    for (const early of [1, 0]) {
      const data = noise.subarray(0, 9_000), codes: [number, number][] = [[256, 9]]; let dict = new Map<string, number>(), next = 258, width = 9, w = "";
      const reset = () => { dict = new Map(); for (let i = 0; i < 256; i++) dict.set(String.fromCharCode(i), i); next = 258; width = 9; }; reset();
      for (const c of data) {
        const k = w + String.fromCharCode(c); if (dict.has(k)) { w = k; continue; }
        codes.push([dict.get(w)!, width]); dict.set(k, next++); if (next + early > 1 << width) width++; w = String.fromCharCode(c);
        if (next === 4_094) { codes.push([dict.get(w)!, width], [256, width]); reset(); w = ""; }
      }
      if (w) codes.push([dict.get(w)!, width]); codes.push([257, width]);
      const bits = codes.map(([c, n]) => c.toString(2).padStart(n, "0")).join(""), packed = Uint8Array.from(bits.match(/.{1,8}/g)!, (b) => parseInt(b.padEnd(8, "0"), 2));
      expect(Buffer.compare(run("LZWDecode", packed, new Map([["EarlyChange", early]])), data)).toBe(0);
    }
  });
  it("decodes ASCII85, ASCIIHex, run lengths and a chain of filters", () => {
    expect(Buffer.from(run("ASCII85Decode", bytes("87cURD_*#4DfTZ)~>"))).toString()).toBe("Hello, World"); // value from Python's base64.a85encode
    expect([...run("ASCII85Decode", bytes("z!!~>"))]).toEqual([0, 0, 0, 0, 0]);
    expect(Buffer.from(run("ASCIIHexDecode", bytes("48 65 6C6c 6F 2>"))).toString()).toBe("Hello ");
    expect(Buffer.from(run("RunLengthDecode", new Uint8Array([2, 97, 98, 99, 254, 120, 128, 1]))).toString()).toBe("abcxxx");
    const d: PdfDict = new Map([["Filter", [new PdfName("AHx"), new PdfName("Fl")]]]);
    expect(Buffer.compare(decodeStream(d, bytes(toHex(new Uint8Array(deflateSync(prose))) + ">"), id, new PdfBudget()), prose)).toBe(0);
    expect(() => run("DCTDecode", noise)).toThrow(/not read/);
  });
  it("undoes every PNG row filter and the TIFF one", () => {
    const rows = [[10, 20, 30, 40], [11, 22, 33, 44], [200, 100, 50, 25], [1, 2, 3, 4], [9, 8, 7, 250]], paeth = (a: number, b: number, c: number) => { const p = a + b - c, [x, y, z] = [Math.abs(p - a), Math.abs(p - b), Math.abs(p - c)]; return x! <= y! && x! <= z! ? a : y! <= z! ? b : c; };
    const coded = rows.flatMap((r, t) => [t, ...r.map((v, i) => { const a = i ? r[i - 1]! : 0, b = t ? rows[t - 1]![i]! : 0, c = t && i ? rows[t - 1]![i - 1]! : 0; return (v - [0, a, b, (a + b) >> 1, paeth(a, b, c)][t]!) & 255; })]);
    expect([...unpredict(new Uint8Array(coded), new Map([["Predictor", 15], ["Columns", 4]]))]).toEqual(rows.flat());
    expect([...unpredict(new Uint8Array([1, 2, 3, 250, 10, 10]), new Map([["Predictor", 2], ["Columns", 3]]))]).toEqual([1, 3, 6, 250, 4, 14]);
    expect(() => unpredict(new Uint8Array(4), new Map([["Predictor", 15], ["Columns", -1]]))).toThrow(/predictor/);
  });
});

describe("decryption primitives", () => {
  it("matches the published vectors", () => {
    const zero = new Uint8Array(16), plain = hex("00112233445566778899aabbccddeeff"); // FIPS-197, appendix C
    for (const [k, c] of [["000102030405060708090a0b0c0d0e0f", "69c4e0d86a7b0430d8cdb78070b4c55a"], ["000102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f", "8ea2b7ca516745bfeafc49904b496089"]]) {
      expect(toHex(aesCbc(hex(k!), zero, plain, true))).toBe(c); expect(toHex(aesCbc(hex(k!), zero, hex(c!), false))).toBe(toHex(plain));
    }
    expect(toHex(rc4(bytes("Key"), bytes("Plaintext")))).toBe("bbf316e8d940af0ad3");
  });
});

describe("syntax", () => {
  it("reads strings, names and numbers with their escapes", () => {
    const v = (s: string) => new Lexer(bytes(s)).value(), str = (s: string) => Buffer.from((v(s) as PdfString).bytes).toString("latin1");
    expect(str("(a\\(b\\)(c)\\n\\101\\7x\\\nend)")).toBe("a(b)(c)\nA\x07xend"); expect(str("<48 65 6>")).toBe("He`");
    expect((v("/A#20B") as PdfName).name).toBe("A B"); expect([v("-1.5"), v("+3"), v(".25"), v("12-34")]).toEqual([-1.5, 3, 0.25, 12]);
    expect(v("[1 0 R 2 (x)]")).toEqual([{ num: 1, gen: 0 }, 2, new PdfString(bytes("x"))]);
    expect([...(v("<</A 1/B<</C[1 2]>>>>") as PdfDict).keys()]).toEqual(["A", "B"]);
    expect(() => v("[".repeat(500))).toThrow(/nested/);
  });
  it("reads document strings in three encodings", () => {
    expect(textString(hex("FEFF00480069D83DDE00"))).toBe("Hi😀"); expect(textString(hex("EFBBBFC3A9"))).toBe("é"); expect(textString(hex("8541A0"))).toBe("–A€");
  });
});

describe("fonts", () => {
  it("knows glyph names", () => {
    const names = { eacute: "é", Scaron: "Š", ccedilla: "ç", Aring: "Å", ohungarumlaut: "ő", fi: "fi", f_f_i: "ffi", uni20AC: "€", uni00410042: "AB", u1F600: "😀", "a.sc": "a", "one.oldstyle": "1", afii10017: "А", afii10023: "Ё", afii10049: "Я", afii10097: "я", omega: "ω", g123: "", uD800: "", aacuteacute: "" };
    for (const [n, t] of Object.entries(names)) expect(glyphText(n), n).toBe(t);
  });
  it("reads character maps: single codes, ranges, lists, surrogates, and refuses endless ones", () => {
    const m = parseCMap(bytes("1 begincodespacerange <0000> <FFFF> endcodespacerange 2 beginbfchar <0001> <0041> <0002> <D83DDE00> endbfchar 2 beginbfrange <0010> <0012> <0061> <0020> <0021> [<0078> <00660069>] endbfrange"), new PdfBudget());
    expect([...m.text]).toEqual([[1, "A"], [2, "😀"], [16, "a"], [17, "b"], [18, "c"], [32, "x"], [33, "fi"]]); expect(m.ranges).toEqual([{ bytes: 2, lo: 0, hi: 65535 }]);
    expect(() => parseCMap(bytes("1 beginbfrange " + "<0000> <FFFF> <0041> ".repeat(100) + "endbfrange"), new PdfBudget())).toThrow(/entries/);
  });
  const cmap = "1 begincodespacerange <0000> <FFFF> endcodespacerange 1 beginbfrange <0001> <001A> <0061> endbfrange";
  const wide = (toUnicode: boolean) => ({ font: `<</Type/Font/Subtype/Type0/BaseFont/ABCDEF+Odd/Encoding/Identity-H/DescendantFonts[6 0 R]${toUnicode ? "/ToUnicode 7 0 R" : ""}>>`, extra: ["<</Type/Font/Subtype/CIDFontType2/BaseFont/Odd/DW 500/W[1[600 600] 3 5 700]>>", { dict: "", data: cmap }] as Obj[] });
  it("reads two-byte fonts through their character map, with their widths", async () => {
    // a, b are 600 wide and c is 700, so at size 10 the next word starts 19 + 1 and 19 + 5 points on
    expect(await text(build(simple("BT /F 10 Tf 20 300 Td <000100020003> Tj 20 0 Td <0004> Tj 24 0 Td <0005> Tj ET", wide(true))))).toBe("abcd e");
  });
  it("admits when a font gives no way to tell its letters", async () => {
    const r = await extractPdf(build(simple("BT /F 10 Tf 20 300 Td <000100020003> Tj ET", wide(false))));
    expect(r.status).toBe("unreadable"); expect(r.notes.join()).toMatch(/3 characters of 3 could not be turned into text \(the font Odd has no character map\)/);
  });
  it("applies named differences and Mac encoding", async () => {
    expect(await text(build(simple(say("AB\\001"), { font: "<</Type/Font/Subtype/Type1/BaseFont/X/Encoding<</Differences[65/eacute/ffi 1/uni0416]>>>>" })))).toBe("éffiЖ");
    expect(await text(build(simple(say("\\216t\\216"), { font: "<</Type/Font/Subtype/TrueType/BaseFont/X/Encoding/MacRomanEncoding>>" })))).toBe("été");
  });
});

describe("content streams", () => {
  it("puts spaces where the gaps are and nowhere else", async () => {
    expect(await text(build(simple("BT /F 10 Tf 20 300 Td [(Hel)20(lo)-300(wor)-20(ld)] TJ ET")))).toBe("Hello world");
  });
  it("follows line operators, leading, rise and both quote operators", async () => {
    const r = await extractPdf(build(simple("BT /F 10 Tf 12 TL 20 300 Td (One.) Tj T* (Two.) Tj (Three.) ' 0 0 (Four.) \" 0 -12 TD (Five) Tj 4 Ts /F 6 Tf (6) Tj ET " + say("Far below, one wide line sets the edge of the column.", 100))));
    expect(r.blocks.map((b) => (b as { text: string }).text)).toEqual(["One.", "Two.", "Three.", "Four.", "Five6", "Far below, one wide line sets the edge of the column."]);
  });
  it("draws forms where they are placed, and survives a form that draws itself", async () => {
    const r = await extractPdf(build(simple(`${say("Before", 300)} q 1 0 0 1 0 -60 cm /X Do Q ${say("After", 200)}`, { resources: "/XObject<</X 6 0 R>>", extra: [{ dict: "/Type/XObject/Subtype/Form/BBox[0 0 400 400]/Matrix[1 0 0 1 0 0]/Resources<</Font<</F 5 0 R>>/XObject<</X 6 0 R>>>>", data: `${say("Inside", 300)}/X Do` }] })));
    expect(allText(r).split(/\s+/).slice(0, 3)).toEqual(["Before", "Inside", "After"]);
  });
  it("stops a form that multiplies itself", async () => {
    const t = performance.now(), many = "/X Do ".repeat(50);
    const r = await extractPdf(build(simple(`${say("Start")}${many}`, { resources: "/XObject<</X 6 0 R>>", extra: [{ dict: "/Subtype/Form/Resources<</XObject<</X 6 0 R>>>>", data: many }] })), { limits: { maxOps: 200_000 } });
    expect(r.notes.join()).toMatch(/draws more than 200,000 things/); expect(performance.now() - t).toBeLessThan(5_000);
  });
  it("reads a page turned on its side, and text set at an angle", async () => {
    // stored for a page shown with a quarter turn: it reads upwards in page space
    expect(await text(build(simple("BT /F 10 Tf 0 1 -1 0 100 50 Tm (Turned page) Tj ET BT /F 10 Tf 0 1 -1 0 112 50 Tm (Second line) Tj ET", { page: "/Rotate 90" })))).toBe("Turned page\nSecond line");
    expect(await text(build(simple(`BT /F 10 Tf 0 1 -1 0 30 50 Tm (In the margin) Tj ET ${say("Main text")}`)))).toBe("Main text\nIn the margin");
  });
  it("uses the replacement text of marked content once", async () => {
    expect(await text(build(simple("BT /F 10 Tf 20 300 Td /Span<</ActualText(difficult)>>BDC (di) Tj (?) Tj (cult) Tj EMC ( word) Tj ET")))).toBe("difficult word");
  });
  it("steps over inline pictures whose bytes look like operators", async () => {
    const r = await extractPdf(build(simple(`${say("Top", 300)}BI /W 4 /H 4 /BPC 8 ID \x01 EI \x02\x03(no) Tj\x00 EI\n${say("Bottom", 280)}`)));
    expect(allText(r)).toBe("Top\nBottom"); expect(r.images).toBe(1);
  });
  it("reports hidden text and leaves out text beyond the page", async () => {
    const r = await extractPdf(build(simple(`${say("Shown")}BT /F 10 Tf 3 Tr 20 280 Td (Unseen) Tj ET BT /F 10 Tf 0 Tr 5000 280 Td (Far away) Tj ET`)));
    expect(allText(r)).toBe("Shown\nUnseen"); expect(r.notes.join()).toMatch(/1 piece of its text is invisible/); expect(r.notes.join()).toMatch(/1 piece of text outside the visible page was left out/);
  });
  it("joins hyphenated words, and sentences over a page break", async () => {
    const long = "BT /F 10 Tf 20 300 Td (The service must keep every deliv-) Tj 0 -12 Td (ery note for as long as the law asks and) Tj ET", o = simple(long);
    o[1] = "<</Type/Pages/Kids[3 0 R 6 0 R]/Count 2>>"; o.push("<</Type/Page/Parent 2 0 R/MediaBox[0 0 400 400]/Contents 7 0 R/Resources<</Font<</F 5 0 R>>>>>>", { dict: "", data: say("not one day longer.") });
    const r = await extractPdf(build(o));
    expect(r.blocks).toEqual([{ kind: "para", page: 1, text: "The service must keep every delivery note for as long as the law asks and not one day longer." }]);
  });
});

describe("limits and hostile files", () => {
  it("caps pages, and says how many there are", async () => {
    const o = simple(say("Page")); o[1] = `<</Type/Pages/Kids[${Array.from({ length: 30 }, (_, i) => `${i + 6} 0 R`).join(" ")}]/Count 30>>`;
    for (let i = 0; i < 30; i++) o.push("<</Type/Page/Parent 2 0 R/MediaBox[0 0 400 400]/Contents 4 0 R/Resources<</Font<</F 5 0 R>>>>>>");
    const r = await extractPdf(build(o), { limits: { maxPages: 10 } });
    expect(r.read).toBe(10); expect(r.notes.join()).toMatch(/first 10 of 30 pages/);
  });
  it("caps objects", async () => {
    const r = await extractPdf(build(simple(say("Page"), { extra: Array.from({ length: 50 }, () => "null") })), { limits: { maxObjects: 20 } });
    expect(allText(r)).toBe("Page"); expect(r.notes.join()).toMatch(/first 20 objects/);
  });
  it("stops when all streams together are too large and keeps the pages before", async () => {
    const o = simple({ dict: "/Filter/FlateDecode", data: new Uint8Array(deflateSync(bytes(say("First page") + " ".repeat(50_000)))) });
    o[1] = "<</Type/Pages/Kids[3 0 R 6 0 R 7 0 R]/Count 3>>"; for (let i = 0; i < 2; i++) o.push("<</Type/Page/Parent 2 0 R/MediaBox[0 0 400 400]/Contents 4 0 R/Resources<</Font<</F 5 0 R>>>>>>");
    const r = await extractPdf(build(o), { limits: { maxTotalBytes: 50_100 } });
    expect(allText(r)).toMatch(/^First page/); expect(r.notes.join()).toMatch(/reading stopped after page \d of 3/);
  });
  it("ends a page tree that loops, and references that chase each other", async () => {
    const o = simple(say("Once")); o[1] = "<</Type/Pages/Kids[2 0 R 3 0 R 2 0 R 3 0 R]/Count 4>>"; const r = await extractPdf(build(o)); expect(allText(r)).toBe("Once"); expect(r.read).toBe(1);
    const p = simple(say("x"), { extra: ["7 0 R", "6 0 R"] }); p[1] = "<</Type/Pages/Kids 6 0 R/Count 1>>";
    expect((await extractPdf(build(p))).status).not.toBe("locked");
  });
  it("gives up on overlapping objects instead of parsing them for hours", async () => {
    // 20,000 objects whose unclosed strings each run to the end of the file
    const t = performance.now(), b = bytes(`%PDF-1.4\n${Array.from({ length: 20_000 }, (_, i) => `${i + 1} 0 obj(${"x".repeat(50)}`).join("\n")}`);
    const r = await extractPdf(b); expect(r.status).toBe("unreadable"); expect(performance.now() - t).toBeLessThan(20_000);
  }, 30_000);
  it("stays quick on pages built to be slow to lay out", async () => {
    const at = (x: number, y: number) => `1 0 0 1 ${x.toFixed(1)} ${y.toFixed(1)} Tm (ab) Tj `, grid = (n: number, f: (i: number) => [number, number]) => `BT /F 1 Tf ${Array.from({ length: n }, (_, i) => at(...f(i))).join("")}ET`;
    for (const c of [grid(60_000, (i) => [(i % 100) * 3.9, 399 - Math.floor(i / 100) * 0.66]), grid(60_000, (i) => [(i % 3_000) / 7.6, 399 - Math.floor(i / 3_000) * 9]), grid(60_000, (i) => [(i * 37) % 390, 399 - (i * 0.0066)]), grid(30_000, (i) => [i ? 200 : 10, 399 - i * 0.0133])]) {
      const t = performance.now(); expect((await extractPdf(build(simple(c)))).status).toBe("text"); expect(performance.now() - t).toBeLessThan(8_000);
    }
    // one endless sentence over 400 pages: joined lines must not be copied again and again
    const o = simple("BT /F 10 Tf 12 TL 20 390 Td " + "(words without any end to them and still more of the same words) ' ".repeat(30) + "ET"); o[1] = `<</Type/Pages/Kids[${Array.from({ length: 400 }, (_, i) => `${i + 6} 0 R`).join(" ")}]/Count 400>>`;
    for (let i = 0; i < 400; i++) o.push("<</Type/Page/Parent 2 0 R/MediaBox[0 0 400 400]/Contents 4 0 R/Resources<</Font<</F 5 0 R>>>>>>");
    const t = performance.now(), r = await extractPdf(build(o)); expect(performance.now() - t).toBeLessThan(8_000); expect(Math.max(...r.blocks.map((b) => (b.kind === "para" ? b.text.length : 0)))).toBeLessThan(9_000);
  }, 60_000);
  it("can be cancelled in the middle", async () => {
    const o = simple(say("Busy") + "q Q ".repeat(2_000_000)), c = new AbortController(); setTimeout(() => c.abort(), 30);
    await expect(extractPdf(build(o), { signal: c.signal })).rejects.toThrow(/abort/i);
  });
  it("never throws and never hangs on truncated or altered files", async () => {
    let seed = 42; const rnd = (n: number) => (seed = (Math.imul(seed, 1103515245) + 12345) & 0x7fffffff) % n;
    for (const name of ["spec.pdf", "columns.pdf", "encrypted-rc4-40.pdf", "encrypted-aes-128.pdf", "scan.pdf"]) {
      const whole = file(name);
      for (let i = 0; i < 100; i++) {
        const b = i % 4 === 0 ? whole.slice(0, rnd(whole.length)) : whole.slice();
        if (i % 4) for (let k = 0; k < 1 + rnd(12); k++) b[rnd(b.length)] = rnd(256);
        const t = performance.now(), r = await extractPdf(b);
        expect(performance.now() - t, `${name} #${i}`).toBeLessThan(3_000); expect(["text", "pictures", "locked", "unreadable"]).toContain(r.status);
        if (r.status !== "text") expect(r.notes.length, `${name} #${i}`).toBeGreaterThan(0);
      }
    }
  }, 60_000);
  it("names what is not a PDF or too large", async () => {
    expect((await extractPdf(bytes("hello"))).notes[0]).toMatch(/does not start like a PDF/);
    expect((await extractPdf(new Uint8Array(0))).status).toBe("unreadable");
    expect((await extractPdf(file("spec.pdf"), { limits: { maxBytes: 1_000 } })).notes[0]).toMatch(/larger than/);
  });
  it("writes page numbers as ranges", () => { expect(pageRanges([1, 2, 3, 7, 9, 10])).toBe("1–3, 7, 9–10"); });
});
