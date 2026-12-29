/** Python: wheels, eggs and source distributions (their METADATA), zipapps (.pyz) and single .pyc files. */
import { Reader } from "../../binary/bytes.js";
import type { ArchiveEntry } from "../archive.js";
import { addDependency, addFact, clip, plural, textOf } from "./shared.js";
import { emptyPackage, type PackageAnalysis } from "./types.js";

/** First "magic" number each release used; later numbers up to the next line belong to the same release (the list in importlib/_bootstrap_external.py). */
const MAGIC: [number, string][] = [[3111, "3.0"], [3141, "3.1"], [3160, "3.2"], [3190, "3.3"], [3250, "3.4"], [3320, "3.5"], [3360, "3.6"], [3390, "3.7"], [3400, "3.8"], [3420, "3.9"], [3430, "3.10"], [3450, "3.11"], [3500, "3.12"], [3550, "3.13"], [3600, "3.14"], [3650, "3.15"], [3700, ""]];
const MAGIC2: Record<number, string> = { 62131: "2.5", 62161: "2.6", 62211: "2.7" };

/** Python release that wrote a .pyc file, from its first four bytes; undefined when they are not a known mark. */
export function pycVersion(b: Uint8Array): string | undefined {
  if (b.length < 16 || b[2] !== 0x0d || b[3] !== 0x0a) return undefined;
  const n = b[0]! | (b[1]! << 8);
  return MAGIC2[n] ?? ([...MAGIC].reverse().find(([from]) => n >= from)?.[1] || undefined);
}

/** `Key: value` headers of METADATA / PKG-INFO, repeated keys kept; the text after the blank line is the long description. */
export function parseMetadata(text: string): Map<string, string[]> {
  const out = new Map<string, string[]>();
  for (const line of text.split(/\r?\n/).slice(0, 5000)) {
    if (!line) break;
    const m = /^([A-Za-z][\w-]{0,60}):[ \t]*(.*)$/.exec(line); if (m) { const k = m[1]!.toLowerCase(); out.set(k, [...(out.get(k) ?? []), m[2]!.trim()]); }
  }
  return out;
}

/** `requests[socks] (>=2.0) ; extra == "x"` → name, version, marker. */
export function parseRequirement(s: string): { name: string; version?: string; marker?: string } | null {
  const [spec, ...marker] = s.slice(0, 1000).split(";"); const m = /^\s*([A-Za-z0-9][\w.-]{0,200})\s*(?:\[[^\]]{0,200}\])?\s*(.*)$/.exec(spec!); if (!m) return null;
  const version = m[2]!.trim().replace(/^\((.*)\)$/, "$1").trim();
  return { name: m[1]!, version: version || undefined, marker: marker.join(";").trim() || undefined };
}

const META = /^(?:[^/]+\.dist-info\/METADATA|EGG-INFO\/PKG-INFO|(?:[^/]+\/)?PKG-INFO)$/;
export const isWheel = (entries: ArchiveEntry[]): boolean => entries.some((e) => /^[^/]+\.dist-info\/METADATA$|^EGG-INFO\/PKG-INFO$/.test(e.path));
/** A source distribution: one folder with PKG-INFO next to setup.py or pyproject.toml. */
export const isSdist = (entries: ArchiveEntry[]): boolean => { const m = entries.map((e) => /^([^/]+\/)?PKG-INFO$/.exec(e.path)).find(Boolean); return !!m && entries.some((e) => e.path === `${m[1] ?? ""}setup.py` || e.path === `${m[1] ?? ""}pyproject.toml`); };
export const isZipapp = (name: string, bytes: Uint8Array, entries: ArchiveEntry[]): boolean => entries.some((e) => /^__main__\.pyc?$/.test(e.path)) && (/\.pyzw?$/i.test(name) || (bytes[0] === 0x23 && bytes[1] === 0x21));

