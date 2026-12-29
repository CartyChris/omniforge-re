/**
 * Electron apps: an `.asar` on its own, or a zipped app folder that holds one. Reads the app's own package.json, the packages
 * it bundles, and (from the syntax tree of the main-process code) window security settings, IPC channels and the update feed.
 * Nothing is run, so settings that are computed at run time are not seen; the limitations say so.
 */
import { simple as walkSimple } from "acorn-walk";
import type { Node } from "acorn";
import { ArchiveError, type ArchiveEntry } from "../archive.js";
import { parseProgram } from "../parse-program.js";
import { parsePlist } from "../../hardware/devices/plist.js";
import { isAsar, readAsarFiles } from "./asar.js";
import { addDependency, addFact, clip, DEFAULT_NESTED_BYTES, findUrls, keepNested, parseJson, plural, record, str, textOf } from "./shared.js";
import { emptyPackage, type PackageAnalysis, type PackageOptions } from "./types.js";

export interface MainProcess {
  preload: string[];
  ipc: string[];
  schemes: string[];
  feeds: string[];
  /** Window settings switched away from Electron's safe defaults, with the line each was read on. */
  unsafe: { setting: string; line: number }[];
  /** Lines where shell.openExternal gets a value that is not a fixed address. */
  openExternal: number[];
}

const SHORT = 200;
/** A string that is fully written out in the code; undefined for anything computed. */
function literal(n: any): string | undefined {
  if (n?.type === "Literal" && typeof n.value === "string") return n.value;
  if (n?.type === "TemplateLiteral" && n.expressions.length === 0) return n.quasis[0]?.value?.cooked ?? undefined;
  return undefined;
}
/** true / false, also as minifiers write them (!0 / !1). */
function bool(n: any): boolean | undefined {
  if (n?.type === "Literal" && typeof n.value === "boolean") return n.value;
  if (n?.type === "UnaryExpression" && n.operator === "!" && n.argument?.type === "Literal" && typeof n.argument.value === "number") return !n.argument.value;
  return undefined;
}
const keyOf = (p: any): string | undefined => (p?.computed ? undefined : p?.key?.name ?? (typeof p?.key?.value === "string" ? p.key.value : undefined));
const propsOf = (o: any): any[] => (o?.type === "ObjectExpression" ? o.properties.filter((p: any) => p.type === "Property" || p.type === "ObjectProperty") : []);
const lastString = (n: any): string | undefined => literal(n) ?? (n?.type === "CallExpression" ? [...n.arguments].reverse().map(literal).find((x) => x !== undefined) : undefined);

const UNSAFE: [string, boolean][] = [["nodeIntegration", true], ["contextIsolation", false], ["webSecurity", false]];

/** Read one main-process file. Throws when the code cannot be parsed. */
export function readMainProcess(code: string): MainProcess {
  const out: MainProcess = { preload: [], ipc: [], schemes: [], feeds: [], unsafe: [], openExternal: [] };
  let ast: Node;
  try { ast = parseProgram(code, { sourceType: "module" }).ast; } catch { ast = parseProgram(code, { sourceType: "script" }).ast; }
  const alias = new Map<string, string>(); const calls: any[] = []; const prefs: any[] = [];
  walkSimple(ast, {
    // const { ipcMain: a } = require("electron")  /  import { ipcMain as a } from "electron"
    VariableDeclarator(n: any) { if (n.id?.type === "ObjectPattern") for (const p of n.id.properties) { const k = keyOf(p); if (k && p.value?.type === "Identifier") alias.set(p.value.name, k); } },
    ImportDeclaration(n: any) { for (const s of n.specifiers) if (s.type === "ImportSpecifier" && s.imported?.name) alias.set(s.local.name, s.imported.name); },
    CallExpression(n: any) { calls.push(n); },
    Property(n: any) { if (keyOf(n) === "webPreferences") prefs.push(n.value); },
  } as any);
  const lineAt = (pos: number) => { let l = 1; for (let i = code.indexOf("\n"); i >= 0 && i < pos; i = code.indexOf("\n", i + 1)) l++; return l; };
  const add = (list: string[], v: string | undefined) => { if (v && !list.includes(clip(v, SHORT)) && list.length < 500) list.push(clip(v, SHORT)); };
  for (const p of prefs) for (const prop of propsOf(p)) {
    const k = keyOf(prop);
    if (k === "preload") add(out.preload, lastString(prop.value));
    for (const [name, bad] of UNSAFE) if (k === name && bool(prop.value) === bad && out.unsafe.length < 50) out.unsafe.push({ setting: `${name}: ${bad}`, line: lineAt(prop.start) });
  }
  for (const c of calls) {
    const f = c.callee; if (f?.type !== "MemberExpression" || f.computed) continue;
    const method = f.property?.name, on = f.object?.type === "Identifier" ? alias.get(f.object.name) ?? f.object.name : f.object?.type === "MemberExpression" && !f.object.computed ? f.object.property?.name : undefined;
    const arg = c.arguments[0];
    if (on === "ipcMain" && ["handle", "handleOnce", "on", "once"].includes(method)) add(out.ipc, literal(arg));
    else if (method === "setAsDefaultProtocolClient") add(out.schemes, literal(arg));
    else if (method === "setFeedURL") add(out.feeds, literal(arg) ?? literal(propsOf(arg).find((p) => keyOf(p) === "url")?.value));
    else if (method === "openExternal" && arg && literal(arg) === undefined && out.openExternal.length < 50) out.openExternal.push(lineAt(c.start));
  }
  return out;
}

