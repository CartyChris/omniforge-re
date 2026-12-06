/**
 * "Run anything": generated code that is not a web page runs in a fresh private
 * scratch folder (mode 0700) with argv steps only (no shell), a minimal
 * environment (none of the engine's secrets), a timeout, bounded output and a
 * process-group kill. Output streams back as SSE: start, step, stdout, stderr,
 * url (a local server address seen in the output) and exit.
 */
import { spawn, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { randomBytes } from "node:crypto";
import { chooseRuntime, detectServerUrl, planBinaries, planSteps, runtimeById, safeEntryPath, type RunPlan, type Runtime } from "@omniforge/core";
import { augmentedPath } from "./jobs.js";
import { installHint, which } from "./detect.js";

export const SANDBOX_LIMITS = { maxFiles: 2000, maxBytes: 20_000_000, defaultTimeoutMs: 60_000, maxTimeoutMs: 600_000, maxOutputBytes: 2_000_000, maxConcurrent: 4 };

export class SandboxError extends Error { constructor(public status: number, message: string, public extra: Record<string, unknown> = {}) { super(message); } }

export interface SandboxRequest { files: Record<string, string>; runtime?: string; entry?: string; stdin?: string; interactive?: boolean; timeoutMs?: number; keep?: boolean }
export interface SandboxPrepared { runtime: Runtime; plan: RunPlan; files: [string, string][]; entry?: string; timeoutMs: number; keep: boolean; stdin?: string; interactive: boolean }

/** Only what programs need to start: no tokens, keys or agent sockets from the engine's own environment. */
export function sandboxEnv(dir: string): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { PATH: augmentedPath(), HOME: os.homedir(), LANG: process.env.LANG || "en_US.UTF-8", TERM: "dumb", NO_COLOR: "1", CI: "1", TMPDIR: path.join(dir, ".tmp"), PYTHONUNBUFFERED: "1", PYTHONDONTWRITEBYTECODE: "1", PIP_DISABLE_PIP_VERSION_CHECK: "1" };
  for (const k of ["USER", "LC_ALL", "JAVA_HOME", "CARGO_HOME", "RUSTUP_HOME", "GOPATH", "GOROOT", "DEVELOPER_DIR", "SDKROOT"]) if (process.env[k]) env[k] = process.env[k];
  return env;
}

