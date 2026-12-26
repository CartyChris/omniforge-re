/** Mach-O (32/64-bit, either endianness) and universal ("fat") binaries: load commands, segments/sections, dylibs, symbols, stubs. */
import { Reader } from "./bytes.js";
import { BinaryParseError, hex, perms, type Arch, type BinaryInfo, type BinExport, type BinImport, type BinSection, type BinSegment, type BinSymbol, type HeaderField } from "./types.js";

const CPU: Record<number, [string, Arch]> = { 7: ["i386", "x86"], 0x01000007: ["x86_64", "x86_64"], 12: ["ARM", "arm"], 0x0100000c: ["ARM64", "arm64"], 0x0200000c: ["ARM64_32", "arm64"], 18: ["PowerPC", "ppc"], 0x01000012: ["PowerPC64", "ppc64"] };
const FILETYPES: Record<number, string> = { 1: "object file", 2: "executable", 3: "fixed VM library", 4: "core file", 5: "preloaded executable", 6: "dynamic library", 7: "dynamic linker", 8: "bundle", 9: "dylib stub", 10: "debug symbols (dSYM)", 11: "kernel extension", 12: "fileset" };
const LC: Record<number, string> = {
  0x1: "LC_SEGMENT", 0x2: "LC_SYMTAB", 0x4: "LC_THREAD", 0x5: "LC_UNIXTHREAD", 0xb: "LC_DYSYMTAB", 0xc: "LC_LOAD_DYLIB", 0xd: "LC_ID_DYLIB", 0xe: "LC_LOAD_DYLINKER", 0xf: "LC_ID_DYLINKER",
  0x19: "LC_SEGMENT_64", 0x1b: "LC_UUID", 0x1d: "LC_CODE_SIGNATURE", 0x1e: "LC_SEGMENT_SPLIT_INFO", 0x20: "LC_LAZY_LOAD_DYLIB", 0x21: "LC_ENCRYPTION_INFO", 0x22: "LC_DYLD_INFO", 0x80000022: "LC_DYLD_INFO_ONLY",
  0x24: "LC_VERSION_MIN_MACOSX", 0x25: "LC_VERSION_MIN_IPHONEOS", 0x26: "LC_FUNCTION_STARTS", 0x27: "LC_DYLD_ENVIRONMENT", 0x80000028: "LC_MAIN", 0x29: "LC_DATA_IN_CODE", 0x2a: "LC_SOURCE_VERSION",
  0x2b: "LC_DYLIB_CODE_SIGN_DRS", 0x2c: "LC_ENCRYPTION_INFO_64", 0x2d: "LC_LINKER_OPTION", 0x2e: "LC_LINKER_OPTIMIZATION_HINT", 0x32: "LC_BUILD_VERSION", 0x80000018: "LC_LOAD_WEAK_DYLIB",
  0x8000001c: "LC_RPATH", 0x8000001f: "LC_REEXPORT_DYLIB", 0x80000023: "LC_LOAD_UPWARD_DYLIB", 0x80000033: "LC_DYLD_EXPORTS_TRIE", 0x80000034: "LC_DYLD_CHAINED_FIXUPS",
};
const PLATFORMS: Record<number, string> = { 1: "macOS", 2: "iOS", 3: "tvOS", 4: "watchOS", 5: "bridgeOS", 6: "Mac Catalyst", 7: "iOS simulator", 8: "tvOS simulator", 9: "watchOS simulator", 10: "DriverKit", 11: "visionOS", 12: "visionOS simulator" };
const ver = (v: number) => `${v >>> 16}.${(v >> 8) & 0xff}.${v & 0xff}`;

export function machoMagic(b: Uint8Array): "fat" | "thin" | null {
  if (b.length < 8) return null;
  const be = (b[0]! << 24 | b[1]! << 16 | b[2]! << 8 | b[3]!) >>> 0;
  if (be === 0xcafebabe || be === 0xcafebabf) { const n = (b[4]! << 24 | b[5]! << 16 | b[6]! << 8 | b[7]!) >>> 0; return n > 0 && n < 30 ? "fat" : null; } // ≥ 30 is a Java class file
  if ([0xfeedface, 0xfeedfacf, 0xcefaedfe, 0xcffaedfe].includes(be)) return "thin";
  return null;
}

