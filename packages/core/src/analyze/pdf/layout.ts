/**
 * From pieces of text at positions to reading order: lines, columns, tables, headings, lists and paragraphs.
 * A PDF does not record any of these (unless it is tagged, which few are), so everything here is a reconstruction from geometry.
 */
import type { PageContent, Rule, Run } from "./content.js";
import type { DocBlock } from "./types.js";

interface Seg { x0: number; x1: number; y: number; size: number; text: string; bold: number; /** it follows the segment before it without a space */ tight?: boolean }
interface Line extends Seg { kind: "line"; /** right edge of the column it stands in */ right: number }
interface Table { kind: "table"; rows: string[][]; y: number }
export type Item = Line | Table;

const CJK = /[\u2e80-\u9fff\uac00-\ud7af\uf900-\ufaff\uff00-\uffef]/;
const MARKER = /^(?:[•‣▪■□●○◦·∙➠➢❖✓✔❏❑❒*–—-]|\(?(?:\d{1,3}|[a-zA-Z]|[ivxIVX]{1,5})[.)])$/;
const joinText = (a: string, b: string, space: boolean) => a + (space && a && b && !/\s$/.test(a) && !/^\s/.test(b) && !(CJK.test(a[a.length - 1]!) && CJK.test(b[0]!)) ? " " : "") + b;
const squeeze = (s: string) => s.replace(/\s+/g, " ").trim();

/** Text set with runs of spaces (typewriter tables) is really several pieces. */
function* pieces(r: Run): Generator<Run> {
  let from = 0, spaces = 0;
  for (let i = 0; i <= r.glyphs.length; i++) {
    const blank = i < r.glyphs.length && r.glyphs[i]!.t.trim() === "";
    if (blank) { spaces++; continue; }
    if (spaces >= 3 || i === r.glyphs.length) {
      const g = r.glyphs.slice(from, i - (i === r.glyphs.length ? 0 : spaces));
      if (g.length) yield { ...r, glyphs: g, x0: g[0]!.x, x1: i === r.glyphs.length ? r.x1 : r.glyphs[i - spaces]!.x };
      from = i;
    }
    spaces = 0;
  }
}

/** Pieces on the same baseline become segments; a wide gap (a table cell, another column) or a drawn border starts a new one. */
export function segments(runs: Run[], rules: Rule[] = []): Seg[][] {
  const seen = new Set<string>(), parts: Run[] = [];
  for (const r of runs) for (const p of pieces(r)) {
    const key = `${Math.round(p.x0)}|${Math.round(p.y)}|${p.glyphs.map((g) => g.t).join("")}`;
    if (seen.has(key)) continue; // bold faked by drawing the text twice
    seen.add(key); parts.push(p);
  }
  parts.sort((a, b) => a.y - b.y || a.x0 - b.x0);
  const rows: { y: number; size: number; runs: Run[] }[] = [];
  for (const r of parts) {
    const row = rows[rows.length - 1];
    if (row && Math.abs(r.y - row.y) <= 0.4 * Math.max(r.size, row.size)) { row.runs.push(r); if (r.size > row.size) { row.size = r.size; row.y = r.y; } } else rows.push({ y: r.y, size: r.size, runs: [r] });
  }
  return rows.map((row) => {
    const out: Seg[] = [], borders = rules.filter((l) => l.y0 < row.y - row.size * 0.3 && l.y1 > row.y - row.size * 0.3); let cur: Seg | null = null, longest = 0;
    for (const r of row.runs.sort((a, b) => a.x0 - b.x0)) {
      const text = r.glyphs.map((g) => g.t).join("");
      if (!text.trim()) { if (cur && r.x0 - cur.x1 < cur.size && !/\s$/.test(cur.text)) { cur.text += " "; } continue; }
      const em: number = cur ? Math.max(cur.size, r.size) : r.size, gap: number = cur ? r.x0 - cur.x1 : 0;
      const border = cur && borders.some((l) => l.x > cur!.x1 - 1 && l.x < r.x0 + 1);
      if (cur && !border && gap <= em * (MARKER.test(cur.text.trim()) ? 5 : 1.1)) {
        cur.text = joinText(cur.text, text, gap > 0.16 * em); cur.x1 = Math.max(cur.x1, r.x1); if (text.length > longest) { longest = text.length; cur.size = r.size; } if (r.bold) cur.bold += text.length;
      } else { cur = { x0: r.x0, x1: r.x1, y: row.y, size: r.size, text, bold: r.bold ? text.length : 0, tight: gap <= 0.16 * em && !!cur }; longest = text.length; out.push(cur); }
    }
    for (const s of out) s.text = squeeze(s.text);
    return out.filter((s) => s.text);
  }).filter((r) => r.length);
}