/** Validate a request (paths, sizes, runtime, binaries) before anything is written or run. */
export function prepareSandbox(b: Partial<SandboxRequest>, o: { which?: (bin: string) => string | null } = {}): SandboxPrepared {
  if (!b || typeof b.files !== "object" || b.files === null || Array.isArray(b.files)) throw new SandboxError(400, "Send the files to run as { files: { path: content } }.");
  const raw = Object.entries(b.files);
  if (!raw.length) throw new SandboxError(400, "There are no files to run.");
  if (raw.length > SANDBOX_LIMITS.maxFiles) throw new SandboxError(413, `Too many files (${raw.length}; the limit is ${SANDBOX_LIMITS.maxFiles}).`);
  let bytes = 0; const files: [string, string][] = []; const seen = new Set<string>();
  for (const [p, c] of raw) {
    const safe = safeEntryPath(p);
    if (!safe || safe.length > 400) throw new SandboxError(400, `Unsafe file path: ${JSON.stringify(String(p).slice(0, 120))}`);
    if (seen.has(safe)) throw new SandboxError(400, `Duplicate file path: ${safe}`);
    seen.add(safe);
    const content = typeof c === "string" ? c : String(c ?? "");
    bytes += Buffer.byteLength(content);
    if (bytes > SANDBOX_LIMITS.maxBytes) throw new SandboxError(413, `The files are larger than ${SANDBOX_LIMITS.maxBytes / 1e6} MB.`);
    files.push([safe, content]);
  }
  const map = Object.fromEntries(files);
  let entry: string | undefined;
  if (b.entry !== undefined && b.entry !== null && b.entry !== "") {
    entry = safeEntryPath(String(b.entry)) ?? undefined;
    if (!entry || !(entry in map)) throw new SandboxError(400, `The entry file ${JSON.stringify(String(b.entry).slice(0, 120))} is not among the files.`);
  }
  let runtime: Runtime | null;
  if (b.runtime) { runtime = runtimeById(String(b.runtime)) ?? null; if (!runtime) throw new SandboxError(400, `Unknown runtime “${String(b.runtime).slice(0, 40)}”.`); }
  else { runtime = chooseRuntime(map, entry); if (!runtime) throw new SandboxError(400, "Could not tell how to run these files. Pick a runtime, or name the entry file."); }
  let plan: RunPlan;
  try { plan = runtime.plan(map, entry); } catch (e) { throw new SandboxError(400, (e as Error).message); }
  const find = o.which ?? which;
  const missing = planBinaries(runtime, plan).filter((bin) => !find(bin));
  if (missing.length) {
    const hints = missing.map((m) => ({ bin: m, install: installHint(m) }));
    throw new SandboxError(424, `${runtime.label} needs ${missing.join(", ")}, which ${missing.length > 1 ? "are" : "is"} not installed on this Mac. ${hints.map((h) => (h.install ? `Install ${h.bin}: ${h.install}` : `Install ${h.bin}.`)).join(" ")}`, { missing, install: hints });
  }
  const t = Number(b.timeoutMs);
  return { runtime, plan, files, entry, timeoutMs: Math.min(Math.max(1000, Number.isFinite(t) && t > 0 ? t : SANDBOX_LIMITS.defaultTimeoutMs), SANDBOX_LIMITS.maxTimeoutMs), keep: b.keep === true, stdin: typeof b.stdin === "string" ? b.stdin : undefined, interactive: b.interactive === true };
}

interface Active { child?: ChildProcess; dir: string; stopped: boolean }

export class SandboxRuns {
  private runs = new Map<string, Active>();
  get active() { return this.runs.size; }

  /** Kill the current step's whole process group. */
  stop(id: string): boolean {
    const r = this.runs.get(id); if (!r) return false;
    r.stopped = true; killGroup(r.child); return true;
  }
  /** Feed text to the running program's stdin (interactive programs); eof closes it. */
  stdin(id: string, data: string, eof = false): boolean {
    const r = this.runs.get(id); const s = r?.child?.stdin;
    if (!s || s.destroyed || !s.writable) return false;
    if (data) s.write(data); if (eof) s.end(); return true;
  }
  async closeAll() { for (const id of this.runs.keys()) this.stop(id); await new Promise((r) => setTimeout(r, 100)); }

