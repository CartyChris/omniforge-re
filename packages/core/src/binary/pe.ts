/** PE/COFF (PE32 and PE32+): DOS/COFF/optional headers, sections, imports (+ delay-load), exports, resources, Rich header, debug info. */
import { Reader, utf8 } from "./bytes.js";
import { BinaryParseError, hex, perms, type Arch, type BinaryInfo, type BinExport, type BinImport, type BinSection, type BinSymbol, type HeaderField } from "./types.js";

const MACHINES: Record<number, [string, Arch]> = {
  0x14c: ["Intel 386", "x86"], 0x8664: ["AMD64", "x86_64"], 0x1c0: ["ARM", "arm"], 0x1c4: ["ARM Thumb-2", "arm"], 0xaa64: ["ARM64", "arm64"], 0xa641: ["ARM64EC", "arm64"],
  0x5032: ["RISC-V 32", "riscv32"], 0x5064: ["RISC-V 64", "riscv64"], 0x166: ["MIPS R4000", "mips"], 0x1f0: ["PowerPC", "ppc"], 0x200: ["Intel Itanium", "unknown"],
};
const SUBSYSTEMS: Record<number, string> = { 1: "native", 2: "Windows GUI", 3: "Windows console", 5: "OS/2 console", 7: "POSIX console", 9: "Windows CE GUI", 10: "EFI application", 11: "EFI boot driver", 12: "EFI runtime driver", 14: "Xbox", 16: "Windows boot application" };
const RES_TYPES: Record<number, string> = { 1: "Cursor", 2: "Bitmap", 3: "Icon", 4: "Menu", 5: "Dialog", 6: "String table", 7: "Font directory", 8: "Font", 9: "Accelerators", 10: "Raw data", 11: "Message table", 12: "Cursor group", 14: "Icon group", 16: "Version info", 17: "Dialog include", 19: "Plug and Play", 20: "VxD", 21: "Animated cursor", 22: "Animated icon", 23: "HTML", 24: "Manifest" };
const DIRS = ["Export", "Import", "Resource", "Exception", "Certificate", "Base relocation", "Debug", "Architecture", "Global pointer", "TLS", "Load config", "Bound import", "IAT", "Delay import", "CLR runtime", "Reserved"];

export function isPe(b: Uint8Array) {
  if (b.length < 0x40 || b[0] !== 0x4d || b[1] !== 0x5a) return false;
  const off = b[0x3c]! | (b[0x3d]! << 8) | (b[0x3e]! << 16) | (b[0x3f]! << 24);
  return off > 0 && off + 4 <= b.length && b[off] === 0x50 && b[off + 1] === 0x45 && b[off + 2] === 0 && b[off + 3] === 0;
}

export interface ResourceSummary { type: string; id: number | string; count: number; bytes: number }

