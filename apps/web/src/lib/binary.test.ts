import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/store", () => ({ useApp: { getState: () => ({ bridge: null, settings: {} }) } }));
vi.mock("@alexaltea/capstone-js", () => ({ default: async () => { throw new Error("not needed here"); } }));
import { analyse, fetchBinary } from "./binary";

describe("Binary Lab runtime", () => {
  it("lists the architectures of a universal Mach-O and opens the chosen one", async () => {
    const bytes = new Uint8Array(readFileSync(new URL("../../../../packages/core/test/fixtures/binary/hello-universal.macho", import.meta.url)));
    const a = await analyse({ name: "u", bytes }, 0), b = await analyse({ name: "u", bytes }, 1);
    expect(a.slices).toHaveLength(2); expect(b.slices).toEqual(a.slices); expect([a.info.arch, b.info.arch]).toEqual(a.slices); expect(a.info.arch).not.toBe(b.info.arch);
  });
  it("keeps a download whose address has a stray percent sign", async () => {
    vi.stubGlobal("fetch", async () => new Response(new Uint8Array([1, 2]), { headers: { "x-final-url": "https://example.com/a%zz.bin" } }));
    try { expect((await fetchBinary("https://example.com/x")).name).toBe("a%zz.bin"); } finally { vi.unstubAllGlobals(); }
  });
});
