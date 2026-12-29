/**
 * Linux packages. Debian (.deb: an `ar` file of tarballs) and RPM headers are read in full; AppImage, Snap and Flatpak keep
 * their files in a compressed file system that is not opened here, so only what stands outside it is reported.
 */
import { Reader } from "../../binary/bytes.js";
import { parseElf } from "../../binary/elf.js";
import { readArchive, type ArchiveEntry } from "../archive.js";
import { addDependency, addFact, clip, DEFAULT_NESTED_BYTES, keepNested, plural, textOf } from "./shared.js";
import { emptyPackage, type PackageAnalysis, type PackageOptions } from "./types.js";

const startsWith = (b: Uint8Array, sig: number[], at = 0) => b.length >= at + sig.length && sig.every((x, i) => b[at + i] === x);
const AR = [0x21, 0x3c, 0x61, 0x72, 0x63, 0x68, 0x3e, 0x0a]; // "!<arch>\n"

/* ---------------- ar ---------------- */

export interface ArMember { name: string; data: Uint8Array }
export const isAr = (b: Uint8Array): boolean => startsWith(b, AR);

/** Members of an `ar` file. A damaged header ends the list; `complete` says whether the end of the file was reached. */
export function readAr(b: Uint8Array): { members: ArMember[]; complete: boolean } {
  const members: ArMember[] = []; let o = 8;
  if (!isAr(b)) return { members, complete: false };
  while (o + 60 <= b.length && members.length < 1000) {
    const h = textOf(b.subarray(o, o + 60)); const size = /^\d{1,10} *$/.test(h.slice(48, 58)) ? parseInt(h.slice(48, 58), 10) : NaN;
    if (b[o + 58] !== 0x60 || b[o + 59] !== 0x0a || !(o + 60 + size <= b.length)) return { members, complete: false };
    members.push({ name: h.slice(0, 16).trimEnd().replace(/\/$/, ""), data: b.subarray(o + 60, o + 60 + size) });
    o += 60 + size + (size & 1);
  }
  return { members, complete: o >= b.length };
}
export const isDeb = (b: Uint8Array): boolean => isAr(b) && textOf(b.subarray(8, 21)) === "debian-binary";

/** `Key: value` paragraphs as Debian writes them; a line that starts with a space goes on with the field above. */
export function parseControl(text: string): Record<string, string> {
  const out: Record<string, string> = {}; let key = "";
  for (const line of text.split(/\r?\n/).slice(0, 5000)) {
    if (/^\s/.test(line)) { if (key) out[key] += `\n${line.trim()}`; continue; }
    const i = line.indexOf(":"); key = "";
    if (i > 0 && !Object.hasOwn(out, line.slice(0, i))) { key = line.slice(0, i); out[key] = line.slice(i + 1).trim(); }
  }
  return out;
}

const COMPRESSED: Record<string, string> = { xz: "XZ", zst: "Zstandard", lzma: "LZMA", bz2: "bzip2" };
const SCRIPTS: Record<string, string> = { preinst: "before the files are unpacked", postinst: "after installation", prerm: "before removal", postrm: "after removal", config: "to ask questions before installation" };

function tarball(p: PackageAnalysis, m: ArMember | undefined, what: string, maxBytes: number): ArchiveEntry[] | null {
  if (!m) { p.limitations.push(`The package has no ${what} part.`); return null; }
  const ext = m.name.split(".").pop()!;
  if (COMPRESSED[ext]) { p.limitations.push(`${m.name} is compressed with ${COMPRESSED[ext]}, which cannot be opened here, so ${what === "control.tar" ? "its description, dependencies and scripts are" : "the installed files are"} not read. Unpack it with dpkg-deb -R and analyse the folder.`); return null; }
  try {
    const a = readArchive(m.data, m.name.replace(/\.gz$/, ".tar.gz"), { maxTotalBytes: maxBytes, maxEntryBytes: maxBytes });
    if (a.format === "gzip") throw new Error("not a tar archive");
    return a.entries;
  } catch (e) { p.limitations.push(`${m.name} could not be read: ${(e as Error).message}.`); return null; }
}

function adminScript(p: PackageAnalysis, names: string[], source: string) {
  if (names.length) p.findings.push({ area: "security", severity: "low", title: "Runs its own scripts as administrator", detail: `${names.join(", ")} run as root when the package is installed or removed. Read them before installing a package from outside your distribution.`, source });
}