export function parsePe(bytes: Uint8Array): BinaryInfo {
  if (!isPe(bytes)) throw new BinaryParseError("Not a PE file (missing MZ/PE signatures)");
  const r = new Reader(bytes, true); const warnings: string[] = [];
  const peOff = r.u32(0x3c); const coff = peOff + 4;
  const machine = r.u16(coff), nsec = r.u16(coff + 2), timestamp = r.u32(coff + 4), optSize = r.u16(coff + 16), characteristics = r.u16(coff + 18);
  const opt = coff + 20; const magic = optSize ? r.u16(opt) : 0;
  if (optSize && magic !== 0x10b && magic !== 0x20b) warnings.push(`Unknown optional header magic ${hex(magic)}`);
  const plus = magic === 0x20b; const bits: 32 | 64 = plus ? 64 : 32; const psz = plus ? 8 : 4;
  const entryRva = optSize ? r.u32(opt + 16) : 0;
  const imageBase = optSize ? (plus ? r.u64(opt + 24) : r.u32(opt + 28)) : 0;
  const subsystem = optSize ? r.u16(opt + 68) : 0; const dllChars = optSize ? r.u16(opt + 70) : 0;
  const ndirs = optSize ? Math.min(r.u32(opt + (plus ? 108 : 92)), 16) : 0; const dirBase = opt + (plus ? 112 : 96);
  const dirs = Array.from({ length: ndirs }, (_, i) => ({ rva: r.u32(dirBase + i * 8), size: r.u32(dirBase + i * 8 + 4) }));
  const m = MACHINES[machine]; const arch: Arch = m?.[1] ?? "unknown";

  /* ---- sections ---- */
  const secOff = opt + optSize; const raw: { name: string; vsize: number; va: number; rawSize: number; rawPtr: number; ch: number }[] = [];
  for (let i = 0; i < Math.min(nsec, 96); i++) {
    const b = secOff + i * 40; if (!r.has(b, 40)) { warnings.push("Section table is truncated"); break; }
    raw.push({ name: r.fixed(b, 8), vsize: r.u32(b + 8), va: r.u32(b + 12), rawSize: r.u32(b + 16), rawPtr: r.u32(b + 20), ch: r.u32(b + 36) });
  }
  const sections: BinSection[] = raw.map((s) => ({
    name: s.name, addr: imageBase + s.va, size: s.vsize || s.rawSize, offset: s.rawPtr, fileSize: Math.min(s.rawSize, Math.max(0, bytes.length - s.rawPtr)),
    perms: perms(!!(s.ch & 0x40000000), !!(s.ch & 0x80000000), !!(s.ch & 0x20000000)), type: s.ch & 0x20 ? "code" : s.ch & 0x40 ? "initialized data" : s.ch & 0x80 ? "uninitialized data" : "other",
    flags: [s.ch & 0x20 && "CNT_CODE", s.ch & 0x40 && "CNT_INITIALIZED_DATA", s.ch & 0x80 && "CNT_UNINITIALIZED_DATA", s.ch & 0x02000000 && "MEM_DISCARDABLE", s.ch & 0x10000000 && "MEM_SHARED"].filter(Boolean) as string[],
  }));
  const rvaToOff = (rva: number): number | undefined => {
    for (const s of raw) { const span = Math.max(s.vsize, s.rawSize); if (rva >= s.va && rva < s.va + span) { const d = rva - s.va; return d < s.rawSize ? s.rawPtr + d : undefined; } }
    return rva < (raw[0]?.rawPtr ?? bytes.length) ? rva : undefined; // headers
  };
  const strAt = (rva: number, max = 512) => { const o = rvaToOff(rva); return o === undefined ? "" : r.cstr(o, max); };
  const dir = (i: number) => (dirs[i] && dirs[i]!.rva && dirs[i]!.size ? dirs[i] : undefined);

  /* ---- imports ---- */
  const imports: BinImport[] = []; const libraries: string[] = [];
  const readThunks = (lib: string, lookupRva: number, iatRva: number, delay = false) => {
    for (let i = 0; i < 20_000 && imports.length < 200_000; i++) {
      const to = rvaToOff(lookupRva + i * psz); if (to === undefined || !r.has(to, psz)) break;
      const v = r.ptr(to, bits); if (!v) break;
      const byOrd = plus ? v >= 2 ** 63 : v >= 2 ** 31;
      const slot = imageBase + iatRva + i * psz;
      if (byOrd) { const ord = r.u16(to); imports.push({ name: `ord${ord}`, library: lib, ordinal: ord, addr: slot, kind: delay ? "delay" : undefined }); } // read the low 16 bits: a 64-bit thunk is too big for a double to hold exactly
      else { const ho = rvaToOff(v % 2 ** 31); imports.push({ name: ho === undefined ? `?${hex(v)}` : r.cstr(ho + 2, 512), library: lib, addr: slot, kind: delay ? "delay" : undefined }); }
    }
  };
  const imp = dir(1);
  if (imp) {
    try {
      for (let d = 0; d < 4096; d++) {
        const o = rvaToOff(imp.rva + d * 20); if (o === undefined || !r.has(o, 20)) break;
        const oft = r.u32(o), nameRva = r.u32(o + 12), ft = r.u32(o + 16); if (!nameRva && !ft) break;
        const lib = strAt(nameRva, 256); libraries.push(lib); readThunks(lib, oft || ft, ft);
      }
    } catch (e) { warnings.push(`Import table is malformed: ${(e as Error).message}`); }
  }
  const dimp = dir(13);
  if (dimp) {
    try {
      for (let d = 0; d < 1024; d++) {
        const o = rvaToOff(dimp.rva + d * 32); if (o === undefined || !r.has(o, 32)) break;
        const attrs = r.u32(o), nameRva = r.u32(o + 4), iat = r.u32(o + 12), int = r.u32(o + 16); if (!nameRva) break;
        const fix = (x: number) => (attrs & 1 ? x : x - imageBase); // old-style delay descriptors hold VAs
        const lib = strAt(fix(nameRva), 256); libraries.push(lib); readThunks(lib, fix(int), fix(iat), true);
      }
    } catch (e) { warnings.push(`Delay-import table is malformed: ${(e as Error).message}`); }
  }

  /* ---- exports ---- */
  const exports: BinExport[] = []; let dllName: string | undefined;
  const exp = dir(0);
  if (exp) {
    try {
      const o = rvaToOff(exp.rva)!; dllName = strAt(r.u32(o + 12), 256);
      const base = r.u32(o + 16), nfun = Math.min(r.u32(o + 20), 65536), nnames = Math.min(r.u32(o + 24), 65536), funcs = r.u32(o + 28), names = r.u32(o + 32), ords = r.u32(o + 36);
      const named = new Map<number, string>();
      for (let i = 0; i < nnames; i++) { const no = rvaToOff(names + i * 4), oo = rvaToOff(ords + i * 2); if (no === undefined || oo === undefined) break; named.set(r.u16(oo), strAt(r.u32(no), 512)); }
      for (let i = 0; i < nfun; i++) {
        const fo = rvaToOff(funcs + i * 4); if (fo === undefined) break; const rva = r.u32(fo); if (!rva) continue;
        const fwd = rva >= exp.rva && rva < exp.rva + exp.size ? strAt(rva, 512) : undefined;
        exports.push({ name: named.get(i) ?? `ord${base + i}`, addr: fwd ? 0 : imageBase + rva, ordinal: base + i, forwarder: fwd });
      }
    } catch (e) { warnings.push(`Export table is malformed: ${(e as Error).message}`); }
  }

  /* ---- resources ---- */
  const resources: ResourceSummary[] = []; let version: Record<string, string> | undefined;
  const res = dir(2);
  if (res) {
    const rootOff = rvaToOff(res.rva);
    if (rootOff !== undefined) {
      try {
        let visits = 0; // a directory that points back at itself would otherwise be walked 2000^4 times
        const leaves = (off: number, depth: number, acc: { rva: number; size: number }[]) => {
          if (depth > 4 || acc.length > 5000) return;
          if (++visits > 20_000) throw new Error("too many nested directories (a loop?)");
          const n = r.u16(off + 12) + r.u16(off + 14);
          for (let i = 0; i < Math.min(n, 2000); i++) {
            const e = off + 16 + i * 8; const data = r.u32(e + 4);
            if (data & 0x80000000) leaves(rootOff + (data & 0x7fffffff), depth + 1, acc);
            else acc.push({ rva: r.u32(rootOff + data), size: r.u32(rootOff + data + 4) });
          }
        };
        const n = r.u16(rootOff + 12) + r.u16(rootOff + 14);
        for (let i = 0; i < Math.min(n, 512); i++) {
          const e = rootOff + 16 + i * 8; const nameId = r.u32(e), data = r.u32(e + 4);
          const id: number | string = nameId & 0x80000000 ? readResName(r, rootOff + (nameId & 0x7fffffff)) : nameId;
          const acc: { rva: number; size: number }[] = [];
          if (data & 0x80000000) leaves(rootOff + (data & 0x7fffffff), 1, acc);
          resources.push({ type: typeof id === "number" ? RES_TYPES[id] ?? `Type ${id}` : id, id, count: acc.length, bytes: acc.reduce((a, x) => a + x.size, 0) });
          if (id === 16 && acc[0]) { const vo = rvaToOff(acc[0].rva); if (vo !== undefined) version = parseVersionInfo(r, vo, acc[0].size); }
        }
      } catch (e) { warnings.push(`Resource directory is malformed: ${(e as Error).message}`); }
    }
  }

  /* ---- debug (CodeView PDB path) ---- */
  let pdb: string | undefined;
  const dbg = dir(6);
  if (dbg) {
    try {
      const o = rvaToOff(dbg.rva);
      for (let i = 0; o !== undefined && i < Math.min(dbg.size / 28, 16); i++) {
        const e = o + i * 28; if (r.u32(e + 12) !== 2) continue; const p = r.u32(e + 24);
        if (r.has(p, 24) && r.fixed(p, 4) === "RSDS") pdb = r.cstr(p + 24, 260);
      }
    } catch { /* optional */ }
  }

  const rich = parseRichHeader(bytes, peOff);
  const isDll = !!(characteristics & 0x2000);
  const entry = entryRva ? imageBase + entryRva : undefined;
  const symbols: BinSymbol[] = [
    ...exports.filter((e) => !e.forwarder).map((e): BinSymbol => ({ name: e.name, addr: e.addr, kind: "function", bind: "global", source: "export-table", section: sectionFor(sections, e.addr) })),
    ...(entry ? [{ name: isDll ? "DllEntryPoint" : "entry", addr: entry, kind: "function" as const, bind: "global" as const, source: "optional-header", section: sectionFor(sections, entry) }] : []),
  ];
  const clr = dir(14);
  const kind = `${plus ? "PE32+" : "PE32"} ${isDll ? "DLL" : characteristics & 0x2 ? "executable" : "object"}${subsystem ? ` (${SUBSYSTEMS[subsystem] ?? `subsystem ${subsystem}`})` : ""}${clr ? " — .NET assembly" : ""}`;
  const headers: HeaderField[] = [
    { label: "Machine", value: m ? `${m[0]} (${hex(machine)})` : hex(machine) }, { label: "Format", value: plus ? "PE32+" : magic === 0x10b ? "PE32" : "COFF" },
    { label: "Timestamp", value: timestamp ? `${hex(timestamp)} (${new Date(timestamp * 1000).toISOString().replace(".000Z", "Z")}${timestamp < 0x30000000 ? ", likely a reproducible-build hash" : ""})` : "0" },
    { label: "Characteristics", value: `${hex(characteristics)}${isDll ? " DLL" : ""}${characteristics & 0x2 ? " EXECUTABLE_IMAGE" : ""}${characteristics & 0x20 ? " LARGE_ADDRESS_AWARE" : ""}` },
    { label: "Entry point", value: entry ? `${hex(entry)} (RVA ${hex(entryRva)})` : "none" }, { label: "Image base", value: hex(imageBase) },
    { label: "Subsystem", value: SUBSYSTEMS[subsystem] ?? String(subsystem) },
    { label: "DLL characteristics", value: [dllChars & 0x40 && "DYNAMIC_BASE (ASLR)", dllChars & 0x20 && "HIGH_ENTROPY_VA", dllChars & 0x100 && "NX_COMPAT (DEP)", dllChars & 0x4000 && "GUARD_CF", dllChars & 0x400 && "NO_SEH"].filter(Boolean).join(", ") || hex(dllChars) },
    ...(dllName ? [{ label: "Export name", value: dllName }] : []), ...(pdb ? [{ label: "PDB path", value: pdb }] : []),
    ...(clr ? [{ label: ".NET", value: "Has a CLR runtime header (managed code: use a .NET decompiler such as ILSpy for the IL)" }] : []),
  ];
  return {
    format: "pe", kind, arch, bits, endian: "little", entry, imageBase, headers, sections,
    segments: [], symbols, imports, exports, libraries: [...new Set(libraries)], warnings,
    extra: { resources, version, rich, dataDirectories: dirs.map((d, i) => ({ name: DIRS[i], ...d })).filter((d) => d.rva), dll: isDll, subsystem, timestamp, pdb, dotnet: !!clr },
    fileOffset: 0,
  };
}

