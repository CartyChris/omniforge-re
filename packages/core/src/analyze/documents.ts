/**
 * Requirement documents supplied by the user: PDF, Word, PowerPoint, Excel, OpenDocument text, RTF and plain notes → text,
 * and from that what a rebuild needs: the outline, sentences that state a requirement, user stories, acceptance criteria,
 * endpoints, addresses and tables. All of it is read with fixed rules; nothing is summarised or guessed by a model.
 * What a document SAYS is `observed`; that a section describes one feature is `inferred`.
 */
import type { Endpoint, Evidence, Feature, Finding, SourceFile } from "../schema.js";
import { formatBytes, hashStr, now, sha256, uid } from "../util/index.js";
import { redactForStorage } from "../util/redact.js";
import { redactUrl, type ArtifactAnalysis } from "./artifacts.js";
import { readZip } from "./archive.js";
import { extractPdf, type DocBlock, type PdfLimits } from "./pdf/index.js";
import type { InputFile } from "./source.js";

export type { DocBlock } from "./pdf/index.js";
export type DocumentKind = "pdf" | "docx" | "pptx" | "xlsx" | "odt" | "rtf" | "requirements";

export interface DocumentText {
  kind: DocumentKind;
  title?: string;
  /** What `page` counts in this format; Word, ODT and RTF files do not record page numbers. */
  unit: "page" | "slide" | "sheet" | null;
  units: number;
  blocks: DocBlock[];
  links: { url: string; text: string; page?: number }[];
  outline: { title: string; level: number; page?: number }[];
  /** What was not read, and why. */
  notes: string[];
}

/** Same shape as the technical artifacts next door, plus the documents' text as files. */
export interface DocumentAnalysis extends Omit<ArtifactAnalysis, "found"> {
  found: { path: string; kind: DocumentKind; detail: string }[];
  /** Each document's text as Markdown under `documents/`, so that search and questions can use it. */
  files: SourceFile[];
}

const LABEL: Record<DocumentKind, string> = { pdf: "PDF", docx: "Word document", pptx: "Presentation", xlsx: "Spreadsheet", odt: "OpenDocument text", rtf: "RTF document", requirements: "Requirements" };
const MAX_CHARS = 5_000_000, MAX_BLOCKS = 100_000, MAX_DOCS = 200, MAX_MS = 180_000, MAX_STORED = 1_500_000;
const MAX_SHEET_ROWS = 200, MAX_SHEET_COLS = 40;
const ZIP = { maxTotalBytes: 150_000_000, maxEntryBytes: 60_000_000, maxEntries: 10_000 };
const dec = new TextDecoder("utf-8");
const squeeze = (s: string) => s.replace(/\s+/g, " ").trim();

/* ------------------------------ which files ------------------------------ */

const starts = (b: Uint8Array, s: string, within = 0) => { for (let at = 0; at <= within; at++) { let i = 0; while (i < s.length && b[at + i] === s.charCodeAt(i)) i++; if (i === s.length) return true; } return false; };

/** A document this module reads, by content first and by name only to tell the zip-based formats apart. Plain text is judged later, by what it says. */
export function documentKind(path: string, data: Uint8Array): Exclude<DocumentKind, "requirements"> | null {
  const zip = starts(data, "PK\x03\x04"); // first: a ZIP can hold an uncompressed PDF right behind its first header
  if (!zip) return starts(data, "%PDF-", 1_024) ? "pdf" : starts(data, "{\\rtf") ? "rtf" : null;
  const ext = /\.(\w+)$/.exec(path.toLowerCase())?.[1] ?? "";
  return /^(?:docx|docm|dotx)$/.test(ext) ? "docx" : /^(?:pptx|pptm|ppsx|potx)$/.test(ext) ? "pptx" : /^(?:xlsx|xlsm|xltx)$/.test(ext) ? "xlsx" : /^(?:odt|ott)$/.test(ext) ? "odt" : null;
}
/** True for a file that is a document although it is a zip inside: such a file must not be unpacked like an archive. */
export const isDocumentFile = (path: string, data: Uint8Array): boolean => documentKind(path, data) !== null;
const isOldOffice = (path: string, b: Uint8Array) => /\.(?:doc|xls|ppt)$/i.test(path) && b[0] === 0xd0 && b[1] === 0xcf && b[2] === 0x11 && b[3] === 0xe0;
const SKIP_DIR = /(?:^|\/)(?:node_modules|\.git|vendor|__MACOSX|bower_components)\//;

/* ------------------------------ XML, as far as office files need it ------------------------------ */

