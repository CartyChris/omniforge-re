/**
 * Works out what a dropped file is, from its bytes first and its name second, and lists every real way to run it, best first.
 * Pure: the caller passes the first 72 KB (enough for an ISO 9660 header), the size and, for a .zip, its entry names.
 */
import { RETRO_SYSTEMS, systemById, systemsForExt, type RetroSystem } from "./systems.js";

export type LaunchEngine = "pc" | "wine" | "dos" | "retro" | "flash" | "web" | "qemu" | "mac-wine" | "mac-emulator" | "mac-app";
export interface LaunchWay {
  engine: LaunchEngine; where: "browser" | "mac"; label: string; why: string;
  /** retro only */ system?: string;
  /** qemu only */ arch?: string;
  /** pc / qemu: how the file is attached */ media?: "cdrom" | "disk" | "floppy" | "kernel";
  /** mac-emulator: extension handled by the installed app */ ext?: string;
  /** Something the user has to add or know first. */ needs?: string;
}
export type LaunchKind = "windows" | "dos" | "os2" | "installer" | "cd" | "disk" | "floppy" | "rom" | "flash" | "html" | "wasm" | "java" | "android" | "ios" | "mac" | "linux" | "archive" | "data" | "unknown";
export interface LaunchInfo { kind: LaunchKind; title: string; detail: string; ways: LaunchWay[]; /** Why nothing can run it here, or a limit worth knowing. */ note?: string }

const u16 = (b: Uint8Array, o: number) => (o + 2 <= b.length ? b[o]! | (b[o + 1]! << 8) : 0);
const u32 = (b: Uint8Array, o: number) => (o + 4 <= b.length ? (b[o]! | (b[o + 1]! << 8) | (b[o + 2]! << 16) | (b[o + 3]! << 24)) >>> 0 : 0);
const str = (b: Uint8Array, o: number, n: number) => { let r = ""; for (let i = o; i < Math.min(o + n, b.length); i++) r += String.fromCharCode(b[i]!); return r; };
export const extOf = (name: string) => { const f = name.toLowerCase().split(/[\\/]/).pop() ?? ""; const i = f.lastIndexOf("."); return i > 0 ? f.slice(i + 1) : ""; };

const PC = (media: LaunchWay["media"], why: string): LaunchWay => ({ engine: "pc", where: "browser", media, label: "PC in the browser", why });
const QEMU = (media: LaunchWay["media"], arch = "x86_64", why = "Full speed on the Mac app, with 64-bit systems and several gigabytes of memory"): LaunchWay => ({ engine: "qemu", where: "mac", media, arch, label: "Virtual machine (QEMU)", why, needs: "The Mac app, with QEMU installed" });
const WINE = (why: string): LaunchWay => ({ engine: "wine", where: "browser", label: "Windows layer (Wine)", why, needs: "Downloads Wine once (97 MB)" });
const MACWINE: LaunchWay = { engine: "mac-wine", where: "mac", label: "Wine on your Mac", why: "Native speed and 64-bit programs. Opens in its own window", needs: "The Mac app, with Wine, CrossOver or Whisky installed" };
const DOS = (why: string): LaunchWay => ({ engine: "dos", where: "browser", label: "DOSBox", why });
const MACEMU = (ext: string, why: string): LaunchWay => ({ engine: "mac-emulator", where: "mac", ext, label: "Emulator on your Mac", why, needs: "The Mac app and an emulator that opens this file" });
export function retroWay(s: RetroSystem, why = `Emulates the ${s.label}`): LaunchWay { return { engine: "retro", where: "browser", system: s.id, label: s.label, why, ...(s.bios?.required ? { needs: `Your own ${s.bios.files[0]} firmware file` } : {}) }; }

/** Console files only the Mac app can run: no browser engine is fast enough or exists. */
const MAC_ONLY: Record<string, string> = { gcm: "GameCube", rvz: "GameCube / Wii", wbfs: "Wii", ciso: "GameCube / Wii", wad: "Wii", wua: "Wii U", wux: "Wii U", rpx: "Wii U", "3ds": "Nintendo 3DS", cci: "Nintendo 3DS", cia: "Nintendo 3DS", "3dsx": "Nintendo 3DS", nsp: "Nintendo Switch", xci: "Nintendo Switch", nro: "Nintendo Switch", cdi: "Dreamcast", gdi: "Dreamcast", cso: "PSP", xiso: "Xbox", vpk: "PlayStation Vita" };

