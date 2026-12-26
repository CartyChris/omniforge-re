/**
 * Testing recipes for the Computer use machine: ready-made checks that run deterministically, without AI, against the
 * Linux guest, each with assertions and a pass / fail / skipped report that can be exported as Markdown or JSON.
 *
 * Pure: a recipe talks to the machine only through a `RecipeHost` (exec, an HTTP request to a guest server, a raw TCP
 * connection to one), so the runner and the assertions are unit-tested with a fake host and run for real in the browser.
 */

export type DistroName = "base" | "alpine" | "debian";

export interface ExecOutcome { stdout: string; stderr: string; exitCode: number | null; ms: number }
export interface RecipeHost {
  distro: DistroName;
  /** the guest has a network (a Wisp relay) */
  network: boolean;
  exec(command: string, o?: { user?: string; input?: string; timeoutMs?: number }): Promise<ExecOutcome>;
  /** HTTP/1.1 to a server on the guest's loopback (unkernel's vm.fetch) */
  fetch(url: string): Promise<{ status: number; body: string; ms: number }>;
  /** a raw TCP connection to the guest's loopback (unkernel's vm.connect): send `data`, read until the server closes */
  connect(port: number, data: string): Promise<{ reply: string; ms: number }>;
  now(): number;
}

export type Assertion =
  | { kind: "exitCode"; equals: number }
  | { kind: "stdoutIncludes"; text: string }
  | { kind: "stdoutEquals"; text: string }
  | { kind: "stdoutMatches"; pattern: string }
  | { kind: "stderrEmpty" }
  | { kind: "maxMs"; ms: number }
  | { kind: "httpStatus"; equals: number }
  | { kind: "bodyIncludes"; text: string };

export interface AssertionResult { label: string; pass: boolean; detail?: string }

/** What one step produced, in one shape whatever it did (exec, fetch or connect). */
export interface StepOutcome { stdout: string; stderr: string; exitCode: number | null; ms: number; status?: number }

export function describeAssertion(a: Assertion): string {
  switch (a.kind) {
    case "exitCode": return `exit code is ${a.equals}`;
    case "stdoutIncludes": return `output contains ${JSON.stringify(a.text)}`;
    case "stdoutEquals": return `output is exactly ${JSON.stringify(a.text)}`;
    case "stdoutMatches": return `output matches /${a.pattern}/`;
    case "stderrEmpty": return "nothing on stderr";
    case "maxMs": return `finishes within ${a.ms} ms`;
    case "httpStatus": return `HTTP status is ${a.equals}`;
    case "bodyIncludes": return `response body contains ${JSON.stringify(a.text)}`;
  }
}

const show = (s: string, n = 120) => JSON.stringify(s.length > n ? `${s.slice(0, n)}…` : s);

/** Check one assertion against a step's outcome. */
export function checkAssertion(a: Assertion, o: StepOutcome): AssertionResult {
  const label = describeAssertion(a);
  const out = o.stdout.replace(/\r\n/g, "\n");
  switch (a.kind) {
    case "exitCode": return { label, pass: o.exitCode === a.equals, detail: `exit code ${o.exitCode ?? "none (killed by a signal)"}` };
    case "stdoutIncludes": return { label, pass: out.includes(a.text), detail: `output ${show(out)}` };
    case "stdoutEquals": return { label, pass: out.replace(/\n$/, "") === a.text, detail: `output ${show(out)}` };
    case "stdoutMatches": {
      let re: RegExp; try { re = new RegExp(a.pattern, "m"); } catch (e) { return { label, pass: false, detail: `bad pattern: ${(e as Error).message}` }; }
      return { label, pass: re.test(out), detail: `output ${show(out)}` };
    }
    case "stderrEmpty": return { label, pass: o.stderr.trim() === "", detail: o.stderr.trim() ? `stderr ${show(o.stderr)}` : undefined };
    case "maxMs": return { label, pass: o.ms <= a.ms, detail: `took ${Math.round(o.ms)} ms` };
    case "httpStatus": return { label, pass: o.status === a.equals, detail: `status ${o.status ?? "none"}` };
    case "bodyIncludes": return { label, pass: out.includes(a.text), detail: `body ${show(out)}` };
  }
}

export type RecipeStep =
  | { label: string; exec: string; user?: string; input?: string; timeoutMs?: number; expect: Assertion[]; /** keep going after this step fails */ soft?: boolean }
  | { label: string; fetch: string; expect: Assertion[]; soft?: boolean }
  | { label: string; connect: { port: number; send: string }; expect: Assertion[]; soft?: boolean };

