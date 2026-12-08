/**
 * Binary Lab parsers and analysis, tested against REAL binaries built in this repository from the sources in
 * test/fixtures/binary/src (see build.sh: gcc, clang + lld for aarch64/i386/MIPS-BE ELF, lld-link PE32/PE32+, ld64.lld + lipo
 * Mach-O, wabt for WebAssembly). Expected values were cross-checked with llvm-readobj / llvm-objdump / llvm-nm.
 */
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { beforeAll, describe, expect, it } from "vitest";
import {
  analyzeProgram, binaryCandidates, binaryHashes, binaryReportMarkdown, binaryToInvestigation, buildBinaryReport, buildFunctionPrompt, capstoneEngine, classify, detectFormat, entropy, extractStrings,
  functionListing, imphash, parseBinary, parseElf, parseMachO, parsePe, parseRichHeader, parseWasm, sectionEntropy, splitWat, vaToOffset, wasmCallGraph, wasmToWat, BinaryParseError,
  type CapstoneModule, type WabtModule,
} from "../src/index.js";

const dir = path.join(__dirname, "fixtures/binary");
const load = (f: string) => new Uint8Array(fs.readFileSync(path.join(dir, f)));
const req = createRequire(import.meta.url);
let cs: CapstoneModule; let wabt: WabtModule;
beforeAll(async () => { cs = await req("@alexaltea/capstone-js")(); wabt = await req("wabt")(); });

describe("format detection", () => {
  it("recognises every fixture and rejects garbage with a clear message", () => {
    expect(detectFormat(load("hello-x86_64.elf"))).toBe("elf");
    expect(detectFormat(load("hello-x64.exe"))).toBe("pe");
    expect(detectFormat(load("hello-arm64.macho"))).toBe("macho");
    expect(detectFormat(load("hello-universal.macho"))).toBe("macho-fat");
    expect(detectFormat(load("module.wasm"))).toBe("wasm");
    expect(() => parseBinary(new TextEncoder().encode("hello world"))).toThrow(/Unrecognised file format \(first bytes: 68 65 6c 6c\)/);
    expect(() => parseBinary(new Uint8Array())).toThrow(BinaryParseError);
    // a Java class file shares the 0xCAFEBABE magic with universal Mach-O; it must not be taken for one
    expect(detectFormat(new Uint8Array([0xca, 0xfe, 0xba, 0xbe, 0, 0, 0, 0x34]))).toBe("unknown");
  });
  it("throws (does not hang or return junk) on truncated files", () => {
    const elf = load("hello-x86_64.elf");
    expect(() => parseElf(elf.subarray(0, 20))).toThrow(/outside the file/);
    const cut = parseElf(elf.subarray(0, 0x1000)); // headers present, section table cut off
    expect(cut.warnings.join(" ")).toMatch(/truncated/);
    expect(() => parsePe(load("hello-x64.exe").subarray(0, 0x50))).toThrow();
  });
});