interface Exe { type: "dos" | "win16" | "os2" | "pe" | "driver"; machine?: string; bits?: number; gui?: boolean; dotnet?: boolean }
/** Reads an MZ executable's real type: plain DOS, 16-bit Windows (NE), OS/2 or DOS extender (LE/LX), or PE with its CPU. */
export function readExe(b: Uint8Array): Exe | null {
  const mz = str(b, 0, 2); if (mz !== "MZ" && mz !== "ZM") return null;
  const at = u32(b, 0x3c); if (u16(b, 0x18) < 0x40 && at === 0) return { type: "dos" };
  if (at < 0x40 || at + 24 > b.length) return { type: "dos" };
  const sig = str(b, at, 2);
  if (sig === "NE") return b[at + 0x36] === 1 ? { type: "os2", bits: 16 } : { type: "win16", bits: 16 };
  if (sig === "LX") return { type: "os2", bits: 32 };
  if (sig === "LE") return u16(b, at + 0x0a) === 4 ? { type: "driver" } : { type: "dos" };
  if (str(b, at, 4) !== "PE\0\0") return { type: "dos" };
  const m = u16(b, at + 4); const machine = ({ 0x14c: "x86", 0x8664: "x64", 0xaa64: "ARM64", 0x1c0: "ARM", 0x1c4: "ARM", 0x200: "Itanium", 0x184: "Alpha", 0x166: "MIPS", 0x1f0: "PowerPC" } as Record<number, string>)[m] ?? `0x${m.toString(16)}`;
  const opt = at + 24, plus = u16(b, opt) === 0x20b, sub = u16(b, opt + 68), dirs = opt + (plus ? 112 : 96);
  return { type: sub === 1 ? "driver" : "pe", machine, bits: plus ? 64 : 32, gui: sub === 2, dotnet: u32(b, dirs + 14 * 8) !== 0 };
}

function windowsWays(e: Exe): LaunchInfo {
  if (e.type === "driver") return { kind: "windows", title: "Windows driver", detail: "Part of an operating system, not a program", ways: [], note: "Drivers load inside Windows; they are not launched." };
  if (e.type === "win16") return { kind: "windows", title: "16-bit Windows program", detail: "Windows 3.x, NE format", ways: [WINE("Wine still runs 16-bit programs, which 64-bit Windows no longer does"), DOS("Inside your own Windows 3.1 folder or disk image")] };
  if (e.machine === "x86") return { kind: "windows", title: `32-bit Windows ${e.gui ? "program" : "console program"}`, detail: `PE, x86${e.dotnet ? ", .NET" : ""}`, ways: [WINE("Runs the program itself, without installing Windows. DirectX up to 9"), MACWINE, PC("disk", "Inside your own Windows disk image")], ...(e.dotnet ? { note: "This is a .NET program. Wine needs its Mono add-on for those, which the browser version does not include, so it may not start." } : {}) };
  if (e.machine === "x64") return { kind: "windows", title: "64-bit Windows program", detail: `PE, x64${e.dotnet ? ", .NET" : ""}`, ways: [MACWINE, QEMU("disk", "x86_64", "Inside your own Windows disk image")], note: "No browser engine runs 64-bit Windows code. A 32-bit version of the same program would run here." };
  return { kind: "windows", title: `Windows program for ${e.machine}`, detail: "PE", ways: e.machine === "ARM64" ? [QEMU("disk", "aarch64", "Inside your own Windows on ARM disk image, at native speed on Apple silicon")] : [], note: `Built for ${e.machine} processors, which the browser engines do not emulate.` };
}

