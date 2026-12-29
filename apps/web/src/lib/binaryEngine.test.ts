import { readFileSync } from "node:fs";
import { beforeEach, describe, expect, it, vi } from "vitest";

// A stand-in disassembler (one instruction per 1, 2 or 5 bytes, with calls, jumps and returns) and converter, so the whole path runs without the WebAssembly builds.
vi.mock("@alexaltea/capstone-js/dist/capstone.wasm?url", () => ({ default: "capstone.wasm" }));
vi.mock("@alexaltea/capstone-js", () => ({ default: async () => ({ Capstone: class {
  disasm(b: Uint8Array, addr: number, max = 0) {
    const out = [];
    for (let i = 0; i < b.length && (!max || out.length < max);) {
      const op = b[i]!, five = op === 0xe8 || op === 0xe9, two = (op & 0xf0) === 0x70, size = five ? 5 : two ? 2 : 1; if (i + size > b.length) break;
      const to = five ? addr + i + 5 + new DataView(b.buffer, b.byteOffset + i + 1, 4).getInt32(0, true) : addr + i + 2 + ((b[i + 1]! << 24) >> 24);
      out.push({ address: addr + i, size, bytes: b.slice(i, i + size), mnemonic: op === 0xe8 ? "call" : op === 0xe9 ? "jmp" : two ? "je" : op === 0xc3 ? "ret" : "nop", op_str: five || two ? `0x${to.toString(16)}` : "" }); i += size;
    }
    return out;
  }
  option() {} close() {}
} }) }));
const WAT = `(module\n  (import "env" "log" (func $env.log (type 0)))\n  (func $add (type 1)\n    local.get 0\n    call $env.log\n    call $mul)\n  (func $mul (type 1)\n    local.get 1))\n`;
vi.mock("wabt", () => ({ default: async () => ({ readWasm: () => ({ generateNames() {}, applyNames() {}, toText: () => WAT, destroy() {} }) }) }));

import {
  binaryHashes, binaryReportMarkdown, binaryToInvestigation, buildBinaryReport, buildFunctionPrompt, entropy, entropyWindows, extractStrings, functionListing, hex, sectionEntropy, wasmCallGraph, type AiNote,
} from "@omniforge/core";
import { analyse, createEngine, type LabSummary } from "./binaryEngine";
import { serveEngine, startLab, type FromWorker, type Lab, type StartOptions, type ToWorker, type WorkerLike } from "./binaryRpc";

const FIXTURES = ["hello-x86_64.elf", "hello-x86_64-stripped.elf", "tiny-aarch64.elf", "tiny-i386.elf", "tiny-mips-be.elf", "hello-x64.exe", "tiny-x86.dll", "hello-arm64.macho", "hello-universal.macho", "module.wasm"];
const load = (n: string) => new Uint8Array(readFileSync(new URL(`../../../../packages/core/test/fixtures/binary/${n}`, import.meta.url)));

/** A worker made of the real serving code: messages are cloned and buffers handed over the way a browser does it. */
class FakeWorker implements WorkerLike {
  static last: FakeWorker; static files = 0;
  onmessage: WorkerLike["onmessage"] = null; onerror: WorkerLike["onerror"] = null; onmessageerror: WorkerLike["onmessageerror"] = null; ended = false;
  private handle = serveEngine(createEngine, (m) => this.send(m));
  constructor(private o: { ready?: boolean; dies?: boolean; answers?: boolean } = {}) { FakeWorker.last = this; setTimeout(() => (o.dies ? this.onerror?.({ message: "" } as ErrorEvent) : o.ready !== false && this.send({ type: "ready" })), 0); }
  send(m: FromWorker) { const data = structuredClone(m); setTimeout(() => { if (!this.ended) this.onmessage?.({ data } as MessageEvent); }, 0); }
  postMessage(m: ToWorker, transfer: Transferable[]) { if (m.type === "file") FakeWorker.files++; const got = structuredClone(m, { transfer: transfer as never }); if (this.o.answers !== false || m.type === "file") setTimeout(() => { if (!this.ended) void this.handle(got); }, 0); }
  terminate() { this.ended = true; }
}
const start = (bytes: Uint8Array, o: Partial<StartOptions> = {}, name = "f.bin") => startLab({ name, bytes }, { create: createEngine, spawn: () => new FakeWorker(), ...o });
/** Without the parts made anew each time: the clock, ids, and the checksum of a report that holds the time. */
const noTime = (x: unknown) => JSON.parse(JSON.stringify(x).replace(/\d{4}-\d\d-\d\dT[\d:.]+Z/g, "T").replace(/"id":"[^"]*"/g, '"id":"_"').replace(/"hash":"[^"]*"/g, '"hash":"_"'));
beforeEach(() => { FakeWorker.files = 0; });

