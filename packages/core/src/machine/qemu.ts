/**
 * Emulated computers of many CPU types with the user's own QEMU. Everything here is PURE: the engine finds the binaries, runs them and
 * relays the screen; these functions describe the machines, check a request and build the argv (tested).
 * The guest gets the disk images it was given and nothing else of the host: no shared folders, no port forwards, no user config files.
 */

export type QemuArchId = "x86_64" | "i386" | "aarch64" | "arm" | "ppc" | "m68k" | "riscv64" | "sparc" | "sparc64" | "mips" | "mipsel" | "alpha" | "s390x" | "hppa" | "loongarch64";
export type QemuDiskFormat = "raw" | "qcow2" | "vdi" | "vmdk" | "vhdx" | "vpc";
export type QemuAccel = "hvf" | "kvm" | "tcg";
export type QemuBoot = "cdrom" | "disk" | "floppy";
export const QEMU_DISK_FORMATS: QemuDiskFormat[] = ["raw", "qcow2", "vdi", "vmdk", "vhdx", "vpc"];
/** Four IDE slots with one kept for the CD; the other machines follow the same limit. */
export const QEMU_MAX_DISKS = 3;

export interface QemuArch {
  id: QemuArchId; label: string; bin: string;
  /** Default machine model, and others worth offering. */
  machine: string; machines: string[];
  /** Default CPU when emulating (with hvf/kvm the host's own CPU is used). */
  cpu: string;
  memoryMb: number; maxMemoryMb: number; maxCpus: number;
  /** The display adapter; "built-in" = part of the board. */
  video: string;
  /** Network card; empty = the board's own default. */
  nic: string;
  /** How disks attach: on-board IDE or SCSI, PCI/USB devices on a "virt" board, or IBM channel devices. */
  bus: "ide" | "scsi" | "virt" | "ccw";
  sound: boolean; floppy: boolean;
  /** The board has no usable boot ROM of its own in QEMU: it starts a Linux kernel, or the user's own ROM where `bios` is listed. */
  needs?: ("kernel" | "bios")[];
  /** UEFI firmware shipped with QEMU (or the distribution) that this board needs to start an installer, and the option it goes in. */
  firmware?: { option: "bios" | "pflash"; files: string[] };
  notes: string;
}