/**
 * Two blocks of running text side by side: long lines that fill their column. A table has short cells instead. Each piece counts by
 * its width, so that the labels of a figure or the rows of a small table above the text do not hide that the rest is running text.
 */
function isColumns(left: Seg[], right: Seg[], width: number): boolean {
  const side = (s: Seg[]) => {
    if (s.length < 3) return false;
    const extent = Math.max(...s.map((x) => x.x1)) - Math.min(...s.map((x) => x.x0)), total = s.reduce((n, x) => n + x.x1 - x.x0, 0);
    const mean = (of: (x: Seg) => number) => s.reduce((n, x) => n + of(x) * (x.x1 - x.x0), 0) / (total || 1), long = s.filter((x) => x.x1 - x.x0 >= extent * 0.5).length;
    return long >= 3 && extent >= width * 0.18 && mean((x) => x.x1 - x.x0) >= extent * 0.6 && mean((x) => x.text.length) >= 14;
  };
  return side(left) && side(right);
}

/** Order the rows of a region, reading side-by-side columns one after the other. */
function regions(rows: Seg[][], width: number, depth: number): Seg[][][] {
  const all = rows.flat();
  if (depth < 4 && all.length >= 6 && all.length <= 20_000) {
    const minX = Math.min(...all.map((s) => s.x0)), starts = new Map<number, number>();
    for (const s of all) if (s.x0 > minX + width * 0.15) { const k = Math.round(s.x0 / 3); starts.set(k, (starts.get(k) ?? 0) + 1); }
    /** Cut the rows at x: runs of rows that nothing crosses, and whether each reads as two columns. */
    const cut = (x: number) => {
      const side = (row: Seg[]) => (row.some((s) => s.x0 < x && s.x1 > x) ? null : { l: row.filter((s) => s.x1 <= x), r: row.filter((s) => s.x0 >= x) });
      const parts: { from: number; to: number; columns?: { l: Seg[][]; r: Seg[][] } }[] = []; let covered = 0;
      for (let i = 0; i < rows.length;) {
        const first = side(rows[i]!); let j = i; const l: Seg[][] = [], r: Seg[][] = [];
        for (let s = first; j < rows.length && s; s = j < rows.length ? side(rows[j]!) : null) { if (s.l.length) l.push(s.l); if (s.r.length) r.push(s.r); j++; }
        if (first && isColumns(l.flat(), r.flat(), width)) { parts.push({ from: i, to: j, columns: { l, r } }); covered += j - i; i = j; continue; }
        const to = first ? j : i + 1, last = parts[parts.length - 1];
        // rows that are not columns stay together with the rows before them
        if (last && !last.columns) last.to = to; else parts.push({ from: i, to });
        i = to;
      }
      return { parts, covered };
    };
    // Everything right of x is the right-hand column. Most lines of a reference list start at its hanging indent, and a cut there
    // would run through the first line of each entry, so take the cut that turns most rows into columns, not the commonest start.
    const cuts = [...starts].filter(([, n]) => n >= 3).sort((a, b) => b[1] - a[1]).slice(0, 6).map(([k]) => cut(k * 3 - 3));
    const best = cuts.reduce<ReturnType<typeof cut> | null>((a, b) => (b.covered > (a?.covered ?? 0) ? b : a), null);
    if (best && (best.parts.length > 1 || best.parts[0]!.columns)) return best.parts.flatMap((p) => (p.columns ? [...regions(p.columns.l, width, depth + 1), ...regions(p.columns.r, width, depth + 1)] : [rows.slice(p.from, p.to)]));
  }
  return [rows];
}

