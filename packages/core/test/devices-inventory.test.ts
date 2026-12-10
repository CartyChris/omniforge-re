import { describe, expect, it } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { parsePlist, PlistError, type PlistValue } from "../src/hardware/devices/plist";
import {
  diffInventory, ideviceToDevice, mergeDevices, mergeUsbRecords, parseAdbDevices, parseFastbootDevices, parseGphotoAutoDetect, parseIdeviceIds, parseIdeviceInfo,
  parseIoregUsb, parseLsblk, parseWinPnp, parseSpBluetooth, parseSpCameras, parseSpDisplays, parseSpThunderbolt, parseSpUsb, parseSysfsUsb, parseUsbId, parseV4l2, pnpFromId, usbRecordToDevice,
} from "../src/hardware/devices/inventory";

const FX = path.join(__dirname, "fixtures/devices/inventory");
const fx = (f: string) => fs.readFileSync(path.join(FX, f), "utf8");

/** Same shape the Python reference writes: ints as strings (bigint-safe), data base64, dates ISO. */
function view(v: PlistValue): unknown {
  if (typeof v === "boolean") return v;
  if (typeof v === "number") return Number.isInteger(v) ? { int: String(v) } : { real: v };
  if (typeof v === "bigint") return { int: v.toString() };
  if (v instanceof Uint8Array) return { data: Buffer.from(v).toString("base64") };
  if (Array.isArray(v)) return v.map(view);
  if (v && typeof v === "object") return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, view(x)]));
  return v;
}

describe("plist reader vs Python plistlib", () => {
  const expected = JSON.parse(fx("plist-expected.json"));
  it("decodes every type exactly as plistlib does", () => {
    const got = view(parsePlist(fx("types.plist"))) as any;
    // plistlib returns a datetime; ours keeps the ISO text — compare dates separately
    expect(got.date).toBe(expected.types.date.date);
    expect({ ...got, date: null }).toEqual({ ...expected.types, date: null });
  });
  it("decodes the ioreg-style USB tree exactly as plistlib does", () => {
    expect(view(parsePlist(fx("ioreg-usb.plist")))).toEqual(expected.ioreg);
  });
  it("rejects malformed documents with PlistError and never hangs", () => {
    for (const bad of ["", "<plist><dict><key>a</key></dict></plist>", "<plist><dict><string>x</string></dict></plist>", "<plist><array><integer>1</integer>", "<plist><integer>12x</integer></plist>", "<plist><foo/></plist>", "<plist><dict><key>k</key><string>v</dict></plist>"]) {
      expect(() => parsePlist(bad), bad).toThrow(PlistError);
    }
    const deep = "<plist>" + "<array>".repeat(400) + "</array>".repeat(400) + "</plist>";
    expect(() => parsePlist(deep)).toThrow(/deeply/);
  });
});

