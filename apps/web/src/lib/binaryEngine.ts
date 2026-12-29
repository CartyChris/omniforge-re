/**
 * Binary Lab's analysis of one opened file. It keeps the bytes and everything parsed from them, and answers small questions about
 * them (a page of strings, one function's listing), so the page never holds or walks the whole result. Runs in binary.worker.ts, or
 * in the page itself when a worker can't start (see binaryRpc.ts). No DOM and no app state here.
 */
import {
  analyzeProgram, binaryHashesAsync, binaryReportMarkdown, binaryToInvestigation, buildBinaryReport, buildFunctionPrompt, capstoneEngine, entropy, entropyWindows, extractStrings, functionListing, hex, parseBinary,
  sectionEntropy, splitWat, wasmCallGraph, wasmToWat, SUPPORTED_DISASM_ARCHES,
  type AiKind, type AiNote, type BinaryHashes, type BinaryInfo, type CapstoneModule, type DeepResult, type DiscoveredFunction, type FoundString, type Investigation, type ListingLine, type Program, type SectionEntropy, type WabtModule, type WatFunction,
} from "@omniforge/core";
import type { FlowEdge, FlowNode } from "@/components/binary/FlowGraph";

let csP: Promise<CapstoneModule> | null = null;
let wabtP: Promise<WabtModule> | null = null;

/** Capstone (BSD-3-Clause) compiled to WebAssembly — ~3 MB, loaded only when a native binary is opened. */
export function loadCapstone(): Promise<CapstoneModule> {
  return (csP ??= (async () => {
    const [mod, url] = await Promise.all([import("@alexaltea/capstone-js"), import("@alexaltea/capstone-js/dist/capstone.wasm?url")]);
    const factory = ((mod as { default?: unknown }).default ?? mod) as (o: { locateFile: (p: string) => string }) => Promise<CapstoneModule>;
    return factory({ locateFile: () => url.default });
  })().catch((e) => { csP = null; throw e; }));
}

/** wabt (Apache-2.0) — the wasm is embedded in its JS; loaded only when a WebAssembly module is opened. */
export function loadWabt(): Promise<WabtModule> {
  return (wabtP ??= (async () => {
    const mod = await import("wabt");
    const factory = ((mod as { default?: unknown }).default ?? mod) as () => Promise<WabtModule>;
    return factory();
  })().catch((e) => { wabtP = null; throw e; }));
}

export interface LabFile { name: string; bytes: Uint8Array; source?: string }
export interface Analysis { info: BinaryInfo; program?: Program; wat?: WatFunction[]; watText?: string; disasmError?: string; ms: number; /** Architectures in a universal Mach-O, in file order. */ slices?: string[] }

/** Parse, then disassemble (native) or convert to WAT (WebAssembly). Throws only when the file is not a supported binary. */
export async function analyse(file: LabFile, sliceIndex = 0, onProgress?: (message: string) => void): Promise<Analysis> {
  // a step can take seconds without a break: let its message out (and, in the page, be painted) first
  const step = async (m: string) => { if (onProgress) { onProgress(m); await new Promise((r) => setTimeout(r, 0)); } };
  const t0 = performance.now();
  await step("Reading headers…");
  let info = parseBinary(file.bytes);
  const slices = info.slices?.map((s) => s.arch);
  if (info.slices?.length) info = info.slices[Math.min(sliceIndex, info.slices.length - 1)]!.info;
  const out: Analysis = { info, ms: 0, slices };
  if (info.format === "wasm") {
    try { await step("Loading the WebAssembly converter…"); const wabt = await loadWabt(); await step("Converting to text…"); out.watText = wasmToWat(wabt, file.bytes); out.wat = splitWat(out.watText); }
    catch (e) { out.disasmError = `wasm2wat failed: ${(e as Error).message}`; }
  } else if (SUPPORTED_DISASM_ARCHES.includes(info.arch)) {
    try { await step("Loading the disassembler…"); const cs = await loadCapstone(); await step("Disassembling…"); out.program = analyzeProgram(file.bytes, info, capstoneEngine(cs, info.arch, info.endian)); }
    catch (e) { out.disasmError = `Disassembly failed: ${(e as Error).message}`; }
  } else out.disasmError = `No disassembler for architecture “${info.arch}”.`;
  out.ms = Math.round(performance.now() - t0);
  return out;
}