/** Best guess for a disc image: by its volume label and console markers, otherwise a PC CD. */
function disc(b: Uint8Array, size: number, name: string): LaunchInfo | null {
  const raw = b.length > 16 && b[0] === 0 && b[1] === 0xff && b[11] === 0; // 2352-byte sectors with sync marks
  const base = raw ? 16 : 0; const head = str(b, base, 16);
  if (head.startsWith("SEGA SEGASATURN")) return cdSystem("saturn", size);
  if (head.startsWith("SEGADISCSYSTEM") || head.startsWith("SEGABOOTDISC")) return cdSystem("segacd", size);
  if (head.startsWith("SEGA SEGAKATANA")) return macConsole("Dreamcast", extOf(name));
  if (str(b, base, 7) === "\x01ZZZZZ\x01") return cdSystem("3do", size);
  if (u32(b, 0x1c) === 0x3d9f33c2) return macConsole("GameCube", extOf(name)); // big-endian C2339F3D
  if (u32(b, 0x18) === 0xa39e1c5d) return macConsole("Wii", extOf(name)); // big-endian 5D1C9EA3
  const pvd = raw ? 16 * 2352 + 24 : 0x8000; const cd001 = str(b, pvd + 1, 5) === "CD001" ? pvd : str(b, pvd - 8 + 1, 5) === "CD001" ? pvd - 8 : -1;
  if (cd001 < 0) return null;
  const sys = str(b, cd001 + 8, 32).trim(), label = str(b, cd001 + 40, 32).trim();
  if (sys === "PLAYSTATION") return size > 800e6 ? macConsole("PlayStation 2", "iso", label) : { ...cdSystem("psx", size, label), note: size > 750e6 ? "Larger than a CD: this may be a PlayStation 2 disc, which needs the Mac app." : undefined };
  if (sys === "PSP GAME") return macConsole("PSP", "iso", label);
  const bootable = str(b, cd001 + 2048 + 7, 23) === "EL TORITO SPECIFICATION" || str(b, cd001 + 2048 + 1, 5) !== "CD001";
  return { kind: "cd", title: label ? `CD image "${label}"` : "CD image", detail: raw ? "CD, raw sectors" : "ISO 9660", ways: size > 2e9 ? [QEMU("cdrom"), PC("cdrom", "32-bit systems only; reads the image piece by piece")] : [PC("cdrom", "Starts from the CD if it can boot, or attach it to your own PC disk"), QEMU("cdrom"), WINE("Mounts the CD as drive D: to run a program from it")], ...(bootable && size > 700e6 ? { note: "Current desktop systems are 64-bit and need the Mac app. The browser PC is a 32-bit machine with up to 1 GB of memory." } : {}) };
}
function cdSystem(id: string, size: number, label = ""): LaunchInfo { const sys = systemById(id)!; return { kind: "cd", title: `${sys.label} disc${label ? ` "${label}"` : ""}`, detail: `${Math.round(size / 1e6)} MB`, ways: [retroWay(sys), MACEMU("cue", "Faster, in its own window")] }; }
function macConsole(system: string, ext: string, label = ""): LaunchInfo { return { kind: "cd", title: `${system} game${label ? ` "${label}"` : ""}`, detail: system, ways: [MACEMU(ext, `Opens in the ${system} emulator you have installed`)], note: `No browser emulator for ${system} exists that is fast enough to use.` }; }

function rom(id: string, detail: string): LaunchInfo { const sys = systemById(id)!; return { kind: "rom", title: `${sys.label} game`, detail, ways: [retroWay(sys), MACEMU(sys.exts[0] ?? "", "In its own window")], ...(sys.note ? { note: sys.note } : {}) }; }

