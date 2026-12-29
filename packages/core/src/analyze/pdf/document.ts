/** The file structure (ISO 32000-1, 7.5): cross-reference tables and streams, object streams, hybrid files, and a rebuild by scanning when those are broken. */
import { Decryptor, NeedsPassword } from "./crypt.js";
import { decodeStream } from "./filters.js";
import { END, isRegular, isSpace, Lexer, PdfName, PdfOp, PdfRef, PdfStream, PdfString, type PdfDict, type PdfObj } from "./objects.js";
import { PdfError, PdfLimitError, type PdfBudget } from "./types.js";

type Entry = { at: number; gen: number } | { inside: number };
export interface PdfPageRef { dict: PdfDict; num: number; resources: PdfDict; rotate: number; box: [number, number, number, number] }

const OBJ = [0x6f, 0x62, 0x6a], STREAM = [0x73, 0x74, 0x72, 0x65, 0x61, 0x6d], ENDSTREAM = [0x65, 0x6e, 0x64, ...STREAM], STARTXREF = [..."startxref"].map((c) => c.charCodeAt(0)), TRAILER = [..."trailer"].map((c) => c.charCodeAt(0));
const at = (b: Uint8Array, i: number, w: number[]) => w.every((c, k) => b[i + k] === c);
function find(b: Uint8Array, w: number[], from: number, to = b.length): number {
  for (let i = b.indexOf(w[0]!, from); i >= 0 && i + w.length <= to; i = b.indexOf(w[0]!, i + 1)) if (at(b, i, w)) return i;
  return -1;
}
function findLast(b: Uint8Array, w: number[]): number { for (let i = b.length - w.length; i >= 0; i--) if (at(b, i, w)) return i; return -1; }

export class PdfDoc {
  private readonly xref = new Map<number, Entry>();
  private readonly cache = new Map<number, PdfObj>();
  private readonly loading = new Set<number>();
  private readonly packs = new Map<number, Map<number, PdfObj>>();
  private crypt?: Decryptor;
  private ends?: number[];
  trailer: PdfDict = new Map();
  rebuilt = false; encrypted = false;

  constructor(private readonly buf: Uint8Array, readonly budget: PdfBudget) {
    const start = findLast(buf, STARTXREF);
    if (start >= 0) try { const v = new Lexer(buf, start + 9).next(); if (typeof v === "number") this.readXref(v); } catch (e) { if (e instanceof PdfLimitError) throw e; }
    this.unlock(); // before anything is read: the catalogue itself may sit in an encrypted stream
    if (!(this.get(this.trailer.get("Root")) instanceof Map)) this.rebuild();
    if (!this.root()) { this.rebuild(); if (!this.root()) throw new PdfError("no document structure was found in it"); }
  }

  /* ---- objects ---- */
  /** Follow references (a loop of references ends as null). */
  get = (o: PdfObj | undefined): PdfObj => {
    let v: PdfObj = o ?? null;
    for (let i = 0; v instanceof PdfRef; i++) { if (i > 32) return null; v = this.load(v.num); }
    return v;
  };
  dict(o: PdfObj | undefined): PdfDict | null { const v = this.get(o); return v instanceof Map ? v : v instanceof PdfStream ? v.dict : null; }
  num(o: PdfObj | undefined): number | null { const v = this.get(o); return typeof v === "number" ? v : null; }
  name(o: PdfObj | undefined): string | null { const v = this.get(o); return v instanceof PdfName ? v.name : null; }
  array(o: PdfObj | undefined): PdfObj[] { const v = this.get(o); return Array.isArray(v) ? v : []; }
  root(): PdfDict | null { const r = this.dict(this.trailer.get("Root")); return r && this.dict(r.get("Pages")) ? r : null; }

  /** The decoded bytes of a stream. */
  data(s: PdfStream): Uint8Array {
    const raw = this.crypt && s.num >= 0 && this.name(s.dict.get("Type")) !== "XRef" ? this.crypt.stream(s.raw, s.num, s.gen) : s.raw;
    return decodeStream(s.dict, raw, this.get, this.budget);
  }

