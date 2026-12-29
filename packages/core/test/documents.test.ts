/** Requirement documents: real files from office programs, what is picked out of them, secrets, and hostile input. */
import { readFileSync } from "node:fs";
import { zipSync, strToU8 } from "fflate";
import { describe, expect, it } from "vitest";
import { analyzeDocuments, documentKind, documentMarkdown, isDocumentFile, markdownBlocks, readDocument, requirementsOf, sentences, xmlEvents, type DocumentText } from "../src/analyze/documents";
import { analyzeSourceTree } from "../src/analyze/source";

const file = (name: string) => new Uint8Array(readFileSync(new URL(`./fixtures/documents/${name}`, import.meta.url)));
const input = (path: string, data: string | Uint8Array) => ({ path, data: typeof data === "string" ? strToU8(data) : data });
const read = async (path: string, data: string | Uint8Array) => (await readDocument(path, input(path, data).data))!;
const zip = (parts: Record<string, string>) => zipSync(Object.fromEntries(Object.entries(parts).map(([k, v]) => [k, strToU8(v)])));
const word = (body: string, more: Record<string, string> = {}) => zip({ "word/document.xml": `<w:document><w:body>${body}</w:body></w:document>`, ...more });
const texts = (d: DocumentText) => d.blocks.map((b) => (b.kind === "table" ? b.rows : b.text));

const BRIEF = [
  { kind: "heading", level: 1, text: "Booking desk" }, { kind: "para", text: "The desk takes room bookings by phone. The new site must let guests book without calling." },
  { kind: "heading", level: 2, text: "Bookings" }, { kind: "item", text: "Guests must be able to pick a room and two dates." }, { kind: "item", text: "The site shall refuse a date that is already taken." }, { kind: "item", text: "Staff should see new bookings within a minute." },
  { kind: "heading", level: 2, text: "Prices" }, { kind: "para", text: "As a guest, I want to see the full price before I pay so that there are no surprises." },
  { kind: "table", rows: [["Room", "Price", "Note"], ["Single", "80", "Must include breakfast"], ["Double", "120", "Sea view"]] }, { kind: "para", text: "Prices come from the price list through GET /api/prices." },
];

