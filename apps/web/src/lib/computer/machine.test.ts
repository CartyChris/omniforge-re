import { beforeEach, describe, expect, it, vi } from "vitest";

const sdk = vi.hoisted(() => ({ createKernel: null as unknown as () => Promise<unknown> }));
vi.mock("unkernel", () => ({ checkSupport: async () => ({ ok: true, problems: [], jspi: true, memory64: true }), createKernel: () => sdk.createKernel() }));
vi.mock("@xterm/xterm", () => ({ Terminal: class { loadAddon() {} onData() {} onResize() {} write() {} dispose() {} } }));
vi.mock("@xterm/addon-fit", () => ({ FitAddon: class { fit() {} } }));
vi.mock("idb-keyval", () => ({ get: async () => undefined, set: async () => {}, del: async () => {} }));
vi.mock("../store", () => ({ useApp: { getState: () => ({ bridge: null }) } }));

const { TermSession, boot, cancelBoot, machine, runInTerminal, useComputer } = await import("./machine");

const kernel = (exec: () => Promise<unknown>) => ({ memoryMiB: 512, cmdline: "", onOutput: () => {}, exited: new Promise(() => {}), exec, stop: vi.fn(async () => {}) });

describe("boot", () => {
  beforeEach(() => useComputer.setState({ status: "off", error: null }));
  it("stops the kernel when the shell never answers, so a retry does not share its disk", async () => {
    const k = kernel(async () => { throw new Error("no answer"); });
    sdk.createKernel = async () => k;
    await expect(boot()).rejects.toThrow("no answer");
    expect(k.stop).toHaveBeenCalledTimes(1);
    expect(machine()).toBeNull();
    expect(useComputer.getState()).toMatchObject({ status: "error", error: "no answer", booted: null, canCancel: false });
  });
  it("can be cancelled: a kernel that comes up late is stopped and the machine is off, not failed", async () => {
    const k = kernel(async () => ({}));
    let up!: (k: unknown) => void; let asked!: () => void; const started = new Promise<void>((r) => { asked = r; });
    sdk.createKernel = () => { asked(); return new Promise((r) => { up = r; }); };
    const b = boot(); await started;
    expect(useComputer.getState().canCancel).toBe(true);
    cancelBoot(); up(k); await b;
    expect(k.stop).toHaveBeenCalledTimes(1);
    expect(useComputer.getState()).toMatchObject({ status: "off", error: null, canCancel: false });
  });
});

describe("runInTerminal", () => {
  const setup = () => {
    const typed: string[] = [];
    const sess = new TermSession("t", "T", "pty", { write: async (d: string) => { typed.push(d); }, resize: () => {} } as never);
    useComputer.setState({ sessions: [{ id: "t", title: "T", kind: "pty", alive: true }] });
    const nonce = () => /OFB:%s\\036\\n' (\w+)/.exec(typed.filter((x) => x.includes("OFB")).at(-1)!)![1]!;
    const print = (s: string) => sess.feed(new TextEncoder().encode(s));
    return { typed, sess, nonce, print };
  };
  it("Stop interrupts the command it started (Ctrl+C), not only the wait", async () => {
    const { typed, sess } = setup(); const c = new AbortController();
    const r = runInTerminal(sess, "sleep 999", { signal: c.signal }); c.abort();
    await expect(r).rejects.toMatchObject({ name: "AbortError" });
    expect(typed.at(-1)).toBe("\x03");
  });
  it("does not type a command into a program that is still running, until it ends or Ctrl+C", async () => {
    const { typed, sess, nonce, print } = setup();
    expect(await runInTerminal(sess, "cat", { timeoutMs: 5 })).toMatchObject({ exitCode: null, timedOut: true });
    const before = typed.length;
    await expect(runInTerminal(sess, "echo hi", { timeoutMs: 5 })).rejects.toThrow(/still running/);
    expect(typed.length).toBe(before);
    print(`\x1eOFE:${nonce()}:0\x1e\r\n`); // it ended by itself
    const next = runInTerminal(sess, "echo hi", { timeoutMs: 2000 });
    print(`\x1eOFB:${nonce()}\x1e\r\nhi\r\n\x1eOFE:${nonce()}:0\x1e\r\n`);
    expect(await next).toMatchObject({ output: "hi", exitCode: 0 });
    await runInTerminal(sess, "cat", { timeoutMs: 5 }); sess.send("\x03");
    expect(await runInTerminal(sess, "cat", { timeoutMs: 5 })).toMatchObject({ timedOut: true });
  });
});
