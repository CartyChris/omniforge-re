import fs from "node:fs";
import { describe, expect, it } from "vitest";
import { strToU8, zipSync } from "fflate";
import { analyzePackage, emptyPackage, mergePackageAnalysis, readUpload, type PackageAnalysis } from "../src/analyze/package/index";
import { investigateSource } from "../src/analyze/sourceInvestigation";
import { stripCommonRoot } from "../src/analyze/archive";
import { renderMarkdown } from "../src/report/report";
import { asar, concat, fuzz, le32 } from "./package-helpers";

const zip = (files: Record<string, string | Uint8Array>) => zipSync(Object.fromEntries(Object.entries(files).map(([k, v]) => [k, typeof v === "string" ? strToU8(v) : v])));
const deb = () => new Uint8Array(fs.readFileSync(new URL("./fixtures/packages/acme-notes-gzip.deb", import.meta.url)));
const EXT = JSON.stringify({ manifest_version: 3, name: "Acme Helper", version: "1.4", permissions: ["tabs", "history", "storage", "debugger"], host_permissions: ["https://acme.io/*"], background: { service_worker: "sw.js" } });
const crx = (inner: Uint8Array) => concat(strToU8("Cr24"), le32(3, 0), inner);
const KEY = ["AKIA", "Z7Q2W4E6R3T5Y2U4"].join("");
const APP = { "package.json": JSON.stringify({ name: "acme", version: "2.1.0", main: "main.js" }), "main.js": `const {ipcMain}=require("electron");ipcMain.handle("auth-token:refresh",f);fetch("https://api.acme.io/v1/me")`, "node_modules/ms/package.json": `{"name":"ms","version":"2.1.3"}`, "node_modules/ms/index.js": `fetch("https://never.example.dev/api/x")` };

