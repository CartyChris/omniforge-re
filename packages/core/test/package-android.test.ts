/** Whole Android packages, put together in the test from binary manifests, resource tables, dex files and real certificates. */
import { describe, expect, it } from "vitest";
import { analyzeAndroid, ANDROID_SDKS, describeAndroidPermission } from "../src/analyze/package/android";
import { readZip } from "../src/analyze/archive";
import type { PackageAnalysis } from "../src/analyze/package/types";
import { arsc, axml, cat, damaged, dex, entry, protoXml, signApk, u32, utf8, zip, type El, type ResType } from "./package-mobile-builders";
import { DEBUG_CERT, JAR_SIGNATURE } from "./package-mobile-certs";

const GOOGLE_KEY = `AIza${"SyD3f4ultT0tallyFakeKeyForTestsOnly99"}`.slice(0, 39);
const ACTION = (n: string): El => ["action", { "android:name": `android.intent.action.${n}` }], CATEGORY = (n: string): El => ["category", { "android:name": `android.intent.category.${n}` }];
const MANIFEST = (app: Record<string, string | boolean | { ref: number }> = {}, parts: El[] = [], sdk: Record<string, number> = { "android:minSdkVersion": 24, "android:targetSdkVersion": 34 }, top: El[] = []): El =>
  ["manifest", { "android:versionCode": 42, "android:versionName": "1.2.3", package: "com.example.app" }, [["uses-sdk", sdk], ...top, ["application", { "android:label": { ref: 0x7f010000 }, "android:allowBackup": false, ...app }, parts]]];
const RES: ResType[] = [
  { name: "string", keys: ["app_name", "api_base", "google_api_key", "host"], configs: { "": ["Example & Co", "https://api.example.com/v1", GOOGLE_KEY, "links.example.com"], de: ["Beispiel", null, null, null] } },
  { name: "xml", keys: ["nsc"], configs: { "": ["res/xml/nsc.xml"] } }, { name: "bool", keys: ["exported"], configs: { "": [true] } },
];
const apk = (manifest: El, files: Record<string, Uint8Array | string> = {}, certs: Record<number, Uint8Array> = { 0x7109871a: DEBUG_CERT }) => { const z = zip({ "AndroidManifest.xml": axml(manifest), "resources.arsc": arsc(RES), "classes.dex": dex({ classes: [{ name: "com.example.app.Main" }] }), ...files }); return Object.keys(certs).length ? signApk(z, certs) : z; };
const read = (b: Uint8Array): PackageAnalysis => analyzeAndroid(readZip(b).entries, b)!;
const fact = (a: PackageAnalysis, k: string) => a.facts.find((f) => f.key === k)?.value;
const titles = (a: PackageAnalysis) => a.findings.map((f) => `${f.severity}: ${f.title}`);
const nested = (a: PackageAnalysis, p: string) => { const f = a.nestedFiles.find((x) => x.path === p); return f && new TextDecoder().decode(f.data); };

describe("identity", () => {
  it("reads id, name, versions, languages and processor types", () => {
    const a = read(apk(MANIFEST(), { "lib/arm64-v8a/libfoo.so": "x", "lib/x86_64/libfoo.so": "x" }));
    expect([a.kind, a.label, a.name]).toEqual(["android", "Android app (APK)", "Example & Co"]);
    expect(Object.fromEntries(a.facts.map((f) => [f.key, f.value]))).toMatchObject({ id: "com.example.app", version: "1.2.3", versionCode: "42", minSdk: "24 (Android 7.0)", targetSdk: "34 (Android 14)", locales: "1: de", abis: "arm64-v8a, x86_64", nativeLibraries: "1", classes: "1" });
    expect(a.facts.find((f) => f.key === "id")!.source).toBe("AndroidManifest.xml");
    expect(nested(a, "decoded/AndroidManifest.xml")).toContain('package="com.example.app"');
  });
  it("is null for anything else, also for source code with an APK in it", () => {
    expect(analyzeAndroid([entry("README.md", "hi")])).toBeNull(); expect(analyzeAndroid([])).toBeNull();
    expect(analyzeAndroid([entry("build.gradle", "x"), entry("release/app.apk", apk(MANIFEST()))])).toBeNull();
    expect(analyzeAndroid([entry("junk.apk", "not a zip")])).toBeNull();
  });
});