/** The version stamped in the program itself ("… Electron/30.0.6 …"), as its user-agent text. */
export function electronVersionIn(b: Uint8Array): string | undefined {
  const needle = [0x45, 0x6c, 0x65, 0x63, 0x74, 0x72, 0x6f, 0x6e, 0x2f]; // "Electron/"
  for (let i = b.indexOf(0x45); i >= 0; i = b.indexOf(0x45, i + 1)) {
    if (!needle.every((x, j) => b[i + j] === x)) continue;
    const m = /^\d{1,3}\.\d{1,3}\.\d{1,3}(?:-(?:alpha|beta|nightly)\.\d{1,8})?/.exec(textOf(b.subarray(i + 9, i + 48)));
    if (m) return m[0];
  }
  return undefined;
}

const VERSION = /^v?(\d{1,3}\.\d{1,3}\.\d{1,3}(?:-[\w.]{1,30})?)\s*$/;
function runtimeVersion(entries: ArchiveEntry[]): { version: string; source: string } | undefined {
  for (const e of entries) {
    if (/(?:^|\/)version$/.test(e.path) && e.bytes < 100) { const m = VERSION.exec(textOf(e.data)); if (m) return { version: m[1]!, source: e.path }; }
    if (/Electron Framework\.framework\/(?:Versions\/[^/]+\/)?Resources\/Info\.plist$/.test(e.path)) {
      try { const v = str(record(parsePlist(textOf(e.data))).CFBundleVersion); if (v) return { version: v, source: `${e.path} (CFBundleVersion)` }; } catch { /* a binary plist: the program's own text is tried next */ }
    }
  }
  for (const e of entries) if (e.bytes > 1_000_000 && !/\.(?:asar|pak|dat|bin|node)$/i.test(e.path)) { const v = electronVersionIn(e.data); if (v) return { version: v, source: `${e.path} (text in the program)` }; }
  return undefined;
}

const IS_APP_ASAR = /(?:^|\/)(?:resources\/)?app(?:-[\w.]+)?\.asar$/i;
const UNPACKED = /^(.*(?:^|\/)resources\/app\/)package\.json$/i;
export const holdsElectron = (entries: ArchiveEntry[]): boolean => entries.some((e) => (IS_APP_ASAR.test(e.path) && isAsar(e.data)) || (UNPACKED.test(e.path) && !!parseJson(textOf(e.data))?.main));

interface AppRoot { prefix: string; files: ArchiveEntry[]; skipped: string[]; inArchive: boolean }
function appRoots(p: PackageAnalysis, entries: ArchiveEntry[]): AppRoot[] {
  const roots: AppRoot[] = [];
  for (const e of entries) {
    if (roots.length >= 4) break;
    if ((e.path === "" || IS_APP_ASAR.test(e.path)) && isAsar(e.data)) {
      try { roots.push({ prefix: e.path ? `${e.path}/` : "", ...readAsarFiles(e.data, { maxFileBytes: 25_000_000, maxFiles: 100_000, maxTotal: 400_000_000, want: (f) => TEXTY.test(f) }), inArchive: true }); }
      catch (err) { p.limitations.push(`${e.path || "The archive"} could not be read: ${(err as ArchiveError).message}.`); }
    } else {
      const base = UNPACKED.exec(e.path)?.[1];
      if (base) roots.push({ prefix: base, files: entries.filter((x) => x.path.startsWith(base)).map((x) => ({ ...x, path: x.path.slice(base.length) })), skipped: [], inArchive: false });
    }
  }
  return roots;
}
const TEXTY = /\.(?:[cm]?[jt]sx?|json|html?|css|ya?ml|xml|toml|md|txt|cfg|ini|conf|properties|sh|py)$/i;
const MODULE_MANIFEST = /(?:^|\/)node_modules\/((?:@[^/]+\/)?[^/]+)\/package\.json$/;
const WORTH_PARSING = /ipcMain|webPreferences|openExternal|setFeedURL|setAsDefaultProtocolClient/;