describe("recognising packages", () => {
  const cases: [string, string, Uint8Array, string | null][] = [
    ["APK", "x.zip", zip({ "AndroidManifest.xml": Uint8Array.of(3, 0, 8, 0), "META-INF/MANIFEST.MF": "", "classes.dex": "dex" }), "android"],
    ["AAB", "x.zip", zip({ "base/manifest/AndroidManifest.xml": "x", "BundleConfig.pb": "" }), "android"],
    ["XAPK", "x.zip", zip({ "manifest.json": `{"xapk_version":2}`, "com.acme.apk": "PK" }), "android"],
    ["Android source tree", "x.zip", zip({ "AndroidManifest.xml": "<manifest/>", "src/a.kt": "" }), null],
    ["AAR", "x.zip", zip({ "AndroidManifest.xml": "<manifest/>", "classes.jar": zip({}), "R.txt": "" }), "android"],
    ["IPA", "x.zip", zip({ "Payload/Acme.app/Info.plist": "x" }), "ios"],
    ["zipped Mac app", "x.zip", zip({ "Acme.app/Contents/Info.plist": "x" }), "macos"],
    ["CRX", "renamed.bin", crx(zip({ "manifest.json": EXT })), "chrome-extension"],
    ["XPI", "a.xpi", zip({ "manifest.json": EXT, "META-INF/manifest.mf": "" }), "firefox-extension"],
    ["browser extension in its folder", "x.zip", zip({ "acme/manifest.json": EXT, "acme/sw.js": "" }), "chrome-extension"],
    ["VSIX in a folder", "x.zip", zip({ "acme/extension.vsixmanifest": "", "acme/extension/package.json": "{}" }), "vscode-extension"],
    ["VS Code extension as installed", "x.zip", zip({ "acme.notes-1.0.0/.vsixmanifest": "", "acme.notes-1.0.0/package.json": "{}" }), "vscode-extension"],
    ["source of a VS Code extension", "x.zip", zip({ "notes-main/package.json": `{"engines":{"vscode":"^1.90.0"}}` }), null],
    ["extension two folders down", "x.zip", zip({ "a/b/manifest.json": EXT }), null],
    ["VSIX", "x.zip", zip({ "extension.vsixmanifest": "", "extension/package.json": "{}" }), "vscode-extension"],
    ["NuGet", "x.zip", zip({ "Acme.nuspec": "<package/>" }), "nuget"],
    ["wheel", "x.zip", zip({ "acme-1.dist-info/METADATA": "Name: acme\n" }), "python"],
    ["zipapp behind a #! line", "tool", concat(strToU8("#!/usr/bin/python3\n"), zip({ "__main__.py": "print(1)" })), "python"],
    ["Electron ZIP", "x.zip", zip({ "Acme/resources/app.asar": asar(APP) }), "electron"],
    ["app.asar", "x", asar(APP), "electron"],
    ["JAR by contents", "x.zip", zip({ "META-INF/MANIFEST.MF": "", "a/B.class": "x" }), "java"],
    ["deb", "x", deb(), "deb"],
    ["source ZIP", "repo.zip", zip({ "repo-main/package.json": "{}", "repo-main/manifest.json": `{"name":"PWA"}`, "repo-main/__main__.py": "" }), null],
    ["web app manifest", "site.zip", zip({ "manifest.json": `{"name":"PWA","start_url":"/"}`, "index.html": "" }), null],
    ["text", "notes.txt", strToU8("hello, this is not a package"), null],
    ["shell script", "run.sh", strToU8("#!/bin/sh\necho hi\n"), null],
    ["native Windows program", "a.exe", new Uint8Array(fs.readFileSync(new URL("./fixtures/binary/hello-x64.exe", import.meta.url))), null],
  ];
  for (const [what, name, bytes, kind] of cases) it(`${what} → ${kind ?? "not a package"}`, async () => { expect((await analyzePackage(name, bytes))?.kind ?? null).toBe(kind); });
  it("an extension in a folder: read as usual, sources name the files as they are in the ZIP", async () => {
    const flat = (await analyzePackage("a.zip", zip({ "manifest.json": EXT, "sw.js": "" })))!, p = (await analyzePackage("a.zip", zip({ "acme/manifest.json": EXT, "acme/sw.js": "" })))!;
    expect(p.facts.map((f) => f.source)).toEqual(flat.facts.map((f) => `acme/${f.source}`)); expect(JSON.parse(JSON.stringify(p).replaceAll("acme/manifest.json", "manifest.json"))).toEqual(JSON.parse(JSON.stringify(flat)));
    const pkg = JSON.stringify({ name: "notes", publisher: "acme", version: "1.0.0", main: "./out/main.js" });
    for (const [dir, inner] of [["x/", "extension/"], ["acme.notes-1.0.0/", ""], ["", ""]] as const) {
      const v = (await analyzePackage("a.zip", zip({ [`${dir}${inner}package.json`]: pkg, [`${dir}${inner ? "extension" : ""}.vsixmanifest`]: "" })))!;
      expect(v.facts.slice(0, 1)).toEqual([{ key: "id", label: "Extension id", value: "acme.notes", source: `${dir}${inner}package.json (publisher, name)` }]); expect(v.entryPoints[0]!.source).toBe(`${dir}${inner}package.json (main)`);
    }
  });
  it("a recognised but damaged package says so instead of throwing", async () => {
    const p = (await analyzePackage("a.crx", concat(strToU8("Cr24"), le32(3, 999999), new Uint8Array(40))))!; expect(p.kind).toBe("chrome-extension"); expect(p.limitations.join()).toMatch(/damaged and could not be read: CRX header is truncated/);
  });
  it("an app inside a .deb keeps the outer identity and adds what Electron says", async () => {
    // a .deb assembled from tar members, with an app.asar among its files
    const tar = (files: Record<string, Uint8Array>) => concat(...Object.entries(files).flatMap(([n, d]) => { const h = new Uint8Array(512); h.set(strToU8(n)); h.set(strToU8("0000644"), 100); h.set(strToU8(d.length.toString(8).padStart(11, "0")), 124); h[156] = 48; h.set(strToU8("ustar\x0000"), 257); return [h, d, new Uint8Array((512 - (d.length % 512)) % 512)]; }), new Uint8Array(1024));
    const m = (n: string, d: Uint8Array) => concat(strToU8(`${n.padEnd(16)}${"0".padEnd(12)}${"0".padEnd(6)}${"0".padEnd(6)}${"100644".padEnd(8)}${String(d.length).padEnd(10)}\`\n`), d, new Uint8Array(d.length % 2));
    const b = concat(strToU8("!<arch>\n"), m("debian-binary", strToU8("2.0\n")), m("control.tar", tar({ control: strToU8("Package: acme-app\nVersion: 9\n") })), m("data.tar", tar({ "opt/Acme/resources/app.asar": asar(APP), "opt/Acme/version": strToU8("31.0.1") })));
    const p = (await analyzePackage("acme.deb", b))!; expect(p.kind).toBe("deb");
    expect(Object.fromEntries(p.facts.map((f) => [f.key, f.value]))).toMatchObject({ id: "acme-app", version: "9", electronVersion: "31.0.1" });
    expect(p.endpoints.map((x) => x.url)).toEqual(["ipc://auth-token:refresh"]); expect(p.nestedFiles.map((f) => f.path)).toContain("opt/Acme/resources/app.asar/main.js");
  });
  it("stops when asked to", async () => { const c = new AbortController(); c.abort(); await expect(analyzePackage("app.asar", asar(APP), { signal: c.signal })).rejects.toThrow(); });
  it("survives damaged packages of every ZIP kind", async () => {
    const jobs: Promise<unknown>[] = []; for (const [, name, bytes] of cases.filter((c) => c[3])) { let n = 0; fuzz(bytes, (b) => { if (n++ % 8 === 0) jobs.push(analyzePackage(name, b)); }); } await Promise.all(jobs); expect(jobs.length).toBeGreaterThan(500);
  });
});