export const QEMU_ARCHES: QemuArch[] = [
  { id: "x86_64", label: "PC, 64-bit (x86-64)", bin: "qemu-system-x86_64", machine: "pc", machines: ["pc", "q35"], cpu: "max", memoryMb: 2048, maxMemoryMb: 65_536, maxCpus: 32, video: "std", nic: "e1000", bus: "ide", sound: true, floppy: true, notes: "Windows, Linux, BSD and other PC systems from CD, disk or floppy images (BIOS start)." },
  { id: "i386", label: "PC, 32-bit (386 to Pentium 4)", bin: "qemu-system-i386", machine: "pc", machines: ["pc", "q35"], cpu: "qemu32", memoryMb: 512, maxMemoryMb: 3584, maxCpus: 8, video: "std", nic: "rtl8139", bus: "ide", sound: true, floppy: true, notes: "DOS, Windows 3.1 to XP, OS/2, BeOS and 32-bit Linux. For Windows 95/98 choose the CPU pentium or pentium2 and 256 MB." },
  { id: "aarch64", label: "Arm, 64-bit (AArch64)", bin: "qemu-system-aarch64", machine: "virt", machines: ["virt"], cpu: "cortex-a72", memoryMb: 2048, maxMemoryMb: 65_536, maxCpus: 8, video: "ramfb", nic: "virtio-net-pci", bus: "virt", sound: true, floppy: false, firmware: { option: "bios", files: ["edk2-aarch64-code.fd", "/usr/share/qemu-efi-aarch64/QEMU_EFI.fd", "/usr/share/AAVMF/AAVMF_CODE.fd"] }, notes: "Arm Linux and BSD installers (UEFI). Runs at near native speed on Apple Silicon." },
  { id: "arm", label: "Arm, 32-bit (ARMv7)", bin: "qemu-system-arm", machine: "virt", machines: ["virt"], cpu: "cortex-a15", memoryMb: 1024, maxMemoryMb: 3072, maxCpus: 8, video: "virtio-gpu-pci", nic: "virtio-net-pci", bus: "virt", sound: true, floppy: false, firmware: { option: "bios", files: ["edk2-arm-code.fd", "/usr/share/AAVMF/AAVMF32_CODE.fd"] }, notes: "32-bit Arm Linux with UEFI or a kernel file." },
  { id: "ppc", label: "PowerPC (Power Mac G3/G4)", bin: "qemu-system-ppc", machine: "mac99", machines: ["mac99", "g3beige"], cpu: "g4", memoryMb: 512, maxMemoryMb: 2047, maxCpus: 1, video: "std", nic: "", bus: "ide", sound: false, floppy: false, notes: "Mac OS 9 and Mac OS X 10.0 to 10.5 (mac99), or Mac OS 8.5 to 9 (g3beige, CPU g3)." },
  { id: "m68k", label: "Motorola 68k (Macintosh Quadra 800)", bin: "qemu-system-m68k", machine: "q800", machines: ["q800"], cpu: "m68040", memoryMb: 128, maxMemoryMb: 1000, maxCpus: 1, video: "built-in", nic: "dp83932", bus: "scsi", sound: false, floppy: false, needs: ["bios", "kernel"], notes: "Mac OS 7.1 to 8.1 with your own Quadra 800 ROM file, or 68k Linux with a kernel file." },
  { id: "riscv64", label: "RISC-V, 64-bit", bin: "qemu-system-riscv64", machine: "virt", machines: ["virt"], cpu: "rv64", memoryMb: 2048, maxMemoryMb: 65_536, maxCpus: 8, video: "virtio-gpu-pci", nic: "virtio-net-pci", bus: "virt", sound: true, floppy: false, firmware: { option: "pflash", files: ["edk2-riscv-code.fd", "/usr/share/qemu-efi-riscv64/RISCV_VIRT_CODE.fd"] }, notes: "RISC-V Linux with UEFI or a kernel file." },
  { id: "sparc", label: "SPARC, 32-bit (SPARCstation)", bin: "qemu-system-sparc", machine: "SS-5", machines: ["SS-5", "SS-10", "SS-20"], cpu: "", memoryMb: 256, maxMemoryMb: 512, maxCpus: 1, video: "tcx", nic: "lance", bus: "scsi", sound: false, floppy: true, notes: "Solaris 2.x, SunOS and NetBSD. The SS-5 holds at most 256 MB." },
  { id: "sparc64", label: "SPARC, 64-bit (UltraSPARC)", bin: "qemu-system-sparc64", machine: "sun4u", machines: ["sun4u"], cpu: "", memoryMb: 512, maxMemoryMb: 2048, maxCpus: 1, video: "std", nic: "sunhme", bus: "ide", sound: false, floppy: false, notes: "Linux and BSD for UltraSPARC." },
  { id: "mips", label: "MIPS, big-endian (Malta)", bin: "qemu-system-mips", machine: "malta", machines: ["malta"], cpu: "", memoryMb: 256, maxMemoryMb: 2048, maxCpus: 1, video: "cirrus", nic: "pcnet", bus: "ide", sound: false, floppy: true, needs: ["kernel", "bios"], notes: "Linux with a Malta kernel file." },
  { id: "mipsel", label: "MIPS, little-endian (Malta)", bin: "qemu-system-mipsel", machine: "malta", machines: ["malta"], cpu: "", memoryMb: 256, maxMemoryMb: 2048, maxCpus: 1, video: "cirrus", nic: "pcnet", bus: "ide", sound: false, floppy: true, needs: ["kernel", "bios"], notes: "Linux with a Malta kernel file." },
  { id: "alpha", label: "DEC Alpha (Clipper)", bin: "qemu-system-alpha", machine: "clipper", machines: ["clipper"], cpu: "", memoryMb: 512, maxMemoryMb: 2048, maxCpus: 4, video: "std", nic: "e1000", bus: "ide", sound: false, floppy: false, needs: ["kernel"], notes: "Linux with an Alpha kernel file (QEMU has no SRM console, so discs do not start by themselves)." },
  { id: "s390x", label: "IBM Z (s390x)", bin: "qemu-system-s390x", machine: "s390-ccw-virtio", machines: ["s390-ccw-virtio"], cpu: "", memoryMb: 2048, maxMemoryMb: 65_536, maxCpus: 8, video: "virtio-gpu-ccw", nic: "", bus: "ccw", sound: false, floppy: false, notes: "Linux for IBM Z. The screen stays empty until Linux loads its virtio-gpu driver: early boot text goes to the mainframe console, which is not shown." },
  { id: "hppa", label: "HP PA-RISC (B160L)", bin: "qemu-system-hppa", machine: "B160L", machines: ["B160L", "C3700"], cpu: "", memoryMb: 512, maxMemoryMb: 3584, maxCpus: 1, video: "built-in", nic: "tulip", bus: "scsi", sound: false, floppy: false, notes: "Linux and HP-UX 11 for PA-RISC." },
  { id: "loongarch64", label: "LoongArch, 64-bit", bin: "qemu-system-loongarch64", machine: "virt", machines: ["virt"], cpu: "la464", memoryMb: 2048, maxMemoryMb: 65_536, maxCpus: 4, video: "virtio-gpu-pci", nic: "virtio-net-pci", bus: "virt", sound: true, floppy: false, firmware: { option: "bios", files: ["edk2-loongarch64-code.fd"] }, notes: "LoongArch Linux with UEFI or a kernel file." },
];