/** Console ROMs that carry a recognisable header, whatever the file is called. */
function romByHeader(b: Uint8Array, name: string): LaunchInfo | null {
  if (str(b, 0, 4) === "NES\x1a") return rom("nes", `iNES, mapper ${(b[6]! >> 4) | (b[7]! & 0xf0)}`);
  if (str(b, 0, 4) === "FDS\x1a" || str(b, 1, 14) === "*NINTENDO-HVC*") return rom("nes", "Famicom Disk System");
  if (u32(b, 0x104) === 0x6666edce && u32(b, 0x108) === 0x0d000bcc) return rom("gb", b[0x143]! & 0x80 ? "Game Boy Color" : "Game Boy");
  if (b[0xb2] === 0x96 && u32(b, 4) === 0x51aeff24) return rom("gba", str(b, 0xa0, 12).replace(/\0.*/, "").trim() || "Game Boy Advance");
  if (u32(b, 0xc0) === 0x51aeff24) return rom("nds", str(b, 0, 12).replace(/\0.*/, "").trim() || "Nintendo DS");
  const n64 = u32(b, 0); if (n64 === 0x40123780 || n64 === 0x12408037 || n64 === 0x80371240) return rom("n64", str(b, 0x20, 20).trim() || "Nintendo 64");
  const sega = str(b, 0x100, 16); if (sega.startsWith("SEGA 32X")) return rom("32x", "32X cartridge"); if (/^ ?SEGA/.test(sega)) return rom("md", str(b, 0x150, 48).replace(/\s+/g, " ").trim() || "Mega Drive");
  if (str(b, 1, 9) === "ATARI7800") return rom("a78", "Atari 7800"); if (str(b, 0, 4) === "LYNX") return rom("lynx", "Atari Lynx");
  if (str(b, 0, 4) === "IWAD" || str(b, 0, 4) === "PWAD") return { ...rom("doom", str(b, 0, 4) === "IWAD" ? "Complete game data" : "Add-on level"), ...(str(b, 0, 4) === "PWAD" ? { note: "This is an add-on: it needs the full game's WAD as well. Zip both together." } : {}) };
  if (str(b, 0, 4) === "PACK" && extOf(name) === "pak") return rom("quake", "Quake game data");
  return null;
}

/** ELF machine numbers that matter for "will this run". */
const ELF: Record<number, [string, string]> = { 3: ["x86", "i386"], 62: ["x86-64", "x86_64"], 40: ["ARM", "arm"], 183: ["ARM64", "aarch64"], 243: ["RISC-V", "riscv64"], 8: ["MIPS", "mips"], 20: ["PowerPC", "ppc"], 21: ["PowerPC 64", "ppc"], 22: ["S/390", "s390x"], 2: ["SPARC", "sparc"], 43: ["SPARC 64", "sparc64"], 258: ["LoongArch", "loongarch64"], 4: ["Motorola 68000", "m68k"] };

