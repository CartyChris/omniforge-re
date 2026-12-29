/** Whole Apple apps, put together in the test from property lists, Mach-O files with signatures and an openssl-signed profile. */
import { describe, expect, it } from "vitest";
import { analyzeApple, APPLE_SDKS, plistToJson } from "../src/analyze/package/apple";
import type { ArchiveEntry } from "../src/analyze/archive";
import type { PackageAnalysis } from "../src/analyze/package/types";
import { b64, cat, damaged, entry, macho, u32, utf8 } from "./package-mobile-builders";
import { CMS_DETACHED, PROFILE_BER } from "./package-mobile-certs";

type P = string | number | boolean | Uint8Array | P[] | { [k: string]: P };
const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;");
const px = (v: P): string => (typeof v === "string" ? `<string>${esc(v)}</string>` : typeof v === "number" ? `<integer>${v}</integer>` : typeof v === "boolean" ? `<${v}/>` : v instanceof Uint8Array ? `<data>${Buffer.from(v).toString("base64")}</data>` : Array.isArray(v) ? `<array>${v.map(px).join("")}</array>` : `<dict>${Object.entries(v).map(([k, x]) => `<key>${esc(k)}</key>${px(x)}`).join("")}</dict>`);
const plist = (v: P) => `<?xml version="1.0" encoding="UTF-8"?><plist version="1.0">${px(v)}</plist>`;
/** python3: plistlib.dumps({...}, fmt=FMT_BINARY) */
const BINARY_INFO = b64("YnBsaXN0MDDXAQIDBAUGBwgJCgsMDQ5fEBNDRkJ1bmRsZURpc3BsYXlOYW1lXxASQ0ZCdW5kbGVFeGVjdXRhYmxlXxASQ0ZCdW5kbGVJZGVudGlmaWVyXxAaQ0ZCdW5kbGVTaG9ydFZlcnNpb25TdHJpbmdfEA9DRkJ1bmRsZVZlcnNpb25fEBBNaW5pbXVtT1NWZXJzaW9uXlVJRGV2aWNlRmFtaWx5ZABTAGgA9gBwVFNob3BfEBBjb20uZXhhbXBsZS5zaG9wUzMuMVMzMTBUMTUuMKIPEBABEAIIFy1CV3SGmaixtsnN0dbZ2wAAAAAAAAEBAAAAAAAAABEAAAAAAAAAAAAAAAAAAADd");
const GOOGLE_KEY = `AIza${"SyD3f4ultT0tallyFakeKeyForTestsOnly99"}`.slice(0, 39);

const APP = "Payload/Shop.app/", INFO = { CFBundleIdentifier: "com.example.shop", CFBundleName: "Shop", CFBundleShortVersionString: "3.1", CFBundleExecutable: "Shop" };
const ipa = (info: Record<string, P> = {}, files: Record<string, Uint8Array | string> = {}, exe: Uint8Array = macho()): ArchiveEntry[] => [entry(`${APP}Info.plist`, plist({ ...INFO, ...info })), entry(`${APP}Shop`, exe), ...Object.entries(files).map(([k, v]) => entry(k.startsWith("/") ? k.slice(1) : APP + k, v))];
const mac = (info: Record<string, P> = {}, files: Record<string, Uint8Array | string> = {}, exe: Uint8Array = macho({ platform: 1 })): ArchiveEntry[] => [entry("Shop.app/Contents/Info.plist", plist({ ...INFO, ...info })), entry("Shop.app/Contents/MacOS/Shop", exe), ...Object.entries(files).map(([k, v]) => entry(`Shop.app/Contents/${k}`, v))];
const fact = (a: PackageAnalysis, k: string) => a.facts.find((f) => f.key === k)?.value;
const titles = (a: PackageAnalysis) => a.findings.map((f) => `${f.severity}: ${f.title}`);
const nested = (a: PackageAnalysis, p: string) => { const f = a.nestedFiles.find((x) => x.path === p); return f && new TextDecoder().decode(f.data); };

