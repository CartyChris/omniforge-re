/**
 * WebAssembly text helpers on top of wabt's wasm2wat output (wabt npm package, Apache-2.0, loaded by the caller):
 * split the module text into per-function WAT and build the call graph from `call $f` instructions.
 */
export interface WabtModule { readWasm(b: Uint8Array, o: { readDebugNames?: boolean; [k: string]: unknown }): { generateNames(): void; applyNames(): void; toText(o: { foldExprs?: boolean; inlineExport?: boolean }): string; validate(): void; destroy(): void } }

/** wasm2wat (names from the "name" section when present, generated otherwise; one instruction per line). */
export function wasmToWat(wabt: WabtModule, bytes: Uint8Array): string {
  const m = wabt.readWasm(bytes, { readDebugNames: true, exceptions: true, mutable_globals: true, sat_float_to_int: true, sign_extension: true, simd: true, threads: true, multi_value: true, tail_call: true, bulk_memory: true, reference_types: true, extended_const: true });
  try { m.generateNames(); m.applyNames(); return m.toText({ foldExprs: false, inlineExport: false }); } finally { m.destroy(); }
}

export interface WatFunction { name: string; index: number; text: string; calls: string[]; callIndirect: number; instructions: number; imported: boolean }

/** Split WAT into functions (in index order: imported functions first, as in the binary). */
export function splitWat(wat: string): WatFunction[] {
  const out: WatFunction[] = []; let idx = 0;
  for (const line of wat.split("\n")) {
    const imp = line.match(/^\s*\(import "[^"]*" "[^"]*" \(func (\$[^\s()]+)/);
    if (imp) out.push({ name: imp[1]!.slice(1), index: idx++, text: line.trim(), calls: [], callIndirect: 0, instructions: 0, imported: true });
  }
  const re = /^ {2}\(func (\$[^\s()]+)/;
  const lines = wat.split("\n"); let cur: WatFunction | null = null; let buf: string[] = [];
  const flush = () => { if (cur) { cur.text = buf.join("\n"); out.push(cur); } cur = null; buf = []; };
  for (const line of lines) {
    const m = line.match(re);
    if (m) { flush(); cur = { name: m[1]!.slice(1), index: idx++, text: "", calls: [], callIndirect: 0, instructions: 0, imported: false }; buf.push(line); continue; }
    if (!cur) continue;
    if (/^ {2}\(/.test(line)) { flush(); continue; } // next top-level field
    buf.push(line);
    const t = line.trim(); if (!t || t.startsWith("(local") || t.startsWith(";;")) continue;
    const c = t.match(/^(?:return_)?call (\$[^\s()]+)/); if (c && !cur.calls.includes(c[1]!.slice(1))) cur.calls.push(c[1]!.slice(1));
    if (/^(?:return_)?call_indirect/.test(t)) cur.callIndirect++;
    cur.instructions++;
  }
  flush();
  // a function's closing paren sits on its last instruction line; strip the trailing ")" of the module from the last one
  const last = out.filter((f) => !f.imported).pop(); if (last) last.text = last.text.replace(/\)\s*$/, "");
  return out;
}

export interface CallGraph { nodes: { id: string; imported: boolean; exported: boolean }[]; edges: { from: string; to: string }[] }
export function wasmCallGraph(fns: WatFunction[], exported: string[] = []): CallGraph {
  return { nodes: fns.map((f) => ({ id: f.name, imported: f.imported, exported: exported.includes(f.name) })), edges: fns.flatMap((f) => f.calls.map((to) => ({ from: f.name, to }))) };
}
