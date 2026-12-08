/**
 * Native-code analysis on top of a disassembler engine (Capstone, BSD-3-Clause, compiled to WebAssembly — loaded by the caller):
 * recursive-descent function discovery from the entry point, symbols, exports and call targets; basic blocks and control-flow
 * graphs; cross-references to strings, imports and functions. Pure logic: the engine is injected, so it runs in the browser,
 * a worker or Node, and is unit-tested against real compiled binaries.
 */
import { extractStrings, executableSections, sectionAt, vaToOffset } from "./analysis.js";
import { hex, type Arch, type BinaryInfo } from "./types.js";

export interface Insn { address: number; size: number; bytes: number[]; mnemonic: string; opStr: string }
export interface DisasmEngine { arch: Arch; disasm(code: Uint8Array, address: number, max?: number): Insn[]; /** ARM only: a Thumb-mode engine for odd-addressed functions. */ thumb?: DisasmEngine }

/* ---------------- Capstone adapter ---------------- */

/** The subset of the capstone.js module we use (`MCapstone()` from @alexaltea/capstone-js). */
export interface CapstoneModule { Capstone: new (arch: number, mode: number) => { disasm(b: Uint8Array | number[], addr: number, max?: number): { address: bigint | number; size: number; bytes: number[] | Uint8Array; mnemonic: string; op_str: string }[]; option(o: number, v: number): void; close(): void }; [k: string]: unknown }

export function capstoneModeFor(cs: CapstoneModule, arch: Arch, endian: "little" | "big", thumb = false): [number, number] | undefined {
  const c = cs as unknown as Record<string, number>; const be = endian === "big" ? c.MODE_BIG_ENDIAN! : 0;
  switch (arch) {
    case "x86": return [c.ARCH_X86!, c.MODE_32!];
    case "x86_64": return [c.ARCH_X86!, c.MODE_64!];
    case "arm": return [c.ARCH_ARM!, (thumb ? c.MODE_THUMB! : c.MODE_ARM!) | be];
    case "arm64": return [c.ARCH_ARM64!, c.MODE_ARM! | be];
    case "mips": return [c.ARCH_MIPS!, c.MODE_MIPS32! | be];
    case "mips64": return [c.ARCH_MIPS!, c.MODE_MIPS64! | be];
    case "ppc": return [c.ARCH_PPC!, c.MODE_32! | be];
    case "ppc64": return [c.ARCH_PPC!, c.MODE_64! | be];
    case "riscv32": return [c.ARCH_RISCV!, c.MODE_RISCV32! | c.MODE_RISCVC!];
    case "riscv64": return [c.ARCH_RISCV!, c.MODE_RISCV64! | c.MODE_RISCVC!];
    case "sparc": return [c.ARCH_SPARC!, c.MODE_BIG_ENDIAN!];
    case "sparc64": return [c.ARCH_SPARC!, c.MODE_BIG_ENDIAN! | c.MODE_V9!];
    case "s390x": return [c.ARCH_SYSZ!, c.MODE_BIG_ENDIAN!];
    case "m68k": return [c.ARCH_M68K!, c.MODE_M68K_040!];
    default: return undefined;
  }
}
export const SUPPORTED_DISASM_ARCHES: Arch[] = ["x86", "x86_64", "arm", "arm64", "mips", "mips64", "ppc", "ppc64", "riscv32", "riscv64", "sparc", "sparc64", "s390x", "m68k"];

export function capstoneEngine(cs: CapstoneModule, arch: Arch, endian: "little" | "big", thumb = false): DisasmEngine {
  const mode = capstoneModeFor(cs, arch, endian, thumb);
  if (!mode) throw new Error(`No disassembler for architecture "${arch}"`);
  const h = new cs.Capstone(mode[0], mode[1]);
  const eng: DisasmEngine = {
    arch,
    disasm(code, address, max = 0) {
      if (!code.length) return [];
      try { return h.disasm(code, address, max).map((i) => ({ address: Number(i.address), size: i.size, bytes: Array.from(i.bytes), mnemonic: i.mnemonic, opStr: i.op_str })); }
      catch { return []; } // capstone.js throws when the first instruction is invalid
    },
  };
  if (arch === "arm" && !thumb) eng.thumb = capstoneEngine(cs, arch, endian, true);
  return eng;
}