const MAX_CELLS = 100;
/** A table starting at row `i`: at least two rows whose cells line up. Returns the row after it. */
function table(rows: Seg[][], i: number): { table: Table; next: number } | null {
  if (rows[i]!.length < 2 || rows[i]!.length > MAX_CELLS) return null;
  let cols = rows[i]!.map((s) => ({ a: s.x0, b: s.x1 })); const taken: { row: Seg[]; cont: boolean }[] = [{ row: rows[i]!, cont: false }];
  let j = i + 1, wrapped = 0;
  for (; j < rows.length; j++) {
    const row = rows[j]!, prev = rows[j - 1]!, gap = row[0]!.y - prev[0]!.y, size = Math.max(...row.map((s) => s.size));
    if (gap > size * 4 || row.length > MAX_CELLS) break;
    const merged = cols.map((c) => ({ ...c })); let ok = true;
    for (const s of row) {
      const hit = merged.filter((c) => s.x0 < c.b && s.x1 > c.a);
      if (hit.length > 1) { ok = false; break; } // it runs across cells: ordinary text again
      if (hit.length) { hit[0]!.a = Math.min(hit[0]!.a, s.x0); hit[0]!.b = Math.max(hit[0]!.b, s.x1); } else merged.push({ a: s.x0, b: s.x1 });
    }
    merged.sort((p, q) => p.a - q.a);
    if (!ok || merged.some((c, k) => k > 0 && c.a < merged[k - 1]!.b)) break;
    const inFirst = row.some((s) => s.x0 < merged[0]!.b), cont = !inFirst && gap <= size * 1.45; // a wrapped cell
    if (cont ? ++wrapped > 60 : row.length < 2) break;
    if (!cont) wrapped = 0;
    cols = merged; taken.push({ row, cont });
  }
  if (taken.filter((t) => !t.cont).length < 2) return null;
  const out: string[][] = [];
  for (const { row, cont } of taken) {
    const cells: string[] = cols.map((c) => row.filter((s) => s.x0 < c.b && s.x1 > c.a).map((s) => s.text).join(" "));
    if (cont) cells.forEach((c, k) => { const last = out[out.length - 1]!; if (c) last[k] = joinText(last[k]!, c, true); }); else out.push(cells);
  }
  return { table: { kind: "table", rows: out, y: rows[i]![0]!.y }, next: j };
}

/** One page as lines and tables in reading order. Text at another angle follows at the end. */
export function pageItems(c: PageContent): Item[] {
  const byDir = new Map<number, Run[]>();
  for (const r of c.runs) { const d = Math.abs(r.dir) <= 1 ? 0 : r.dir, g = byDir.get(d); if (g) g.push(r); else byDir.set(d, [r]); }
  const items: Item[] = [];
  for (const [, runs] of [...byDir].sort((a, b) => (a[0] === 0 ? -1 : b[0] === 0 ? 1 : b[1].length - a[1].length))) {
    const main = runs[0]!.dir === 0, parts = regions(segments(runs, main ? c.rules : []), c.width, 0);
    for (const rows of parts) {
      const all = rows.flat(), edge = all.reduce((n, s) => Math.max(n, s.x1), 0);
      // a few short lines do not show how wide the column is: assume equal margins
      const right = main && parts.length === 1 && rows.length < 5 ? Math.max(edge, c.width - all.reduce((n, s) => Math.min(n, s.x0), c.width)) : edge;
      for (let i = 0; i < rows.length;) {
        const t = table(rows, i); if (t) { items.push(t.table); i = t.next; continue; }
        const row = rows[i++]!, size = row.reduce((a, s) => (s.text.length > a.text.length ? s : a)).size;
        items.push({ kind: "line", x0: row[0]!.x0, x1: row[row.length - 1]!.x1, y: row[0]!.y, size, text: row.reduce((a, s) => joinText(a, s.text, !s.tight), ""), bold: row.reduce((n, s) => n + s.bold, 0), right });
      }
    }
  }
  return items;
}

const LIST = /^([•‣▪■□●○◦·∙➠➢❖✓✔❏❑❒*–—-]|\(?(?:\d{1,3}|[a-zA-Z])[.)])\s+(?=\S)/;
/** Longer than any real paragraph; without a limit, a page of unpunctuated text would be copied again for every line. */
const MAX_PARAGRAPH = 8_000;
const plain = (s: string) => s.replace(/\d+/g, "#").replace(/\s+/g, " ").trim().toLowerCase();

