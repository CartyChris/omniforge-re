/** ELF (32/64-bit, little/big endian): header, program headers, sections, symtab/dynsym, dynamic imports with versions, notes. */
import { Reader } from "./bytes.js";
import { BinaryParseError, hex, perms, type Arch, type BinaryInfo, type BinExport, type BinImport, type BinSection, type BinSegment, type BinSymbol, type HeaderField } from "./types.js";

const MACHINES: Record<number, [string, Arch | ((bits: number) => Arch)]> = {
  2: ["SPARC", "sparc"], 3: ["Intel 80386", "x86"], 4: ["Motorola 68000", "m68k"], 8: ["MIPS", (b) => (b === 64 ? "mips64" : "mips")], 20: ["PowerPC", "ppc"], 21: ["PowerPC64", "ppc64"],
  22: ["IBM S/390", "s390x"], 40: ["ARM", "arm"], 43: ["SPARC V9", "sparc64"], 62: ["AMD x86-64", "x86_64"], 183: ["AArch64", "arm64"], 243: ["RISC-V", (b) => (b === 64 ? "riscv64" : "riscv32")],
  247: ["Linux BPF", "unknown"], 258: ["LoongArch", "unknown"],
};
const ET = ["none", "relocatable object", "executable", "shared object", "core dump"];
const PT: Record<number, string> = { 0: "NULL", 1: "LOAD", 2: "DYNAMIC", 3: "INTERP", 4: "NOTE", 5: "SHLIB", 6: "PHDR", 7: "TLS", 0x6474e550: "GNU_EH_FRAME", 0x6474e551: "GNU_STACK", 0x6474e552: "GNU_RELRO", 0x6474e553: "GNU_PROPERTY", 0x70000003: "ARM_EXIDX" };
const SHT: Record<number, string> = { 0: "NULL", 1: "PROGBITS", 2: "SYMTAB", 3: "STRTAB", 4: "RELA", 5: "HASH", 6: "DYNAMIC", 7: "NOTE", 8: "NOBITS", 9: "REL", 11: "DYNSYM", 14: "INIT_ARRAY", 15: "FINI_ARRAY", 16: "PREINIT_ARRAY", 17: "GROUP", 18: "SYMTAB_SHNDX", 0x6ffffff6: "GNU_HASH", 0x6ffffffe: "VERNEED", 0x6fffffff: "VERSYM", 0x6ffffffd: "VERDEF", 0x70000001: "ARM_EXIDX", 0x70000003: "ARM_ATTRIBUTES", 0x70000006: "MIPS_REGINFO", 0x7000002a: "MIPS_ABIFLAGS" };
const OSABI: Record<number, string> = { 0: "System V", 3: "Linux", 6: "Solaris", 9: "FreeBSD", 12: "OpenBSD", 97: "ARM", 255: "Standalone" };

interface Shdr { name: string; type: number; flags: number; addr: number; offset: number; size: number; link: number; info: number; entsize: number }

export function isElf(b: Uint8Array) { return b.length >= 16 && b[0] === 0x7f && b[1] === 0x45 && b[2] === 0x4c && b[3] === 0x46; }

