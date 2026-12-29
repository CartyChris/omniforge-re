/**
 * App packages: recognise one from its bytes (the file name only helps where the bytes cannot tell), read it, and hand its
 * contents to the normal source analysis. Works on bytes in memory, so it is the same in the browser, the desktop app and MCP.
 */
import { detectArchive, readArchive, readZip, safeEntryPath, stripCommonRoot, type ArchiveEntry, type ArchiveReadOptions, type ArchiveResult } from "../archive.js";
import { isDocumentFile } from "../documents.js";
import type { InputFile } from "../source.js";
import { analyzeAndroid } from "./android.js";
import { analyzeApple } from "./apple.js";
import { isAsar } from "./asar.js";
import { analyzeBrowserExtension, analyzeVsix, isBrowserExtension, isCrx, isVsix, parseCrx } from "./crx.js";
import { analyzeAppImage, analyzeDeb, analyzeRpm, analyzeSnapOrFlatpak, isAppImage, isDeb, isFlatpak, isRpm, isSnap } from "./deb.js";
import { analyzeDotnet, analyzeNuget, nuspecOf } from "./dotnet.js";
import { analyzeElectron, holdsElectron } from "./electron.js";
import { analyzeJvm } from "./jvm.js";
import { analyzePyc, analyzePython, isSdist, isWheel, isZipapp, pycVersion } from "./pyzip.js";
import { DEFAULT_NESTED_BYTES, keepNested, parseJson, plural, textOf } from "./shared.js";
import { emptyPackage, type PackageAnalysis, type PackageKind, type PackageOptions } from "./types.js";

export * from "./types.js";
export * from "./summary.js";
export { mergePackageAnalysis, redactPackage } from "./merge.js";
export { isAsar, parseAsar, readAsarFiles, type AsarEntry } from "./asar.js";

/** One app package can hold a few very large files (a whole Electron app in one app.asar), so the per-file cap is wider than for source archives. */
export const PACKAGE_LIMITS: ArchiveReadOptions = { maxTotalBytes: 400_000_000, maxEntryBytes: 300_000_000, maxEntries: 40_000 };

type Reading = [kind: PackageKind, label: string, read: () => PackageAnalysis | null];
/** A zipapp behind its "#!" line. Python writes offsets from the start of the file; files joined by hand count from the ZIP's own start. */
function readPrefixedZip(b: Uint8Array): ArchiveResult | null {
  if (b[0] !== 0x23 || b[1] !== 0x21) return null;
  const line = b.subarray(0, 512).indexOf(0x0a) + 1; if (!line || b[line] !== 0x50 || b[line + 1] !== 0x4b) return null;
  for (const zip of [b, b.subarray(line)]) try { const r = readZip(zip, PACKAGE_LIMITS); if (r.entries.some((e) => /^__main__\.pyc?$/.test(e.path))) return r; } catch { /* the other way of counting */ }
  return null;
}
const isClass = (name: string, b: Uint8Array) => /\.class$/i.test(name) && b[0] === 0xca && b[1] === 0xfe && b[2] === 0xba && b[3] === 0xbe;

/** Files that are packages by themselves, not ZIP or TAR archives. */
function bySignature(name: string, b: Uint8Array, opts: PackageOptions): Reading | null {
  const file = (path: string): ArchiveEntry[] => [{ path, bytes: b.length, data: b }]; const budget = opts.maxNestedBytes ?? DEFAULT_NESTED_BYTES;
  if (isAsar(b)) return ["electron", "Desktop app (Electron)", () => analyzeElectron(name, file(""), opts)];
  if (isCrx(b)) return ["chrome-extension", "Browser extension (Chrome)", () => {
    const crx = parseCrx(b), { entries, skipped } = readZip(crx.zip, PACKAGE_LIMITS); const p = analyzeBrowserExtension(name, entries, crx);
    const left = keepNested(p, entries, budget) + skipped.length; if (left) p.limitations.push(`${plural(left, "file")} skipped by the size limits.`);
    return p;
  }];
  if (isDeb(b)) return ["deb", "Debian package (.deb)", () => { const { analysis, files } = analyzeDeb(b, opts, name); return withElectron(analysis, name, files, opts); }];
  if (isRpm(b)) return ["rpm", "RPM package (.rpm)", () => { const { analysis, files } = analyzeRpm(b, opts); return withElectron(analysis, name, files, opts); }];
  if (isAppImage(b)) return ["appimage", "AppImage", () => analyzeAppImage(name, b)];
  if (isFlatpak(b) || isSnap(name, b)) return ["appimage", "Linux app bundle", () => analyzeSnapOrFlatpak(name, isFlatpak(b))];
  if (b[0] === 0x4d && b[1] === 0x5a) return ["dotnet", "Program or library (.NET)", () => analyzeDotnet(name, b)]; // null for a native program
  if (isClass(name, b)) return ["java", "Java class file", () => analyzeJvm(name, file(safeEntryPath(name) ?? "file.class"), opts)];
  if (/\.pyc$/i.test(name) && pycVersion(b)) return ["python", "Compiled Python file (.pyc)", () => analyzePyc(name, b)];
  return null;
}

