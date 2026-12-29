/** What real PDFs (TeX papers, journal pages, government forms) showed the reader got wrong, each rebuilt here as a small file. */
import { describe, expect, it } from "vitest";
import { cffEncoding, type1Encoding } from "../src/analyze/pdf/fontfile";
import { glyphText } from "../src/analyze/pdf/encodings";
import { extractPdf, type PdfText } from "../src/analyze/pdf/index";

const bytes = (s: string) => Uint8Array.from(s, (c) => c.charCodeAt(0) & 255);
const allText = (r: PdfText) => r.blocks.map((b) => (b.kind === "table" ? b.rows.flat().join(" ") : b.text)).join("\n");
const flat = (r: PdfText) => allText(r).replace(/\s+/g, " ");
type Obj = string | { dict: string; data: string };
const HELVETICA = "<</Type/Font/Subtype/Type1/BaseFont/Helvetica/Encoding/WinAnsiEncoding>>";
/** Objects 1 catalogue, 2 page tree, 3 page, 4 content, 5 font; `extra` starts at 6. */
function pdf(content: string, o: { font?: string; page?: string; catalog?: string; extra?: Obj[] } = {}): Uint8Array {
  const objs: Obj[] = [`<</Type/Catalog/Pages 2 0 R${o.catalog ?? ""}>>`, "<</Type/Pages/Kids[3 0 R]/Count 1>>", `<</Type/Page/Parent 2 0 R/MediaBox[0 0 600 800]/Contents 4 0 R/Resources<</Font<</F 5 0 R>>>>${o.page ?? ""}>>`, { dict: "", data: content }, o.font ?? HELVETICA, ...(o.extra ?? [])];
  let s = "%PDF-1.4\n"; const at: number[] = [];
  objs.forEach((x, i) => { at.push(s.length); s += `${i + 1} 0 obj\n${typeof x === "string" ? x : `<</Length ${x.data.length}${x.dict}>>\nstream\n${x.data}\nendstream`}\nendobj\n`; });
  const x = s.length;
  return bytes(`${s}xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${at.map((a) => `${String(a).padStart(10, "0")} 00000 n \n`).join("")}trailer\n<</Size ${objs.length + 1}/Root 1 0 R>>\nstartxref\n${x}\n%%EOF`);
}
const put = (x: number, y: number, t: string, size = 8) => `BT /F ${size} Tf ${x} ${y} Td (${t}) Tj ET\n`;

describe("columns", () => {
  it("cuts a reference list at the column, not at its hanging indent", async () => {
    // the second and later lines of an entry start further in, so most lines of the right column do not start at its edge
    const LINES = ["first", "second", "third", "fourth", "fifth"], entry = (side: string, n: number, k: number) => LINES.map((w) => `${side}${n} ${w} line of an entry in the list of references`)[k]!;
    let c = ""; const want: string[] = [];
    for (const [side, x] of [["a", 40], ["b", 320]] as const) for (let n = 0; n < 6; n++) for (let k = 0; k < 5; k++) { c += put(x + (k ? 16 : 0), 760 - (n * 5 + k) * 11, entry(side, n, k)); want.push(entry(side, n, k)); }
    expect(flat(await extractPdf(pdf(c)))).toBe(want.join(" "));
  });
  it("keeps the labels of a figure above a column out of the other column's sentences", async () => {
    const left = Array.from({ length: 30 }, (_, i) => `left ${i} goes on over the whole width of its own column`), right = Array.from({ length: 14 }, (_, i) => `right ${i} goes on over the whole width of its own column`);
    const labels = Array.from({ length: 16 }, (_, i) => ["Start", "Loop", "Exit"].map((t, k) => put(330 + k * 80, 760 - i * 11, `${t}${i}`, 5)).join("")).join("");
    const t = flat(await extractPdf(pdf(left.map((l, i) => put(40, 760 - i * 11, l)).join("") + labels + right.map((l, i) => put(320, 760 - (i + 16) * 11, l)).join(""))));
    expect(t.startsWith(left.join(" "))).toBe(true); expect(t.endsWith(right.join(" "))).toBe(true); expect(t).toContain("Start0 Loop0 Exit0");
  });
  it("still reads a table of short cells row by row", async () => {
    const rows = Array.from({ length: 8 }, (_, i) => [`Part ${i}`, `${i} kg`, `${i * 2} EUR`]);
    const r = await extractPdf(pdf(rows.map((row, i) => row.map((c, k) => put(40 + k * 180, 760 - i * 12, c)).join("")).join("")));
    expect(r.blocks).toEqual([{ kind: "table", rows, page: 1 }]);
    // a few long cells among short ones do not make a column of running text
    const long = Array.from({ length: 14 }, (_, i) => [`Requirement number ${i + 10} of all those listed here`, "x".repeat(i === 0 ? 44 : i < 4 ? 23 : 13)]);
    expect((await extractPdf(pdf(long.map((row, i) => row.map((c, k) => put(40 + k * 200, 760 - i * 12, c)).join("")).join("")))).blocks).toEqual([{ kind: "table", rows: long, page: 1 }]);
  });
});