  private load(num: number): PdfObj {
    const hit = this.cache.get(num); if (hit !== undefined) return hit;
    const e = this.xref.get(num);
    if (!e || this.loading.has(num)) return null;
    this.loading.add(num);
    let v: PdfObj = null;
    try {
      if ("inside" in e) v = this.pack(e.inside).get(num) ?? null;
      else {
        const r = this.parseAt(e.at);
        if (r && r.num === num) v = this.decryptStrings(r.value, num, r.gen, 0);
        else if (!this.rebuilt) { this.loading.delete(num); this.rebuild(); return this.load(num); } // the table points at the wrong place
      }
    } catch (err) { if (err instanceof PdfLimitError || err instanceof NeedsPassword) throw err; } finally { this.loading.delete(num); }
    this.cache.set(num, v);
    return v;
  }

  /** `n g obj …` at a byte offset, with the stream that follows a dictionary. */
  private parseAt(off: number): { num: number; gen: number; value: PdfObj } | null {
    if (!(off >= 0 && off < this.buf.length)) return null;
    const lx = new Lexer(this.buf, off), num = lx.next(), gen = lx.next(), kw = lx.next();
    if (typeof num !== "number" || typeof gen !== "number" || !(kw instanceof PdfOp) || !kw.op.startsWith("obj")) return null;
    if (kw.op.length > 3) lx.pos -= kw.op.length - 3; // "obj" run together with the value
    let value: PdfObj; try { value = lx.value(); } finally { this.budget.scan(lx.pos - off); }
    if (!(value instanceof Map)) return { num, gen, value };
    lx.skipSpace();
    if (!at(this.buf, lx.pos, STREAM)) return { num, gen, value };
    let from = lx.pos + 6;
    if (this.buf[from] === 13) from++;
    if (this.buf[from] === 10) from++;
    const len = value.get("Length"), n = len instanceof PdfRef && this.loading.has(len.num) ? null : this.num(len);
    let to = n !== null && n >= 0 ? from + n : -1;
    if (to >= 0 && to <= this.buf.length) { let p = to; while (isSpace(this.buf[p]) && p < to + 4) p++; if (!at(this.buf, p, ENDSTREAM)) to = -1; } else to = -1;
    if (to < 0) to = this.endAfter(from); // the stated length is wrong
    return { num, gen, value: new PdfStream(value, this.buf.subarray(from, to), num, gen) };
  }

  /** The first `endstream` from here on. All of them are looked up once: many objects may ask. */
  private endAfter(from: number): number {
    if (!this.ends) { this.ends = []; for (let i = find(this.buf, ENDSTREAM, 0); i >= 0; i = find(this.buf, ENDSTREAM, i + 9)) this.ends.push(i); }
    let lo = 0, hi = this.ends.length;
    while (lo < hi) { const mid = (lo + hi) >> 1; if (this.ends[mid]! < from) lo = mid + 1; else hi = mid; }
    return this.ends[lo] ?? this.buf.length;
  }

  private decryptStrings(v: PdfObj, num: number, gen: number, depth: number): PdfObj {
    if (!this.crypt || depth > 100) return v;
    if (v instanceof PdfString) return new PdfString(this.crypt.string(v.bytes, num, gen));
    if (Array.isArray(v)) return v.map((x) => this.decryptStrings(x, num, gen, depth + 1));
    const d = v instanceof PdfStream ? v.dict : v;
    if (d instanceof Map) for (const [k, x] of d) if (x !== null && typeof x === "object") d.set(k, this.decryptStrings(x, num, gen, depth + 1));
    return v;
  }

  /** The objects of one object stream. */
  private pack(num: number): Map<number, PdfObj> {
    const hit = this.packs.get(num); if (hit) return hit;
    const out = new Map<number, PdfObj>(); this.packs.set(num, out);
    const s = this.load(num);
    if (!(s instanceof PdfStream)) return out;
    const count = Math.min(this.num(s.dict.get("N")) ?? 0, this.budget.limits.maxObjects), first = this.num(s.dict.get("First")) ?? 0;
    const data = this.data(s), head = new Lexer(data), index: [number, number][] = [];
    for (let i = 0; i < count; i++) { const n = head.next(), o = head.next(); if (typeof n !== "number" || typeof o !== "number") break; index.push([n, first + o]); }
    for (const [n, o] of index) if (o >= 0 && o < data.length && !out.has(n)) { const lx = new Lexer(data, o); try { out.set(n, lx.value()); } catch { /* one bad object does not spoil the rest */ } this.budget.scan(lx.pos - o); }
    return out;
  }

  /* ---- cross-reference ---- */
  private add(num: number, e: Entry) {
    if (this.xref.has(num) || !(num >= 0)) return;
    if (this.xref.size >= this.budget.limits.maxObjects) { this.budget.notes.add(`only its first ${this.budget.limits.maxObjects.toLocaleString("en")} objects were indexed`); return; }
    this.xref.set(num, e);
  }

