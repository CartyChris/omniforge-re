import { beforeEach, describe, expect, it, vi } from "vitest";

const kv = new Map<string, unknown>(); let failOn: string | null = null;
vi.mock("./storage", () => ({ db: {
  get: async (k: string) => { await Promise.resolve(); return kv.get(k); },
  set: async (k: string, v: unknown) => { await Promise.resolve(); if (k === failOn) throw new Error(`write of ${k} failed`); kv.set(k, v); },
  del: async (k: string) => { kv.delete(k); },
} }));
vi.mock("./bridge", () => ({ isTauri: () => false }));
vi.mock("./audit", () => ({ audit: async () => undefined }));
const fresh = async () => { vi.resetModules(); return (await import("./vault")).vault; };

beforeEach(() => { kv.clear(); failOn = null; });

describe("credential vault", () => {
  it("keeps every key when several are saved at once, and after a reload", async () => {
    const v = await fresh();
    await Promise.all([v.set("a", "1"), v.set("b", "2"), v.set("c", "3")]);
    expect((await (await fresh()).names()).sort()).toEqual(["a", "b", "c"]);
  });
  it("a removed key is gone after a reload", async () => {
    const v = await fresh(); await v.set("a", "1"); await v.set("b", "2"); await v.del("a");
    const w = await fresh(); expect(await w.get("a")).toBeUndefined(); expect(await w.get("b")).toBe("2");
  });
  it("a wrong passphrase or damaged data never replaces the stored vault", async () => {
    const v = await fresh(); await v.set("a", "1"); await v.enablePassphrase("correct horse"); const before = kv.get("vault:data");
    const w = await fresh();
    await expect(w.unlock("wrong horse")).rejects.toThrow(/wrong passphrase/); await expect(w.set("b", "2")).rejects.toThrow(/locked/);
    expect(kv.get("vault:data")).toBe(before);
    await w.unlock("correct horse"); expect(await w.get("a")).toBe("1");
  });
  it("switching to a passphrase cut off half-way still opens with that passphrase", async () => {
    const v = await fresh(); await v.set("a", "1"); failOn = "vault:meta";
    await v.enablePassphrase("correct horse").catch(() => undefined); failOn = null;
    const w = await fresh(); if (await w.locked()) await w.unlock("correct horse");
    expect(await w.get("a")).toBe("1");
  });
});