describe("identity", () => {
  it("reads a binary Info.plist and the program's architecture", () => {
    const a = analyzeApple([entry(`${APP}Info.plist`, BINARY_INFO), entry(`${APP}Shop`, macho()), entry(`${APP}Assets.car`, "x")])!;
    expect([a.kind, a.label, a.name]).toEqual(["ios", "iOS app (IPA)", "Shöp"]);
    expect(Object.fromEntries(a.facts.map((f) => [f.key, f.value]))).toMatchObject({ bundleId: "com.example.shop", version: "3.1", build: "310", minOs: "15.0", devices: "iPhone, iPad", architectures: "arm64", assetCatalog: "Assets.car is there; it was not opened" });
    expect(nested(a, `decoded/${APP}Info.plist.json`)).toContain('"CFBundleDisplayName": "Shöp"');
  });
  it("finds the outermost app, also without its folder, and is null without one", () => {
    expect(analyzeApple([...ipa(), entry(`${APP}PlugIns/W.appex/Info.plist`, plist({})), entry(`${APP}Watch/W.app/Info.plist`, plist(INFO)), entry("__MACOSX/Other.app/Info.plist", plist({}))])!.limitations.join()).not.toContain("apps; only");
    expect(analyzeApple([entry("Contents/Info.plist", plist(INFO)), entry("Contents/MacOS/Shop", macho({ platform: 1 }))])).toMatchObject({ kind: "macos", name: "Shop" });
    expect(analyzeApple([entry("Info.plist", plist(INFO)), entry("_CodeSignature/CodeResources", "x"), entry("Shop", macho())])).toMatchObject({ kind: "ios", label: "iOS app" });
    expect(analyzeApple([entry("a/A.app/Info.plist", plist(INFO)), entry("B.app/Info.plist", plist({ ...INFO, CFBundleName: "B" }))])).toMatchObject({ name: "B", limitations: expect.arrayContaining(["The archive holds 2 apps; only B.app/ was read."]) });
    expect(analyzeApple([])).toBeNull(); expect(analyzeApple([entry("Info.plist", plist(INFO)), entry("main.swift", "x")])).toBeNull(); expect(analyzeApple([entry("Example/Info.plist", "x")])).toBeNull();
    expect(analyzeApple(ipa({ DTPlatformName: "appletvos" }))!.label).toBe("tvOS app");
  });
});