const APP_PLIST = /^(?:[^/]+\/)?[^/]+\.app\/(?:Contents\/)?Info\.plist$/;
/** A zipped .app, also one that was zipped without its own folder. */
const isAppleApp = (entries: ArchiveEntry[]) => entries.some((e) => APP_PLIST.test(e.path)) || (entries.some((e) => e.path === "Contents/Info.plist") && entries.some((e) => e.path.startsWith("Contents/MacOS/")));
/** What is said about a package that is recognised, but whose reader found nothing to read. */
function unread(kind: PackageKind, label: string, why: string): PackageAnalysis { const p = emptyPackage(kind, label); p.limitations.push(`The package is damaged or incomplete: ${why}.`); return p; }
function isAndroid(name: string, entries: ArchiveEntry[]): boolean {
  const get = (p: string) => entries.find((e) => e.path === p); const manifest = get("AndroidManifest.xml");
  if (manifest && (manifest.data[0] === 3 || !!get("classes.dex") || !!get("resources.arsc") || !!get("classes.jar"))) return true; // a source tree holds the text form
  if (get("base/manifest/AndroidManifest.xml")) return true; // AAB
  if (!entries.some((e) => /^(?:splits\/|standalones\/)?[^/]+\.apk$/i.test(e.path))) return false;
  const xapk = get("manifest.json"); return !!get("toc.pb") || /\.(?:xapk|apks|apkm)$/i.test(name) || !!(xapk && parseJson(textOf(xapk.data))?.xapk_version);
}
function isJvm(name: string, entries: ArchiveEntry[]): boolean {
  if (/\.(?:jar|war|ear)$/i.test(name)) return true;
  return entries.some((e) => e.path === "META-INF/MANIFEST.MF") && entries.some((e) => /\.class$/i.test(e.path));
}

