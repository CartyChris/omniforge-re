/** Whole packages with real parsers, from the uploaded bytes to the stored investigation: what must not come out, and what two versions differ in. */
import { describe, expect, it } from "vitest";
import { analyzePackage, readUpload } from "../src/analyze/package/index";
import { investigateSource } from "../src/analyze/sourceInvestigation";
import { whatChanged } from "../src/analyze/changes";
import { documentKind } from "../src/analyze/documents";
import type { Investigation } from "../src/schema";
import { asar } from "./package-helpers";
import { arsc, axml, dex, macho, utf8, zip, type El, type ResType } from "./package-mobile-builders";
import { PROFILE_BER, PROFILE_DER } from "./package-mobile-certs";

const AWS = ["AKIA", "Z7Q2W4E6R3T5Y2U4"].join(""), GOOGLE = `AIza${"SyD3f4ultT0tallyFakeKeyForTestsOnly99"}`.slice(0, 39), GITHUB = `ghp_${"a1B2c3D4e5F6g7H8i9J0k1L2m3N4o5P6q7R8"}`;
const UDID = "00008110-000A1D2E3C4F801E", BUYER = "jane.buyer@icloud.example";
const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;");
const plist = (d: Record<string, string>) => `<?xml version="1.0" encoding="UTF-8"?><plist version="1.0"><dict>${Object.entries(d).map(([k, v]) => `<key>${k}</key><string>${esc(v)}</string>`).join("")}</dict></plist>`;
const INFO = { CFBundleIdentifier: "com.example.shop", CFBundleName: "Shop", CFBundleShortVersionString: "3.1", CFBundleExecutable: "Shop" };
const run = async (name: string, files: Record<string, Uint8Array | string>, at?: string): Promise<Investigation> => { const u = await readUpload(name, zip(files), { whole: true }); const inv = await investigateSource(name, u.inputs, { kind: "archive", origin: name, package: u.package }); return at ? { ...inv, startedAt: at } : inv; };

const uses = (...names: string[]): El[] => names.map((n) => ["uses-permission", { "android:name": `android.permission.${n}` }]);
const apk = (o: { permissions?: string[]; strings?: [string, string][]; parts?: El[]; code?: string[] } = {}) => {
  const strings: [string, string][] = [["app_name", "Shop"], ...(o.strings ?? [])]; const res: ResType[] = [{ name: "string", keys: strings.map((s) => s[0]), configs: { "": strings.map((s) => s[1]) } }];
  return { "AndroidManifest.xml": axml(["manifest", { "android:versionName": "1.0", package: "com.example.shop" }, [["uses-sdk", { "android:minSdkVersion": 24, "android:targetSdkVersion": 34 }], ...uses(...(o.permissions ?? [])), ["application", { "android:label": { ref: 0x7f010000 }, "android:allowBackup": false }, o.parts ?? []]]]), "resources.arsc": arsc(res), "classes.dex": dex({ classes: [{ name: "com.example.shop.Main" }], strings: o.code }) };
};

describe("secrets in a package never reach the investigation", () => {
  it("Android: a string resource, a manifest value, a long name and the code; each place is reported", async () => {
    const inv = await run("shop.apk", apk({ strings: [["aws_id", AWS], ["note", `${"padding ".repeat(623)} ${GITHUB}`]], parts: [["meta-data", { "android:name": "com.google.android.geo.API_KEY", "android:value": GOOGLE }], ["activity", { "android:name": `com.example.${"a".repeat(180)}.${AWS}`, "android:exported": true }]], code: [GITHUB] }));
    const text = JSON.stringify(inv); for (const k of [AWS, GOOGLE, GITHUB]) { expect(text).not.toContain(k); expect(text).not.toContain(k.slice(0, 12)); }
    expect(inv.files.find((f) => f.path === "decoded/res/values/strings.xml")!.content).toContain("[REDACTED:aws-access-key]");
    const flagged = inv.findings.filter((f) => /^Secret-shaped value in /.test(f.title)).map((f) => f.title.slice(23)); expect(flagged).toEqual(expect.arrayContaining(["decoded/AndroidManifest.xml", "decoded/res/values/strings.xml", "decoded/strings-in-code.txt"]));
  });
  it("a string table longer than a source file may be is still scanned", async () => {
    const inv = await run("shop.apk", apk({ strings: [...Array.from({ length: 420 }, (_, i): [string, string] => [`t${i}`, "lorem ipsum ".repeat(400)]), ["aws_id", AWS]] }));
    expect(inv.files.find((f) => f.path === "decoded/res/values/strings.xml")!.bytes).toBeGreaterThan(1_500_000); expect(JSON.stringify(inv)).not.toContain(AWS); expect(inv.findings.map((f) => f.title)).toContain("Secret-shaped value in decoded/res/values/strings.xml");
  });
  it("Apple: Info.plist and a usage description, also where the text is cut", async () => {
    const inv = await run("Shop.ipa", { "Payload/Shop.app/Info.plist": plist({ ...INFO, Backend: AWS, NSCameraUsageDescription: `Scan codes with ${GOOGLE}`, NSMicrophoneUsageDescription: `${"why ".repeat(73)}${GITHUB}` }), "Payload/Shop.app/Shop": macho() });
    const text = JSON.stringify(inv); for (const k of [AWS, GOOGLE, GITHUB]) { expect(text).not.toContain(k); expect(text).not.toContain(k.slice(0, 8)); }
    expect(inv.findings.find((f) => f.title === "Asks for: take photos and record video")!.detail).toContain("Scan codes with [REDACTED"); expect(inv.findings.map((f) => f.title)).toContain("Secret-shaped value in decoded/Payload/Shop.app/Info.plist.json");
  });
});