describe("ELF", () => {
  it("x86-64 PIE: header, sections with permissions, symbols, versioned imports from libc", () => {
    const i = parseElf(load("hello-x86_64.elf"));
    expect(i.kind).toBe("ELF64 PIE executable");
    expect([i.arch, i.bits, i.endian, i.entry]).toEqual(["x86_64", 64, "little", 0x1060]);
    expect(i.sections.map((s) => s.name)).toEqual([".interp", ".note.gnu.property", ".note.ABI-tag", ".gnu.hash", ".dynsym", ".dynstr", ".gnu.version", ".gnu.version_r", ".rela.dyn", ".rela.plt", ".init", ".plt", ".plt.got", ".text", ".fini", ".rodata", ".eh_frame_hdr", ".eh_frame", ".init_array", ".fini_array", ".dynamic", ".got", ".data", ".bss", ".comment", ".symtab", ".strtab", ".shstrtab"]);
    const text = i.sections.find((s) => s.name === ".text")!;
    expect([text.addr, text.size, text.offset, text.perms]).toEqual([0x1060, 0x184, 0x1060, { r: true, w: false, x: true }]);
    expect(i.sections.find((s) => s.name === ".data")!.perms).toEqual({ r: true, w: true, x: false });
    expect(i.sections.find((s) => s.name === ".bss")!.fileSize).toBe(0);
    const fn = (n: string) => i.symbols.find((s) => s.name === n && s.source === "symtab");
    expect([fn("answer")?.addr, fn("answer")?.kind, fn("classify")?.addr, fn("sum_to")?.addr, fn("main")?.addr]).toEqual([0x1149, "function", 0x114f, 0x116a, 0x118e]);
    expect(i.symbols.filter((s) => s.source === "symtab").length).toBe(34); // llvm-nm: 34 named non-file, non-section entries
    expect(i.libraries).toEqual(["libc.so.6"]);
    const puts = i.imports.find((x) => x.name === "puts")!;
    expect([puts.library, puts.detail, puts.addr]).toEqual(["libc.so.6", "GLIBC_2.2.5", 0x3fc8]); // GOT slot from .rela.plt
    expect(i.imports.map((x) => x.name).sort()).toEqual(["_ITM_deregisterTMCloneTable", "_ITM_registerTMCloneTable", "__cxa_finalize", "__gmon_start__", "__libc_start_main", "__printf_chk", "puts"]);
    expect(i.headers.find((h) => h.label === "Interpreter")?.value).toBe("/lib64/ld-linux-x86-64.so.2");
    expect(i.segments.filter((s) => s.type === "LOAD").map((s) => [s.addr, `${+s.perms.r}${+s.perms.w}${+s.perms.x}`])).toEqual([[0, "100"], [0x1000, "101"], [0x2000, "100"], [0x3db0, "110"]]);
  });
  it("stripped binary: no symtab, the dynamic imports remain", () => {
    const i = parseElf(load("hello-x86_64-stripped.elf"));
    expect(i.extra.stripped).toBe(true);
    expect(i.symbols.some((s) => s.source === "symtab")).toBe(false);
    expect(i.imports.some((x) => x.name === "puts")).toBe(true);
  });
  it("AArch64, i386 (ELF32 LE) and MIPS (ELF32 big endian)", () => {
    const a = parseElf(load("tiny-aarch64.elf"));
    expect([a.kind, a.arch, a.bits, a.endian, a.entry]).toEqual(["ELF64 executable", "arm64", 64, "little", 0x21018c]);
    const x = parseElf(load("tiny-i386.elf"));
    expect([x.kind, x.arch, x.bits, x.endian, x.entry]).toEqual(["ELF32 executable", "x86", 32, "little", 0x401105]);
    const m = parseElf(load("tiny-mips-be.elf"));
    expect([m.kind, m.arch, m.bits, m.endian, m.entry]).toEqual(["ELF32 executable", "mips", 32, "big", 0x2017c]);
    expect(m.symbols.find((s) => s.name === "answer")?.addr).toBe(0x20160);
    expect(m.sections.find((s) => s.name === ".text")).toMatchObject({ addr: 0x20160, size: 56 });
  });
});