  async run(p: SandboxPrepared, send: (event: string, data: unknown) => void, signal: AbortSignal): Promise<void> {
    if (this.runs.size >= SANDBOX_LIMITS.maxConcurrent) { send("error", { message: `Too many programs running (limit ${SANDBOX_LIMITS.maxConcurrent}). Stop one first.` }); return; }
    const id = randomBytes(8).toString("hex");
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "omniforge-run-")); // mkdtemp creates the folder 0700
    fs.chmodSync(dir, 0o700);
    const active: Active = { dir, stopped: false }; this.runs.set(id, active);
    const started = Date.now(); const deadline = started + p.timeoutMs;
    let outBytes = 0, capped = false, timedOut = false; const urls = new Set<string>();
    const onAbort = () => { active.stopped = true; killGroup(active.child); };
    signal.addEventListener("abort", onAbort, { once: true });
    try {
      fs.mkdirSync(path.join(dir, ".tmp"), { mode: 0o700 });
      for (const [rel, content] of p.files) {
        const abs = path.join(dir, rel);
        if (!abs.startsWith(dir + path.sep)) throw new Error(`Unsafe file path: ${rel}`);
        fs.mkdirSync(path.dirname(abs), { recursive: true, mode: 0o700 });
        fs.writeFileSync(abs, content, { mode: 0o600 });
      }
      const steps = planSteps(p.plan);
      send("start", { runId: id, runtime: p.runtime.id, label: p.runtime.label, steps, shell: !!p.plan.shell, web: !!p.plan.web, dir: p.keep ? dir : undefined, timeoutMs: p.timeoutMs });
      let tail = "";
      const out = (stream: "stdout" | "stderr", d: Buffer) => {
        const text = d.toString("utf8");
        // look for a local server address even once output is capped
        tail = (tail + text).slice(-600);
        const u = detectServerUrl(tail);
        if (u && !urls.has(u)) { urls.add(u); send("url", { url: u }); }
        if (capped) return;
        outBytes += d.length;
        if (outBytes > SANDBOX_LIMITS.maxOutputBytes) { capped = true; send("stderr", { text: `\n[output truncated at ${SANDBOX_LIMITS.maxOutputBytes / 1e6} MB; the program is still running]\n` }); return; }
        send(stream, { text });
      };
      for (let i = 0; i < steps.length; i++) {
        const s = steps[i]!;
        if (active.stopped) break;
        const left = deadline - Date.now();
        if (left <= 0) { timedOut = true; break; }
        send("step", { index: i, phase: s.phase, argv: s.argv });
        const isRun = s.phase === "run";
        const res = await new Promise<{ code: number | null; signal: NodeJS.Signals | null; error?: string }>((resolve) => {
          let child: ChildProcess;
          try { child = spawn(s.argv[0]!, s.argv.slice(1), { cwd: dir, env: sandboxEnv(dir), detached: true, shell: false, stdio: [isRun && (p.stdin !== undefined || p.interactive) ? "pipe" : "ignore", "pipe", "pipe"] }); }
          catch (e) { resolve({ code: null, signal: null, error: (e as Error).message }); return; }
          active.child = child;
          if (isRun && child.stdin) { child.stdin.on("error", () => {}); if (p.stdin) child.stdin.write(p.stdin); if (!p.interactive) child.stdin.end(); }
          child.stdout!.on("data", (d: Buffer) => out("stdout", d));
          child.stderr!.on("data", (d: Buffer) => out("stderr", d));
          const timer = setTimeout(() => { timedOut = true; killGroup(child); }, left);
          let done = false;
          const fin = (r: { code: number | null; signal: NodeJS.Signals | null; error?: string }) => { if (done) return; done = true; clearTimeout(timer); resolve(r); };
          child.on("error", (e) => fin({ code: null, signal: null, error: (e as NodeJS.ErrnoException).code === "ENOENT" ? `${s.argv[0]} was not found` : e.message }));
          child.on("close", (code, sig) => fin({ code, signal: sig }));
        });
        active.child = undefined;
        const last = i === steps.length - 1;
        if (res.error || timedOut || active.stopped || res.code !== 0 || last) {
          send("exit", { runId: id, phase: s.phase, step: i, code: res.code, signal: res.signal, error: res.error, timedOut, stopped: active.stopped && !timedOut, ok: !res.error && !timedOut && !active.stopped && res.code === 0 && last, ms: Date.now() - started, truncated: capped, dir: p.keep ? dir : undefined });
          return;
        }
      }
      send("exit", { runId: id, code: null, signal: null, timedOut, stopped: active.stopped && !timedOut, ok: false, ms: Date.now() - started, truncated: capped, dir: p.keep ? dir : undefined });
    } finally {
      signal.removeEventListener("abort", onAbort);
      killGroup(active.child);
      this.runs.delete(id);
      if (!p.keep) fs.rm(dir, { recursive: true, force: true, maxRetries: 3 }, () => {});
    }
  }
}

function killGroup(child?: ChildProcess) {
  if (!child?.pid || child.exitCode !== null || child.signalCode !== null) return;
  const pid = child.pid;
  try { process.kill(-pid, "SIGTERM"); } catch { try { child.kill("SIGTERM"); } catch { /* gone */ } }
  setTimeout(() => { try { process.kill(-pid, "SIGKILL"); } catch { /* already gone */ } }, 2000).unref();
}