describe("uploads", () => {
  it("one package is read whole and keeps its paths; an ordinary ZIP loses its single top folder", async () => {
    const ipa = zip({ "Payload/Acme.app/Info.plist": "x", "Payload/Acme.app/a.js": "1" }); const u = await readUpload("a.ipa", ipa, { whole: true });
    expect(u.package!.kind).toBe("ios"); expect(u.inputs.map((i) => i.path)).toEqual(["Payload/Acme.app/Info.plist", "Payload/Acme.app/a.js"]);
    expect((await readUpload("a.zip", zip({ "Acme.app/Contents/Info.plist": "x" }), { whole: true })).inputs[0]!.path).toBe("Acme.app/Contents/Info.plist");
    const r = await readUpload("repo.zip", zip({ "repo-main/a.js": "1" }), { whole: true }); expect(r.package).toBeUndefined(); expect(r.inputs.map((i) => i.path)).toEqual(["a.js"]);
  });
  it("a package among other files is unpacked, not analysed as the whole upload; Payload/ stays", async () => {
    const u = await readUpload("a.ipa", zip({ "Payload/Acme.app/Info.plist": "x" })); expect(u.package).toBeUndefined(); expect(u.inputs[0]!.path).toBe("Payload/Acme.app/Info.plist");
    expect(stripCommonRoot([{ path: "Payload/x", bytes: 0, data: new Uint8Array(0) }])[0]!.path).toBe("Payload/x");
  });
  it("an unsafe name is skipped with a note", async () => { expect(await readUpload("../x.txt", strToU8("hi"), { whole: true })).toEqual({ inputs: [], notes: ["Skipped unsafe path: ../x.txt"] }); });
});