export interface RecipeParam { id: string; label: string; default: string; multiline?: boolean; hint?: string }

export interface Recipe {
  id: string;
  title: string;
  summary: string;
  params: RecipeParam[];
  /** null: runs; a string: why it cannot run on this machine (reported as skipped, never as a pass) */
  needs?: (host: Pick<RecipeHost, "distro" | "network">) => string | null;
  steps: (p: Record<string, string>) => RecipeStep[];
  /**
   * Run before the steps when what the recipe needs can only be learnt from the machine (e.g. whether a package mirror
   * answers). `skip` turns its outcome into a reason to skip (reported as skipped, with the evidence), or null to go on.
   */
  preflight?: { exec: string; user?: string; timeoutMs?: number; skip: (o: ExecOutcome) => string | null };
  /** derived numbers for the report (e.g. a benchmark's rate), from the step outcomes */
  metrics?: (p: Record<string, string>, outcomes: StepOutcome[]) => Record<string, string>;
}

/** Quote a value for a POSIX shell. */
export const shq = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`;

export const RECIPES: Recipe[] = [
  {
    id: "shell-script",
    title: "Smoke-test a shell script",
    summary: "Writes the script into the guest, checks its syntax with sh -n, runs it, and asserts the exit code and output.",
    params: [
      { id: "script", label: "Script", multiline: true, default: '#!/bin/sh\nset -eu\nsum=0\nfor n in 1 2 3 4; do sum=$((sum + n)); done\necho "sum=$sum"\n' },
      { id: "expect", label: "Output must contain", default: "sum=10" },
    ],
    steps: (p) => [
      { label: "Write the script to /tmp/omni-smoke.sh", exec: "cat > /tmp/omni-smoke.sh && chmod +x /tmp/omni-smoke.sh && wc -c < /tmp/omni-smoke.sh", input: p.script ?? "", expect: [{ kind: "exitCode", equals: 0 }] },
      { label: "Syntax check (sh -n)", exec: "sh -n /tmp/omni-smoke.sh", expect: [{ kind: "exitCode", equals: 0 }, { kind: "stderrEmpty" }] },
      { label: "Run it", exec: "/tmp/omni-smoke.sh", timeoutMs: 60_000, expect: [{ kind: "exitCode", equals: 0 }, { kind: "stdoutIncludes", text: p.expect ?? "" }] },
    ],
  },
  {
    id: "package-install",
    title: "Check a package installs (apk add …)",
    summary: "On Alpine with a network: installs the package with apk as root, then runs its check command. Without a network or on another system it is skipped, not passed.",
    params: [
      { id: "pkg", label: "Package", default: "jq" },
      { id: "check", label: "Check command", default: "jq --version" },
      { id: "expect", label: "Check output must contain", default: "jq-" },
    ],
    needs: (h) => (h.distro !== "alpine" ? "needs the Alpine system (apk); boot Alpine to run it" : !h.network ? "needs a network: apk downloads from Alpine's mirrors, which a browser can reach only through a Wisp relay (set one under Boot options)" : null),
    preflight: {
      exec: "apk update 2>&1; echo \"rc=$?\"; grep -m1 '^http' /etc/apk/repositories", user: "root", timeoutMs: 120_000,
      skip: (o) => {
        if (/^rc=0$/m.test(o.stdout)) return null;
        const mirror = /^https?:\/\/([^/\s]+)/m.exec(o.stdout)?.[1] ?? "Alpine's package mirror";
        const err = o.stdout.split("\n").find((l) => /ERROR|WARNING|error|unable|temporary/i.test(l))?.trim();
        return `the guest cannot reach ${mirror} (apk update: ${err ?? (o.exitCode === null ? "timed out" : "failed")}); apk add needs that mirror, so this is not checked here. It runs where the relay's network reaches the mirror.`;
      },
    },
    steps: (p) => [
      { label: `apk add ${p.pkg}`, exec: `apk add --no-progress ${shq(p.pkg ?? "")}`, user: "root", timeoutMs: 300_000, expect: [{ kind: "exitCode", equals: 0 }] },
      { label: "Package is registered", exec: `apk info -e ${shq(p.pkg ?? "")}`, expect: [{ kind: "exitCode", equals: 0 }, { kind: "stdoutIncludes", text: p.pkg ?? "" }] },
      { label: `Run: ${p.check}`, exec: p.check ?? "true", timeoutMs: 60_000, expect: [{ kind: "exitCode", equals: 0 }, { kind: "stdoutIncludes", text: p.expect ?? "" }] },
    ],
  },
  {
    id: "cli-output",
    title: "Run a CLI and assert output",
    summary: "Runs a command line and checks its exit code and output against an exact value or a regular expression, plus a known SHA-256.",
    params: [
      { id: "command", label: "Command", default: "printf '3 4 5\\n' | awk '{ print $1 * $2 * $3 }'" },
      { id: "expect", label: "Output must be exactly", default: "60" },
      { id: "pattern", label: "…and match (regex)", default: "^[0-9]+$" },
    ],
    steps: (p) => [
      { label: `Run: ${p.command}`, exec: p.command ?? "true", timeoutMs: 60_000, expect: [{ kind: "exitCode", equals: 0 }, { kind: "stdoutEquals", text: p.expect ?? "" }, { kind: "stdoutMatches", pattern: p.pattern || ".*" }] },
      { label: "sha256sum of a known string", exec: "printf 'abc' | sha256sum", expect: [{ kind: "exitCode", equals: 0 }, { kind: "stdoutIncludes", text: "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad" }] },
      { label: "A failing command reports its exit code", exec: "sh -c 'exit 3'", expect: [{ kind: "exitCode", equals: 3 }] },
    ],
  },
  {
    id: "http-server",
    title: "HTTP server inside the guest + vm.fetch / vm.connect",
    summary: "Starts a tiny HTTP server (busybox nc -lk -e) on the guest's loopback, requests it from the page with unkernel's vm.fetch() over vsock, and speaks raw HTTP over vm.connect().",
    params: [
      { id: "port", label: "Port", default: "8080" },
      { id: "body", label: "Body to serve", default: "hello from the guest" },
    ],
    steps: (p) => {
      const port = Number(p.port) || 8080;
      return [
        { label: "Write the page and the handler", exec: [
          "mkdir -p /tmp/omni-www", `printf '%s\\n' ${shq(p.body ?? "")} > /tmp/omni-www/index.html`,
          "cat > /tmp/omni-www/handler.sh <<'EOF'\n#!/bin/sh\nread -r line\nwhile IFS= read -r h; do h=$(printf %s \"$h\" | tr -d '\\r'); [ -z \"$h\" ] && break; done\nbody=$(cat /tmp/omni-www/index.html)\nprintf 'HTTP/1.1 200 OK\\r\\nContent-Type: text/plain\\r\\nContent-Length: %s\\r\\nConnection: close\\r\\n\\r\\n%s' \"$(printf %s \"$body\" | wc -c)\" \"$body\"\nEOF",
          "chmod +x /tmp/omni-www/handler.sh", "echo ready"].join("\n"), expect: [{ kind: "exitCode", equals: 0 }, { kind: "stdoutIncludes", text: "ready" }] },
        // "${port}" is quoted when starting nc so that this shell's own command line does not match the pkill pattern
        { label: `Start the server on 127.0.0.1:${port}`, exec: `pkill -f '[n]c -lk -p ${port}' 2>/dev/null; (nc -lk -p "${port}" -e /tmp/omni-www/handler.sh </dev/null >/dev/null 2>&1 &); sleep 0.5; echo started`, expect: [{ kind: "exitCode", equals: 0 }] },
        { label: `vm.fetch("http://localhost:${port}/")`, fetch: `http://localhost:${port}/`, expect: [{ kind: "httpStatus", equals: 200 }, { kind: "bodyIncludes", text: p.body ?? "" }] },
        { label: `vm.connect(${port}): raw HTTP/1.1`, connect: { port, send: "GET / HTTP/1.1\r\nHost: guest\r\nConnection: close\r\n\r\n" }, expect: [{ kind: "stdoutMatches", pattern: "^HTTP/1\\.1 200 OK" }, { kind: "stdoutIncludes", text: p.body ?? "" }] },
        { label: "Stop the server", exec: `pkill -f '[n]c -lk -p ${port}'; echo stopped`, expect: [{ kind: "stdoutIncludes", text: "stopped" }], soft: true },
      ];
    },
  },
  {
    id: "syscall-bench",
    title: "Benchmark syscalls",
    summary: "Copies N single bytes with dd (one read and one write system call per byte) and a fork/exec loop, timed from the page; reports calls per second.",
    params: [
      { id: "bytes", label: "Bytes (2 syscalls each)", default: "20000" },
      { id: "forks", label: "fork + exec loop iterations", default: "50" },
      { id: "budgetMs", label: "Each part must finish within (ms)", default: "60000" },
    ],
    steps: (p) => {
      const n = Math.max(1, Math.min(5_000_000, Math.floor(Number(p.bytes) || 20000)));
      const f = Math.max(1, Math.min(10_000, Math.floor(Number(p.forks) || 50)));
      const budget = Math.max(1, Number(p.budgetMs) || 60000);
      return [
        { label: `dd: ${n} one-byte reads and writes`, exec: `dd if=/dev/zero of=/dev/null bs=1 count=${n} 2>&1`, timeoutMs: budget + 30_000, expect: [{ kind: "exitCode", equals: 0 }, { kind: "stdoutIncludes", text: `${n}+0 records out` }, { kind: "maxMs", ms: budget }] },
        { label: `${f} × fork + exec of /bin/true`, exec: `i=0; while [ $i -lt ${f} ]; do /bin/true; i=$((i+1)); done; echo $i`, timeoutMs: budget + 30_000, expect: [{ kind: "exitCode", equals: 0 }, { kind: "stdoutEquals", text: String(f) }, { kind: "maxMs", ms: budget }] },
      ];
    },
    metrics: (p, o) => {
      const n = Math.max(1, Math.floor(Number(p.bytes) || 20000)); const f = Math.max(1, Math.floor(Number(p.forks) || 50));
      const out: Record<string, string> = {};
      if (o[0] && o[0].ms > 0) out["read+write syscalls/s"] = Math.round((2 * n) / (o[0].ms / 1000)).toLocaleString("en");
      if (o[1] && o[1].ms > 0) out["fork+exec per second"] = (f / (o[1].ms / 1000)).toFixed(1);
      return out;
    },
  },
  {
    id: "system-facts",
    title: "Kernel and system facts",
    summary: "Checks that the machine is the real Linux kernel on aarch64 user space, with /proc, a writable /tmp and working pipes.",
    params: [],
    steps: () => [
      { label: "uname -s -m", exec: "uname -s -m", expect: [{ kind: "exitCode", equals: 0 }, { kind: "stdoutMatches", pattern: "^Linux aarch64$" }] },
      { label: "/proc/version", exec: "cat /proc/version", expect: [{ kind: "stdoutMatches", pattern: "^Linux version \\d+\\.\\d+" }] },
      { label: "Write and read /tmp", exec: "echo omni > /tmp/omni-facts && cat /tmp/omni-facts && rm /tmp/omni-facts", expect: [{ kind: "stdoutEquals", text: "omni" }] },
      { label: "Pipes and coreutils", exec: "seq 1 100 | awk '{s+=$1} END {print s}'", expect: [{ kind: "stdoutEquals", text: "5050" }] },
    ],
  },
];