export function parseMachO(bytes: Uint8Array): BinaryInfo {
  const kind = machoMagic(bytes);
  if (!kind) throw new BinaryParseError("Not a Mach-O file");
  if (kind === "thin") return parseThin(bytes, 0);
  const r = new Reader(bytes, false); const is64 = r.u32(0) === 0xcafebabf; const n = r.u32(4);
  const slices: NonNullable<BinaryInfo["slices"]> = []; const warnings: string[] = [];
  for (let i = 0; i < n; i++) {
    const b = 8 + i * (is64 ? 32 : 20); if (!r.has(b, is64 ? 32 : 20)) { warnings.push("Universal header is truncated"); break; }
    const cpu = r.u32(b);
    const offset = is64 ? r.u64(b + 8) : r.u32(b + 8), size = is64 ? r.u64(b + 16) : r.u32(b + 12);
    try { const info = parseThin(bytes.subarray(offset, offset + size), offset); slices.push({ arch: info.arch, offset, size, info }); }
    catch (e) { warnings.push(`Slice ${i} (${CPU[cpu]?.[0] ?? hex(cpu)}) could not be parsed: ${(e as Error).message}`); }
  }
  if (!slices.length) throw new BinaryParseError("Universal binary has no readable slices");
  const main = slices[0]!.info;
  return { ...main, format: "macho-fat", kind: `Mach-O universal binary (${slices.map((s) => s.arch).join(", ")})`, headers: [{ label: "Universal", value: `${slices.length} architectures: ${slices.map((s) => `${s.arch} @ ${hex(s.offset)} (${s.size} bytes)`).join("; ")}` }, ...main.headers], warnings: [...warnings, ...main.warnings], slices };
}

