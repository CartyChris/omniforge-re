/**
 * Craft Anything (https://github.com/storytold/craft-anything, MIT OR Apache-2.0) adapter.
 *
 * Craft Anything studies a website, app or game, has a coding agent (Claude Code first) build your own version, checks it
 * against the original and refines it. This runs the REAL `craft-anything-cli rebuild` the user installed, as a bridge job:
 * its output streams live, its "[Check n] 87% alike" lines become progress, and its project folder is reported. Runs are
 * unattended (Craft Anything answers its questions with the first choice and REFUSES approvals), so nothing outside the
 * project happens without a person. Clean room is the default.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { UserError } from "../http.js";
import { exec, which } from "./detect.js";
import type { JobManager, JobMeta } from "./jobs.js";

export const CRAFT_REPO = "https://github.com/storytold/craft-anything";
export const CRAFT_MAX_ROUNDS = 6;
export interface CraftStatus { status: "available" | "not-installed" | "needs-configuration"; path?: string; version?: string; detail?: string; checks?: { name: string; ok: boolean; detail?: string }[]; install: { url: string; steps: string[] } }

const INSTALL = { url: `${CRAFT_REPO}/releases/latest`, steps: ["Download Craft Anything for your system from its Releases page (macOS: the universal .dmg, signed and notarized).", "macOS: link its command-line tool: ln -sf \"/Applications/Craft Anything.app/Contents/MacOS/craft-anything-cli\" ~/.local/bin/craft-anything-cli", "Run `craft-anything-cli doctor` and sign in to a coding agent (Claude Code: run `claude` once)."] };

/** The installed CLI: $CRAFT_ANYTHING_BIN, PATH, or the copy inside the macOS app. */
export function craftBinary(home = os.homedir()): string | null {
  const env = process.env.CRAFT_ANYTHING_BIN;
  if (env) return fs.existsSync(env) ? env : null;
  const onPath = which("craft-anything-cli");
  if (onPath) return onPath;
  for (const p of ["/Applications/Craft Anything.app/Contents/MacOS/craft-anything-cli", path.join(home, "Applications/Craft Anything.app/Contents/MacOS/craft-anything-cli")]) if (fs.existsSync(p)) return p;
  return null;
}

/** Its own doctor report, read loosely (any list of {name, ok|status}). */
export function parseDoctor(stdout: string): CraftStatus["checks"] {
  let j: unknown; try { j = JSON.parse(stdout); } catch { return undefined; }
  const out: NonNullable<CraftStatus["checks"]> = [];
  const visit = (v: unknown, depth: number) => {
    if (depth > 4 || !v || typeof v !== "object") return;
    if (Array.isArray(v)) { for (const x of v) visit(x, depth + 1); return; }
    const o = v as Record<string, unknown>;
    const name = o.name ?? o.check ?? o.id;
    const ok = typeof o.ok === "boolean" ? o.ok : typeof o.status === "string" ? /^(ok|pass|passed|ready|available)$/i.test(o.status) : undefined;
    if (typeof name === "string" && ok !== undefined) { out.push({ name, ok, detail: typeof o.detail === "string" ? o.detail : typeof o.message === "string" ? o.message : typeof o.remediation === "string" ? o.remediation : undefined }); return; }
    for (const x of Object.values(o)) visit(x, depth + 1);
  };
  visit(j, 0);
  return out.slice(0, 60);
}

export async function craftStatus(o: { light?: boolean } = {}): Promise<CraftStatus> {
  const bin = craftBinary();
  if (!bin) return { status: "not-installed", detail: "Craft Anything is not installed.", install: INSTALL };
  const v = await exec(bin, ["--version"], { timeoutMs: 15_000 });
  const version = (v.stdout || v.stderr).match(/\d+\.\d+\.\d+(?:-[\w.]+)?/)?.[0];
  if (v.code !== 0 && !version) return { status: "needs-configuration", path: bin, detail: (v.stderr || v.stdout).trim().slice(0, 300), install: INSTALL };
  if (o.light) return { status: "available", path: bin, version, install: INSTALL };
  const d = await exec(bin, ["doctor", "--json"], { timeoutMs: 60_000 });
  return { status: "available", path: bin, version, checks: parseDoctor(d.stdout), install: INSTALL };
}