describe("what it asks for", () => {
  it("lists usage descriptions with the app's own reason", () => {
    const a = analyzeApple(ipa({ NSCameraUsageDescription: "To scan <codes>", NSUserTrackingUsageDescription: "" }))!;
    expect(a.permissions).toEqual([{ name: "NSCameraUsageDescription", meaning: "Take photos and record video", risk: "sensitive", reason: "To scan <codes>", source: `${APP}Info.plist` }, { name: "NSUserTrackingUsageDescription", meaning: "Track the person across other companies' apps and websites", risk: "sensitive", source: `${APP}Info.plist` }]);
    expect(titles(a)).toEqual(["info: Asks for: take photos and record video", "low: Asks for: track the person across other companies' apps and websites"]); expect(a.findings[1]!.detail).toContain("gives no reason");
  });
  it("reads schemes, background work, document types and queried apps", () => {
    const a = analyzeApple(ipa({ CFBundleURLTypes: [{ CFBundleURLSchemes: ["shop", "fb123456789"] }], UIBackgroundModes: ["location", "remote-notification", "odd"], LSApplicationQueriesSchemes: ["whatsapp"], CFBundleDocumentTypes: [{ LSItemContentTypes: ["public.image"] }], UIFileSharingEnabled: true, SKAdNetworkItems: [{ SKAdNetworkIdentifier: "x" }] }))!;
    expect(a.entryPoints.map((e) => [e.kind, e.name, e.exposed])).toEqual([["url-scheme", "shop://", true], ["url-scheme", "fb123456789://", true]]);
    expect([fact(a, "background"), fact(a, "queriedApps"), fact(a, "documentTypes"), fact(a, "adNetworks")]).toEqual(["follow the location, wake up for push messages, odd", "whatsapp", "public.image", "1"]);
    expect(a.sdks).toEqual([{ name: "Facebook SDK", category: "analytics", confidence: "medium", source: `${APP}Info.plist (URL scheme)` }]);
    expect(titles(a)).toEqual(["info: The app's documents are open to the user and to a connected computer"]);
  });
  it("reports every way App Transport Security is loosened", () => {
    const a = analyzeApple(ipa({ NSAppTransportSecurity: { NSAllowsArbitraryLoads: true, NSAllowsArbitraryLoadsInWebContent: true, NSAllowsArbitraryLoadsForMedia: true, NSExceptionDomains: { "old.example.com": { NSExceptionAllowsInsecureHTTPLoads: true, NSIncludesSubdomains: true }, "tls.example.com": { NSExceptionMinimumTLSVersion: "TLSv1.0" }, "fine.example.com": { NSExceptionMinimumTLSVersion: "TLSv1.2" } } } }))!;
    expect(titles(a)).toEqual(["medium: Unencrypted HTTP is allowed to every host", "low: Web pages inside the app may use unencrypted HTTP", "info: Media may load over unencrypted HTTP", "low: Unencrypted HTTP is allowed to 1 host", "low: Outdated encryption is accepted for 1 host"]);
    expect(a.findings[3]!.detail).toBe("old.example.com (and subdomains)."); expect(a.findings[4]!.detail).toContain("tls.example.com:");
    expect(titles(analyzeApple(ipa({ NSAppTransportSecurity: { NSAllowsArbitraryLoads: false } }))!)).toEqual([]);
  });
});