describe("permissions", () => {
  it("lists sensitive ones first, explains them and raises findings", () => {
    const a = read(apk(MANIFEST({}, [], undefined, [["uses-permission", { "android:name": "android.permission.INTERNET" }], ["uses-permission", { "android:name": "android.permission.WRITE_EXTERNAL_STORAGE", "android:maxSdkVersion": 28 }], ["uses-permission", { "android:name": "android.permission.READ_SMS" }], ["uses-permission", { "android:name": "com.vendor.THING" }], ["uses-permission", { "android:name": "android.permission.INTERNET" }]])));
    expect(a.permissions.map((p) => [p.name, p.risk])).toEqual([["android.permission.WRITE_EXTERNAL_STORAGE", "sensitive"], ["android.permission.READ_SMS", "sensitive"], ["android.permission.INTERNET", "normal"], ["com.vendor.THING", "normal"]]);
    expect(a.permissions[0]!.source).toContain("only up to API level 28");
    expect(titles(a)).toEqual(expect.arrayContaining(["low: Asks for: change files in shared storage", "medium: Asks for: read text messages, including sign-in codes"]));
    expect(a.findings.find((f) => f.title.includes("text messages"))!.detail).toContain("not that it uses it");
    expect(a.permissions[0]).not.toHaveProperty("powerful");
  });
  it("words families and unknown names without guessing", () => {
    expect(describeAndroidPermission("android.permission.FOREGROUND_SERVICE_MEDIA_PLAYBACK").meaning).toBe("Keep running with a visible notification for: media playback");
    expect(describeAndroidPermission("android.permission.health.WRITE_WEIGHT")).toEqual({ meaning: "Add health data in Health Connect", risk: "sensitive", powerful: false });
    expect(describeAndroidPermission("android.permission.SOMETHING_NEW").risk).toBe("normal");
  });
});