describe("personal data in an IPA never reaches the investigation", () => {
  const files = (profile: Uint8Array | string) => ({ "Payload/Shop.app/Info.plist": plist(INFO), "Payload/Shop.app/Shop": macho(), "Payload/Shop.app/embedded.mobileprovision": profile, "Payload/Shop.app/PlugIns/W.appex/embedded.mobileprovision": `<plist><array><string>${UDID}</string></array></plist>`, "Payload/Shop.app/Settings/iTunesMetadata.plist": plist({ appleId: BUYER }), "iTunesMetadata.plist": plist({ "apple-id": BUYER, userName: "Jane Buyer" }) });
  it("device ids and the buyer's account are left out, and the analysis says so", async () => {
    const inv = await run("Shop.ipa", files(`<?xml version="1.0"?><plist><dict><key>ProvisionedDevices</key><array><string>${UDID}</string></array></dict></plist>`)); const text = JSON.stringify(inv);
    for (const x of [UDID, BUYER, "Jane Buyer"]) expect(text).not.toContain(x);
    expect(inv.files.some((f) => /mobileprovision|iTunesMetadata/.test(f.path))).toBe(false); expect(inv.limitations.join("\n")).toMatch(/Left out because they can name a person or their devices: .*embedded\.mobileprovision/); expect(inv.findings.map((f) => f.title)).toContain("The package names who downloaded it");
  });
  it("a real, signed profile is counted but its ids are not shown", async () => {
    for (const p of [PROFILE_DER, PROFILE_BER]) { const inv = await run("Shop.ipa", files(p)); const ids = [...new TextDecoder("latin1").decode(p).matchAll(/<string>([0-9A-Fa-f-]{25,40})<\/string>/g)].map((m) => m[1]!); expect(ids.length).toBeGreaterThan(0); for (const id of ids) expect(JSON.stringify(inv)).not.toContain(id); expect(inv.features[0]!.description).toContain("their ids are left out"); }
  });
  it("neither when the package is only one file among others", async () => {
    const u = await readUpload("Shop.ipa", zip(files(PROFILE_DER))); expect(u.package).toBeUndefined(); const text = JSON.stringify(await investigateSource("two files", u.inputs)); expect(text).not.toContain(BUYER); expect(text).not.toContain(UDID);
  });
});