/** A font program as TeX embeds it: readable text up to `eexec`. */
const TYPE1 = "%!PS-AdobeFont-1.1: CMSY10 1.0\n/FontName /CMSY10 def\n/Encoding 256 array\n0 1 255 {1 index exch /.notdef put} for\ndup 0 /minus put\ndup 50 /element put\ndup 102 /braceleft put\ndup 103 /braceright put\nreadonly def\ncurrentdict end\ncurrentfile eexec\n\x01\x02dup 51 /three put";
const embedded = (file: string, enc = "") => `<</Type/Font/Subtype/Type1/BaseFont/ABCDEF+CMSY10${enc}/FontDescriptor<</Type/FontDescriptor/FontName/ABCDEF+CMSY10/Flags 4/${file} 6 0 R>>/FirstChar 0/LastChar 127/Widths[${"600 ".repeat(128)}]>>`;

/** The smallest CFF font with an encoding of its own: glyph 1 is "A" (standard string 34), glyph 2 is "element" (the font's first own string). */
function cff(format: 0 | 1 = 0): number[] {
  const idx = (items: number[][]) => { const out = [items.length >> 8, items.length & 255]; if (!items.length) return out; out.push(1); let at = 1; for (const x of [[], ...items]) { at += x.length; out.push(at); } return [...out, ...items.flat()]; }, str = (s: string) => [...s].map((c) => c.charCodeAt(0));
  const num = (n: number) => [28, n >> 8, n & 255], name = idx([str("X")]), strings = idx([str("element")]), dict = (a: number, b: number, c: number) => idx([[...num(a), 15, ...num(b), 16, ...num(c), 17]]);
  const start = 4 + name.length + dict(0, 0, 0).length + strings.length + 2, charset = [0, 0, 34, 391 >> 8, 391 & 255], encoding = format ? [1, 1, 65, 1] : [0, 2, 65, 50];
  return [1, 0, 4, 1, ...name, ...dict(start, start + charset.length, start + charset.length + encoding.length), ...strings, 0, 0, ...charset, ...encoding, ...idx([[14], [14], [14]])];
}

