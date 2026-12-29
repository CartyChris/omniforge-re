/**
 * Linux packages. Debian (.deb: an `ar` file of tarballs) and RPM (a header and a cpio archive) are read in full; AppImage, Snap and Flatpak keep
 * their files in a compressed file system that is not opened here, so only what stands outside it is reported.
 */
import { Reader } from "../../binary/bytes.js";
import { parseElf } from "../../binary/elf.js";
import { decompress, detectStream, readArchive, safeEntryPath, type ArchiveEntry } from "../archive.js";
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

const SCRIPTS: Record<string, string> = { preinst: "before the files are unpacked", postinst: "after installation", prerm: "before removal", postrm: "after removal", config: "to ask questions before installation" };

const unsafe = (p: PackageAnalysis, n: number) => { if (n) p.limitations.push(`${plural(n, "file")} with a path that leads out of the package ${n === 1 ? "was" : "were"} left out.`); };

function tarball(p: PackageAnalysis, m: ArMember | undefined, what: string, maxBytes: number): ArchiveEntry[] | null {
  if (!m) { p.limitations.push(`The package has no ${what} part.`); return null; }
  if (m.name.endsWith(".bz2")) { p.limitations.push(`${m.name} is compressed with bzip2, which cannot be opened here, so ${what === "control.tar" ? "its description, dependencies and scripts are" : "the installed files are"} not read. Unpack it with dpkg-deb -R and analyse the folder.`); return null; }
  try {
    const a = readArchive(m.data, m.name, { maxTotalBytes: maxBytes, maxEntryBytes: maxBytes });
    if (!a.format.startsWith("t")) throw new Error("not a tar archive");
    const outside = a.skipped.filter((s) => s.endsWith("(unsafe path)")).length; unsafe(p, outside);
    if (a.skipped.some((s) => /(?:limit reached|per-entry cap|budget exhausted)\)$/.test(s))) p.limitations.push(`${m.name}: some files were skipped by the size limits.`);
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
  else { // damaged, or packed with bzip2; Debian's own naming still tells which one this is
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
    installed(p, data, opts);
  }
  return { analysis: p, files: data };
}

/** What a package puts on the computer: its text files for the source analysis, its menu entries as ways in. */
function installed(p: PackageAnalysis, files: ArchiveEntry[], opts: PackageOptions) {
  const left = keepNested(p, files.filter((f) => !/(?:^|\/)node_modules\/|^usr\/share\/(?:doc|man|locale)\//.test(f.path)), opts.maxNestedBytes ?? DEFAULT_NESTED_BYTES);
  if (left) p.limitations.push(`${plural(left, "installed text file")} did not fit the reading budget.`);
  for (const f of files) if (/^usr\/share\/applications\/[^/]+\.desktop$/.test(f.path)) desktopFile(p, f);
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

/** Files of a cpio archive in the "newc" form RPM uses, and why reading ended. */
export function readCpio(b: Uint8Array, maxFiles = 40_000): { files: ArchiveEntry[]; unsafe: number; end: "complete" | "damaged" | "limit" } {
  const files: ArchiveEntry[] = [], whole = (n: number) => Math.ceil(n / 4) * 4; let o = 0, unsafe = 0;
  while (o + 110 <= b.length) {
    const h = textOf(b.subarray(o, o + 110)); if (!/^07070[12][0-9a-f]{104}$/i.test(h)) break;
    const field = (i: number) => parseInt(h.slice(6 + i * 8, 14 + i * 8), 16), mode = field(1), size = field(6), nameEnd = o + 110 + field(11), from = whole(nameEnd);
    if (nameEnd > b.length) break; const name = textOf(b.subarray(o + 110, nameEnd - 1)); if (name === "TRAILER!!!") return { files, unsafe, end: "complete" };
    if (from + size > b.length) break; if (files.length >= maxFiles) return { files, unsafe, end: "limit" };
    // folders, links and devices hold no text; of several names for one file only the last carries the bytes
    if ((mode & 0xf000) === 0x8000 && (size || field(4) < 2)) { const path = safeEntryPath(name.replace(/^\/+/, "")); if (path) files.push({ path, bytes: size, data: b.subarray(from, from + size) }); else unsafe++; } // some tools write "/usr/bin/x" for "./usr/bin/x"
    o = whole(from + size);
  }
  return { files, unsafe, end: "damaged" };
}

function payload(p: PackageAnalysis, b: Uint8Array, packing: string): ArchiveEntry[] {
  const notRead = (why: string) => { p.limitations.push(`The packed files were not read: ${why}. Only the RPM header was.`); return []; };
  if (packing === "bzip2") return notRead("they are compressed with bzip2, which cannot be opened here");
  try {
    const stream = detectStream(b, packing === "lzma" ? "x.lzma" : ""), { files, unsafe: outside, end } = readCpio(stream ? decompress(b, stream, 400_000_000) : b);
    if (!files.length && end === "damaged") return notRead("the archive in the package is damaged or of an unknown kind");
    unsafe(p, outside); if (end !== "complete") p.limitations.push(end === "limit" ? `Only the first ${plural(files.length, "file")} of the package were read.` : "The packed files are cut short or damaged; what comes after the damage is missing.");
    return files;
  } catch (e) { return notRead((e as Error).message); }
}

/** `files`: what the package installs, as for a .deb. */
export function analyzeRpm(bytes: Uint8Array, opts: PackageOptions = {}): { analysis: PackageAnalysis; files: ArchiveEntry[] } {
  const source = bytes[6] === 0 && bytes[7] === 1; // the type in the lead: what the package is built from, not what it installs
  const p = emptyPackage("rpm", source ? "RPM source package (.src.rpm)" : "RPM package (.rpm)"); let tags: RpmTags = new Map(), sig: RpmTags = new Map(), end = 0;
  try {
    const first = readRpmHeader(bytes, 96); sig = first.tags; // after the 96-byte lead: signatures, padded to 8 bytes, then the real header
    ({ tags, end } = readRpmHeader(bytes, Math.ceil(first.end / 8) * 8));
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
  const packed = end ? payload(p, bytes.subarray(end), get(1125) ?? "") : []; installed(p, packed, opts);
  return { analysis: p, files: packed };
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