/** What the page needs to draw its tabs; everything else is asked for when it is shown. */
export interface LabSummary {
  info: BinaryInfo; slices?: string[]; disasmError?: string; ms: number;
  functions?: { count: number; initial?: number };
  wat?: { functions: Pick<WatFunction, "name" | "index" | "imported">[]; initial?: string };
}
export interface Page<T> { /** all there are */ total: number; /** those the search matches */ matched: number; items: T[] }
export type FunctionRow = Pick<DiscoveredFunction, "addr" | "name" | "source" | "thunk">;
export interface FunctionDetail extends FunctionRow {
  size: number; blocks: number; truncated?: boolean;
  callers: { addr: number; name: string }[]; /** each called name once; `to` only when it is a function that can be opened */ calls: { name: string; to?: number }[];
  lines: ListingLine[]; graph: { nodes: FlowNode[]; edges: FlowEdge[] };
}
export interface StringQuery { min: number; utf16: boolean; q?: string; offset?: number; limit?: number }
export interface Notes { deep?: DeepResult; ai?: AiNote[] }

const MAX_PAGE = 5000;
export const HEX_ROWS = 32;
const page = <T,>(all: T[], total: number, o: { offset?: number; limit?: number }): Page<T> => { const at = Math.max(0, o.offset ?? 0); return { total, matched: all.length, items: all.slice(at, at + Math.min(MAX_PAGE, Math.max(1, o.limit ?? 1000))) }; };