describe("PE/COFF", () => {
  it("PE32+ exe: headers, sections, kernel32 imports with IAT slots, exports, resources incl. version strings", () => {
    const i = parsePe(load("hello-x64.exe"));
    expect(i.kind).toBe("PE32+ executable (Windows console)");
    expect([i.arch, i.bits, i.imageBase, i.entry]).toEqual(["x86_64", 64, 0x140000000, 0x140001020]);
    expect(i.sections.map((s) => [s.name, s.addr, s.size, s.offset])).toEqual([[".text", 0x140001000, 0x63, 0x400], [".rdata", 0x140002000, 0x13f, 0x600], [".rsrc", 0x140003000, 0x250, 0x800]]);
    expect(i.sections[0]!.perms).toEqual({ r: true, w: false, x: true });
    expect(i.libraries).toEqual(["kernel32.dll"]);
    expect(i.imports.map((x) => `${x.library}!${x.name}`)).toEqual(["kernel32.dll!ExitProcess", "kernel32.dll!GetStdHandle", "kernel32.dll!WriteFile"]);
    expect(i.imports.map((x) => x.addr)).toEqual([0x1400020e8, 0x1400020f0, 0x1400020f8]);
    expect(i.exports.map((e) => [e.name, e.addr, e.ordinal])).toEqual([["add", 0x140001010, 1], ["answer", 0x140001000, 2]]);
    expect(i.extra.resources).toEqual([{ type: "String table", id: 6, count: 1, bytes: 82 }, { type: "Version info", id: 16, count: 1, bytes: 344 }]);
    expect(i.extra.version).toEqual({ ProductName: "OmniForge PE fixture", FileVersion: "1.6.0.0" });
    expect(i.headers.find((h) => h.label === "DLL characteristics")?.value).toContain("NX_COMPAT");
    expect(i.extra.rich).toBeUndefined(); // lld-link writes no Rich header (only MSVC's link.exe does)
  });
  it("PE32 DLL (i386): exports, entry, no imports", () => {
    const i = parsePe(load("tiny-x86.dll"));
    expect(i.kind).toBe("PE32 DLL (Windows GUI)");
    expect([i.arch, i.bits, i.imageBase, i.entry]).toEqual(["x86", 32, 0x10000000, 0x10001020]);
    expect(i.exports.map((e) => e.name)).toEqual(["add", "answer"]);
    expect(i.imports).toEqual([]);
  });
  it("imphash is the md5 of lower-cased dll.function pairs", () => {
    // md5("kernel32.exitprocess,kernel32.getstdhandle,kernel32.writefile")
    expect(imphash(parsePe(load("hello-x64.exe")))).toBe("733671eb2f1ac029df421a54678f7279"); // = md5sum of "kernel32.exitprocess,kernel32.getstdhandle,kernel32.writefile"
  });
  it("Rich header decoding (structure as written by MSVC link.exe, inserted into the real DOS stub)", () => {
    // lld-link leaves no room before the PE header, so lay out a DOS header + stub area of MSVC's size (PE header at 0x100)
    const pe = new Uint8Array(0x200); pe.set(load("hello-x64.exe").subarray(0, 0x40)); const key = 0x1234abcd; const peOff = 0x100;
    const dv = new DataView(pe.buffer); const at = 0x80; const w = (o: number, v: number) => dv.setUint32(at + o, v >>> 0, true);
    w(0, 0x536e6144 ^ key); w(4, key); w(8, key); w(12, key); // "DanS" + 3 padding dwords
    w(16, ((0x0104 << 16) | 30159) ^ key); w(20, 7 ^ key); // prodId 0x104 build 30159 ×7
    w(24, 0x68636952); w(28, key); // "Rich" + key
    expect(parseRichHeader(pe, peOff)).toEqual({ key: "0x1234abcd", entries: [{ prodId: 0x104, build: 30159, count: 7 }] });
  });
});

