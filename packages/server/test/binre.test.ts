/**
 * Desktop deep analysis (bridge/binre.ts).
 * Recorded outputs in test/fixtures/binre:
 *   r2-5.5.0-aflj-hello-x86_64.json, r2-5.5.0-pdc-hello-x86_64.txt — REAL radare2 5.5.0 runs (apt, Ubuntu 24.04) on
 *     packages/core/test/fixtures/binary/hello-x86_64.elf, with the exact arguments r2ListArgs / r2DecompileArgs build.
 *   ghidra-export-SYNTHETIC.json — NOT from a real run (Ghidra could not be installed in the build container): hand-written
 *     in the exact shape GHIDRA_SCRIPT writes, to test the parser. The script itself has not been executed by Ghidra here.
 * The "live" test runs the installed radare2 end to end when it is present and is skipped otherwise.
 */
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { GHIDRA_SCRIPT, MARK, ghidraArgs, ghidraCandidates, parseAflj, parseDecompiled, parseGhidraJson, r2DecompileArgs, r2ListArgs, runDeepAnalysis } from "../src/bridge/binre.js";
import { which } from "../src/bridge/detect.js";

const fx = (f: string) => fs.readFileSync(path.join(__dirname, "fixtures/binre", f), "utf8");
const elf = path.join(__dirname, "../../core/test/fixtures/binary/hello-x86_64.elf");

describe("command construction", () => {
  it("radare2/rizin: analysis + JSON function list, then marked per-function decompilation", () => {
    expect(r2ListArgs("/tmp/x/bin")).toEqual(["-q", "-e", "scr.color=0", "-e", "scr.interactive=false", "-e", "bin.cache=true", "-c", "aaa;aflj", "/tmp/x/bin"]);
    expect(r2DecompileArgs("/tmp/x/bin", [0x1149, 0x114f], "pdc").slice(-2)).toEqual([`aaa;echo ${MARK} 0x1149====;pdc @ 0x1149;echo ${MARK} 0x114f====;pdc @ 0x114f`, "/tmp/x/bin"]);
    expect(() => r2DecompileArgs("/x", [Number.NaN], "pdg")).toThrow(/Invalid/);
  });
  it("Ghidra: headless import with the export post-script and a throwaway project", () => {
    expect(ghidraArgs({ projectDir: "/t/p", file: "/t/bin", scriptDir: "/t/s", outFile: "/t/out.json", maxDecompile: 50 })).toEqual(["/t/p", "omniforge", "-import", "/t/bin", "-scriptPath", "/t/s", "-postScript", "OmniForgeExport.java", "/t/out.json", "50", "-deleteProject", "-analysisTimeoutPerFile", "600"]);
    expect(GHIDRA_SCRIPT).toContain("public class OmniForgeExport extends GhidraScript");
    expect(GHIDRA_SCRIPT).toContain("decompileFunction(f, 60, monitor)");
  });
  it("finds analyzeHeadless via GHIDRA_INSTALL_DIR first", () => {
    expect(ghidraCandidates({ GHIDRA_INSTALL_DIR: "/opt/ghidra_11.2_PUBLIC" }, "/home/u")[0]).toBe("/opt/ghidra_11.2_PUBLIC/support/analyzeHeadless");
  });
});

describe("output parsing", () => {
  it("parses real radare2 5.5.0 aflj output", () => {
    const fns = parseAflj(fx("r2-5.5.0-aflj-hello-x86_64.json"));
    const by = (n: string) => fns.find((f) => f.name === n)!;
    expect(by("entry0").address).toBe(0x1060);
    expect(by("sym.answer")).toMatchObject({ address: 0x1149, size: 6 });
    expect(by("main").address).toBe(0x118e);
    expect(by("main").callees).toEqual(expect.arrayContaining(["0x1149", "0x114f", "0x116a"]));
    expect(fns.length).toBe(fns.filter((f) => Number.isInteger(f.address)).length);
  });
  it("parses real pdc output split by markers; an unavailable pdg (error on stderr, empty body) is dropped", () => {
    const m = parseDecompiled(fx("r2-5.5.0-pdc-hello-x86_64.txt"));
    expect([...m.keys()]).toEqual([0x1149, 0x114f]);
    expect(m.get(0x1149)).toContain("eax = 0x2a");
    expect(m.get(0x114f)).toContain("int sym.classify");
    expect(parseDecompiled(`${MARK} 0x10====\nError: r2pm -ci r2ghidra\n`).size).toBe(0);
  });
  it("parses the Ghidra export (synthetic sample in the script's format), dropping external symbols", () => {
    const g = parseGhidraJson(fx("ghidra-export-SYNTHETIC.json"));
    expect(g.version).toBe("11.2.1");
    expect(g.functions.map((f) => [f.name, f.address])).toEqual([["answer", 0x101149], ["puts", 0x101030]]);
    expect(g.functions[0]!.decompiled).toContain("return 0x2a;");
    expect(() => parseGhidraJson("{}")).toThrow(/no functions/);
  });
});

describe("live run", () => {
  const r2 = which("r2") ?? which("radare2");
  it.skipIf(!r2)("radare2 installed here: analyses the real ELF and returns pseudo-decompiled functions", async () => {
    const res = await runDeepAnalysis("radare2", new Uint8Array(fs.readFileSync(elf)), { name: "hello-x86_64.elf", maxDecompile: 20 });
    expect(res.tool).toBe("radare2");
    const answer = res.functions.find((f) => f.address === 0x1149)!;
    expect(answer.name).toBe("sym.answer");
    expect(answer.decompiled).toMatch(/0x2a/);
    expect(res.decompiler).toMatch(/pdg|pdc/);
  }, 120_000);
  it("unknown tools fail with an install hint instead of pretending", async () => {
    await expect(runDeepAnalysis("ghidra", new Uint8Array([1]), { ghidraPath: undefined, ...(process.env.GHIDRA_INSTALL_DIR ? {} : {}) }).catch((e) => { throw e; })).rejects.toThrow(process.env.GHIDRA_INSTALL_DIR ? /./ : /Ghidra is not installed|failed/);
  });
});