describe("signature and entitlements", () => {
  const ent = plist({ "get-task-allow": true, "aps-environment": "production", "application-identifier": "ABCDE12345.com.example.shop", "com.apple.developer.healthkit": true, "com.apple.developer.homekit": false, "com.apple.developer.associated-domains": ["applinks:shop.example.com?mode=developer", "applinks:*.example.com", "webcredentials:shop.example.com"], "com.example.unknown": "x" });
  it("reads signer, team, entitlements and universal links", () => {
    const a = analyzeApple(ipa({}, {}, macho({ sign: { identifier: "com.example.shop", team: "ABCDE12345", entitlements: ent, cms: CMS_DETACHED } })))!;
    expect(a.signing).toEqual([expect.objectContaining({ scheme: "Apple code signature", subject: "CN=Apple Distribution: Exämple GmbH (ABCDE12345), OU=ABCDE12345, O=Exämple GmbH, C=DE", teamId: "ABCDE12345", verified: false, source: `${APP}Shop` })]);
    expect(a.permissions.map((p) => [p.name, p.risk])).toEqual([["get-task-allow", "sensitive"], ["com.apple.developer.healthkit", "sensitive"], ["aps-environment", "normal"], ["com.apple.developer.associated-domains", "normal"], ["com.example.unknown", "normal"]]);
    expect(a.permissions[2]!.meaning).toBe("Receive push notifications (production)");
    expect(a.entryPoints.map((e) => e.name)).toEqual(["https://shop.example.com/", "https://*.example.com/"]); expect(a.entryPoints[0]!.detail).toContain("developer mode"); expect(a.endpoints.map((e) => e.url)).toEqual(["https://shop.example.com/"]);
    expect(titles(a)).toEqual(["medium: The app can be debugged"]); expect(a.limitations).toContain("Certificates were read, not verified: the signature itself was not checked.");
    expect(nested(a, `decoded/${APP}Shop.entitlements.json`)).toContain('"aps-environment": "production"');
  });
  it("judges a Mac app's hardened runtime, sandbox and library loading", () => {
    const sign = (flags: number, e: Record<string, P>) => analyzeApple(mac({}, {}, macho({ platform: 1, sign: { identifier: "s", flags, entitlements: plist(e) } })))!;
    expect(titles(sign(0, { "com.apple.security.cs.disable-library-validation": true, "com.apple.security.cs.allow-dyld-environment-variables": true, "com.apple.security.cs.allow-unsigned-executable-memory": true }))).toEqual(["low: The hardened runtime is off", "medium: Other code can be loaded into the app", "low: Unsigned code may run from memory", "info: Not in the macOS sandbox"]);
    const ok = sign(0x10000, { "com.apple.security.app-sandbox": true, "com.apple.security.cs.disable-library-validation": true }); expect(titles(ok)).toEqual(["low: Libraries signed by others are accepted"]); expect(fact(ok, "hardenedRuntime")).toBe("on");
    expect(analyzeApple(mac({}, {}, macho({ platform: 1, sign: { identifier: "s", flags: 2 } })))!.signing[0]!.scheme).toBe("Apple code signature (ad hoc: names no signer)");
  });
  it("reads the provisioning profile without giving away device ids", () => {
    const a = analyzeApple(ipa({}, { "embedded.mobileprovision": PROFILE_BER, "/iTunesMetadata.plist": plist({ "apple-id": "buyer@example.com" }) }))!;
    expect([fact(a, "profile"), fact(a, "profileTeam"), fact(a, "profileExpires"), fact(a, "profileDevices"), fact(a, "distribution")]).toEqual(["Example Ad Hoc", "Example GmbH (ABCDE12345)", "2025-06-01T10:00:00Z", "2 (their ids are left out)", "ad hoc, for listed devices"]);
    expect(a.signing).toEqual([expect.objectContaining({ scheme: "Provisioning profile", subject: "Example GmbH", teamId: "ABCDE12345", validTo: "2025-06-01T10:00:00Z" })]);
    const all = JSON.stringify(a) + a.nestedFiles.map((f) => new TextDecoder().decode(f.data)).join(); expect(all).not.toMatch(/00008110|00008120|buyer@example\.com/);
    expect(titles(a)).toEqual(["info: The package names who downloaded it"]);
    expect(analyzeApple(ipa({}, { "embedded.mobileprovision": "junk" }))!.limitations).toContain("The provisioning profile could not be read.");
  });
});