/** What a repository holds and a packed extension does not. A README alone says nothing: packed ones carry it too. */
function isRepository(entries: ArchiveEntry[]): boolean {
  const some = (re: RegExp) => entries.some((e) => re.test(e.path)), manifest = entries.find((e) => e.path === "package.json");
  if (some(/^META-INF\/(?:mozilla\.rsa|cose\.sig)$/i)) return false; // signed, so it was published like this
  return some(/^(?:\.github\/|\.gitignore$)/) || (some(/^README(?:\.\w+)?$/i) && some(/^src\//)) || !!(manifest && parseJson(textOf(manifest.data))?.scripts);
}
/** A browser extension, packed or as its repository. */
const browserExtension = (name: string, entries: ArchiveEntry[]): PackageAnalysis => ({ ...analyzeBrowserExtension(name, entries), ...(isRepository(entries) ? { repository: true } : {}) });

/** An extension zipped with the folder it lives in, or as VS Code installs it (package.json next to .vsixmanifest). `source`s name the files as they are in the ZIP. */
function extensionInFolder(name: string, all: ArchiveEntry[]): Reading | null {
  const entries = stripCommonRoot(all), folder = all[0]!.path.slice(0, all[0]!.path.length - entries[0]!.path.length), has = (p: string) => entries.some((e) => e.path === p);
  const moved = (p: PackageAnalysis, from = "") => { for (const list of [p.facts, p.permissions, p.entryPoints, p.signing, p.urls, p.findings]) for (const x of list) x.source = folder + x.source.slice(from.length); return p; };
  if (has(".vsixmanifest") && has("package.json")) return ["vscode-extension", "VS Code extension", () => moved(analyzeVsix(name, entries.map((e) => ({ ...e, path: `extension/${e.path}` }))), "extension/")];
  if (!folder) return null;
  if (isVsix(entries)) return ["vscode-extension", "VS Code extension", () => moved(analyzeVsix(name, entries))];
  return isBrowserExtension(entries) ? ["chrome-extension", "Browser extension", () => { const p = browserExtension(name, entries); return p.repository ? p : moved(p); }] : null; // a repository is read from its own top folder (readUpload)
}

/** Packages that are ordinary archives with known contents. Null for a plain archive, source code included. */
function byContents(name: string, b: Uint8Array, entries: ArchiveEntry[], opts: PackageOptions): Reading | null {
  if (isAndroid(name, entries)) return ["android", "Android app", () => analyzeAndroid(entries, b, opts) ?? unread("android", "Android app", "the app inside it could not be opened")];
  const ipa = entries.some((e) => /^Payload\/[^/]+\.app\//.test(e.path));
  if (ipa || isAppleApp(entries)) { const [kind, label]: [PackageKind, string] = ipa ? ["ios", "iOS app (IPA)"] : ["macos", "macOS app"]; return [kind, label, () => analyzeApple(entries, opts) ?? unread(kind, label, "it has no Info.plist")]; }
  if (isVsix(entries)) return ["vscode-extension", "VS Code extension", () => analyzeVsix(name, entries)];
  if (nuspecOf(entries)) return ["nuget", "NuGet package (.nupkg)", () => analyzeNuget(entries, opts)];
  if (isBrowserExtension(entries)) return ["chrome-extension", "Browser extension", () => browserExtension(name, entries)];
  if (isWheel(entries) || isZipapp(name, b, entries) || isSdist(entries)) return ["python", "Python package", () => analyzePython(name, b, entries)];
  if (holdsElectron(entries)) return ["electron", "Desktop app (Electron)", () => analyzeElectron(name, entries, opts)];
  if (isJvm(name, entries)) return ["java", "Java archive", () => analyzeJvm(name, entries, opts)];
  return entries.length ? extensionInFolder(name, entries) : null;
}

/** An Electron app inside another package (a Mac .app, a .deb): its findings join those of the outer package. */
function withElectron(p: PackageAnalysis, name: string, entries: ArchiveEntry[], opts: PackageOptions): PackageAnalysis {
  if (p.kind === "electron" || !holdsElectron(entries)) return p;
  const e = analyzeElectron(name, entries, opts); const have = new Set(p.facts.map((f) => f.key)), paths = new Set(p.nestedFiles.map((f) => f.path)), sdks = new Set(p.sdks.map((s) => s.name));
  return {
    ...p, name: p.name ?? e.name, facts: [...p.facts, ...e.facts.filter((f) => !have.has(f.key))], sdks: [...p.sdks.filter((s) => !(s.name === "Electron" && !s.version)), ...e.sdks.filter((s) => !sdks.has(s.name) || !p.sdks.find((x) => x.name === s.name)!.version)],
    entryPoints: [...p.entryPoints, ...e.entryPoints], urls: [...p.urls, ...e.urls], endpoints: [...p.endpoints, ...e.endpoints], dependencies: [...p.dependencies, ...e.dependencies], findings: [...p.findings, ...e.findings],
    nestedFiles: [...p.nestedFiles, ...e.nestedFiles.filter((f) => !paths.has(f.path))], limitations: [...p.limitations, ...e.limitations],
  };
}

/** Pass `archive` when the file was unpacked already, so it is not inflated twice. */
export type AnalyzePackageOptions = PackageOptions & { archive?: ArchiveResult };

/**
 * Null when the file is not an app package (then it is analysed as an archive or a plain file). A package that is recognised but
 * damaged gives an analysis that says so; only an abort throws.
 */
export async function analyzePackage(name: string, bytes: Uint8Array, opts: AnalyzePackageOptions = {}): Promise<PackageAnalysis | null> {
  if (isDocumentFile(name, bytes)) return null; // Word, Excel and the like are ZIPs inside, but documents
  let found = bySignature(name, bytes, opts); let archive = opts.archive; const prefixed = found ? null : readPrefixedZip(bytes);
  if (!found) {
    if (!archive && !detectArchive(bytes, name) && !prefixed) return null;
    try { archive ??= prefixed ?? readArchive(bytes, name, PACKAGE_LIMITS); } catch { return null; } // not a readable archive: the caller reports that
    found = byContents(name, bytes, archive.entries, opts);
  }
  if (!found) return null;
  const [kind, label, read] = found; let p: PackageAnalysis | null;
  try { p = read(); } catch (e) { p = emptyPackage(kind, label); p.limitations.push(`The package is damaged and could not be read: ${(e as Error).message}.`); }
  opts.signal?.throwIfAborted();
  if (p && archive) {
    p = withElectron(p, name, archive.entries, opts);
    if (prefixed) keepNested(p, archive.entries, opts.maxNestedBytes ?? DEFAULT_NESTED_BYTES);
    if (archive.skipped.length) p.limitations.push(`${plural(archive.skipped.length, "file")} in the package skipped by the size limits: ${archive.skipped.slice(0, 3).join("; ")}.`);
  }
  return p;
}

export interface Upload { inputs: InputFile[]; package?: PackageAnalysis; notes: string[] }

/**
 * Turn one uploaded file into what `investigateSource` takes. `whole` marks a file that was given on its own: only then can it be
 * an app package. Throws ArchiveError when an archive cannot be opened.
 */
export async function readUpload(path: string, bytes: Uint8Array, o: PackageOptions & { whole?: boolean } = {}): Promise<Upload> {
  const archive = !isDocumentFile(path, bytes) && detectArchive(bytes, path) ? readArchive(bytes, path, PACKAGE_LIMITS) : undefined;
  const pkg = o.whole ? await analyzePackage(path, bytes, { ...o, archive }) : null; const out: Upload = { inputs: [], notes: [], ...(pkg ? { package: pkg } : {}) };
  if (archive) {
    // a built package keeps its paths as they are, so evidence names the files a person finds when they unpack it
    out.inputs = (pkg && !pkg.repository ? archive.entries : stripCommonRoot(archive.entries)).map((e) => ({ path: e.path, data: e.data, origin: path, provenance: "user" }));
    if (archive.skipped.length && !pkg) out.notes.push(`${archive.skipped.length} archive entr${archive.skipped.length === 1 ? "y" : "ies"} skipped by safety limits (traversal, size, ratio).`);
  } else {
    const safe = safeEntryPath(path); if (safe) out.inputs.push({ path: safe, data: bytes, origin: "upload", provenance: "user" }); else out.notes.push(`Skipped unsafe path: ${path}`);
  }
  return out;
}
