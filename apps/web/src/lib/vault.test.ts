import { beforeEach, describe, expect, it, vi } from "vitest";

const kv = new Map<string, unknown>(); let failOn: string | null = null;
vi.mock("./storage", () => ({ db: {
  get: async (k: string) => { await Promise.resolve(); return kv.get(k); },
  set: async (k: string, v: unknown) => { await Promise.resolve(); if (k === failOn) throw new Error(`write of ${k} failed`); kv.set(k, v); },
  del: async (k: string) => { kv.delete(k); },
  persistent: () => true,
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
  it("switching to a passphrase cut off at any write still opens", async () => {
    for (const key of ["vault:data", "vault:meta"]) {
      kv.clear(); const v = await fresh(); await v.set("a", "1"); failOn = key;
      await v.enablePassphrase("correct horse").catch(() => undefined); failOn = null;
      const w = await fresh(); if (await w.locked()) await w.unlock("correct horse");
      expect(await w.get("a")).toBe("1");
    }
  });
  it("two open tabs do not drop each other's keys", async () => {
    const one = await fresh(); await one.set("a", "1"); const two = await fresh(); await two.get("a");
    await one.set("b", "2"); await two.set("c", "3"); await one.del("a");
    expect((await (await fresh()).names()).sort()).toEqual(["b", "c"]);
  });
});

/** Vaults exactly as release 1.9.1 stored them: only iv and ct in "vault:data", the mode and salt in "vault:meta". */
describe("a vault saved by an earlier release", () => {
  const b64 = (u: Uint8Array) => Buffer.from(u).toString("base64");
  const seal = async (key: CryptoKey, data: Record<string, string>) => { const iv = crypto.getRandomValues(new Uint8Array(12)); return { iv: b64(iv), ct: b64(new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv }, key, new TextEncoder().encode(JSON.stringify(data))))) }; };
  const old = { "provider:x": "sk-old", "token:github": "ghp-old" };

  it("device mode: opens untouched, and a save keeps the old keys", async () => {
    const key = await crypto.subtle.generateKey({ name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
    const blob = await seal(key, old); kv.set("vault:devicekey", key); kv.set("vault:data", blob);
    const v = await fresh();
    expect(await v.mode()).toBe("device"); expect(await v.get("provider:x")).toBe("sk-old");
    expect(kv.get("vault:data")).toBe(blob); expect(kv.get("vault:devicekey")).toBe(key);
    await v.set("n", "1"); const w = await fresh();
    expect([await w.get("provider:x"), await w.get("token:github"), await w.get("n")]).toEqual(["sk-old", "ghp-old", "1"]);
  });
  it("passphrase mode: the same passphrase opens it, before and after a save, and it can go back to device mode", async () => {
    const salt = crypto.getRandomValues(new Uint8Array(16));
    const base = await crypto.subtle.importKey("raw", new TextEncoder().encode("correct horse"), "PBKDF2", false, ["deriveKey"]);
    const key = await crypto.subtle.deriveKey({ name: "PBKDF2", salt, iterations: 600_000, hash: "SHA-256" }, base, { name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
    kv.set("vault:meta", { mode: "passphrase", salt: b64(salt) }); kv.set("vault:data", await seal(key, old));
    const v = await fresh(); expect(await v.locked()).toBe(true); await expect(v.get("provider:x")).rejects.toThrow(/locked/);
    await v.unlock("correct horse"); expect(await v.get("provider:x")).toBe("sk-old"); await v.set("n", "1");
    const w = await fresh(); expect(await w.locked()).toBe(true); await w.unlock("correct horse");
    expect([await w.get("token:github"), await w.get("n")]).toEqual(["ghp-old", "1"]);
    await w.disablePassphrase(); const x = await fresh();
    expect(await x.locked()).toBe(false); expect(await x.get("provider:x")).toBe("sk-old");
  });
});
