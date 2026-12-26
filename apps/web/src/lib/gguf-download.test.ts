import { beforeEach, describe, expect, it, vi } from "vitest";

const disk = vi.hoisted(() => new Map<string, { url: string; data: Uint8Array }>());
const net = vi.hoisted(() => ({ body: new Uint8Array(0), calls: 0 }));
vi.mock("@wllama/wllama", () => ({ Wllama: class {}, CacheManager: class {
  async getNameFromURL(u: string) { return `k_${u.split("/").pop()}`; }
  async getSize(n: string) { return disk.get(n)?.data.length ?? -1; }
  async list() { return [...disk].map(([name, f]) => ({ name, size: f.data.length, metadata: { originalURL: f.url } })); }
  async open(n: string) { const f = disk.get(n); return f ? new Blob([f.data as BlobPart]) : null; }
  async delete(n: string) { disk.delete(n); }
  async download(url: string, o: { progressCallback: (p: { loaded: number; total: number }) => void }) { net.calls++; o.progressCallback({ loaded: net.body.length, total: net.body.length }); disk.set(await this.getNameFromURL(url), { url, data: net.body }); }
} }));
vi.stubGlobal("navigator", { userAgent: "test", storage: { estimate: async () => ({ usage: 900, quota: 1000 }), persist: async () => true } });
import { ggufClient } from "./gguf";

/** "GGUF", version 3, no tensors, no metadata. */
const GGUF = new Uint8Array(24); GGUF.set([0x47, 0x47, 0x55, 0x46, 3]);
beforeEach(() => { disk.clear(); net.calls = 0; net.body = GGUF; });

describe("GGUF downloads", () => {
  it("refuses a model that cannot fit before downloading anything", async () => {
    await expect(ggufClient.downloadHF("a/b", ["m.gguf"], undefined, undefined, 500)).rejects.toThrow(/Not enough browser storage: the download still needs/);
    expect(net.calls).toBe(0);
  });
  it("counts what an interrupted download already stored", async () => {
    disk.set("k_m.gguf", { url: "", data: new Uint8Array(450) });
    await ggufClient.downloadHF("a/b", ["m.gguf"], undefined, undefined, 500); // 50 left, 100 free
    expect(net.calls).toBe(1);
  });
  it("progress of a split model counts the parts that have not started", async () => {
    const seen: number[][] = [];
    await ggufClient.downloadHF("a/b", ["m-00001-of-00002.gguf", "m-00002-of-00002.gguf"], (p) => seen.push([p.loaded, p.total]), undefined, 48);
    expect(seen).toEqual([[24, 48], [48, 48]]);
  });
  it("deletes a downloaded file that is not GGUF", async () => {
    net.body = new TextEncoder().encode("<html>not found</html>            ");
    await expect(ggufClient.downloadHF("a/b", ["m.gguf"])).rejects.toThrow(/downloaded file was deleted: Not a GGUF/);
    expect(disk.size).toBe(0);
  });
});
