/**
 * Browser extensions (Chrome .crx, Firefox .xpi, zipped folders) and VS Code extensions (.vsix): what they may do, where they
 * run and who can talk to them, all from the manifest. Signatures are noted, never verified.
 */
import { sha256 } from "@noble/hashes/sha2.js";
import { Reader } from "../../binary/bytes.js";
import { ArchiveError, type ArchiveEntry } from "../archive.js";
import { addFact, clip, parseJson, plural, record, str, strings, textOf } from "./shared.js";
import { emptyPackage, type PackageAnalysis, type PackagePermission } from "./types.js";

/* ---------------- CRX container ---------------- */

export interface Crx { version: 2 | 3; /** The 32-letter extension id. */ id?: string; proofs: number; zip: Uint8Array }

export const isCrx = (b: Uint8Array): boolean => b.length > 12 && b[0] === 0x43 && b[1] === 0x72 && b[2] === 0x32 && b[3] === 0x34; // "Cr24"
const idOf = (first16: Uint8Array) => [...first16].map((x) => String.fromCharCode(97 + (x >> 4), 97 + (x & 15))).join("");

/** Length-delimited fields of a protobuf message (the only kind the CRX3 header uses). */
function* lenFields(b: Uint8Array): Generator<[number, Uint8Array]> {
  const r = new Reader(b); let o = 0;
  for (let n = 0; o < b.length && n < 1000; n++) {
    const [tag, a] = r.uleb(o); const [len, c] = r.uleb(o + a);
    if (tag % 8 !== 2) return; // another wire type: not a header Chrome writes
    yield [Math.floor(tag / 8), r.slice(o + a + c, len)]; o += a + c + len;
  }
}

export function parseCrx(b: Uint8Array): Crx {
  if (!isCrx(b)) throw new ArchiveError("Not a CRX file");
  const r = new Reader(b); const version = r.u32(4);
  if (version === 2 && b.length >= 16) {
    const key = r.u32(8), start = 16 + key + r.u32(12);
    if (start > b.length) throw new ArchiveError("CRX header is truncated");
    return { version: 2, id: key ? idOf(sha256(b.subarray(16, 16 + key)).subarray(0, 16)) : undefined, proofs: key ? 1 : 0, zip: b.subarray(start) };
  }
  if (version !== 3) throw new ArchiveError(`CRX version ${version} is not known`);
  const size = r.u32(8), start = 12 + size;
  if (start > b.length) throw new ArchiveError("CRX header is truncated");
  let id: string | undefined, proofs = 0;
  try {
    for (const [field, data] of lenFields(b.subarray(12, start))) {
      if (field === 2 || field === 3) proofs++;
      if (field === 10000) for (const [f, v] of lenFields(data)) if (f === 1 && v.length === 16) id = idOf(v);
    }
  } catch { /* a damaged signature block: the ZIP behind it is still readable */ }
  return { version: 3, id, proofs, zip: b.subarray(start) };
}

/* ---------------- permissions in plain words ---------------- */