export interface MachineSpec {
  arch: QemuArchId; machine?: string; cpu?: string; memoryMb: number; cpus: number;
  cdrom?: string; disks: { path: string; format: QemuDiskFormat }[]; floppy?: string;
  kernel?: string; initrd?: string; append?: string; bios?: string; pflash?: string;
  network: boolean; sound?: boolean; boot?: QemuBoot; accel?: QemuAccel;
  /** A pointer that follows the mouse exactly (default on where the board has USB; older systems without a driver use the PS/2 mouse). */
  usbTablet?: boolean;
  /** Disks and floppy stay unchanged: what the guest writes is thrown away when it stops. */
  readOnly?: boolean;
}

export const qemuArch = (id: string): QemuArch | undefined => QEMU_ARCHES.find((a) => a.id === id);

const NAME = /^[\w.-]{1,80}$/; // no "," or "=": those would add options that open files
const CONTROL = /[\u0000-\u001f\u007f]/;
const whole = (n: unknown, min: number, max: number) => Number.isInteger(n) && (n as number) >= min && (n as number) <= max;

/** What is wrong with a machine description, in the user's words, or null. */
export function machineProblem(s: MachineSpec): string | null {
  const a = qemuArch(s.arch); if (!a) return "Unknown processor type.";
  if (s.machine !== undefined && !NAME.test(s.machine)) return "The machine model may only have letters, digits, dots, dashes and underscores.";
  if (s.cpu !== undefined && !NAME.test(s.cpu)) return "The CPU model may only have letters, digits, dots, dashes and underscores.";
  if (!whole(s.memoryMb, 4, a.maxMemoryMb)) return `Memory must be a whole number of MB from 4 to ${a.maxMemoryMb} for ${a.label}.`;
  if (!whole(s.cpus, 1, a.maxCpus)) return a.maxCpus === 1 ? `${a.label} has one processor.` : `Processors must be a whole number from 1 to ${a.maxCpus} for ${a.label}.`;
  if (!Array.isArray(s.disks) || s.disks.length > QEMU_MAX_DISKS) return `A machine can have up to ${QEMU_MAX_DISKS} disks.`;
  if (s.disks.some((d) => !QEMU_DISK_FORMATS.includes(d.format))) return `Disk format must be one of ${QEMU_DISK_FORMATS.join(", ")}.`;
  for (const p of [s.cdrom, s.floppy, s.kernel, s.initrd, s.bios, s.pflash, ...s.disks.map((d) => d.path)]) if (p !== undefined && (typeof p !== "string" || !p.startsWith("/") || p.length > 1000 || CONTROL.test(p))) return "Every file must be an absolute path without line breaks.";
  if (s.boot !== undefined && !["cdrom", "disk", "floppy"].includes(s.boot)) return "Start from must be cdrom, disk or floppy.";
  if (s.accel !== undefined && !["hvf", "kvm", "tcg"].includes(s.accel)) return "Acceleration must be hvf, kvm or tcg.";
  if (s.floppy && !a.floppy) return `${a.label} has no floppy drive.`;
  if (s.sound && !a.sound) return `Sound is not emulated for ${a.label}.`;
  if ((s.boot === "cdrom" && !s.cdrom) || (s.boot === "disk" && !s.disks.length) || (s.boot === "floppy" && !s.floppy)) return `There is no ${s.boot === "cdrom" ? "CD image" : s.boot} to start from.`;
  if (s.append !== undefined && (typeof s.append !== "string" || s.append.length > 2000 || CONTROL.test(s.append))) return "Kernel options must be one line of at most 2000 characters.";
  if ((s.initrd || s.append) && !s.kernel) return "An initial RAM disk or kernel options need a kernel file.";
  if (s.initrd?.includes(",")) return "The initial RAM disk's file name must not have a comma (QEMU would read it as a list of files).";
  if (s.bios && s.pflash) return "Choose a BIOS file or a flash image, not both.";
  if (a.needs && !a.needs.some((k) => s[k])) return a.id === "m68k" ? "The Quadra 800 needs its ROM file (as BIOS) or a Linux kernel file." : `${a.label} needs a Linux kernel file: QEMU has no boot ROM for it.`;
  if (!s.cdrom && !s.disks.length && !s.floppy && !s.kernel && !s.bios && !s.pflash) return "Add a CD, disk, floppy or kernel to start from.";
  return null;
}