export function createEngine(file: LabFile) {
  const { bytes } = file;
  let cur: Analysis | null = null; let strings: { key: string; all: FoundString[] } | null = null; let hashed: Promise<BinaryHashes | undefined> | null = null;
  const a = () => { if (!cur) throw new Error("The file is not analysed yet."); return cur; };
  const program = () => { const p = a().program; if (!p) throw new Error("This file has no disassembly."); return p; };
  const fnAt = (addr: number) => { const f = program().byAddr.get(addr); if (!f) throw new Error(`There is no function at ${hex(addr)}.`); return f; };
  const watFn = (name: string) => { const f = a().wat?.find((x) => x.name === name); if (!f) throw new Error(`There is no function called ${name}.`); return f; };
  const report = (o: Notes) => buildBinaryReport({ name: file.name, bytes, info: a().info, program: a().program, wat: a().wat, deep: o.deep, ai: o.ai });
  return {
    async open(slice = 0, onProgress?: (message: string) => void): Promise<LabSummary> {
      const next = await analyse(file, slice, onProgress ?? (() => undefined));
      cur = next; strings = null; hashed = null;
      const { info, program: p, wat } = next;
      return {
        info, slices: next.slices, disasmError: next.disasmError, ms: next.ms,
        functions: p && { count: p.functions.length, initial: (p.functions.find((f) => /^(_?main)$/.test(f.name)) ?? p.byAddr.get(info.entry ?? -1) ?? p.functions[0])?.addr },
        wat: wat && { functions: wat.map(({ name, index, imported }) => ({ name, index, imported })), initial: (wat.find((f) => !f.imported) ?? wat[0])?.name },
      };
    },
    overview: () => ({ entropy: entropy(bytes), windows: entropyWindows(bytes, Math.max(256, Math.ceil(bytes.length / 160))) }),
    /** Hashed in steps, so other questions are answered in between. */
    hashes: () => (hashed ??= binaryHashesAsync(bytes, a().info)),
    /** One per section, in order; none for a section without bytes in the file. */
    sections(): (SectionEntropy | undefined)[] {
      // sectionEntropy keeps the order of the sections that have file bytes; match by position, since names can repeat
      const e = sectionEntropy(bytes, a().info); let k = 0; return a().info.sections.map((s) => (s.fileSize > 0 ? e[k++] : undefined));
    },
    strings(o: StringQuery): Page<FoundString> {
      const min = Math.max(3, Math.min(64, o.min)); const key = `${min}|${o.utf16}`;
      if (strings?.key !== key) strings = { key, all: extractStrings(bytes, { min, limit: 50_000, info: a().info, encodings: o.utf16 ? ["ascii", "utf16le"] : ["ascii"] }) };
      const q = o.q?.toLowerCase();
      return page(q ? strings.all.filter((x) => x.text.toLowerCase().includes(q)) : strings.all, strings.all.length, o);
    },
    hex(start: number): string {
      const rows: string[] = [];
      for (let off = Math.max(0, start); rows.length < HEX_ROWS && off < bytes.length; off += 16) {
        const sl = [...bytes.subarray(off, off + 16)];
        rows.push(`${off.toString(16).padStart(8, "0")}  ${sl.map((b) => b.toString(16).padStart(2, "0")).join(" ").padEnd(47)}  ${sl.map((b) => (b >= 0x20 && b < 0x7f ? String.fromCharCode(b) : ".")).join("")}`);
      }
      return rows.join("\n");
    },
    functions(o: { q?: string; offset?: number; limit?: number }): Page<FunctionRow> {
      const all = program().functions; const q = o.q?.toLowerCase();
      const r = page(q ? all.filter((f) => f.name.toLowerCase().includes(q) || hex(f.addr).includes(q)) : all, all.length, o);
      return { ...r, items: r.items.map(({ addr, name, source, thunk }) => ({ addr, name, source, thunk })) };
    },
    fn(addr: number): FunctionDetail {
      const prog = program(); const f = fnAt(addr);
      return {
        addr: f.addr, name: f.name, source: f.source, thunk: f.thunk, size: f.size, blocks: f.blocks.length, truncated: f.truncated, lines: functionListing(f, prog),
        callers: f.callers.map((c) => ({ addr: c, name: prog.byAddr.get(c)?.name ?? hex(c) })),
        calls: [...new Map(f.calls.map((c) => [c.name, c])).values()].map((c) => (c.to !== undefined && prog.byAddr.has(c.to) ? { name: c.name, to: c.to } : { name: c.name })),
        graph: {
          nodes: f.blocks.map((b) => ({ id: String(b.start), title: b.start === f.addr ? `${f.name} · ${hex(b.start)}` : `loc_${b.start.toString(16)}`, lines: b.insns.slice(0, 40).map((i) => `${i.mnemonic.padEnd(6)} ${i.opStr}`).concat(b.insns.length > 40 ? [`… ${b.insns.length - 40} more`] : []), tone: b.start === f.addr ? "entry" : b.exit ? "exit" : "normal" })),
          edges: f.blocks.flatMap((b) => b.succ.map((s) => ({ from: String(b.start), to: String(s.to), kind: s.kind }))),
        },
      };
    },
    wat: (name: string): WatFunction => watFn(name),
    callGraph(): { nodes: FlowNode[]; edges: FlowEdge[] } {
      const names = a().info.exports.map((e) => e.name); const g = wasmCallGraph(a().wat ?? [], [...names.map((n) => `$${n}`), ...names]);
      return { nodes: g.nodes.map((n) => ({ id: n.id, title: n.id, tone: n.imported ? "import" : n.exported ? "export" : "normal" })), edges: g.edges.map((e) => ({ from: e.from, to: e.to, kind: "call" })) };
    },
    /** What an AI is asked about one function: an address (native) or a name (WebAssembly). */
    prompt(kind: AiKind, target: number | string): { system: string; prompt: string } {
      const o = { info: a().info, fileName: file.name };
      return buildFunctionPrompt(kind, typeof target === "string" ? { ...o, wat: watFn(target) } : { ...o, fn: fnAt(target), program: program() });
    },
    reportJson: (o: Notes): string => JSON.stringify(report(o), null, 2),
    reportMarkdown: (o: Notes): string => binaryReportMarkdown(report(o)),
    investigation: (o: Notes): Investigation => binaryToInvestigation(report(o)),
    /** The whole file as base64, for the desktop engine. */
    base64(): string {
      const out: string[] = []; const step = 0x6000; // a multiple of 3, so the pieces join without padding
      for (let i = 0; i < bytes.length; i += step) out.push(btoa(String.fromCharCode(...bytes.subarray(i, i + step))));
      return out.join("");
    },
  };
}
export type Engine = ReturnType<typeof createEngine>;
