import { describe, expect, it } from "vitest";
import { QEMU_ARCHES, machineProblem, qemuArgs, qemuImgCreateArgs, qemuOptValue, type MachineSpec } from "../src/machine/qemu";

const SOCK = { vnc: "/t/v", qmp: "/t/q" };
const pc = (o: Partial<MachineSpec> = {}): MachineSpec => ({ arch: "x86_64", memoryMb: 512, cpus: 1, disks: [], cdrom: "/f/os.iso", network: false, ...o });
/** The values given to an option, in order. */
const all = (args: string[], opt: string) => args.flatMap((a, i) => (a === opt ? [args[i + 1]!] : []));

describe("QEMU argv", () => {
  it("a PC with a CD, two disks and a floppy: the whole command line", () => {
    expect(qemuArgs(pc({ disks: [{ path: "/f/a.qcow2", format: "qcow2" }, { path: "/f/b.img", format: "raw" }], floppy: "/f/dos.img", cpus: 2 }), SOCK)).toEqual([
      "-no-user-config", "-nodefaults", "-machine", "pc", "-accel", "tcg", "-cpu", "max", "-m", "512M", "-smp", "2",
      "-display", "none", "-vnc", "unix:/t/v", "-qmp", "unix:/t/q,server=on,wait=off", "-monitor", "none", "-serial", "none", "-parallel", "none",
      "-vga", "std", "-usb", "-device", "usb-tablet", "-boot", "order=dc",
      "-drive", "if=floppy,index=0,id=fd0,format=raw,file=/f/dos.img",
      "-drive", "if=ide,index=2,id=cd0,media=cdrom,format=raw,readonly=on,file=/f/os.iso",
      "-drive", "if=ide,index=0,id=hd0,media=disk,format=qcow2,file=/f/a.qcow2",
      "-drive", "if=ide,index=1,id=hd1,media=disk,format=raw,file=/f/b.img",
      "-nic", "none",
    ]);
  });
  it("network only on request, and never with host ports or folders, for every processor type", () => {
    for (const a of QEMU_ARCHES) {
      const s: MachineSpec = { arch: a.id, memoryMb: a.memoryMb, cpus: 1, disks: [{ path: "/f/d", format: "raw" }], cdrom: "/f/c", kernel: "/f/k", network: false };
      const off = qemuArgs(s, SOCK); const on = qemuArgs({ ...s, network: true }, SOCK);
      expect(all(off, "-nic"), a.id).toEqual(["none"]);
      expect(all(on, "-nic"), a.id).toHaveLength(1); expect(all(on, "-nic")[0], a.id).toMatch(/^user,restrict=off(,model=[\w-]+)?$/);
      expect(on.join(" "), a.id).not.toMatch(/hostfwd|guestfwd|smb=|tftp|virtfs|fsdev|vhost-user|-netdev/);
      for (const args of [off, on]) { expect(all(args, "-vnc")).toEqual(["unix:/t/v"]); expect(all(args, "-display")).toEqual(["none"]); expect(all(args, "-monitor")).toEqual(["none"]); expect(args.filter((x) => x === "file=/f/d" || x.includes("file=/f/d"))).toHaveLength(1); }
      expect(a.machines).toContain(a.machine); expect(a.memoryMb).toBeLessThanOrEqual(a.maxMemoryMb);
    }
    expect(new Set(QEMU_ARCHES.map((a) => a.id)).size).toBe(15);
  });
  it("Arm: UEFI on ramfb, USB keyboard and tablet, the CD starts first; a kernel file gets virtio-gpu instead", () => {
    const s: MachineSpec = { arch: "aarch64", memoryMb: 2048, cpus: 4, cdrom: "/f/c.iso", disks: [{ path: "/f/d.qcow2", format: "qcow2" }], bios: "/fw/edk2.fd", network: true, accel: "hvf" };
    const a = qemuArgs(s, SOCK);
    expect(all(a, "-machine")).toEqual(["virt"]); expect(all(a, "-cpu")).toEqual(["host"]); expect(all(a, "-bios")).toEqual(["/fw/edk2.fd"]);
    expect(all(a, "-device")).toEqual(["ramfb", "qemu-xhci", "usb-kbd", "usb-tablet", "usb-storage,drive=cd0,bootindex=0", "nvme,serial=hd0,drive=hd0,bootindex=1"]);
    expect(all(qemuArgs({ ...s, boot: "disk" }, SOCK), "-device").slice(4)).toEqual(["usb-storage,drive=cd0,bootindex=1", "nvme,serial=hd0,drive=hd0,bootindex=0"]);
    expect(all(qemuArgs({ ...s, bios: undefined, kernel: "/f/Image" }, SOCK), "-device")[0]).toBe("virtio-gpu-pci");
  });
  it("Macs: a mac99 with PMU and USB, a Quadra with SCSI ids", () => {
    expect(all(qemuArgs({ arch: "ppc", memoryMb: 512, cpus: 1, cdrom: "/f/c", disks: [], network: true }, SOCK), "-machine")).toEqual(["mac99,via=pmu,usb=on"]);
    expect(all(qemuArgs({ arch: "m68k", memoryMb: 128, cpus: 1, cdrom: "/f/c", disks: [{ path: "/f/d", format: "raw" }], bios: "/f/rom", network: false }, SOCK), "-device")).toEqual(["scsi-cd,drive=cd0,scsi-id=3", "scsi-hd,drive=hd0,scsi-id=0"]);
  });
  it("read-only disks discard writes; sound plays but never records", () => {
    const a = qemuArgs(pc({ disks: [{ path: "/f/a", format: "raw" }], readOnly: true, sound: true }), { ...SOCK, audio: "coreaudio" });
    expect(all(a, "-drive")[1]).toBe("if=ide,index=0,id=hd0,media=disk,format=raw,snapshot=on,file=/f/a");
    expect(all(a, "-audiodev")).toEqual(["coreaudio,id=snd0,in.voices=0"]); expect(a.join(" ")).not.toMatch(/hda-duplex|hda-micro/);
  });
  it("a comma in a path is doubled, so it cannot start another option", () => {
    expect(qemuOptValue("a,b,,c")).toBe("a,,b,,,,c");
    const a = qemuArgs(pc({ cdrom: "/f/x,file=/etc/passwd", disks: [{ path: "/f/y,snapshot=off", format: "raw" }], pflash: "/f/z,readonly=off" }), { vnc: "/t,to=9/v", qmp: "/t,x/q" });
    expect(all(a, "-drive")).toEqual([
      "if=ide,index=2,id=cd0,media=cdrom,format=raw,readonly=on,file=/f/x,,file=/etc/passwd",
      "if=ide,index=0,id=hd0,media=disk,format=raw,file=/f/y,,snapshot=off",
      "if=pflash,unit=0,format=raw,readonly=on,file=/f/z,,readonly=off",
    ]);
    expect(all(a, "-vnc")).toEqual(["unix:/t,,to=9/v"]); expect(all(a, "-qmp")).toEqual(["unix:/t,,x/q,server=on,wait=off"]);
  });
});

