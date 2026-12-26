import { describe, expect, it } from "vitest";
import { deviceReport } from "./deviceReport";
import { identifyUsbDevice } from "./sensing";

const at = new Date("2026-01-02T03:04:05.000Z");

describe("device report", () => {
  it("lists every device with its facts, warns about serial numbers, and says which method failed", () => {
    const md = deviceReport(
      [{ id: "a", name: "Pixel\n 9", kind: "phone", transport: "usb", via: ["webusb", "adb"], vendor: "Google", vendorId: 0x18d1, productId: 0x4ee7, serial: "S1", modes: ["ADB"], details: { model: "Pixel 9" } }],
      [{ label: "USB", devices: 1, at: at.getTime() }, { label: "Serial", devices: 0, at: at.getTime(), error: "permission denied" }], at);
    expect(md).toContain("Read by OmniForge on 2026-01-02T03:04:05.000Z: 1 device.\nThis file contains serial numbers.");
    expect(md).toContain("### Pixel 9\n- Vendor: Google\n- Connection: usb\n- Found by: webusb, adb\n- USB ID: 18d1:4ee7\n- Serial number: S1\n- Modes: ADB\n- model: Pixel 9\n");
    expect(md).toContain("- Serial: failed (permission denied), 2026-01-02T03:04:05.000Z");
  });
  it("an empty inventory is still a true report", () => {
    const md = deviceReport([], [], at);
    expect(md).toContain("0 devices."); expect(md).toContain("- No method was allowed."); expect(md).not.toContain("serial numbers");
  });
});

describe("identify a USB device", () => {
  it("closes the device again when another program holds its interface", async () => {
    let closed = 0;
    const alt = { alternateSetting: 0, interfaceClass: 6, interfaceSubclass: 1, interfaceProtocol: 1, interfaceName: "", endpoints: [] };
    const configuration = { configurationValue: 1, interfaces: [{ interfaceNumber: 0, alternates: [alt] }] };
    const cam: any = { vendorId: 0x04a9, productId: 1, deviceClass: 0, deviceSubclass: 0, deviceProtocol: 0, usbVersionMajor: 2, usbVersionMinor: 0, opened: false, configuration, configurations: [configuration],
      async open() { this.opened = true; }, async close() { this.opened = false; closed++; }, async claimInterface() { throw new Error("Unable to claim interface."); }, async releaseInterface() {} };
    await expect(identifyUsbDevice(cam)).rejects.toThrow(/operating system is using this interface/);
    expect(closed).toBe(1); expect(cam.opened).toBe(false);
  });
});
