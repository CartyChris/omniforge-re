/**
 * Pseudo-terminals for the interactive terminal.
 *  - "bun": the Bun runtime's native PTY (`Bun.spawn({ terminal })`, Bun ≥ 1.3.5) — what the compiled desktop engine uses.
 *  - "script": util-linux / BSD `script`, which allocates a PTY for its child; used under Node (tests, `tsx` dev engine). The window size is
 *    set from outside with `stty` on the child's tty device, which makes the kernel send SIGWINCH just like a real terminal resize.
 */
import { execFile, spawn, type ChildProcess } from "node:child_process";
import { augmentedPath } from "./jobs.js";

export interface PtyOptions { file: string; args: string[]; cwd?: string; env?: Record<string, string>; cols: number; rows: number; backend?: "bun" | "script" }
export interface Pty {
  readonly backend: "bun" | "script";
  readonly pid: number | undefined;
  write(data: string | Uint8Array): void;
  resize(cols: number, rows: number): void;
  kill(signal?: NodeJS.Signals): void;
  onData(cb: (d: Uint8Array) => void): void;
  onExit(cb: (code: number | null) => void): void;
}

const clampSize = (n: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, Math.floor(Number(n) || lo)));
const shq = (s: string) => (/^[\w./@:=+-]+$/.test(s) ? s : `'${s.replace(/'/g, "'\\''")}'`);

/** The environment a terminal starts with: the user's own (it is their shell), minus anything belonging to the engine itself. */
export function terminalEnv(extra: Record<string, string> = {}): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries(process.env)) if (v !== undefined && !/^(?:OMNIFORGE_|TAURI_|VITEST|NODE_OPTIONS$|npm_)/.test(k)) env[k] = v;
  return { ...env, PATH: augmentedPath(), TERM: "xterm-256color", COLORTERM: "truecolor", TERM_PROGRAM: "OmniForge", ...extra };
}

export const bunPtyAvailable = () => { const B = (globalThis as { Bun?: { Terminal?: unknown; spawn?: unknown } }).Bun; return typeof B?.Terminal === "function" && typeof B.spawn === "function"; };

export function spawnPty(o: PtyOptions): Pty {
  const backend = o.backend ?? (bunPtyAvailable() ? "bun" : "script");
  const cols = clampSize(o.cols, 2, 1000), rows = clampSize(o.rows, 1, 500);
  const dataCbs: ((d: Uint8Array) => void)[] = []; const exitCbs: ((c: number | null) => void)[] = [];
  let exited = false; let exitCode: number | null = null;
  const emitExit = (c: number | null) => { if (exited) return; exited = true; exitCode = c; for (const cb of exitCbs) cb(c); };
  const env = o.env ?? terminalEnv();

  if (backend === "bun") {
    const B = (globalThis as unknown as { Bun: { spawn: (cmd: string[], o: unknown) => { pid: number; exited: Promise<number>; kill(s?: string | number): void; terminal: { write(d: string | Uint8Array): void; resize(c: number, r: number): void; close(): void } } } }).Bun;
    const proc = B.spawn([o.file, ...o.args], { cwd: o.cwd, env, terminal: { cols, rows, data: (_t: unknown, d: Uint8Array) => { for (const cb of dataCbs) cb(d); } } });
    void proc.exited.then((c) => { try { proc.terminal.close(); } catch { /* closed */ } emitExit(c); });
    return {
      backend, pid: proc.pid,
      write: (d) => { if (!exited) proc.terminal.write(d); },
      resize: (c, r) => { if (!exited) proc.terminal.resize(clampSize(c, 2, 1000), clampSize(r, 1, 500)); },
      kill: (s = "SIGHUP") => { if (exited) return; try { process.kill(-proc.pid, s); } catch { /* not a group leader */ } try { proc.kill(s); } catch { /* gone */ } },
      onData: (cb) => void dataCbs.push(cb), onExit: (cb) => { if (exited) cb(exitCode); else exitCbs.push(cb); },
    };
  }

  // `script`: macOS/BSD takes the command as arguments; util-linux takes one shell-quoted string (-c) and needs -e to return the child's status
  const cmd = [o.file, ...o.args];
  const argv = process.platform === "darwin" ? ["-q", "/dev/null", ...cmd] : ["-q", "-e", "-f", "-c", cmd.map(shq).join(" "), "/dev/null"];
  const child: ChildProcess = spawn("script", argv, { cwd: o.cwd, env: { ...env, COLUMNS: String(cols), LINES: String(rows) }, detached: true, stdio: ["pipe", "pipe", "pipe"] });
  child.stdin!.on("error", () => {});
  let tty: string | null = null; let pending: [number, number] | null = [cols, rows];
  const applySize = () => { if (!tty || !pending) return; const [c, r] = pending; pending = null; execFile("stty", [process.platform === "darwin" ? "-f" : "-F", tty, "rows", String(r), "cols", String(c)], () => {}); };
  // find the tty of script's child (the shell) once it exists; retry briefly while the session starts
  const findTty = (tries: number) => execFile("ps", ["-A", "-o", "pid=,ppid=,tty="], (_e, out) => {
    const row = String(out ?? "").split("\n").map((l) => l.trim().split(/\s+/)).find((p) => p[1] === String(child.pid) && p[2] && p[2] !== "?" && p[2] !== "??");
    if (row) { tty = `/dev/${row[2]!.startsWith("tty") || row[2]!.startsWith("pts") ? row[2] : `tty${row[2]}`}`; applySize(); }
    else if (tries > 0 && !exited) setTimeout(() => findTty(tries - 1), 50);
  });
  findTty(60);
  child.stdout!.on("data", (d: Buffer) => { for (const cb of dataCbs) cb(d); });
  child.stderr!.on("data", (d: Buffer) => { for (const cb of dataCbs) cb(d); });
  child.on("close", (c) => emitExit(c));
  child.on("error", () => emitExit(null));
  return {
    backend, pid: child.pid,
    write: (d) => { if (!exited) child.stdin!.write(d); },
    resize: (c, r) => { pending = [clampSize(c, 2, 1000), clampSize(r, 1, 500)]; applySize(); },
    kill: (s = "SIGHUP") => { if (exited || !child.pid) return; try { process.kill(-child.pid, s); } catch { try { child.kill(s); } catch { /* gone */ } } const pid = child.pid; setTimeout(() => { try { process.kill(-pid, "SIGKILL"); } catch { /* gone */ } }, 3000).unref(); },
    onData: (cb) => void dataCbs.push(cb), onExit: (cb) => { if (exited) cb(exitCode); else exitCbs.push(cb); },
  };
}

/** The user's login shell (falls back to zsh on macOS, bash elsewhere). */
export function userShell(): string { const s = process.env.SHELL; return s && /^\/[\w/.+-]+$/.test(s) ? s : process.platform === "darwin" ? "/bin/zsh" : "/bin/bash"; }