/** `files`: what the package installs, when its data part could be opened (so an app inside can be looked at too). */
export function analyzeDeb(bytes: Uint8Array, opts: PackageOptions = {}, name = ""): { analysis: PackageAnalysis; files: ArchiveEntry[] } {
  const p = emptyPackage("deb", "Debian package (.deb)"); const { members, complete } = readAr(bytes); const part = (n: string) => members.find((m) => m.name === n || m.name.startsWith(`${n}.`));
  if (!complete) p.limitations.push("The package file is cut short or damaged; what comes after the damage is missing.");
  const control = part("control.tar"); const files = tarball(p, control, "control.tar", 20_000_000) ?? [];
  const cf = files.find((f) => f.path === "control");
  if (cf) {
    const c = parseControl(textOf(cf.data)); const src = (k: string) => `${control!.name}/control (${k})`;
    p.name = c.Package;
    for (const [key, label, field] of [["id", "Package", "Package"], ["version", "Version", "Version"], ["architecture", "Processor", "Architecture"], ["section", "Section", "Section"], ["maintainer", "Maintainer", "Maintainer"], ["homepage", "Homepage", "Homepage"], ["installedSize", "Installed size (KB)", "Installed-Size"]] as const) addFact(p, key, label, c[field], src(field));
    addFact(p, "description", "Description", c.Description?.split("\n")[0], src("Description"));
    if (c.Homepage) p.urls.push({ url: c.Homepage, source: src("Homepage") });
    for (const field of ["Pre-Depends", "Depends", "Recommends"]) for (const item of (c[field] ?? "").split(",").slice(0, 1000)) {
      const m = /^\s*([a-z0-9][a-z0-9+.-]{0,200})(?::\w+)?\s*(?:\(([^()]{1,100})\))?(\s*\|)?/i.exec(item); // the first of several alternatives
      if (m) addDependency(p, { name: m[1]!, version: m[2]?.trim(), ecosystem: "other", source: `${src(field)}${m[3] ? ` — or: ${clip(item.slice(item.indexOf("|") + 1).trim(), 100)}` : ""}` });
    }
  }
  else { // most current packages use XZ or Zstandard; Debian's own naming still tells which one this is
    const m = /^([a-z0-9][a-z0-9+.-]{1,100})_(\d[\w.+~:%-]{0,100})_([a-z0-9-]{2,30})\.deb$/.exec(name.replace(/^.*\//, ""));
    if (m) { p.name = m[1]; addFact(p, "id", "Package (from the file name)", m[1], "file name"); addFact(p, "version", "Version (from the file name)", m[2]!.replace(/%3a/i, ":"), "file name"); addFact(p, "architecture", "Processor (from the file name)", m[3], "file name"); }
  }
  const scripts = files.filter((f) => SCRIPTS[f.path]);
  for (const s of scripts) p.entryPoints.push({ kind: "script", name: s.path, exposed: false, detail: `Runs as root ${SCRIPTS[s.path]}`, source: `${control!.name}/${s.path}` });
  adminScript(p, scripts.map((s) => s.path), control ? `${control.name}/${scripts[0]?.path}` : "");
  p.nestedFiles.push(...scripts.map((s) => ({ ...s, path: `DEBIAN/${s.path}` })));
  const sig = members.find((m) => m.name.startsWith("_gpg")); if (sig) p.signing.push({ scheme: "Debian package signature (GPG)", verified: false, source: sig.name });

  const data = tarball(p, part("data.tar"), "data.tar", 400_000_000) ?? [];
  if (data.length) {
    addFact(p, "files", "Installed files", plural(data.length, "file"), part("data.tar")!.name);
    const left = keepNested(p, data.filter((f) => !/(?:^|\/)node_modules\/|^usr\/share\/(?:doc|man|locale)\//.test(f.path)), opts.maxNestedBytes ?? DEFAULT_NESTED_BYTES);
    if (left) p.limitations.push(`${plural(left, "installed text file")} did not fit the reading budget.`);
    for (const f of data) if (/^usr\/share\/applications\/[^/]+\.desktop$/.test(f.path)) desktopFile(p, f);
  }
  return { analysis: p, files: data };
}

function desktopFile(p: PackageAnalysis, f: ArchiveEntry) {
  const t = textOf(f.data, 100_000); const get = (k: string) => new RegExp(`^${k}=([^\\r\\n]{1,300})`, "m").exec(t)?.[1];
  if (get("Exec")) p.entryPoints.push({ kind: "main", name: clip(get("Exec")!, 200), exposed: false, detail: `Menu entry “${get("Name") ?? f.path.split("/").pop()}”`, source: `${f.path} (Exec)` });
  for (const m of (get("MimeType") ?? "").split(";")) if (m.startsWith("x-scheme-handler/")) p.entryPoints.push({ kind: "url-scheme", name: `${m.slice(17)}://`, exposed: true, detail: "Links of this kind open the app", source: `${f.path} (MimeType)` });
}

/* ---------------- RPM ---------------- */

export const isRpm = (b: Uint8Array): boolean => startsWith(b, [0xed, 0xab, 0xee, 0xdb]);
type RpmTags = Map<number, string[] | number[]>;
const MAX_VALUES = 20_000;

/** One header structure (magic, index of tag/type/offset/count, value store). Returns where it ends. */
export function readRpmHeader(b: Uint8Array, at: number): { tags: RpmTags; end: number } {
  const r = new Reader(b, false); const tags: RpmTags = new Map();
  if (r.u32(at) >>> 8 !== 0x8eade8) throw new Error("RPM header not found");
  const n = r.u32(at + 8), size = r.u32(at + 12), index = at + 16, store = index + n * 16; r.slice(index, n * 16); r.slice(store, size);
  const end = store + size;
  for (let i = 0; i < Math.min(n, 10_000); i++) {
    const tag = r.u32(index + i * 16), type = r.u32(index + i * 16 + 4), off = store + r.u32(index + i * 16 + 8), count = Math.min(r.u32(index + i * 16 + 12), MAX_VALUES);
    if (off >= end) continue;
    if (type === 6 || type === 8 || type === 9) {
      const list: string[] = []; let o = off;
      for (let k = 0; k < (type === 6 ? 1 : count) && o < end; k++) { const z = b.indexOf(0, o); if (z < 0 || z >= end) break; list.push(textOf(b.subarray(o, z), 100_000)); o = z + 1; }
      tags.set(tag, list);
    } else if (type === 4 && off + count * 4 <= end) tags.set(tag, Array.from({ length: count }, (_, k) => r.u32(off + k * 4)));
    else tags.set(tag, []); // present, value not needed
  }
  return { tags, end };
}

const RPM_SCRIPTS: [number, string, string][] = [[1023, "%pre", "before installation"], [1024, "%post", "after installation"], [1025, "%preun", "before removal"], [1026, "%postun", "after removal"]];

export function analyzeRpm(bytes: Uint8Array): PackageAnalysis {
  const source = bytes[6] === 0 && bytes[7] === 1; // the type in the lead: what the package is built from, not what it installs
  const p = emptyPackage("rpm", source ? "RPM source package (.src.rpm)" : "RPM package (.rpm)"); let tags: RpmTags = new Map(), sig: RpmTags = new Map();
  try {
    const first = readRpmHeader(bytes, 96); sig = first.tags; // after the 96-byte lead: signatures, padded to 8 bytes, then the real header
    tags = readRpmHeader(bytes, Math.ceil(first.end / 8) * 8).tags;
  } catch (e) { p.limitations.push(`The RPM header could not be read completely: ${(e as Error).message}.`); }
  const get = (t: number) => { const v = tags.get(t)?.[0]; return typeof v === "string" ? v : undefined; }; const list = (t: number) => (tags.get(t) ?? []) as unknown[];
  p.name = get(1000); const src = (n: string) => `RPM header (${n})`;
  addFact(p, "id", "Package", get(1000), src("Name")); addFact(p, "version", "Version", get(1001) && `${get(1001)}${get(1002) ? `-${get(1002)}` : ""}`, src("Version, Release"));
  addFact(p, "architecture", "Processor", get(1022), src("Arch")); addFact(p, "description", "Description", get(1004), src("Summary")); addFact(p, "license", "Licence", get(1014), src("License"));
  addFact(p, "vendor", "Vendor", get(1011), src("Vendor")); addFact(p, "homepage", "Homepage", get(1020), src("URL")); if (get(1020)) p.urls.push({ url: get(1020)!, source: src("URL") });
  addFact(p, "payload", "Files packed with", get(1125) ?? get(1124), src("Payload")); const files = list(1117).length; if (files) addFact(p, "files", source ? "Source files" : "Installed files", plural(files, "file"), src("BaseNames"));
  list(1049).forEach((n, i) => {
    if (typeof n !== "string" || n.startsWith("rpmlib(") || n.startsWith("config(")) return; const v = list(1050)[i], f = Number(list(1048)[i] ?? 0);
    const op = `${f & 2 ? "<" : ""}${f & 4 ? ">" : ""}${f & 8 ? "=" : ""}`; addDependency(p, { name: clip(n, 200), version: typeof v === "string" && v ? `${op}${op ? " " : ""}${v}` : undefined, ecosystem: "other", source: src("Requires") });
  });
  const scripts = RPM_SCRIPTS.filter(([t]) => get(t));
  for (const [t, name, when] of scripts) {
    const data = new TextEncoder().encode(get(t)!); p.nestedFiles.push({ path: `rpm-scripts/${name.slice(1)}.sh`, bytes: data.length, data });
    p.entryPoints.push({ kind: "script", name, exposed: false, detail: `Runs as root ${when}`, source: src(name) });
  }
  adminScript(p, scripts.map((s) => s[1]), src(scripts[0]?.[1] ?? ""));
  if ([267, 268, 1002, 1005].some((t) => sig.has(t))) p.signing.push({ scheme: "RPM signature (GPG)", verified: false, source: "RPM signature header" });
  p.limitations.push("The packed files themselves were not unpacked; only the RPM header was read.");
  return p;
}

/* ---------------- AppImage, Snap, Flatpak ---------------- */

export const isAppImage = (b: Uint8Array): boolean => startsWith(b, [0x7f, 0x45, 0x4c, 0x46]) && b[8] === 0x41 && b[9] === 0x49 && (b[10] === 1 || b[10] === 2);

export function analyzeAppImage(name: string, bytes: Uint8Array): PackageAnalysis {
  const type = bytes[10]!; const p = emptyPackage("appimage", `AppImage (type ${type})`); addFact(p, "format", "Format", `AppImage type ${type}`, "ELF header (bytes 8 to 10)");
  const m = /^(.{1,100}?)[-_]v?(\d[\w.+]{0,40})/.exec(name.replace(/^.*\//, "").replace(/\.AppImage$/i, ""));
  if (m) { p.name = m[1]; addFact(p, "name", "Name (from the file name)", m[1], "file name"); addFact(p, "version", "Version (from the file name)", m[2]!.replace(/[-_.]?(?:x86_64|aarch64|amd64|arm64|i386)$/, ""), "file name"); }
  try {
    const elf = parseElf(bytes); addFact(p, "architecture", "Processor", elf.arch, "ELF header");
    const section = (n: string) => { const s = elf.sections.find((x) => x.name === n); return s ? bytes.subarray(s.offset, s.offset + Math.min(s.fileSize, 10_000)) : undefined; };
    const update = textOf(section(".upd_info") ?? new Uint8Array(0)).replace(/\0[\s\S]*$/, "").trim(); addFact(p, "updateFeed", "Update information", update, "ELF section .upd_info");
    const url = /https?:\/\/[^|\s]{3,300}/.exec(update)?.[0]; if (url) p.urls.push({ url, source: "ELF section .upd_info" });
    if (section(".sha256_sig")?.some((x) => x !== 0)) p.signing.push({ scheme: "AppImage signature (GPG)", verified: false, source: "ELF section .sha256_sig" });
  } catch { p.limitations.push("The program header is damaged, so update and signature details are unknown."); }
  p.limitations.push(type === 2 ? "The app's files, its .desktop file included, sit in a compressed SquashFS image that is not opened here. Run it with --appimage-extract on Linux and analyse the folder." : "The app's files sit in an ISO 9660 image that is not opened here.");
  return p;
}

export const isSnap = (name: string, b: Uint8Array): boolean => /\.snap$/i.test(name) && startsWith(b, [0x68, 0x73, 0x71, 0x73]);
export const isFlatpak = (b: Uint8Array): boolean => startsWith(b, [0x66, 0x6c, 0x61, 0x74, 0x70, 0x61, 0x6b, 0x00]);

/** Only what the file name says: `name_version_arch.snap`, `org.app.Name.flatpak`. */
export function analyzeSnapOrFlatpak(name: string, flatpak: boolean): PackageAnalysis {
  const p = emptyPackage("appimage", flatpak ? "Flatpak bundle" : "Snap package"); const base = name.replace(/^.*\//, "").replace(/\.(?:snap|flatpak)$/i, ""); const [n, version, arch] = flatpak ? [base] : base.split("_");
  p.name = n; addFact(p, "id", "Name (from the file name)", n, "file name"); addFact(p, "version", "Version or revision (from the file name)", version, "file name"); addFact(p, "architecture", "Processor (from the file name)", arch, "file name");
  p.limitations.push(`The contents of a ${flatpak ? "Flatpak bundle" : "Snap package"} are not opened here; only its type and file name were read. ${flatpak ? "Install it and analyse the app's folder" : "Run unsquashfs on it and analyse the folder"} for more.`);
  return p;
}
