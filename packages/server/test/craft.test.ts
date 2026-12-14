import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { JobManager } from "../src/bridge/jobs";
import { craftArgs, craftBinary, craftChecks, craftProgress, craftStatus, parseDoctor, startCraftRebuild } from "../src/bridge/craft";

// A stand-in for `craft-anything-cli` that prints exactly what the real one prints (apps/craft-anything-cli/src/rebuild_cmd.rs):
// "Project: …", "[Step] text", "[Check n] 87% alike — note", "Preview: url", "Done. message". It also records its argv.
let tmp: string; let bin: string; let argvFile: string;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function until(fn: () => boolean, ms = 20_000) { const t = Date.now(); while (!fn()) { if (Date.now() - t > ms) throw new Error("timeout"); await sleep(50); } }

beforeAll(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), "omni-craft-"));
  bin = path.join(tmp, "craft-anything-cli"); argvFile = path.join(tmp, "argv.txt");
  fs.writeFileSync(bin, `#!/bin/sh
case "$1" in
  --version) echo "craft-anything-cli 0.9.3"; exit 0;;
  doctor) echo '{"checks":[{"name":"claude-code","ok":true},{"name":"browser","status":"missing","remediation":"Install Chrome"}]}'; exit 0;;
esac
printf '%s\\n' "$@" > "${argvFile}"
echo "Project: ${tmp}/Documents/Craft Anything/bakery"
echo "[Study] Studying the original"
echo "[Build] Building with Claude Code"
echo "  · write_file"
echo "[Check 1] 72% alike — text 70% alike"
echo "[Check 2] 88% alike — layout close"
echo "Preview: http://127.0.0.1:5173/"
echo "Done. Your version is ready."
`, { mode: 0o755 });
  process.env.CRAFT_ANYTHING_BIN = bin;
});
afterAll(() => { delete process.env.CRAFT_ANYTHING_BIN; fs.rmSync(tmp, { recursive: true, force: true }); });

describe("Craft Anything adapter", () => {
  it("finds the CLI and reads its version and doctor checks", async () => {
    expect(craftBinary()).toBe(bin);
    const s = await craftStatus();
    expect(s).toMatchObject({ status: "available", version: "0.9.3", path: bin });
    expect(s.checks).toEqual([{ name: "claude-code", ok: true, detail: undefined }, { name: "browser", ok: false, detail: "Install Chrome" }]);
    expect((await craftStatus({ light: true })).checks).toBeUndefined();
  });

  it("reports not-installed (with install steps) when the CLI is missing", async () => {
    process.env.CRAFT_ANYTHING_BIN = path.join(tmp, "nope");
    try {
      const s = await craftStatus();
      expect(s.status).toBe("not-installed");
      expect(s.install.url).toMatch(/storytold\/craft-anything\/releases/);
    } finally { process.env.CRAFT_ANYTHING_BIN = bin; }
  });

  it("builds a safe argv: clean room by default, unattended, rounds capped at 6", () => {
    expect(craftArgs({ target: "https://example.com", request: "Recreate this website" })).toEqual(["--clean-room", "rebuild", "https://example.com", "Recreate this website", "--rounds", "2", "--unattended"]);
    expect(craftArgs({ target: "-", request: "A todo app", rounds: 40, mode: "deep", buildWith: "React + Vite" })).toEqual(["--deep", "rebuild", "-", "A todo app", "--rounds", "6", "--unattended", "--build-with", "React + Vite"]);
    expect(craftArgs({ target: tmp, request: "x", rounds: -3 })).toContain("0");
  });

  it("refuses unsafe or empty input", () => {
    expect(() => craftArgs({ target: "relative/path", request: "x" })).toThrow(/web address/);
    expect(() => craftArgs({ target: "javascript:alert(1)", request: "x" })).toThrow(/web address/);
    expect(() => craftArgs({ target: "/definitely/not/here", request: "x" })).toThrow(/Not found/);
    expect(() => craftArgs({ target: "https://e.com", request: "   " })).toThrow(/what to make/);
    expect(() => craftArgs({ target: "https://e.com", request: "x".repeat(4001) })).toThrow(/4,000/);
    expect(() => craftArgs({ target: "https://e.com", request: "x", buildWith: "$(rm -rf ~)" })).toThrow(/stack/);
    expect(() => craftArgs({ target: "https://e.com", request: "x", backend: "a;b" })).toThrow(/agent/);
  });

  it("turns its console lines into progress and check scores", () => {
    const prog = craftProgress(2);
    expect(prog("[Study] Studying the original")).toMatchObject({ phase: "study", completed: 0, total: 3 });
    expect(prog("[Check 2] 88% alike — layout close")).toEqual({ phase: "check", completed: 2, total: 3, message: "88% alike — layout close" });
    expect(prog("Done. ok")).toMatchObject({ phase: "ready", completed: 3 });
    expect(prog("  · write_file")).toBeUndefined();
    expect(craftChecks(["[Check 1] 72% alike — a", "noise", "[Check 2] could not compare"])).toEqual([{ round: 1, similarity: 72, note: "a" }, { round: 2, note: "could not compare" }]);
    expect(parseDoctor("not json")).toBeUndefined();
  });

  it("runs a rebuild as a job: argv passed through, output streamed, progress from the checks", async () => {
    const jobs = new JobManager({ dir: path.join(tmp, "jobs") });
    const meta = startCraftRebuild(jobs, { target: "https://example.com/", request: "Recreate this bakery site", rounds: 3 });
    expect(meta.kind).toBe("craft");
    expect(meta.label).toBe("Craft Anything · example.com/");
    await until(() => jobs.get(meta.id)!.meta.state !== "running");
    const j = jobs.get(meta.id)!;
    expect(j.meta.state).toBe("done");
    expect(fs.readFileSync(argvFile, "utf8").trim().split("\n")).toEqual(["--clean-room", "rebuild", "https://example.com/", "Recreate this bakery site", "--rounds", "3", "--unattended"]);
    const text = j.lines.map((l) => l.text);
    expect(text).toContain("Preview: http://127.0.0.1:5173/");
    expect(craftChecks(text).map((c) => c.similarity)).toEqual([72, 88]);
    expect(j.meta.progress).toMatchObject({ phase: "ready", completed: 4, total: 4 });
  });
});
