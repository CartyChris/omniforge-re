import { beforeEach, describe, expect, it, vi } from "vitest";

/** A stand-in for the emulator: it starts when told to, and answers marked commands the way the guest shell does. */
class FakeV86 {
  static all: FakeV86[] = [];
  listeners: Record<string, ((x: never) => void)[]> = {}; sent = ""; destroyed = 0; files: string[] = [];
  constructor() { FakeV86.all.push(this); }
  add_listener(ev: string, f: (x: never) => void) { (this.listeners[ev] ??= []).push(f); }
  emit(ev: string, x?: unknown) { for (const f of this.listeners[ev] ?? []) f(x as never); }
  print(s: string) { for (const b of new TextEncoder().encode(s)) this.emit("serial0-output-byte", b); }
  serial0_send(s: string) {
    this.sent += s;
    const id = /__OF_BEGIN_(\w+)/.exec(s)?.[1]; if (id) this.print(`\r\n__OF_BEGIN_${id}\r\nok é\r\n__OF_END_${id}:0\r\n`);
  }
  async create_file(p: string) { this.files.push(p); }
  async destroy() { this.destroyed++; }
}
vi.mock("v86", () => ({ V86: FakeV86 }));
vi.mock("v86/build/v86.wasm?url", () => ({ default: "v86.wasm" }));
vi.mock("idb-keyval", () => ({ get: async () => undefined, set: async () => {}, del: async () => {} }));

const linux = await import("./linux");
const vm = async (n: number) => { await vi.waitFor(() => expect(FakeV86.all).toHaveLength(n)); return FakeV86.all[n - 1]!; };
async function bootFully(n: number) { const p = linux.boot(null); const v = await vm(n); v.emit("emulator-started"); v.print("\r\n/root% "); await p; return v; }

describe("Linux sandbox runtime", () => {
  beforeEach(async () => { await linux.shutdown(); FakeV86.all = []; });

  it("stops during boot without an error, and boots again straight away", async () => {
    const first = linux.boot(null); const v1 = await vm(1);
    await linux.shutdown();
    expect(linux.useLinux.getState().status).toBe("off");
    const v2 = await bootFully(2);
    await first;
    expect(linux.useLinux.getState()).toMatchObject({ status: "ready", error: undefined });
    // v86 can only be destroyed once it runs: the cancelled machine is ended when its files arrive, and the new one is left alone
    expect(v1.destroyed).toBe(0); v1.emit("emulator-started"); expect(v1.destroyed).toBe(1);
    expect(v2.destroyed).toBe(0);
  });
  it("runs commands after 400 KB of output, and carries non-ASCII text both ways", async () => {
    const v = await bootFully(1);
    v.print("x".repeat(450_000)); await vi.waitFor(() => expect(linux.getTranscript()).toHaveLength(400_000));
    expect(await linux.run("ls 'é'", 2000)).toEqual({ output: "ok é", code: 0 });
    expect(v.sent).toContain("ls '\xc3\xa9'");
  });
  it("tells a waiting command that the machine was powered off instead of letting it time out", async () => {
    const v = await bootFully(1); v.serial0_send = () => {};
    const r = expect(linux.run("sleep 100")).rejects.toThrow(/powered off/);
    await linux.shutdown(); await r;
  });
});