describe("entry points", () => {
  const view: El[] = [ACTION("VIEW"), CATEGORY("DEFAULT"), CATEGORY("BROWSABLE")];
  const parts: El[] = [
    ["activity", { "android:name": ".Main", "android:exported": true }, [["intent-filter", {}, [ACTION("MAIN"), CATEGORY("LAUNCHER")]], ["intent-filter", { "android:autoVerify": true }, [...view, ["data", { "android:scheme": "https" }], ["data", { "android:host": { ref: 0x7f010003 } }], ["data", { "android:pathPrefix": "/open" }]]], ["intent-filter", {}, [...view, ["data", { "android:scheme": "exampleapp" }]]]]],
    ["activity", { "android:name": "Hidden" }], ["activity", { "android:name": ".Old" }, [["intent-filter", {}, [ACTION("SEND")]]]], ["activity", { "android:name": ".ByResource", "android:exported": { ref: 0x7f030000 } }],
    ["activity-alias", { "android:name": ".Alias", "android:targetActivity": ".Main", "android:exported": true, "android:enabled": false }],
    ["service", { "android:name": ".Push", "android:exported": true, "android:permission": "com.google.android.c2dm.permission.SEND" }], ["service", { "android:name": ".Open", "android:exported": true }],
    ["service", { "android:name": ".Eyes", "android:exported": true, "android:permission": "android.permission.BIND_ACCESSIBILITY_SERVICE" }],
    ["provider", { "android:name": ".Files", "android:authorities": "com.example.app.files", "android:exported": true }], ["provider", { "android:name": ".Quiet", "android:authorities": "com.example.app.q" }],
  ];
  const a = read(apk(MANIFEST({}, parts)));
  const at = (n: string) => a.entryPoints.find((e) => e.name === n)!;
  it("works out names and what other apps can reach", () => {
    expect(a.entryPoints.filter((e) => e.kind !== "deep-link").map((e) => [e.kind, e.name.replace("com.example.app.", ""), e.exposed])).toEqual([
      ["activity", "Main", true], ["activity", "Hidden", false], ["activity", "Old", true], ["activity", "ByResource", true], ["activity", "Alias", false], ["service", "Push", true], ["service", "Open", true], ["service", "Eyes", true], ["provider", "Files", true], ["provider", "Quiet", false],
    ]);
    expect(fact(a, "mainActivity")).toBe("com.example.app.Main");
    expect(at("com.example.app.Push").detail).toContain("callers need com.google.android.c2dm.permission.SEND");
    expect(at("com.example.app.Alias").detail).toContain("switched off");
    expect(at("com.example.app.Files").detail).toContain("content://com.example.app.files");
  });
  it("reports open parts, but not guarded ones or the launcher screen", () => {
    expect(titles(a)).toEqual(expect.arrayContaining(["medium: 1 content provider is open to other apps without a permission", "low: 1 service is open to other apps without a permission", "low: 2 screens are open to other apps without a permission", "medium: Contains an accessibility service"]));
    expect(a.findings.find((f) => f.title.includes("service is open"))!.detail).not.toMatch(/Push|Eyes/);
    expect(a.findings.find((f) => f.title.includes("screens are open"))!.detail).not.toContain("Main");
  });
  it("lists app links and own schemes, and gives web hosts as endpoints", () => {
    const links = a.entryPoints.filter((e) => e.kind === "deep-link");
    expect(links.map((l) => l.name)).toEqual(["https://links.example.com/open*", "exampleapp://"]); // the host is a string resource
    expect(links[0]!.detail).toContain("autoVerify"); expect(links[1]!.detail).toContain("also from web pages");
    expect(a.endpoints).toEqual([{ url: "https://links.example.com/open", kind: "unknown", foundIn: "AndroidManifest.xml", source: "AndroidManifest.xml (intent-filter)" }]);
    expect(titles(a)).toContain("info: Web pages can open the app through its own link scheme");
  });
  it("applies the old defaults only to old apps", () => {
    const p: El[] = [["provider", { "android:name": ".P", "android:authorities": "x" }]];
    expect(read(apk(MANIFEST({}, p, { "android:minSdkVersion": 9, "android:targetSdkVersion": 16 }))).entryPoints[0]!.exposed).toBe(true);
    expect(read(apk(MANIFEST({}, p, { "android:minSdkVersion": 9, "android:targetSdkVersion": 17 }))).entryPoints[0]!.exposed).toBe(false);
  });
});