  private readXref(start: number) {
    const seen = new Set<number>(), todo = [start];
    while (todo.length && seen.size < 4_096) {
      const off = todo.shift()!;
      if (seen.has(off) || !(off >= 0 && off < this.buf.length)) continue;
      seen.add(off);
      const lx = new Lexer(this.buf, off), first = lx.next();
      let dict: PdfDict | null = null;
      if (first instanceof PdfOp && first.op === "xref") dict = this.readTable(lx);
      else { const r = this.parseAt(off); if (r?.value instanceof PdfStream && this.name(r.value.dict.get("Type")) === "XRef") { dict = r.value.dict; this.readStream(r.value); } }
      if (!dict) continue;
      for (const [k, v] of dict) if (!this.trailer.has(k)) this.trailer.set(k, v);
      const hybrid = dict.get("XRefStm"), prev = dict.get("Prev");
      if (typeof hybrid === "number") todo.push(hybrid); // read before the older sections, as the standard asks
      if (typeof prev === "number") todo.push(prev);
    }
  }

  private readTable(lx: Lexer): PdfDict | null {
    for (;;) {
      const a = lx.next();
      if (a instanceof PdfOp && a.op === "trailer") { const d = lx.value(); return d instanceof Map ? d : null; }
      const n = lx.next();
      if (typeof a !== "number" || typeof n !== "number") return null;
      for (let i = 0; i < n; i++) {
        const off = lx.next(), gen = lx.next(), kind = lx.next();
        if (off === END) return null;
        if (typeof off !== "number" || typeof gen !== "number" || !(kind instanceof PdfOp)) { lx.pos -= kind instanceof PdfOp ? kind.op.length : 0; break; }
        if (kind.op === "n") this.add(a + i, { at: off, gen });
      }
    }
  }

  private readStream(s: PdfStream) {
    const w = this.array(s.dict.get("W")).map((x) => (typeof x === "number" && x >= 0 && x <= 8 ? x : 0));
    const width = w.reduce((a, b) => a + b, 0); if (w.length < 3 || !width) return;
    const data = this.data(s), idx = this.array(s.dict.get("Index")), ranges = idx.length ? idx : [0, this.num(s.dict.get("Size")) ?? 0];
    let p = 0;
    const field = (n: number, d: number) => { if (!n) return d; let v = 0; for (let i = 0; i < n; i++) v = v * 256 + (data[p++] ?? 0); return v; };
    for (let r = 0; r + 1 < ranges.length; r += 2) {
      const from = ranges[r], n = ranges[r + 1]; if (typeof from !== "number" || typeof n !== "number") return;
      for (let i = 0; i < n && p + width <= data.length; i++) {
        const type = field(w[0]!, 1), a = field(w[1]!, 0), b = field(w[2]!, 0);
        if (type === 1) this.add(from + i, { at: a, gen: b }); else if (type === 2) this.add(from + i, { inside: a });
      }
    }
  }

  /** Ignore the tables and look for every `n g obj` in the file; the last definition of a number wins. */
  private rebuild() {
    if (this.rebuilt) return;
    this.rebuilt = true;
    const b = this.buf, found = new Map<number, number>(), max = this.budget.limits.maxObjects;
    for (let i = find(b, OBJ, 0); i >= 0; i = find(b, OBJ, i + 3)) {
      if (isRegular(b[i - 1])) continue; // endobj
      const back = (p: number) => { while (p > 0 && isSpace(b[p - 1])) p--; const end = p; while (p > 0 && end - p < 10 && b[p - 1]! >= 48 && b[p - 1]! <= 57) p--; return p < end ? p : -1; };
      const gen = back(i), num = gen < 0 || !isSpace(b[gen - 1]) ? -1 : back(gen);
      if (num < 0) continue;
      const n = new Lexer(b, num).next();
      if (typeof n === "number" && (found.has(n) || found.size < max)) { found.delete(n); found.set(n, num); }
    }
    this.xref.clear(); this.cache.clear(); this.packs.clear();
    for (const [n, off] of found) this.xref.set(n, { at: off, gen: 0 });
    for (let i = find(b, TRAILER, 0), k = 0; i >= 0 && k < 200; i = find(b, TRAILER, i + 7), k++) try { const d = new Lexer(b, i + 7).value(); if (d instanceof Map) for (const [key, v] of d) this.trailer.set(key, v); } catch { /* unusable trailer */ }
    const packs: number[] = []; let catalog: PdfRef | null = null;
    for (const [n, off] of found) {
      let r: ReturnType<PdfDoc["parseAt"]> = null; try { r = this.parseAt(off); } catch (e) { if (e instanceof PdfLimitError) throw e; continue; }
      const d = r?.value instanceof PdfStream ? r.value.dict : r?.value; if (!(d instanceof Map)) continue;
      const type = d.get("Type"); if (!(type instanceof PdfName)) continue;
      if (type.name === "ObjStm") packs.push(n);
      else if (type.name === "Catalog") catalog = new PdfRef(n, 0);
      else if (type.name === "XRef") for (const k of ["Root", "Encrypt", "ID", "Info"]) { const v = d.get(k); if (v !== undefined) this.trailer.set(k, v); }
    }
    this.unlock();
    for (const p of packs.reverse()) for (const [n, v] of this.pack(p)) { this.add(n, { inside: p }); if (v instanceof Map && !catalog && this.name(v.get("Type")) === "Catalog") catalog = new PdfRef(n, 0); }
    if (!this.dict(this.dict(this.trailer.get("Root"))?.get("Pages")) && catalog) this.trailer.set("Root", catalog);
  }