export interface IdentifyInput { name: string; size: number; head: Uint8Array; /** Entry names, for a .zip. */ entries?: string[] }
export function identifyProgram({ name, size, head: b, entries }: IdentifyInput): LaunchInfo {
  const ext = extOf(name);
  if (!size) return { kind: "unknown", title: "Empty file", detail: "0 bytes", ways: [] };
  const exe = readExe(b);
  if (exe) {
    if (exe.type === "dos") return { kind: "dos", title: "DOS program", detail: "MZ executable", ways: [DOS("Runs it directly"), PC("floppy", "Inside your own DOS disk")] };
    if (exe.type === "os2") return { kind: "os2", title: "OS/2 program", detail: `${exe.bits}-bit`, ways: [PC("disk", "Inside your own OS/2 disk image"), QEMU("disk", "i386")] };
    return windowsWays(exe);
  }
  if (entries) return identifyZip(name, entries);
  const magic = str(b, 0, 4);
  if (/^[FCZ]WS/.test(magic)) return { kind: "flash", title: "Flash movie or game", detail: `SWF version ${b[3]}`, ways: [{ engine: "flash", where: "browser", label: "Flash player (Ruffle)", why: "Plays it without Adobe Flash" }] };
  const byHeader = romByHeader(b, name); if (byHeader) return byHeader;
  if (magic === "\0asm") {
    if (ext === "wasm") return { kind: "wasm", title: "WebAssembly program", detail: "WASM", ways: [retroWay(systemById("wasm4")!, "If it is a WASM-4 game cartridge")], note: "Only WASM-4 cartridges start on their own. Other modules need the page or program they were built for: zip them together with it." };
  }
  if (magic === "\x7fELF") {
    if (str(b, 8, 2) === "AI") return { kind: "linux", title: "Linux AppImage", detail: "AppImage", ways: [QEMU("disk", ELF[u16(b, 18)]?.[1] ?? "x86_64", "Inside a Linux virtual machine")], note: "The browser's Linux machines are 32-bit; most AppImages are 64-bit." };
    const m = ELF[b[5] === 2 ? (b[18]! << 8) | b[19]! : u16(b, 18)]; const label = m?.[0] ?? "an unknown processor";
    return { kind: "linux", title: "Linux program", detail: `ELF, ${label}`, ways: label === "x86" ? [PC("disk", "Send it to the Linux Sandbox, a 32-bit PC, and run it there")] : m ? [QEMU("disk", m[1], "Inside a Linux virtual machine")] : [], note: label === "x86" ? undefined : `Built for ${label}: the browser's Linux Sandbox is a 32-bit x86 PC and cannot run it.` };
  }
  const iso = disc(b, size, name); if (iso) return iso;
  if (magic === "QFI\xfb") return { kind: "disk", title: "Hard disk image", detail: "QEMU qcow2", ways: [QEMU("disk")], note: "The browser PC reads raw .img disks only. Convert with: qemu-img convert -O raw disk.qcow2 disk.img" };
  if (magic === "KDMV" || str(b, 0, 8) === "conectix" || str(b, 0, 8) === "vhdxfile" || str(b, 0, 40).includes("VirtualBox")) return { kind: "disk", title: "Virtual hard disk", detail: ext.toUpperCase() || "VM disk", ways: [QEMU("disk")], note: "The browser PC reads raw .img disks only." };
  if (ext === "dmg") return { kind: "mac", title: "Mac disk image", detail: "DMG", ways: [], note: "Open it in Finder and drag the app to Applications. It then appears under Mac apps here." };
  if (ext === "pkg" || magic === "xar!") return { kind: "mac", title: "Mac installer", detail: "PKG", ways: [], note: "Installers change your system, so OmniForge does not run them. Open it in Finder." };
  if (["\xfe\xed\xfa\xce", "\xfe\xed\xfa\xcf", "\xce\xfa\xed\xfe", "\xcf\xfa\xed\xfe"].includes(magic)) return { kind: "mac", title: "Mac program", detail: "Mach-O", ways: [], note: "A bare Mac executable runs from the Terminal section of the Mac app. Apps (.app) appear under Mac apps." };
  if (["st", "msa", "stx"].includes(ext)) return { kind: "floppy", title: "Atari ST disk", detail: "", ways: [MACEMU(ext, "In Hatari")], note: "No browser engine here emulates the Atari ST." };
  if (["dsk", "img", "ima", "flp", "vfd", "raw", "hdd", "image"].includes(ext) || (size === 1474560 && u16(b, 510) === 0xaa55)) return rawDisk(b, size, ext);
  if (MAC_ONLY[ext] && ext !== "wad") return macConsole(MAC_ONLY[ext]!, ext);
  if (["html", "htm", "xhtml"].includes(ext) || /^\s*(<!doctype html|<html)/i.test(str(b, 0, 200))) return { kind: "html", title: "Web page or HTML5 game", detail: "HTML", ways: [{ engine: "web", where: "browser", label: "Isolated web page", why: "Runs in its own sandbox with no access to this app" }] };
  if (ext === "com" && size <= 65280) return { kind: "dos", title: "DOS program", detail: "COM file", ways: [DOS("Runs it directly")] };
  if (ext === "bat") return { kind: "dos", title: "DOS batch file", detail: "", ways: [DOS("Zip it with the files it uses")] };
  if (ext === "jsdos") return { kind: "dos", title: "js-dos bundle", detail: "", ways: [DOS("Runs with its own settings")] };
  if (ext === "msi") return { kind: "installer", title: "Windows installer", detail: "MSI", ways: [WINE("Installs into the browser's Windows drive"), MACWINE] };
  if (["cue", "m3u", "ccd", "toc"].includes(ext)) return { kind: "cd", title: "Disc index", detail: ext.toUpperCase(), ways: [], note: "This only lists other files. Zip it together with the .bin tracks it names and add the zip." };
  if (ext === "chd") return { kind: "cd", title: "Compressed disc", detail: "CHD", ways: ["psx", "segacd", "saturn", "3do", "pcfx"].map((id) => retroWay(systemById(id)!, "If it is a disc for this console")), note: "A CHD file does not say which console it is for: choose it." };
  if (["bin", "rom", "cdt", "tap"].includes(ext)) return { kind: "rom", title: "ROM or raw data", detail: "No header that says which machine it is for", ways: ["a26", "md", "coleco", "vectrex", "odyssey2", "c64", "zx", "cpc"].map((id) => retroWay(systemById(id)!, "If it is for this machine")), note: "Choose the machine it was made for." };
  if (["dll", "sys", "drv", "vxd", "ocx"].includes(ext)) return { kind: "data", title: "Library file", detail: ext.toUpperCase(), ways: [], note: "Libraries are used by programs; they are not launched." };
  const known = systemsForExt(ext); if (known.length) return { kind: "rom", title: `${known[0]!.label} file`, detail: `.${ext}`, ways: known.map((x) => retroWay(x)), ...(known[0]!.note ? { note: known[0]!.note } : {}) };
  if (["deb", "rpm", "flatpak", "snap", "apk"].includes(ext) || magic === "!<ar") return { kind: "linux", title: "Linux package", detail: ext.toUpperCase(), ways: [QEMU("disk", "x86_64", "Inside a Linux virtual machine")], note: "Packages are installed inside Linux: upload it in Computer use, or attach it to a virtual machine." };
  if (["7z", "rar", "gz", "xz", "bz2", "zst", "tar", "lzh", "cab"].includes(ext)) return { kind: "archive", title: "Compressed archive", detail: ext.toUpperCase(), ways: [], note: "Unpack it first, or repack it as .zip." };
  return { kind: "unknown", title: "Not a program we recognise", detail: ext ? `.${ext}` : "no file extension", ways: [], note: "You can still choose an engine yourself." };
}

