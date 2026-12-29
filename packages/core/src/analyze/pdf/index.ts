/**
 * The text of a PDF, without any library: structure (document.ts), decryption with an empty password (crypt.ts), filters,
 * fonts, content streams and layout. Input is hostile: a damaged or booby-trapped file ends in `notes`, never in an exception.
 */
import { Reader } from "./content.js";
import { NeedsPassword } from "./crypt.js";
import { PdfDoc } from "./document.js";
import { textString } from "./encodings.js";
import { dropRunning, pageItems, toBlocks, type Item } from "./layout.js";
import { PdfRef, PdfString, type PdfDict, type PdfObj } from "./objects.js";
import { PdfBudget, PdfError, PdfLimitError, type DocBlock, type PdfLimits } from "./types.js";

export type { DocBlock, PdfLimits } from "./types.js";
export { PDF_LIMITS } from "./types.js";

export interface PdfText {
  /** "text": there is a text layer. "pictures": pages without text. "locked": needs a password. "unreadable": broken, or not a PDF. */
  status: "text" | "pictures" | "locked" | "unreadable";
  version?: string;
  /** Pages in the file, and pages whose content was read. */
  pages: number; read: number;
  blocks: DocBlock[];
  info: { title?: string; author?: string; subject?: string; keywords?: string; creator?: string; producer?: string; created?: string };
  outline: { title: string; level: number; page?: number }[];
  links: { url: string; text: string; page: number }[];
  images: number;
  /** Page numbers that hold pictures and no text. */
  picturePages: number[];
  encrypted: boolean;
  /** What was not read, and why, in plain words. */
  notes: string[];
}

export interface PdfOptions { limits?: Partial<PdfLimits>; signal?: AbortSignal; onPage?: (page: number, pages: number) => void }

const empty = (status: PdfText["status"], notes: string[]): PdfText => ({ status, pages: 0, read: 0, blocks: [], info: {}, outline: [], links: [], images: 0, picturePages: [], encrypted: status === "locked", notes });

export async function extractPdf(bytes: Uint8Array, o: PdfOptions = {}): Promise<PdfText> {
  const budget = new PdfBudget(o.limits, o.signal);
  if (bytes.length > budget.limits.maxBytes) return empty("unreadable", [`it is larger than ${Math.round(budget.limits.maxBytes / 1e6)} MB; its text was not read`]);
  const head = headerAt(bytes);
  if (head < 0) return empty("unreadable", ["it does not start like a PDF"]);
  try {
    if (o.signal?.aborted) throw new DOMException("Aborted", "AbortError");
    return await read(new PdfDoc(head ? bytes.subarray(head) : bytes, budget), budget, o, /^%PDF-(\d\.\d)/.exec(String.fromCharCode(...bytes.subarray(head, head + 8)))?.[1]);
  } catch (e) {
    if ((e as Error).name === "AbortError") throw e;
    if (e instanceof NeedsPassword) return empty("locked", ["it needs a password to open; its text was not read. Save a copy without the password and add that instead"]);
    return empty("unreadable", [`it could not be read: ${e instanceof PdfError || e instanceof PdfLimitError ? e.message : "its structure is damaged"}`]);
  }
}

/** "%PDF-", which some programs put a few bytes into the file. */
function headerAt(b: Uint8Array): number { for (let i = 0; i < Math.min(b.length - 4, 1_024); i++) if (b[i] === 0x25 && b[i + 1] === 0x50 && b[i + 2] === 0x44 && b[i + 3] === 0x46) return i; return -1; }

const s = (n: number, one: string, many = `${one}s`) => `${n.toLocaleString("en")} ${n === 1 ? one : many}`;
/** "1–3, 7" */
export function pageRanges(ns: number[]): string {
  const out: string[] = [];
  for (let i = 0; i < ns.length;) { let j = i; while (ns[j + 1] === ns[j]! + 1) j++; out.push(j > i ? `${ns[i]}–${ns[j]}` : `${ns[i]}`); i = j + 1; if (out.length === 12 && i < ns.length) { out.push("…"); break; } }
  return out.join(", ");
}