type Perm = [meaning: string, sensitive?: true];
const PERMISSIONS: Record<string, Perm> = {
  activeTab: ["Read and change the current page when you click the extension"], alarms: ["Run code on a timer"], audioCapture: ["Record from the microphone", true],
  background: ["Keep running when the browser window is closed"], bookmarks: ["Read and change your bookmarks", true], browsingData: ["Delete browsing history, cookies and cache", true],
  certificateProvider: ["Supply certificates for sign-in"], clipboardRead: ["Read what you copied", true], clipboardWrite: ["Put text on the clipboard"], contentSettings: ["Change site settings such as cookies, camera and JavaScript", true],
  contextMenus: ["Add items to the right-click menu"], menus: ["Add items to the right-click menu"], cookies: ["Read and change cookies, including sign-in cookies, on the sites it can access", true],
  debugger: ["Attach the browser's debugger to any tab: read and change everything on it, network traffic included", true], declarativeContent: ["React to the page you are on"],
  declarativeNetRequest: ["Block or redirect requests by fixed rules"], declarativeNetRequestWithHostAccess: ["Block, redirect or change requests on the sites it can access"], declarativeNetRequestFeedback: ["See which requests its rules matched"],
  desktopCapture: ["Record the screen, a window or a tab", true], devtools: ["Add a panel to the developer tools"], dns: ["Look up host names"], downloads: ["Start, read and manage downloads", true], "downloads.open": ["Open downloaded files", true],
  enterprise: ["Use settings of managed devices"], fontSettings: ["Change fonts"], gcm: ["Receive push messages"], geolocation: ["Read your location", true], history: ["Read and change your browsing history", true],
  identity: ["Sign you in with your browser account"], "identity.email": ["Read the e-mail address of your browser account", true], idle: ["See whether you are active"], management: ["List, switch off and remove other extensions", true],
  nativeMessaging: ["Talk to programs installed on your computer", true], notifications: ["Show notifications"], offscreen: ["Run a hidden page"], pageCapture: ["Save whole pages", true], power: ["Keep the computer awake"],
  printing: ["Print"], privacy: ["Change privacy settings", true], processes: ["See the browser's processes"], proxy: ["Send all your traffic through a server of its choice", true], readingList: ["Read and change your reading list"],
  scripting: ["Put scripts into the pages it can access"], search: ["Use your search engine"], sessions: ["Read recently closed tabs and tabs from your other devices", true], sidePanel: ["Show a side panel"], storage: ["Store its own data"],
  unlimitedStorage: ["Store any amount of data"], "system.cpu": ["Read processor details"], "system.display": ["Read screen details"], "system.memory": ["Read memory details"], "system.storage": ["See connected drives"],
  tabCapture: ["Record a tab's picture and sound", true], tabGroups: ["Read and change tab groups"], tabs: ["See the address and title of every open tab", true], tabHide: ["Hide tabs"], topSites: ["See your most visited sites", true], tts: ["Read text aloud"], ttsEngine: ["Provide a voice"],
  userScripts: ["Run scripts that you or it supply on pages", true], vpnProvider: ["Provide a VPN", true], videoCapture: ["Use the camera", true], wallpaper: ["Change the wallpaper"], webNavigation: ["See every page you open", true], webRequest: ["Watch the network requests of the sites it can access", true],
  webRequestBlocking: ["Hold, change or block network requests before they are sent", true], webRequestAuthProvider: ["Answer sign-in prompts of proxies and servers", true], theme: ["Change the browser's look"], find: ["Search in pages"], captivePortal: ["See whether a network sign-in page is active"],
};
const EVERY_SITE = /^(?:<all_urls>|(?:\*|https?):\/\/\*\/.*)$/;
const isHost = (s: string) => s === "<all_urls>" || s.includes("://");
export const isEverySite = (pattern: string): boolean => EVERY_SITE.test(pattern);

