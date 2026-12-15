import { describe, expect, it } from "vitest";
import { clipMiddleText, domCodesFor, keySequence, makeNonce, parseMarked, stripAnsi, wrapCommand } from "./markers";
import { RECIPES, checkAssertion, reportJson, reportMarkdown, runRecipe, shq, type ExecOutcome, type RecipeHost } from "./recipes";
import { DISTROS, UNKERNEL_VERSION } from "./distros";
import * as pinned from "../../../scripts/unkernel-distros.mjs";

/** What a pty would print for a wrapped command: the echo of the typed line, then the command's output between the markers. */
const terminalFor = (typed: string, nonce: string, output: string, code: number) =>
  `\x1b[33mbase\x1b[0m ~ # ${typed.replace(/\n/g, "\r\n> ")}\r\n\x1eOFB:${nonce}\x1e\r\n${output.replace(/\n/g, "\r\n")}\x1eOFE:${nonce}:${code}\x1e\r\n\x1b[33mbase\x1b[0m ~ # \x1b[6n`;

describe("terminal command markers", () => {
  it("wraps a command so its status is the command's", () => {
    const w = wrapCommand("uname -a", "abc123");
    expect(w).toBe("printf '\\036OFB:%s\\036\\n' abc123; { uname -a\n}; printf '\\036OFE:%s:%d\\036\\n' abc123 \"$?\"\n");
    expect(() => wrapCommand("x", "a b")).toThrow();
    expect(makeNonce(() => 0.5)).toMatch(/^[a-z0-9]{12}$/);
  });

  it("finds the output and exit code between the markers, ignoring the echoed command line and colours", () => {
    const typed = wrapCommand("uname -a; false", "n1");
    const raw = terminalFor(typed, "n1", "Linux unkernel 7.3.8+ aarch64 Linux\n", 1);
    expect(parseMarked(raw, "n1")).toEqual({ state: "done", output: "Linux unkernel 7.3.8+ aarch64 Linux", exitCode: 1 });
  });

  it("is pending until the end marker arrives, with the output so far", () => {
    const typed = wrapCommand("sleep 5; echo hi", "n2");
    expect(parseMarked(`~ # ${typed}`, "n2")).toEqual({ state: "pending", started: false, output: "" });
    expect(parseMarked(`~ # ${typed}\r\n\x1eOFB:n2\x1e\r\npartial line\r\n`, "n2")).toEqual({ state: "pending", started: true, output: "partial line\n" });
  });

  it("never mistakes the echoed printf format, another command's markers, or a marker split across chunks for the end", () => {
    const typed = wrapCommand("echo 'OFE:n3:0'", "n3");
    const echoOnly = `~ # ${typed.replace(/\n/g, "\r\n")}`;
    expect(parseMarked(echoOnly, "n3").state).toBe("pending");
    const other = terminalFor(wrapCommand("true", "zz"), "zz", "", 0);
    expect(parseMarked(other, "n3").state).toBe("pending");
    const full = terminalFor(typed, "n3", "OFE:n3:0\n", 0);
    const cut = full.slice(0, full.lastIndexOf("\x1e") - 1);
    expect(parseMarked(cut, "n3").state).toBe("pending");
    expect(parseMarked(full, "n3")).toEqual({ state: "done", output: "OFE:n3:0", exitCode: 0 });
  });

  it("is not ended by a late end marker of an earlier command that timed out", () => {
    // run_command gave up waiting for "zz"; it finishes while "n5" runs, and its end marker lands inside n5's output
    const raw = `${wrapCommand("make", "n5")}\x1eOFB:n5\x1e\nbuilding\n\x1eOFE:zz:0\x1e\nstill building\n`;
    expect(parseMarked(raw, "n5")).toEqual({ state: "pending", started: true, output: "building\n\x1eOFE:zz:0\x1e\nstill building\n" });
    expect(parseMarked(`${raw}\x1eOFE:n5:2\x1e\n`, "n5")).toMatchObject({ state: "done", exitCode: 2 });
  });

  it("keeps multi-line output and multi-line commands", () => {
    const typed = wrapCommand("for i in 1 2 3; do\n  echo line $i\ndone", "n4");
    expect(typed).toContain("{ for i in 1 2 3; do\n  echo line $i\ndone\n}");
    const raw = terminalFor(typed, "n4", "line 1\nline 2\nline 3\n", 0);
    expect(parseMarked(raw, "n4")).toEqual({ state: "done", output: "line 1\nline 2\nline 3", exitCode: 0 });
  });

  it("strips terminal control sequences", () => {
    expect(stripAnsi("\x1b[1;34mbin\x1b[m  \x1b]0;title\x07ok\r\nnext\x1b[6n")).toBe("bin  ok\nnext");
  });

  it("maps key names to terminal bytes", () => {
    expect(keySequence("Enter")).toBe("\r");
    expect(keySequence("ctrl+c")).toBe("\x03");
    expect(keySequence("Control+D")).toBe("\x04");
    expect(keySequence("alt+x")).toBe("\x1bx");
    expect(keySequence("up")).toBe("\x1b[A");
    expect(keySequence("q")).toBe("q");
    expect(keySequence("hyper+q")).toBeNull();
    expect(keySequence("Q")).toBe("Q"); // a typed character keeps its case
    expect(domCodesFor("ctrl+c")).toEqual(["ControlLeft", "KeyC"]);
    expect(domCodesFor("Enter")).toEqual(["Enter"]);
    expect(domCodesFor("alt+shift+F4")).toEqual(["AltLeft", "ShiftLeft", "F4"]);
    expect(domCodesFor("7")).toEqual(["Digit7"]);
    expect(domCodesFor("/")).toEqual(["Slash"]);
    expect(domCodesFor("hyper+q")).toBeNull();
    expect(domCodesFor("é")).toBeNull();
  });

  it("clips long output in the middle", () => {
    const s = "a".repeat(5000) + "END";
    const c = clipMiddleText(s, 1000);
    expect(c.length).toBeLessThan(1100); expect(c.endsWith("END")).toBe(true); expect(c).toContain("characters cut");
  });
});

