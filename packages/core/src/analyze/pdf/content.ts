/** Content streams (ISO 32000-1, 8 and 9): follow the text operators and note where each piece of text lands on the page. */
import { cleanText, PdfFont } from "./fonts.js";
import { textString } from "./encodings.js";
import type { PdfDoc, PdfPageRef } from "./document.js";
import { END, isSpace, Lexer, PdfName, PdfOp, PdfStream, PdfString, type PdfDict, type PdfObj } from "./objects.js";
import { PdfError, PdfLimitError } from "./types.js";

type Matrix = [number, number, number, number, number, number];
const ID: Matrix = [1, 0, 0, 1, 0, 0];
const times = (m: Matrix, n: Matrix): Matrix => [m[0] * n[0] + m[1] * n[2], m[0] * n[1] + m[1] * n[3], m[2] * n[0] + m[3] * n[2], m[2] * n[1] + m[3] * n[3], m[4] * n[0] + m[5] * n[2] + n[4], m[4] * n[1] + m[5] * n[3] + n[5]];

/** Text drawn in one go. x grows to the right and y downwards, in points, in the direction the text reads (`dir` degrees). */
export interface Run { x0: number; x1: number; y: number; size: number; bold: boolean; dir: number; /** each glyph's text and where it starts */ glyphs: { t: string; x: number }[] }
/** A drawn upright line, such as a table border. */
export interface Rule { x: number; y0: number; y1: number }
export interface PageContent { runs: Run[]; rules: Rule[]; width: number; height: number; images: number; /** glyphs whose font gives no text for them */ unmapped: number; fontProblems: string[]; hidden: number; outside: number; glyphs: number; toPage: Matrix; error?: string }

interface TextState { font: PdfFont | null; size: number; charSpace: number; wordSpace: number; stretch: number; leading: number; rise: number; mode: number }
const MAX_FORM_DEPTH = 12, MAX_RUNS = 100_000, MAX_GLYPHS = 1_000_000, MAX_SAVED = 1_000, MAX_RULES = 2_000;

export class Reader {
  private readonly fonts = new Map<PdfDict, PdfFont>();
  private readonly forms = new Map<PdfStream, Uint8Array>();
  constructor(private readonly doc: PdfDoc) {}

  private font(resources: PdfDict, name: string): PdfFont | null {
    const d = this.doc.dict(this.doc.dict(resources.get("Font"))?.get(name)); return d ? this.fontOf(d) : null;
  }
  private fontOf(d: PdfDict): PdfFont { let f = this.fonts.get(d); if (!f) this.fonts.set(d, (f = new PdfFont(this.doc, d))); return f; }

  async page(p: PdfPageRef): Promise<PageContent> {
    const [x0, y0, x1, y1] = p.box, w = x1 - x0, h = y1 - y0;
    // page space with the origin at the top left, y downwards, after the page's own rotation
    const toPage: Matrix = p.rotate === 90 ? [0, 1, 1, 0, -y0, -x0] : p.rotate === 180 ? [-1, 0, 0, 1, x1, -y0] : p.rotate === 270 ? [0, -1, -1, 0, y1, x1] : [1, 0, 0, -1, -x0, y1];
    const out: PageContent = { runs: [], rules: [], width: p.rotate % 180 ? h : w, height: p.rotate % 180 ? w : h, images: 0, unmapped: 0, fontProblems: [], hidden: 0, outside: 0, glyphs: 0, toPage };
    const contents = this.doc.get(p.dict.get("Contents")), parts = contents instanceof PdfStream ? [contents] : Array.isArray(contents) ? contents.map(this.doc.get).filter((s): s is PdfStream => s instanceof PdfStream) : [];
    // the parts are one program: an operator may even be split between two of them
    const data: Uint8Array[] = [];
    for (const s of parts.slice(0, 10_000)) try { data.push(this.doc.data(s), new Uint8Array([10])); } catch (e) { if (e instanceof PdfLimitError) throw e; out.error = (e as Error).message; }
    const all = new Uint8Array(data.reduce((n, d) => n + d.length, 0)); let at = 0; for (const d of data) { all.set(d, at); at += d.length; }
    await this.run(all, p.resources, toPage, 0, out);
    await this.filledIn(p, out);
    return out;
  }