export type StepStatus = "pass" | "fail" | "error";
export interface StepReport { label: string; command: string; status: StepStatus; ms: number; exitCode: number | null; httpStatus?: number; stdout: string; stderr: string; assertions: AssertionResult[]; error?: string }
export interface RecipeReport {
  recipe: string; title: string; distro: DistroName; params: Record<string, string>;
  startedAt: string; ms: number; status: "pass" | "fail" | "skipped"; skippedReason?: string;
  steps: StepReport[]; metrics: Record<string, string>;
}

const cap = (s: string, n = 8000) => (s.length > n ? `${s.slice(0, n)}\n… [${s.length - n} more characters]` : s);
const commandOf = (s: RecipeStep) => ("exec" in s ? s.exec : "fetch" in s ? `vm.fetch(${JSON.stringify(s.fetch)})` : `vm.connect(${s.connect.port}) ← ${JSON.stringify(s.connect.send)}`);

/** Run a recipe against a host. Never throws for a guest failure: it becomes a failed step in the report. */
export async function runRecipe(r: Recipe, host: RecipeHost, params: Record<string, string> = {}, o: { signal?: AbortSignal; onStep?: (s: StepReport, i: number) => void } = {}): Promise<RecipeReport> {
  const p = Object.fromEntries(r.params.map((x) => [x.id, params[x.id] ?? x.default]));
  const t0 = host.now();
  const base = { recipe: r.id, title: r.title, distro: host.distro, params: p, startedAt: new Date(t0).toISOString() };
  const why = r.needs?.(host) ?? null;
  if (why) return { ...base, ms: 0, status: "skipped", skippedReason: why, steps: [], metrics: {} };
  if (r.preflight) {
    const pre = await host.exec(r.preflight.exec, { user: r.preflight.user, timeoutMs: r.preflight.timeoutMs }).catch((e: Error) => { if (e.name === "AbortError") throw e; return ({ stdout: "", stderr: e.message, exitCode: null, ms: 0 }); });
    const skip = r.preflight.skip(pre);
    if (skip) return { ...base, ms: Math.round(host.now() - t0), status: "skipped", skippedReason: skip, steps: [], metrics: {} };
  }
  const steps: StepReport[] = []; const outcomes: StepOutcome[] = [];
  let failed = false;
  for (const [i, s] of r.steps(p).entries()) {
    if (o.signal?.aborted) throw new DOMException("Aborted", "AbortError");
    let outcome: StepOutcome; let error: string | undefined;
    try {
      if ("exec" in s) { const x = await host.exec(s.exec, { user: s.user, input: s.input, timeoutMs: s.timeoutMs }); outcome = x; }
      else if ("fetch" in s) { const x = await host.fetch(s.fetch); outcome = { stdout: x.body, stderr: "", exitCode: null, ms: x.ms, status: x.status }; }
      else { const x = await host.connect(s.connect.port, s.connect.send); outcome = { stdout: x.reply, stderr: "", exitCode: null, ms: x.ms }; }
    } catch (e) {
      if ((e as Error).name === "AbortError") throw e;
      error = (e as Error).message; outcome = { stdout: "", stderr: "", exitCode: null, ms: 0 };
    }
    outcomes.push(outcome);
    const assertions = error ? [{ label: "the step ran", pass: false, detail: error }] : s.expect.map((a) => checkAssertion(a, outcome));
    const status: StepStatus = error ? "error" : assertions.every((a) => a.pass) ? "pass" : "fail";
    const rep: StepReport = { label: s.label, command: commandOf(s), status, ms: Math.round(outcome.ms), exitCode: outcome.exitCode, httpStatus: outcome.status, stdout: cap(outcome.stdout), stderr: cap(outcome.stderr), assertions, error };
    steps.push(rep); o.onStep?.(rep, i);
    if (status !== "pass" && !s.soft) { failed = true; break; }
  }
  const metrics = !failed && r.metrics ? r.metrics(p, outcomes) : {};
  return { ...base, ms: Math.round(host.now() - t0), status: failed ? "fail" : "pass", steps, metrics };
}

