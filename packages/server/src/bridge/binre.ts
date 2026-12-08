/**
 * Desktop deep analysis for the Binary Lab: drives a REAL decompiler installed on the user's machine.
 *   • Ghidra (analyzeHeadless) with a small bundled GhidraScript that exports every function + its decompiled C as JSON;
 *   • radare2 / rizin: `aaa` analysis, `aflj` function list, then `pdg` (r2ghidra/rz-ghidra) when installed, else r2's `pdc`.
 * Nothing is simulated: if no tool is installed the status says so, with how to install it.
 */
import { execFile } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { DeepFunction, DeepResult } from "@omniforge/core";
import { UserError } from "../http.js";
import { which } from "./detect.js";
import { sanitizedEnv } from "./jobs.js";

export type DeepTool = "ghidra" | "radare2" | "rizin";
export interface DeepToolStatus { id: DeepTool; name: string; status: "available" | "not-installed"; path?: string; version?: string; install: string; decompiler: string }

const INSTALL: Record<DeepTool, string> = {
  ghidra: "Install Ghidra (Apache-2.0) from ghidra-sre.org or `brew install --cask ghidra` (needs a JDK 21: `brew install openjdk@21`), then set GHIDRA_INSTALL_DIR to its folder if it is not found automatically.",
  radare2: "`brew install radare2` (macOS) or `apt install radare2` (Debian/Ubuntu). For a real decompiler add r2ghidra: `r2pm -ci r2ghidra`.",
  rizin: "`brew install rizin` or download from rizin.re. For decompiled C add rz-ghidra (bundled with Cutter).",
};

/** Candidate locations of Ghidra's analyzeHeadless launcher. */
export function ghidraCandidates(env: NodeJS.ProcessEnv = process.env, home = os.homedir()): string[] {
  const script = process.platform === "win32" ? "analyzeHeadless.bat" : "analyzeHeadless";
  const out: string[] = [];
  if (env.GHIDRA_INSTALL_DIR) out.push(path.join(env.GHIDRA_INSTALL_DIR, "support", script));
  const globDirs = (base: string, re: RegExp, sub: string[] = []) => { try { for (const d of fs.readdirSync(base)) if (re.test(d)) out.push(path.join(base, d, ...sub, "support", script)); } catch { /* absent */ } };
  for (const base of ["/opt", "/Applications", home, path.join(home, "Applications"), "/usr/local", "/usr/share"]) globDirs(base, /^ghidra/i);
  for (const cask of ["/opt/homebrew/Caskroom/ghidra", "/usr/local/Caskroom/ghidra"]) { try { for (const v of fs.readdirSync(cask)) globDirs(path.join(cask, v), /^ghidra_/i); } catch { /* absent */ } }
  out.push(path.join("/usr/share/ghidra/support", script));
  return out;
}
export function findGhidra(env: NodeJS.ProcessEnv = process.env): string | null {
  for (const p of ghidraCandidates(env)) { try { fs.accessSync(p, fs.constants.X_OK); return p; } catch { /* next */ } }
  return which("analyzeHeadless");
}

const run = (cmd: string, args: string[], timeoutMs: number, signal?: AbortSignal) => new Promise<{ code: number; stdout: string; stderr: string }>((resolve) => {
  execFile(cmd, args, { timeout: timeoutMs, env: sanitizedEnv(), maxBuffer: 64_000_000, signal }, (err, stdout, stderr) =>
    resolve({ code: err ? (typeof (err as { code?: unknown }).code === "number" ? (err as { code: number }).code : 1) : 0, stdout: String(stdout), stderr: String(stderr) }));
});