describe("reading office files", () => {
  it.each(["docx", "odt", "rtf", "pdf"])("reads the same brief from .%s, block for block", async (ext) => {
    const d = await read(`brief.${ext}`, file(`brief.${ext}`));
    expect(d.kind).toBe(ext as "docx"); expect(d.title).toBe("Booking desk brief");
    expect(d.blocks.map(({ page: _, ...b }) => b)).toEqual(BRIEF as never);
    expect(d.links.map((l) => l.url)).toEqual(["https://example.com/prices"]);
  });
  it("reads slides in order, with titles, points, tables and speaker notes", async () => {
    const d = await read("deck.pptx", file("deck.pptx"));
    expect(d.title).toBe("Kiosk plan"); expect(d.units).toBe(2);
    expect(d.blocks).toEqual([
      { kind: "heading", level: 1, text: "Self check-in", page: 1 }, { kind: "item", text: "The kiosk must read a passport in five seconds.", page: 1 }, { kind: "item", text: "The kiosk should speak three languages.", page: 1 },
      { kind: "para", text: "Speaker note: Ask the hotel about the third language.", page: 1 }, { kind: "heading", level: 1, text: "Costs", page: 2 }, { kind: "table", rows: [["Part", "Price"], ["Screen", "300"]], page: 2 }]);
  });
  it("reads sheets with shared text, dates and hidden sheets", async () => {
    const d = await read("rules.xlsx", file("rules.xlsx"));
    expect(d.blocks).toEqual([
      { kind: "heading", level: 1, text: "Rules", page: 1 }, { kind: "table", page: 1, rows: [["ID", "Rule", "From"], ["REQ-1", "Weekend rates must be shown first", "2027-03-01"], ["REQ-2", "Discounts should never stack", "2027-04-15"]] },
      { kind: "heading", level: 1, text: "Old", page: 2 }, { kind: "table", page: 2, rows: [["x", "1.5", "TRUE"]] }]);
    expect(d.notes.join()).toMatch(/hidden sheets are included: Old/);
  });
  it("says which charts, diagrams and endnotes it left out", async () => {
    const rel = (type: string) => `<Relationships><Relationship Id="r1" Type="x/${type}" Target="x.xml"/></Relationships>`;
    const deck = await read("a.pptx", zip({ "ppt/presentation.xml": '<p:presentation><p:sldId id="1" r:id="r1"/></p:presentation>', "ppt/_rels/presentation.xml.rels": '<Relationships><Relationship Id="r1" Type="x/slide" Target="slides/s.xml"/></Relationships>', "ppt/slides/s.xml": "<p:sld/>", "ppt/slides/_rels/s.xml.rels": rel("chart") }));
    expect(deck.notes).toEqual(["1 chart(s) or diagram(s) were not read"]);
    const doc = await read("a.docx", word("<w:p><w:r><w:t>Text</w:t><w:endnoteReference w:id=\"2\"/></w:r></w:p>", { "word/endnotes.xml": "<w:endnotes/>", "word/_rels/document.xml.rels": rel("diagramData") }));
    expect(doc.notes).toEqual(["its endnotes were not read", "its charts and diagrams were not read"]);
    expect((await read("a.docx", word("<w:p><w:r><w:t>Text</w:t></w:r></w:p>", { "word/endnotes.xml": "<w:endnotes/>" }))).notes).toEqual([]); // Word adds the empty part to every file
  });
  it("keeps the first rows of a long sheet and says so", async () => {
    const rows = Array.from({ length: 500 }, (_, i) => `<row><c r="A${i + 1}"><v>${i}</v></c></row>`).join("");
    const d = await read("a.xlsx", zip({ "xl/workbook.xml": '<workbook><sheets><sheet name="S" r:id="r1"/></sheets></workbook>', "xl/_rels/workbook.xml.rels": '<Relationships><Relationship Id="r1" Type="x/worksheet" Target="worksheets/s.xml"/></Relationships>', "xl/worksheets/s.xml": `<worksheet><sheetData>${rows}</sheetData></worksheet>` }));
    expect((d.blocks[1] as { rows: string[][] }).rows).toHaveLength(200); expect(d.notes.join()).toMatch(/first 200 rows of sheet “S”/);
  });
  it("Word: styles by inheritance, tracked changes, text boxes once, nested tables", async () => {
    const p = (t: string, style = "") => `<w:p>${style && `<w:pPr><w:pStyle w:val="${style}"/></w:pPr>`}<w:r><w:t>${t}</w:t></w:r></w:p>`;
    const d = await read("a.docx", word(
      p("Chapter", "Own") + `<w:p><w:r><w:t>Keep </w:t></w:r><w:del><w:r><w:delText>gone </w:delText></w:r></w:del><w:ins><w:r><w:t>new</w:t></w:r></w:ins></w:p>`
      + `<w:p><w:r><mc:AlternateContent><mc:Choice><w:txbxContent>${p("In a box")}</w:txbxContent></mc:Choice><mc:Fallback>${p("In a box")}</mc:Fallback></mc:AlternateContent></w:r><w:r><w:t>Around &amp; about</w:t></w:r></w:p>`
      + `<w:tbl><w:tr><w:tc>${p("A")}</w:tc><w:tc>${p("B")}<w:tbl><w:tr><w:tc>${p("1")}</w:tc><w:tc>${p("2")}</w:tc></w:tr></w:tbl></w:tc></w:tr></w:tbl>`,
      { "word/styles.xml": '<w:styles><w:style w:styleId="H2"><w:name w:val="heading 2"/></w:style><w:style w:styleId="Own"><w:name w:val="Own"/><w:basedOn w:val="H2"/></w:style></w:styles>' }));
    expect(d.blocks[0]).toEqual({ kind: "heading", level: 2, text: "Chapter" });
    expect(texts(d).slice(1)).toEqual(["Keep new", "In a box", "Around & about", [["A", "B 1, 2"]]]); expect(d.notes.join()).toMatch(/deleted text is left out/);
  });
  it("RTF: escapes, Unicode with fallback letters, code pages, skipped groups", async () => {
    const d = await read("a.rtf", String.raw`{\rtf1\ansi\ansicpg1250{\fonttbl{\f0 Arial;}}{\*\secret hidden}\uc1 caf\'e9 \u8364?5 \{ok\} \'9a\par{\pict 0102ffee}Next\emdash line\line two\par}`);
    expect(texts(d)).toEqual(["café €5 {ok} š", "Next—line two"]);
  });
  it("tells documents from archives and other files", () => {
    expect(documentKind("a.docx", file("brief.docx"))).toBe("docx"); expect(isDocumentFile("a.zip", file("brief.docx"))).toBe(false);
    expect(documentKind("noname", file("brief.pdf"))).toBe("pdf"); expect(documentKind("fake.pdf", strToU8("hello"))).toBeNull(); expect(isDocumentFile("a.rtf", file("brief.rtf"))).toBe(true);
  });
});

