import { afterEach, describe, expect, it, vi } from "vitest";
import { apiBase, appOrigin, framePage, HOSTED_APP, loadFramePage, oneFileVersion, tokenForService, withheldNote, publicFile, publicFolder, publicLink, publicUrl } from "./assets";

const oneFile = { version: "9.8.7", host: HOSTED_APP, url: (p: string) => `one:${p}`, file: async (p: string) => `blob:${p}`, folder: async (d: string, m: string) => `blob:${d}${m}#/`, frame: (p: string) => `<p>${p}</p>` };
afterEach(() => { vi.unstubAllGlobals(); });

describe("in the web and Mac app", () => {
  it("files and the API are on this app's own address", async () => {
    vi.stubGlobal("location", { origin: "tauri://localhost" }); vi.stubGlobal("self", globalThis);
    expect(tokenForService("ghp_x")).toBe("ghp_x"); expect(withheldNote("ghp_x")).toBe(""); expect(oneFileVersion()).toBeNull(); expect(apiBase()).toBe(""); expect(appOrigin()).toBe("tauri://localhost");
    expect(publicUrl("/runtimes/x/1/")).toBe("tauri://localhost/runtimes/x/1/"); expect(publicUrl("unkernel/alpine.erofs")).toBe("tauri://localhost/unkernel/alpine.erofs");
    expect(await publicFile("/linux/bzImage")).toBe("/linux/bzImage"); expect(await publicFolder("/runtimes/x/1/", "a.mjs")).toBe("tauri://localhost/runtimes/x/1/");
    expect(framePage("/preview-frame.html")).toEqual({ src: "/preview-frame.html" }); expect(publicLink("unkernel/NOTICE.txt")).toBe("unkernel/NOTICE.txt");
    const f = {} as HTMLIFrameElement; loadFramePage(f, "/preview-frame.html"); expect(f).toEqual({ src: "/preview-frame.html" });
  });
});
describe("in the one-file edition", () => {
  it("files come out of the file, the API and links are the hosted app's", async () => {
    vi.stubGlobal("__OMNIFORGE_ONEFILE__", oneFile); vi.stubGlobal("location", { origin: "null" }); vi.stubGlobal("self", globalThis);
    expect(tokenForService("ghp_x")).toBeUndefined(); expect(withheldNote("ghp_x")).toMatch(/does not send your GitHub token/); expect(withheldNote("ghp_x")).not.toContain("ghp_x"); expect(withheldNote(undefined)).toBe(""); expect(oneFileVersion()).toBe("9.8.7"); expect(apiBase()).toBe("https://omniforge-re.vercel.app"); expect(appOrigin()).toBe(HOSTED_APP);
    expect(publicUrl("/x")).toBe("one:/x"); expect(await publicFile("/x")).toBe("blob:/x"); expect(await publicFolder("/d/", "m")).toBe("blob:/d/m#/");
    expect(framePage("/f.html")).toEqual({ srcDoc: "<p>/f.html</p>" }); expect(publicLink("unkernel/NOTICE.txt")).toBe(`${HOSTED_APP}/unkernel/NOTICE.txt`);
    const f = {} as HTMLIFrameElement; loadFramePage(f, "/f.html"); expect(f).toEqual({ srcdoc: "<p>/f.html</p>" });
  });
});