const FINDINGS: Record<string, { severity: "high" | "medium"; title: string; detail: string }> = {
  "nodeIntegration: true": { severity: "high", title: "Web pages in this app can use Node.js", detail: "A window is created with nodeIntegration: true. Any script that gets into that page (a cross-site scripting bug, a hijacked CDN) can read files and start programs. Use a preload script with contextBridge instead." },
  "contextIsolation: false": { severity: "high", title: "Page scripts share a world with the preload script", detail: "A window is created with contextIsolation: false, so a page can reach and change what the preload script uses. Leave it on (Electron's default since version 12)." },
  "webSecurity: false": { severity: "high", title: "The same-origin policy is switched off", detail: "A window is created with webSecurity: false: a page there can read other sites' answers and load insecure content." },
};

/** `entries`: the files of the zipped app, or one entry with an empty path for a bare .asar. */
export function analyzeElectron(name: string, entries: ArchiveEntry[], opts: PackageOptions = {}): PackageAnalysis {
  const p = emptyPackage("electron", "Desktop app (Electron)");
  const roots = appRoots(p, entries);
  const rt = runtimeVersion(entries);
  p.sdks.push({ name: "Electron", category: "framework", version: rt?.version, confidence: "high", source: rt?.source ?? (roots[0]?.prefix.replace(/\/$/, "") || name) });
  if (rt) addFact(p, "electronVersion", "Electron version", rt.version, rt.source);
  else p.limitations.push("The Electron version is stored in the program next to the archive, which is not part of this file.");
  const budget = opts.maxNestedBytes ?? DEFAULT_NESTED_BYTES;
  const unsafe = new Map<string, string[]>(); const external: string[] = []; let parsed = 0, unparsed: string[] = [], overBudget = 0, bundledFiles = 0;

  for (const { prefix, files, skipped, inArchive } of roots) {
    const at = (f: string) => `${prefix}${f}`;
    const manifest = files.find((f) => f.path === "package.json"); const pkg = manifest ? parseJson(textOf(manifest.data)) : null;
    if (!pkg) p.limitations.push(`${at("package.json")} is missing or not valid JSON, so the app's name, version and entry file are unknown.`);
    else {
      p.name ??= str(pkg.productName) ?? str(pkg.name);
      addFact(p, "id", "Package name", pkg.name, `${at("package.json")} (name)`);
      addFact(p, "name", "App name", pkg.productName, `${at("package.json")} (productName)`);
      addFact(p, "version", "Version", pkg.version, `${at("package.json")} (version)`);
      addFact(p, "description", "Description", pkg.description, `${at("package.json")} (description)`);
      const main = str(pkg.main) ?? "index.js";
      p.entryPoints.push({ kind: "main", name: clip(main), exposed: false, detail: "The file Electron starts first", source: `${at("package.json")} (main)` });
    }
    // what is really inside node_modules, with exact versions (the app's own package.json only states ranges)
    for (const f of files) {
      const m = MODULE_MANIFEST.exec(f.path); const j = m && f.bytes < 500_000 ? parseJson(textOf(f.data)) : null;
      if (m && j && str(j.version) && (j.name === undefined || j.name === m[1])) addDependency(p, { name: m[1]!, version: str(j.version), ecosystem: "npm", source: at(f.path) });
    }
    const own = files.filter((f) => !/(?:^|\/)node_modules\//.test(f.path)); bundledFiles += files.length - own.length;
    let bytes = 0;
    for (const f of own) {
      if (!/\.[cm]?js$/i.test(f.path) || opts.signal?.aborted) continue;
      const code = textOf(f.data, 25_000_000);
      if (f.bytes > 1_500_000) for (const url of findUrls(code)) p.urls.push({ url, source: at(f.path) }); // too big for the source analysis, which finds the rest
      if (!WORTH_PARSING.test(code)) continue;
      if (f.bytes > 8_000_000 || (bytes += f.bytes) > 40_000_000 || parsed >= 400) { unparsed.push(at(f.path)); continue; }
      let mp: MainProcess;
      try { mp = readMainProcess(code); parsed++; } catch { unparsed.push(at(f.path)); continue; }
      for (const x of mp.preload) addFact(p, "preload", "Preload script", x, at(f.path));
      for (const x of mp.ipc) {
        p.entryPoints.push({ kind: "ipc", name: x, exposed: false, detail: "Message the app's windows can send to the main process", source: at(f.path) });
        p.endpoints.push({ url: `ipc://${x}`, kind: "unknown", foundIn: at(f.path), source: at(f.path) });
      }
      for (const x of mp.schemes) p.entryPoints.push({ kind: "url-scheme", name: `${x}://`, exposed: true, detail: "Links of this kind open the app", source: at(f.path) });
      for (const x of mp.feeds) updateFeed(p, x, at(f.path));
      for (const u of mp.unsafe) unsafe.set(u.setting, [...(unsafe.get(u.setting) ?? []), `${at(f.path)}:${u.line}`]);
      external.push(...mp.openExternal.map((l) => `${at(f.path)}:${l}`));
    }
    if (inArchive) overBudget += keepNested(p, own.map((f) => ({ ...f, path: at(f.path) })), budget);
    const lost = skipped.filter((s) => !/\(unpacked;/.test(s));
    if (lost.length) p.limitations.push(`${plural(lost.length, "file")} in ${prefix.replace(/\/$/, "") || name} skipped: ${lost.slice(0, 3).map((s) => clip(s, 120)).join("; ")}.`);
    if (skipped.length > lost.length) p.limitations.push(`${plural(skipped.length - lost.length, "file")} of the archive ${skipped.length - lost.length === 1 ? "is" : "are"} stored next to it (app.asar.unpacked) and not part of it.`);
  }

  for (const e of entries) if (/(?:^|\/)app-update\.yml$/.test(e.path)) {
    const yml = textOf(e.data, 20_000); const get = (k: string) => new RegExp(`^${k}:[ \\t]*['"]?([^'"\\r\\n]{1,300})`, "m").exec(yml)?.[1]?.trim();
    const provider = get("provider"), url = get("url") ?? (provider === "github" && get("owner") && get("repo") ? `https://github.com/${get("owner")}/${get("repo")}/releases` : undefined);
    if (url) updateFeed(p, url, e.path);
  }
  for (const [setting, where] of unsafe) { const f = FINDINGS[setting]!; p.findings.push({ area: "security", severity: f.severity, title: f.title, detail: `${f.detail}\nSeen in: ${where.slice(0, 8).join(", ")}`, source: where[0]! }); }
  if (external.length) p.findings.push({ area: "security", severity: "medium", title: "Opens addresses that are worked out while it runs", detail: `shell.openExternal gets a value that is not fixed in the code. If a page can influence it, file: or custom-protocol links can start programs. Check that only https: addresses pass.\nSeen in: ${external.slice(0, 8).join(", ")}`, source: external[0]! });
  if (bundledFiles) p.limitations.push(`${plural(bundledFiles, "file")} inside node_modules ${bundledFiles === 1 ? "was" : "were"} used only to list the bundled packages and their versions.`);
  if (overBudget) p.limitations.push(`${plural(overBudget, "file")} did not fit the reading budget and ${overBudget === 1 ? "was" : "were"} not analysed.`);
  if (unparsed.length) p.limitations.push(`Window settings and IPC channels were not read from ${plural(unparsed.length, "file")} (too large or not parsable): ${unparsed.slice(0, 3).join(", ")}.`);
  if (roots.length) p.limitations.push("Window settings, IPC channels and update addresses are read from the code as written; values worked out while the app runs are not seen.");
  return p;
}

function updateFeed(p: PackageAnalysis, url: string, source: string) {
  addFact(p, "updateFeed", "Update address", url, source); p.urls.push({ url, source });
  if (/^http:\/\/(?!localhost|127\.0\.0\.1)/i.test(url)) p.findings.push({ area: "security", severity: "high", title: "Updates are fetched without encryption", detail: "The update address starts with http://. Someone on the same network could answer it with their own file.", source });
}