describe("settings that weaken the app", () => {
  it("finds debuggable, test-only, backup and plain HTTP", () => {
    expect(titles(read(apk(MANIFEST({ "android:debuggable": true, "android:testOnly": true, "android:allowBackup": true, "android:usesCleartextTraffic": true }))))).toEqual(expect.arrayContaining(["high: The app can be debugged", "low: Marked as a test build", "low: Backups of the app's data are allowed", "medium: Unencrypted HTTP is allowed"]));
    const clean = titles(read(apk(MANIFEST({ "android:usesCleartextTraffic": false })))); expect(clean).toEqual(["high: Signed with a debug key"]);
    expect(titles(read(apk(MANIFEST({}, [], { "android:minSdkVersion": 21, "android:targetSdkVersion": 27 }))))).toEqual(expect.arrayContaining(["low: Unencrypted HTTP is allowed by default", "info: Installs on Android versions without security updates"]));
  });
  it("reads the network security file the manifest points to", () => {
    const nsc = axml(["network-security-config", {}, [
      ["base-config", { cleartextTrafficPermitted: "true" }, [["trust-anchors", {}, [["certificates", { src: "system" }], ["certificates", { src: "user" }]]]]],
      ["domain-config", { cleartextTrafficPermitted: "true" }, [["domain", { includeSubdomains: "true" }, ["old.example.com"]]]], ["domain-config", {}, [["domain", {}, ["pay.example.com"]], ["pin-set", {}, [["pin", { digest: "SHA-256" }, ["abc="]]]]]],
      ["debug-overrides", {}, [["trust-anchors", {}, [["certificates", { src: "user" }]]]]],
    ]]);
    const a = read(apk(MANIFEST({ "android:networkSecurityConfig": { ref: 0x7f020000 }, "android:usesCleartextTraffic": true }), { "res/xml/nsc.xml": nsc }));
    expect(titles(a)).toEqual(expect.arrayContaining(["medium: Unencrypted HTTP is allowed to every host", "low: Unencrypted HTTP is allowed to 1 host", "medium: Trusts certificates the user installed", "low: Unencrypted HTTP is allowed"]));
    expect(a.findings.find((f) => f.title.includes("1 host"))!.detail).toBe("old.example.com (and subdomains).");
    expect(fact(a, "pinnedHosts")).toBe("pay.example.com"); expect(nested(a, "decoded/res/xml/nsc.xml")).toContain("<domain>pay.example.com</domain>");
    const debugOnly = axml(["network-security-config", {}, [["debug-overrides", {}, [["trust-anchors", {}, [["certificates", { src: "user" }]]]]]]]);
    expect(titles(read(apk(MANIFEST({ "android:networkSecurityConfig": { ref: 0x7f020000 } }), { "res/xml/nsc.xml": debugOnly })))).toEqual(["high: Signed with a debug key"]);
    expect(read(apk(MANIFEST({ "android:networkSecurityConfig": { ref: 0x7f020000 } }))).limitations.join()).toContain("network security rules could not be read: the file was not found");
  });
});

