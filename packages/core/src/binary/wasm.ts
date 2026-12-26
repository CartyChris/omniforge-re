/** WebAssembly binary modules: sections, types, imports/exports, functions (with code offsets), globals, memory, data, "name" section. */
import { Reader, utf8 } from "./bytes.js";
import { BinaryParseError, perms, type BinaryInfo, type BinExport, type BinImport, type BinSection, type BinSymbol } from "./types.js";

const SECTION_NAMES = ["custom", "type", "import", "function", "table", "memory", "global", "export", "start", "element", "code", "data", "datacount", "tag"];
const VALTYPES: Record<number, string> = { 0x7f: "i32", 0x7e: "i64", 0x7d: "f32", 0x7c: "f64", 0x7b: "v128", 0x70: "funcref", 0x6f: "externref" };
const KINDS = ["func", "table", "memory", "global", "tag"];

export interface WasmFunction { index: number; name: string; type: number; signature: string; imported: boolean; module?: string; field?: string; exportNames: string[]; bodyOffset?: number; bodySize?: number }
export interface WasmData { index: number; offset?: number; mode: "active" | "passive"; size: number; fileOffset: number; preview: string }
export interface WasmModuleInfo { types: string[]; functions: WasmFunction[]; globals: { index: number; type: string; mutable: boolean; imported: boolean; name?: string }[]; memories: { min: number; max?: number; imported: boolean; shared?: boolean }[]; tables: { type: string; min: number; max?: number }[]; data: WasmData[]; start?: number; moduleName?: string; customSections: string[] }

export const isWasm = (b: Uint8Array) => b.length >= 8 && b[0] === 0 && b[1] === 0x61 && b[2] === 0x73 && b[3] === 0x6d;