describe("code, frameworks and extensions", () => {
  const cstrings = ["https://api.example.com/v2/cart", "http://www.w3.org/2000/svg", "plain words", `https://maps.example.com/?key=${GOOGLE_KEY}`, GOOGLE_KEY].join("\0") + "\0", classes = ["_TtC4Shop4Cart", "_TtC4Shop7Session", "_TtCC10StripeCore6Client4Node", "AppDelegate", "FIRApp", "SentryClient"].join("\0") + "\0";
  const exe = (encrypted = false) => macho({ encrypted, dylibs: ["/usr/lib/swift/libswiftCore.dylib", "/System/Library/Frameworks/SwiftUI.framework/SwiftUI", "@rpath/Alamofire.framework/Alamofire"], sections: { __cstring: cstrings, __objc_classname: classes } });
  const fw = (name: string, version: string) => ({ [`Frameworks/${name}.framework/${name}`]: macho({ sections: { __cstring: `https://${name.toLowerCase()}.example.com/x\0` } }), [`Frameworks/${name}.framework/Info.plist`]: plist({ CFBundleShortVersionString: version }) });
  it("has a table of at least 40 named SDKs without doubles", () => { expect(APPLE_SDKS.length).toBeGreaterThanOrEqual(40); expect(new Set(APPLE_SDKS.map((s) => s.name)).size).toBe(APPLE_SDKS.length); });
  it("names SDKs by framework, Swift module, class, linked library and resource bundle, with versions", () => {
    const a = analyzeApple(ipa({ GADApplicationIdentifier: "ca-app-pub-1" }, { ...fw("Alamofire", "5.9.1"), ...fw("AcmeKit", "2.0"), ...fw("Kingfisher", "1.0"), "Nuke_Nuke.bundle/PrivacyInfo.xcprivacy": plist({}) }, exe()))!;
    expect(a.sdks.map((s) => [s.name, s.version, s.confidence, s.source.replace(APP, "")])).toEqual([
      ["Swift", undefined, "high", "Shop (links /usr/lib/swift/libswiftCore.dylib)"], ["SwiftUI", undefined, "high", "Shop (links /System/Library/Frameworks/SwiftUI.framework/SwiftUI)"], ["Alamofire", "5.9.1", "high", "Frameworks/Alamofire.framework"], ["Kingfisher", undefined, "high", "Frameworks/Kingfisher.framework"], ["Nuke", undefined, "high", "Nuke_Nuke.bundle"],
      ["Firebase", undefined, "high", "Shop (class FIRApp)"], ["Google Mobile Ads (AdMob)", undefined, "medium", "Info.plist (GADApplicationIdentifier)"], ["Sentry", undefined, "high", "Shop (class SentryClient)"], ["Stripe", undefined, "high", "Shop (Swift module StripeCore)"],
    ]);
    expect(a.dependencies.map((d) => [d.name, d.version, d.ecosystem])).toEqual([["Alamofire", "5.9.1", "other"], ["AcmeKit", "2.0", "other"]]); expect(fact(a, "otherFrameworks")).toBe("AcmeKit");
    expect(a.codeTree).toEqual([{ name: "Shop", classes: 2 }, { name: "StripeCore", classes: 1 }]);
    expect(a.urls.map((u) => [u.url, u.source.replace(APP, "")])).toEqual([["https://api.example.com/v2/cart", "Shop"], [expect.stringMatching(/^https:\/\/maps\.example\.com\/\?key=/), "Shop"], ["https://alamofire.example.com/x", "Frameworks/Alamofire.framework/Alamofire"], ["https://acmekit.example.com/x", "Frameworks/AcmeKit.framework/AcmeKit"], ["https://kingfisher.example.com/x", "Frameworks/Kingfisher.framework/Kingfisher"]]);
    const { nestedFiles: _n, ...shown } = a; expect(JSON.stringify(shown)).not.toContain(GOOGLE_KEY); expect(nested(a, "decoded/strings-in-code.txt")).toContain(GOOGLE_KEY);
  });
  it("does not read an encrypted program's strings, and says so", () => {
    const a = analyzeApple(ipa({}, {}, exe(true)))!; expect(a.urls).toEqual([]); expect(a.codeTree).toEqual([]); expect(a.sdks.map((s) => s.name)).toEqual(["Swift", "SwiftUI"]); expect(a.limitations.join()).toContain("encrypted (FairPlay");
  });
  it("knows cross-platform frameworks from their files", () => {
    const names = (files: Record<string, Uint8Array | string>, m = false) => analyzeApple(m ? mac({}, files) : ipa({}, files))!.sdks.map((s) => (s.version ? `${s.name} ${s.version}` : s.name));
    expect(names({ "Frameworks/App.framework/flutter_assets/AssetManifest.json": "{}" })).toEqual(["Flutter"]);
    expect(names({ "main.jsbundle": cat([0xc6, 0x1f, 0xbc, 0x03, 0xc1, 0x03, 0x19, 0x1f], u32(96), new Uint8Array(20)) })).toEqual(["React Native", "Hermes bytecode 96"]);
    expect(nested(analyzeApple(ipa({}, { "main.jsbundle": "var a=1" }))!, `${APP}main.jsbundle.js`)).toBe("var a=1");
    expect(names({ "Data/data.unity3d": cat(utf8("UnityFS\0"), [0, 0, 0, 8], utf8("5.x.x\x002022.3.5f1\0")) })).toEqual(["Unity 2022.3.5f1"]);
    expect(names({ "www/cordova.js": "x" })).toEqual(["Apache Cordova"]);
    expect(names({ "Frameworks/Electron Framework.framework/Versions/A/Resources/Info.plist": plist({ CFBundleVersion: "31.2.0" }), "Frameworks/Sparkle.framework/Sparkle": "x" }, true)).toEqual(["Electron 31.2.0", "Sparkle updater"]);
  });
  it("lists extensions and flags keyboards with full access", () => {
    const appex = (point: string, more: Record<string, P> = {}) => plist({ CFBundleIdentifier: `com.example.shop.${point}`, NSExtension: { NSExtensionPointIdentifier: `com.apple.${point}`, ...more } });
    const a = analyzeApple(ipa({}, { "PlugIns/W.appex/Info.plist": appex("widgetkit-extension"), "PlugIns/K.appex/Info.plist": appex("keyboard-service", { NSExtensionAttributes: { RequestsOpenAccess: true } }), "Extensions/E.appex/Info.plist": plist({ EXAppExtensionAttributes: { EXExtensionPointIdentifier: "com.apple.appintents-extension" } }), "PlugIns/X.appex/Info.plist": "broken", "Watch/W.app/Info.plist": plist({}) }))!;
    expect(a.entryPoints.map((e) => [e.kind, e.name, e.detail])).toEqual([["extension", "com.example.shop.widgetkit-extension", "Widgets"], ["extension", "com.example.shop.keyboard-service", "Keyboard"], ["extension", "E", "Shortcuts actions"]]);
    expect(titles(a)).toEqual(["medium: Its keyboard asks for full access"]); expect(a.limitations).toContain("The extension X could not be read."); expect(fact(a, "watchApp")).toBe("W.app");
  });
  it("reads privacy manifests of the app and its libraries", () => {
    const a = analyzeApple(ipa({}, { "PrivacyInfo.xcprivacy": plist({ NSPrivacyTracking: true, NSPrivacyTrackingDomains: ["track.example.com"], NSPrivacyCollectedDataTypes: [{ NSPrivacyCollectedDataType: "NSPrivacyCollectedDataTypeEmailAddress", NSPrivacyCollectedDataTypeTracking: true }] }), "Frameworks/S.framework/PrivacyInfo.xcprivacy": plist({ NSPrivacyTrackingDomains: ["track.example.com"], NSPrivacyCollectedDataTypes: [{ NSPrivacyCollectedDataType: "NSPrivacyCollectedDataTypeCrashData" }] }) }))!;
    expect([fact(a, "collectedData"), fact(a, "librariesCollect"), fact(a, "trackingDomains")]).toEqual(["email address (for tracking)", "crash data", "track.example.com"]); expect(titles(a)).toEqual(["low: The app says it tracks people"]);
    expect(a.urls).toEqual([{ url: "track.example.com", source: `${APP}PrivacyInfo.xcprivacy (tracking domain)` }]); expect(analyzeApple(ipa())!.limitations.join()).toContain("no privacy manifest of its own");
  });
  it("reads Firebase settings, the update feed and other settings files", () => {
    const a = analyzeApple(mac({ SUFeedURL: "http://updates.example.com/appcast.xml", SMPrivilegedExecutables: { "com.example.helper": "x" } }, { "Resources/GoogleService-Info.plist": plist({ PROJECT_ID: "shop-1", DATABASE_URL: "https://shop-1.firebaseio.com", API_KEY: GOOGLE_KEY }), "Resources/Config.plist": plist({ base: "https://config.example.com/api" }), "Resources/en.lproj/X.plist": plist({ base: "https://not.example.com" }) }))!;
    expect(fact(a, "firebaseProject")).toBe("shop-1"); expect(a.urls.map((u) => u.url)).toEqual(["http://updates.example.com/appcast.xml", "https://shop-1.firebaseio.com", "https://config.example.com/api"]);
    expect(titles(a)).toEqual(["low: Installs a helper with administrator rights", "medium: Looks for updates over unencrypted HTTP"]); const { nestedFiles: _n, ...shown } = a; expect(JSON.stringify(shown)).not.toContain(GOOGLE_KEY);
    expect(nested(a, "decoded/Shop.app/Contents/Resources/GoogleService-Info.plist.json")).toContain(GOOGLE_KEY);
  });
});