describe("code and libraries", () => {
  it("has a table of at least 60 named SDKs without doubles", () => { expect(ANDROID_SDKS.length).toBeGreaterThanOrEqual(60); expect(new Set(ANDROID_SDKS.map((s) => s.name)).size).toBe(ANDROID_SDKS.length); });
  it("names SDKs by class package, library and version file, over several dex files", () => {
    const a = read(apk(MANIFEST(), {
      "classes.dex": dex({ classes: ["okhttp3.OkHttpClient", "io.sentry.Sentry", "com.stripe.android.Stripe", "androidx.compose.runtime.Composer", "retrofit2x.Fake"].map((name) => ({ name })), strings: ["https://sentry.example.com/1", "exampleapp2://x"] }),
      "classes2.dex": dex({ classes: [{ name: "com.revenuecat.purchases.Purchases", methods: [{ name: "n", flags: 0x101 }] }] }),
      "lib/arm64-v8a/libflutter.so": "x", "META-INF/androidx.compose.runtime_runtime.version": "1.6.8\n", "META-INF/kotlinx_coroutines_core.version": "1.8.0", "META-INF/androidx.core_core.version": "task ':core:core:writeVersionFile' property 'version' (unknown)",
      "play-services-ads.properties": "version=23.0.0\nclient=play-services-ads\n", "META-INF/maven/com.example/lib/pom.properties": "version=2.1\ngroupId=com.example\nartifactId=lib\n",
    }));
    expect(a.sdks.map((s) => [s.name, s.version, s.source])).toEqual([
      ["Flutter", undefined, "lib/arm64-v8a/libflutter.so"], ["Kotlin coroutines", "1.8.0", "META-INF/kotlinx_coroutines_core.version"], ["Jetpack Compose", "1.6.8", "class package androidx.compose.runtime"], ["OkHttp", undefined, "class package okhttp3"], ["Google Mobile Ads (AdMob)", "23.0.0", "play-services-ads.properties"], ["Sentry", undefined, "class package io.sentry"], ["Stripe", undefined, "class package com.stripe.android"], ["RevenueCat", undefined, "class package com.revenuecat.purchases"],
    ]);
    expect(a.dependencies.map((d) => [d.name, d.version, d.ecosystem])).toEqual([["androidx.compose.runtime:runtime", "1.6.8", "maven"], ["org.jetbrains.kotlinx:kotlinx-coroutines-core", "1.8.0", "maven"], ["androidx.core:core", undefined, "maven"], ["com.google.android.gms:play-services-ads", "23.0.0", "maven"], ["com.example:lib", "2.1", "maven"]]);
    expect([fact(a, "classes"), fact(a, "nativeMethods")]).toEqual(["6", "1"]); expect(a.codeTree).toContainEqual({ name: "com.revenuecat.purchases", classes: 1 });
    expect(a.urls).toContainEqual({ url: "https://sentry.example.com/1", source: "classes.dex" }); expect(a.entryPoints).toContainEqual(expect.objectContaining({ name: "exampleapp2://x", exposed: false }));
  });
  it("tells Hermes bytecode from readable JavaScript", () => {
    const rn = { "lib/arm64-v8a/libreactnative.so": "x" };
    const h = read(apk(MANIFEST(), { ...rn, "assets/index.android.bundle": cat([0xc6, 0x1f, 0xbc, 0x03, 0xc1, 0x03, 0x19, 0x1f], u32(96), new Uint8Array(100)) }));
    expect(h.sdks.map((s) => [s.name, s.version])).toEqual([["React Native", undefined], ["Hermes", "bytecode 96"]]); expect(h.limitations.join()).toContain("Hermes bytecode"); expect(h.nestedFiles.some((f) => f.path.endsWith(".js"))).toBe(false);
    expect(nested(read(apk(MANIFEST(), { ...rn, "assets/index.android.bundle": "var a=1" })), "assets/index.android.bundle.js")).toBe("var a=1");
  });
  it("reads Unity's version, a Flutter debug build, a Capacitor server and a packer", () => {
    const a = read(apk(MANIFEST(), { "lib/arm64-v8a/libunity.so": "x", "assets/bin/Data/data.unity3d": cat(utf8("UnityFS\0"), [0, 0, 0, 8], utf8("5.x.x\0" + "2022.3.5f1\0")), "assets/flutter_assets/kernel_blob.bin": "x", "assets/capacitor.config.json": '{"server":{"url":"https://live.example.com"}}', "lib/arm64-v8a/libjiagu.so": "x" }));
    expect(a.sdks.find((s) => s.name === "Unity")).toMatchObject({ version: "2022.3.5f1", category: "game-engine" });
    expect(titles(a)).toEqual(expect.arrayContaining(["medium: A debug build of a Flutter app", "medium: The app loads its pages from a server", "medium: The real code is hidden by a packer"]));
    expect(a.urls.map((u) => u.url)).toContain("https://live.example.com"); expect(a.limitations.join()).toContain("packed");
  });
  it("says when renamed classes may hide libraries", () => { expect(read(apk(MANIFEST(), { "classes.dex": dex({ classes: Array.from({ length: 80 }, (_, i) => ({ name: `a.a${i}.b` })) }) })).limitations.join()).toContain("100% of the classes have one- or two-letter names"); });
});