describe("what a rebuild needs", () => {
  it("writes Markdown that a cell or a link cannot break", () => {
    expect(documentMarkdown({ title: "T", unit: "page", blocks: [{ kind: "table", rows: [["a|b", "c"], ["d"]], page: 1 }, { kind: "item", marker: "a)", text: "x", page: 1 }], links: [{ url: "javascript:alert(1)", text: "bad" }, { url: "https://example.com/", text: "", page: 1 }] }, "t.pdf"))
      .toBe("# T\n\nText of t.pdf, extracted by OmniForge RE. Layout is reconstructed.\n\n<!-- page 1 -->\n\n| a\\|b | c |\n| --- | --- |\n| d |  |\n\n- a) x\n\n## Links in the document\n\n- https://example.com/: https://example.com/ (page 1)\n");
  });
  it("cuts sentences without breaking abbreviations, versions or endpoints", () => {
    expect(sentences("Use a tool, e.g. Make. Version 3.1 must stay! (Really?) GET /v1.0/x is fine. No. 5 is out.")).toEqual(["Use a tool, e.g. Make.", "Version 3.1 must stay!", "(Really?)", "GET /v1.0/x is fine.", "No. 5 is out."]);
  });
  it("tells requirements, stories and criteria apart, with number, strength and section", () => {
    const { sections, items } = requirementsOf(markdownBlocks([
      "# Shop", "Nice words about shops. Orders must be kept.", "## Cart", "- FR-1.2: The cart shall hold 50 items.", "- US-7 As a buyer, I want to save my cart so that I can come back.", "- Colours are free to choose.",
      "### Acceptance criteria", "- The cart is still there after a restart.", "- Given an empty cart, when I pay, then nothing happens.", "## Table", "| ID | Rule |", "| --- | --- |", "| R-9 | Prices should have two decimals |", "| - | nothing |", "```", "you must not read code", "```"].join("\n")));
    expect(items.map((i) => [i.type, i.strength, i.id ?? "", sections[i.section]!.heading, i.text])).toEqual([
      ["requirement", "must", "", "Shop", "Orders must be kept."], ["requirement", "must", "FR-1.2", "Cart", "The cart shall hold 50 items."], ["story", null, "US-7", "Cart", "As a buyer, I want to save my cart so that I can come back."],
      ["criterion", null, "", "Acceptance criteria", "The cart is still there after a restart."], ["criterion", null, "", "Acceptance criteria", "Given an empty cart, when I pay, then nothing happens."], ["requirement", "should", "R-9", "Table", "Rule: Prices should have two decimals"]]);
    expect(sections[sections[3]!.of]!.heading).toBe("Cart"); // criteria belong to the section they refine
  });
  it("turns a specification into evidence with pages, endpoints, inferred features and a searchable file", async () => {
    const a = await analyzeDocuments([input("docs/spec.pdf", file("spec.pdf"))]);
    expect(a.found).toEqual([{ path: "docs/spec.pdf", kind: "pdf", detail: "3 pages, 205 words, 9 requirements" }]);
    expect(a.evidence.every((e) => e.kind === "observed" && e.method === "pdf-text" && e.source === "docs/spec.pdf")).toBe(true);
    const say = a.evidence.map((e) => e.summary);
    expect(say).toContain("Requirement FR-2 (page 1, “2. Sign in”): The app shall lock an account after five wrong codes.");
    expect(say).toContain("Acceptance criterion (page 2, “2.1 Acceptance criteria”): The sixth attempt shows the office phone number.");
    expect(say).toContain("Table (page 2): Field, Type, Rule (3 rows)"); expect(say).toContain("Address mentioned (page 1): https://example.com/notes?lang=en");
    expect(a.endpoints.map((e) => [e.method, e.url, e.foundIn])).toEqual([["GET", "/v1/parcels/{id}", "docs/spec.pdf"], ["POST", "/v1/scans", "docs/spec.pdf"]]);
    for (const e of a.endpoints) expect(a.evidence.some((x) => x.id === e.evidence)).toBe(true);
    expect(a.features.map((f) => [f.name, f.provenance])).toEqual([["Sign in", "inferred"], ["Parcel service", "inferred"]]);
    expect(a.features[0]!.spec.outputs).toHaveLength(3); expect(a.features[0]!.spec.transitions).toHaveLength(2); expect(a.features[1]!.spec.dependencies).toEqual(["GET /v1/parcels/{id}", "POST /v1/scans"]);
    expect(a.files).toHaveLength(1);
    const f = a.files[0]!; expect([f.path, f.language, f.provenance, f.origin]).toEqual(["documents/docs/spec.md", "Markdown", "reconstructed", "docs/spec.pdf"]);
    expect(f.content).toMatch(/<!-- page 2 -->/); expect(f.content).toMatch(/\| id \| text \| 12 letters \|/); expect(f.content).toMatch(/- FR-1 The app must sign couriers in/);
  });
  it("does not collide with existing files or with a second document of the same name", async () => {
    const a = await analyzeDocuments([input("brief.docx", file("brief.docx")), input("brief.odt", file("brief.odt")), input("documents/brief.md", "taken")]);
    expect(a.files.map((f) => f.path)).toEqual(["documents/brief.docx.md", "documents/brief.odt.md"]);
  });
  it("takes a note as requirements only when it reads like one", async () => {
    const found = async (path: string, text: string) => (await analyzeDocuments([input(path, text)])).found.length;
    expect(await found("requirements.md", "The site must be fast.")).toBe(1); expect(await found("notes.txt", "It must work.\n\nIt should be blue.\n\nIt shall not crash.")).toBe(1);
    expect(await found("README.md", "You must install it. You should run it. It has to work.")).toBe(0); expect(await found("LICENSE.md", "You must keep this notice. It shall apply. You may not sue. FR-1 x must")).toBe(0);
    expect(await found("notes.md", "Bought milk.")).toBe(0);
    const a = await analyzeDocuments([input("requirements.md", "The site must be fast.")]); expect(a.files).toEqual([]); // it is a source file already
  });
  it("ignores vendored folders and explains old binary Office files", async () => {
    const a = await analyzeDocuments([input("node_modules/x/brief.docx", file("brief.docx")), input("old.doc", new Uint8Array([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1]))]);
    expect(a.found).toEqual([]); expect(a.notes).toEqual([expect.stringMatching(/^old\.doc: the old binary Office format is not read; save it as \.docx/)]);
  });
  it("reports a locked and a scanned PDF instead of an empty result", async () => {
    const a = await analyzeDocuments([input("locked.pdf", file("locked.pdf")), input("scan.pdf", file("scan.pdf"))]);
    expect(a.notes[0]).toMatch(/^locked\.pdf: it needs a password/); expect(a.notes[1]).toMatch(/^scan\.pdf: this PDF is pictures/); expect(a.found.map((f) => f.detail)).toEqual(["no text", "no text"]); expect(a.files).toEqual([]);
  });
  it("is reachable from the source module, next to the tree analysis", async () => {
    const m = await import("../src/analyze/source"); expect(m.analyzeDocuments).toBe(analyzeDocuments);
    const t = await analyzeSourceTree([input("brief.docx", file("brief.docx")), input("a.pdf", file("brief.pdf")), input("b.zip", file("brief.docx"))]);
    expect(t.binaries.map((b) => b.kind)).toEqual(["docx", "pdf", "zip"]);
  });
});