describe("macOS USB", () => {
  it("ioreg: devices with interfaces, de-duplicated, own properties only", () => {
    const recs = parseIoregUsb(fx("ioreg-usb.plist"));
    expect(recs.map((r) => r.product)).toEqual(["iPhone", "USB2.0 Hub", "BRIO 4K Stream Edition", "Canon Digital Camera", "Ultra Fit"]);
    const iphone = recs[0]!;
    expect(iphone).toMatchObject({ vendorId: 0x05ac, productId: 0x12a8, location: "0x01100000", serial: "00008101-001A2B3C4D5E6F70", speed: "high speed (480 Mb/s)", usbVersion: "2.0" });
    expect(iphone.interfaces).toHaveLength(5);
    expect(iphone.interfaces![3]).toEqual({ class: 0xff, subclass: 0xfe, protocol: 2, name: "Apple USB Multiplexor" });
    expect(recs[4]!.interfaces).toEqual([{ class: 8, subclass: 6, protocol: 0x50 }]); // IOMatchedPersonality's class 3 ignored
    const kinds = recs.map((r) => usbRecordToDevice(r).kind);
    expect(kinds).toEqual(["phone", "hub", "webcam", "camera", "storage"]);
    expect(usbRecordToDevice(iphone).modes).toEqual(expect.arrayContaining(["Apple usbmux"]));
  });
  it("system_profiler SPUSBDataType (macOS ≤15 keys, apple_vendor_id, nested hubs, media)", () => {
    const recs = parseSpUsb(fx("spusb-legacy.json"));
    expect(recs.map((r) => [r.product, r.vendorId, r.productId])).toEqual([["iPhone", 0x05ac, 0x12a8], ["USB3.0 Hub", 0x2109, 0x0817], ["Extreme SSD", 0x0781, 0x5588], ["Galaxy", 0x04e8, 0x6860]]);
    expect(recs[0]).toMatchObject({ location: "0x01100000", powerMa: 500, speed: "high speed" });
    expect(recs[2]!.media?.[0]).toEqual({ name: "Extreme SSD", bsd: "disk4", size: "1 TB", removable: false });
  });
  it("system_profiler SPUSBHostDataType (macOS 26 USBDeviceKey* names; 'Not Provided' serial dropped)", () => {
    const recs = parseSpUsb(fx("spusb-host-macos26.json"));
    expect(recs).toHaveLength(2);
    expect(recs[0]).toMatchObject({ product: "Horco CMSIS-DAP", vendorId: 0xfaed, productId: 0x4870, serial: "134244833088", location: "0x00100000" });
    expect(recs[1]!.serial).toBeUndefined();
    expect(parseSpUsb(JSON.stringify({ SPUSBDataType: [] }))).toEqual([]); // what macOS 26 answers for the old name
  });
  it("merges ioreg + system_profiler by location", () => {
    const io = parseIoregUsb(fx("ioreg-usb.plist"));
    const sp = parseSpUsb(fx("spusb-legacy.json"));
    const m = mergeUsbRecords(io, sp);
    const iphone = m.find((r) => r.productId === 0x12a8)!;
    expect(iphone.source).toBe("ioreg+system_profiler");
    expect(iphone.interfaces).toHaveLength(5);
    expect(iphone.powerMa).toBe(500);
    expect(m.filter((r) => r.productId === 0x12a8)).toHaveLength(1);
  });
  it("cameras, displays (TV over HDMI), Bluetooth, Thunderbolt", () => {
    const cams = parseSpCameras(fx("spcamera.json"));
    expect(cams.map((c) => [c.name, c.kind, c.vendorId, c.productId])).toEqual([["FaceTime HD Camera", "webcam", undefined, undefined], ["Cam Link 4K", "capture", 0x0fd9, 0x0066]]);
    const disp = parseSpDisplays(fx("spdisplays.json"));
    expect(disp.map((d) => [d.name, d.kind, d.transport, d.details?.["Manufacturer ID"]])).toEqual([["Color LCD", "display", "internal", undefined], ["LG TV SSCR2", "tv", "unknown", "GSM"], ["DELL U2723QE", "display", "unknown", "DEL"]]);
    expect(disp[1]!.details?.Resolution).toBe("3840 x 2160 @ 60.00Hz");
    const bt = parseSpBluetooth(fx("spbluetooth.json"));
    expect(bt.map((d) => [d.name, d.kind, d.details?.State])).toEqual([["AirPods Pro", "speaker", "connected"], ["DualSense Wireless Controller", "gamepad", "connected"], ["Magic Keyboard", "keyboard-mouse", "paired, not connected"]]);
    expect(bt[0]!.vendorId).toBe(0x004c);
    const tb = parseSpThunderbolt(fx("spthunderbolt.json"));
    expect(tb.map((d) => [d.name, d.kind])).toEqual([["TS4", "dock"], ["Studio Display", "display"]]);
  });
  it("PNP ids from the 16-bit display vendor id", () => {
    expect(pnpFromId(0x1e6d)).toBe("GSM"); expect(pnpFromId(0x4c2d)).toBe("SAM"); expect(pnpFromId(0x10ac)).toBe("DEL");
    expect(pnpFromId(0)).toBeUndefined(); expect(pnpFromId(0xffff)).toBeUndefined();
  });
  it("usb id formats", () => {
    expect(parseUsbId("0x046d  (Logitech Inc.)")).toBe(0x046d); expect(parseUsbId("apple_vendor_id")).toBe(0x05ac); expect(parseUsbId("05ac")).toBe(0x05ac);
    expect(parseUsbId(1452)).toBe(1452); expect(parseUsbId("zz")).toBeUndefined(); expect(parseUsbId(70000)).toBeUndefined(); expect(parseUsbId(null)).toBeUndefined();
  });
  it("garbage in → empty, never throws", () => {
    for (const f of [parseSpUsb, parseSpCameras, parseSpDisplays, parseSpBluetooth, parseSpThunderbolt, parseLsblk]) { expect(f("not json")).toEqual([]); expect(f("{}")).toEqual([]); expect(f("null")).toEqual([]); }
    expect(parseIoregUsb("<plist><dict>")).toEqual([]);
  });
});