describe("damage", () => {
  it("cuts property lists that expand far beyond their file", () => {
    const big = "x".repeat(50_000), v = Array.from({ length: 10_000 }, () => ({ a: big })); const t = plistToJson(v);
    expect(t.length).toBeLessThan(1_300_000); expect(t).toContain("left out: too long"); expect(plistToJson(new Array(100_000).fill(1), 1000).length).toBeLessThan(1200); expect(plistToJson(Object.fromEntries(Array.from({ length: 50_000 }, (_, i) => [`k${i}`, 1])), 1000).length).toBeLessThan(1200);
    expect(JSON.parse(plistToJson({ a: [1, true, null, 5n, new Uint8Array(3)], b: {}, c: [] }))).toEqual({ a: [1, true, null, "5", "<3 bytes of data>"], b: {}, c: [] });
  });
  it("limits addresses and the text read for them, and says so", () => {
    const urls = Array.from({ length: 1200 }, (_, i) => `https://a.example.com/${i}`).join("\0") + "\0", a = analyzeApple(ipa({}, {}, macho({ sections: { __cstring: urls } })))!;
    expect(a.urls).toHaveLength(1000); expect(a.limitations).toContain("Only the first 1000 addresses were kept.");
    const lib = (n: number) => { const text = new Uint8Array(33_000_000).fill(0x20); text.set(utf8(`\0https://lib${n}.example.com/x\0`), 100); return { [`Frameworks/L${n}.framework/L${n}`]: macho({ sections: { __cstring: text } }) }; };
    const b = analyzeApple(ipa({}, { ...lib(1), ...lib(2), ...lib(3) }))!; expect(b.urls.map((u) => u.url)).toEqual(["https://lib1.example.com/x", "https://lib2.example.com/x"]); expect(b.limitations.join()).toContain("more text than is read at once");
  }, 30_000);
  it("respects the limit for nested files", () => { const a = analyzeApple(ipa(), { maxNestedBytes: 5 })!; expect(a.nestedFiles).toEqual([]); expect(a.limitations).toContain("Some files were not read further: too large together."); });
  it("still says what it can when parts are missing or unreadable", () => {
    const a = analyzeApple([entry(`${APP}Info.plist`, "junk"), entry(`${APP}Frameworks/Alamofire.framework/Alamofire`, "x")])!;
    expect(a.name).toBe("Shop"); expect(a.sdks.map((s) => s.name)).toEqual(["Alamofire"]); expect(a.limitations.join("\n")).toMatch(/Info\.plist could not be read/); expect(a.limitations.join("\n")).toMatch(/program file was not found/);
  });
  it("never throws and never hangs", () => {
    const good: Record<string, Uint8Array> = { [`${APP}Info.plist`]: BINARY_INFO, [`${APP}Shop`]: macho({ dylibs: ["/usr/lib/a.dylib"], sections: { __cstring: "https://a.example.com/x\0", __objc_classname: "_TtC1A1B\0" }, sign: { identifier: "i", team: "T", entitlements: plist({ "com.apple.developer.associated-domains": ["applinks:a.example.com"] }), cms: CMS_DETACHED } }), [`${APP}embedded.mobileprovision`]: PROFILE_BER, [`${APP}PrivacyInfo.xcprivacy`]: utf8(plist({ NSPrivacyTracking: true })) };
    const t = performance.now(); for (const name of Object.keys(good)) for (const c of damaged(good[name]!, 250)) expect(() => analyzeApple(Object.entries(good).map(([p, d]) => entry(p, p === name ? c : d)))).not.toThrow();
    expect(performance.now() - t).toBeLessThan(15_000);
  });
});