describe("the worker gives exactly what the page used to work out itself", () => {
  for (const mode of ["worker", "page"] as const) for (const name of FIXTURES) it(`${name} (${mode})`, async () => {
    const bytes = load(name), copy = bytes.slice(); const lab = await start(copy, mode === "page" ? { spawn: () => { throw new Error("no workers"); } } : {}, name); expect(lab.mode).toBe(mode); expect(lab.size).toBe(bytes.length);
    const slices = (await analyse({ name, bytes })).slices?.length ?? 1;
    for (let slice = 0; slice < slices; slice++) {
      const old = await analyse({ name, bytes }, slice); const { info } = old; const s: LabSummary = await lab.api.open(slice);
      expect(s.info).toEqual(info); expect(s.slices).toEqual(old.slices); expect(s.disasmError).toBe(old.disasmError);
      expect(await lab.api.overview()).toEqual({ entropy: entropy(bytes), windows: entropyWindows(bytes, Math.max(256, Math.ceil(bytes.length / 160))) });
      expect(await lab.api.hashes()).toEqual(binaryHashes(bytes, info));
      expect((await lab.api.sections()).filter(Boolean)).toEqual(sectionEntropy(bytes, info)); expect(await lab.api.sections()).toHaveLength(info.sections.length);
      for (const utf16 of [true, false, true]) { // ends as it starts: the next slice must not get this one's strings
        const all = extractStrings(bytes, { min: 5, limit: 50_000, info, encodings: utf16 ? ["ascii", "utf16le"] : ["ascii"] });
        expect(await lab.api.strings({ min: 5, utf16, limit: 5000 })).toEqual({ total: all.length, matched: all.length, items: all.slice(0, 5000) });
        const q = all.filter((x) => x.text.toLowerCase().includes("li")); expect(await lab.api.strings({ min: 5, utf16, q: "LI", offset: 1, limit: 3 })).toEqual({ total: all.length, matched: q.length, items: q.slice(1, 4) });
      }
      const p = old.program; expect(!!s.functions).toBe(!!p); expect(!!s.wat).toBe(!!old.wat); expect(!!p || !!old.wat).toBe(true);
      if (p) {
        expect(s.functions!.count).toBe(p.functions.length); expect(p.functions.length).toBeGreaterThan(0);
        expect((await lab.api.functions({ limit: 5000 })).items).toEqual(p.functions.slice(0, 5000).map(({ addr, name: n, source, thunk }) => ({ addr, name: n, source, thunk })));
        const some = p.functions[0]!; expect((await lab.api.functions({ q: hex(some.addr) })).items.map((f) => f.addr)).toContain(some.addr);
        for (const f of p.functions.slice(0, 25)) {
          const d = await lab.api.fn(f.addr); expect(d.lines).toEqual(functionListing(f, p)); expect([d.name, d.size, d.blocks, d.callers.map((c) => c.addr)]).toEqual([f.name, f.size, f.blocks.length, f.callers]);
          expect(d.graph.nodes.map((n) => n.id)).toEqual(f.blocks.map((b) => String(b.start))); expect(d.graph.edges).toHaveLength(f.blocks.reduce((n, b) => n + b.succ.length, 0));
          expect(await lab.api.prompt("explain", f.addr)).toEqual(buildFunctionPrompt("explain", { info, fn: f, program: p, fileName: name }));
        }
      }
      if (old.wat) {
        expect(s.wat).toEqual({ functions: old.wat.map(({ name: n, index, imported }) => ({ name: n, index, imported })), initial: "add" });
        for (const f of old.wat) { expect(await lab.api.wat(f.name)).toEqual(f); expect(await lab.api.prompt("names", f.name)).toEqual(buildFunctionPrompt("names", { info, wat: f, fileName: name })); }
        const g = wasmCallGraph(old.wat, info.exports.map((e) => e.name)); expect((await lab.api.callGraph()).edges.map(({ from, to }) => ({ from, to }))).toEqual(g.edges); expect((await lab.api.callGraph()).nodes.map((n) => [n.id, n.tone])).toEqual(g.nodes.map((n) => [n.id, n.imported ? "import" : n.exported ? "export" : "normal"]));
      }
      const ai: AiNote[] = [{ function: "f", address: "0x1", kind: "explain", model: "m", text: "t", at: "x" }]; const report = buildBinaryReport({ name, bytes, info, program: p, wat: old.wat, ai });
      expect(noTime(JSON.parse(await lab.api.reportJson({ ai })))).toEqual(noTime(report)); expect(noTime(await lab.api.reportMarkdown({ ai }))).toEqual(noTime(binaryReportMarkdown(report))); expect(noTime(await lab.api.investigation({ ai }))).toEqual(noTime(binaryToInvestigation(report)));
    }
    expect(await lab.api.base64()).toBe(Buffer.from(bytes).toString("base64"));
    const row = (off: number) => { const sl = [...bytes.subarray(off, off + 16)]; return `${off.toString(16).padStart(8, "0")}  ${sl.map((b) => b.toString(16).padStart(2, "0")).join(" ").padEnd(47)}  ${sl.map((b) => (b >= 0x20 && b < 0x7f ? String.fromCharCode(b) : ".")).join("")}`; };
    expect(await lab.api.hex(0)).toBe(Array.from({ length: Math.min(32, Math.ceil(bytes.length / 16)) }, (_, i) => row(i * 16)).join("\n")); const end = Math.floor((bytes.length - 1) / 16) * 16; expect(await lab.api.hex(end)).toBe(row(end)); expect(await lab.api.hex(bytes.length + 16)).toBe("");
    lab.close();
  });
});