describe("Mach-O", () => {
  it("thin arm64: load commands, sections, dylibs, symbols, stub → import mapping, entry from LC_MAIN", () => {
    const i = parseMachO(load("hello-arm64.macho"));
    expect(i.kind).toBe("Mach-O 64-bit executable");
    expect([i.arch, i.entry, i.imageBase]).toEqual(["arm64", 0x1000005a0, 0x100000000]);
    expect(i.libraries).toEqual(["/usr/lib/libSystem.B.dylib"]);
    expect(i.segments.map((s) => s.name)).toEqual(["__PAGEZERO", "__TEXT", "__DATA_CONST", "__DATA", "__LINKEDIT"]);
    expect(i.sections.map((s) => s.name)).toEqual(["__TEXT,__text", "__TEXT,__stubs", "__TEXT,__stub_helper", "__TEXT,__cstring", "__TEXT,__unwind_info", "__DATA_CONST,__got", "__DATA,__la_symbol_ptr", "__DATA,__data"]);
    expect(i.sections[0]!.perms).toEqual({ r: true, w: false, x: true });
    expect(i.symbols.filter((s) => s.kind === "function").map((s) => [s.name, s.addr])).toEqual(expect.arrayContaining([["_answer", 0x100000598], ["_main", 0x1000005a0]]));
    const puts = i.imports.find((x) => x.name === "_puts")!;
    expect([puts.library, puts.stub, puts.addr]).toEqual(["/usr/lib/libSystem.B.dylib", 0x1000005c0, 0x100008000]);
    expect((i.extra.loadCommands as { cmd: string }[]).map((c) => c.cmd)).toEqual(["LC_SEGMENT_64", "LC_SEGMENT_64", "LC_SEGMENT_64", "LC_SEGMENT_64", "LC_SEGMENT_64", "LC_DYLD_INFO_ONLY", "LC_SYMTAB", "LC_DYSYMTAB", "LC_LOAD_DYLINKER", "LC_UUID", "LC_BUILD_VERSION", "LC_MAIN", "LC_LOAD_DYLIB", "LC_FUNCTION_STARTS", "LC_DATA_IN_CODE", "LC_CODE_SIGNATURE"]);
    expect(i.headers.find((h) => h.label === "Minimum OS")?.value).toBe("macOS 11.0.0 (SDK 11.0.0)");
  });
  it("universal binary: both slices parsed at their offsets", () => {
    const i = parseMachO(load("hello-universal.macho"));
    expect(i.format).toBe("macho-fat");
    expect(i.slices!.map((s) => [s.arch, s.offset, s.size])).toEqual([["x86_64", 4096, 12592], ["arm64", 32768, 50016]]);
    expect(i.slices![1]!.info.entry).toBe(0x1000005a0);
    expect(i.slices![0]!.info.entry).toBe(0x100000550);
    expect(i.fileOffset).toBe(4096);
    // the arm64 slice reads exactly like the thin arm64 file
    expect(i.slices![1]!.info.symbols).toEqual(parseMachO(load("hello-arm64.macho")).symbols);
  });
});

describe("WebAssembly", () => {
  it("sections, types, imports, exports, functions with names, globals, memory, data", () => {
    const i = parseWasm(load("module.wasm"));
    expect(i.sections.map((s) => s.name)).toEqual(["type", "import", "function", "table", "global", "export", "element", "code", "data", "custom:name"]);
    expect(i.imports.map((x) => [x.library, x.name, x.kind])).toEqual([["env", "log", "func"], ["env", "memory", "memory"]]);
    expect(i.exports.map((e) => [e.name, e.addr])).toEqual([["answer", 1], ["add", 2], ["fact", 3], ["greet", 4]]);
    const w = i.extra.wasm as { functions: { name: string; signature: string; imported: boolean }[]; data: { offset: number; preview: string }[]; globals: unknown[]; types: string[] };
    expect(w.functions.map((f) => [f.name, f.signature, f.imported])).toEqual([["log", "(i32, i32) -> ()", true], ["answer", "() -> (i32)", false], ["add", "(i32, i32) -> (i32)", false], ["fact", "(i32) -> (i32)", false], ["greet", "() -> ()", false]]);
    expect(w.data[0]).toMatchObject({ offset: 16, preview: "OmniForge wasm fixture." });
    expect(w.globals).toEqual([{ index: 0, type: "i32", mutable: true, imported: false }]);
  });
  it("wasm2wat per function and the call graph", () => {
    const wat = wasmToWat(wabt, load("module.wasm"));
    const fns = splitWat(wat);
    expect(fns.map((f) => [f.name, f.imported])).toEqual([["log", true], ["answer", false], ["add", false], ["fact", false], ["greet", false]]);
    expect(fns.find((f) => f.name === "answer")!.text).toMatch(/\(func \$answer \(type \$t\d\) \(result i32\)\n\s+i32\.const 42\)/);
    expect(fns.find((f) => f.name === "fact")!.calls).toEqual(["fact"]);
    expect(fns.find((f) => f.name === "greet")!.calls).toEqual(["log", "answer"]);
    const g = wasmCallGraph(fns, ["answer", "add", "fact", "greet"]);
    expect(g.edges).toEqual([{ from: "fact", to: "fact" }, { from: "greet", to: "log" }, { from: "greet", to: "answer" }]);
  });
});