  /** What was typed into form fields, and text notes: annotations draw these on top of the page, so they are not in the page's own content. */
  private async filledIn(p: PdfPageRef, out: PageContent): Promise<void> {
    const { doc } = this, nums = (o: PdfObj | undefined) => doc.array(o).slice(0, 6).map((x) => doc.num(x) ?? 0);
    for (const a of doc.array(p.dict.get("Annots")).slice(0, 5_000)) {
      if (doc.budget.due()) await doc.budget.yield();
      const d = doc.dict(a), kind = d && doc.name(d.get("Subtype")); if (!d || (kind !== "Widget" && kind !== "FreeText")) continue;
      const rect = nums(d.get("Rect")); if (rect.length !== 4 || (doc.num(d.get("F")) ?? 0) & 34) continue; // 34: hidden, or not shown on a screen
      const [x0, y0, x1, y1] = [Math.min(rect[0]!, rect[2]!), Math.min(rect[1]!, rect[3]!), Math.max(rect[0]!, rect[2]!), Math.max(rect[1]!, rect[3]!)];
      let look = doc.get(doc.dict(d.get("AP"))?.get("N")); const state = doc.name(d.get("AS")), before = out.runs.length;
      if (look instanceof Map) look = state ? doc.get(look.get(state)) : null; // a check box has one appearance for each state
      if (look instanceof PdfStream) {
        // the appearance's box, turned by its matrix, is fitted into the annotation's rectangle (ISO 32000-1, 12.5.5)
        const box = nums(look.dict.get("BBox")), own = nums(look.dict.get("Matrix")), m = (own.length === 6 ? own : ID) as Matrix, corners = box.length === 4 ? [point(m, box[0]!, box[1]!), point(m, box[2]!, box[1]!), point(m, box[0]!, box[3]!), point(m, box[2]!, box[3]!)] : [];
        const xs = corners.map((c) => c[0]), ys = corners.map((c) => c[1]), bx = Math.min(...xs), by = Math.min(...ys), w = Math.max(...xs) - bx, h = Math.max(...ys) - by;
        const fit: Matrix = [(x1 - x0) / w, 0, 0, (y1 - y0) / h, x0 - (bx * (x1 - x0)) / w, y0 - (by * (y1 - y0)) / h];
        const resources = doc.dict(look.dict.get("Resources")) ?? doc.dict(doc.dict(doc.root()?.get("AcroForm"))?.get("DR")) ?? p.resources;
        if (w > 0 && h > 0) try { await this.run(this.form(look), resources, times(times(m, fit), out.toPage), 1, out); } catch (e) { if (!(e instanceof PdfError)) throw e; out.error = e.message; }
      }
      if (out.runs.length > before || kind !== "Widget") continue;
      // some programs save the value and leave drawing it to the viewer
      const field = (key: string) => { let at: PdfDict | null = d; for (let i = 0; at && i < 20; i++) { const v = doc.get(at.get(key)); if (v !== null && v !== undefined) return v; at = doc.dict(at.get("Parent")); } return null; };
      const type = field("FT"), v = field("V"), flags = field("Ff"); if (!(type instanceof PdfName) || !/^(?:Tx|Ch)$/.test(type.name) || (typeof flags === "number" && flags & 8_192)) continue; // 8192: a password
      const text = cleanText((Array.isArray(v) ? v.slice(0, 100) : [v]).map((x) => (x instanceof PdfString ? textString(x.bytes) : "")).join(", ").replace(/[\r\n]+/g, " ")).trim(); if (!text || out.runs.length >= MAX_RUNS) continue;
      const [ax, ay] = point(out.toPage, x0, y0), [bx, by] = point(out.toPage, x1, y1), size = Math.min(12, Math.max(4, Math.abs(by - ay) * 0.7)), left = Math.min(ax, bx);
      out.glyphs += text.length; out.runs.push({ x0: left, x1: left + text.length * size * 0.5, y: Math.max(ay, by) - size * 0.3, size, bold: false, dir: 0, glyphs: [...text].map((t, i) => ({ t, x: left + i * size * 0.5 })) });
    }
  }