/* ---------------- control flow classification ---------------- */

export type FlowKind = "normal" | "ret" | "jump" | "cjump" | "ijump" | "call" | "icall" | "halt";
export interface Flow { kind: FlowKind; target?: number }
const num = (s: string) => (/^-?0x/i.test(s) ? (s.startsWith("-") ? -parseInt(s.slice(3), 16) : parseInt(s.slice(2), 16)) : parseInt(s, 10));
const lastImm = (op: string) => { const m = op.match(/#?(-?0x[0-9a-f]+|-?\d+)\s*$/i); return m ? num(m[1]!) : undefined; };
const ARM_COND = "(?:eq|ne|cs|hs|cc|lo|mi|pl|vs|vc|hi|ls|ge|lt|gt|le)";

export function classify(arch: Arch, i: Insn): Flow {
  const m = i.mnemonic.toLowerCase(), op = i.opStr.trim().toLowerCase();
  const direct = (k: FlowKind, ik: FlowKind): Flow => { const t = /^(?:#)?-?0x[0-9a-f]+$|^#?\d+$/.test(op.split(",").pop()!.trim()) ? lastImm(op) : undefined; return t !== undefined ? { kind: k, target: t } : { kind: ik }; };
  switch (arch) {
    case "x86": case "x86_64": {
      if (/^(ret|retf|retn|iret[dq]?|sysret|sysexit)$/.test(m) || /^(rep |repz |bnd )ret/.test(m)) return { kind: "ret" };
      if (m === "hlt" || m === "ud2" || m === "int3") return { kind: "halt" };
      if (m === "jmp" || m === "bnd jmp" || m === "notrack jmp") return /^0x[0-9a-f]+$/.test(op) ? { kind: "jump", target: num(op) } : { kind: "ijump" };
      if (/^j|^loop/.test(m)) return /^0x[0-9a-f]+$/.test(op) ? { kind: "cjump", target: num(op) } : { kind: "ijump" };
      if (m === "call" || m === "bnd call" || m === "notrack call") return /^0x[0-9a-f]+$/.test(op) ? { kind: "call", target: num(op) } : { kind: "icall" };
      return { kind: "normal" };
    }
    case "arm64": {
      if (m === "ret" || m === "retaa" || m === "retab" || m === "eret") return { kind: "ret" };
      if (m === "brk" || m === "udf" || m === "hlt") return { kind: "halt" };
      if (m === "b") return direct("jump", "ijump");
      if (/^b\.\w+$/.test(m) || /^(cbz|cbnz|tbz|tbnz)$/.test(m)) return direct("cjump", "ijump");
      if (m === "bl") return direct("call", "icall");
      if (/^blr/.test(m)) return { kind: "icall" };
      if (/^br/.test(m)) return { kind: "ijump" };
      return { kind: "normal" };
    }
    case "arm": {
      if ((m === "bx" && op === "lr") || ((/^pop/.test(m) || /^ldm/.test(m)) && /\bpc\b/.test(op)) || (m === "mov" && op.startsWith("pc,"))) return { kind: "ret" };
      if (m === "udf" || m === "bkpt") return { kind: "halt" };
      if (m === "b" || m === "b.w") return direct("jump", "ijump");
      if (new RegExp(`^b${ARM_COND}(\\.w|\\.n)?$`).test(m) || /^(cbz|cbnz)$/.test(m)) return direct("cjump", "ijump");
      if (/^blx?/.test(m)) return direct("call", "icall");
      if (m === "bx") return { kind: "ijump" };
      return { kind: "normal" };
    }
    case "mips": case "mips64": {
      if (m === "jr" && /\$?ra$/.test(op)) return { kind: "ret" };
      if (m === "break" || m === "teq" && false) return { kind: "halt" };
      if (m === "j" || m === "b") return direct("jump", "ijump");
      if (m === "jr") return { kind: "ijump" };
      if (m === "jal" || m === "bal") return direct("call", "icall");
      if (m === "jalr") return { kind: "icall" };
      if (/^b(eq|ne|gtz|lez|ltz|gez|eqz|nez|eql|nel|gtzl|lezl|ltzl|gezl|c1[ft])$/.test(m)) return direct("cjump", "ijump");
      return { kind: "normal" };
    }
    case "riscv32": case "riscv64": {
      if (m === "ret" || ((m === "jr" || m === "c.jr") && op === "ra")) return { kind: "ret" };
      if (m === "ebreak" || m === "c.ebreak" || m === "unimp") return { kind: "halt" };
      if (m === "j" || m === "c.j" || (m === "jal" && /^zero,/.test(op))) return direct("jump", "ijump");
      if (m === "jal" || m === "c.jal" || m === "call") return direct("call", "icall");
      if (m === "jalr" || m === "c.jalr") return { kind: "icall" };
      if (m === "jr" || m === "c.jr") return { kind: "ijump" };
      if (/^(c\.)?b(eq|ne|lt|ge|ltu|geu|eqz|nez|gt|le|gtu|leu|gez|ltz|gtz|lez)$/.test(m)) return direct("cjump", "ijump");
      return { kind: "normal" };
    }
    case "ppc": case "ppc64": {
      if (m === "blr") return { kind: "ret" };
      if (m === "trap") return { kind: "halt" };
      if (m === "b" || m === "ba") return direct("jump", "ijump");
      if (m === "bl" || m === "bla") return direct("call", "icall");
      if (m === "bctr") return { kind: "ijump" };
      if (m === "bctrl" || m === "blrl") return { kind: "icall" };
      if (/^b(eq|ne|lt|gt|le|ge|so|ns|dnz|dz|c)[+-]?$/.test(m)) return direct("cjump", "ijump");
      if (/^b(eq|ne|lt|gt|le|ge)lr[+-]?$/.test(m)) return { kind: "normal" }; // conditional return: treat as fall-through
      return { kind: "normal" };
    }
    default:
      if (/^ret/.test(m)) return { kind: "ret" };
      return { kind: "normal" };
  }
}
const hasDelaySlot = (arch: Arch) => arch === "mips" || arch === "mips64" || arch === "sparc" || arch === "sparc64";
export const isNoReturn = (name: string) => NORETURN.test(name) || (name.startsWith("_") && NORETURN.test(name.slice(1)));
const NORETURN = /^(?:_*exit|_Exit|abort|__stack_chk_fail|__assert_fail|__assert_rtn|__libc_start_main|ExitProcess|ExitThread|TerminateProcess|longjmp|_longjmp|siglongjmp|__cxa_throw|_CxxThrowException|__chk_fail|err|errx|pthread_exit|__fortify_fail|objc_terminate|std::terminate|_ZSt9terminatev|__builtin_trap|RaiseException)$/;

/* ---------------- program model ---------------- */

export type RefKind = "string" | "import" | "function" | "data";
export interface Ref { from: number; to: number; kind: RefKind; label: string }
export interface BasicBlock { start: number; end: number; insns: Insn[]; succ: { to: number; kind: "taken" | "fall" | "jump" }[]; exit?: "ret" | "halt" | "tail" | "indirect" | "noreturn" }
export interface DiscoveredFunction {
  addr: number; name: string; size: number; source: "symbol" | "entry" | "export" | "call" | "function-starts" | "stub";
  thumb?: boolean; blocks: BasicBlock[]; calls: { from: number; to?: number; name: string }[]; callers: number[]; refs: Ref[]; thunk?: string; truncated?: boolean;
}
export interface Program { arch: Arch; functions: DiscoveredFunction[]; byAddr: Map<number, DiscoveredFunction>; stringsByVa: Map<number, string>; importBySlot: Map<number, string>; importByStub: Map<number, string>; warnings: string[] }

export interface AnalyzeOptions { maxFunctions?: number; maxInsnsPerFunction?: number; maxTotalInsns?: number; /** extra addresses to treat as function starts */ seeds?: number[] }

/** Discover functions and their control flow. `bytes` is the whole file (fat slices use info.fileOffset). */
export function analyzeProgram(bytes: Uint8Array, info: BinaryInfo, engine: DisasmEngine, o: AnalyzeOptions = {}): Program {
  const maxFns = o.maxFunctions ?? 3000, maxPer = o.maxInsnsPerFunction ?? 20_000, maxTotal = o.maxTotalInsns ?? 600_000; const warnings: string[] = [];
  const exec = executableSections(info);
  const inExec = (a: number) => exec.some((s) => a >= s.addr && a < s.addr + s.fileSize);
  const execEnd = (a: number) => { const s = exec.find((x) => a >= x.addr && a < x.addr + x.fileSize); return s ? s.addr + s.fileSize : a; };

  // imports by slot (IAT / GOT / lazy pointer) and by stub; strings by virtual address
  const importBySlot = new Map<number, string>(); const importByStub = new Map<number, string>();
  for (const im of info.imports) { if (im.addr !== undefined) importBySlot.set(im.addr, im.name); if (im.stub !== undefined) importByStub.set(im.stub, im.name); }
  const stringsByVa = new Map<number, string>();
  for (const s of extractStrings(bytes.subarray(info.fileOffset, info.fileOffset + sliceLen(bytes, info)), { min: 4, limit: 200_000, info: { ...info, fileOffset: 0 } })) if (s.va !== undefined && !inExec(s.va)) stringsByVa.set(s.va, s.text);

  // symbol names (functions only) and seeds
  const names = new Map<number, string>(); const sizes = new Map<number, number>(); const thumbAt = new Set<number>(); const seeds: { addr: number; source: DiscoveredFunction["source"] }[] = [];
  const norm = (a: number) => { if (info.arch === "arm" && a & 1) { thumbAt.add(a & ~1); return a & ~1; } return a; };
  for (const s of info.symbols) {
    if (s.kind !== "function") continue; const a = norm(s.addr); if (!inExec(a)) continue;
    if (!names.has(a) || s.source === "symtab" || s.source === "nlist") names.set(a, s.name);
    if (s.size) sizes.set(a, s.size);
    seeds.push({ addr: a, source: s.source === "function-starts" ? "function-starts" : s.source === "export-table" ? "export" : s.source === "optional-header" ? "entry" : "symbol" });
  }
  for (const e of info.exports) if (e.addr && inExec(norm(e.addr))) { const a = norm(e.addr); if (!names.has(a)) names.set(a, e.name); seeds.push({ addr: a, source: "export" }); }
  for (const [stub, nm] of importByStub) if (inExec(stub)) { names.set(stub, nm); seeds.push({ addr: stub, source: "stub" }); }
  if (info.entry !== undefined && inExec(norm(info.entry))) { const a = norm(info.entry); if (!names.has(a)) names.set(a, "entry"); seeds.unshift({ addr: a, source: "entry" }); }
  for (const a of o.seeds ?? []) if (inExec(a)) seeds.push({ addr: a, source: "call" });

  const known = new Set(seeds.map((s) => s.addr));
  const cache = new Map<number, Insn>(); let total = 0;
  const decode = (addr: number, thumb: boolean): Insn | undefined => {
    const hit = cache.get(addr); if (hit) return hit;
    const off = vaToOffset(info, addr); if (off === undefined) return undefined;
    const eng = thumb && engine.thumb ? engine.thumb : engine;
    const chunk = bytes.subarray(off, Math.min(off + 96, info.fileOffset + sliceLen(bytes, info), off + (execEnd(addr) - addr)));
    const list = eng.disasm(chunk, addr, 24); total += list.length;
    for (const i of list) if (!cache.has(i.address)) cache.set(i.address, i);
    return list[0]?.address === addr ? list[0] : undefined;
  };
  const resolveRefs = (fnAddr: number, insns: Insn[]): Ref[] => {
    const refs: Ref[] = []; const regs = new Map<string, number>();
    const add = (from: number, to: number) => {
      if (to <= 0) return;
      const imp = importBySlot.get(to) ?? importByStub.get(to);
      if (imp) return void refs.push({ from, to, kind: "import", label: imp });
      const str = stringsByVa.get(to); if (str !== undefined) return void refs.push({ from, to, kind: "string", label: str });
      if (names.has(to) && to !== fnAddr) return void refs.push({ from, to, kind: "function", label: names.get(to)! });
      if (sectionAt(info, to) && to >= 0x1000) refs.push({ from, to, kind: "data", label: sectionAt(info, to)!.name });
    };
    for (const i of insns) {
      const op = i.opStr.toLowerCase(); const m = i.mnemonic.toLowerCase();
      const rip = op.match(/\[rip ([+-]) (0x[0-9a-f]+)\]/); if (rip) { add(i.address, i.address + i.size + (rip[1] === "+" ? 1 : -1) * num(rip[2]!)); continue; }
      if (info.arch === "arm64") {
        const dst = op.split(",")[0]!.trim();
        if (m === "adrp" || m === "adr") { const v = lastImm(op); if (v !== undefined) { regs.set(dst, v); if (m === "adr") add(i.address, v); } continue; }
        const addm = op.match(/^(\w+), (\w+), #(0x[0-9a-f]+|\d+)$/); if (m === "add" && addm && regs.has(addm[2]!)) { const v = regs.get(addm[2]!)! + num(addm[3]!); regs.set(addm[1]!, v); add(i.address, v); continue; }
        const ld = op.match(/^(\w+), \[(\w+)(?:, #(0x[0-9a-f]+|\d+))?\]$/); if (/^(ldr|str)/.test(m) && ld && regs.has(ld[2]!)) { add(i.address, regs.get(ld[2]!)! + (ld[3] ? num(ld[3]) : 0)); regs.delete(ld[1]!); continue; }
        continue;
      }
      if (info.arch === "mips" || info.arch === "mips64") {
        const parts = op.split(",").map((x) => x.trim());
        if (m === "lui") { regs.set(parts[0]!, num(parts[1]!) * 65536); continue; }
        if ((m === "addiu" || m === "daddiu" || m === "ori") && regs.has(parts[1]!)) { let lo = num(parts[2]!); if (m !== "ori" && lo >= 0x8000) lo -= 0x10000; add(i.address, regs.get(parts[1]!)! + lo); continue; }
        const mem = op.match(/^(\$\w+), (-?0x[0-9a-f]+|-?\d+)\((\$\w+)\)$/); if (mem && regs.has(mem[3]!)) { add(i.address, regs.get(mem[3]!)! + num(mem[2]!)); continue; }
        continue;
      }
      if (classify(info.arch, i).kind !== "normal") continue;
      for (const mm of op.matchAll(/(?:^|[\s,[#$])(0x[0-9a-f]{3,})\b/g)) { const v = num(mm[1]!); if (sectionAt(info, v)) add(i.address, v); }
    }
    return refs;
  };

  /** Import called through a memory slot: `call [rip+X]` (x86-64) or `call [0x…]` (x86). */
  const slotCallee = (i: Insn): string | undefined => {
    const rip = i.opStr.match(/\[rip ([+-]) (0x[0-9a-f]+)\]/); const abs = i.opStr.match(/^(?:dword|qword) ptr (?:ds:)?\[(0x[0-9a-f]+)\]$/);
    const slot = rip ? i.address + i.size + (rip[1] === "+" ? 1 : -1) * num(rip[2]!) : abs ? num(abs[1]!) : undefined;
    return slot !== undefined ? importBySlot.get(slot) : undefined;
  };
  const functions = new Map<number, DiscoveredFunction>();
  const queue = [...seeds];
  while (queue.length && functions.size < maxFns) {
    const { addr, source } = queue.shift()!;
    if (functions.has(addr) || total > maxTotal) continue;
    const thumb = thumbAt.has(addr);
    const limit = sizes.has(addr) ? addr + sizes.get(addr)! : Infinity;
    const isStub = source === "stub";
    // pass 1: reachable instructions and block leaders
    const seen = new Map<number, Insn>(); const leaders = new Set<number>([addr]); const work = [addr]; let truncated = false;
    const nextFn = (a: number) => { let best = Infinity; for (const k of known) if (k > a && k < best) best = k; return best; };
    const bound = Math.min(limit, isStub ? Infinity : nextFn(addr));
    while (work.length) {
      let pc = work.pop()!;
      for (;;) {
        if (seen.has(pc)) break; if (pc !== addr && (pc >= bound || !inExec(pc))) break;
        if (seen.size >= maxPer) { truncated = true; break; }
        const ins = decode(pc, thumb); if (!ins) break; seen.set(pc, ins);
        const f = classify(info.arch, ins); let next = pc + ins.size;
        if (hasDelaySlot(info.arch) && f.kind !== "normal" && f.kind !== "halt") { const ds = decode(next, thumb); if (ds) { seen.set(next, ds); next += ds.size; } }
        if (f.kind === "call" && f.target === next) { pc = next; continue; } // call-next-instruction: get-PC idiom, not a call
        if (f.kind === "call" || f.kind === "icall") {
          if (f.target !== undefined && inExec(f.target) && !known.has(f.target)) { known.add(f.target); queue.push({ addr: f.target, source: "call" }); }
          const callee = f.target !== undefined ? importByStub.get(f.target) ?? names.get(f.target) : slotCallee(ins);
          if (callee && isNoReturn(callee)) break;
          pc = next; continue;
        }
        if (f.kind === "normal") { pc = next; continue; }
        if (f.kind === "cjump") { if (f.target !== undefined && inExec(f.target) && !(known.has(f.target) && f.target !== addr)) { leaders.add(f.target); work.push(f.target); } leaders.add(next); pc = next; continue; }
        if (f.kind === "jump") { if (f.target !== undefined && inExec(f.target) && !(known.has(f.target) && f.target !== addr) && f.target < bound && f.target >= addr - 0x10000) { leaders.add(f.target); work.push(f.target); } }
        break; // ret / halt / jump / ijump end the path
      }
    }
    // pass 2: split into basic blocks
    const insns = [...seen.values()].sort((a, b) => a.address - b.address);
    const blocks: BasicBlock[] = []; let cur: BasicBlock | null = null;
    const finish = (b: BasicBlock) => {
      const last = b.insns[b.insns.length - 1]!; const branch = hasDelaySlot(info.arch) && b.insns.length > 1 && classify(info.arch, b.insns[b.insns.length - 2]!).kind !== "normal" ? b.insns[b.insns.length - 2]! : last;
      const f = classify(info.arch, branch); const after = last.address + last.size;
      if (f.kind === "ret") b.exit = "ret"; else if (f.kind === "halt") b.exit = "halt";
      else if (f.kind === "jump") { if (f.target !== undefined && seen.has(f.target)) b.succ.push({ to: f.target, kind: "jump" }); else b.exit = "tail"; }
      else if (f.kind === "ijump") b.exit = "indirect";
      else if (f.kind === "cjump") { if (f.target !== undefined && seen.has(f.target)) b.succ.push({ to: f.target, kind: "taken" }); if (seen.has(after)) b.succ.push({ to: after, kind: "fall" }); }
      else if (seen.has(after)) b.succ.push({ to: after, kind: "fall" });
      else if (f.kind === "call" || f.kind === "icall") b.exit = "noreturn";
      b.end = after; blocks.push(b);
    };
    for (let k = 0; k < insns.length; k++) {
      const i = insns[k]!;
      if (cur && (leaders.has(i.address) || cur.end !== i.address)) { finish(cur); cur = null; }
      if (!cur) cur = { start: i.address, end: i.address, insns: [], succ: [] };
      cur.insns.push(i); cur.end = i.address + i.size;
      const f = classify(info.arch, i); const prevBranch = k > 0 && hasDelaySlot(info.arch) && cur.insns.length > 1 && classify(info.arch, cur.insns[cur.insns.length - 2]!).kind !== "normal" && !["call", "icall"].includes(classify(info.arch, cur.insns[cur.insns.length - 2]!).kind);
      const ends = hasDelaySlot(info.arch) ? prevBranch : f.kind !== "normal" && f.kind !== "call" && f.kind !== "icall";
      const noret = (f.kind === "call" || f.kind === "icall") && !seen.has(i.address + i.size + (hasDelaySlot(info.arch) ? 4 : 0));
      if (ends || noret) { finish(cur); cur = null; }
    }
    if (cur) finish(cur);
    const calls: DiscoveredFunction["calls"] = [];
    for (const i of insns) {
      const f = classify(info.arch, i);
      if (f.kind === "call" && f.target === i.address + i.size) continue;
      if (f.kind === "call") calls.push({ from: i.address, to: f.target, name: f.target !== undefined ? importByStub.get(f.target) ?? names.get(f.target) ?? `sub_${f.target.toString(16)}` : `indirect (${i.opStr})` });
      else if (f.kind === "icall") calls.push({ from: i.address, name: slotCallee(i) ?? `indirect (${i.opStr})` });
      else if (f.kind === "jump" && f.target !== undefined && !seen.has(f.target)) calls.push({ from: i.address, to: f.target, name: `${names.get(f.target) ?? `sub_${f.target.toString(16)}`} (tail call)` });
    }
    const refs = resolveRefs(addr, insns);
    // code pointers (e.g. `lea rdi, [rip + main]` before __libc_start_main) are function starts too
    for (const r of refs) if (r.kind === "data" && inExec(r.to) && !known.has(r.to) && !seen.has(r.to)) { known.add(r.to); queue.push({ addr: r.to, source: "call" }); }
    // thunks: a function that is just an indirect jump through an import slot
    let thunk: string | undefined;
    const first = insns[0];
    if (isStub) thunk = names.get(addr);
    else if (first) { const f = classify(info.arch, first); const slotRef = refs.find((r) => r.from === first.address && r.kind === "import"); if ((f.kind === "ijump" || f.kind === "jump") && slotRef) thunk = slotRef.label; }
    if (!insns.length) warnings.push(`No decodable instructions at ${hex(addr)}`);
    const name = names.get(addr) ?? (thunk ? `imp.${thunk}` : `sub_${addr.toString(16)}`);
    const size = insns.length ? insns[insns.length - 1]!.address + insns[insns.length - 1]!.size - addr : 0;
    functions.set(addr, { addr, name, size, source, thumb: thumb || undefined, blocks, calls, callers: [], refs, thunk, truncated: truncated || undefined });
  }
  if (queue.length) warnings.push(`Stopped after ${functions.size} functions (limit ${maxFns}); ${queue.length} more call targets were not analysed.`);
  if (total > maxTotal) warnings.push(`Instruction budget (${maxTotal}) reached: large binaries are analysed partially.`);
  // resolve call names through thunks and fill callers
  for (const f of functions.values()) for (const c of f.calls) {
    if (c.to === undefined) continue; const callee = functions.get(c.to); if (!callee) continue;
    if (callee.thunk && !c.name.includes(callee.thunk)) c.name = callee.thunk;
    if (!callee.callers.includes(f.addr)) callee.callers.push(f.addr);
  }
  const list = [...functions.values()].sort((a, b) => a.addr - b.addr);
  return { arch: info.arch, functions: list, byAddr: functions, stringsByVa, importBySlot, importByStub, warnings };
}
const sliceLen = (bytes: Uint8Array, info: BinaryInfo) => (info.slices ? info.slices.find((s) => s.offset === info.fileOffset)?.size ?? bytes.length - info.fileOffset : bytes.length - info.fileOffset);

/* ---------------- listing ---------------- */

export interface ListingLine { address: number; bytes: string; mnemonic: string; opStr: string; comment?: string; block?: boolean; label?: string }
/** Flat, annotated listing of one function (block starts labelled, refs as comments). */
export function functionListing(fn: DiscoveredFunction, prog: Program): ListingLine[] {
  const refBy = new Map<number, Ref[]>(); for (const r of fn.refs) refBy.set(r.from, [...(refBy.get(r.from) ?? []), r]);
  const callBy = new Map(fn.calls.map((c) => [c.from, c]));
  const lines: ListingLine[] = [];
  for (const b of [...fn.blocks].sort((a, c) => a.start - c.start)) b.insns.forEach((i, k) => {
    const refs = refBy.get(i.address) ?? []; const call = callBy.get(i.address);
    const comment = [call ? `→ ${call.name}` : "", ...refs.filter((r) => !call || r.kind !== "import").map((r) => (r.kind === "string" ? JSON.stringify(r.label.length > 60 ? `${r.label.slice(0, 60)}…` : r.label) : r.kind === "import" ? `import ${r.label}` : r.kind === "function" ? `→ ${r.label}` : `${r.label}:${hex(r.to)}`))].filter(Boolean).join("  ");
    lines.push({ address: i.address, bytes: i.bytes.map((x) => x.toString(16).padStart(2, "0")).join(" "), mnemonic: i.mnemonic, opStr: i.opStr, comment: comment || undefined, block: k === 0, label: k === 0 ? (b.start === fn.addr ? fn.name : `loc_${b.start.toString(16)}`) : undefined });
  });
  void prog;
  return lines;
}
export function listingText(fn: DiscoveredFunction, prog: Program): string {
  return functionListing(fn, prog).map((l) => `${l.label ? `${l.label}:\n` : ""}  ${l.address.toString(16).padStart(8, "0")}  ${l.mnemonic.padEnd(7)} ${l.opStr}${l.comment ? `    ; ${l.comment}` : ""}`).join("\n");
}