describe("Linux", () => {
  const sysfs = JSON.parse(fx("sysfs-usb.json")) as Record<string, string>;
  it("sysfs: devices, interfaces, speed; root hubs skipped", () => {
    const recs = parseSysfsUsb(sysfs);
    expect(recs.map((r) => r.location)).toEqual(["1-1", "1-2", "2-1"]);
    const pixel = recs[0]!;
    expect(pixel).toMatchObject({ vendorId: 0x18d1, productId: 0x4ee2, product: "Pixel 7", manufacturer: "Google", serial: "28131FDH2000AB", speed: "high speed (480 Mb/s)", powerMa: 500 });
    expect(pixel.interfaces).toEqual([{ class: 6, subclass: 1, protocol: 1, name: "MTP" }, { class: 0xff, subclass: 0x42, protocol: 1, name: "ADB Interface" }]);
    const devs = recs.map(usbRecordToDevice);
    expect(devs.map((d) => d.kind)).toEqual(["phone", "dev-board", "storage"]);
    expect(devs[0]!.modes).toEqual(expect.arrayContaining(["MTP", "ADB"]));
    expect(devs[2]!.details?.Speed).toBe("SuperSpeed (5 Gb/s)");
  });
  it("lsblk: USB / removable drives with mounts; internal disks skipped", () => {
    const d = parseLsblk(fx("lsblk.json"));
    expect(d.map((x) => [x.name, x.details?.Mounted])).toEqual([["SanDisk Extreme SSD", "/media/u/EXTREME"], ["Generic SD/MMC CRW", "/media/u/EOS_DIGITAL"]]);
  });
  it("lsblk (recorded, util-linux 2.39 on a VM): virtio disks and zram are not devices; the same output with a USB stick finds only the stick", () => {
    const raw = fx("lsblk-util-linux-2.39-vm.json");
    expect(parseLsblk(raw)).toEqual([]);
    const j = JSON.parse(raw);
    Object.assign(j.blockdevices.find((d: any) => d.name === "vdb"), { tran: "usb", vendor: "SanDisk ", model: "Ultra", rm: true });
    const d = parseLsblk(JSON.stringify(j));
    expect(d.map((x) => [x.name, x.transport, x.details?.Device, x.details?.Mounted, x.details?.Removable])).toEqual([["SanDisk Ultra", "usb", "/dev/vdb", "/mnt/vol1", "yes"]]);
  });
  it("v4l2 names: one entry per camera", () => {
    expect(parseV4l2({ video0: "HD Pro Webcam C920\n", video1: "HD Pro Webcam C920\n", video2: "USB3.0 Video: USB3.0 Video\n" }).map((d) => [d.name, d.kind])).toEqual([["HD Pro Webcam C920", "webcam"], ["USB3.0 Video: USB3.0 Video", "capture"]]);
  });
});

describe("phone & camera tools", () => {
  it("adb devices -l: every state with a next step", () => {
    const d = parseAdbDevices(fx("adb-devices.txt"));
    expect(d.map((x) => [x.serial, x.name, x.details?.State, x.transport])).toEqual([
      ["28131FDH2000AB", "Pixel 7", "device", "usb"], ["R58M12ABCDE", "Android device", "unauthorized", "usb"], ["emulator-5554", "sdk gphone64 arm64", "device", "internal"],
      ["192.168.1.40:5555", "SM T870", "device", "network"], ["0123456789", "Android device", "no permissions", "usb"], ["HT7A1234", "Android device", "offline", "usb"],
    ]);
    expect(d[1]!.details?.["What to do"]).toMatch(/Allow USB debugging/);
    expect(d[3]!.kind).toBe("phone");
    expect(parseAdbDevices("List of devices attached\n\n")).toEqual([]);
    expect(parseAdbDevices("* daemon not running; starting now at tcp:5037\n* daemon started successfully\nList of devices attached\n")).toEqual([]);
  });
  it("fastboot devices", () => {
    expect(parseFastbootDevices("28131FDH2000AB\tfastboot\nXYZ\tfastbootd\n\n")).toMatchObject([{ serial: "28131FDH2000AB", modes: ["fastboot"] }, { serial: "XYZ", modes: ["fastbootd"] }]);
  });
  it("libimobiledevice: ids + simple-mode info", () => {
    expect(parseIdeviceIds("00008101-001A2B3C4D5E6F70\n0123456789abcdef0123456789abcdef01234567 (Network)\nbogus\n")).toEqual([{ udid: "00008101-001A2B3C4D5E6F70", connection: "usb" }, { udid: "0123456789abcdef0123456789abcdef01234567", connection: "network" }]);
    const info = parseIdeviceInfo(fx("ideviceinfo.txt"));
    expect(info.ProductType).toBe("iPhone14,2");
    const dev = ideviceToDevice({ udid: "00008101-001A2B3C4D5E6F70", connection: "usb" }, info);
    expect(dev).toMatchObject({ name: "Ana's iPhone", kind: "phone", vendorId: 0x05ac, details: { "iOS version": "18.2", "Model identifier": "iPhone14,2" } });
    expect(ideviceToDevice({ udid: "x", connection: "usb" }, { DeviceClass: "iPad" }).kind).toBe("tablet");
  });
  it("gphoto2 --auto-detect", () => {
    const d = parseGphotoAutoDetect(fx("gphoto2-autodetect.txt"));
    expect(d.map((x) => [x.name, x.kind, x.details?.Port])).toEqual([["Canon EOS R6", "camera", "usb:001,007"], ["Nikon DSC D750", "camera", "usb:001,009"], ["Samsung Galaxy models (MTP)", "phone", "usb:002,003"]]);
    expect(parseGphotoAutoDetect("")).toEqual([]);
  });
});