function hostPermission(pattern: string, source: string, later: boolean): PackagePermission {
  const all = isEverySite(pattern); const when = later ? "Can ask later to: " : "";
  return { name: clip(pattern, 200), meaning: `${when}${all ? "Read and change everything on every website you visit" : `Read and change pages on ${clip(pattern.replace(/^[^:]*:\/\//, "").replace(/\/.*$/, ""), 120) || clip(pattern, 120)}`}`, risk: all ? "sensitive" : "normal", source };
}
function apiPermission(name: string, source: string, later: boolean): PackagePermission {
  const known = Object.hasOwn(PERMISSIONS, name) ? PERMISSIONS[name] : undefined; const when = later ? "Can ask later to: " : "";
  return { name: clip(name, 200), meaning: known ? when + known[0] : `${when}Not described here; look it up in the browser's documentation`, risk: known?.[1] ? "sensitive" : "normal", source };
}

/* ---------------- browser extensions ---------------- */

/** manifest.json as browsers accept it: a byte-order mark and whole-line comments are allowed. */
function readManifest(text: string): Record<string, unknown> | null {
  return parseJson(text) ?? parseJson(text.replace(/^[ \t]*\/\/.*$/gm, ""));
}
export function isBrowserExtension(entries: ArchiveEntry[]): boolean {
  const m = entries.find((e) => e.path === "manifest.json");
  return !!m && typeof readManifest(textOf(m.data))?.manifest_version === "number";
}

const API_FINDINGS: Record<string, { severity: "high" | "medium"; title: string; detail: string }> = {
  debugger: { severity: "high", title: "Can attach the debugger to any tab", detail: "The debugger permission gives full control of a page: its content, input and network traffic. Few extensions outside developer tools need it." },
  nativeMessaging: { severity: "medium", title: "Talks to a program on the computer", detail: "With nativeMessaging the extension exchanges messages with an installed program, which runs outside the browser's sandbox. Check which program and what it accepts." },
  webRequestBlocking: { severity: "medium", title: "Can change network requests before they are sent", detail: "webRequestBlocking lets the extension hold, rewrite or block requests, including their headers." },
};

export function analyzeBrowserExtension(name: string, entries: ArchiveEntry[], crx?: Crx): PackageAnalysis {
  const file = entries.find((e) => e.path === "manifest.json"); const m = file ? readManifest(textOf(file.data)) : null;
  const gecko = record(record(m?.browser_specific_settings ?? m?.applications).gecko);
  const signed = entries.find((e) => /^META-INF\/(?:mozilla\.rsa|cose\.sig)$/i.test(e.path));
  const firefox = !crx && (/\.xpi$/i.test(name) || !!signed || (!!str(gecko.id) && !m?.minimum_chrome_version));
  const p = emptyPackage(firefox ? "firefox-extension" : "chrome-extension", firefox ? "Browser extension (Firefox)" : "Browser extension (Chrome)");
  const src = (f: string) => `manifest.json (${f})`;
  if (crx) {
    addFact(p, "id", "Extension id", crx.id, "CRX header");
    addFact(p, "crxVersion", "Package format", `CRX${crx.version}`, "CRX header");
    if (crx.proofs) p.signing.push({ scheme: `CRX${crx.version} (${plural(crx.proofs, "signature")})`, verified: false, source: "CRX header" });
  }
  if (signed) p.signing.push({ scheme: "Mozilla add-on signature", verified: false, source: signed.path });
  if (!m) { p.limitations.push("manifest.json is missing or not valid JSON, so permissions and scripts are unknown."); return p; }

  p.name = message(m.name, m, entries) ?? undefined;
  addFact(p, "name", "Name", p.name, src("name"));
  if (firefox) addFact(p, "id", "Extension id", gecko.id, src("browser_specific_settings"));
  addFact(p, "version", "Version", m.version, src("version"));
  addFact(p, "manifestVersion", "Manifest version", m.manifest_version, src("manifest_version"));
  addFact(p, "description", "Description", message(m.description, m, entries), src("description"));
  addFact(p, "minBrowser", "Oldest browser version", m.minimum_chrome_version ?? gecko.strict_min_version, src(m.minimum_chrome_version ? "minimum_chrome_version" : "browser_specific_settings"));
  addFact(p, "updateUrl", "Update address", m.update_url, src("update_url"));
  for (const k of ["homepage_url", "update_url"]) if (str(m[k])) p.urls.push({ url: str(m[k])!, source: src(k) });

  const seen = new Set<string>(); const hosts: string[] = [];
  for (const [field, later] of [["permissions", false], ["host_permissions", false], ["optional_permissions", true], ["optional_host_permissions", true]] as const)
    for (const x of strings(m[field])) { if (seen.has(x)) continue; seen.add(x); if (isHost(x)) { if (!later) hosts.push(x); p.permissions.push(hostPermission(x, src(field), later)); } else p.permissions.push(apiPermission(x, src(field), later)); }

  const scripts = Array.isArray(m.content_scripts) ? m.content_scripts.slice(0, 200).map(record) : []; let everywhere = hosts.some(isEverySite) ? src(strings(m.host_permissions).some(isEverySite) ? "host_permissions" : "permissions") : "";
  for (const c of scripts) {
    const matches = strings(c.matches); const files = [...strings(c.js), ...strings(c.css)];
    if (matches.some(isEverySite)) everywhere ||= src("content_scripts");
    p.entryPoints.push({ kind: "content-script", name: clip(files.join(", ") || "(no files)"), exposed: true, detail: clip(`Runs in pages on ${matches.join(", ") || "no sites"}${c.all_frames === true ? ", frames included" : ""}${c.world === "MAIN" ? ", in the page's own world" : ""}`), source: src("content_scripts") });
  }
  const bg = record(m.background);
  for (const f of [str(bg.service_worker), str(bg.page), ...strings(bg.scripts)]) if (f) p.entryPoints.push({ kind: "background", name: clip(f), exposed: false, detail: bg.service_worker ? "Background service worker" : "Background page", source: src("background") });
  for (const [k, v] of Object.entries(record(m.commands)).slice(0, 100)) { const key = record(record(v).suggested_key); p.entryPoints.push({ kind: "command", name: clip(k, 120), exposed: false, detail: clip([message(record(v).description, m, entries), str(key.default)].filter(Boolean).join(" · ")) || undefined, source: src("commands") }); }

  const ext = record(m.externally_connectable); const sites = strings(ext.matches), ids = strings(ext.ids);
  if (sites.length || ids.length) {
    p.entryPoints.push({ kind: "extension", name: "externally_connectable", exposed: true, detail: clip(`Accepts messages from ${[...sites, ...ids.map((i) => (i === "*" ? "every extension" : `extension ${i}`))].join(", ")}`), source: src("externally_connectable") });
    if (sites.some((s) => isEverySite(s) || /:\/\/\*\.[^./]+\//.test(s)) || sites.some((s) => s.startsWith("http://"))) p.findings.push({ area: "security", severity: "medium", title: "Accepts messages from a wide set of websites", detail: `externally_connectable lists ${clip(sites.join(", "))}. A page there, or someone changing an unencrypted one, can send the extension messages. Check that it validates the sender.`, source: src("externally_connectable") });
  }

  const csp = (str(m.content_security_policy) ?? str(record(m.content_security_policy).extension_pages))?.slice(0, 5000);
  addFact(p, "csp", "Content security policy", csp, src("content_security_policy"));
  if (csp && /'unsafe-eval'/.test(csp)) p.findings.push({ area: "security", severity: "medium", title: "The extension's own pages may run text as code", detail: "Its content security policy allows 'unsafe-eval', so injected text can become code with the extension's permissions.", source: src("content_security_policy") });
  if (csp && /script-src[^;]*\bhttps?:/.test(csp)) p.findings.push({ area: "security", severity: "medium", title: "Loads scripts from the web into its own pages", detail: "Its content security policy allows script addresses outside the package. What runs there can change after review.", source: src("content_security_policy") });

  const war = Array.isArray(m.web_accessible_resources) ? m.web_accessible_resources.slice(0, 200) : [];
  const warFiles = war.flatMap((w) => (typeof w === "string" ? [w] : strings(record(w).resources))); const warOpen = war.some((w) => typeof w === "string" || strings(record(w).matches).some(isEverySite));
  if (warFiles.length) {
    addFact(p, "webAccessible", "Files that websites can load", warFiles.join(", "), src("web_accessible_resources"));
    if (warOpen) p.findings.push({ area: "security", severity: "low", title: "Any website can load files of this extension", detail: `${plural(warFiles.length, "file pattern")} in web_accessible_resources open to every site. Sites can use this to see that the extension is installed.`, source: src("web_accessible_resources") });
  }

  if (everywhere) p.findings.push({ area: "security", severity: "medium", title: "Can read and change every website", detail: "Its site access or its content scripts cover all addresses, so it sees what you read and type everywhere, sign-in pages included.", source: everywhere });
  for (const x of strings(m.permissions)) if (Object.hasOwn(API_FINDINGS, x)) p.findings.push({ area: "security", ...API_FINDINGS[x]!, source: src("permissions") });
  return p;
}

/** Text that may be a `__MSG_key__` placeholder, looked up in the extension's default language. */
function message(v: unknown, m: Record<string, unknown>, entries: ArchiveEntry[]): string | undefined {
  const s = str(v); const key = s && /^__MSG_([\w@]{1,100})__$/.exec(s)?.[1]?.toLowerCase();
  if (!key) return s;
  const e = entries.find((x) => x.path === `_locales/${str(m.default_locale) ?? "en"}/messages.json`); const all = e ? readManifest(textOf(e.data)) : null;
  for (const [k, t] of Object.entries(all ?? {})) if (k.toLowerCase() === key) return str(record(t).message) ?? s;
  return s;
}

/* ---------------- VS Code extensions ---------------- */

export const isVsix = (entries: ArchiveEntry[]): boolean => entries.some((e) => e.path === "extension/package.json") && entries.some((e) => e.path === "extension.vsixmanifest" || e.path === "[Content_Types].xml");

export function analyzeVsix(name: string, entries: ArchiveEntry[]): PackageAnalysis {
  const p = emptyPackage("vscode-extension", "VS Code extension"); const path = "extension/package.json"; const src = (f: string) => `${path} (${f})`;
  const file = entries.find((e) => e.path === path); const m = file ? parseJson(textOf(file.data)) : null;
  const sig = entries.find((e) => /^\.signature\.p7s$|^\.signature\.manifest$/.test(e.path));
  if (sig) p.signing.push({ scheme: "Marketplace signature", verified: false, source: sig.path });
  if (!m) { p.limitations.push(`${path} is not valid JSON, so ${name} could not be described.`); return p; }
  const nls = parseJson(textOf(entries.find((e) => e.path === "extension/package.nls.json")?.data ?? new Uint8Array(0)));
  const text = (v: unknown) => { const s = str(v); const k = s && /^%([^%]{1,200})%$/.exec(s)?.[1]; return k && nls && Object.hasOwn(nls, k) ? str(nls[k]) ?? str(record(nls[k]).message) ?? s : s; };
  p.name = text(m.displayName) ?? str(m.name);
  addFact(p, "id", "Extension id", str(m.publisher) && str(m.name) ? `${m.publisher}.${m.name}` : m.name, src("publisher, name"));
  addFact(p, "name", "Name", p.name, src("displayName")); addFact(p, "version", "Version", m.version, src("version"));
  addFact(p, "description", "Description", text(m.description), src("description")); addFact(p, "minEditor", "VS Code version it needs", record(m.engines).vscode, src("engines"));
  for (const [k, what] of [["main", "Runs in VS Code's extension process, with the same access to files and programs as you"], ["browser", "Runs in VS Code for the web"]] as const) if (str(m[k])) p.entryPoints.push({ kind: "main", name: clip(str(m[k])!), exposed: false, detail: what, source: src(k) });

  const activation = strings(m.activationEvents);
  addFact(p, "activation", "Starts on", activation.join(", "), src("activationEvents"));
  if (activation.includes("*")) p.findings.push({ area: "performance", severity: "low", title: "Starts with every VS Code window", detail: "The activation event * runs the extension at every start, whether it is needed or not.", source: src("activationEvents") });
  if (activation.some((a) => a.startsWith("onUri"))) p.entryPoints.push({ kind: "deep-link", name: `vscode://${str(m.publisher) ?? "?"}.${str(m.name) ?? "?"}`, exposed: true, detail: "Links of this kind open the extension", source: src("activationEvents") });

  const contributes = record(m.contributes);
  const adds = Object.entries(contributes).slice(0, 100).map(([k, v]) => { const n = Array.isArray(v) ? v.length : Object.keys(record(v)).length; return `${k} (${n})`; });
  addFact(p, "contributes", "Adds to VS Code", adds.join(", "), src("contributes"));
  for (const c of (Array.isArray(contributes.commands) ? contributes.commands : []).slice(0, 300).map(record)) if (str(c.command)) p.entryPoints.push({ kind: "command", name: clip(str(c.command)!, 200), exposed: false, detail: text(c.title), source: src("contributes.commands") });
  addFact(p, "needsExtensions", "Other extensions it needs", [...strings(m.extensionDependencies), ...strings(m.extensionPack)].join(", "), src("extensionDependencies, extensionPack"));
  const trust = record(record(m.capabilities).untrustedWorkspaces);
  addFact(p, "untrustedWorkspaces", "In folders you have not trusted", typeof trust.supported === "boolean" ? (trust.supported ? "Runs" : "Switched off") : trust.supported === "limited" ? `Runs with limits${str(trust.description) ? `: ${trust.description}` : ""}` : undefined, src("capabilities"));
  p.limitations.push("VS Code extensions have no permission list: the code can do anything you can do on this computer.");
  return p;
}