function rawDisk(b: Uint8Array, size: number, ext: string): LaunchInfo {
  const boot = u16(b, 510) === 0xaa55; const fat = str(b, 0x36, 3) === "FAT" || str(b, 0x52, 3) === "FAT";
  const macVol = u16(b, 0x400) === 0x4442 || u16(b, 0x400) === 0xd7d2; // big-endian "BD" (HFS) or D2D7 (MFS)
  if (macVol || str(b, 0, 2) === "ER") return { kind: "disk", title: "Classic Macintosh disk", detail: `${(size / 1e6).toFixed(1)} MB`, ways: [retroWay(systemById("mac")!), QEMU("disk", size > 50e6 ? "ppc" : "m68k", "Mac OS 7 to 9 on an emulated Quadra or Power Mac")] };
  if (["MV - CPC", "EXTENDED"].includes(str(b, 0, 8))) return { kind: "floppy", title: "Amstrad CPC or Spectrum +3 disk", detail: "DSK", ways: [retroWay(systemById("cpc")!), retroWay(systemById("zx")!)] };
  if (size <= 2949120) return { kind: "floppy", title: boot ? "PC start-up floppy" : "Floppy disk", detail: `${Math.round(size / 1024)} KB${fat ? ", FAT" : ""}`, ways: [PC("floppy", boot ? "Starts the PC from it" : "Attach it to a PC that has its own system disk"), QEMU("floppy", "i386")] };
  return { kind: "disk", title: boot ? "PC start-up disk" : "Disk image", detail: `${Math.round(size / 1e6)} MB${ext ? `, .${ext}` : ""}`, ways: size > 4e9 ? [QEMU("disk"), PC("disk", "32-bit systems only")] : [PC("disk", "Starts the PC from it. 32-bit systems up to 1 GB of memory"), QEMU("disk")] };
}

