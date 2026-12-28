/** Turns "this file, on this engine" into the exact files and options the isolated frame starts from. */
import { unzipSync, zipSync, type Zippable } from "fflate";
import { ENGINE_FILES } from "./engines.generated.js";
import { WINE_FILES } from "./engine-files.js";
import { extOf, type LaunchWay } from "./identify.js";
import { systemById } from "./systems.js";

export interface LaunchSaves { state?: Uint8Array; sram?: Uint8Array; files?: Uint8Array; webStore?: Record<string, string> }
export interface LaunchSettings {
  /** Path of the program inside a zip, or the name of a program that comes with Wine. */ program?: string;
  args?: string; memoryMb?: number; dosboxX?: boolean; resolution?: string; desktop?: boolean; boot?: "cdrom" | "disk" | "floppy";
}
export interface LaunchRequest {
  way: Pick<LaunchWay, "engine" | "system" | "media">; name: string; file?: Blob; settings?: LaunchSettings; saves?: LaunchSaves;
  /** Firmware files by name. */ bios?: Record<string, Blob>;
  /** PC and Wine: more discs. */ discs?: { media: "cdrom" | "disk" | "floppy"; name: string; file: Blob }[];
}
export interface LaunchPayload { engine: string; files: { name: string; bytes: Uint8Array }[]; options: Record<string, unknown>; webStore?: Record<string, string> }

const EJS_BASE = Object.keys(ENGINE_FILES).filter((n) => n.startsWith("ejs/") && !n.startsWith("ejs/cores/"));
/** Engine files a way needs, to show the download size first and then load them. */
export function engineFilesFor(way: LaunchRequest["way"], s: LaunchSettings = {}): string[] {
  switch (way.engine) {
    case "pc": return ["v86/libv86.js", "v86/v86.wasm", "v86/seabios.bin", "v86/vgabios.bin"];
    case "wine": return [...WINE_FILES];
    case "dos": return ["dos/emulators.js", "dos/wlibzip.js", "dos/wlibzip.wasm", ...(s.dosboxX ? ["dos/wdosbox-x.js", "dos/wdosbox-x.wasm"] : ["dos/wdosbox.js", "dos/wdosbox.wasm"])];
    case "flash": return ["ruffle/ruffle.js", "ruffle/ruffle_web_bg.QDRSAAAZ.wasm"];
    case "web": return [];
    case "retro": {
      const sys = systemById(way.system ?? ""); if (!sys) throw new Error("Choose which machine this file is for");
      if (sys.engine === "rae") return ["nostalgist/nostalgist.umd.js", `rae/${sys.core}.zip`];
      const modern = `ejs/cores/${sys.core}-wasm.data`; return [...EJS_BASE, `ejs/cores/reports/${sys.core}.json`, modern in ENGINE_FILES ? modern : `ejs/cores/${sys.core}-legacy-wasm.data`];
    }
    default: throw new Error("This one runs on your Mac, not in the browser");
  }
}