const sectionFor = (sections: BinSection[], addr: number) => sections.find((s) => addr >= s.addr && addr < s.addr + s.size)?.name;

function readResName(r: Reader, off: number) { const n = r.u16(off); let s = ""; for (let i = 0; i < Math.min(n, 256); i++) s += String.fromCharCode(r.u16(off + 2 + i * 2)); return s; }

/** VS_VERSIONINFO → the StringFileInfo key/value pairs (ProductName, FileVersion…). */
export function parseVersionInfo(r: Reader, off: number, size: number): Record<string, string> {
  const out: Record<string, string> = {};
  const wstr = (o: number, max: number) => { let s = ""; let p = o; while (p + 1 < max && r.u16(p)) { s += String.fromCharCode(r.u16(p)); p += 2; } return [s, p + 2] as const; };
  const walk = (o: number, end: number, depth: number) => {
    while (o + 6 <= end && depth < 6) {
      const len = r.u16(o), vlen = r.u16(o + 2), type = r.u16(o + 4); if (len < 6) break;
      const blockEnd = Math.min(o + len, end); const [key, after] = wstr(o + 6, blockEnd); let p = (after + 3) & ~3;
      if (depth === 3 && type === 1 && vlen) { const [val] = wstr(p, blockEnd); out[key] = val; p = blockEnd; }
      else if (vlen) p = (p + (type === 1 ? vlen * 2 : vlen) + 3) & ~3;
      if (key === "VarFileInfo") { o = (blockEnd + 3) & ~3; continue; }
      if (p < blockEnd) walk(p, blockEnd, depth + 1);
      o = (blockEnd + 3) & ~3;
    }
  };
  try { walk(off, off + size, 0); } catch { /* partial */ }
  return out;
}

/** The undocumented MSVC "Rich" header between the DOS stub and the PE header: which compiler/linker builds produced the objects. */
export function parseRichHeader(bytes: Uint8Array, peOff: number): { key: string; entries: { prodId: number; build: number; count: number }[] } | undefined {
  const r = new Reader(bytes, true);
  for (let i = 0x80; i + 8 <= peOff; i += 4) {
    if (r.u32(i) !== 0x68636952) continue; // "Rich"
    const key = r.u32(i + 4); const entries: { prodId: number; build: number; count: number }[] = [];
    for (let j = i - 8; j >= 0x80; j -= 8) {
      const a = (r.u32(j) ^ key) >>> 0, b = (r.u32(j + 4) ^ key) >>> 0;
      if (a === 0 && b === 0) continue; // padding after DanS
      if (a === 0x536e6144) return { key: hex(key, 8), entries: entries.reverse() }; // "DanS"
      entries.push({ prodId: a >>> 16, build: a & 0xffff, count: b });
    }
    return undefined;
  }
  return undefined;
}
void utf8;