export function analyzePython(name: string, bytes: Uint8Array, entries: ArchiveEntry[]): PackageAnalysis {
  const wheel = entries.some((e) => /\.dist-info\/METADATA$/.test(e.path) && META.test(e.path)), zipapp = !wheel && entries.some((e) => /^__main__\.pyc?$/.test(e.path));
  const p = emptyPackage("python", wheel ? "Python package (wheel)" : zipapp ? "Python program (zipapp)" : entries.some((e) => e.path === "EGG-INFO/PKG-INFO") ? "Python package (egg)" : "Python source package");
  const metaFile = entries.filter((e) => META.test(e.path)).sort((a, b) => a.path.length - b.path.length)[0];
  if (metaFile) {
    const m = parseMetadata(textOf(metaFile.data)); const get = (k: string) => { const v = m.get(k)?.[0]; return v && v !== "UNKNOWN" ? v : undefined; }; const src = (k: string) => `${metaFile.path} (${k})`;
    p.name = get("name"); addFact(p, "id", "Package", get("name"), src("Name")); addFact(p, "version", "Version", get("version"), src("Version")); addFact(p, "description", "Description", get("summary"), src("Summary"));
    addFact(p, "license", "Licence", get("license-expression") ?? get("license"), src("License")); addFact(p, "requiresPython", "Needs Python", get("requires-python"), src("Requires-Python"));
    for (const u of [get("home-page"), ...(m.get("project-url") ?? []).slice(0, 20).map((x) => x.split(",").pop()!.trim())]) if (u) p.urls.push({ url: u, source: src("Project-URL") });
    for (const line of (m.get("requires-dist") ?? []).slice(0, 2000)) { const q = parseRequirement(line); if (q) addDependency(p, { name: q.name, version: q.version, ecosystem: "pypi", source: `${src("Requires-Dist")}${q.marker ? `; only when ${clip(q.marker, 120)}` : ""}` }); }
  }
  if (!p.dependencies.length) requiresTxt(p, entries);
  const wheelFile = entries.find((e) => /^[^/]+\.dist-info\/WHEEL$/.test(e.path)); if (wheelFile) addFact(p, "tags", "Runs on", parseMetadata(textOf(wheelFile.data)).get("tag")?.join(", "), `${wheelFile.path} (Tag)`);

  const ep = entries.find((e) => /^(?:[^/]+\.dist-info|EGG-INFO|[^/]+\/[^/]+\.egg-info)\/entry_points\.txt$/.test(e.path)); let section = "";
  if (ep) for (const line of textOf(ep.data, 200_000).split(/\r?\n/).slice(0, 2000)) {
    const s = /^\[([^\]]{1,100})\]/.exec(line); if (s) { section = s[1]!; continue; }
    const m = /^([^=#]{1,200}?)\s*=\s*(\S.{0,300})$/.exec(line.trim()); if (!m) continue; const cmd = section === "console_scripts" || section === "gui_scripts";
    p.entryPoints.push({ kind: cmd ? "command" : "extension", name: m[1]!, exposed: false, detail: cmd ? `Command that runs ${m[2]}` : `Plugin for ${section}: ${m[2]}`, source: `${ep.path} [${section}]` });
  }
  if (zipapp) {
    const line = bytes[0] === 0x23 && bytes[1] === 0x21 ? textOf(bytes.subarray(0, 200)).split("\n", 1)[0]! : undefined; addFact(p, "interpreter", "Interpreter", line?.slice(2).trim(), "first line of the file");
    p.entryPoints.push({ kind: "main", name: entries.find((e) => /^__main__\.pyc?$/.test(e.path))!.path, exposed: false, detail: "Starts when Python runs the file", source: "file list" });
  }
  const setup = !wheel && !zipapp ? entries.find((e) => /^(?:[^/]+\/)?setup\.py$/.test(e.path)) : undefined;
  if (setup) { p.entryPoints.push({ kind: "script", name: setup.path, exposed: false, detail: "Runs on your computer when pip builds the package", source: setup.path }); p.findings.push({ area: "security", severity: "info", title: "Runs its own code while it is installed", detail: "pip runs setup.py of a source package to build it. A wheel of the same version would not.", source: setup.path }); }

  const py = entries.filter((e) => /\.pyw?$/i.test(e.path)), pyc = entries.filter((e) => /\.pyc$/i.test(e.path)), native = entries.filter((e) => /\.(?:so|pyd|dylib)$/i.test(e.path));
  addFact(p, "modules", "Modules", `${plural(py.length, "source file")}${pyc.length ? `, ${plural(pyc.length, "compiled file")}` : ""}`, "file list"); addFact(p, "native", "Native modules", native.slice(0, 40).map((e) => e.path).join(", "), "file list");
  const versions = [...new Set(pyc.slice(0, 2000).map((e) => pycVersion(e.data)).filter(Boolean))]; addFact(p, "bytecode", "Compiled for Python", versions.join(", "), "first bytes of the .pyc files");
  if (pyc.length && !py.length) p.limitations.push("Only compiled .pyc files are inside; they were not decompiled, so the code itself is not analysed.");
  if (native.length) p.limitations.push(`${plural(native.length, "native module")} ${native.length === 1 ? "is" : "are"} machine code and not analysed here; open ${native.length === 1 ? "it" : "them"} in Binary Lab.`);
  return p;
}

/** Where older eggs and source packages list what they need: one requirement a line, in sections named `[extra]`, `[extra:condition]` or `[:condition]`. */
function requiresTxt(p: PackageAnalysis, entries: ArchiveEntry[]): void {
  const file = entries.find((e) => /^(?:EGG-INFO|(?:[^/]+\/){0,3}[^/]+\.egg-info)\/requires\.txt$/.test(e.path)); if (!file) return; let when = "";
  for (const line of textOf(file.data, 200_000).split(/\r?\n/).slice(0, 2000)) {
    const s = /^\[([^\]:]{0,100})(?::([^\]]{1,300}))?\]/.exec(line); if (s) { when = [s[1] && `extra == "${s[1]}"`, s[2]].filter(Boolean).join(" and "); continue; }
    const q = line.trim() && !line.startsWith("#") ? parseRequirement(line) : null; if (q) addDependency(p, { name: q.name, version: q.version, ecosystem: "pypi", source: `${file.path}${when ? `; only when ${clip(when, 120)}` : ""}` });
  }
}

/** A lone .pyc file, or null when it is not one. */
export function analyzePyc(name: string, bytes: Uint8Array): PackageAnalysis | null {
  const v = pycVersion(bytes); if (!v) return null;
  const p = emptyPackage("python", "Compiled Python file (.pyc)"); addFact(p, "bytecode", "Compiled for Python", v, `${name} (first four bytes)`);
  const r = new Reader(bytes); const flags = v.startsWith("2") ? 0 : r.u32(4); // since 3.7 the time stamp may be a source hash instead
  if (!(flags & 1) && (v.startsWith("3.") && Number(v.slice(2)) >= 7)) { const t = r.u32(8); if (t) addFact(p, "sourceDate", "Source last changed", new Date(t * 1000).toISOString(), `${name} (header)`); }
  p.limitations.push("The bytecode was not decompiled; only the Python version was read.");
  return p;
}
