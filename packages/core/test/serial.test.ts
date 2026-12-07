import { describe, expect, it } from "vitest";
import { encodeLine, hexDump, parseHexBytes, usbClassName, usbVendorName } from "../src/hardware/serial";

describe("serial helpers", () => {
  it("line endings", () => {
    expect(Array.from(encodeLine("AT", "crlf"))).toEqual([65, 84, 13, 10]);
    expect(Array.from(encodeLine("AT", "none"))).toEqual([65, 84]);
    expect(Array.from(encodeLine("", "lf"))).toEqual([10]);
    expect(Array.from(encodeLine("x", "cr"))).toEqual([120, 13]);
  });
  it("hex input parses spaced/comma/0x forms and rejects junk", () => {
    expect(Array.from(parseHexBytes("DE ad,0xBE efC0"))).toEqual([0xde, 0xad, 0xbe, 0xef, 0xc0]);
    expect(() => parseHexBytes("abc")).toThrow(/hex bytes/);
    expect(() => parseHexBytes("zz")).toThrow();
    expect(parseHexBytes("  ").length).toBe(0);
  });
  it("hex dump with offsets and ASCII column", () => {
    const d = hexDump(new Uint8Array([72, 105, 0, 255, ...Array(14).fill(65)]), 0x10);
    const [l1, l2] = d.split("\n");
    expect(l1).toBe("00000010  48 69 00 FF 41 41 41 41 41 41 41 41 41 41 41 41  Hi..AAAAAAAAAAAA");
    expect(l2).toBe("00000020  41 41" + " ".repeat(42) + "  AA");
  });
  it("USB names", () => {
    expect(usbClassName(3)).toBe("HID"); expect(usbClassName(0x42)).toBe("Class 0x42");
    expect(usbVendorName(0x303a)).toBe("Espressif"); expect(usbVendorName(1)).toBeUndefined(); expect(usbVendorName()).toBeUndefined();
  });
});