function parseThin(bytes: Uint8Array, fileOffset: number): BinaryInfo {
  const m0 = (bytes[0]! << 24 | bytes[1]! << 16 | bytes[2]! << 8 | bytes[3]!) >>> 0;
  const le = m0 === 0xcefaedfe || m0 === 0xcffaedfe; const is64 = m0 === 0xfeedfacf || m0 === 0xcffaedfe;
  const r = new Reader(bytes, le); const bits: 32 | 64 = is64 ? 64 : 32; const warnings: string[] = [];
  const cputype = r.u32(4), filetype = r.u32(12), ncmds = r.u32(16), flags = r.u32(24);
  const cpu = CPU[cputype]; const arch: Arch = cpu?.[1] ?? "unknown";
  const segments: BinSegment[] = []; const sections: BinSection[] = []; const libraries: string[] = []; const commands: { cmd: string; size: number; detail?: string }[] = [];
  const rawSects: { name: string; addr: number; size: number; type: number; attrs: number; r1: number; r2: number }[] = [];
  let symtab: { symoff: number; nsyms: number; stroff: number; strsize: number } | undefined; let indirect: { off: number; n: number } | undefined;
  let entryoff: number | undefined; let threadPc: number | undefined; let uuid: string | undefined; let build: string | undefined; let funcStarts: { off: number; size: number } | undefined; const rpaths: string[] = [];
  let encrypted = false;
  let o = is64 ? 32 : 28;
  for (let i = 0; i < Math.min(ncmds, 4096); i++) {
    if (!r.has(o, 8)) { warnings.push("Load commands are truncated"); break; }
    const cmd = r.u32(o), size = r.u32(o + 4); if (size < 8) { warnings.push(`Load command ${i} has an invalid size`); break; }
    let detail: string | undefined;
    try {
      if (cmd === 0x1 || cmd === 0x19) {
        const s64 = cmd === 0x19; const name = r.fixed(o + 8, 16);
        const vmaddr = s64 ? r.u64(o + 24) : r.u32(o + 24), vmsize = s64 ? r.u64(o + 32) : r.u32(o + 28), fileoff = s64 ? r.u64(o + 40) : r.u32(o + 32), filesize = s64 ? r.u64(o + 48) : r.u32(o + 36);
        const initprot = r.u32(o + (s64 ? 60 : 44)), nsects = r.u32(o + (s64 ? 64 : 48));
        const p = perms(!!(initprot & 1), !!(initprot & 2), !!(initprot & 4));
        segments.push({ name, addr: vmaddr, size: vmsize, offset: fileoff, fileSize: filesize, perms: p, type: "segment" }); detail = name;
        let so = o + (s64 ? 72 : 56);
        for (let j = 0; j < Math.min(nsects, 512); j++) {
          const sname = r.fixed(so, 16), seg = r.fixed(so + 16, 16);
          const addr = s64 ? r.u64(so + 32) : r.u32(so + 32), ssize = s64 ? r.u64(so + 40) : r.u32(so + 36); const sb = so + (s64 ? 48 : 40);
          const offset = r.u32(sb), sflags = r.u32(sb + 16), r1 = r.u32(sb + 20), r2 = r.u32(sb + 24); const type = sflags & 0xff, attrs = sflags & 0xffffff00;
          const zerofill = type === 1 || type === 0xc || type === 0x12;
          const code = !!(attrs & 0x80000000) || !!(attrs & 0x400) || type === 8; // only sections holding instructions are executable
          sections.push({ name: `${seg},${sname}`, addr, size: ssize, offset, fileSize: zerofill ? 0 : ssize, perms: perms(p.r, p.w, p.x && code), segment: seg, type: SECT_TYPES[type] ?? hex(type), flags: [attrs & 0x80000000 && "PURE_INSTRUCTIONS", attrs & 0x400 && "SOME_INSTRUCTIONS"].filter(Boolean) as string[] });
          rawSects.push({ name: `${seg},${sname}`, addr, size: ssize, type, attrs, r1, r2 });
          so += s64 ? 80 : 68;
        }
      } else if (cmd === 0x2) symtab = { symoff: r.u32(o + 8), nsyms: r.u32(o + 12), stroff: r.u32(o + 16), strsize: r.u32(o + 20) };
      else if (cmd === 0xb) indirect = { off: r.u32(o + 56), n: r.u32(o + 60) };
      else if ([0xc, 0xd, 0x20, 0x80000018, 0x8000001f, 0x80000023].includes(cmd)) { const nm = r.cstr(o + r.u32(o + 8), size); detail = nm; if (cmd !== 0xd) libraries.push(nm); }
      else if (cmd === 0xe) detail = r.cstr(o + r.u32(o + 8), size);
      else if (cmd === 0x8000001c) { detail = r.cstr(o + r.u32(o + 8), size); rpaths.push(detail); }
      else if (cmd === 0x80000028) { entryoff = r.u64(o + 8); detail = `entryoff ${hex(entryoff)}`; }
      else if (cmd === 0x5 || cmd === 0x4) { const flavor = r.u32(o + 8); if (arch === "x86_64" && flavor === 4) threadPc = r.u64(o + 16 + 16 * 8); else if (arch === "arm64" && flavor === 6) threadPc = r.u64(o + 16 + 32 * 8); else if (arch === "x86" && flavor === 1) threadPc = r.u32(o + 16 + 10 * 4); }
      else if (cmd === 0x1b) { uuid = Array.from(r.slice(o + 8, 16), (b) => b.toString(16).padStart(2, "0")).join("").replace(/^(.{8})(.{4})(.{4})(.{4})/, "$1-$2-$3-$4-").toUpperCase(); detail = uuid; }
      else if (cmd === 0x32) { build = `${PLATFORMS[r.u32(o + 8)] ?? `platform ${r.u32(o + 8)}`} ${ver(r.u32(o + 12))} (SDK ${ver(r.u32(o + 16))})`; detail = build; }
      else if (cmd === 0x24 || cmd === 0x25) { build = `${cmd === 0x24 ? "macOS" : "iOS"} ${ver(r.u32(o + 8))} (SDK ${ver(r.u32(o + 12))})`; detail = build; }
      else if (cmd === 0x26) funcStarts = { off: r.u32(o + 8), size: r.u32(o + 12) };
      else if (cmd === 0x21 || cmd === 0x2c) { const id = r.u32(o + 16); encrypted ||= id !== 0; detail = `cryptid ${id}`; }
    } catch (e) { warnings.push(`${LC[cmd] ?? hex(cmd)} is malformed: ${(e as Error).message}`); }
    commands.push({ cmd: LC[cmd] ?? hex(cmd), size, detail });
    o += size;
  }
  if (encrypted) warnings.push("The code is encrypted (FairPlay, cryptid ≠ 0): disassembly of __TEXT shows ciphertext, not instructions.");

  /* ---- symbols ---- */
  const symbols: BinSymbol[] = []; const imports: BinImport[] = []; const exports: BinExport[] = []; const symNames: string[] = []; const symLib: (string | undefined)[] = [];
  if (symtab) {
    const ent = is64 ? 16 : 12;
    for (let i = 0; i < Math.min(symtab.nsyms, 500_000); i++) {
      const b = symtab.symoff + i * ent; if (!r.has(b, ent)) { warnings.push("Symbol table is truncated"); break; }
      const strx = r.u32(b), type = r.u8(b + 4), sect = r.u8(b + 5), desc = r.u16(b + 6), value = is64 ? r.u64(b + 8) : r.u32(b + 8);
      const name = strx && strx < symtab.strsize ? r.cstr(symtab.stroff + strx, 1024) : ""; symNames.push(name);
      const ord = (desc >> 8) & 0xff; const lib = ord > 0 && ord <= libraries.length ? libraries[ord - 1] : undefined; symLib.push(lib);
      if (type & 0xe0 || !name) continue; // stabs (debug) entries
      const t = type & 0xe, ext = !!(type & 1);
      if (t === 0 && ext) { imports.push({ name, library: lib, kind: desc & 0x40 ? "weak" : undefined }); continue; }
      if (t !== 0xe) continue;
      const s = rawSects[sect - 1]; const code = !!s && (!!(s.attrs & 0x80000000) || !!(s.attrs & 0x400));
      symbols.push({ name, addr: value, kind: code ? "function" : "object", bind: ext ? "global" : "local", source: "nlist", section: s?.name });
      if (ext) exports.push({ name, addr: value, kind: code ? "func" : "object" });
    }
  }
  /* ---- stubs / pointer sections → which import each slot or stub belongs to ---- */
  if (indirect && symtab) {
    const byName = new Map(imports.map((im) => [im.name, im]));
    for (const s of rawSects) {
      const stubs = s.type === 8, ptrs = s.type === 6 || s.type === 7; if (!stubs && !ptrs) continue;
      const step = stubs ? s.r2 : bits / 8; if (!step) continue;
      for (let k = 0; k < Math.min(s.size / step, 100_000); k++) {
        const io = indirect.off + (s.r1 + k) * 4; if (!r.has(io, 4)) break; const idx = r.u32(io);
        if (idx & 0xc0000000) continue; const nm = symNames[idx]; if (!nm) continue;
        let im = byName.get(nm); if (!im) { im = { name: nm, library: symLib[idx] }; imports.push(im); byName.set(nm, im); }
        if (stubs) im.stub ??= s.addr + k * step; else im.addr ??= s.addr + k * step;
      }
    }
  }
  /* ---- LC_FUNCTION_STARTS ---- */
  const text = segments.find((s) => s.name === "__TEXT");
  const functionStarts: number[] = [];
  if (funcStarts && text) {
    try { let p = funcStarts.off, addr = text.addr; const end = p + funcStarts.size; while (p < end && functionStarts.length < 200_000) { const [d, n] = r.uleb(p); p += n; if (!d) break; addr += d; functionStarts.push(addr); } }
    catch { warnings.push("LC_FUNCTION_STARTS is malformed"); }
  }
  const named = new Set(symbols.map((s) => s.addr)); // large apps have hundreds of thousands of both
  for (const a of functionStarts) if (!named.has(a)) symbols.push({ name: `func_${a.toString(16)}`, addr: a, kind: "function", source: "function-starts", section: sections.find((s) => a >= s.addr && a < s.addr + s.size)?.name });

  const entry = entryoff !== undefined && text ? text.addr + entryoff : threadPc;
  const headers: HeaderField[] = [
    { label: "Magic", value: `${hex(m0)} (${bits}-bit, ${le ? "little" : "big"} endian)` }, { label: "CPU", value: cpu ? cpu[0] : hex(cputype) }, { label: "File type", value: FILETYPES[filetype] ?? String(filetype) },
    { label: "Load commands", value: String(ncmds) }, { label: "Flags", value: `${hex(flags)}${flags & 0x200000 ? " PIE" : ""}${flags & 0x4 ? " DYLDLINK" : ""}${flags & 0x80 ? " TWOLEVEL" : ""}` },
    { label: "Entry point", value: entry !== undefined ? hex(entry) : "none" }, ...(uuid ? [{ label: "UUID", value: uuid }] : []), ...(build ? [{ label: "Minimum OS", value: build }] : []),
    ...(rpaths.length ? [{ label: "rpaths", value: rpaths.join(", ") }] : []),
  ];
  return {
    format: "macho", kind: `Mach-O ${bits}-bit ${FILETYPES[filetype] ?? "file"}`, arch, bits, endian: le ? "little" : "big", entry, imageBase: text?.addr ?? 0,
    headers, sections, segments, symbols, imports, exports, libraries, warnings, extra: { loadCommands: commands, functionStarts: functionStarts.length, encrypted, filetype, cputype }, fileOffset,
  };
}

const SECT_TYPES: Record<number, string> = { 0: "S_REGULAR", 1: "S_ZEROFILL", 2: "S_CSTRING_LITERALS", 3: "S_4BYTE_LITERALS", 4: "S_8BYTE_LITERALS", 5: "S_LITERAL_POINTERS", 6: "S_NON_LAZY_SYMBOL_POINTERS", 7: "S_LAZY_SYMBOL_POINTERS", 8: "S_SYMBOL_STUBS", 9: "S_MOD_INIT_FUNC_POINTERS", 0xa: "S_MOD_TERM_FUNC_POINTERS", 0xb: "S_COALESCED", 0xc: "S_GB_ZEROFILL", 0xd: "S_INTERPOSING", 0xe: "S_16BYTE_LITERALS", 0x10: "S_DTRACE_DOF", 0x12: "S_THREAD_LOCAL_ZEROFILL", 0x13: "S_THREAD_LOCAL_VARIABLES" };