type XmlEvent = { type: "open" | "close"; name: string; attrs: Record<string, string> } | { type: "text"; text: string };
const ENTITY: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };
/** Only the five built-in entities and numbers: a document type's own entities, which can be built to explode, are left as written. */
const unescape = (s: string) => (s.includes("&") ? s.replace(/&(#x[0-9a-f]{1,6}|#\d{1,7}|[a-z]{2,4});/gi, (all, e: string) => { if (e[0] !== "#") return ENTITY[e] ?? all; const n = /^#x/i.test(e) ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10); return n > 0 && n <= 0x10ffff && !(n >= 0xd800 && n < 0xe000) ? String.fromCodePoint(n) : ""; }) : s);
const local = (n: string) => n.slice(n.indexOf(":") + 1);

/** A flat stream of tags and text, with prefixes removed. No tree, so nesting depth costs nothing. */
export function* xmlEvents(s: string): Generator<XmlEvent> {
  for (let i = 0; i < s.length;) {
    const lt = s.indexOf("<", i);
    if (lt < 0) { yield { type: "text", text: unescape(s.slice(i)) }; return; }
    if (lt > i) yield { type: "text", text: unescape(s.slice(i, lt)) };
    const skip = s.startsWith("<!--", lt) ? "-->" : s.startsWith("<![CDATA[", lt) ? "]]>" : null;
    const gt = s.indexOf(skip ?? ">", lt);
    if (gt < 0) return;
    if (skip === "]]>") yield { type: "text", text: s.slice(lt + 9, gt) };
    i = gt + (skip?.length ?? 1);
    const c = s[lt + 1];
    if (skip || c === "?" || c === "!") continue;
    if (c === "/") { yield { type: "close", name: local(s.slice(lt + 2, gt).trim()), attrs: {} }; continue; }
    const empty = s[gt - 1] === "/", tag = s.slice(lt + 1, empty ? gt - 1 : gt), end = tag.search(/\s/), name = local(end < 0 ? tag : tag.slice(0, end)), attrs: Record<string, string> = {};
    if (end >= 0 && tag.length < 20_000) for (const m of tag.slice(end).matchAll(/\s([\w:.-]{1,100})\s?=\s?(?:"([^"]*)"|'([^']*)')/g)) attrs[local(m[1]!)] = unescape(m[2] ?? m[3] ?? "");
    yield { type: "open", name, attrs };
    if (empty) yield { type: "close", name, attrs };
  }
}

/* ------------------------------ building blocks ------------------------------ */

type Shape = (text: string) => DocBlock | null;
/** Collects paragraphs and tables as a file is walked; text boxes and nested tables may interrupt a paragraph. */
class Flow {
  readonly blocks: DocBlock[] = []; readonly notes = new Set<string>(); readonly links: DocumentText["links"] = [];
  page?: number; full = false;
  private paras: { text: string }[] = []; private tables: { rows: string[][]; row: string[]; cell: string | null }[] = []; private chars = 0;
  text(t: string) {
    const p = this.paras[this.paras.length - 1]; if (!p || this.full) return;
    if ((this.chars += t.length) > MAX_CHARS || this.blocks.length > MAX_BLOCKS) { this.full = true; this.notes.add(`only the first ${MAX_CHARS.toLocaleString("en")} characters were read`); return; }
    p.text += t;
  }
  open() { if (this.paras.length < 100) this.paras.push({ text: "" }); }
  close(shape: Shape) {
    const text = squeeze(this.paras.pop()?.text ?? ""); if (!text) return;
    const t = this.tables[this.tables.length - 1];
    if (t && t.cell !== null) { t.cell += (t.cell ? " " : "") + text; return; }
    const b = shape(text); if (b) this.blocks.push(this.page === undefined ? b : { ...b, page: this.page });
  }
  table() { if (this.tables.length < 50) this.tables.push({ rows: [], row: [], cell: null }); }
  cell() { const t = this.tables[this.tables.length - 1]; if (t) t.cell = ""; }
  endCell() { const t = this.tables[this.tables.length - 1]; if (t && t.cell !== null) { if (t.row.length < 200) t.row.push(t.cell); t.cell = null; } }
  endRow() { const t = this.tables[this.tables.length - 1]; if (t) { if (t.row.some(Boolean)) t.rows.push(t.row); t.row = []; } }
  endTable() {
    const t = this.tables.pop(); if (!t?.rows.length) return;
    const outer = this.tables[this.tables.length - 1]; // a table inside a cell becomes that cell's text
    if (outer && outer.cell !== null) outer.cell += (outer.cell ? " " : "") + t.rows.map((r) => r.filter(Boolean).join(", ")).join("; ");
    else this.blocks.push(this.page === undefined ? { kind: "table", rows: t.rows } : { kind: "table", rows: t.rows, page: this.page });
  }
  link(url: string | undefined, text: string) { if (url && /^(?:https?|mailto):/i.test(url) && this.links.length < 5_000) this.links.push({ url: url.slice(0, 2_000), text: squeeze(text).slice(0, 300), page: this.page }); }
}
const heading = (level: number): Shape => (text) => ({ kind: "heading", level: Math.min(6, Math.max(1, level)), text });
const para: Shape = (text) => ({ kind: "para", text });
const item = (level = 0): Shape => (text) => ({ kind: "item", text, ...(level ? { level: Math.min(level, 8) } : {}) });

type Parts = Map<string, string>;
/** The XML parts of an office file. Pictures and macros are never decoded. */
function unzip(data: Uint8Array, notes: string[]): Parts {
  const r = readZip(data, ZIP), out: Parts = new Map();
  for (const e of r.entries) if (/\.(?:xml|rels)$/i.test(e.path)) out.set(e.path, dec.decode(e.data));
  if (r.skipped.length) notes.push(`${r.skipped.length} part(s) of the file were skipped by the size limits`);
  return out;
}
/** Relationship id → target path, for a part such as `word/document.xml`. */
function relations(parts: Parts, part: string): Map<string, { target: string; type: string }> {
  const dir = part.slice(0, part.lastIndexOf("/") + 1), out = new Map<string, { target: string; type: string }>();
  for (const e of xmlEvents(parts.get(`${dir}_rels/${part.slice(dir.length)}.rels`) ?? "")) {
    if (e.type !== "open" || e.name !== "Relationship" || !e.attrs.Id) continue;
    let target = e.attrs.Target ?? "";
    if (e.attrs.TargetMode !== "External") { const seg: string[] = []; for (const s of (target.startsWith("/") ? target.slice(1) : dir + target).split("/")) if (s === "..") seg.pop(); else if (s && s !== ".") seg.push(s); target = seg.join("/"); }
    out.set(e.attrs.Id, { target, type: (e.attrs.Type ?? "").split("/").pop()! });
  }
  return out;
}
function property(parts: Parts, part: string, name: string): string | undefined {
  let on = false, t = "";
  for (const e of xmlEvents((parts.get(part) ?? "").slice(0, 200_000))) { if (e.type === "text") { if (on) t += e.text; } else if (e.name === name) { if (e.type === "close") return squeeze(t).slice(0, 300) || undefined; on = true; } }
  return undefined;
}

/* ------------------------------ Word ------------------------------ */

function docx(parts: Parts, notes: string[]): Omit<DocumentText, "kind"> {
  const xml = parts.get("word/document.xml"); if (!xml) throw new Error("it holds no word/document.xml");
  // paragraph styles → heading level, through the styles they are based on
  const styles = new Map<string, { level?: number; base?: string }>(); let cur: { level?: number; base?: string } | null = null;
  for (const e of xmlEvents(parts.get("word/styles.xml") ?? "")) {
    if (e.type !== "open") continue;
    const v = e.attrs.val ?? "";
    if (e.name === "style") styles.set(e.attrs.styleId ?? "", (cur = {}));
    else if (!cur) continue;
    else if (e.name === "name") { const m = /^heading (\d)$/i.exec(v); if (m) cur.level = Number(m[1]); else if (/^title$/i.test(v)) cur.level = 1; } else if (e.name === "basedOn") cur.base = v; else if (e.name === "outlineLvl" && /^[0-8]$/.test(v)) cur.level ??= Number(v) + 1;
  }
  const levelOf = (id: string | undefined): number | undefined => { for (let i = 0; id !== undefined && i < 20; i++) { const s = styles.get(id); if (!s) return undefined; if (s.level) return s.level; id = s.base; } return undefined; };
  const rels = relations(parts, "word/document.xml"), f = new Flow();
  const state: { style?: string; list: number | null; level?: number }[] = []; let text = false, skip = 0, deleted = 0, link: { id?: string; text: string } | null = null;
  for (const e of xmlEvents(xml)) {
    if (f.full) break;
    if (e.type === "text") { if (text && !skip) { f.text(e.text); if (link) link.text += e.text; } continue; }
    const open = e.type === "open", p = state[state.length - 1];
    if (e.name === "Fallback" || e.name === "moveFrom") { skip += open ? 1 : -1; continue; } // the same text again for old programs; text moved elsewhere
    if (skip > 0) continue;
    switch (e.name) {
      case "p": if (open) { f.open(); state.push({ list: null }); } else { const s = state.pop(); const l = s?.level ?? levelOf(s?.style); f.close(l ? heading(l) : s?.list != null ? item(s.list) : para); } break;
      case "pStyle": if (open && p) p.style = e.attrs.val; break;
      case "outlineLvl": if (open && p && /^[0-8]$/.test(e.attrs.val ?? "")) p.level = Number(e.attrs.val) + 1; break;
      case "ilvl": if (open && p) p.list = Number(e.attrs.val) || 0; break;
      case "numId": if (open && p) p.list = e.attrs.val === "0" ? null : p.list ?? 0; break; // 0 takes the paragraph out of its list
      case "t": text = open; break;
      case "delText": if (open) deleted++; break;
      case "tab": case "br": case "cr": if (open && p) f.text(" "); break;
      case "noBreakHyphen": if (open) f.text("-"); break;
      case "hyperlink": if (open) link = { id: e.attrs.id, text: "" }; else if (link) { f.link(rels.get(link.id ?? "")?.target, link.text); link = null; } break;
      case "tbl": if (open) f.table(); else f.endTable(); break;
      case "tr": if (!open) f.endRow(); break;
      case "tc": if (open) f.cell(); else f.endCell(); break;
    }
  }
  if (deleted) notes.push("it has tracked changes: added text is included, deleted text is left out");
  if (/<w:commentReference\b/.test(xml)) notes.push("its comments were not read");
  if (parts.has("word/footnotes.xml") && /<w:footnoteReference\b/.test(xml)) notes.push("its footnotes were not read");
  if (parts.has("word/endnotes.xml") && /<w:endnoteReference\b/.test(xml)) notes.push("its endnotes were not read");
  if ([...rels.values()].some((r) => /^(?:chart|chartEx|diagramData)$/.test(r.type))) notes.push("its charts and diagrams were not read");
  return { title: property(parts, "docProps/core.xml", "title"), unit: null, units: 0, blocks: f.blocks, links: f.links, outline: [], notes: [...notes, ...f.notes] };
}

/* ------------------------------ PowerPoint ------------------------------ */

function pptx(parts: Parts, notes: string[]): Omit<DocumentText, "kind"> {
  const rels = relations(parts, "ppt/presentation.xml"), slides: string[] = [], f = new Flow(); let hidden = 0, drawn = 0;
  for (const e of xmlEvents(parts.get("ppt/presentation.xml") ?? "")) if (e.type === "open" && e.name === "sldId") { const t = [...Object.entries(e.attrs)].map(([, v]) => rels.get(v)).find((r) => r?.type === "slide"); if (t) slides.push(t.target); }
  if (!slides.length) throw new Error("it holds no slides");
  const read = (xml: string, speaker: boolean, links: ReturnType<typeof relations>) => {
    let shape = "", on = false, run = "", target: string | undefined;
    for (const e of xmlEvents(xml)) {
      if (e.type === "text") { if (on) { f.text(e.text); run += e.text; } continue; }
      const open = e.type === "open";
      switch (e.name) {
        case "sld": if (open && e.attrs.show === "0") hidden++; break;
        case "sp": if (open) shape = "text"; break;
        case "ph": if (open) shape = e.attrs.type ?? "body"; break;
        case "p": if (open) f.open(); else f.close(speaker ? (shape === "body" ? (t) => ({ kind: "para", text: `Speaker note: ${t}` }) : () => null) : /^(?:title|ctrTitle)$/.test(shape) ? heading(1) : /^(?:sldNum|dt|ftr)$/.test(shape) ? () => null : shape === "body" ? item() : para); break;
        case "t": on = open; break;
        case "r": if (open) { run = ""; target = undefined; } else if (target) f.link(target, run); break;
        case "hlinkClick": if (open) target = links.get(e.attrs.id ?? "")?.target; break;
        case "br": if (open) f.text(" "); break;
        case "tbl": if (open) f.table(); else f.endTable(); break;
        case "tr": if (!open) f.endRow(); break;
        case "tc": if (open) f.cell(); else f.endCell(); break;
      }
    }
  };
  for (const [i, s] of slides.slice(0, 2_000).entries()) {
    if (f.full) break;
    f.page = i + 1; const r = relations(parts, s); read(parts.get(s) ?? "", false, r); drawn += [...r.values()].filter((x) => /^(?:chart|chartEx|diagramData)$/.test(x.type)).length;
    const n = [...r.values()].find((x) => x.type === "notesSlide"); if (n) read(parts.get(n.target) ?? "", true, new Map());
  }
  if (hidden) notes.push(`${hidden} hidden slide(s) are included`);
  if (drawn) notes.push(`${drawn} chart(s) or diagram(s) were not read`);
  return { title: property(parts, "docProps/core.xml", "title"), unit: "slide", units: slides.length, blocks: f.blocks, links: f.links, outline: [], notes: [...notes, ...f.notes] };
}

/* ------------------------------ Excel ------------------------------ */

const isDateFormat = (code: string) => /[ymdhs]/i.test(code.replace(/"[^"]*"|\[[^\]]*\]|\\./g, "")) && !/General/i.test(code);
/** Days since 1900 (with the leap day that year never had) → a date a person can read. */
function serialDate(n: number, from1904: boolean): string {
  const d = new Date(Math.round((n + (from1904 ? 1_462 : 0) - 25_569) * 86_400) * 1_000); if (!Number.isFinite(d.getTime()) || n < 0) return String(n);
  const iso = d.toISOString(); return n < 1 ? iso.slice(11, 16) : n % 1 ? iso.slice(0, 16).replace("T", " ") : iso.slice(0, 10);
}

function xlsx(parts: Parts, notes: string[]): Omit<DocumentText, "kind"> {
  const rels = relations(parts, "xl/workbook.xml"), sheets: { name: string; path: string; hidden: boolean }[] = []; let from1904 = false;
  for (const e of xmlEvents(parts.get("xl/workbook.xml") ?? "")) if (e.type === "open") {
    if (e.name === "workbookPr") from1904 = /^(?:1|true)$/.test(e.attrs.date1904 ?? "");
    const r = e.name === "sheet" ? rels.get(e.attrs.id ?? "") : undefined; if (r?.type === "worksheet") sheets.push({ name: e.attrs.name ?? "Sheet", path: r.target, hidden: !!e.attrs.state && e.attrs.state !== "visible" });
  }
  if (!sheets.length) throw new Error("it holds no sheets");
  const shared: string[] = []; { let on = false, phonetic = false, s = ""; for (const e of xmlEvents(parts.get("xl/sharedStrings.xml") ?? "")) { if (e.type === "text") { if (on && !phonetic) s += e.text; } else if (e.name === "t") on = e.type === "open"; else if (e.name === "rPh") phonetic = e.type === "open"; else if (e.name === "si") { if (e.type === "open") s = ""; else shared.push(s); } } }
  const formats = new Map<string, string>(), dates: boolean[] = []; { let xfs = false; for (const e of xmlEvents(parts.get("xl/styles.xml") ?? "")) { if (e.type === "text") continue; if (e.name === "cellXfs") xfs = e.type === "open"; else if (e.type === "open" && e.name === "numFmt") formats.set(e.attrs.numFmtId ?? "", e.attrs.formatCode ?? ""); else if (e.type === "open" && e.name === "xf" && xfs) { const n = Number(e.attrs.numFmtId); dates.push((n >= 14 && n <= 22) || (n >= 45 && n <= 47) || isDateFormat(formats.get(e.attrs.numFmtId ?? "") ?? "General")); } } }
  const blocks: DocBlock[] = [], hidden = sheets.filter((s) => s.hidden).map((s) => s.name);
  for (const [i, s] of sheets.slice(0, 200).entries()) {
    const rows: string[][] = []; let row: string[] = [], at = 0, cell: Record<string, string> = {}, on = false, v = "", more = false;
    for (const e of xmlEvents(parts.get(s.path) ?? "")) {
      if (e.type === "text") { if (on) v += e.text; continue; }
      const open = e.type === "open";
      if (e.name === "row") { if (open) { row = []; at = 0; } else if (row.some(Boolean)) { if (rows.length >= MAX_SHEET_ROWS) { more = true; break; } rows.push(Array.from(row, (c) => c ?? "")); } }
      else if (e.name === "c") {
        if (open) { cell = e.attrs; v = ""; const col = /^([A-Z]{1,3})\d/.exec(e.attrs.r ?? "")?.[1]; if (col) at = [...col].reduce((n, c) => n * 26 + c.charCodeAt(0) - 64, 0) - 1; }
        else {
          const text = cell.t === "s" ? shared[Number(v)] ?? "" : cell.t === "b" ? (v === "1" ? "TRUE" : "FALSE") : (!cell.t || cell.t === "n") && v && dates[Number(cell.s)] && Number.isFinite(Number(v)) ? serialDate(Number(v), from1904) : v;
          if (at < MAX_SHEET_COLS) { if (text) row[at] = squeeze(text).slice(0, 2_000); } else if (text) notes.push(`sheet “${s.name}” has more than ${MAX_SHEET_COLS} columns; the rest were not read`);
          at++;
        }
      } else if (e.name === "v" || e.name === "t") on = open;
    }
    blocks.push({ kind: "heading", level: 1, text: s.name, page: i + 1 });
    if (rows.length) { const w = Math.max(...rows.map((r) => r.length)); blocks.push({ kind: "table", rows: rows.map((r) => [...r, ...Array<string>(w - r.length).fill("")]), page: i + 1 }); }
    if (more) notes.push(`only the first ${MAX_SHEET_ROWS} rows of sheet “${s.name}” were read`);
  }
  if (hidden.length) notes.push(`hidden sheets are included: ${hidden.slice(0, 5).join(", ")}`);
  return { title: property(parts, "docProps/core.xml", "title"), unit: "sheet", units: sheets.length, blocks, links: [], outline: [], notes: [...new Set(notes)] };
}

/* ------------------------------ OpenDocument text ------------------------------ */

function odt(parts: Parts, notes: string[]): Omit<DocumentText, "kind"> {
  const xml = parts.get("content.xml"); if (!xml) throw new Error("it holds no content.xml");
  const f = new Flow(), parents = new Map<string, string>(); let skip = 0, lists = 0, body = false, link: { url?: string; text: string } | null = null; const styles: (string | undefined)[] = [];
  const levelOf = (s: string | undefined) => { const m = /^(?:Heading_20_(\d)|Title)$/.exec(parents.get(s ?? "") ?? s ?? ""); return m ? Number(m[1] ?? 1) : 0; };
  for (const e of xmlEvents(xml)) {
    if (f.full) break;
    if (e.type === "text") { if (body && !skip) { f.text(e.text); if (link) link.text += e.text; } continue; }
    const open = e.type === "open";
    if (/^(?:tracked-changes|annotation|note-citation|sequence-decls)$/.test(e.name)) { skip += open ? 1 : -1; continue; }
    if (skip > 0) continue;
    switch (e.name) {
      case "style": if (open && e.attrs["parent-style-name"]) parents.set(e.attrs.name ?? "", e.attrs["parent-style-name"]); break;
      case "body": body = open; break;
      case "h": if (open) { f.open(); styles.push(e.attrs["outline-level"]); } else f.close(heading(Number(styles.pop()) || 1)); break;
      case "p": if (open) { f.open(); styles.push(e.attrs["style-name"]); } else { const l = levelOf(styles.pop()); f.close(l ? heading(l) : lists ? item(lists - 1) : para); } break;
      case "list": lists += open ? 1 : -1; break;
      case "s": if (open) f.text(" "); break;
      case "tab": case "line-break": if (open) f.text(" "); break;
      case "a": if (open) link = { url: e.attrs.href, text: "" }; else if (link) { f.link(link.url, link.text); link = null; } break;
      case "table": if (open) f.table(); else f.endTable(); break;
      case "table-row": if (!open) f.endRow(); break;
      case "table-cell": if (open) f.cell(); else f.endCell(); break;
    }
  }
  if (xml.includes("<text:tracked-changes")) notes.push("it has tracked changes; deleted text is left out");
  return { title: property(parts, "meta.xml", "title"), unit: null, units: 0, blocks: f.blocks, links: f.links, outline: [], notes: [...notes, ...f.notes] };
}

/* ------------------------------ RTF ------------------------------ */

const RTF_SKIP = new Set("fonttbl colortbl stylesheet info pict listtable listoverridetable object header headerl headerr headerf footer footerl footerr footerf footnote annotation themedata datastore nonshppict xmlnstbl rsidtbl fldinst listtext pntext bkmkstart bkmkend".split(" "));
const RTF_CHAR: Record<string, string> = { tab: " ", line: " ", cell: "", emdash: "—", endash: "–", bullet: "•", lquote: "‘", rquote: "’", ldblquote: "“", rdblquote: "”", emspace: " ", enspace: " ", "~": " ", _: "-" };

function rtf(data: Uint8Array): Omit<DocumentText, "kind"> {
  const s = Array.from({ length: Math.ceil(data.length / 8_192) }, (_, i) => String.fromCharCode(...data.subarray(i * 8_192, i * 8_192 + 8_192))).join("");
  const f = new Flow(), headings = new Map<number, number>();
  for (const m of s.slice(0, 2_000_000).matchAll(/\{\\s(\d{1,4})[^{}]{0,2000}[ \n]heading (\d)\s?;\}/gi)) headings.set(Number(m[1]), Number(m[2]));
  let decoder = new TextDecoder("windows-1252"), pending: number[] = [];
  type G = { skip: boolean; uc: number }; let g: G = { skip: false, uc: 1 }; const stack: G[] = [];
  let style = 0, level = 0, listed = false, inTable = false, table = false, drop = 0;
  const flush = () => { if (pending.length) { const b = new Uint8Array(pending); pending = []; put(decoder.decode(b)); } };
  const put = (t: string) => { if (!g.skip) f.text(t); };
  const end = () => { flush(); const l = level || headings.get(style) || 0; f.close(l ? heading(l) : listed ? item() : para); f.open(); };
  const endTable = () => { if (table) { f.endTable(); table = false; } };
  const cell = () => { flush(); if (!table) { f.table(); table = true; } f.cell(); f.close(para); f.endCell(); f.open(); };
  f.open();
  const re = /\\([a-zA-Z]{1,32})(-?\d{1,10})? ?|\\'([0-9a-fA-F]{2})|\\([^a-zA-Z])|([{}])|[\r\n]+|([^\\{}\r\n]+)/g;
  for (let m = re.exec(s); m && !f.full; m = re.exec(s)) {
    if (m[3] !== undefined) { if (drop > 0) drop--; else if (!g.skip) pending.push(parseInt(m[3], 16)); continue; }
    if (m[6] !== undefined) { flush(); let t = m[6]; if (drop > 0) { const n = Math.min(drop, t.length); t = t.slice(n); drop -= n; } put(t); continue; }
    if (m[5]) { flush(); drop = 0; if (m[5] === "{") { if (stack.length >= 1_000) break; stack.push(g); g = { ...g }; } else g = stack.pop() ?? g; continue; }
    if (m[4]) { flush(); if (m[4] === "*") g.skip = true; else if (m[4] === "\n" || m[4] === "\r") end(); else if ("\\{}".includes(m[4])) put(m[4]); else put(RTF_CHAR[m[4]] ?? ""); continue; }
    const w = m[1]; if (!w) continue;
    const n = m[2] === undefined ? undefined : Number(m[2]);
    flush();
    if (w === "fldinst") { const q = /HYPERLINK "([^"]{1,2000})"/.exec(s.slice(re.lastIndex, re.lastIndex + 2_500)); if (q) f.link(q[1], ""); g.skip = true; }
    else if (RTF_SKIP.has(w)) { if (w === "listtext" || w === "pntext") listed = true; g.skip = true; }
    else if (g.skip) continue;
    else if (w === "par" || w === "sect" || w === "page") { if (!inTable) endTable(); end(); }
    else if (w === "pard") { style = 0; level = 0; listed = false; inTable = false; }
    else if (w === "intbl") inTable = true;
    else if (w === "cell") cell();
    else if (w === "row") f.endRow();
    else if (w === "s") style = n ?? 0;
    else if (w === "outlinelevel") level = n !== undefined && n >= 0 && n < 9 ? n + 1 : 0;
    else if (w === "ls") listed = !headings.has(style);
    else if (w === "uc") g.uc = Math.min(8, Math.max(0, n ?? 1));
    else if (w === "u") { if (n !== undefined) put(String.fromCharCode(n & 0xffff)); drop = g.uc; }
    else if (w === "ansicpg") { try { decoder = new TextDecoder(n === 65001 ? "utf-8" : n === 932 ? "shift_jis" : n === 936 ? "gbk" : n === 949 ? "euc-kr" : n === 950 ? "big5" : `windows-${n}`); } catch { f.notes.add(`its character set (${n}) is not known; accented letters may be wrong`); } }
    else if (w === "bin") re.lastIndex += Math.max(0, n ?? 0);
    else if (RTF_CHAR[w] !== undefined) put(RTF_CHAR[w]);
  }
  end(); endTable();
  const title = /\{\\title ([^{}\\]{1,300})\}/.exec(s.slice(0, 200_000))?.[1];
  return { title: title && squeeze(title), unit: null, units: 0, blocks: f.blocks, links: f.links, outline: [], notes: [...f.notes] };
}

/* ------------------------------ Markdown and plain text ------------------------------ */

export function markdownBlocks(text: string): DocBlock[] {
  const out: DocBlock[] = [], lines = text.slice(0, MAX_CHARS).split(/\r?\n/); let open: { text: string } | null = null;
  for (let i = 0; i < lines.length && out.length < MAX_BLOCKS; i++) {
    const l = lines[i]!, t = l.trim();
    const fence = /^(`{3,}|~{3,})/.exec(t)?.[1];
    if (fence) { const code: string[] = []; for (i++; i < lines.length && !lines[i]!.trim().startsWith(fence); i++) code.push(lines[i]!); out.push({ kind: "code", text: code.join("\n") }); open = null; continue; }
    if (!t) { open = null; continue; }
    const h = /^(#{1,6})\s+(.{1,500}?)(?:\s+#+)?$/.exec(t); if (h) { out.push({ kind: "heading", level: h[1]!.length, text: h[2]! }); open = null; continue; }
    const last = out[out.length - 1];
    if (open && last?.kind === "para" && /^(?:={3,}|-{3,})$/.test(t)) { out[out.length - 1] = { kind: "heading", level: t[0] === "=" ? 1 : 2, text: open.text }; open = null; continue; }
    if (t.startsWith("|") && /^\|?[\s:|-]+$/.test(lines[i + 1]?.trim() ?? "") && lines[i + 1]!.includes("-")) {
      const row = (r: string) => r.trim().replace(/^\||\|$/g, "").split("|").map((c) => c.trim()), rows = [row(l)];
      for (i += 2; i < lines.length && lines[i]!.trim().startsWith("|"); i++) rows.push(row(lines[i]!));
      i--; out.push({ kind: "table", rows }); open = null; continue;
    }
    const li = /^(\s*)(?:([-*+•])|(\(?\w{1,3}[.)]))\s+(?:\[[ xX]\]\s+)?(.+)$/.exec(l);
    if (li) { const b: DocBlock = { kind: "item", text: li[4]!.trim(), ...(li[3] ? { marker: li[3] } : {}), ...(li[1]!.length > 1 ? { level: Math.min(8, li[1]!.length >> 1) } : {}) }; out.push(b); open = b as { text: string }; continue; }
    if (open) { open.text += ` ${t}`; continue; }
    const b: DocBlock = { kind: "para", text: t.replace(/^>\s?/, "") }; out.push(b); open = b as { text: string };
  }
  return out;
}

/* ------------------------------ one document ------------------------------ */

/** Read any supported document. Never throws for a broken file: it returns no blocks and a note (an abort still throws). */
export async function readDocument(path: string, data: Uint8Array, o: { signal?: AbortSignal; pdf?: Partial<PdfLimits> } = {}): Promise<DocumentText | null> {
  const kind = documentKind(path, data); if (!kind) return null;
  if (kind === "pdf") {
    const r = await extractPdf(data, { signal: o.signal, limits: o.pdf });
    return { kind, title: r.info.title, unit: "page", units: r.pages, blocks: r.blocks, links: r.links, outline: r.outline, notes: r.notes };
  }
  const notes: string[] = [];
  try { return { kind, ...(kind === "rtf" ? rtf(data) : { docx, pptx, xlsx, odt }[kind](unzip(data, notes), notes)) }; }
  catch (e) { return { kind, unit: null, units: 0, blocks: [], links: [], outline: [], notes: [...notes, `it could not be read: ${(e as Error).message.slice(0, 120)}`] }; }
}

const cellText = (s: string) => s.replace(/\|/g, "\\|").replace(/\n/g, " ");
/** The document as Markdown. Page starts are marked with a comment, so a passage found by search can be traced back. */
export function documentMarkdown(d: Pick<DocumentText, "title" | "unit" | "blocks" | "links">, path: string): string {
  const out = [`# ${d.title || path.split("/").pop()}`, `Text of ${path}, extracted by OmniForge RE. Layout is reconstructed.`]; let page = 0;
  for (const b of d.blocks) {
    if (b.page !== undefined && b.page !== page) { page = b.page; out.push(`<!-- ${d.unit ?? "page"} ${page} -->`); }
    if (b.kind === "heading") out.push(`${"#".repeat(Math.min(6, b.level + 1))} ${b.text}`);
    else if (b.kind === "item") out.push(`${"  ".repeat(b.level ?? 0)}${b.marker && /^\d+[.)]$/.test(b.marker) ? b.marker : b.marker ? `- ${b.marker}` : "-"} ${b.text}`);
    else if (b.kind === "table") { const w = Math.max(...b.rows.map((r) => r.length)), line = (r: string[]) => `| ${Array.from({ length: w }, (_, i) => cellText(r[i] ?? "")).join(" | ")} |`; out.push([line(b.rows[0]!), `|${" --- |".repeat(w)}`, ...b.rows.slice(1).map(line)].join("\n")); }
    else out.push(b.text);
  }
  const links = d.links.filter((l) => /^(?:https?|mailto):/i.test(l.url));
  if (links.length) out.push("## Links in the document", links.map((l) => `- ${l.text || l.url}: ${l.url}${l.page ? ` (${d.unit ?? "page"} ${l.page})` : ""}`).join("\n"));
  let md = ""; for (const [i, s] of out.entries()) md += (i ? (/^\s*(?:-|\d+[.)]) /.test(s) && /^\s*(?:-|\d+[.)]) /.test(out[i - 1]!) ? "\n" : "\n\n") : "") + s;
  return `${md}\n`;
}

/* ------------------------------ secrets ------------------------------ */

const LABEL_WORDS = "pass(?:word|wd|phrase)|secret|token|api[ _-]?key|access[ _-]?key|private[ _-]?key|client[ _-]?secret";
const CREDENTIAL = new RegExp(`\\b(${LABEL_WORDS})(\\s{0,3}(?::|=|\\||\\bis\\b)\\s{0,3})(["'“]?)([^\\s"'”|]{6,200})`, "gi");
const CREDENTIAL_CELL = new RegExp(`(?:${LABEL_WORDS})s?\\s*:?$`, "i");
/** Letters mixed with digits: what a real password or key looks like, and what "required" or "case-sensitive" does not. */
const looksSecret = (v: string) => /\d/.test(v) && /[A-Za-z]/.test(v) && !/^https?:/i.test(v) && !v.startsWith("[REDACTED");
/** Values that must not be stored: known key formats, "password: …" with a value that looks like one, and signed web addresses. */
function clean(text: string, kinds: Set<string>): string {
  const r = redactForStorage("documents/text.md", text); for (const k of r.kinds) kinds.add(k);
  return r.text
    .replace(CREDENTIAL, (all, label: string, sep: string, q: string, v: string) => { if (!looksSecret(v)) return all; kinds.add("credential"); return `${label}${sep}${q}[REDACTED]`; })
    .replace(/\bhttps?:\/\/[^\s<>"'“”]{4,2000}/g, (u) => { const v = redactUrl(u); if (!v.includes("REDACTED") && !/\/\/[^/]*@/.test(u)) return u; kinds.add("url-credentials"); return v; });
}
const cleanRow = (r: string[], kinds: Set<string>) => r.map((c, i) => { if (i && CREDENTIAL_CELL.test(r[i - 1]!) && !/\s/.test(c) && c.length >= 6 && looksSecret(c)) { kinds.add("credential"); return "[REDACTED]"; } return clean(c, kinds); });
function redactBlocks(blocks: DocBlock[], kinds: Set<string>): DocBlock[] {
  const probe = new Set<string>(), all = blocks.map((b) => (b.kind === "table" ? b.rows.map((r) => r.join(" | ")).join("\n") : b.text)).join("\n");
  if (clean(all, probe) === all) return blocks; // one pass over everything is much faster than one per block, and most documents hold no secret
  for (const k of probe) kinds.add(k);
  return blocks.map((b) => (b.kind === "table" ? { ...b, rows: b.rows.map((r) => cleanRow(r, kinds)) } : { ...b, text: clean(b.text, kinds) }));
}

/* ------------------------------ what a rebuild needs ------------------------------ */

export interface Requirement { type: "requirement" | "story" | "criterion"; strength: "must" | "should" | null; id?: string; text: string; page?: number; /** index of the section it stands in */ section: number }
export interface Section { heading: string; level: number; page?: number; /** the section this one refines, for headings such as "Acceptance criteria" */ of: number }

const MUST = /\b(?:must|shall|(?:is|are) required to|ha(?:s|ve) to|needs? to|may not)\b/i, SHOULD = /\b(?:should|recommended)\b/i;
const REQ_ID = /^\[?((?:FR|NFR|REQ|RQ|SRS|SYS|US|UC|AC|SR|BR|TR|R)[-_. ]?\d{1,5}(?:\.\d{1,4}){0,4})\]?\s*[:.)–—-]*\s+/;
const STORY = /^as (?:an?|the) [^.]{2,120}?,? (?:i|we) (?:want|need|can|would like|should be able|must be able)\b/i;
const CRITERION = /^(?:given\b.{3,}\b(?:when|then)\b|scenario(?: outline)?:)/i;
const REFINES = /^(?:[\d.]+\s*)?(?:acceptance criteria|definition of done|user stor(?:y|ies)|(?:functional |non-functional )?requirements|rules|notes)$/i;
const ENDPOINT = /\b(GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS)\s+((?:https?:\/\/[\w.:-]{1,200})?\/[\w\-./{}:*~%<>]{0,300})/g;
const URL_RE = /\bhttps?:\/\/[^\s<>"'“”|]{4,2000}/g;

/** Sentences, without cutting after "e.g." or "3.1". */
export function sentences(t: string): string[] {
  const out: string[] = []; let from = 0;
  for (const m of t.matchAll(/[.!?](?:["”')\]]{0,2})\s+(?=["“(]?[\p{Lu}\d])|[。！？]/gu)) {
    const end = m.index + m[0].length, before = t.slice(Math.max(0, m.index - 6), m.index + 1);
    if (/(?:\b(?:e\.g|i\.e|etc|vs|no|fig|approx)|\b\p{L})\.$/iu.test(before)) continue;
    out.push(t.slice(from, end).trim()); from = end;
  }
  out.push(t.slice(from).trim());
  return out.filter(Boolean);
}

/** Pick out the statements a developer has to satisfy, with where they stand. */
export function requirementsOf(blocks: DocBlock[], max = 1_000): { sections: Section[]; items: Requirement[] } {
  const sections: Section[] = [{ heading: "", level: 0, of: 0 }], items: Requirement[] = [], path: number[] = [0];
  const add = (raw: string, page: number | undefined, listed: boolean, known?: string) => {
    if (items.length >= max) return;
    const t = raw.slice(0, 1_200), id = REQ_ID.exec(t), body = id ? t.slice(id[0].length) : t, at = sections.length - 1;
    const strength = MUST.test(body) ? "must" as const : SHOULD.test(body) ? "should" as const : null;
    const type = STORY.test(body) ? "story" as const : CRITERION.test(body) || (listed && /acceptance criteria|definition of done/i.test(sections[at]!.heading)) || /^AC/.test(id?.[1] ?? "") ? "criterion" as const : id || strength ? "requirement" as const : null;
    if (type && body.length >= 8) items.push({ type, strength, ...(id || known ? { id: (id?.[1] ?? known)! } : {}), text: body, ...(page === undefined ? {} : { page }), section: at });
  };
  for (const b of blocks) {
    if (b.kind === "heading") {
      while (path.length > 1 && sections[path[path.length - 1]!]!.level >= b.level) path.pop();
      const parent = path[path.length - 1]!; sections.push({ heading: b.text, level: b.level, ...(b.page === undefined ? {} : { page: b.page }), of: REFINES.test(b.text) && parent ? sections[parent]!.of : sections.length }); path.push(sections.length - 1);
      const id = REQ_ID.exec(`${b.text} `); if (id && (MUST.test(b.text) || SHOULD.test(b.text))) add(b.text, b.page, false);
    } else if (b.kind === "table") {
      const head = b.rows[0] ?? [];
      for (const r of b.rows.slice(1)) { const id = r.find((c) => REQ_ID.test(`${c} `) && c.length < 20), t = r.map((c, i) => (c && c !== id ? (head[i] ? `${head[i]}: ${c}` : c) : "")).filter(Boolean).join("; "); if (id || r.some((c) => MUST.test(c) || SHOULD.test(c))) add(id ? `${id.replace(/\s/g, "")} ${t}` : t, b.page, false, id); }
    } else if (b.kind !== "code") {
      const s = sentences(b.text), first = s[0] ?? "";
      // a statement with its own number, a story and a criterion are kept whole; ordinary text gives only its requirement sentences
      if (REQ_ID.test(first) || STORY.test(first) || CRITERION.test(first)) add(b.text, b.page, b.kind === "item"); else for (const x of s) add(x, b.page, b.kind === "item");
    }
  }
  return { sections, items };
}

/** A plain text or Markdown file is only treated as a requirement document when its name or its content says so; a README is not. */
function plainRequirements(path: string, text: string, few: boolean): DocBlock[] | null {
  const base = path.split("/").pop()!;
  if (!/\.(?:md|markdown|txt|rst|adoc)$/i.test(base) || /^(?:licen[cs]e|copying|notice|changelog|changes|contributing|code_of_conduct|security|authors|history)\b/i.test(base) || text.length > 2_000_000) return null;
  const blocks = markdownBlocks(text), { items } = requirementsOf(blocks);
  const strong = items.filter((i) => i.id || i.type !== "requirement").length;
  const named = /(?:^|[-_. ])(?:spec|specs|specification|requirements?|prd|srs|brief|user[-_ ]?stor(?:y|ies)|acceptance|scope)(?:[-_. ]|$)/i.test(base);
  return (named && items.length >= 1) || strong >= 3 || (few && !/^readme/i.test(base) && items.length >= 3) ? blocks : null;
}

const cap = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);
const plural = (n: number, one: string, many = `${one}s`) => `${n.toLocaleString("en")} ${n === 1 ? one : many}`;

async function describe(path: string, d: DocumentText, out: DocumentAnalysis, taken: Set<string>): Promise<void> {
  const kinds = new Set<string>(), blocks = redactBlocks(d.blocks, kinds);
  const links = d.links.map((l) => ({ ...l, url: clean(l.url, kinds), text: clean(l.text, kinds) })), title = d.title && clean(d.title, kinds);
  const method = `${d.kind}-text`, exact = d.kind === "pdf" ? 0.9 : 1; // the words of a PDF are exact, their order is worked out from positions
  const ev = (e: Pick<Evidence, "summary" | "snippet" | "related"> & { confidence?: number }) => { const id = uid("ev"); out.evidence.push({ id, timestamp: now(), kind: "observed", method, source: path, confidence: exact, ...e }); return id; };
  for (const n of d.notes) out.notes.push(`${path}: ${n}`);
  if (!blocks.length) { ev({ summary: `${LABEL[d.kind]}${d.units ? ` with ${plural(d.units, d.unit ?? "page")}` : ""}: no text could be read`, snippet: d.notes[0] }); out.found.push({ path, kind: d.kind, detail: "no text" }); return; }

  const { sections, items } = requirementsOf(blocks), heads = blocks.filter((b): b is Extract<DocBlock, { kind: "heading" }> => b.kind === "heading"), tables = blocks.filter((b): b is Extract<DocBlock, { kind: "table" }> => b.kind === "table");
  const all = blocks.map((b) => (b.kind === "table" ? b.rows.flat().join(" ") : b.text)), count = all.reduce((n, t) => n + (t.match(/\S+/g)?.length ?? 0), 0);
  const where = (page?: number, section?: string) => { const p = [page !== undefined && d.unit ? `${d.unit} ${page}` : "", section ? `“${cap(section, 60)}”` : ""].filter(Boolean).join(", "); return p ? ` (${p})` : ""; };
  const outline = d.outline.length ? d.outline.map((o) => ({ ...o, title: clean(o.title, kinds) })) : heads.map((h) => ({ title: h.text, level: h.level, page: h.page }));
  const root = ev({ summary: `${LABEL[d.kind]}${title ? ` “${cap(title, 80)}”` : ""}: ${[d.units ? plural(d.units, d.unit ?? "page") : "", plural(count, "word"), heads.length ? plural(heads.length, "heading") : "", items.length ? plural(items.length, "stated requirement") : "", tables.length ? plural(tables.length, "table") : ""].filter(Boolean).join(", ")}`,
    snippet: cap(outline.slice(0, 30).map((o) => `${"  ".repeat(Math.max(0, o.level - 1))}${o.title}${o.page ? ` · ${o.page}` : ""}`).join("\n"), 1_200) || undefined });

  // statements
  const NAME = { requirement: "Requirement", story: "User story", criterion: "Acceptance criterion" } as const, evidenceOf = new Map<Requirement, string>();
  for (const r of items) evidenceOf.set(r, ev({ summary: cap(`${NAME[r.type]}${r.id ? ` ${r.id}` : ""}${where(r.page, sections[r.section]!.heading)}: ${r.text}`, 300), snippet: r.text.length > 200 ? cap(r.text, 600) : undefined, related: [root] }));
  if (items.length >= 1_000) out.notes.push(`${path}: only the first 1,000 stated requirements are listed; the full text is in the stored copy`);
  for (const t of tables.slice(0, 100)) ev({ summary: `Table${where(t.page)}: ${cap(t.rows[0]!.filter(Boolean).join(", "), 160)} (${plural(Math.max(0, t.rows.length - 1), "row")})`, snippet: cap(t.rows.slice(0, 8).map((r) => r.join(" | ")).join("\n"), 600), related: [root] });

  // endpoints and addresses, in every kind of block
  const endpointAt = new Map<number, string[]>(), seenEnd = new Set<string>(), seenUrl = new Set<string>(); let section = 0;
  const addUrl = (u: string, page?: number) => { const v = redactUrl(u.replace(/[).,;:!?\]}*]+$/, "")); if (seenUrl.has(v) || seenUrl.size >= 200) return; seenUrl.add(v); ev({ summary: `Address mentioned${where(page)}: ${cap(v, 200)}`, related: [root] }); };
  blocks.forEach((b, i) => {
    if (b.kind === "heading") section++;
    for (const m of all[i]!.matchAll(ENDPOINT)) {
      const url = m[2]!.replace(/[.:]+$/, ""), key = `${m[1]} ${url}`; if (seenEnd.size >= 500) break;
      const list = endpointAt.get(section) ?? []; if (!list.includes(key)) list.push(key); endpointAt.set(section, list);
      if (seenEnd.has(key)) continue; seenEnd.add(key);
      const e: Endpoint = { url, method: m[1], kind: "rest", foundIn: path, evidence: ev({ summary: `Endpoint named in the document${where(b.page, sections[section]!.heading)}: ${key}`, related: [root] }) }; out.endpoints.push(e);
    }
    for (const m of all[i]!.matchAll(URL_RE)) addUrl(m[0], b.page);
  });
  for (const l of links) if (/^https?:/i.test(l.url)) addUrl(l.url, l.page);

  // a heading with several statements under it is probably one feature: a grouping of ours, so it is inferred
  const groups = new Map<number, Requirement[]>();
  for (const r of items) { const of = sections[r.section]!.of; groups.set(of, [...(groups.get(of) ?? []), r]); }
  let n = 0;
  for (const [of, rs] of groups) {
    const s = sections[of]!; if (!s.heading || rs.length < 2 || n >= 60) continue; n++;
    const name = cap(s.heading.replace(/^(?:\d+(?:\.\d+)*\.?|[A-Z]\.|[IVX]+\.)\s+/, ""), 80), line = (r: Requirement) => cap(`${r.id ? `${r.id}: ` : ""}${r.text}`, 400);
    const story = rs.find((r) => r.type === "story"), reqs = rs.filter((r) => r.type === "requirement"), crit = rs.filter((r) => r.type === "criterion");
    out.features.push({
      id: `ft_${hashStr(`doc:${path}:${of}:${s.heading}`).slice(0, 10)}`, name, category: "Written requirement", description: `${[reqs.length && plural(reqs.length, "requirement"), rs.length - reqs.length - crit.length && plural(rs.length - reqs.length - crit.length, "user story", "user stories"), crit.length && plural(crit.length, "acceptance criterion", "acceptance criteria")].filter(Boolean).join(", ")} in ${path}${where(s.page)}: ${cap((story ?? rs[0]!).text, 140)}`,
      pages: [], files: [path], evidence: [root, ...rs.slice(0, 11).map((r) => evidenceOf.get(r)!)], confidence: 0.6, provenance: "inferred",
      spec: { purpose: cap(story?.text ?? `${name}, as described in ${path}${where(s.page)}.`, 400), inputs: [], outputs: reqs.slice(0, 40).map(line), states: [], transitions: crit.slice(0, 30).map(line), dependencies: [...new Set(sections.flatMap((x, i) => (x.of === of ? endpointAt.get(i) ?? [] : [])))].slice(0, 20), errorStates: [], accessibility: [],
        hypotheses: ["That these statements form one feature is inferred from the document's headings.", "The document says what is wanted; whether anything already works this way was not observed."] },
    });
  }

  // the text itself, for search and questions
  if (d.kind !== "requirements") {
    let content = clean(documentMarkdown({ ...d, title, blocks, links }, path), kinds); const truncated = content.length > MAX_STORED;
    if (truncated) { content = `${content.slice(0, MAX_STORED)}\n\n(The rest of the text is not stored.)\n`; out.notes.push(`${path}: only the first ${MAX_STORED.toLocaleString("en")} characters of its text are stored`); }
    const stem = path.replace(/\.\w+$/, ""), name = [`documents/${stem}.md`, `documents/${path}.md`].find((p) => !taken.has(p)) ?? `documents/${path}-${uid("d")}.md`; taken.add(name);
    out.files.push({ path: name, language: "Markdown", bytes: new TextEncoder().encode(content).length, lines: content.split("\n").length, hash: await sha256(content), provenance: "reconstructed", origin: path, content, ...(truncated ? { truncated } : {}), ...(kinds.size ? { redacted: [...kinds] } : {}) });
  }
  if (kinds.size) { const f: Finding = { id: uid("fd"), area: "security", severity: "medium", title: `Secret-shaped value in ${path}`, detail: `${[...kinds].join(", ")} pattern in the document's text. The value is not stored; check it and replace it if it is live.`, evidence: [root] }; out.findings.push(f); }
  out.found.push({ path, kind: d.kind, detail: [d.units ? plural(d.units, d.unit ?? "page") : "", plural(count, "word"), plural(items.length, "requirement")].filter(Boolean).join(", ") });
}

/** Read every requirement document among the supplied files. Other files are ignored (they remain ordinary source). */
export async function analyzeDocuments(inputs: InputFile[], o: { signal?: AbortSignal; onProgress?: (message: string) => void; maxMs?: number } = {}): Promise<DocumentAnalysis> {
  const out: DocumentAnalysis = { found: [], endpoints: [], dependencies: [], features: [], findings: [], evidence: [], technologies: [], thirdParties: [], notes: [], files: [] };
  const started = Date.now(), maxMs = o.maxMs ?? MAX_MS, taken = new Set(inputs.map((f) => f.path)), late: string[] = [];
  let docs = 0;
  for (const f of inputs) {
    if (SKIP_DIR.test(f.path)) continue;
    if (isOldOffice(f.path, f.data)) { out.notes.push(`${f.path}: the old binary Office format is not read; save it as .docx, .xlsx or .pptx and add that`); continue; }
    const kind = documentKind(f.path, f.data), plain = kind || !/\.(?:md|markdown|txt|rst|adoc)$/i.test(f.path) || f.data.length > 2_000_000 ? null : plainRequirements(f.path, dec.decode(f.data), inputs.length <= 5);
    if (!kind && !plain) continue;
    const left = maxMs - (Date.now() - started);
    if (docs >= MAX_DOCS || left <= 0) { late.push(f.path); continue; }
    docs++;
    o.onProgress?.(`Reading ${f.path} (${formatBytes(f.data.length)})…`);
    await new Promise<void>((r) => setTimeout(r, 0));
    if (o.signal?.aborted) throw new DOMException("Aborted", "AbortError");
    const d: DocumentText | null = plain ? { kind: "requirements", unit: null, units: 0, blocks: plain, links: [], outline: [], notes: [] } : await readDocument(f.path, f.data, { signal: o.signal, pdf: { maxMs: Math.min(90_000, left) } });
    try { if (d) await describe(f.path, d, out, taken); } catch (e) { out.notes.push(`${f.path}: it was read, but its text could not be analysed (${(e as Error).message.slice(0, 100)})`); }
  }
  if (late.length) out.notes.push(`${plural(late.length, "more document")} not read because of the limits of ${MAX_DOCS} documents and ${Math.round(maxMs / 1000)} seconds: ${late.slice(0, 5).join(", ")}${late.length > 5 ? "…" : ""}`);
  return out;
}