describe("secrets", () => {
  it("passes raw text on for scanning, but keeps keys out of everything it reports", () => {
    const a = read(apk(MANIFEST({}, [["meta-data", { "android:name": "com.google.android.geo.API_KEY", "android:value": GOOGLE_KEY }]]), { "classes.dex": dex({ classes: [], strings: [`https://maps.example.com/api?key=${GOOGLE_KEY}`, "https://user:hunter22secret@db.example.com/", `exampleapp://map?k=${GOOGLE_KEY}`, GOOGLE_KEY, "Lcom/not/Akey1234567890123;", "just some words 123 that are long"] }) }));
    const { nestedFiles, ...shown } = a; const text = JSON.stringify(shown);
    expect(text).not.toContain(GOOGLE_KEY); expect(text).not.toContain("hunter22secret"); expect(text).toContain("https://maps.example.com/api?key=");
    expect(nested(a, "decoded/res/values/strings.xml")).toContain(`<string name="google_api_key">${GOOGLE_KEY}</string>`); expect(nested(a, "decoded/res/values/strings.xml")).toContain("Example &#38; Co");
    expect(nested(a, "decoded/strings-in-code.txt")!.split("\n")).toEqual(expect.arrayContaining([GOOGLE_KEY])); expect(nested(a, "decoded/strings-in-code.txt")).not.toMatch(/Lcom|some words/);
    void nestedFiles;
  });
  it("respects the limit for nested files", () => {
    const b = apk(MANIFEST()); const a = analyzeAndroid(readZip(b).entries, b, { maxNestedBytes: 10 })!;
    expect(a.nestedFiles).toEqual([]); expect(a.limitations).toContain("Some files were not read further: too large together.");
  });
});

describe("signing", () => {
  it("reads the certificate and warns about debug keys and v1 alone", () => {
    const a = read(apk(MANIFEST())); expect(a.signing).toEqual([{ scheme: "APK Signature Scheme v2", subject: "CN=Android Debug, O=Android, C=US", issuer: "CN=Android Debug, O=Android, C=US", validFrom: "2026-12-29T13:49:58Z", validTo: "2056-12-21T13:49:58Z", verified: false, source: "APK Signing Block" }]);
    expect(a.limitations.join()).toContain("read, not verified");
    expect(titles(read(apk(MANIFEST(), { "META-INF/CERT.EC": JAR_SIGNATURE }, {})))).toEqual(["medium: Only signed with the old JAR scheme (v1)"]);
    expect(read(apk(MANIFEST(), {}, {})).limitations.join()).toContain("No signature was found");
    const b = apk(MANIFEST()); expect(analyzeAndroid(readZip(b).entries)!.limitations.join()).toContain("Only the unpacked files were there");
  });
});