/** A value inside a QEMU option list: a comma would start the next option, so QEMU wants it doubled. */
export const qemuOptValue = (v: string) => v.replace(/,/g, ",,");

/** argv (after the binary). `audio` is QEMU's host sound driver (coreaudio, pa, …); without one the guest's sound card is silent. */
export function qemuArgs(s: MachineSpec, o: { vnc: string; qmp: string; audio?: string }): string[] {
  const p = machineProblem(s); if (p) throw new Error(p);
  const a = qemuArch(s.arch)!; const machine = s.machine ?? a.machine; const accel = s.accel ?? "tcg";
  const x86 = a.id === "x86_64" || a.id === "i386";
  const cpu = s.cpu ?? (accel === "tcg" ? a.cpu : "host");
  const out = ["-no-user-config"];
  if (a.id !== "hppa") out.push("-nodefaults"); // PA-RISC boards only add their built-in display when defaults are on
  // via=pmu + USB is what Mac OS 9.2 and Mac OS X expect from a mac99; it also creates the USB keyboard and mouse
  out.push("-machine", machine === "mac99" ? "mac99,via=pmu,usb=on" : machine, "-accel", accel);
  if (cpu) out.push("-cpu", cpu);
  out.push("-m", `${s.memoryMb}M`, "-smp", String(s.cpus));
  out.push("-display", "none", "-vnc", `unix:${qemuOptValue(o.vnc)}`, "-qmp", `unix:${qemuOptValue(o.qmp)},server=on,wait=off`, "-monitor", "none", "-serial", "none", "-parallel", "none");

  // ramfb is drawn by UEFI; a kernel started directly needs an adapter Linux has a driver for
  const video = a.video === "ramfb" && s.kernel ? "virtio-gpu-pci" : a.video;
  if (["std", "cirrus", "tcx"].includes(video)) out.push("-vga", video); else if (video !== "built-in") out.push("-vga", "none", "-device", video);

  const tablet = s.usbTablet !== false;
  if (a.bus === "virt") out.push("-device", "qemu-xhci", "-device", "usb-kbd", "-device", tablet ? "usb-tablet" : "usb-mouse");
  else if (a.bus === "ccw") out.push("-device", "virtio-keyboard-ccw", "-device", tablet ? "virtio-tablet-ccw" : "virtio-mouse-ccw");
  else if ((x86 && tablet) || (a.id === "ppc" && s.usbTablet)) out.push("-usb", "-device", "usb-tablet");

  // the device to start from: a boot order letter for on-board controllers, bootindex for the rest
  const first: QemuBoot = s.boot ?? (s.cdrom ? "cdrom" : s.disks.length || !s.floppy ? "disk" : "floppy");
  const letter = { cdrom: "d", disk: "c", floppy: "a" }[first];
  if (a.bus === "ide" || a.bus === "scsi") out.push("-boot", `order=${letter}${x86 ? "dc".replace(letter, "") : ""}`);
  let next = 1; const index = (k: QemuBoot, i = 0) => (k === first && i === 0 ? 0 : next++);

  const keep = s.readOnly ? ",snapshot=on" : "";
  if (s.floppy) out.push("-drive", `if=floppy,index=0,id=fd0,format=raw${keep},file=${qemuOptValue(s.floppy)}`);
  if (s.cdrom) {
    const img = `id=cd0,media=cdrom,format=raw,readonly=on,file=${qemuOptValue(s.cdrom)}`;
    if (a.bus === "ide") out.push("-drive", `if=ide,index=2,${img}`);
    else {
      out.push("-drive", `if=none,${img}`);
      if (a.bus === "virt") out.push("-device", `usb-storage,drive=cd0,bootindex=${index("cdrom")}`);
      else if (a.bus === "ccw") out.push("-device", "virtio-scsi-ccw", "-device", `scsi-cd,drive=cd0,bootindex=${index("cdrom")}`);
      else out.push("-device", `scsi-cd,drive=cd0,scsi-id=${a.id === "m68k" ? 3 : 2}`);
    }
  }
  s.disks.forEach((d, i) => {
    const id = `hd${i}`; const img = `id=${id},media=disk,format=${d.format}${keep},file=${qemuOptValue(d.path)}`;
    if (a.bus === "ide") return void out.push("-drive", `if=ide,index=${[0, 1, 3][i]},${img}`);
    out.push("-drive", `if=none,${img}`);
    if (a.bus === "scsi") out.push("-device", `scsi-hd,drive=${id},scsi-id=${(a.id === "m68k" ? [0, 1, 2] : [0, 1, 3])[i]}`);
    // NVMe on Arm: every current Arm system has a driver for it, Windows included
    else out.push("-device", `${a.bus === "ccw" ? "virtio-blk-ccw" : a.id === "aarch64" ? `nvme,serial=${id}` : "virtio-blk-pci"},drive=${id},bootindex=${index("disk", i)}`);
  });

  if (s.bios) out.push("-bios", s.bios);
  if (s.pflash) out.push("-drive", `if=pflash,unit=0,format=raw,readonly=on,file=${qemuOptValue(s.pflash)}`);
  if (s.kernel) out.push("-kernel", s.kernel);
  if (s.initrd) out.push("-initrd", s.initrd);
  if (s.append) out.push("-append", s.append);

  out.push("-nic", s.network ? `user,restrict=off${a.nic ? `,model=${a.nic}` : ""}` : "none");
  // in.voices=0: playback only, the guest never gets the host's microphone
  if (s.sound) out.push("-audiodev", `${o.audio ?? "none"},id=snd0,in.voices=0`, ...(a.id === "i386" ? ["-device", "AC97,audiodev=snd0"] : ["-device", "intel-hda", "-device", "hda-output,audiodev=snd0"]));
  return out;
}

/** argv for `qemu-img` to make an empty disk that grows as it fills. */
export function qemuImgCreateArgs(path: string, gb: number): string[] {
  if (!path.startsWith("/") || CONTROL.test(path)) throw new Error("The disk must be an absolute path without line breaks.");
  if (!whole(gb, 1, 2048)) throw new Error("Disk size must be a whole number of GB from 1 to 2048.");
  return ["create", "-q", "-f", "qcow2", path, `${gb}G`];
}