describe("recipe assertions", () => {
  const o = { stdout: "sum=10\n", stderr: "", exitCode: 0, ms: 12 };
  it("checks exit codes, output, regexes, stderr and time", () => {
    expect(checkAssertion({ kind: "exitCode", equals: 0 }, o).pass).toBe(true);
    expect(checkAssertion({ kind: "exitCode", equals: 1 }, o)).toMatchObject({ pass: false, detail: "exit code 0" });
    expect(checkAssertion({ kind: "stdoutIncludes", text: "sum=10" }, o).pass).toBe(true);
    expect(checkAssertion({ kind: "stdoutEquals", text: "sum=10" }, o).pass).toBe(true);
    expect(checkAssertion({ kind: "stdoutEquals", text: "sum=1" }, o).pass).toBe(false);
    expect(checkAssertion({ kind: "stdoutMatches", pattern: "^sum=\\d+$" }, o).pass).toBe(true);
    expect(checkAssertion({ kind: "stdoutMatches", pattern: "(" }, o)).toMatchObject({ pass: false });
    expect(checkAssertion({ kind: "stderrEmpty" }, { ...o, stderr: "warning\n" }).pass).toBe(false);
    expect(checkAssertion({ kind: "maxMs", ms: 10 }, o).pass).toBe(false);
    expect(checkAssertion({ kind: "httpStatus", equals: 200 }, { ...o, status: 200 }).pass).toBe(true);
    expect(checkAssertion({ kind: "exitCode", equals: 0 }, { ...o, exitCode: null }).detail).toMatch(/signal/);
  });
  it("quotes for the shell", () => { expect(shq("it's")).toBe(`'it'\\''s'`); });
});

/** A fake machine: answers commands from a table (the real one is exercised by e2e/computer-use.spec.ts). */
function fakeHost(answers: Record<string, Partial<ExecOutcome>>, o: Partial<RecipeHost> = {}): RecipeHost & { ran: string[] } {
  const ran: string[] = []; let t = 1_700_000_000_000;
  return {
    distro: "base", network: false, ran, now: () => (t += 5),
    async exec(cmd) { ran.push(cmd); const key = Object.keys(answers).find((k) => cmd.includes(k)); return { stdout: "", stderr: "", exitCode: 0, ms: 5, ...(key ? answers[key] : {}) }; },
    async fetch() { return { status: 200, body: "hello from the guest\n", ms: 3 }; },
    async connect() { return { reply: "HTTP/1.1 200 OK\r\nContent-Length: 20\r\n\r\nhello from the guest", ms: 3 }; },
    ...o,
  };
}

