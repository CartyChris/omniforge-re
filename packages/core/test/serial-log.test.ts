import { describe, expect, it } from "vitest";
import { serialLineError, serialLogText } from "../src/hardware/serial";

describe("serial log", () => {
  it("keeps a character that the port split over two chunks, also when the other direction is in between", () => {
    const text = serialLogText([
      { t: 0, dir: "rx", bytes: new Uint8Array([0x32, 0x31, 0xc2]) }, // "21°C": the degree sign is C2 B0
      { t: 1, dir: "tx", bytes: new Uint8Array([0x41, 0x0a]) },
      { t: 2, dir: "rx", bytes: new Uint8Array([0xb0, 0x43, 0x0d]) },
    ]);
    expect(text).toBe("1970-01-01T00:00:00.000Z RX 32 31 C2  |21|\n1970-01-01T00:00:00.001Z TX 41 0A  |A.|\n1970-01-01T00:00:00.002Z RX B0 43 0D  |°C.|\n");
    expect(serialLogText([])).toBe("");
  });
  it("tells line noise (keep reading) from an unplugged port (stop)", () => {
    const named = (name: string) => Object.assign(new Error("x"), { name });
    for (const n of ["FramingError", "ParityError", "BreakError", "BufferOverrunError"]) expect(serialLineError(named(n)), n).toBeTruthy();
    expect(serialLineError(named("NetworkError"))).toBeNull();
    expect(serialLineError(undefined)).toBeNull();
  });
});