export function parseElf(bytes: Uint8Array): BinaryInfo {
  if (!isElf(bytes)) throw new BinaryParseError("Not an ELF file (missing \\x7fELF magic)");
  const cls = bytes[4], data = bytes[5];
  if (cls !== 1 && cls !== 2) throw new BinaryParseError(`Unknown ELF class ${cls}`);
  if (data !== 1 && data !== 2) throw new BinaryParseError(`Unknown ELF data encoding ${data}`);
  const bits = cls === 2 ? 64 : 32; const r = new Reader(bytes, data === 1); const w = bits === 64 ? 8 : 4;
  const warnings: string[] = [];
  const type = r.u16(16), machine = r.u16(18);
  let o = 24; const entry = r.ptr(o, bits); o += w; const phoff = r.ptr(o, bits); o += w; const shoff = r.ptr(o, bits); o += w;
  const flags = r.u32(o); o += 4; o += 2; /* ehsize */ const phentsize = r.u16(o); const phnum = r.u16(o + 2); const shentsize = r.u16(o + 4); let shnum = r.u16(o + 6); let shstrndx = r.u16(o + 8);
  const m = MACHINES[machine]; const arch: Arch = m ? (typeof m[1] === "function" ? m[1](bits) : m[1]) : "unknown";

  /* ---- sections ---- */
  const shdrs: Shdr[] = [];
  const readShdr = (i: number): Shdr => {
    const b = shoff + i * shentsize;
    return bits === 64
      ? { name: String(r.u32(b)), type: r.u32(b + 4), flags: r.u64(b + 8), addr: r.u64(b + 16), offset: r.u64(b + 24), size: r.u64(b + 32), link: r.u32(b + 40), info: r.u32(b + 44), entsize: r.u64(b + 56) }
      : { name: String(r.u32(b)), type: r.u32(b + 4), flags: r.u32(b + 8), addr: r.u32(b + 12), offset: r.u32(b + 16), size: r.u32(b + 20), link: r.u32(b + 24), info: r.u32(b + 28), entsize: r.u32(b + 36) };
  };
  if (shoff && shentsize) {
    try {
      if (shnum === 0) { const s0 = readShdr(0); shnum = s0.size; if (shstrndx === 0xffff) shstrndx = s0.link; }
      for (let i = 0; i < Math.min(shnum, 4096); i++) {
        if (!r.has(shoff + i * shentsize, bits === 64 ? 64 : 40)) { warnings.push("Section headers are truncated"); break; }
        shdrs.push(readShdr(i));
      }
      const strtab = shdrs[shstrndx];
      for (const s of shdrs) s.name = strtab && strtab.type === 3 ? r.cstr(strtab.offset + Number(s.name), 256) : "";
    } catch (e) { warnings.push(`Section headers are truncated: ${(e as Error).message}`); }
  }
  const sections: BinSection[] = shdrs.slice(1).map((s) => ({
    name: s.name || "(unnamed)", addr: s.addr, size: s.size, offset: s.offset, fileSize: s.type === 8 ? 0 : s.size,
    perms: perms(!!(s.flags & 2), !!(s.flags & 1), !!(s.flags & 4)), type: SHT[s.type] ?? `0x${s.type.toString(16)}`,
    flags: [s.flags & 2 && "alloc", s.flags & 1 && "write", s.flags & 4 && "exec", s.flags & 0x10 && "merge", s.flags & 0x20 && "strings", s.flags & 0x400 && "tls"].filter(Boolean) as string[],
  }));

  /* ---- segments ---- */
  const segments: BinSegment[] = []; let interp: string | undefined; const notes: { name: string; type: number; desc: Uint8Array }[] = [];
  for (let i = 0; i < Math.min(phnum, 1024) && phoff; i++) {
    const b = phoff + i * phentsize;
    try {
      const p = bits === 64
        ? { type: r.u32(b), flags: r.u32(b + 4), offset: r.u64(b + 8), vaddr: r.u64(b + 16), filesz: r.u64(b + 32), memsz: r.u64(b + 40) }
        : { type: r.u32(b), offset: r.u32(b + 4), vaddr: r.u32(b + 8), filesz: r.u32(b + 16), memsz: r.u32(b + 20), flags: r.u32(b + 24) };
      segments.push({ name: PT[p.type] ?? `0x${p.type.toString(16)}`, type: PT[p.type], addr: p.vaddr, size: p.memsz, offset: p.offset, fileSize: p.filesz, perms: perms(!!(p.flags & 4), !!(p.flags & 2), !!(p.flags & 1)) });
      if (p.type === 3) interp = r.cstr(p.offset, p.filesz);
      if (p.type === 4) notes.push(...readNotes(r, p.offset, p.filesz));
    } catch (e) { warnings.push(`Program header ${i} is truncated: ${(e as Error).message}`); break; }
  }
  if (!notes.length) for (const s of shdrs) if (s.type === 7) notes.push(...readNotes(r, s.offset, s.size));

  /* ---- symbols ---- */
  const symbols: BinSymbol[] = []; const dynsyms: { name: string; shndx: number; type: number; bind: number; value: number }[] = [];
  const secName = (shndx: number) => (shndx > 0 && shndx < shdrs.length ? shdrs[shndx]!.name : undefined);
  const symSize = bits === 64 ? 24 : 16; let symBudget = 500_000; // many headers can name the same table
  for (const [idx, s] of shdrs.entries()) {
    if (s.type !== 2 && s.type !== 11) continue;
    const str = shdrs[s.link]; if (!str) continue;
    const ent = Math.max(s.entsize, symSize); const n = Math.min(Math.floor(s.size / ent), 200_000, symBudget); symBudget -= n;
    for (let i = 0; i < n; i++) {
      const b = s.offset + i * ent;
      if (!r.has(b, ent)) { warnings.push(`Symbol table ${s.name} is truncated`); break; }
      let nameOff: number, value: number, size: number, info: number, shndx: number;
      if (bits === 64) { nameOff = r.u32(b); info = r.u8(b + 4); shndx = r.u16(b + 6); value = r.u64(b + 8); size = r.u64(b + 16); }
      else { nameOff = r.u32(b); value = r.u32(b + 4); size = r.u32(b + 8); info = r.u8(b + 12); shndx = r.u16(b + 14); }
      const name = r.cstr(str.offset + nameOff, 1024); const st = info & 0xf, bind = info >> 4;
      if (s.type === 11) dynsyms.push({ name, shndx, type: st, bind, value });
      if (!name || st === 3 || st === 4) continue;
      symbols.push({ name, addr: value, size: size || undefined, kind: shndx === 0 ? "import" : st === 2 || st === 10 ? "function" : st === 1 ? "object" : "other", bind: bind === 0 ? "local" : bind === 2 ? "weak" : "global", source: s.type === 2 ? "symtab" : "dynsym", section: secName(shndx) });
      void idx;
    }
  }

  /* ---- symbol versions (gnu.version + gnu.version_r) → library of each import ---- */
  const versym = shdrs.find((s) => s.type === 0x6fffffff); const verneed = shdrs.find((s) => s.type === 0x6ffffffe);
  const verNames = new Map<number, { name: string; file: string }>();
  if (verneed) {
    try {
      const str = shdrs[verneed.link]!; let off = verneed.offset;
      for (let guard = 0; guard < 256; guard++) {
        const cnt = r.u16(off + 2), file = r.cstr(str.offset + r.u32(off + 4)), aux = r.u32(off + 8), next = r.u32(off + 12);
        let a = off + aux;
        for (let j = 0; j < Math.min(cnt, 1024); j++) { const other = r.u16(a + 6), nm = r.cstr(str.offset + r.u32(a + 8)); verNames.set(other, { name: nm, file }); const an = r.u32(a + 12); if (!an) break; a += an; }
        if (!next) break; off += next;
      }
    } catch (e) { warnings.push(`Version needs table is unreadable: ${(e as Error).message}`); }
  }

  /* ---- dynamic section: needed libraries ---- */
  const libraries: string[] = []; const dynamicInfo: HeaderField[] = [];
  const dyn = shdrs.find((s) => s.type === 6);
  if (dyn) {
    const str = shdrs[dyn.link]; const ent = bits === 64 ? 16 : 8;
    for (let i = 0; i < Math.min(dyn.size / ent, 4096); i++) {
      const b = dyn.offset + i * ent; if (!r.has(b, ent)) break;
      const tag = r.ptr(b, bits), val = r.ptr(b + w, bits); if (tag === 0) break;
      if (!str) continue;
      if (tag === 1) libraries.push(r.cstr(str.offset + val));
      else if (tag === 14) dynamicInfo.push({ label: "SONAME", value: r.cstr(str.offset + val) });
      else if (tag === 15 || tag === 29) dynamicInfo.push({ label: tag === 15 ? "RPATH" : "RUNPATH", value: r.cstr(str.offset + val) });
    }
  }

  /* ---- relocations → GOT/PLT slot of each import ---- */
  const slotOf = new Map<number, number>();
  for (const s of shdrs) {
    if (s.type !== 4 && s.type !== 9) continue;
    const symtab = shdrs[s.link]; if (!symtab || symtab.type !== 11) continue;
    const ent = Math.max(s.entsize, s.type === 4 ? (bits === 64 ? 24 : 12) : bits === 64 ? 16 : 8);
    for (let i = 0; i < Math.min(s.size / ent, 100_000); i++) {
      const b = s.offset + i * ent; if (!r.has(b, ent)) break;
      const off = r.ptr(b, bits), info = r.ptr(b + w, bits);
      const sym = bits === 64 ? Math.floor(info / 2 ** 32) : info >>> 8;
      if (sym && !slotOf.has(sym) || (sym && /plt/.test(s.name))) slotOf.set(sym, off);
    }
  }
  const imports: BinImport[] = []; const exports: BinExport[] = [];
  dynsyms.forEach((d, i) => {
    if (!d.name) return;
    if (d.shndx === 0) {
      const v = versym ? safe(() => r.u16(versym.offset + i * 2) & 0x7fff) : undefined; const ver = v && v > 1 ? verNames.get(v) : undefined;
      imports.push({ name: d.name, library: ver?.file, addr: slotOf.get(i), detail: ver?.name, kind: d.type === 2 ? "func" : d.type === 1 ? "object" : d.bind === 2 ? "weak" : undefined });
    } else if (d.bind !== 0 && (d.type === 2 || d.type === 1 || d.type === 10)) exports.push({ name: d.name, addr: d.value, kind: d.type === 1 ? "object" : "func" });
  });

  /* ---- header table ---- */
  const isPie = type === 3 && !!interp;
  const kindLabel = `ELF${bits} ${isPie ? "PIE executable" : ET[type] ?? `type 0x${type.toString(16)}`}`;
  const buildId = notes.find((n) => n.name === "GNU" && n.type === 3);
  const headers: HeaderField[] = [
    { label: "Class", value: `ELF${bits}` }, { label: "Data", value: data === 1 ? "little endian" : "big endian" }, { label: "OS/ABI", value: OSABI[bytes[7]!] ?? String(bytes[7]) },
    { label: "Type", value: isPie ? "DYN (position-independent executable)" : (ET[type] ?? String(type)) }, { label: "Machine", value: m ? m[0] : `0x${machine.toString(16)}` },
    { label: "Entry point", value: hex(entry) }, { label: "Flags", value: hex(flags) }, { label: "Program headers", value: `${phnum} at ${hex(phoff)}` }, { label: "Section headers", value: `${shnum} at ${hex(shoff)}` },
    ...(interp ? [{ label: "Interpreter", value: interp }] : []), ...(buildId ? [{ label: "Build ID", value: toHex(buildId.desc) }] : []), ...dynamicInfo,
  ];
  const loads = segments.filter((s) => s.type === "LOAD");
  return {
    format: "elf", kind: kindLabel, arch, bits, endian: data === 1 ? "little" : "big", entry: entry || undefined, imageBase: loads.length ? Math.min(...loads.map((s) => s.addr)) : 0,
    headers, sections, segments, symbols, imports, exports, libraries, warnings,
    extra: { elfType: type, machine, interp, notes: notes.map((n) => ({ name: n.name, type: n.type, desc: toHex(n.desc.subarray(0, 64)) })), stripped: !shdrs.some((s) => s.type === 2) },
    fileOffset: 0,
  };
}

function readNotes(r: Reader, off: number, size: number) {
  const out: { name: string; type: number; desc: Uint8Array }[] = []; let p = off; const end = off + size;
  try {
    while (p + 12 <= end && out.length < 64) {
      const namesz = r.u32(p), descsz = r.u32(p + 4), type = r.u32(p + 8); p += 12;
      const name = r.cstr(p, namesz).replace(/\0+$/, ""); p += (namesz + 3) & ~3;
      const desc = r.slice(p, descsz); p += (descsz + 3) & ~3; out.push({ name, type, desc });
    }
  } catch { /* partial notes are fine */ }
  return out;
}
const toHex = (b: Uint8Array) => Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");
function safe<T>(f: () => T): T | undefined { try { return f(); } catch { return undefined; } }