describe("merge & hot-plug diff", () => {
  const a = { id: "usb:05ac:12a8:X", name: "iPhone", kind: "phone" as const, transport: "usb" as const, via: ["ioreg"], modes: ["Apple usbmux"], details: { Speed: "high" } };
  const b = { id: "usb:05ac:12a8:X", name: "iPhone 13 Pro", kind: "other" as const, transport: "usb" as const, via: ["libimobiledevice"], modes: ["PTP"], vendor: "Apple", details: { Speed: "x", "iOS version": "18" } };
  it("merges by id: union of methods and modes, first name/details win, fills gaps", () => {
    const [m] = mergeDevices([a], [b]);
    expect(m).toMatchObject({ name: "iPhone", kind: "phone", via: ["ioreg", "libimobiledevice"], modes: ["Apple usbmux", "PTP"], vendor: "Apple", details: { Speed: "high", "iOS version": "18" } });
    expect(a.via).toEqual(["ioreg"]); // inputs untouched
  });
  it("diff: added, removed, changed fields", () => {
    const c = { id: "adb:1", name: "Pixel", kind: "phone" as const, transport: "usb" as const, via: ["adb"], details: { State: "unauthorized" } };
    const c2 = { ...c, details: { State: "device" } };
    const d = diffInventory([a, c], [c2, { ...a, id: "new" }]);
    expect(d.added.map((x) => x.id)).toEqual(["new"]); expect(d.removed.map((x) => x.id)).toEqual([a.id]);
    expect(d.changed).toEqual([{ before: c, after: c2, fields: ["state"] }]);
    expect(diffInventory([], [])).toEqual({ added: [], removed: [], changed: [] });
  });
});

describe("Windows (Get-PnpDevice JSON)", () => {
  it("one record per USB device with its MI_nn interfaces folded in; monitors by PnP id; driverless devices still listed", () => {
    const { usb, displays } = parseWinPnp(fx("win-pnp.json"));
    const devs = usb.map(usbRecordToDevice);
    const by = (vid: number) => devs.find((d) => d.vendorId === vid)!;
    expect(usb).toHaveLength(6); // Pixel, Canon, BRIO, SanDisk, Arduino, and the driverless Galaxy — not PCI devices
    expect(by(0x18d1)).toMatchObject({ name: "Pixel 7", kind: "phone", serial: "28131FDH2000AB" });
    expect(by(0x18d1).modes).toEqual(expect.arrayContaining(["ADB", "MTP"]));
    expect(by(0x04a9).kind).toBe("camera"); expect(by(0x04a9).serial).toBeUndefined(); // "6&1A2B…&0&2" is a location id, not a serial
    expect(by(0x046d)).toMatchObject({ name: "Logitech BRIO", kind: "webcam" });
    expect(by(0x0781)).toMatchObject({ kind: "storage", name: "SanDisk Ultra" }); // named from its USBSTOR disk
    expect(by(0x2341).kind).toBe("dev-board");
    expect(by(0x04e8).kind).toBe("phone"); // MTP from Samsung
    expect(displays.map((d) => [d.name, d.kind, d.details?.["Manufacturer ID"]])).toEqual([["LG TV SSCR2", "tv", "GSM"], ["DEL display", "display", "DEL"]]);
  });
  it("a single object (one device) and garbage both work", () => {
    expect(parseWinPnp('{"FriendlyName":"X","Class":"Image","InstanceId":"USB\\\\VID_04B0&PID_0441\\\\1","Status":"OK"}').usb).toHaveLength(1);
    expect(parseWinPnp("not json")).toEqual({ usb: [], displays: [] });
    expect(parseWinPnp("﻿[]")).toEqual({ usb: [], displays: [] });
  });
});