async function read(doc: PdfDoc, budget: PdfBudget, o: PdfOptions, version?: string): Promise<PdfText> {
  const { list, total } = doc.pages(), reader = new Reader(doc), notes: string[] = [];
  const pages: { page: number; items: Item[] }[] = [], links: PdfText["links"] = [], pictures: number[] = [], failed: number[] = [], problems = new Set<string>();
  let images = 0, unmapped = 0, glyphs = 0, hidden = 0, runs = 0, outside = 0, rtl = false, stop = "";
  if (!list.length) return { ...empty("unreadable", ["no pages were found in it"]), encrypted: doc.encrypted };
  for (const [i, p] of list.entries()) {
    try {
      const c = await reader.page(p), items = pageItems(c);
      images += c.images; unmapped += c.unmapped; glyphs += c.glyphs; hidden += c.hidden; outside += c.outside; runs += c.runs.length;
      for (const f of c.fontProblems) problems.add(f);
      if (c.error) failed.push(i + 1);
      if (!c.glyphs && c.images) pictures.push(i + 1);
      rtl ||= c.runs.some((r) => r.glyphs.some((g) => /[\u0590-\u08ff\ufb1d-\ufdff\ufe70-\ufefc]/.test(g.t)));
      pages.push({ page: i + 1, items });
      if (links.length < 5_000) for (const l of reader.links(p, c)) links.push({ ...l, page: i + 1 });
    } catch (e) {
      if (e instanceof PdfLimitError) { stop = e.message; break; }
      if (e instanceof PdfError || e instanceof RangeError || e instanceof TypeError) failed.push(i + 1); else throw e;
    }
    o.onPage?.(i + 1, list.length);
  }
  const running = dropRunning(pages.map((p) => p.items)), blocks = toBlocks(pages);
  const status = blocks.length ? "text" : images ? "pictures" : glyphs ? "unreadable" : "pictures";

  if (stop) notes.push(`reading stopped after page ${pages.length} of ${total}: ${stop}`);
  else if (total > list.length) notes.push(`only the first ${list.length.toLocaleString("en")} of ${total.toLocaleString("en")} pages were read`);
  if (doc.rebuilt) notes.push("its index is damaged; the contents were found by scanning the file, so parts may be missing or out of date");
  if (!blocks.length && !stop && !(glyphs && (unmapped || pictures.length))) notes.push(images ? "this PDF is pictures; there is no text layer to read. Run text recognition (OCR) on it first" : "its pages hold no text");
  else if (pictures.length) notes.push(`${pictures.length === 1 ? "page" : "pages"} ${pageRanges(pictures)} ${pictures.length === 1 ? "is a picture" : "are pictures"} without a text layer`);
  if (unmapped) notes.push(`${s(unmapped, "character")} of ${glyphs.toLocaleString("en")} could not be turned into text${problems.size ? ` (${[...problems].slice(0, 3).join("; ")})` : ""}`);
  if (hidden && hidden >= runs * 0.5 && images) notes.push("its text layer is invisible text behind pictures, which usually comes from text recognition and can contain mistakes");
  else if (hidden) notes.push(`${s(hidden, "piece")} of its text ${hidden === 1 ? "is" : "are"} invisible on the page`);
  if (outside) notes.push(`${s(outside, "piece")} of text outside the visible page ${outside === 1 ? "was" : "were"} left out`);
  if (failed.length) notes.push(`${failed.length === 1 ? "page" : "pages"} ${pageRanges(failed)} could only be read in part`);
  if (running) notes.push("headers, footers and page numbers that repeat on most pages are kept once");
  if (rtl) notes.push("it contains right-to-left text, whose letters may come out in reverse order");
  notes.push(...budget.notes);
  return { status, version, pages: total, read: pages.length, blocks, info: info(doc), outline: safe(() => outline(doc, list), []), links, images, picturePages: pictures, encrypted: doc.encrypted, notes };
}