describe("containers", () => {
  const base = apk(MANIFEST(), { "assets/www/app.js": "fetch('/x')" }), split = zip({ "AndroidManifest.xml": axml(["manifest", { package: "com.example.app", split: "config.arm64_v8a" }]), "lib/arm64-v8a/libsentry.so": "x" });
  it("puts split APKs together, with the base APK's signature", () => {
    for (const [files, label, src] of [
      [{ "base.apk": base, "split_config.arm64_v8a.apk": split, "info.json": "{}" }, "APKM", "base.apk"], [{ "splits/base-master.apk": base, "splits/base-arm64_v8a.apk": split, "standalones/standalone-x86.apk": zip({ a: "b" }), "toc.pb": "x" }, "APKS", "splits/base-master.apk"],
      [{ "manifest.json": '{"package_name":"com.example.app"}', "com.example.app.apk": base, "config.arm64_v8a.apk": cat(split, new Uint8Array(0)), "Android/obb/com.example.app/main.obb": "x", "icon.png": "x" }, "XAPK", "com.example.app.apk"],
    ] as const) {
      const a = read(zip(files as unknown as Record<string, Uint8Array | string>));
      expect(a.label, label).toContain(`(${label})`); expect(fact(a, "id")).toBe("com.example.app"); expect(a.facts.find((f) => f.key === "id")!.source).toBe(`${src}/AndroidManifest.xml`);
      expect(fact(a, "abis")).toBe("arm64-v8a"); expect(a.sdks.map((s) => s.name)).toEqual(["Sentry"]); expect(a.signing[0]!.scheme).toBe("APK Signature Scheme v2");
      expect(nested(a, `${src}/assets/www/app.js`)).toBe("fetch('/x')"); expect(fact(a, "splits")).toMatch(/^1: /);
    }
  });
  it("stops unpacking when the APKs inside grow too large together", () => {
    const block = new Uint8Array(60_000_000); for (let i = 0; i < block.length; i++) block[i] = (i * 2654435761) >>> ((i >> 12) % 24);
    const big = zip({ "assets/big.bin": block }); const a = read(zip({ "base.apk": base, ...Object.fromEntries([1, 2, 3, 4].map((i) => [`split_config.${i}.apk`, big])) }));
    expect(a.limitations.filter((l) => l.includes("skipped by the size limits"))).toEqual(["1 file(s) in split_config.4.apk were skipped by the size limits."]);
  }, 30_000);
  it("reads app bundles, whose manifest is protobuf", () => {
    const a = analyzeAndroid([entry("BundleConfig.pb", "x"), entry("base/manifest/AndroidManifest.xml", protoXml(["manifest", { package: "com.example.app", "android:versionName": "2.0" }, [["application", { "android:label": "@string/app_name", "android:debuggable": true, "android:networkSecurityConfig": "@xml/nsc" }, [["activity", { "android:name": ".Main", "android:exported": true }]]]]])),
      entry("base/res/xml/nsc.xml", protoXml(["network-security-config", {}, [["base-config", { cleartextTrafficPermitted: "true" }]]])), entry("base/dex/classes.dex", dex({ classes: [{ name: "okhttp3.Call" }] })), entry("base/lib/arm64-v8a/libflutter.so", "x"), entry("extra/manifest/AndroidManifest.xml", "x"), entry("META-INF/A.EC", JAR_SIGNATURE)])!;
    expect(a.label).toContain("AAB"); expect([fact(a, "id"), fact(a, "version"), fact(a, "splits")]).toEqual(["com.example.app", "2.0", "1: extra"]); expect(a.name).toBeUndefined();
    expect(titles(a)).toEqual(expect.arrayContaining(["high: The app can be debugged", "medium: Unencrypted HTTP is allowed to every host"])); expect(titles(a).join()).not.toContain("v1");
    expect(a.sdks.map((s) => [s.name, s.source])).toEqual([["Flutter", "base/lib/arm64-v8a/libflutter.so"], ["OkHttp", "class package okhttp3"]]); expect(a.signing[0]).toMatchObject({ scheme: "JAR signature (v1)", subject: "CN=Release Key, O=Example, C=DE" });
  });
});

describe("damage", () => {
  it("limits how many addresses it lists, and says so", () => {
    const a = read(apk(MANIFEST(), { "classes.dex": dex({ classes: [], strings: Array.from({ length: 1200 }, (_, i) => `https://a.example.com/${i}`) }) }));
    expect(a.urls).toHaveLength(1000); expect(a.limitations).toContain("Only the first 1000 addresses were kept.");
  });
  it("limits how many components and links a manifest can add", () => {
    const many: El[] = Array.from({ length: 3100 }, (_, i) => ["service", { "android:name": `.S${i}` }]);
    const links: El = ["activity", { "android:name": ".L", "android:exported": true }, [["intent-filter", {}, [ACTION("VIEW"), ...Array.from({ length: 40 }, (_, i): El => ["data", { "android:scheme": `s${i}`, "android:host": `h${i}` }])]]]];
    const a = read(apk(MANIFEST({}, [links, ...many])));
    expect(a.entryPoints.filter((e) => e.kind === "deep-link")).toHaveLength(300); expect(a.entryPoints).toHaveLength(3300); expect(a.limitations.join()).toContain("3101 components; the first 3000 were read");
  });
  it("still says what it can when a part is unreadable", () => {
    const a = analyzeAndroid([entry("AndroidManifest.xml", "<manifest/>"), entry("resources.arsc", "x"), entry("classes.dex", "x"), entry("lib/x86/libunity.so", "x")])!;
    expect(a.limitations.join("\n")).toMatch(/not in the compiled form/); expect(a.limitations.join("\n")).toMatch(/resources\.arsc could not be read/); expect(a.limitations.join("\n")).toMatch(/classes\.dex could not be read/); expect(a.sdks.map((s) => s.name)).toEqual(["Unity"]);
  });
  it("never throws and never hangs", () => {
    const m = MANIFEST({ "android:networkSecurityConfig": { ref: 0x7f020000 } }, [["activity", { "android:name": ".A", "android:exported": true }, [["intent-filter", {}, [ACTION("VIEW"), ["data", { "android:scheme": "https", "android:host": "h.example.com" }]]]]]]);
    const good: Record<string, Uint8Array> = { "AndroidManifest.xml": axml(m), "resources.arsc": arsc(RES), "classes.dex": dex({ classes: [{ name: "a.B" }], strings: ["https://x.example.com/a"] }), "res/xml/nsc.xml": axml(["network-security-config", {}, [["base-config", {}]]]), "META-INF/A.RSA": JAR_SIGNATURE };
    const t = performance.now(); let n = 0;
    for (const name of Object.keys(good)) for (const c of damaged(good[name]!, 120)) { expect(() => analyzeAndroid(Object.entries(good).map(([p, d]) => entry(p, p === name ? c : d)), c)).not.toThrow(); n++; }
    for (const c of damaged(zip({ "base.apk": apk(m) }), 200)) expect(() => { try { readZip(c); } catch { return; } read(c); }).not.toThrow();
    expect(n).toBe(600); expect(performance.now() - t).toBeLessThan(15_000);
  });
});