  private async run(data: Uint8Array, resources: PdfDict, start: Matrix, depth: number, out: PageContent): Promise<void> {
    const { doc } = this, { budget } = doc, lx = new Lexer(data);
    let ctm = start, tm = ID, line = ID;
    let t: TextState = { font: null, size: 0, charSpace: 0, wordSpace: 0, stretch: 1, leading: 0, rise: 0, mode: 0 };
    const saved: { ctm: Matrix; t: TextState }[] = [];
    const marks: { actual: string | null; used: boolean }[] = []; let actual: { actual: string | null; used: boolean } | null = null;
    let args: PdfObj[] = [];
    // the current path, only as far as upright lines go: each edge, and the box around each part of it
    let edges: Rule[] = [], boxes: { x0: number; x1: number; y0: number; y1: number }[] = [], pen: readonly [number, number] = [0, 0];
    const to = (x: number, y: number, draw: boolean) => {
      const p = point(ctm, x, y), box = boxes[boxes.length - 1];
      if (draw && Math.abs(p[0] - pen[0]) < 0.5 && Math.abs(p[1] - pen[1]) > 4 && edges.length < MAX_RULES) edges.push({ x: p[0], y0: Math.min(p[1], pen[1]), y1: Math.max(p[1], pen[1]) });
      if (draw && box) { box.x0 = Math.min(box.x0, p[0]); box.x1 = Math.max(box.x1, p[0]); box.y0 = Math.min(box.y0, p[1]); box.y1 = Math.max(box.y1, p[1]); } else if (boxes.length < MAX_RULES) boxes.push({ x0: p[0], x1: p[0], y0: p[1], y1: p[1] });
      pen = p;
    };
    const paint = (stroke: boolean, fill: boolean) => {
      if (stroke) out.rules.push(...edges.slice(0, MAX_RULES - out.rules.length));
      else if (fill) for (const b of boxes) if (b.x1 - b.x0 <= 2 && b.y1 - b.y0 > 4 && out.rules.length < MAX_RULES) out.rules.push({ x: (b.x0 + b.x1) / 2, y0: b.y0, y1: b.y1 }); // a border drawn as a thin box
      edges = []; boxes = [];
    };
    const n = (i: number) => { const v = args[i]; return typeof v === "number" ? v : 0; };
    const matrix = (): Matrix => [n(0), n(1), n(2), n(3), n(4), n(5)];
    const move = (x: number, y: number) => { line = times([1, 0, 0, 1, x, y], line); tm = line; };

    const show = (b: Uint8Array) => {
      const f = t.font;
      if (!f) { out.unmapped += b.length; return; }
      if (f.problem && !out.fontProblems.includes(f.problem) && out.fontProblems.length < 20) out.fontProblems.push(f.problem);
      const m = times(times([t.size * t.stretch, 0, 0, t.size, 0, t.rise], tm), ctm);
      const size = Math.hypot(m[2], m[3]), along = Math.hypot(m[0], m[1]);
      const angle = Math.atan2(m[1], m[0]), dir = Math.round((angle * 180) / Math.PI), cos = Math.cos(angle), sin = Math.sin(angle);
      const x = m[4] * cos + m[5] * sin, y = -m[4] * sin + m[5] * cos, perUnit = t.size ? along / Math.abs(t.size * t.stretch || 1) : 0;
      let adv = 0; const glyphs: Run["glyphs"] = [];
      for (const g of f.glyphs(b)) {
        if (++out.glyphs > MAX_GLYPHS) throw new PdfError("the page holds more than 1,000,000 characters");
        if (g.text) { if (!actual || actual.actual === null) glyphs.push({ t: g.text, x: x + adv * perUnit }); } else if (!g.space) out.unmapped++;
        adv += (g.width * t.size + t.charSpace + (g.space ? t.wordSpace : 0)) * t.stretch;
      }
      if (actual?.actual && !actual.used) { actual.used = true; glyphs.push({ t: actual.actual, x }); }
      tm = times([1, 0, 0, 1, adv, 0], tm);
      if (!glyphs.length || !(size > 0.1 && size < 5_000) || !Number.isFinite(x + y + adv)) return;
      if (m[4] < -size || m[4] > out.width + size || m[5] < -size || m[5] > out.height + size) { out.outside++; return; }
      if (out.runs.length >= MAX_RUNS) throw new PdfError("the page holds more than 100,000 pieces of text");
      if (t.mode === 3) out.hidden++;
      out.runs.push({ x0: x, x1: x + Math.max(0, adv * perUnit), y, size, bold: f.bold || t.mode === 2, dir: dir === -180 ? 180 : dir, glyphs });
    };

    for (;;) {
      if (budget.due()) await budget.yield();
      let v: ReturnType<Lexer["next"]>;
      try { v = lx.next(); } catch (e) { out.error = (e as Error).message; return; }
      if (v === END) return;
      if (!(v instanceof PdfOp)) { if (args.length < 256) args.push(v); continue; }
      budget.op();
      switch (v.op) {
        case "q": if (saved.length < MAX_SAVED) saved.push({ ctm, t }); break;
        case "Q": { const s = saved.pop(); if (s) ({ ctm, t } = s); break; }
        case "cm": ctm = times(matrix(), ctm); break;
        case "m": to(n(0), n(1), false); break;
        case "l": to(n(0), n(1), true); break;
        case "re": to(n(0), n(1), false); to(n(0) + n(2), n(1), true); to(n(0) + n(2), n(1) + n(3), true); to(n(0), n(1) + n(3), true); to(n(0), n(1), true); break;
        case "S": case "s": case "B": case "B*": case "b": case "b*": paint(true, true); break;
        case "f": case "F": case "f*": paint(false, true); break;
        case "n": paint(false, false); break;
        case "BT": tm = line = ID; break;
        case "Tf": { const name = args[0]; t = { ...t, font: name instanceof PdfName ? this.font(resources, name.name) : null, size: n(1) }; break; }
        case "gs": { const name = args[0], g = name instanceof PdfName ? doc.dict(doc.dict(resources.get("ExtGState"))?.get(name.name)) : null, f = g ? doc.array(g.get("Font")) : [], d = doc.dict(f[0]); if (d) t = { ...t, font: this.fontOf(d), size: doc.num(f[1]) ?? t.size }; break; }
        case "Tc": t = { ...t, charSpace: n(0) }; break;
        case "Tw": t = { ...t, wordSpace: n(0) }; break;
        case "Tz": t = { ...t, stretch: n(0) / 100 }; break;
        case "TL": t = { ...t, leading: n(0) }; break;
        case "Ts": t = { ...t, rise: n(0) }; break;
        case "Tr": t = { ...t, mode: n(0) }; break;
        case "Td": move(n(0), n(1)); break;
        case "TD": t = { ...t, leading: -n(1) }; move(n(0), n(1)); break;
        case "Tm": tm = line = matrix(); break;
        case "T*": move(0, -t.leading); break;
        case "Tj": if (args[0] instanceof PdfString) show(args[0].bytes); break;
        case "'": move(0, -t.leading); if (args[0] instanceof PdfString) show(args[0].bytes); break;
        case '"': t = { ...t, wordSpace: n(0), charSpace: n(1) }; move(0, -t.leading); if (args[2] instanceof PdfString) show(args[2].bytes); break;
        case "TJ": if (Array.isArray(args[0])) for (const x of args[0]) { if (x instanceof PdfString) show(x.bytes); else if (typeof x === "number") tm = times([1, 0, 0, 1, (-x / 1000) * t.size * t.stretch, 0], tm); } break;
        case "BMC": case "BDC": {
          let props = args[1] instanceof PdfName ? doc.dict(doc.dict(resources.get("Properties"))?.get(args[1].name)) : args[1] instanceof Map ? args[1] : null; if (v.op === "BMC") props = null;
          const a = props ? doc.get(props.get("ActualText")) : null, m = { actual: a instanceof PdfString ? cleanText(textString(a.bytes)) : null, used: false };
          if (marks.length < MAX_SAVED) marks.push(m);
          if (m.actual !== null && !actual) actual = m; // the outermost one speaks for everything inside it
          break;
        }
        case "EMC": if (marks.pop() === actual) actual = null; break;
        case "BI": out.images++; if (!skipInlineImage(lx)) return; break;
        case "Do": {
          const name = args[0], x = name instanceof PdfName ? doc.get(doc.dict(resources.get("XObject"))?.get(name.name)) : null;
          if (!(x instanceof PdfStream)) break;
          const kind = doc.name(x.dict.get("Subtype"));
          if (kind === "Image") out.images++;
          else if (kind === "Form" && depth < MAX_FORM_DEPTH) {
            const m = doc.array(x.dict.get("Matrix")).map((k) => doc.num(k) ?? 0);
            try { await this.run(this.form(x), doc.dict(x.dict.get("Resources")) ?? resources, m.length === 6 ? times(m as Matrix, ctm) : ctm, depth + 1, out); } catch (e) { if (!(e instanceof PdfError)) throw e; out.error = e.message; }
          }
          break;
        }
      }
      args = [];
    }
  }