const safe = <T>(f: () => T, d: T): T => { try { return f(); } catch { return d; } };

function info(doc: PdfDoc): PdfText["info"] {
  return safe(() => {
    const d = doc.dict(doc.trailer.get("Info")), out: Record<string, string> = {};
    for (const [k, key] of [["Title", "title"], ["Author", "author"], ["Subject", "subject"], ["Keywords", "keywords"], ["Creator", "creator"], ["Producer", "producer"], ["CreationDate", "created"]] as const) {
      const v = doc.get(d?.get(k)); if (!(v instanceof PdfString)) continue;
      const t = textString(v.bytes).replace(/\s+/g, " ").trim().slice(0, 500), date = /^D:(\d{4})(\d\d)?(\d\d)?/.exec(t);
      if (t && !/^\(?(?:anonymous|unspecified|untitled)\)?$/i.test(t)) out[key] = key === "created" ? (date ? [date[1], date[2], date[3]].filter(Boolean).join("-") : t.slice(0, 40)) : t;
    }
    return out;
  }, {});
}

/** Bookmarks, in order, with the page they lead to when that can be told. */
function outline(doc: PdfDoc, list: { dict: PdfDict; num: number }[]): PdfText["outline"] {
  const out: PdfText["outline"] = [], byDict = new Map(list.map((p, i) => [p.dict, i + 1])), seen = new Set<PdfDict>();
  let names: Map<string, PdfObj> | null = null;
  const target = (d: PdfDict): number | undefined => {
    let v = doc.get(d.get("Dest") ?? doc.dict(d.get("A"))?.get("D"));
    const key = v instanceof PdfString ? textString(v.bytes) : v && typeof v === "object" && "name" in v ? v.name : null;
    if (key !== null) { names ??= destinations(doc); v = doc.get(names.get(key)); if (v instanceof Map) v = doc.get(v.get("D")); }
    const page = Array.isArray(v) ? v[0] : null;
    return page instanceof PdfRef ? byDict.get(doc.dict(page) ?? new Map()) : typeof page === "number" && page >= 0 && page < list.length ? page + 1 : undefined;
  };
  const stack: { o: PdfObj | undefined; level: number }[] = [{ o: doc.dict(doc.root()?.get("Outlines"))?.get("First"), level: 1 }];
  while (stack.length && out.length < 5_000) {
    const { o, level } = stack.pop()!, d = doc.dict(o); if (!d || seen.has(d)) continue; seen.add(d);
    const t = doc.get(d.get("Title")), title = t instanceof PdfString ? textString(t.bytes).replace(/\s+/g, " ").trim().slice(0, 300) : "";
    if (title) out.push({ title, level, page: target(d) });
    if (d.has("Next")) stack.push({ o: d.get("Next"), level });
    if (d.has("First") && level < 20) stack.push({ o: d.get("First"), level: level + 1 });
  }
  return out;
}

/** Named destinations: the old dictionary and the name tree. */
function destinations(doc: PdfDoc): Map<string, PdfObj> {
  const out = new Map<string, PdfObj>(doc.dict(doc.root()?.get("Dests")) ?? []), seen = new Set<PdfDict>();
  const stack: (PdfObj | undefined)[] = [doc.dict(doc.root()?.get("Names"))?.get("Dests")]; let left = 200_000;
  while (stack.length && out.size < 50_000 && seen.size < 50_000) {
    const d = doc.dict(stack.pop()); if (!d || seen.has(d)) continue; seen.add(d);
    const n = doc.array(d.get("Names")); for (let i = 0; i + 1 < n.length && left-- > 0; i += 2) { const k = doc.get(n[i]); if (k instanceof PdfString) out.set(textString(k.bytes), n[i + 1]!); }
    for (const k of doc.array(d.get("Kids"))) { if (left-- <= 0) break; stack.push(k); }
  }
  return out;
}