describe("libraries (AAR)", () => {
  const manifest = `<?xml version="1.0"?>\n<!-- <uses-permission android:name="x"/> -->\n<manifest xmlns:android="http://schemas.android.com/apk/res/android" package='com.acme.kit'>\n <uses-sdk android:minSdkVersion="24"/>\n <uses-permission android:name="android.permission.CAMERA" />\n <application><provider android:name=".Init" android:authorities="a&amp;b" android:exported="false"/></application>\n</manifest>`;
  const aar = { "AndroidManifest.xml": manifest, "classes.jar": zip({ "com/acme/kit/A.class": "x", "com/acme/kit/B.class": "x", "okhttp3/C.class": "x" }), "libs/more.jar": zip({ "com/acme/more/D.class": "x" }), "jni/arm64-v8a/libkit.so": "x", "R.txt": "" };
  it("identity, permissions, components and classes, without what only an app has", () => {
    const p = read(zip(aar)); expect(p.label).toBe("Android library (AAR)"); expect([fact(p, "id"), fact(p, "minSdk"), fact(p, "classes")]).toEqual(["com.acme.kit", "24 (Android 7.0)", "3 classes in 2 packages, 0 methods"]);
    expect(p.permissions.map((x) => x.name)).toEqual(["android.permission.CAMERA"]); expect(p.entryPoints).toEqual([{ kind: "provider", name: "com.acme.kit.Init", exposed: false, detail: "content://a&b", source: "AndroidManifest.xml (provider)" }]);
    expect(p.codeTree).toEqual([{ name: "com.acme.kit", classes: 2 }, { name: "com.acme.more", classes: 1 }, { name: "okhttp3", classes: 1 }]); expect(p.sdks.map((x) => x.name)).toEqual(["OkHttp"]); expect(p.facts.filter((f) => /abis|native/.test(f.key)).map((f) => [f.value, f.source])).toEqual([["arm64-v8a", "jni/"], ["1", "jni/"]]);
    expect(titles(p)).toEqual(["low: Asks for: take photos and record video"]); expect(p.limitations.join()).not.toMatch(/dex|install|compiled form/);
  });
  it("damaged parts are stated limits", () => {
    const p = read(zip({ ...aar, "AndroidManifest.xml": "no xml", "classes.jar": "x" })); expect(p.limitations.join("\n")).toMatch(/AndroidManifest\.xml could not be read.*\n.*classes\.jar could not be read/); expect(p.codeTree).toHaveLength(1);
    for (const name of ["AndroidManifest.xml", "classes.jar"] as const) for (const c of damaged(typeof aar[name] === "string" ? utf8(aar[name]) : aar[name], 150)) expect(() => read(zip({ ...aar, [name]: c }))).not.toThrow();
  });
});