describe("through investigateSource", () => {
  const run = async (name: string, bytes: Uint8Array) => { const u = await readUpload(name, bytes, { whole: true }); return investigateSource(name, u.inputs, { kind: "archive", origin: name, package: u.package }); };
  it("Chrome extension: technology, features, findings with evidence, coverage, no repository advice", async () => {
    const inv = await run("helper.crx", crx(zip({ "manifest.json": EXT, "sw.js": `fetch("https://api.acme.io/v1/items")` })));
    expect(inv.targets[0]!.kind).toBe("package"); expect(inv.technologies[0]).toMatchObject({ name: "Browser extension (Chrome)", category: "App package" });
    expect(inv.features.slice(0, 3).map((f) => f.name)).toEqual(["App package", "Permissions", "Entry points"]);
    expect(inv.features[0]!.description).toMatch(/Browser extension \(Chrome\): Acme Helper 1\.4/); expect(inv.features[1]!.description).toMatch(/^5 permissions, 3 sensitive\. tabs: See the address/);
    const asks = inv.findings.find((f) => /sensitive permission/.test(f.title))!; expect(asks.title).toBe("Asks for 2 sensitive permissions"); expect(asks.detail).not.toMatch(/debugger/); // that one has its own finding
    expect(inv.findings.some((f) => /LICENSE|tests|lockfile/.test(f.title))).toBe(false);
    expect(inv.endpoints.map((e) => e.url)).toContain("https://api.acme.io/v1/items"); // the unpacked service worker went through the source analysis
    expect(Object.fromEntries(inv.coverage.checks.slice(0, 4).map((c) => [c.id, c.status]))).toEqual({ "package-identity": "done", "package-permissions": "done", "package-code": "done", "package-signing": "unavailable" });
    const ids = new Set(inv.evidence.map((e) => e.id)); for (const x of [...inv.findings, ...inv.features, ...inv.technologies]) for (const id of x.evidence) expect(ids.has(id), JSON.stringify(x).slice(0, 120)).toBe(true);
    for (const e of inv.endpoints) if (e.evidence) expect(ids.has(e.evidence)).toBe(true); expect(renderMarkdown(inv)).toMatch(/Asks for 2 sensitive permissions/);
  });
  it("Electron: own code analysed, bundled packages listed but not analysed, IPC names left readable", async () => {
    const inv = await run("app.asar", asar(APP)); const urls = inv.endpoints.map((e) => e.url);
    expect(urls).toEqual(expect.arrayContaining(["https://api.acme.io/v1/me", "ipc://auth-token:refresh"])); expect(urls.join()).not.toContain("never.example.dev");
    expect(inv.dependencies).toContainEqual(expect.objectContaining({ name: "ms", version: "2.1.3" })); expect(inv.files.map((f) => f.path)).toEqual(["package.json", "main.js"]); expect(inv.files.every((f) => f.provenance === "recovered")).toBe(true);
    expect(inv.coverage.checks.find((c) => c.id === "package-permissions")).toMatchObject({ status: "unavailable" });
  });
  it("a JAR gets a class tree in the graph and an honest partial for compiled code", async () => {
    const inv = await run("a.jar", zip({ "META-INF/MANIFEST.MF": "Implementation-Title: Acme\n", "com/acme/A.class": "x", "com/acme/B.class": "y" }));
    expect(inv.graph.nodes.filter((n) => n.id.startsWith("classes:")).map((n) => n.label)).toEqual(["com.acme (2)"]); expect(inv.coverage.checks.find((c) => c.id === "package-code")).toMatchObject({ status: "partial", detail: expect.stringContaining("not decompiled") });
  });
  it("an extension's source repository keeps the extension facts and what is said about a repository", async () => {
    const repo = { "helper-main/manifest.json": EXT, "helper-main/sw.js": "fetch('https://api.acme.io/v1')", "helper-main/README.md": "# Helper\n" };
    const signs: Record<string, Record<string, string>> = { workflow: { "helper-main/.github/workflows/ci.yml": "on: push" }, gitignore: { "helper-main/.gitignore": "dist" }, scripts: { "helper-main/package.json": `{"scripts":{"build":"x"}}` }, "README and src": { "helper-main/src/a.js": "1" } };
    for (const [sign, more] of Object.entries(signs)) {
      const inv = await run("helper-main.zip", zip({ ...repo, ...more }));
      expect(inv.findings.map((f) => f.title), sign).toEqual(expect.arrayContaining(["No LICENSE file", "No tests found", "Can attach the debugger to any tab"]));
      expect(inv.package?.facts.find((f) => f.key === "name"), sign).toMatchObject({ value: "Acme Helper", source: "manifest.json (name)" }); expect(inv.files.map((f) => f.path), sign).toContain("sw.js"); // both named from the repository's own top folder
    }
    const licensed = await run("helper-main.zip", zip({ ...repo, "helper-main/LICENSE": "MIT", "helper-main/.gitignore": "dist", "helper-main/test/a.js": "1" })); expect(licensed.findings.map((f) => f.title)).not.toEqual(expect.arrayContaining(["No LICENSE file"])); expect(licensed.findings.map((f) => f.title)).not.toContain("No tests found");
  });
  it("a packed extension is not told that it lacks a licence or tests, with a README or when signed", async () => {
    for (const files of [{ "acme/manifest.json": EXT, "acme/README.md": "# Acme" }, { "manifest.json": EXT, "package.json": `{"name":"acme"}` }, { "manifest.json": EXT, "package.json": `{"scripts":{"build":"x"}}`, "META-INF/mozilla.rsa": "x" }] as Record<string, string>[]) {
      const inv = await run("acme.zip", zip(files)); expect(inv.package).toBeDefined(); expect(inv.findings.map((f) => f.title)).not.toEqual(expect.arrayContaining(["No LICENSE file"])); expect(inv.findings.map((f) => f.title)).not.toContain("No tests found");
    }
  });
  it("input that is not a package is analysed exactly as before", async () => {
    const inv = await run("repo.zip", zip({ "r/a.js": "1" })); expect(inv.targets[0]!.kind).toBe("archive"); expect(inv.findings.map((f) => f.title)).toEqual(expect.arrayContaining(["No LICENSE file", "No tests found"])); expect(inv.coverage.checks.some((c) => c.id.startsWith("package-"))).toBe(false);
  });
});

