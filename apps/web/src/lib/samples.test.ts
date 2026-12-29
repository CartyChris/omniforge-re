import fs from "node:fs";
import { afterEach, describe, expect, it, vi } from "vitest";
import { pickSample, SAMPLES } from "./samples";

const DIR = new URL("../../public/samples/", import.meta.url);
afterEach(() => { vi.unstubAllGlobals(); });

describe("samples on the Analyze page", () => {
  it("each button has its file, and each file its button", () => { expect(SAMPLES.map((s) => s.file).sort()).toEqual(fs.readdirSync(DIR).sort()); expect(new Set(SAMPLES.map((s) => s.label)).size).toBe(SAMPLES.length); });
  it("a sample arrives as the file picker would hand it over, from the app's own address", async () => {
    vi.stubGlobal("location", { origin: "https://app.test" }); vi.stubGlobal("self", globalThis); const asked: string[] = [];
    vi.stubGlobal("fetch", async (u: string) => { asked.push(u); return new Response(fs.readFileSync(new URL(u.split("/").pop()!, DIR))); });
    const [picked, ...rest] = await pickSample(SAMPLES[0]!); expect(rest).toEqual([]); expect(asked).toEqual(["https://app.test/samples/pocket-garden.apk"]); expect(picked!.path).toBe("pocket-garden.apk"); expect(picked!.file.name).toBe("pocket-garden.apk");
    expect(Buffer.from(await picked!.file.arrayBuffer()).equals(fs.readFileSync(new URL("pocket-garden.apk", DIR)))).toBe(true);
  });
  it("in the one-file edition it comes out of the file", async () => {
    vi.stubGlobal("__OMNIFORGE_ONEFILE__", { url: (p: string) => `blob:${p}` }); vi.stubGlobal("self", globalThis); let asked = ""; vi.stubGlobal("fetch", async (u: string) => { asked = u; return new Response("x"); });
    await pickSample(SAMPLES[1]!); expect(asked).toBe("blob:samples/pocket-garden.har");
  });
  it("a file that is not there is an error, not an empty analysis", async () => {
    vi.stubGlobal("location", { origin: "https://app.test" }); vi.stubGlobal("self", globalThis); vi.stubGlobal("fetch", async () => new Response("no", { status: 404 })); await expect(pickSample(SAMPLES[0]!)).rejects.toThrow("HTTP 404");
  });
});
