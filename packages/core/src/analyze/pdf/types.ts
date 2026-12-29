/** Shared shapes for documents read as text (PDF here; Word, slides, sheets and the rest in ../documents.ts). */

export type DocBlock = { page?: number } & (
  | { kind: "heading"; level: number; text: string }
  | { kind: "para"; text: string }
  | { kind: "item"; text: string; marker?: string; level?: number }
  | { kind: "table"; rows: string[][] }
  | { kind: "code"; text: string }
);

export interface PdfLimits {
  maxBytes: number;
  maxPages: number;
  maxObjects: number;
  /** One stream after decompression. */
  maxStreamBytes: number;
  /** All streams of one file after decompression. */
  maxTotalBytes: number;
  /** Drawing operators executed for one file (a small file can ask for billions through nested forms). */
  maxOps: number;
  maxMs: number;
}
export const PDF_LIMITS: PdfLimits = { maxBytes: 150_000_000, maxPages: 2_000, maxObjects: 200_000, maxStreamBytes: 50_000_000, maxTotalBytes: 200_000_000, maxOps: 20_000_000, maxMs: 90_000 };

/** This part of the file cannot be read; the caller skips it and goes on. */
export class PdfError extends Error {}
/** A cap for the whole file is used up; reading stops there and what was read so far is kept. */
export class PdfLimitError extends Error {}

/** Counts what one file has cost so far and hands the thread back every few milliseconds. */
export class PdfBudget {
  readonly limits: PdfLimits;
  readonly notes = new Set<string>();
  private total = 0; private ops = 0; private mapped = 0; private lexed = 0;
  private readonly started = Date.now(); private slice = Date.now();
  constructor(limits: Partial<PdfLimits> = {}, private readonly signal?: AbortSignal) { this.limits = { ...PDF_LIMITS, ...limits }; }

  /** Room for the next stream; 0 is never returned, the total cap throws instead. */
  room(): number {
    this.clock();
    const left = this.limits.maxTotalBytes - this.total;
    if (left <= 0) throw new PdfLimitError(`its compressed parts unpack to more than ${Math.round(this.limits.maxTotalBytes / 1e6)} MB`);
    return Math.min(left, this.limits.maxStreamBytes);
  }
  spend(bytes: number) { this.total += bytes; }
  /** Character-map and width entries, across all fonts. */
  entry(n = 1) { if ((this.mapped += n) > 3_000_000) throw new PdfLimitError("its fonts hold more than 3,000,000 table entries"); }
  /** Bytes parsed as objects. Objects may overlap or point at each other, so without this a small file could be parsed for hours. */
  scan(bytes: number) { this.lexed += Math.max(64, bytes); if (this.lexed > 1_000_000_000) throw new PdfLimitError("its objects overlap or repeat without end"); if (bytes > 1_000_000) this.clock(); }
  private clock() { if (Date.now() - this.started > this.limits.maxMs) throw new PdfLimitError(`reading it took longer than ${Math.round(this.limits.maxMs / 1000)} seconds`); }
  op() {
    if (++this.ops > this.limits.maxOps) throw new PdfLimitError(`it draws more than ${this.limits.maxOps.toLocaleString("en")} things`);
  }
  due(): boolean { return Date.now() - this.slice > 25; }
  async yield(): Promise<void> {
    await new Promise<void>((r) => setTimeout(r, 0));
    if (this.signal?.aborted) throw new DOMException("Aborted", "AbortError");
    this.slice = Date.now(); this.clock();
  }
}