describe("strings, entropy, hashes", () => {
  it("finds ASCII strings with offsets/addresses and UTF-16LE strings (PE resources)", () => {
    const b = load("hello-x86_64.elf"); const info = parseElf(b);
    const s = extractStrings(b, { min: 6, info }).find((x) => x.text === "Hello, OmniForge Binary Lab!")!;
    expect([s.encoding, s.section, s.va, s.offset]).toEqual(["ascii", ".rodata", 0x2004, 0x2004]);
    const pe = load("hello-x64.exe");
    const wide = extractStrings(pe, { min: 8, encodings: ["utf16le"] }).map((x) => x.text);
    expect(wide).toContain("OmniForge string resource");
    expect(wide).toContain("OmniForge PE fixture");
    expect(extractStrings(new TextEncoder().encode("ab\0abcd\0abcdefgh"), { min: 4, encodings: ["ascii"] }).map((x) => [x.offset, x.text])).toEqual([[3, "abcd"], [8, "abcdefgh"]]);
  });
  it("entropy: 0 for constant data, 8 for a uniform byte distribution; per-section values", () => {
    expect(entropy(new Uint8Array(4096))).toBe(0);
    expect(entropy(Uint8Array.from({ length: 256 * 16 }, (_, i) => i % 256))).toBeCloseTo(8, 10);
    const b = load("hello-x86_64.elf"); const se = sectionEntropy(b, parseElf(b));
    expect(se.find((s) => s.name === ".text")!.entropy).toBeGreaterThan(3);
    expect(se.every((s) => !s.hint)).toBe(true); // nothing here is packed
  });
  it("SHA-256 / SHA-1 / MD5 of known input", () => {
    const h = binaryHashes(new TextEncoder().encode("abc"));
    expect(h.sha256).toBe("ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
    expect(h.sha1).toBe("a9993e364706816aba3e25717850c26c9cd0d89d");
    expect(h.md5).toBe("900150983cd24fb0d6963f7d28e17f72");
  });
});

describe("disassembly + function discovery (Capstone WASM)", () => {
  const prog = (f: string) => { const b = load(f); const info = parseBinary(b); return { b, info, p: analyzeProgram(b, info, capstoneEngine(cs, info.arch, info.endian)) }; };
  it("x86-64 ELF: every symbol function found, PLT thunks resolved to imports, xrefs to strings, CFG blocks", () => {
    const { p } = prog("hello-x86_64.elf");
    expect(p.functions.map((f) => f.name)).toEqual(["_init", "imp.puts", "imp.__printf_chk", "imp.__cxa_finalize", "_start", "deregister_tm_clones", "register_tm_clones", "__do_global_dtors_aux", "frame_dummy", "answer", "classify", "sum_to", "main", "_fini"]);
    const answer = p.functions.find((f) => f.name === "answer")!;
    expect(answer.blocks[0]!.insns.map((i) => `${i.mnemonic} ${i.opStr}`.trim())).toEqual(["mov eax, 0x2a", "ret"]);
    const main = p.functions.find((f) => f.name === "main")!;
    expect(main.calls.map((c) => c.name)).toEqual(["puts", "sum_to", "classify", "answer", "__printf_chk"]);
    expect(main.refs.filter((r) => r.kind === "string").map((r) => r.label)).toEqual(["Hello, OmniForge Binary Lab!", "answer=%d classify=%d sum=%d"]);
    expect(answer.callers).toEqual([main.addr]);
    const classifyFn = p.functions.find((f) => f.name === "classify")!;
    expect(classifyFn.blocks.map((b) => b.start)).toEqual([0x114f, 0x1153, 0x1157, 0x1164, 0x1169]);
    expect(classifyFn.blocks[0]!.succ).toEqual([{ to: 0x1164, kind: "taken" }, { to: 0x1153, kind: "fall" }]);
    expect(classifyFn.blocks.filter((b) => b.exit === "ret").length).toBe(2);
    const sum = p.functions.find((f) => f.name === "sum_to")!;
    expect(sum.blocks.some((b) => b.succ.some((s) => s.to <= b.start))).toBe(true); // the loop's back edge
    const lines = functionListing(main, p);
    expect(lines.find((l) => l.mnemonic === "lea" && l.comment?.includes("Hello"))?.comment).toBe('"Hello, OmniForge Binary Lab!"');
  });
  it("stripped x86-64: functions are rediscovered from the entry point, code pointers and call targets", () => {
    const { p } = prog("hello-x86_64-stripped.elf");
    const addrs = p.functions.map((f) => f.addr);
    for (const a of [0x1060, 0x118e, 0x1149, 0x114f, 0x116a]) expect(addrs).toContain(a); // _start, main (via lea before __libc_start_main), answer, classify, sum_to
    expect(p.byAddr.get(0x1060)!.calls.map((c) => c.name)).toEqual(["__libc_start_main"]);
    expect(p.byAddr.get(0x118e)!.name).toBe("sub_118e");
  });
  it("AArch64, i386 and big-endian MIPS: known instructions decode", () => {
    const a = prog("tiny-aarch64.elf").p;
    expect(a.functions.find((f) => f.name === "answer")!.blocks[0]!.insns.map((i) => `${i.mnemonic} ${i.opStr}`.trim())).toEqual(["mov w0, #0x2a", "ret"]);
    expect(a.functions.find((f) => f.name === "_start")!.calls.map((c) => c.name)).toEqual(["pick"]);
    const x = prog("tiny-i386.elf").p;
    expect(x.functions.find((f) => f.name === "answer")!.blocks[0]!.insns.map((i) => `${i.mnemonic} ${i.opStr}`.trim())).toEqual(["mov eax, 0x2a", "ret"]);
    expect(x.functions.map((f) => f.name)).toEqual(["answer", "pick", "_start"]); // `call next; pop` is a get-PC idiom, not a function
    const m = prog("tiny-mips-be.elf").p;
    const ans = m.functions.find((f) => f.name === "answer")!;
    expect(ans.blocks[0]!.insns.map((i) => i.mnemonic)).toEqual(["jr", "addiu"]); // return + its delay slot (li $v0, 42)
    expect(ans.blocks[0]!.insns[1]!.opStr).toBe("$v0, $zero, 0x2a");
  });
  it("PE: calls through the IAT resolve to kernel32 imports and the message string", () => {
    const { p } = prog("hello-x64.exe");
    const entry = p.functions.find((f) => f.name === "entry")!;
    expect(entry.calls.map((c) => c.name)).toEqual(["GetStdHandle", "WriteFile", "ExitProcess"]);
    expect(entry.refs.find((r) => r.kind === "string")?.label).toBe("Hello from an OmniForge PE fixture"); // the string scanner stops at the CR LF
    expect(entry.blocks.at(-1)!.exit).toBe("noreturn"); // ExitProcess never returns
  });
  it("Mach-O arm64: adrp+add string refs and the __stubs entry for _puts", () => {
    const { p } = prog("hello-arm64.macho");
    const main = p.functions.find((f) => f.name === "_main")!;
    expect(main.calls.map((c) => c.name)).toEqual(["_puts"]); // clang inlined answer() as `mov w0, #0x2a`
    expect(main.blocks[0]!.insns.map((i) => `${i.mnemonic} ${i.opStr}`.trim())).toContain("mov w0, #0x2a");
    expect(main.refs.find((r) => r.kind === "string")?.label).toBe("Hello from an OmniForge Mach-O fixture");
    expect(p.functions.find((f) => f.addr === 0x1000005c0)!.thunk).toBe("_puts");
  });
  it("universal Mach-O: disassembles the selected slice at its file offset", () => {
    const b = load("hello-universal.macho"); const fat = parseBinary(b); const arm = fat.slices![1]!.info;
    expect(vaToOffset(arm, 0x100000598)).toBe(32768 + 0x598);
    const p = analyzeProgram(b, arm, capstoneEngine(cs, "arm64", "little"));
    expect(p.functions.find((f) => f.name === "_answer")!.blocks[0]!.insns.map((i) => i.mnemonic)).toEqual(["mov", "ret"]);
  });
  it("classifies control flow per architecture", () => {
    const I = (mnemonic: string, opStr: string) => ({ address: 0, size: 4, bytes: [], mnemonic, opStr });
    expect(classify("x86_64", I("jne", "0x1010"))).toEqual({ kind: "cjump", target: 0x1010 });
    expect(classify("x86_64", I("jmp", "qword ptr [rip + 0x2fe2]"))).toEqual({ kind: "ijump" });
    expect(classify("arm64", I("b.ne", "#0x4000"))).toEqual({ kind: "cjump", target: 0x4000 });
    expect(classify("arm64", I("cbz", "w0, #0x4010"))).toEqual({ kind: "cjump", target: 0x4010 });
    expect(classify("arm", I("pop", "{r4, pc}"))).toEqual({ kind: "ret" });
    expect(classify("arm", I("bne", "#0x8000"))).toEqual({ kind: "cjump", target: 0x8000 });
    expect(classify("mips", I("jr", "$ra"))).toEqual({ kind: "ret" });
    expect(classify("riscv64", I("ret", ""))).toEqual({ kind: "ret" });
    expect(classify("ppc", I("blr", ""))).toEqual({ kind: "ret" });
  });
});

describe("report, investigation, AI prompt, URL → binaries", () => {
  it("builds a JSON + Markdown report and an investigation from a real analysis", () => {
    const b = load("hello-x86_64.elf"); const info = parseBinary(b); const p = analyzeProgram(b, info, capstoneEngine(cs, info.arch, info.endian));
    const rep = buildBinaryReport({ name: "hello-x86_64.elf", bytes: b, info, program: p });
    expect(rep.file).toMatchObject({ name: "hello-x86_64.elf", size: b.length, format: "elf", arch: "x86_64", entry: "0x1060" });
    expect(rep.functions.find((f) => f.name === "main")).toMatchObject({ address: "0x118e", calls: ["puts", "sum_to", "classify", "answer", "__printf_chk"] });
    const md = binaryReportMarkdown(rep);
    expect(md).toMatch(/^# Binary report: hello-x86_64\.elf/);
    expect(md).toContain("| .text | 0x1060 | 388 | r-x |");
    expect(md).toContain(rep.hashes.sha256);
    const inv = binaryToInvestigation(rep);
    expect(inv.targets[0]).toMatchObject({ kind: "artifact", value: "hello-x86_64.elf" });
    expect(inv.files.length).toBe(1);
    expect(inv.evidence[0]).toMatchObject({ kind: "observed", method: "binary-parse", hash: rep.hashes.sha256 });
    expect(inv.symbols!.find((s) => s.name === "main")).toMatchObject({ kind: "function", language: "x86_64" });
  });
  it("AI prompt is grounded in the listing and asks for a labelled inference", () => {
    const b = load("hello-x86_64.elf"); const info = parseBinary(b); const p = analyzeProgram(b, info, capstoneEngine(cs, info.arch, info.endian));
    const main = p.functions.find((f) => f.name === "main")!;
    const q = buildFunctionPrompt("decompile", { info, fn: main, program: p, fileName: "hello" });
    expect(q.prompt).toContain("call    0x1030    ; → puts");
    expect(q.prompt).toContain("Hello, OmniForge Binary Lab!");
    expect(q.system).toMatch(/pseudo-C/);
    expect(q.system).toMatch(/do not invent/i);
    expect(buildFunctionPrompt("names", { info, fn: main, program: p }).system).toMatch(/JSON/);
  });
  it("lists wasm modules and native downloads found by a crawl (without fetching them)", () => {
    const inv = { pages: [{ url: "https://e.com/", links: ["https://e.com/dl/App-1.2.dmg", "https://e.com/dl/setup.exe?x=1", "https://e.com/about", "https://e.com/app.apk", "https://e.com/doc.pdf"] }], assets: [{ url: "https://e.com/m.wasm", kind: "wasm", bytes: 1234, referencedBy: ["https://e.com/"] }, { url: "https://e.com/a.js", kind: "script", referencedBy: [] }] };
    const c = binaryCandidates(inv as never);
    expect(c.map((x) => [x.url, x.type])).toEqual([["https://e.com/m.wasm", "wasm"], ["https://e.com/dl/App-1.2.dmg", "dmg"], ["https://e.com/dl/setup.exe?x=1", "exe"], ["https://e.com/app.apk", "apk"]]);
    expect(c[0]).toMatchObject({ bytes: 1234, from: "https://e.com/" });
    expect(c[1]!.analysable).toBe(false); // a .dmg is a disk image, not an executable the lab can parse directly
  });
});
