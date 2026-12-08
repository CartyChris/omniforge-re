/**
 * The common model every binary format parser returns (ELF, PE/COFF, Mach-O, WebAssembly). Everything here is read directly from
 * the file's bytes — nothing is guessed. Addresses are virtual addresses (numbers; files over 2^53 are not supported).
 */
export type BinaryFormat = "elf" | "pe" | "macho" | "macho-fat" | "wasm" | "unknown";
export type Arch = "x86" | "x86_64" | "arm" | "arm64" | "mips" | "mips64" | "ppc" | "ppc64" | "riscv32" | "riscv64" | "sparc" | "sparc64" | "s390x" | "m68k" | "wasm" | "unknown";

export interface Perms { r: boolean; w: boolean; x: boolean }

export interface BinSection {
  name: string;
  /** Virtual address (0 when not loaded, e.g. ELF .symtab; for WASM the section's file offset). */
  addr: number;
  size: number;
  offset: number;
  /** Bytes present in the file (0 for .bss / zerofill). */
  fileSize: number;
  perms: Perms;
  /** Format-specific type, e.g. "PROGBITS", "CNT_CODE", "S_REGULAR", "code". */
  type?: string;
  /** Mach-O segment / ELF segment the section belongs to, when known. */
  segment?: string;
  flags?: string[];
}

export interface BinSegment { name: string; addr: number; size: number; offset: number; fileSize: number; perms: Perms; type?: string }

export type BinSymbolKind = "function" | "object" | "section" | "file" | "import" | "export" | "label" | "other";
export interface BinSymbol {
  name: string;
  addr: number;
  size?: number;
  kind: BinSymbolKind;
  bind?: "local" | "global" | "weak";
  /** e.g. "symtab", "dynsym", "export-table", "nlist", "name-section" */
  source: string;
  section?: string;
}

export interface BinImport {
  name: string;
  library?: string;
  /** Slot the loader fills in (IAT / GOT / lazy pointer), or the stub address for Mach-O stubs. */
  addr?: number;
  /** Address of a call stub (Mach-O __stubs, ELF PLT) that jumps to the import, when known from the format. */
  stub?: number;
  ordinal?: number;
  kind?: string; // wasm: func/table/memory/global/tag
  /** Symbol version or wasm type signature. */
  detail?: string;
}
export interface BinExport { name: string; addr: number; ordinal?: number; kind?: string; forwarder?: string }

export interface HeaderField { label: string; value: string }

/** One analysable image. A universal (fat) Mach-O has several of these (`slices`). */
export interface BinaryInfo {
  format: BinaryFormat;
  /** Human label: "ELF64 shared object (PIE)", "PE32+ executable (console)", "Mach-O 64-bit executable", "WebAssembly module". */
  kind: string;
  arch: Arch;
  bits: 16 | 32 | 64;
  endian: "little" | "big";
  /** Program entry (virtual address), if the format defines one. */
  entry?: number;
  imageBase: number;
  headers: HeaderField[];
  sections: BinSection[];
  segments: BinSegment[];
  symbols: BinSymbol[];
  imports: BinImport[];
  exports: BinExport[];
  /** Shared libraries / DLLs / dylibs the image needs. */
  libraries: string[];
  /** Non-fatal problems met while parsing (truncated tables, unknown commands…). */
  warnings: string[];
  /** Format-specific extras (resources, rich header, load commands, wasm types…) for display. */
  extra: Record<string, unknown>;
  /** Fat Mach-O: one parsed image per architecture. */
  slices?: { arch: Arch; offset: number; size: number; info: BinaryInfo }[];
  /** Offset of this image inside the file it came from (fat slices); 0 otherwise. */
  fileOffset: number;
}

export class BinaryParseError extends Error { constructor(m: string) { super(m); this.name = "BinaryParseError"; } }

export const perms = (r: boolean, w: boolean, x: boolean): Perms => ({ r, w, x });
export const permString = (p: Perms) => `${p.r ? "r" : "-"}${p.w ? "w" : "-"}${p.x ? "x" : "-"}`;
export const hex = (n: number | undefined, pad = 0) => (n === undefined ? "—" : `0x${n.toString(16).padStart(pad, "0")}`);