describe("machineProblem", () => {
  it("accepts a plain machine", () => { expect(machineProblem(pc())).toBeNull(); });
  it.each<[string, Partial<MachineSpec>, RegExp]>([
    ["unknown arch", { arch: "z80" as never }, /processor type/],
    ["machine with an extra property", { machine: "pc,dumpdtb=/tmp/x" }, /machine model/],
    ["machine with a key", { machine: "type=pc" }, /machine model/],
    ["CPU with an extra property", { cpu: "max,host-cache-info=on" }, /CPU model/],
    ["empty CPU", { cpu: "" }, /CPU model/],
    ["CPU with a line break", { cpu: "max\n" }, /CPU model/],
    ["too little memory", { memoryMb: 1 }, /Memory/], ["too much memory", { memoryMb: 1e9 }, /Memory/], ["memory not a number", { memoryMb: NaN }, /Memory/], ["memory as text", { memoryMb: "512,slots=2" as never }, /Memory/],
    ["no processor", { cpus: 0 }, /Processors/], ["half a processor", { cpus: 1.5 }, /Processors/], ["too many processors", { cpus: 999 }, /Processors/],
    ["relative path", { cdrom: "os.iso" }, /absolute/], ["protocol instead of a path", { cdrom: "nbd://host/x" }, /absolute/], ["json: pseudo path", { disks: [{ path: "json:{}", format: "raw" }] }, /absolute/],
    ["NUL in a path", { cdrom: "/a\0b" }, /absolute/], ["line break in a path", { kernel: "/a\nb" }, /absolute/],
    ["made-up format", { disks: [{ path: "/d", format: "raw,file.driver=ssh" as never }] }, /format/],
    ["four disks", { disks: Array.from({ length: 4 }, () => ({ path: "/d", format: "raw" as const })) }, /up to 3/],
    ["made-up accelerator", { accel: "tcg,x=1" as never }, /Acceleration/], ["made-up boot", { boot: "c,splash=/x" as never }, /Start from/],
    ["boot from a missing disk", { boot: "disk" }, /no disk/], ["nothing to start", { cdrom: undefined }, /Add a CD/],
    ["kernel options without a kernel", { append: "quiet" }, /kernel file/], ["two-line kernel options", { kernel: "/k", append: "a\nb" }, /one line/],
    ["RAM disk list", { kernel: "/k", initrd: "/a,/etc/passwd" }, /comma/], ["BIOS and flash", { bios: "/b", pflash: "/p" }, /not both/],
    ["floppy on an Arm board", { arch: "aarch64", floppy: "/f" }, /no floppy/], ["sound on a Power Mac", { arch: "ppc", sound: true }, /Sound/], ["two processors on a Power Mac", { arch: "ppc", cpus: 2 }, /one processor/],
    ["a Quadra without its ROM", { arch: "m68k", memoryMb: 128 }, /ROM/], ["an Alpha without a kernel", { arch: "alpha" }, /kernel/],
  ])("refuses: %s", (_n, o, re) => { expect(machineProblem(pc(o))).toMatch(re); expect(() => qemuArgs(pc(o), SOCK)).toThrow(re); });
  it("qemu-img create: sparse qcow2 with a checked size", () => {
    expect(qemuImgCreateArgs("/d/x.qcow2", 20)).toEqual(["create", "-q", "-f", "qcow2", "/d/x.qcow2", "20G"]);
    for (const gb of [0, 2049, 1.5, NaN]) expect(() => qemuImgCreateArgs("/d/x", gb)).toThrow(/1 to 2048/);
    expect(() => qemuImgCreateArgs("-o", 1)).toThrow(/absolute/);
  });
});