  /** A form is often drawn on every page (a letterhead), so small ones are unpacked once. */
  private form(x: PdfStream): Uint8Array {
    let d = this.forms.get(x); if (!d) { d = this.doc.data(x); if (d.length < 1_000_000 && this.forms.size < 200) this.forms.set(x, d); }
    return d;
  }

  /** Web links on the page, with the text under them. */
  links(p: PdfPageRef, c: PageContent): { url: string; text: string }[] {
    const { doc } = this, out: { url: string; text: string }[] = [];
    for (const a of doc.array(p.dict.get("Annots")).slice(0, 1_000)) {
      const d = doc.dict(a); if (!d || doc.name(d.get("Subtype")) !== "Link") continue;
      const uri = doc.get(doc.dict(d.get("A"))?.get("URI")); if (!(uri instanceof PdfString)) continue;
      const r = doc.array(d.get("Rect")).map((x) => doc.num(x) ?? 0); if (r.length !== 4) continue;
      const [ax, ay] = point(c.toPage, r[0]!, r[1]!), [bx, by] = point(c.toPage, r[2]!, r[3]!);
      const left = Math.min(ax, bx) - 1, right = Math.max(ax, bx), top = Math.min(ay, by), bottom = Math.max(ay, by) + 1;
      let text = "", lastY = NaN;
      for (const run of c.runs) if (run.dir === 0 && run.y > top && run.y <= bottom && run.x1 > left && run.x0 < right) { const t = run.glyphs.filter((g) => g.x >= left && g.x < right).map((g) => g.t).join(""); if (t && text.length < 500) text = text && run.y !== lastY ? `${text} ${t}` : text + t; lastY = run.y; }
      out.push({ url: textString(uri.bytes).trim().slice(0, 2_000), text: text.replace(/\s+/g, " ").trim().slice(0, 300) });
    }
    return out;
  }
}
const point = (m: Matrix, x: number, y: number) => [x * m[0] + y * m[2] + m[4], x * m[1] + y * m[3] + m[5]] as const;

/** Step over `BI … ID <bytes> EI`. The bytes can hold anything, so `EI` only counts with white space around it and readable text after it. */
function skipInlineImage(lx: Lexer): boolean {
  for (let i = 0; i < 200; i++) { const v = lx.next(); if (v === END) return false; if (v instanceof PdfOp && v.op === "ID") break; }
  const b = lx.buf;
  for (let i = lx.pos + 1; i + 2 < b.length + 1; i++) {
    if (b[i] !== 0x45 || b[i + 1] !== 0x49 || !isSpace(b[i - 1]) || !(i + 2 >= b.length || isSpace(b[i + 2]))) continue;
    if (b.subarray(i + 2, i + 12).every((c) => isSpace(c) && c !== 0 || (c >= 32 && c < 127))) { lx.pos = i + 2; return true; }
  }
  return false;
}