export async function binreStatus(): Promise<DeepToolStatus[]> {
  const g = findGhidra(); const r2 = which("r2") ?? which("radare2"); const rz = which("rizin");
  const ver = async (bin: string | null, args: string[]) => (bin ? (await run(bin, args, 8000)).stdout.match(/\d+\.\d+(?:\.\d+)?/)?.[0] : undefined);
  const gver = g ? (() => { try { return fs.readFileSync(path.join(path.dirname(path.dirname(g)), "Ghidra", "application.properties"), "utf8").match(/application\.version=(\S+)/)?.[1]; } catch { return undefined; } })() : undefined;
  return [
    { id: "ghidra", name: "Ghidra (headless)", status: g ? "available" : "not-installed", path: g ?? undefined, version: gver, install: INSTALL.ghidra, decompiler: "Ghidra decompiler" },
    { id: "radare2", name: "radare2", status: r2 ? "available" : "not-installed", path: r2 ?? undefined, version: await ver(r2, ["-v"]), install: INSTALL.radare2, decompiler: "r2ghidra (pdg) if installed, else radare2 pdc" },
    { id: "rizin", name: "Rizin", status: rz ? "available" : "not-installed", path: rz ?? undefined, version: await ver(rz, ["-v"]), install: INSTALL.rizin, decompiler: "rz-ghidra (pdg) if installed, else rizin pdc" },
  ];
}

/* ---------------- radare2 / rizin ---------------- */