/** A zip can be a program's folder, a game set, an Android app and more: the names inside say which. */
function identifyZip(name: string, entries: string[]): LaunchInfo {
  const ext = extOf(name); const files = entries.filter((e) => !e.endsWith("/") && !/(^|\/)(__MACOSX|\.DS_Store)/.test(e)); const low = files.map((f) => f.toLowerCase()); const has = (r: RegExp) => low.some((f) => r.test(f));
  if (ext === "ipa" || has(/^payload\/[^/]+\.app\//)) return { kind: "ios", title: "iPhone or iPad app", detail: "IPA", ways: [], note: "iOS apps are signed and encrypted for Apple devices. Nothing outside one can run them; an app built from source runs in Xcode's Simulator." };
  if (low.includes("androidmanifest.xml") || ext === "apk") return { kind: "android", title: "Android app", detail: "APK", ways: [MACEMU("apk", "Installs it in your running Android emulator")], note: "No browser engine runs current Android apps. An x86 Android 4.4 disk image does start in the PC engine, slowly." };
  if (["xapk", "apks", "apkm"].includes(ext)) return { kind: "android", title: "Split Android app", detail: ext.toUpperCase(), ways: [], note: "Unpack it and use the .apk files inside." };
  if (ext === "jar" || low.includes("meta-inf/manifest.mf")) return { kind: "java", title: "Java program", detail: "JAR", ways: [retroWay(systemById("j2me")!, "If it is a phone game (MIDlet)"), MACEMU("jar", "Runs in the Java installed on your Mac")], note: "Desktop Java programs need Java on your Mac." };
  if (has(/^\.jsdos\//)) return { kind: "dos", title: "js-dos bundle", detail: `${files.length} files`, ways: [DOS("Runs with its own settings")] };
  if (ext === "love") return { kind: "archive", title: "LÖVE game", detail: "", ways: [retroWay(systemById("lutro")!, "Simple games only"), MACEMU("love", "Opens in LÖVE")] };
  if (has(/^[^/]+\.app\/contents\/macos\//)) return { kind: "mac", title: "Mac app in a zip", detail: "", ways: [], note: "Unzip it and move the app to Applications. It then appears under Mac apps here." };
  if (has(/(^|\/)index\.html?$/)) return { kind: "html", title: "Web app or HTML5 game", detail: `${files.length} files`, ways: [{ engine: "web", where: "browser", label: "Isolated web page", why: "Runs in its own sandbox with no access to this app" }] };
  const roms = [...new Set(low.flatMap((f) => systemsForExt(extOf(f)).map((x) => x.id)))].filter((id) => id !== "lutro" || has(/(^|\/)main\.lua$/));
  if (roms.length && !has(/\.exe$/)) return { kind: "rom", title: `${systemById(roms[0]!)!.label} files in a zip`, detail: `${files.length} files`, ways: roms.map((id) => retroWay(systemById(id)!)) };
  if (has(/\.(cue|gdi)$/)) return { kind: "cd", title: "Disc in a zip", detail: `${files.length} files`, ways: ["psx", "segacd", "saturn", "3do", "pcfx"].map((id) => retroWay(systemById(id)!, "If it is a disc for this console")) };
  if (has(/\.(exe|com|bat)$/)) return { kind: "archive", title: "Program folder in a zip", detail: `${files.length} files`, ways: [WINE("If it is a Windows program"), DOS("If it is a DOS program")], note: "Each .exe inside is checked before it starts, and the right engine is suggested." };
  if (has(/\.(iso|img|ima|flp)$/)) return { kind: "disk", title: "Disk image in a zip", detail: `${files.length} files`, ways: [PC("disk", "The image is unpacked first")] };
  if (files.length && files.every((f) => !f.includes("/")) && /^[a-z0-9_]{2,12}\.zip$/i.test(name.split(/[\\/]/).pop() ?? "")) return { kind: "rom", title: "Possibly an arcade game set", detail: `${files.length} chips`, ways: [retroWay(systemById("arcade")!), retroWay(systemById("mame")!)], note: "Keep the file name as it is: arcade emulators use it to find the game." };
  return { kind: "archive", title: "Zip archive", detail: `${files.length} files`, ways: [], note: "There is no program inside that we recognise. You can still choose an engine yourself." };
}

/** Every engine the user may pick by hand when the guess is wrong. */
export function allWays(): LaunchWay[] { return [WINE("Any 16 or 32-bit Windows program"), DOS("Any DOS program or a zip of one"), PC("cdrom", "As a CD"), PC("disk", "As a hard disk"), PC("floppy", "As a floppy disk"), { engine: "flash", where: "browser", label: "Flash player (Ruffle)", why: "SWF" }, { engine: "web", where: "browser", label: "Isolated web page", why: "HTML or a zip with index.html" }, ...RETRO_SYSTEMS.filter((x) => !x.standalone).map((x) => retroWay(x)), QEMU("cdrom"), QEMU("disk"), MACWINE]; }