const base = (n: string) => n.split(/[\\/]/).pop() || "program";
const u8 = async (b: Blob) => new Uint8Array(await b.arrayBuffer());
const isZip = (b: Uint8Array) => b[0] === 0x50 && b[1] === 0x4b && (b[2] === 3 || b[2] === 5);
/** A name the emulated systems accept: no path, no characters Windows or DOS refuse. */
const plain = (n: string) => base(n).replace(/[<>:"|?*\u0000-\u001f]/g, "_").replace(/^\.+/, "") || "program";
/** Entry names of a zip, without unpacking it. */
export function zipEntries(b: Uint8Array): string[] { const names: string[] = []; try { unzipSync(b, { filter: (f) => { names.push(f.name.replace(/\\/g, "/")); return false; } }); } catch { return []; } return names; }

/** Programs inside a zip, the likeliest one first: shallow, not a set-up or helper tool, named like the archive. */
export function programsInZip(entries: string[], zipName = ""): string[] {
  const want = base(zipName).toLowerCase().replace(/\.[^.]+$/, "").replace(/[^a-z0-9]/g, "");
  const score = (e: string) => { const f = base(e).toLowerCase(), stem = f.replace(/\.[^.]+$/, "").replace(/[^a-z0-9]/g, ""); return e.split("/").length * 4 + (/^(setup|install|unins|uninst|config|setsound|dos4gw|cwsdpmi|vcredist|dxsetup|readme|help|register)/.test(f) ? 20 : 0) + (f.endsWith(".bat") ? 3 : 0) - (want && (want.startsWith(stem) || stem.startsWith(want)) ? 5 : 0); };
  return entries.filter((e) => /\.(exe|com|bat|msi)$/i.test(e) && !/(^|\/)__MACOSX\//.test(e)).sort((a, b) => score(a) - score(b) || a.localeCompare(b));
}

/** DOS sees long names shortened to 8.3: NAME~1.EXT. */
export function dos83(part: string): string {
  const i = part.lastIndexOf("."); const stem = (i > 0 ? part.slice(0, i) : part), ext = i > 0 ? part.slice(i + 1) : "";
  const s = stem.replace(/[ .]/g, "").toUpperCase(), e = ext.replace(/ /g, "").toUpperCase();
  return (s.length > 8 || s.length !== stem.length ? `${s.slice(0, 6)}~1` : s) + (e ? `.${e.slice(0, 3)}` : "");
}
const line = (s: string) => s.replace(/[\r\n]+/g, " ").trim(); // one command stays one line of the start-up file
export function dosConfig(o: { program?: string; args?: string; disc?: string }): string {
  const run: string[] = [];
  if (o.program) { const parts = o.program.split("/").map(dos83); const exe = parts.pop()!; if (parts.length) run.push(`cd ${parts.join("\\")}`); run.push(`${exe.endsWith(".BAT") ? "call " : ""}${exe}${o.args ? ` ${line(o.args)}` : ""}`); }
  return ["[dosbox]", "memsize=32", "[cpu]", "core=auto", "cputype=auto", "cycles=auto", "[mixer]", "rate=44100", "[render]", "aspect=false", "[autoexec]", "@echo off", "mount c .", "c:", ...(o.disc ? [`imgmount d "${o.disc.replace(/"/g, "")}" -t iso`] : []), ...run].join("\n") + "\n";
}

const store = (files: Zippable) => zipSync(files, { level: 0 });

export async function prepareLaunch(r: LaunchRequest, engine: { name: string; bytes: Uint8Array }[]): Promise<LaunchPayload> {
  const s = r.settings ?? {}; const files = [...engine]; const put = (name: string, bytes: Uint8Array) => files.push({ name, bytes }); const saves = r.saves ?? {};
  const need = async () => { if (!r.file) throw new Error("Choose a file first"); return u8(r.file); };
  switch (r.way.engine) {
    case "pc": {
      const media: Record<string, unknown> = {}; const slot = { cdrom: "cdrom", disk: "hda", floppy: "fda" } as const;
      // small images are handed over whole, so their changes can be saved back; large ones are read piece by piece from the file
      const attach = async (k: keyof typeof slot, name: string, f: Blob) => { let at: string = slot[k]; if (at === "hda" && media.hda) at = "hdb"; if (media[at]) throw new Error(`This PC already has a ${k === "cdrom" ? "CD" : k}`); let img: Blob = f; if (extOf(name) === "zip") { const z = unzipSync(await u8(f)); const n = Object.keys(z).filter((x) => /\.(iso|img|ima|flp|vfd|raw|hdd)$/i.test(x)).sort((a, b) => z[b]!.length - z[a]!.length)[0]; if (!n) throw new Error("There is no disk image in that zip"); img = new Blob([z[n] as Uint8Array<ArrayBuffer>]); } media[at] = img.size <= 256 * 1048576 ? await img.arrayBuffer() : new File([img], plain(name)); };
      const first = r.way.media === "cdrom" || r.way.media === "floppy" ? r.way.media : "disk";
      if (r.file) await attach(first, r.name, r.file); for (const d of r.discs ?? []) await attach(d.media, d.name, d.file);
      if (!Object.keys(media).length) throw new Error("A PC needs a disk, CD or floppy image to start from");
      return { engine: "pc", files, options: { memoryMb: Math.min(1024, Math.max(16, s.memoryMb ?? 128)), media, boot: s.boot ?? first, ...(saves.state ? { state: saves.state.slice().buffer } : {}) } };
    }
    case "dos": {
      const zips: Uint8Array[] = []; const loose: { path: string; bytes: Uint8Array }[] = []; let program = s.program; let own = false; let disc: string | undefined;
      if (r.file) {
        const b = await u8(r.file);
        if (isZip(b)) { zips.push(b); const e = zipEntries(b); own = e.some((x) => x.startsWith(".jsdos/")) && !program; if (!own) program ??= programsInZip(e, r.name)[0]; disc = e.find((x) => /\.(iso|cue)$/i.test(x)); if (!own && !program) throw new Error("There is no .exe, .com or .bat in that zip"); }
        else { const n = plain(r.name).toUpperCase(); const short = dos83(n).replace("~1", ""); loose.push({ path: short, bytes: b }); program = short; }
      }
      if (saves.files) zips.push(saves.files);
      return { engine: "dos", files, options: { x: !!s.dosboxX, zips, loose, ...(own ? {} : { conf: dosConfig({ program, args: s.args, disc }) }) } };
    }
    case "wine": {
      const [width, height] = /^\d{3,4}x\d{3,4}$/.test(s.resolution ?? "") ? s.resolution!.split("x").map(Number) : [800, 600]; const root = files.find((f) => f.name.endsWith("-web.zip")); if (root) root.name = "wine/root.zip";
      let program = s.program, args = s.args ? line(s.args) : "", workingDir: string | undefined, cdrom: string | undefined;
      if (r.file) {
        const b = await u8(r.file); const ext = extOf(r.name);
        if (ext === "iso") { cdrom = "disc.iso"; put("wine/disc.iso", b); }
        else {
          if (isZip(b)) { put("wine/app.zip", b); program ??= programsInZip(zipEntries(b), r.name)[0]; } else { const n = plain(r.name); put("wine/app.zip", store({ [n]: b })); program = n; }
          if (program?.includes("/")) { const i = program.lastIndexOf("/"); workingDir = `/home/username/.wine/dosdevices/c:/files/${program.slice(0, i)}`; program = program.slice(i + 1); }
        }
      }
      for (const d of r.discs ?? []) if (d.media === "cdrom" && !cdrom) { cdrom = "disc.iso"; put("wine/disc.iso", await u8(d.file)); }
      if (program && /\.msi$/i.test(program)) { args = `/i "${program}"${args ? ` ${args}` : ""}`; program = "msiexec"; }
      if (saves.files) put("wine/overlay.zip", saves.files);
      return { engine: "wine", files, options: { width, height, ...(s.desktop || !program ? { program: "explorer.exe", args: `/desktop=shell,${width}x${height}` } : { program, ...(args ? { args } : {}) }), ...(workingDir ? { workingDir } : {}), ...(cdrom ? { cdrom } : {}) } };
    }
    case "flash": {
      let b = await need(); let name = plain(r.name);
      if (isZip(b)) { const z = unzipSync(b, { filter: (f) => /\.swf$/i.test(f.name) }); const n = Object.keys(z).sort((x, y) => z[y]!.length - z[x]!.length)[0]; if (!n) throw new Error("There is no .swf in that zip"); b = z[n]!; name = plain(n); }
      put("program", b); return { engine: "flash", files, options: { name } };
    }
    case "web": {
      const b = await need(); let entry = "index.html";
      if (isZip(b)) { const z = unzipSync(b); for (const [n, v] of Object.entries(z)) if (!n.endsWith("/")) put(n.replace(/\\/g, "/"), v); const pages = files.map((f) => f.name).filter((n) => /(^|\/)index\.html?$/i.test(n) && !n.startsWith("__MACOSX")).sort((x, y) => x.split("/").length - y.split("/").length || x.length - y.length); if (!pages[0]) throw new Error("There is no index.html in that zip"); entry = pages[0]; }
      else put(entry, b);
      return { engine: "web", files, options: { entry }, ...(saves.webStore ? { webStore: saves.webStore } : {}) };
    }
    case "retro": {
      const sys = systemById(r.way.system ?? ""); if (!sys) throw new Error("Choose which machine this file is for");
      const bios = Object.entries(r.bios ?? {}).filter(([n]) => sys.bios?.files.includes(n)); const missing = sys.bios?.required && !bios.length; if (missing) throw new Error(`The ${sys.label} needs its firmware: add ${sys.bios!.files.join(" or ")} first`);
      if (!r.file && !sys.standalone) throw new Error("Choose a game file first");
      let name = r.file ? plain(r.name).replace(/[#%&?]/g, "_") : ""; const common = { ...(saves.sram ? { sram: saves.sram } : {}), ...(saves.state ? { state: saves.state } : {}) };
      if (sys.engine === "rae") {
        const z = files.findIndex((f) => f.name.startsWith("rae/")); const core = unzipSync(files.splice(z, 1)[0]!.bytes); for (const [n, v] of Object.entries(core)) if (/_libretro\.(js|wasm)$/.test(n)) put(`rae/core.${n.split(".").pop()}`, v);
        if (r.file) { let b = await u8(r.file); if (isZip(b)) { const g = unzipSync(b, { filter: (f) => sys.exts.includes(extOf(f.name)) }); const n = Object.keys(g)[0]; if (!n) throw new Error(`There is no ${sys.exts.map((e) => `.${e}`).join(", ")} file in that zip`); b = g[n]!; name = plain(n); } put(`games/${name}`, b); }
        for (const [n, f] of bios) put(`bios/${n}`, await u8(f));
        return { engine: "rae", files, options: { core: sys.core, ...(name ? { name } : {}), ...(bios.length ? { biosNames: bios.map(([n]) => n) } : {}), ...common } };
      }
      put(`games/${name}`, await need());
      if (bios.length === 1) put(`bios/${bios[0]![0]}`, await u8(bios[0]![1])); else if (bios.length) { const z: Zippable = {}; for (const [n, f] of bios) z[n] = await u8(f); put("bios/bios.zip", store(z)); }
      return { engine: "ejs", files, options: { core: sys.core, name, ...(bios.length ? { bios: bios.length === 1 ? bios[0]![0] : "bios.zip" } : {}), ...common } };
    }
    default: throw new Error("This one runs on your Mac, not in the browser");
  }
}