describe("merge", () => {
  const merged = async (fill: (p: PackageAnalysis) => void) => { const p = emptyPackage("android", "Android app (APK)"); fill(p); return mergePackageAnalysis(await investigateSource("a.apk", []), p); };
  it("redacts keys in every text a package controls", async () => {
    const inv = await merged((p) => {
      p.name = KEY; p.facts.push({ key: "x", label: "Key", value: KEY, source: KEY }); p.urls.push({ url: `https://user:hunter22@api.acme.io/?token=abcdef123456&k=${KEY}`, source: "strings" }); p.endpoints.push({ url: `ipc://${KEY}`, kind: "unknown", foundIn: KEY, source: "s" });
      p.permissions.push({ name: KEY, meaning: "m", reason: KEY, risk: "sensitive", source: "manifest" }); p.entryPoints.push({ kind: "activity", name: KEY, exposed: true, source: "manifest" }); p.findings.push({ area: "security", severity: "low", title: KEY, detail: KEY, source: "s" });
      p.signing.push({ scheme: "v2", subject: KEY, verified: false, source: "s" }); p.dependencies.push({ name: KEY, version: KEY, ecosystem: "npm", source: "s" }); p.codeTree.push({ name: KEY, classes: 1 }); p.limitations.push(KEY); p.sdks.push({ name: "S", version: KEY, category: "other", confidence: "low", source: KEY });
    });
    const text = JSON.stringify(inv); expect(text).not.toContain("hunter22"); expect(text).not.toContain("abcdef123456"); expect(text).not.toContain(KEY);
  });
  it("a key that the shortened text would cut in half is still redacted whole", async () => {
    const inv = await merged((p) => { p.facts.push({ key: "x", label: "Note", value: `${"a ".repeat(145)}${KEY}`, source: "s" }); }); expect(JSON.stringify(inv)).not.toContain(KEY.slice(0, 8));
    const jar = (await analyzePackage("a.jar", zip({ "META-INF/MANIFEST.MF": `Implementation-Title: ${"a ".repeat(145)}${KEY}\n` })))!; expect(jar.facts[0]!.key).toBe("name"); // cut by the parser itself, not by the merge
    expect(JSON.stringify(mergePackageAnalysis(await investigateSource("a.jar", []), jar))).not.toContain(KEY.slice(0, 8));
  });
  it("drops addresses that only name a format or licence, and repeats", async () => {
    const inv = await merged((p) => { for (const url of ["http://schemas.android.com/apk/res/android", "http://www.w3.org/2000/svg", "https://www.apache.org/licenses/LICENSE-2.0", "https://api.acme.io/v1", "https://api.acme.io/v1", "wss://live.acme.io/feed", "https://apache.org.evil.io/licenses", "javascript:alert(1)", "https://"]) p.urls.push({ url, source: "classes.dex" }); });
    expect(inv.endpoints.map((e) => [e.url, e.kind])).toEqual([["https://api.acme.io/v1", "unknown"], ["wss://live.acme.io/feed", "websocket"], ["https://apache.org.evil.io/licenses", "unknown"]]);
    expect(inv.thirdParties).toEqual([{ host: "api.acme.io", kinds: ["app package"], count: 1 }, { host: "live.acme.io", kinds: ["app package"], count: 1 }, { host: "apache.org.evil.io", kinds: ["app package"], count: 1 }]);
  });
  it("lists at most 1,000 addresses and says how many were left out", async () => {
    const inv = await merged((p) => { for (let i = 0; i < 1200; i++) p.urls.push({ url: `https://api.acme.io/${i}`, source: "classes.dex" }); }); expect(inv.endpoints).toHaveLength(1000); expect(inv.limitations.join()).toMatch(/200 more addresses/);
  });
  it("unread identity is partial, never 'none declared'", async () => {
    const checks = (await merged(() => {})).coverage.checks; expect(checks.slice(0, 4).map((c) => c.status)).toEqual(["partial", "partial", "unavailable", "unavailable"]); expect(checks[1]!.detail).toMatch(/could not be read/);
    expect((await merged((p) => p.facts.push({ key: "id", label: "Id", value: "com.acme", source: "m" }))).coverage.checks[1]).toMatchObject({ status: "done", detail: "None declared" });
  });
  it("control and text-direction characters cannot disguise a name", async () => { const inv = await merged((p) => { p.name = "safe\u202egpj.exe\u0007"; }); expect(inv.features[0]!.description).toContain("safe gpj.exe"); });
});