/** Progress from its console lines: "[Study] …", "[Build] …", "[Check 2] 87% alike — …", "Done. …". */
export function craftProgress(rounds: number) {
  const total = rounds + 1;
  return (line: string): JobMeta["progress"] | undefined => {
    let m = /^\[Check (\d+)\]\s*(?:(\d+(?:\.\d+)?)% alike)?\s*(?:—\s*)?(.*)$/.exec(line);
    if (m) return { phase: "check", completed: Math.min(total, Number(m[1])), total, message: m[2] ? `${m[2]}% alike${m[3] ? ` — ${m[3]}` : ""}` : m[3]! };
    m = /^\[([A-Za-z ]+)\]\s*(.*)$/.exec(line);
    if (m) return { phase: m[1]!.toLowerCase(), completed: 0, total, message: m[2]!.slice(0, 200) };
    if (/^Done\./.test(line)) return { phase: "ready", completed: total, total, message: line.slice(0, 200) };
    return undefined;
  };
}

/** The likeness of each check round, from a run's output. */
export function craftChecks(lines: string[]): { round: number; similarity?: number; note: string }[] {
  return lines.flatMap((l) => { const m = /^\[Check (\d+)\]\s*(?:(\d+(?:\.\d+)?)% alike)?\s*(?:—\s*)?(.*)$/.exec(l); return m ? [{ round: Number(m[1]), ...(m[2] ? { similarity: Number(m[2]) } : {}), note: m[3]! }] : []; });
}

export interface CraftRunOptions { target: string; request: string; rounds?: number; mode?: "clean-room" | "deep"; buildWith?: string; projectsDir?: string; backend?: string }

/** The exact argv for a rebuild (validated). */
export function craftArgs(o: CraftRunOptions): string[] {
  const target = o.target.trim();
  const isUrl = /^https?:\/\/[^\s]+$/i.test(target);
  if (!(isUrl || target === "-" || (path.isAbsolute(target) && !target.includes("\0")))) throw new UserError("The target must be a web address (http/https), an absolute path, or - for none.");
  if (!isUrl && target !== "-" && !fs.existsSync(target)) throw new UserError(`Not found: ${target}`);
  const request = o.request.trim();
  if (!request) throw new UserError("Say what to make (for example: Recreate this website).");
  if (request.length > 4000) throw new UserError("The request is longer than 4,000 characters.");
  const rounds = Math.max(0, Math.min(CRAFT_MAX_ROUNDS, Math.floor(o.rounds ?? 2)));
  const args = [o.mode === "deep" ? "--deep" : "--clean-room", "rebuild", target, request, "--rounds", String(rounds), "--unattended"];
  if (o.buildWith) { if (!/^[\w .+#/-]{1,60}$/.test(o.buildWith)) throw new UserError("Unknown stack name."); args.push("--build-with", o.buildWith); }
  if (o.backend) { if (!/^[\w .()-]{1,60}$/.test(o.backend)) throw new UserError("Unknown coding agent name."); args.push("--backend", o.backend); }
  if (o.projectsDir) args.push("--projects-dir", o.projectsDir);
  return args;
}

/** Start a rebuild as a bridge job (output streams through /bridge/jobs/:id/stream). */
export function startCraftRebuild(jobs: JobManager, o: CraftRunOptions): JobMeta {
  const bin = craftBinary();
  if (!bin) throw new UserError("Craft Anything is not installed. Integrations → Craft Anything shows how to install it.");
  const args = craftArgs(o);
  const rounds = Number(args[args.indexOf("--rounds") + 1]);
  const label = o.target === "-" ? o.request.slice(0, 60) : o.target.replace(/^https?:\/\//, "").slice(0, 60);
  return jobs.start({ kind: "craft", label: `Craft Anything · ${label}`, cmd: bin, args, timeoutMs: 3 * 60 * 60_000, maxOutputBytes: 8_000_000, progressParser: craftProgress(rounds), progressFrom: "both" });
}