describe("the encoding inside an embedded font", () => {
  it("reads TeX's mathematics fonts by their own glyph names", async () => {
    const r = await extractPdf(pdf("BT /F 10 Tf 40 700 Td (f\\0002g) Tj ET", { font: embedded("FontFile"), extra: [{ dict: "/Length1 400", data: TYPE1 }] }));
    expect(allText(r)).toBe("{−∈}"); expect(r.notes).toEqual([]);
  });
  it("lets the PDF's own encoding win over the font's", async () => {
    const say = async (enc: string) => allText(await extractPdf(pdf("BT /F 10 Tf 40 700 Td (f2g) Tj ET", { font: embedded("FontFile", enc), extra: [{ dict: "", data: TYPE1 }] })));
    expect(await say("/Encoding/WinAnsiEncoding")).toBe("f2g"); expect(await say("/Encoding<</Differences[50/two]>>")).toBe("{2}");
  });
  it("does not pass a code the font does not draw off as a letter", async () => {
    const r = await extractPdf(pdf("BT /F 10 Tf 40 700 Td (fzg) Tj ET", { font: embedded("FontFile"), extra: [{ dict: "", data: TYPE1 }] }));
    expect(allText(r)).toBe("{}"); expect(r.notes.join()).toMatch(/1 character of 3 could not be turned into text/);
  });
  it("reads a compact (CFF) font the same way, in both forms", async () => {
    const far = cff(1); far[far.lastIndexOf(65)] = 255; expect([...cffEncoding(Uint8Array.from(far))!]).toEqual([[255, "A"]]); // a range that runs past the last code
    for (const f of [0, 1] as const) {
      const map = cffEncoding(Uint8Array.from(cff(f)))!; expect([...map]).toEqual(f ? [[65, "A"], [66, "element"]] : [[65, "A"], [50, "element"]]);
      const r = await extractPdf(pdf(`BT /F 10 Tf 40 700 Td (A${f ? "B" : "2"}) Tj ET`, { font: embedded("FontFile3"), extra: [{ dict: "/Subtype/Type1C", data: String.fromCharCode(...cff(f)) }] }));
      expect(allText(r)).toBe("A∈");
    }
  });
  it("leaves the usual reading alone where the names are only numbers, or the font is a standard one", async () => {
    const numbered = TYPE1.replace("dup 50 /element put", "dup 65 /G41 put\ndup 66 /c66 put");
    expect(allText(await extractPdf(pdf("BT /F 10 Tf 40 700 Td (AB) Tj ET", { font: embedded("FontFile"), extra: [{ dict: "", data: numbered }] })))).toBe("AB");
    expect([...type1Encoding(bytes(TYPE1.replace("dup 0 /minus", "dup 300 /minus")))!.keys()]).toEqual([50, 102, 103]); // not what the encrypted part happens to spell
    expect(type1Encoding(bytes("/Encoding StandardEncoding def\ndup 50 /element put"))).toBeNull(); expect(type1Encoding(bytes("no font"))).toBeNull();
  });
  it("knows large and mathematical glyphs, and stays silent on pieces of brackets", () => {
    expect(["parenleftbigg", "summationdisplay", "lessequal", "logicaland", "arrowdblright", "emptyset", "phi1"].map(glyphText)).toEqual(["(", "∑", "≤", "∧", "⇒", "∅", "ϕ"]);
    expect(glyphText("parenlefttp")).toBe("");
  });
  it("survives damaged font programs", () => {
    let seed = 7; const rnd = (n: number) => (seed = (Math.imul(seed, 1103515245) + 12345) & 0x7fffffff) % n, good = [Uint8Array.from(cff()), Uint8Array.from(cff(1)), bytes(TYPE1)];
    const t = performance.now();
    for (let i = 0; i < 1_500; i++) {
      const g = good[i % 3]!, b = i % 2 ? g.slice(0, rnd(g.length)) : g.slice(); if (!(i % 2)) for (let k = 0; k < 1 + rnd(6); k++) b[rnd(b.length)] = rnd(256);
      let map: Map<number, string> | null = null; try { map = i % 3 === 2 ? type1Encoding(b) : cffEncoding(b); } catch (e) { expect(e).toBeInstanceOf(Error); }
      for (const c of map?.keys() ?? []) expect(c).toBeLessThan(256);
    }
    expect(performance.now() - t).toBeLessThan(5_000);
  });
});

describe("a character map written with its bytes swapped", () => {
  const font = "<</Type/Font/Subtype/Type0/BaseFont/X/Encoding/Identity-H/DescendantFonts[<</Type/Font/Subtype/CIDFontType2/BaseFont/X/DW 600>>]/ToUnicode 6 0 R>>";
  const say = async (pairs: string[]) => allText(await extractPdf(pdf("BT /F 10 Tf 40 700 Td <00010002000300040005> Tj ET", { font, extra: [{ dict: "", data: `1 begincodespacerange <0000> <FFFF> endcodespacerange ${pairs.length} beginbfchar ${pairs.map((p, i) => `<000${i + 1}> <${p}>`).join(" ")} endbfchar` }] })));
  it("is read the right way round", async () => { expect(await say(["4300", "6F00", "6C00", "6F00", "7200"])).toBe("Color"); });
  it("is left alone when a single entry says otherwise", async () => { expect(await say(["4300", "6F00", "6C00", "6F00", "6587"])).toBe("䌀漀氀漀文"); });
});

