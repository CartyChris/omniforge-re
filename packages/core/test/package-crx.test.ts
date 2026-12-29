import { describe, expect, it } from "vitest";
import { strToU8, zipSync } from "fflate";
import { analyzeBrowserExtension, analyzeVsix, isBrowserExtension, isCrx, isEverySite, isVsix, parseCrx } from "../src/analyze/package/crx";
import { readZip } from "../src/analyze/archive";
import { concat, fuzz, le32 } from "./package-helpers";

const e = (path: string, data: unknown) => { const d = strToU8(typeof data === "string" ? data : JSON.stringify(data)); return { path, data: d, bytes: d.length }; };
const ID = Uint8Array.from({ length: 16 }, (_, i) => i * 17); // 00 11 22 … ff → aabbcc…pp
const field = (n: number, data: Uint8Array) => { const tag = n * 8 + 2; const varint = (v: number) => { const o: number[] = []; do { o.push((v & 127) | (v > 127 ? 128 : 0)); v >>>= 7; } while (v); return Uint8Array.from(o); }; return concat(varint(tag), varint(data.length), data); };
const crx3 = (zip: Uint8Array) => { const h = concat(field(2, new Uint8Array(300)), field(3, new Uint8Array(20)), field(10000, field(1, ID))); return concat(strToU8("Cr24"), le32(3, h.length), h, zip); };
const MANIFEST = {
  manifest_version: 3, name: "__MSG_AppName__", default_locale: "en", version: "1.4.0", minimum_chrome_version: "120", update_url: "https://clients2.google.com/service/update2/crx",
  permissions: ["storage", "tabs", "debugger", "nativeMessaging", "webRequestBlocking", "madeUp"], host_permissions: ["<all_urls>", "https://api.acme.io/*"], optional_permissions: ["history"],
  content_scripts: [{ matches: ["https://*.acme.io/*"], js: ["cs.js"], all_frames: true }], background: { service_worker: "sw.js" }, commands: { toggle: { suggested_key: { default: "Ctrl+Shift+Y" }, description: "Toggle" } },
  externally_connectable: { matches: ["https://*.acme.io/*", "*://*/*"], ids: ["*"] }, content_security_policy: { extension_pages: "script-src 'self' 'unsafe-eval' https://cdn.acme.io; object-src 'self'" },
  web_accessible_resources: [{ resources: ["img/*"], matches: ["<all_urls>"] }],
};

describe("crx container", () => {
  it("v3: id from the signed data, signature count, inner ZIP", () => {
    const c = parseCrx(crx3(zipSync({ "manifest.json": strToU8("{}") })));
    expect(c).toMatchObject({ version: 3, id: "aabbccddeeffgghhiijjkkllmmnnoopp", proofs: 2 });
    expect(readZip(c.zip).entries.map((x) => x.path)).toEqual(["manifest.json"]);
  });
  it("v2: id from the public key", () => {
    const zip = zipSync({ a: strToU8("1") });
    const c = parseCrx(concat(strToU8("Cr24"), le32(2, 3, 2), strToU8("key"), strToU8("sg"), zip));
    expect(c.id).toBe("cmhaobclhkagegpjcchjpechmhldiohd"); // printf key | sha256sum | cut -c1-32 | tr 0-9a-f a-p
    expect(c.zip).toEqual(zip);
  });
  it("refuses a header that is longer than the file and unknown versions", () => {
    expect(() => parseCrx(concat(strToU8("Cr24"), le32(3, 5000), new Uint8Array(20)))).toThrow(/truncated/);
    expect(() => parseCrx(concat(strToU8("Cr24"), le32(2, 5000, 1), new Uint8Array(20)))).toThrow(/truncated/);
    expect(() => parseCrx(concat(strToU8("Cr24"), le32(9, 0), new Uint8Array(20)))).toThrow(/version 9/);
  });
  it("damaged files give an ArchiveError or a result", () => fuzz(crx3(zipSync({ "manifest.json": strToU8("{}") })), (b) => { if (isCrx(b)) parseCrx(b); }, "ArchiveError"));
});