describe("recipe runner", () => {
  const byId = (id: string) => RECIPES.find((r) => r.id === id)!;

  it("passes when every assertion holds, and records each step's evidence", async () => {
    const host = fakeHost({ "awk '{ print": { stdout: "60\n" }, sha256sum: { stdout: "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad  -\n" }, "exit 3": { exitCode: 3 } });
    const r = await runRecipe(byId("cli-output"), host);
    expect(r.status).toBe("pass");
    expect(r.steps.map((s) => s.status)).toEqual(["pass", "pass", "pass"]);
    expect(r.steps[0]!.assertions.map((a) => a.label)).toEqual(["exit code is 0", 'output is exactly "60"', "output matches /^[0-9]+$/"]);
  });

  it("fails at the first failing step and says why", async () => {
    const host = fakeHost({ "awk '{ print": { stdout: "61\n" } });
    const r = await runRecipe(byId("cli-output"), host);
    expect(r.status).toBe("fail");
    expect(r.steps).toHaveLength(1);
    expect(r.steps[0]!.assertions.find((a) => !a.pass)).toMatchObject({ label: 'output is exactly "60"', detail: 'output "61\\n"' });
  });

  it("uses the parameters it is given", async () => {
    const host = fakeHost({ "echo hi": { stdout: "hi\n" } });
    const r = await runRecipe(byId("cli-output"), host, { command: "echo hi", expect: "hi", pattern: "^hi$" });
    expect(host.ran[0]).toBe("echo hi");
    expect(r.steps[0]!.status).toBe("pass");
  });

  it("turns a machine error into a failed step, not an exception", async () => {
    const host = fakeHost({}, { async exec() { throw new Error("kwtty: no user nobody"); } });
    const r = await runRecipe(byId("system-facts"), host);
    expect(r.status).toBe("fail");
    expect(r.steps[0]).toMatchObject({ status: "error", error: "kwtty: no user nobody" });
  });

  it("skips (never passes) a recipe the machine cannot run, with the reason", async () => {
    const r = await runRecipe(byId("package-install"), fakeHost({}));
    expect(r.status).toBe("skipped");
    expect(r.skippedReason).toMatch(/Alpine/);
    const r2 = await runRecipe(byId("package-install"), fakeHost({}, { distro: "alpine" }));
    expect(r2.skippedReason).toMatch(/network/);
  });

  it("skips the package check with apk's own error when the mirror is unreachable, and runs it when it answers", async () => {
    const blocked = fakeHost({ "apk update": { stdout: "WARNING: fetching https://dl-cdn.alpinelinux.org/alpine/v3.24/main: temporary error (try again later)\nrc=1\nhttps://dl-cdn.alpinelinux.org/alpine/v3.24/main\n" } }, { distro: "alpine", network: true });
    const r = await runRecipe(byId("package-install"), blocked);
    expect(r.status).toBe("skipped");
    expect(r.skippedReason).toMatch(/cannot reach dl-cdn\.alpinelinux\.org \(apk update: WARNING: fetching .*temporary error/);
    expect(blocked.ran.some((c) => c.startsWith("apk add"))).toBe(false);
    const open = fakeHost({ "apk update": { stdout: "OK: 26000 distinct packages available\nrc=0\n" }, "apk info": { stdout: "jq\n" }, "jq --version": { stdout: "jq-1.8.1\n" } }, { distro: "alpine", network: true });
    const ok = await runRecipe(byId("package-install"), open);
    expect(ok.status).toBe("pass");
    expect(open.ran.some((c) => c.startsWith("apk add --no-progress 'jq'"))).toBe(true);
  });

  it("the HTTP recipe's pkill pattern matches the server but never the shell that runs it", () => {
    const steps = byId("http-server").steps({ port: "8080", body: "x" });
    const pattern = new RegExp("[n]c -lk -p 8080"); // what pkill -f '[n]c -lk -p 8080' looks for in each command line
    for (const s of steps) if ("exec" in s) expect(pattern.test(s.exec), s.label).toBe(false); // pkill would kill its own sh -c
    expect(pattern.test("nc -lk -p 8080 -e /tmp/omni-www/handler.sh")).toBe(true); // the running server
  });

  it("checks the guest HTTP server through fetch and a raw connection", async () => {
    const host = fakeHost({ "echo ready": { stdout: "ready\n" }, "echo started": { stdout: "started\n" }, "echo stopped": { stdout: "stopped\n" } });
    const r = await runRecipe(byId("http-server"), host);
    expect(r.steps.map((s) => `${s.status} ${s.label}`)).toEqual(["pass Write the page and the handler", "pass Start the server on 127.0.0.1:8080", 'pass vm.fetch("http://localhost:8080/")', "pass vm.connect(8080): raw HTTP/1.1", "pass Stop the server"]);
    expect(r.status).toBe("pass");
  });

  it("reports benchmark rates and exports Markdown and JSON", async () => {
    const host = fakeHost({ "dd if=/dev/zero": { stdout: "20000+0 records in\n20000+0 records out\n", ms: 500 }, "/bin/true": { stdout: "50\n", ms: 1000 } });
    const r = await runRecipe(byId("syscall-bench"), host);
    expect(r.status).toBe("pass");
    expect(r.metrics).toEqual({ "read+write syscalls/s": "80,000", "fork+exec per second": "50.0" });
    const md = reportMarkdown([r], { machine: "unkernel test" });
    expect(md).toContain("Result: **PASS** · 1 passed, 0 failed, 0 skipped");
    expect(md).toContain("### PASS · dd: 20000 one-byte reads and writes");
    expect(md).toContain("- [x] exit code is 0");
    const json = JSON.parse(reportJson([r]));
    expect(json.kind).toBe("omniforge.computer-use.report");
    expect(json.reports[0].metrics["fork+exec per second"]).toBe("50.0");
  });
});

describe("pinned release", () => {
  it("matches the build-time download's pins", () => {
    expect(UNKERNEL_VERSION).toBe(pinned.UNKERNEL_VERSION);
    for (const id of ["alpine", "debian"] as const) expect({ size: DISTROS[id].size, sha256: DISTROS[id].sha256 }).toEqual({ size: pinned.DISTROS[id].size, sha256: pinned.DISTROS[id].sha256 });
  });
});