/** Headers, footers and page numbers that repeat on most pages: kept once, so that they do not cut sentences in two. */
export function dropRunning(pages: Item[][]): number {
  if (pages.length < 3) return 0;
  const edge = (p: Item[]) => { const l = p.filter((i): i is Line => i.kind === "line").sort((a, b) => a.y - b.y); return new Set([...l.slice(0, 2), ...l.slice(-2)]); };
  const edges = pages.map(edge), count = new Map<string, number>();
  for (const e of edges) for (const t of new Set([...e].map((l) => plain(l.text)))) count.set(t, (count.get(t) ?? 0) + 1);
  const seen = new Set<string>(); let dropped = 0;
  pages.forEach((p, i) => {
    for (const l of edges[i]!) {
      const t = plain(l.text); if ((count.get(t) ?? 0) < Math.max(3, pages.length / 2)) continue;
      if (seen.has(t) || /^(?:page )?[-–(]?\s*#\s*[-–)]?(?:\s*(?:of|\/)\s*#)?$/.test(t)) { p.splice(p.indexOf(l), 1); dropped++; }
      seen.add(t);
    }
  });
  return dropped;
}

/** A wrapped line ends because the next word did not fit; if it would have fitted, the writer started a new line. */
const fits = (prev: Line, l: Line) => prev.x1 + (l.text.split(" ", 1)[0]!.length / l.text.length) * (l.x1 - l.x0) + l.size * 0.4 < prev.right && !CJK.test(l.text);

/** Lines → headings (by size relative to the body text), list items, paragraphs and tables. */
export function toBlocks(pages: { page: number; items: Item[] }[]): DocBlock[] {
  const weight = new Map<number, number>(); let bold = 0, chars = 0;
  for (const p of pages) for (const l of p.items) if (l.kind === "line") { const k = Math.round(l.size * 2) / 2; weight.set(k, (weight.get(k) ?? 0) + l.text.length); bold += l.bold; chars += l.text.length; }
  const body = [...weight].sort((a, b) => b[1] - a[1] || a[0] - b[0])[0]?.[0] ?? 10;
  const isBig = (l: Line) => l.size >= body * 1.12 && l.size >= body + 0.8 && l.text.length <= 200 && /[\p{L}\p{N}]/u.test(l.text);
  const sizes: number[] = [];
  for (const s of [...new Set(pages.flatMap((p) => p.items.filter((l): l is Line => l.kind === "line" && isBig(l)).map((l) => l.size)))].sort((a, b) => b - a)) if (!sizes.length || sizes[sizes.length - 1]! - s > 0.6) sizes.push(s);
  const level = (size: number) => Math.min(5, Math.max(1, sizes.findIndex((s) => s - size <= 0.6) + 1));
  const boldMeans = chars > 0 && bold / chars < 0.3;
  const out: DocBlock[] = [];
  let prev: Line | null = null, open: Extract<DocBlock, { text: string }> | null = null, lines = 0, headSize = 0, left = 0;
  for (const { page, items } of pages) {
    let turned = true; // the first line of a page
    for (const l of items) {
      if (l.kind === "table") { out.push({ kind: "table", rows: l.rows, page }); prev = null; open = null; turned = false; continue; }
      const gap: number = prev && !turned ? l.y - prev.y : -1, near = gap > 0 && gap <= Math.max(l.size, prev?.size ?? 0) * 1.65;
      const list = LIST.exec(l.text), big = isBig(l);
      turned = false;
      if (big) {
        if (open?.kind === "heading" && near && Math.abs(headSize - l.size) <= 0.6 && lines < 3 && !fits(prev!, l)) { open.text = joinText(open.text, l.text, true); lines++; prev = l; continue; }
        open = { kind: "heading", level: level(l.size), text: l.text, page }; out.push(open); lines = 1; headSize = l.size; prev = l; continue;
      }
      if (boldMeans && l.bold >= l.text.replace(/\s/g, "").length * 0.9 && l.size >= body * 0.95 && l.text.length <= 100 && /\p{L}/u.test(l.text) && !/[.,;:]$/.test(l.text) && !/^[•*–—-]\s/.test(l.text) && !(open?.kind === "para" && near && !/[.:!?]$/.test(open.text))) {
        open = null; out.push({ kind: "heading", level: Math.min(6, sizes.length + 1), text: l.text, page }); prev = l; continue;
      }
      if (list) { open = { kind: "item", marker: /^[(\da-zA-Z]/.test(list[1]!) ? list[1] : undefined, text: l.text.slice(list[0].length), page }; out.push(open); prev = l; left = l.x0; continue; }
      if (open && open.kind !== "heading" && open.text.length < MAX_PARAGRAPH && prev && Math.abs(prev.size - l.size) <= 0.6) {
        const unfinished = !/[.:;!?。！？]$/.test(prev.text), goesOn = unfinished && /^\p{Ll}/u.test(l.text) && gap <= l.size * 2.6; // also over a page or column break, where the gap is negative
        const indented = open.kind === "para" && l.x0 > left + l.size * 0.8 && !unfinished;
        if (goesOn || (near && !fits(prev, l) && !indented)) {
          open.text = /[\p{L}]-$/u.test(open.text) && /^\p{Ll}/u.test(l.text) ? open.text.slice(0, -1) + l.text : open.text.replace(/\u00ad$/, "") + (open.text.endsWith("\u00ad") ? l.text : joinText(open.text[open.text.length - 1]!, l.text, true).slice(1));
          left = Math.min(left, l.x0); prev = l; continue;
        }
      }
      open = { kind: "para", text: l.text, page }; out.push(open); prev = l; left = l.x0;
    }
  }
  for (const b of out) if ("text" in b) b.text = b.text.replace(/\u00ad/g, "").trim();
  return out.filter((b) => b.kind === "table" || b.text);
}