export function parseWasm(bytes: Uint8Array): BinaryInfo {
  if (!isWasm(bytes)) throw new BinaryParseError("Not a WebAssembly module (missing \\0asm magic)");
  const r = new Reader(bytes, true); const version = r.u32(4); const warnings: string[] = [];
  if (version !== 1) warnings.push(`Unusual WebAssembly version ${version} (components and future versions are only partly understood)`);
  const sections: BinSection[] = []; const types: string[] = []; const funcs: WasmFunction[] = []; const imports: BinImport[] = []; const exports: BinExport[] = [];
  const globals: WasmModuleInfo["globals"] = []; const memories: WasmModuleInfo["memories"] = []; const tables: WasmModuleInfo["tables"] = []; const data: WasmData[] = []; const custom: string[] = [];
  let start: number | undefined; let moduleName: string | undefined; let nImportedFuncs = 0; let definedTypes: number[] = []; const fnNames = new Map<number, string>();
  const name = (p: number): [string, number] => { const [n, l] = r.uleb(p); return [utf8(r.slice(p + l, n)), l + n]; };
  const limits = (p: number): [{ min: number; max?: number; shared?: boolean }, number] => { const f = r.u8(p); let q = p + 1; const [min, l1] = r.uleb(q); q += l1; let max: number | undefined; if (f & 1) { const [mx, l2] = r.uleb(q); q += l2; max = mx; } return [{ min, max, shared: !!(f & 2) || undefined }, q - p]; };
  const constExpr = (p: number): [number | undefined, number] => {
    let q = p; let val: number | undefined;
    for (let guard = 0; guard < 64; guard++) {
      const op = r.u8(q++);
      if (op === 0x0b) return [val, q - p];
      if (op === 0x41 || op === 0x42) { const [v, l] = r.sleb(q); q += l; val = v; }
      else if (op === 0x23 || op === 0xd2) { const [, l] = r.uleb(q); q += l; }
      else if (op === 0x43) q += 4; else if (op === 0x44) q += 8; else if (op === 0xd0) q += 1;
      else if (op === 0x6a || op === 0x6b || op === 0x6c || op === 0x7c || op === 0x7d || op === 0x7e) { /* extended-const arithmetic */ }
      else throw new BinaryParseError(`Unsupported opcode 0x${op.toString(16)} in a constant expression`);
    }
    throw new BinaryParseError("Constant expression is too long");
  };
  let p = 8;
  while (p < bytes.length) {
    const id = r.u8(p); const [size, l] = r.uleb(p + 1); const body = p + 1 + l; const end = body + size;
    if (end > bytes.length) { warnings.push(`Section ${SECTION_NAMES[id] ?? id} runs past the end of the file`); break; }
    let label = SECTION_NAMES[id] ?? `unknown(${id})`;
    try {
      let q = body; const vec = () => { const [n, k] = r.uleb(q); q += k; return n; };
      switch (id) {
        case 0: { const [nm, k] = name(q); q += k; label = `custom:${nm}`; custom.push(nm); if (nm === "name") parseNames(r, q, end, fnNames, (m) => (moduleName = m)); break; }
        case 1: for (let i = 0, n = vec(); i < n; i++) {
          const form = r.u8(q++); if (form !== 0x60) { warnings.push(`Type ${i} uses form 0x${form.toString(16)} (GC proposal) — later types not decoded`); break; }
          const np = vec(); const ps: string[] = []; for (let j = 0; j < np; j++) ps.push(VALTYPES[r.u8(q++)] ?? "?");
          const nr = vec(); const rs: string[] = []; for (let j = 0; j < nr; j++) rs.push(VALTYPES[r.u8(q++)] ?? "?");
          types.push(`(${ps.join(", ")}) -> (${rs.join(", ")})`);
        } break;
        case 2: for (let i = 0, n = vec(); i < n; i++) {
          const [mod, k1] = name(q); q += k1; const [field, k2] = name(q); q += k2; const kind = r.u8(q++);
          if (kind === 0) { const [t, k] = r.uleb(q); q += k; funcs.push({ index: nImportedFuncs++, name: `${mod}.${field}`, type: t, signature: types[t] ?? "?", imported: true, module: mod, field, exportNames: [] }); imports.push({ name: field, library: mod, kind: "func", detail: types[t] }); }
          else if (kind === 1) { const rt = r.u8(q++); const [lim, k] = limits(q); q += k; tables.push({ type: VALTYPES[rt] ?? "?", ...lim }); imports.push({ name: field, library: mod, kind: "table" }); }
          else if (kind === 2) { const [lim, k] = limits(q); q += k; memories.push({ ...lim, imported: true }); imports.push({ name: field, library: mod, kind: "memory", detail: `${lim.min}${lim.max !== undefined ? `..${lim.max}` : ""} pages` }); }
          else if (kind === 3) { const vt = r.u8(q++); const mut = r.u8(q++); globals.push({ index: globals.length, type: VALTYPES[vt] ?? "?", mutable: !!mut, imported: true, name: `${mod}.${field}` }); imports.push({ name: field, library: mod, kind: "global", detail: `${mut ? "mut " : ""}${VALTYPES[vt] ?? "?"}` }); }
          else if (kind === 4) { q += 1; const [, k] = r.uleb(q); q += k; imports.push({ name: field, library: mod, kind: "tag" }); }
          else throw new BinaryParseError(`Unknown import kind ${kind}`);
        } break;
        case 3: definedTypes = []; for (let i = 0, n = vec(); i < n; i++) { const [t, k] = r.uleb(q); q += k; definedTypes.push(t); } break;
        case 4: for (let i = 0, n = vec(); i < n; i++) { const rt = r.u8(q++); const [lim, k] = limits(q); q += k; tables.push({ type: VALTYPES[rt] ?? "?", ...lim }); } break;
        case 5: for (let i = 0, n = vec(); i < n; i++) { const [lim, k] = limits(q); q += k; memories.push({ ...lim, imported: false }); } break;
        case 6: for (let i = 0, n = vec(); i < n; i++) { const vt = r.u8(q++), mut = r.u8(q++); const [, k] = constExpr(q); q += k; globals.push({ index: globals.length, type: VALTYPES[vt] ?? "?", mutable: !!mut, imported: false }); } break;
        case 7: for (let i = 0, n = vec(); i < n; i++) { const [nm, k] = name(q); q += k; const kind = r.u8(q++); const [idx, k2] = r.uleb(q); q += k2; exports.push({ name: nm, addr: idx, kind: KINDS[kind] ?? String(kind) }); } break;
        case 8: start = r.uleb(q)[0]; break;
        case 10: {
          const n = vec(); if (n !== definedTypes.length) warnings.push(`Code section has ${n} bodies but the function section declares ${definedTypes.length}`);
          for (let i = 0; i < n; i++) { const [sz, k] = r.uleb(q); q += k; const idx = nImportedFuncs + i; const t = definedTypes[i] ?? 0; funcs.push({ index: idx, name: `func${idx}`, type: t, signature: types[t] ?? "?", imported: false, exportNames: [], bodyOffset: q, bodySize: sz }); q += sz; }
          break;
        }
        case 11: for (let i = 0, n = vec(); i < n; i++) {
          const [flags, k] = r.uleb(q); q += k; let off: number | undefined;
          if (flags === 2) { const [, k2] = r.uleb(q); q += k2; }
          if (flags === 0 || flags === 2) { const [v, k3] = constExpr(q); q += k3; off = v; }
          const [sz, k4] = r.uleb(q); q += k4; const seg = r.slice(q, sz);
          data.push({ index: i, offset: off, mode: flags === 1 ? "passive" : "active", size: sz, fileOffset: q, preview: printable(seg.subarray(0, 64)) }); q += sz;
        } break;
      }
    } catch (e) { warnings.push(`${label} section could not be fully decoded: ${(e as Error).message}`); }
    sections.push({ name: label, addr: p, size: end - p, offset: body, fileSize: size, perms: perms(true, false, id === 10), type: label });
    p = end;
  }
  for (const f of funcs) { const nm = fnNames.get(f.index); if (nm) f.name = nm; }
  const byIndex = new Map(funcs.map((f) => [f.index, f]));
  for (const e of exports) if (e.kind === "func") { const f = byIndex.get(e.addr); if (f) { f.exportNames.push(e.name); if (/^func\d+$/.test(f.name)) f.name = e.name; } }
  const symbols: BinSymbol[] = funcs.map((f) => ({ name: f.name, addr: f.index, size: f.bodySize, kind: f.imported ? "import" : "function", bind: f.exportNames.length ? "global" : "local", source: fnNames.has(f.index) ? "name-section" : f.exportNames.length ? "export" : f.imported ? "import" : "index" }));
  const wasm: WasmModuleInfo = { types, functions: funcs, globals, memories, tables, data, start, moduleName, customSections: custom };
  const defined = funcs.filter((f) => !f.imported).length;
  return {
    format: "wasm", kind: "WebAssembly module", arch: "wasm", bits: 32, endian: "little", entry: undefined, imageBase: 0,
    headers: [
      { label: "Version", value: String(version) }, ...(moduleName ? [{ label: "Module name", value: moduleName }] : []),
      { label: "Types", value: String(types.length) }, { label: "Functions", value: `${defined} defined + ${nImportedFuncs} imported` },
      { label: "Memories", value: memories.map((m) => `${m.min}${m.max !== undefined ? `..${m.max}` : ""} pages${m.imported ? " (imported)" : ""}${m.shared ? " shared" : ""}`).join(", ") || "none" },
      { label: "Globals", value: String(globals.length) }, { label: "Tables", value: String(tables.length) }, { label: "Data segments", value: String(data.length) },
      { label: "Start function", value: start !== undefined ? `${start} (${funcs.find((f) => f.index === start)?.name ?? "?"})` : "none" },
      { label: "Custom sections", value: custom.join(", ") || "none" },
    ],
    sections, segments: [], symbols, imports, exports, libraries: [...new Set(imports.map((i) => i.library!).filter(Boolean))], warnings, extra: { wasm }, fileOffset: 0,
  };
}

function parseNames(r: Reader, p: number, end: number, fnNames: Map<number, string>, setModule: (n: string) => void) {
  while (p < end) {
    const id = r.u8(p); const [size, l] = r.uleb(p + 1); const body = p + 1 + l;
    if (id === 0) { const [n, k] = r.uleb(body); setModule(utf8(r.slice(body + k, n))); }
    if (id === 1) {
      let q = body; const [n, k] = r.uleb(q); q += k;
      for (let i = 0; i < n && q < body + size; i++) { const [idx, k1] = r.uleb(q); q += k1; const [len, k2] = r.uleb(q); q += k2; fnNames.set(idx, utf8(r.slice(q, len))); q += len; }
    }
    p = body + size;
  }
}
const printable = (b: Uint8Array) => Array.from(b, (c) => (c >= 32 && c < 127 ? String.fromCharCode(c) : ".")).join("");