describe("form fields", () => {
  const box = { dict: "/Type/XObject/Subtype/Form/BBox[0 0 200 20]/Resources<</Font<</F 5 0 R>>>>", data: "/Tx BMC BT /F 10 Tf 2 5 Td (Ada Lovelace) Tj ET EMC" };
  const widget = (rest: string, y = 700) => `<</Type/Annot/Subtype/Widget/Rect[100 ${y} 300 ${y + 20}]${rest}>>`;
  it("reads what was filled in, next to its label", async () => {
    const r = await extractPdf(pdf(put(40, 705, "Name:", 10) + put(40, 675, "City:", 10), { page: "/Annots[6 0 R 8 0 R]", extra: [widget("/FT/Tx/T(name)/V(Ada Lovelace)/AP<</N 7 0 R>>"), box, widget("/Parent 9 0 R", 670), "<</FT/Tx/T(city)/V(London)>>"] }));
    expect(flat(r)).toBe("Name: Ada Lovelace City: London"); // the second one has a value and no picture of it
  });
  it("says nothing of hidden fields, unticked boxes and passwords", async () => {
    const r = await extractPdf(pdf(put(40, 755, "Sign in", 10), { page: "/Annots[6 0 R 8 0 R 9 0 R]", extra: [widget("/F 2/FT/Tx/V(hidden)/AP<</N 7 0 R>>"), box, widget("/FT/Tx/Ff 8192/V(hunter2)", 650), widget("/FT/Btn/AS/Off/AP<</N<</Yes 7 0 R>>>>", 600)] }));
    expect(flat(r)).toBe("Sign in");
  });
  it("shows the state a box is in, and does not follow a form that draws itself", async () => {
    const loop = { dict: "/Type/XObject/Subtype/Form/BBox[0 0 200 20]/Resources<</Font<</F 5 0 R>>/XObject<</Me 7 0 R>>>>", data: "BT /F 10 Tf 2 5 Td (Agreed) Tj ET /Me Do" };
    const r = await extractPdf(pdf(put(40, 755, "Terms", 10), { page: "/Annots[6 0 R]", extra: [widget("/FT/Btn/AS/Yes/AP<</N<</Yes 7 0 R/Off 5 0 R>>>>"), loop] }));
    expect(flat(r)).toBe("Terms Agreed");
  });
});

it("never throws and never hangs on damaged forms and font programs", async () => {
  const look = { dict: "/Type/XObject/Subtype/Form/BBox[0 0 200 20]/Matrix[1 0 0 1 0 0]", data: "BT /F 10 Tf 2 5 Td (Ada) Tj ET" };
  const good = [pdf(put(40, 705, "Name:"), { page: "/Annots[6 0 R 8 0 R]", extra: ["<</Subtype/Widget/Rect[100 700 300 720]/FT/Tx/V(Ada)/AP<</N 7 0 R>>>>", look, "<</Subtype/Widget/Rect[100 600 300 620]/Parent 6 0 R>>"] }), pdf("BT /F 10 Tf 40 700 Td (A2) Tj ET", { font: embedded("FontFile3"), extra: [{ dict: "/Subtype/Type1C", data: String.fromCharCode(...cff()) }] })];
  let seed = 11; const rnd = (n: number) => (seed = (Math.imul(seed, 1103515245) + 12345) & 0x7fffffff) % n;
  for (let i = 0; i < 400; i++) {
    const b = good[i % 2]!.slice(); for (let k = 0; k < 1 + rnd(8); k++) b[rnd(b.length)] = i % 4 < 2 ? 48 + rnd(10) : rnd(256);
    const t = performance.now(), r = await extractPdf(i % 5 ? b : b.slice(0, rnd(b.length))); expect(performance.now() - t).toBeLessThan(3_000); if (r.status !== "text") expect(r.notes.length).toBeGreaterThan(0);
  }
}, 60_000);

it("explains a file whose only text is spaces", async () => {
  const r = await extractPdf(pdf(put(40, 700, "   ")));
  expect(r.blocks).toEqual([]); expect(r.notes).toEqual(["its pages hold no text"]);
});