describe("what kind of package it is, with the real parsers", () => {
  it("a Mac app made with Electron stays a Mac app and carries what Electron says", async () => {
    const app = { "package.json": JSON.stringify({ name: "shop", version: "9.9.9", main: "main.js" }), "main.js": `const {BrowserWindow,ipcMain}=require("electron");new BrowserWindow({webPreferences:{nodeIntegration:true}});ipcMain.handle("cart:add",f)` };
    const b = zip({ "Shop.app/Contents/Info.plist": plist(INFO), "Shop.app/Contents/MacOS/Shop": macho({ platform: 1 }), "Shop.app/Contents/Frameworks/Electron Framework.framework/Resources/Info.plist": plist({ CFBundleVersion: "31.2.0" }), "Shop.app/Contents/Resources/app.asar": asar(app) });
    const p = (await analyzePackage("Shop.zip", b))!; expect([p.kind, p.label, p.name]).toEqual(["macos", "macOS app", "Shop"]);
    expect(Object.fromEntries(p.facts.map((f) => [f.key, f.value]))).toMatchObject({ bundleId: "com.example.shop", version: "3.1" }); expect(p.sdks.filter((s) => s.name === "Electron")).toEqual([expect.objectContaining({ version: "31.2.0" })]);
    expect(p.findings.map((f) => f.title)).toContain("Web pages in this app can use Node.js"); expect(p.endpoints.map((e) => e.url)).toEqual(["ipc://cart:add"]); expect(p.nestedFiles.some((f) => f.path.endsWith("app.asar/main.js"))).toBe(true);
  });
  it("reads the signing block of an APK from the whole file, and a .app zipped without its folder", async () => {
    expect((await analyzePackage("a.apk", zip(apk())))!.limitations.join()).toContain("No signature was found"); // it looked, because it got the bytes
    expect((await analyzePackage("a.zip", zip({ "Contents/Info.plist": plist(INFO), "Contents/MacOS/Shop": macho({ platform: 1 }) })))!.kind).toBe("macos");
  });
  it("a recognised package without anything to read says so", async () => {
    expect(await analyzePackage("a.ipa", zip({ "Payload/Shop.app/Shop": "x" }))).toMatchObject({ kind: "ios", limitations: ["The package is damaged or incomplete: it has no Info.plist."] });
    expect(await analyzePackage("a.xapk", zip({ "base.apk": "junk" }))).toMatchObject({ kind: "android", limitations: [expect.stringContaining("damaged or incomplete")] });
  });
  it("Word, Excel and the like are one document, not an archive or an app", async () => {
    for (const ext of ["docx", "pptx", "xlsx", "odt"]) { const b = zip({ "[Content_Types].xml": "<x/>", "word/document.xml": "<w/>", "META-INF/MANIFEST.MF": "", "a/B.class": "x" }); const u = await readUpload(`brief.${ext}`, b, { whole: true }); expect(u.package).toBeUndefined(); expect(u.inputs.map((i) => i.path)).toEqual([`brief.${ext}`]); }
  });
  it("a ZIP that starts with an uncompressed PDF is an archive, not a PDF", async () => {
    const b = new Uint8Array(Buffer.concat([Buffer.from("PK\x03\x04", "latin1"), Buffer.alloc(26), utf8("a.pdf%PDF-1.4")])); expect(documentKind("scans.zip", b)).toBeNull(); expect(documentKind("scan.pdf", utf8("junk %PDF-1.4"))).toBe("pdf");
  });
});

describe("two versions of one app", () => {
  const many = Array.from({ length: 30 }, (_, i) => `ORDINARY_NUMBER_${i}`);
  it("a permission that was added is shown as new, and the ones that stayed are not mentioned", async () => {
    const a = await run("shop-1.0.apk", apk({ permissions: ["INTERNET", ...many] }), "2026-01-01T00:00:00.000Z"), b = await run("shop-1.1.apk", apk({ permissions: ["CAMERA", "INTERNET", ...many] }), "2026-02-01T00:00:00.000Z");
    const r = whatChanged(b, a); expect(r.sameTarget).toBe(true); const permissions = r.items.filter((i) => i.area === "permission");
    expect(permissions.map((i) => [i.text, i.after])).toEqual([["New permission: android.permission.CAMERA", "Take photos and record video"]]); expect(r.items[0]).toBe(permissions[0]);
    expect(whatChanged(a, { ...b, startedAt: "2025-01-01T00:00:00.000Z" }).items.filter((i) => i.area === "permission").map((i) => i.text)).toEqual(["Permission gone: android.permission.CAMERA"]);
  });
  it("a permission the app only asks of its callers is not one of its own", async () => {
    const guarded: El = ["service", { "android:name": ".Sync", "android:exported": true, "android:permission": "android.permission.BIND_ACCESSIBILITY_SERVICE" }];
    const r = whatChanged(await run("shop.apk", apk(), "2026-01-01T00:00:00.000Z"), await run("shop.apk", apk({ parts: [guarded] }), "2026-02-01T00:00:00.000Z"));
    expect(r.items.filter((i) => i.area === "permission")).toEqual([]);
  });
});