const R2_BASE = ["-q", "-e", "scr.color=0", "-e", "scr.interactive=false", "-e", "bin.cache=true"];
/** Phase 1: full analysis and the function list as JSON. */
export const r2ListArgs = (file: string) => [...R2_BASE, "-c", "aaa;aflj", file];
export const MARK = "====OMNIFORGE_FN";
/** Phase 2: decompile the chosen functions, each preceded by a marker line (`echo` does not interpret @@ iterators). */
export function r2DecompileArgs(file: string, addrs: number[], cmd: "pdg" | "pdc"): string[] {
  if (addrs.some((a) => !Number.isSafeInteger(a) || a < 0)) throw new UserError("Invalid function address");
  const script = ["aaa", ...addrs.flatMap((a) => [`echo ${MARK} 0x${a.toString(16)}====`, `${cmd} @ 0x${a.toString(16)}`])].join(";");
  return [...R2_BASE, "-c", script, file];
}
const ANSI = /\x1b\[[0-9;]*[A-Za-z]/g;
export function parseAflj(text: string): DeepFunction[] {
  const start = text.indexOf("["); if (start < 0) throw new Error("radare2 printed no function list (aflj)");
  const arr = JSON.parse(text.slice(start, text.lastIndexOf("]") + 1)) as { offset: number; name: string; size?: number; realsz?: number; signature?: string; callrefs?: { addr: number; type: string }[] }[];
  return arr.map((f) => ({ name: f.name, address: f.offset, size: f.realsz ?? f.size, signature: f.signature, callees: [...new Set((f.callrefs ?? []).filter((c) => c.type === "CALL").map((c) => `0x${c.addr.toString(16)}`))] }));
}
/** Split phase-2 output into address → decompiled text. Functions whose output is an error line are left out. */
export function parseDecompiled(text: string): Map<number, string> {
  const out = new Map<number, string>(); const clean = text.replace(ANSI, "").replace(/\r/g, "");
  const parts = clean.split(new RegExp(`^${MARK} (0x[0-9a-f]+)====$`, "m"));
  for (let i = 1; i + 1 < parts.length; i += 2) { const body = parts[i + 1]!.trim(); if (body && !/^Error:/m.test(body.split("\n")[0]!)) out.set(parseInt(parts[i]!, 16), body); }
  return out;
}

/* ---------------- Ghidra ---------------- */

/** The GhidraScript run after auto-analysis: writes {program, functions:[{name, address, size, signature, callees, decompiled}]} as JSON. */
export const GHIDRA_SCRIPT = `// OmniForge RE — export functions and decompiled C as JSON (run by analyzeHeadless -postScript). Apache-2.0 APIs only.
import ghidra.app.script.GhidraScript;
import ghidra.app.decompiler.*;
import ghidra.program.model.listing.*;
import java.io.*;
import java.util.*;

public class OmniForgeExport extends GhidraScript {
  private static String q(String s) {
    if (s == null) return "null";
    StringBuilder b = new StringBuilder("\\"");
    for (char c : s.toCharArray()) {
      if (c == '"' || c == '\\\\') b.append('\\\\').append(c);
      else if (c == '\\n') b.append("\\\\n"); else if (c == '\\r') b.append("\\\\r"); else if (c == '\\t') b.append("\\\\t");
      else if (c < 0x20) b.append(String.format("\\\\u%04x", (int) c)); else b.append(c);
    }
    return b.append('"').toString();
  }
  @Override public void run() throws Exception {
    String[] args = getScriptArgs();
    int max = args.length > 1 ? Integer.parseInt(args[1]) : 200;
    DecompInterface d = new DecompInterface();
    d.openProgram(currentProgram);
    StringBuilder out = new StringBuilder();
    out.append("{\\"program\\":").append(q(currentProgram.getName())).append(",\\"ghidraVersion\\":").append(q(getGhidraVersion())).append(",\\"functions\\":[");
    int n = 0;
    for (Function f : currentProgram.getFunctionManager().getFunctions(true)) {
      if (monitor.isCancelled()) break;
      if (n > 0) out.append(',');
      String c = null;
      if (!f.isExternal() && !f.isThunk() && n < max) {
        DecompileResults r = d.decompileFunction(f, 60, monitor);
        if (r != null && r.decompileCompleted()) c = r.getDecompiledFunction().getC();
      }
      StringBuilder callees = new StringBuilder("[");
      int k = 0;
      for (Function g : f.getCalledFunctions(monitor)) { if (k++ > 0) callees.append(','); callees.append(q(g.getName())); }
      callees.append(']');
      out.append("{\\"name\\":").append(q(f.getName())).append(",\\"address\\":").append(f.getEntryPoint().getOffset())
         .append(",\\"size\\":").append(f.getBody().getNumAddresses()).append(",\\"signature\\":").append(q(f.getPrototypeString(false, false)))
         .append(",\\"external\\":").append(f.isExternal()).append(",\\"thunk\\":").append(f.isThunk())
         .append(",\\"callees\\":").append(callees).append(",\\"decompiled\\":").append(q(c)).append('}');
      n++;
    }
    out.append("]}");
    d.dispose();
    try (Writer w = new OutputStreamWriter(new FileOutputStream(args[0]), "UTF-8")) { w.write(out.toString()); }
  }
}
`;

export function ghidraArgs(o: { projectDir: string; file: string; scriptDir: string; outFile: string; maxDecompile?: number; timeoutSec?: number }): string[] {
  return [o.projectDir, "omniforge", "-import", o.file, "-scriptPath", o.scriptDir, "-postScript", "OmniForgeExport.java", o.outFile, String(o.maxDecompile ?? 200), "-deleteProject", "-analysisTimeoutPerFile", String(o.timeoutSec ?? 600)];
}
export function parseGhidraJson(text: string): { version?: string; functions: DeepFunction[] } {
  const j = JSON.parse(text) as { ghidraVersion?: string; functions: { name: string; address: number; size?: number; signature?: string; external?: boolean; callees?: string[]; decompiled?: string | null }[] };
  if (!Array.isArray(j.functions)) throw new Error("Ghidra export has no functions array");
  return { version: j.ghidraVersion, functions: j.functions.filter((f) => !f.external).map((f) => ({ name: f.name, address: f.address, size: f.size, signature: f.signature, callees: f.callees, decompiled: f.decompiled ?? undefined })) };
}

/* ---------------- run ---------------- */

export async function runDeepAnalysis(tool: DeepTool, bytes: Uint8Array, o: { name?: string; maxDecompile?: number; timeoutMs?: number; signal?: AbortSignal; ghidraPath?: string; r2Path?: string } = {}): Promise<DeepResult> {
  if (!bytes.length) throw new UserError("Empty file");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "omniforge-binre-"));
  const safeName = (o.name ?? "binary").replace(/[^\w.-]/g, "_").slice(0, 80) || "binary";
  const file = path.join(dir, safeName); fs.writeFileSync(file, bytes);
  const timeout = o.timeoutMs ?? 15 * 60_000; const max = Math.max(1, Math.min(o.maxDecompile ?? 60, 500)); const warnings: string[] = [];
  try {
    if (tool === "ghidra") {
      const bin = o.ghidraPath ?? findGhidra(); if (!bin) throw new UserError(`Ghidra is not installed. ${INSTALL.ghidra}`);
      const scriptDir = path.join(dir, "scripts"); fs.mkdirSync(scriptDir); fs.writeFileSync(path.join(scriptDir, "OmniForgeExport.java"), GHIDRA_SCRIPT);
      const out = path.join(dir, "out.json"); const proj = path.join(dir, "project"); fs.mkdirSync(proj);
      const r = await run(bin, ghidraArgs({ projectDir: proj, file, scriptDir, outFile: out, maxDecompile: max }), timeout, o.signal);
      if (!fs.existsSync(out)) throw new Error(`Ghidra headless analysis failed (exit ${r.code}): ${(r.stderr || r.stdout).split("\n").filter((l) => /ERROR|Exception|error/i.test(l)).slice(-5).join(" ").slice(0, 600) || "no output"}`);
      const g = parseGhidraJson(fs.readFileSync(out, "utf8"));
      return { tool, version: g.version, decompiler: "Ghidra decompiler", functions: g.functions, ranAt: new Date().toISOString(), warnings };
    }
    const bin = o.r2Path ?? (tool === "rizin" ? which("rizin") : which("r2") ?? which("radare2"));
    if (!bin) throw new UserError(`${tool === "rizin" ? "Rizin" : "radare2"} is not installed. ${INSTALL[tool]}`);
    const list = await run(bin, r2ListArgs(file), timeout, o.signal);
    if (list.code !== 0 && !list.stdout.includes("[")) throw new Error(`${tool} failed (exit ${list.code}): ${list.stderr.slice(0, 400)}`);
    const fns = parseAflj(list.stdout);
    const version = (await run(bin, ["-v"], 8000)).stdout.match(/\d+\.\d+(?:\.\d+)?/)?.[0];
    // r2ghidra / rz-ghidra provide `pdg`; without it the built-in `pdc` pseudo-decompiler is used (and labelled as such)
    const targets = fns.filter((f) => !/^(sym\.imp\.|imp\.|reloc\.)/.test(f.name)).slice(0, max).map((f) => f.address);
    let cmd: "pdg" | "pdc" = "pdg";
    let dec = await run(bin, r2DecompileArgs(file, targets, cmd), timeout, o.signal);
    let code = parseDecompiled(dec.stdout);
    if (!code.size && targets.length) { cmd = "pdc"; dec = await run(bin, r2DecompileArgs(file, targets, cmd), timeout, o.signal); code = parseDecompiled(dec.stdout); warnings.push(`${tool === "rizin" ? "rz-ghidra" : "r2ghidra"} is not installed, so ${tool}'s pdc pseudo-decompiler was used (rougher than a real decompiler). ${INSTALL[tool].split(". ").pop()}`); }
    for (const f of fns) f.decompiled = code.get(f.address);
    if (fns.length > max) warnings.push(`Decompiled the first ${max} of ${fns.length} functions.`);
    return { tool, version, decompiler: cmd === "pdg" ? `${tool === "rizin" ? "rz-ghidra" : "r2ghidra"} (pdg)` : `${tool} pdc (pseudo-decompiler)`, functions: fns, ranAt: new Date().toISOString(), warnings };
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}