describe("browser extension", () => {
  const p = analyzeBrowserExtension("x.crx", [e("manifest.json", MANIFEST), e("_locales/en/messages.json", { appname: { message: "Acme Helper" } })], parseCrx(crx3(new Uint8Array(4))));
  it("identity with the translated name, id and signing", () => {
    expect(p).toMatchObject({ kind: "chrome-extension", name: "Acme Helper" });
    expect(Object.fromEntries(p.facts.map((f) => [f.key, f.value]))).toMatchObject({ id: "aabbccddeeffgghhiijjkkllmmnnoopp", name: "Acme Helper", version: "1.4.0", manifestVersion: "3", minBrowser: "120" });
    expect(p.signing).toEqual([{ scheme: "CRX3 (2 signatures)", verified: false, source: "CRX header" }]);
  });
  it("permissions in plain words, with what can be asked later", () => {
    const by = Object.fromEntries(p.permissions.map((x) => [x.name, x]));
    expect(by.tabs).toMatchObject({ meaning: "See the address and title of every open tab", risk: "sensitive" });
    expect(by.storage!.risk).toBe("normal");
    expect(by["<all_urls>"]).toMatchObject({ meaning: "Read and change everything on every website you visit", risk: "sensitive" });
    expect(by["https://api.acme.io/*"]).toMatchObject({ meaning: "Read and change pages on api.acme.io", risk: "normal" });
    expect(by.history!.meaning).toBe("Can ask later to: Read and change your browsing history");
    expect(by.madeUp!.meaning).toMatch(/Not described here/);
  });
  it("entry points and findings", () => {
    expect(p.entryPoints.map((x) => [x.kind, x.name, x.exposed])).toEqual([["content-script", "cs.js", true], ["background", "sw.js", false], ["command", "toggle", false], ["extension", "externally_connectable", true]]);
    expect(p.entryPoints[0]!.detail).toBe("Runs in pages on https://*.acme.io/*, frames included");
    expect(p.findings.map((f) => [f.severity, f.title]).sort()).toEqual([
      ["high", "Can attach the debugger to any tab"], ["low", "Any website can load files of this extension"], ["medium", "Accepts messages from a wide set of websites"], ["medium", "Can change network requests before they are sent"],
      ["medium", "Can read and change every website"], ["medium", "Loads scripts from the web into its own pages"], ["medium", "Talks to a program on the computer"], ["medium", "The extension's own pages may run text as code"]]);
  });
  it("a modest extension raises nothing", () => {
    const q = analyzeBrowserExtension("m.zip", [e("manifest.json", { manifest_version: 3, name: "M", version: "1", permissions: ["storage"], host_permissions: ["https://acme.io/*"], externally_connectable: { matches: ["https://acme.io/*"] } })]);
    expect(q.findings).toEqual([]); expect(q.limitations).toEqual([]);
  });
  it("Firefox: by its signature, name or id; comments in the manifest are allowed", () => {
    const text = `// made by hand\n${JSON.stringify({ manifest_version: 2, name: "F", version: "1", browser_specific_settings: { gecko: { id: "f@acme.io", strict_min_version: "115.0" } }, background: { scripts: ["bg.js"] } })}`;
    const entries = [e("manifest.json", text), e("META-INF/mozilla.rsa", "x")];
    expect(isBrowserExtension(entries)).toBe(true);
    const q = analyzeBrowserExtension("f.zip", entries);
    expect(q.kind).toBe("firefox-extension"); expect(q.signing[0]!.scheme).toBe("Mozilla add-on signature");
    expect(q.facts.find((f) => f.key === "id")!.value).toBe("f@acme.io");
  });
  it("a web app manifest is not an extension, and wrong types do no harm", () => {
    expect(isBrowserExtension([e("manifest.json", { name: "PWA", start_url: "/" })])).toBe(false);
    const q = analyzeBrowserExtension("x", [e("manifest.json", { manifest_version: 3, name: 5, permissions: "tabs", content_scripts: { a: 1 }, background: [], commands: "x", web_accessible_resources: [null, 3], externally_connectable: null })]);
    expect(q.permissions).toEqual([]); expect(q.entryPoints).toEqual([]);
    expect(analyzeBrowserExtension("x", [e("manifest.json", { manifest_version: 3, permissions: ["constructor", "__proto__"] })]).permissions[0]!.meaning).toMatch(/Not described/);
  });
  it("knows the ways to write every site", () => {
    expect(["<all_urls>", "*://*/*", "https://*/*", "http://*/path"].map(isEverySite)).toEqual([true, true, true, true]);
    expect(["https://*.acme.io/*", "https://acme.io/*", "file:///*"].map(isEverySite)).toEqual([false, false, false]);
  });
});

describe("VS Code extension", () => {
  it("identity, activation, commands, trust and the honest limit", () => {
    const entries = [e("extension.vsixmanifest", "<x/>"), e("extension/package.nls.json", { "cmd.run": "Run it" }), e("extension/package.json", { name: "tool", publisher: "acme", displayName: "Tool", version: "0.3.0", engines: { vscode: "^1.90.0" }, main: "./out/main.js", activationEvents: ["*", "onUri"], contributes: { commands: [{ command: "tool.run", title: "%cmd.run%" }], languages: [{}, {}] }, capabilities: { untrustedWorkspaces: { supported: false } }, extensionDependencies: ["ms-python.python"] })];
    expect(isVsix(entries)).toBe(true);
    const p = analyzeVsix("tool.vsix", entries);
    expect(Object.fromEntries(p.facts.map((f) => [f.key, f.value]))).toEqual({ id: "acme.tool", name: "Tool", version: "0.3.0", minEditor: "^1.90.0", activation: "*, onUri", contributes: "commands (1), languages (2)", needsExtensions: "ms-python.python", untrustedWorkspaces: "Switched off" });
    expect(p.entryPoints.map((x) => [x.kind, x.name, x.exposed, x.detail])).toEqual([["main", "./out/main.js", false, expect.stringContaining("same access")], ["deep-link", "vscode://acme.tool", true, expect.any(String)], ["command", "tool.run", false, "Run it"]]);
    expect(p.findings.map((f) => f.title)).toEqual(["Starts with every VS Code window"]);
    expect(p.limitations.join()).toMatch(/no permission list/);
  });
});