describe("the line to the worker", () => {
  it("hands the bytes over once, without copying; a view of a larger buffer keeps its neighbours", async () => {
    const whole = load("module.wasm"); const lab = await start(whole); expect(whole.length).toBe(0); await lab.api.open(); await lab.api.hex(0); expect(FakeWorker.files).toBe(1);
    const file = load("module.wasm"); const roomy = new Uint8Array(file.length + 10); roomy.set(file, 5); const view = roomy.subarray(5, 5 + file.length);
    expect((await (await start(view)).api.open()).info.format).toBe("wasm"); expect(roomy.length).toBe(file.length + 10);
  });
  it("reports each step while a file is opened", async () => {
    for (const spawn of [() => new FakeWorker(), () => { throw new Error("no"); }]) {
      const steps: string[] = []; const lab = await start(load("hello-x86_64.elf"), { spawn, onProgress: (m) => steps.push(m) }); await lab.api.open(); expect(steps).toEqual(["Reading headers…", "Loading the disassembler…", "Disassembling…"]);
    }
  });
  it("an unsupported file is an error, and so is a question that can't be answered", async () => {
    const lab = await start(new TextEncoder().encode("just text")); await expect(lab.api.open()).rejects.toThrow(/Unrecognised file format/); await expect(lab.api.sections()).rejects.toThrow(/not analysed yet/);
    const w = await start(load("module.wasm")); await w.api.open(); await expect(w.api.fn(1)).rejects.toThrow(/no disassembly/); await expect(w.api.wat("nope")).rejects.toThrow(/no function called nope/);
  });
  it("a worker that dies fails every open question and every later one, and is ended", async () => {
    const lab = await start(load("module.wasm")); await lab.api.open(); const open = [lab.api.overview(), lab.api.hashes()].map((p) => p.catch((e: Error) => e.message));
    FakeWorker.last.onerror!({ message: "out of memory" } as ErrorEvent);
    for (const m of await Promise.all(open)) expect(m).toMatch(/stopped unexpectedly: out of memory/); await expect(lab.api.hex(0)).rejects.toThrow(/stopped unexpectedly/); expect(FakeWorker.last.ended).toBe(true);
  });
  it("closing ends the worker and the questions still open", async () => {
    const lab: Lab = await start(load("module.wasm"), { spawn: () => new FakeWorker({ answers: false }) }); const q = lab.api.open(); lab.close(); await expect(q).rejects.toMatchObject({ name: "AbortError" }); expect(FakeWorker.last.ended).toBe(true);
    const page = await start(load("module.wasm"), { spawn: () => { throw new Error("no"); } }); const p = page.api.open(); page.close(); await expect(p).rejects.toMatchObject({ name: "AbortError" });
  });
  it("does the work in the page when a worker can't load, never answers, or can't be made; the file is still there", async () => {
    for (const spawn of [() => new FakeWorker({ dies: true }), () => new FakeWorker({ ready: false }), () => { throw new Error("blocked"); }]) {
      const bytes = load("module.wasm"); const lab = await start(bytes, { spawn, startMs: 20 }); expect(lab.mode).toBe("page"); expect((await lab.api.open()).info.format).toBe("wasm"); expect(bytes.length).toBeGreaterThan(0);
    }
    expect(FakeWorker.files).toBe(0); expect(FakeWorker.last.ended).toBe(true);
  });
  it("does not wait out the time limit when a worker fails to load", async () => {
    expect((await start(load("module.wasm"), { spawn: () => new FakeWorker({ dies: true }), startMs: 60_000 })).mode).toBe("page");
  });
  it("stopping while the worker is still loading ends it at once", async () => {
    const c = new AbortController(); const p = start(load("module.wasm"), { spawn: () => new FakeWorker({ ready: false }), signal: c.signal }); c.abort(); await expect(p).rejects.toMatchObject({ name: "AbortError" }); expect(FakeWorker.last.ended).toBe(true);
  });
  it("damaged files give an error or a partial result, never a question left open", async () => {
    let x = 7; const rnd = (n: number) => (x = (Math.imul(x, 1103515245) + 12345) >>> 0) % n;
    for (const name of FIXTURES) for (let k = 0; k < 20; k++) {
      const b = load(name).slice(0, k % 2 ? undefined : rnd(8000)); for (let i = 0; i < 6 && b.length; i++) b[rnd(Math.min(b.length, 600))] = rnd(256);
      const e = createEngine({ name, bytes: b }); const s = await e.open(0).catch((err: Error) => err); if (s instanceof Error) { expect(s.message).not.toBe(""); continue; }
      structuredClone(s); e.sections(); e.strings({ min: 5, utf16: true }); if (s.functions?.initial !== undefined) e.fn(s.functions.initial);
    }
  }, 60_000);
});
