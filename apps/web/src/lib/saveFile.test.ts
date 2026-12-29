import { afterEach, describe, expect, it, vi } from "vitest";
import { ASK_ABOVE, openSaveTarget, saveChunks, SaveCancelled } from "./saveFile";
import * as utils from "./utils";

const chunks = async function* (n = 3) { for (let i = 0; i < n; i++) yield new Uint8Array(5_000_000).fill(i); };
const picker = (o: { error?: string } = {}) => { const log: string[] = []; const pick = vi.fn(async () => { if (o.error) throw Object.assign(new Error("x"), { name: o.error }); return { createWritable: async () => ({ write: async () => void log.push("write"), close: async () => void log.push("close"), abort: async () => void log.push("abort") }) }; }); vi.stubGlobal("showSaveFilePicker", pick); return { log, pick }; };
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

describe("saving a file piece by piece", () => {
  it("a large or unknown size asks where to save; a small one is a plain download", async () => {
    const { log, pick } = picker(); const dl = vi.spyOn(utils, "download").mockImplementation(() => undefined);
    await saveChunks(await openSaveTarget("a.zip", "application/zip", ASK_ABOVE + 1), chunks()); expect(log).toEqual(["write", "write", "write", "close"]);
    await openSaveTarget("a.zip", "application/zip"); expect(pick).toHaveBeenCalledTimes(2);
    expect(await saveChunks(await openSaveTarget("a.zip", "application/zip", 10), chunks())).toBe(15_000_000); expect(pick).toHaveBeenCalledTimes(2);
    const [name, blob] = dl.mock.calls[0]!; expect(name).toBe("a.zip"); const b = new Uint8Array(await (blob as Blob).arrayBuffer()); expect([b.length, b[0], b[5_000_000], b[14_999_999]]).toEqual([15_000_000, 0, 1, 2]);
  });
  it("closing the dialog cancels; a browser that can't show it now downloads instead", async () => {
    picker({ error: "AbortError" }); await expect(openSaveTarget("a", "b")).rejects.toBeInstanceOf(SaveCancelled);
    picker({ error: "SecurityError" }); const dl = vi.spyOn(utils, "download").mockImplementation(() => undefined);
    await saveChunks(await openSaveTarget("a", "b"), chunks(1)); expect(dl).toHaveBeenCalledTimes(1);
  });
  it("a failure on the way leaves no file", async () => {
    const { log } = picker(); const dl = vi.spyOn(utils, "download").mockImplementation(() => undefined); const broken = async function* () { yield new Uint8Array(1); throw new Error("gone"); };
    await expect(saveChunks(await openSaveTarget("a", "b"), broken())).rejects.toThrow("gone"); expect(log).toEqual(["write", "abort"]);
    await expect(saveChunks(await openSaveTarget("a", "b", 1), broken())).rejects.toThrow("gone"); expect(dl).not.toHaveBeenCalled();
  });
});