  private unlock() {
    const enc = this.trailer.get("Encrypt"); if (this.crypt || !enc) return;
    const d = this.dict(enc); if (!d) return;
    this.encrypted = true;
    const id = this.get(this.array(this.trailer.get("ID"))[0]);
    try { this.crypt = Decryptor.open(d, id instanceof PdfString ? id.bytes : new Uint8Array(0), this.get); } catch (e) { throw e instanceof PdfError ? e : new NeedsPassword("its encryption data is damaged"); }
    this.cache.clear(); this.packs.clear();
    if (enc instanceof PdfRef) this.cache.set(enc.num, d); // its own strings are never encrypted
    if (!this.crypt.mayCopy) this.budget.notes.add("its author's settings ask programs not to copy its text; check that you may use it");
  }

  /* ---- pages ---- */
  pages(): { list: PdfPageRef[]; total: number } {
    const max = this.budget.limits.maxPages, list: PdfPageRef[] = [], seen = new Set<PdfDict>(); let queued = 0;
    type Node = { o: PdfObj | undefined; resources: PdfDict; rotate: number; box: PdfPageRef["box"] };
    const visit = (n: Node, stack: Node[], loose = false) => {
      const d = this.dict(n.o); if (!d || seen.has(d)) return; seen.add(d);
      const b = this.array(d.get("MediaBox")).map((x) => this.num(x) ?? 0), kids = d.get("Kids");
      const box: PdfPageRef["box"] = b.length === 4 && b.every(Number.isFinite) && b[0] !== b[2] && b[1] !== b[3] ? [Math.min(b[0]!, b[2]!), Math.min(b[1]!, b[3]!), Math.max(b[0]!, b[2]!), Math.max(b[1]!, b[3]!)] : n.box;
      const next = { resources: this.dict(d.get("Resources")) ?? n.resources, rotate: this.num(d.get("Rotate")) ?? n.rotate, box };
      if (kids !== undefined && !loose) { const k = this.array(kids).slice(0, Math.max(0, this.budget.limits.maxObjects - queued)); queued += k.length; for (const o of k.reverse()) stack.push({ o, ...next }); return; }
      if (list.length < max) list.push({ dict: d, num: n.o instanceof PdfRef ? n.o.num : -1, ...next, rotate: ((Math.round(next.rotate / 90) * 90) % 360 + 360) % 360 });
    };
    const base = { resources: new Map() as PdfDict, rotate: 0, box: [0, 0, 612, 792] as PdfPageRef["box"] };
    const walk = () => { const stack: Node[] = [{ o: this.root()?.get("Pages"), ...base }]; while (stack.length && seen.size <= this.budget.limits.maxObjects) visit(stack.pop()!, stack); };
    walk();
    if (!list.length && !this.rebuilt) { seen.clear(); queued = 0; this.rebuild(); walk(); }
    if (!list.length) for (const n of this.xref.keys()) { const r = new PdfRef(n, 0); if (this.name(this.dict(r)?.get("Type")) === "Page") visit({ o: r, ...base }, [], true); }
    const stated = this.num(this.dict(this.root()?.get("Pages"))?.get("Count")) ?? 0;
    return { list, total: list.length >= max ? Math.max(list.length, stated) : list.length };
  }
}