describe("secrets in documents", () => {
  const AWS = "AKIA" + "IOSFODNN7EXAMPLQ", PW = "Winter" + "2026x";
  it("keeps no value anywhere, whatever block it stands in", async () => {
    const p = (t: string) => `<w:p><w:r><w:t>${t}</w:t></w:r></w:p>`, cell = (t: string) => `<w:tc>${p(t)}</w:tc>`;
    const a = await analyzeDocuments([input("access.docx", word(p(`The job must use key ${AWS} every night.`) + p(`Admin password: ${PW}`) + p("The password: required, and the token is case-sensitive.") + p(`Fetch https://example.com/f?token=${PW}&amp;page=2 daily, https://example.com/s?sig=${PW}, or https://bob:${PW}@example.com/`)
      + `<w:tbl><w:tr>${cell("Item")}${cell("Value")}</w:tr><w:tr>${cell("API key")}${cell(PW)}</w:tr><w:tr>${cell("Rooms")}${cell("12")}</w:tr></w:tbl>`))]);
    const all = JSON.stringify(a);
    expect(all).not.toContain(AWS); expect(all).not.toContain(PW);
    expect(a.files[0]!.content).toContain("The password: required, and the token is case-sensitive."); expect(a.files[0]!.content).toMatch(/\| Rooms \| 12 \|/);
    expect(a.files[0]!.redacted!.length).toBeGreaterThanOrEqual(3); expect(a.findings.map((f) => f.title)).toEqual(["Secret-shaped value in access.docx"]);
    expect(a.evidence.some((e) => /The job must use key \[REDACTED/.test(e.summary))).toBe(true);
  });
});

describe("hostile documents", () => {
  it("expands no custom entities and needs no memory for depth", async () => {
    const d = await read("a.docx", zip({ "word/document.xml": `<!DOCTYPE x [<!ENTITY a "boom"><!ENTITY b "&a;&a;&a;">]><w:document><w:p><w:r><w:t>&b;&#65;&#x1F600;&#99999999;</w:t></w:r></w:p></w:document>` }));
    expect(texts(d)[0]).toContain("&b;A😀"); expect(JSON.stringify(d)).not.toContain("boom");
    const deep = "<w:p><w:tbl><w:tr><w:tc>".repeat(100_000); expect((await read("b.docx", word(`${deep}<w:r><w:t>x</w:t></w:r>`))).kind).toBe("docx");
  });
  it("reads tags with odd attributes and unfinished ends", () => {
    expect([...xmlEvents(`<a:b c:d="1" e='&lt;'/>t<!-- <x> --><![CDATA[<raw>]]><y`)]).toEqual([{ type: "open", name: "b", attrs: { d: "1", e: "<" } }, { type: "close", name: "b", attrs: { d: "1", e: "<" } }, { type: "text", text: "t" }, { type: "text", text: "<raw>" }]);
  });
  it("refuses a zip bomb and keeps the rest", async () => {
    const d = await read("a.docx", zip({ "word/document.xml": "<w:document>" + " ".repeat(20_000_000) })); // far beyond 1000:1
    expect(d.blocks).toEqual([]); expect(d.notes.join()).toMatch(/size limits.*could not be read|could not be read/);
  });
  it("cuts a document that is too long", async () => {
    const d = await read("a.docx", word("<w:p><w:r><w:t>" + "0123456789 ".repeat(9) + "</w:t></w:r></w:p>".concat("<w:p><w:r><w:t>" + Array.from({ length: 700_000 }, (_, i) => `w${i % 997}x`).join(" ") + "</w:t></w:r></w:p>").repeat(3)));
    expect(d.notes.join()).toMatch(/first 5,000,000 characters/);
  });
  it("stops on cancel", async () => {
    const c = new AbortController(); c.abort();
    await expect(analyzeDocuments([input("spec.pdf", file("spec.pdf"))], { signal: c.signal })).rejects.toThrow(/abort/i);
  });
  it("names the documents it had no time for", async () => {
    const a = await analyzeDocuments([input("brief.docx", file("brief.docx"))], { maxMs: 0 }); expect(a.notes[0]).toMatch(/1 more document not read/);
  });
  it("survives truncated and altered files of every kind", async () => {
    let seed = 9; const rnd = (n: number) => (seed = (Math.imul(seed, 1103515245) + 12345) & 0x7fffffff) % n;
    for (const name of ["brief.docx", "brief.odt", "brief.rtf", "deck.pptx", "rules.xlsx"]) {
      const whole = file(name);
      for (let i = 0; i < 60; i++) {
        const b = i % 3 === 0 ? whole.slice(0, rnd(whole.length)) : whole.slice(); if (i % 3) for (let k = 0; k < 1 + rnd(20); k++) b[rnd(b.length)] = rnd(256);
        const t = performance.now(), a = await analyzeDocuments([{ path: name, data: b }]); expect(performance.now() - t, `${name} #${i}`).toBeLessThan(3_000); expect(a.found.length).toBeLessThanOrEqual(1);
      }
    }
    // the XML itself damaged inside a sound zip
    const xml = strToU8(`<w:document>${"<w:p><w:pPr><w:pStyle w:val=\"H\"/></w:pPr><w:hyperlink r:id=\"x\"><w:r><w:t>It must hold &amp; stay</w:t></w:r></w:hyperlink></w:p><w:tbl><w:tr><w:tc><w:p/></w:tc></w:tr></w:tbl>".repeat(20)}</w:document>`);
    for (let i = 0; i < 150; i++) { const x = i % 2 ? xml.slice(0, rnd(xml.length)) : xml.slice(); if (!(i % 2)) for (let k = 0; k < 30; k++) x[rnd(x.length)] = 32 + rnd(95); expect((await readDocument("a.docx", zipSync({ "word/document.xml": x })))!.kind).toBe("docx"); }
  }, 60_000);
  it("walks a large document quickly", async () => {
    const md = Array.from({ length: 4_000 }, (_, i) => `## Part ${i}\n\nThe system must do thing ${i} when asked. It should log it.\n`).join("\n"), t = performance.now();
    const a = await analyzeDocuments([input("requirements.md", md)]); expect(a.evidence.length).toBeLessThan(1_300); expect(a.notes.join()).toMatch(/first 1,000 stated requirements/); expect(performance.now() - t).toBeLessThan(10_000);
  }, 20_000);
});