const fence = (s: string) => { const t = s.replace(/\n$/, ""); const ticks = /`{3,}/.test(t) ? "````" : "```"; return `${ticks}\n${t}\n${ticks}`; };

/** A readable report: what ran, each assertion with its evidence, the verdict. */
export function reportMarkdown(reports: RecipeReport[], o: { machine?: string } = {}): string {
  const lines: string[] = ["# Computer use: test report", ""];
  if (o.machine) lines.push(`Machine: ${o.machine}`, "");
  const tally = { pass: 0, fail: 0, skipped: 0 }; for (const r of reports) tally[r.status]++;
  lines.push(`Result: **${tally.fail ? "FAIL" : tally.pass ? "PASS" : "SKIPPED"}** · ${tally.pass} passed, ${tally.fail} failed, ${tally.skipped} skipped`, "");
  for (const r of reports) {
    lines.push(`## ${r.status === "pass" ? "PASS" : r.status === "fail" ? "FAIL" : "SKIPPED"} · ${r.title}`, "", `System: ${r.distro} · started ${r.startedAt} · ${r.ms} ms`);
    const params = Object.entries(r.params); if (params.length) lines.push("", ...params.map(([k, v]) => `- ${k}: ${v.includes("\n") ? `\n\n${fence(v)}\n` : `\`${v}\``}`));
    if (r.skippedReason) lines.push("", `Skipped: ${r.skippedReason}`);
    for (const s of r.steps) {
      lines.push("", `### ${s.status.toUpperCase()} · ${s.label} (${s.ms} ms)`, "", fence(s.command));
      for (const a of s.assertions) lines.push(`- [${a.pass ? "x" : " "}] ${a.label}${a.detail ? ` (${a.detail})` : ""}`);
      if (s.stdout.trim()) lines.push("", "Output:", "", fence(s.stdout));
      if (s.stderr.trim()) lines.push("", "Errors:", "", fence(s.stderr));
    }
    const m = Object.entries(r.metrics); if (m.length) lines.push("", "Metrics:", "", ...m.map(([k, v]) => `- ${k}: ${v}`));
    lines.push("");
  }
  return lines.join("\n");
}

export function reportJson(reports: RecipeReport[], o: { machine?: string } = {}): string {
  return JSON.stringify({ kind: "omniforge.computer-use.report", version: 1, machine: o.machine, reports }, null, 2);
}
