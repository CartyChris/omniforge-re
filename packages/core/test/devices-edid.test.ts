import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { edidToDevice, findEdidsInText, parseEdid, type EdidInfo } from "../src/hardware/devices/edid";

const DIR = join(__dirname, "fixtures", "devices", "edid");
/** Reference values printed by edid-decode (scripts/devices/edid_fixture.py), never by OmniForge's parser. */
interface ExpExt { index: number; type: string; checksumOk: boolean; revision?: number | null; underscan?: boolean; basicAudio?: boolean; ycbcr444?: boolean; ycbcr422?: boolean; vics?: number[]; nativeVics?: number[]; audioDataBlock?: boolean; physicalAddress?: string | null; hdmiMaxTmdsMHz?: number | null; hfMaxTmdsMHz?: number | null; hdmiForumVsdb?: boolean; hdrStaticMetadata?: boolean }
interface Exp {
  edidDecodeOk: boolean; error?: string; version?: string; manufacturerId?: string; productCode?: number; serialNumber?: number; week?: number | null; year?: number; modelYear?: number;
  digital?: boolean; bitDepth?: number | null; interface?: string | null; screenCm?: [number, number] | null; displayName?: string | null; serialText?: string | null; unspecifiedText?: string[];
  rangeLimits?: { minV: number; maxV: number; minHkHz: number; maxHkHz: number; maxPixelClockMHz: number | null } | null;
  preferred?: { hActive: number; vActive: number; interlaced: boolean; refreshHz: number; pixelClockKHz: number } | null;
  extensionCount?: number; checksumOk?: boolean; extensions?: ExpExt[];
}
const expected = (JSON.parse(readFileSync(join(DIR, "expected.json"), "utf8")) as { fixtures: Record<string, Exp> }).fixtures;
const bin = (name: string) => new Uint8Array(readFileSync(join(DIR, `${name}.bin`)));
const real = Object.keys(expected).filter((n) => !n.startsWith("crafted-"));

/** Compare every base/extension field edid-decode reported with parseEdid's. */
function compare(info: EdidInfo, e: Exp) {
  expect(info.headerOk).toBe(true);
  expect(info.version).toBe(e.version);
  expect(info.manufacturerId).toBe(e.manufacturerId);
  expect(info.productCode).toBe(e.productCode);
  expect(info.serialNumber).toBe(e.serialNumber);
  expect(info.week).toBe(e.week ?? undefined);
  expect(info.year).toBe(e.year);
  expect(info.modelYear).toBe(e.modelYear);
  expect(info.digital).toBe(e.digital);
  expect(info.bitDepth).toBe(e.bitDepth ?? undefined);
  expect(info.interface).toBe(e.interface ?? undefined);
  expect(info.screenCm ? [info.screenCm.width, info.screenCm.height] : null).toEqual(e.screenCm);
  expect(info.displayName ?? null).toBe(e.displayName);
  expect(info.serialText ?? null).toBe(e.serialText);
  expect(info.unspecifiedText).toEqual(e.unspecifiedText);
  expect(info.rangeLimits ? { maxPixelClockMHz: null, ...info.rangeLimits } : null).toEqual(e.rangeLimits);
  const p = info.preferred;
  expect(p ? { hActive: p.hActive, vActive: p.vActive, interlaced: p.interlaced, refreshHz: p.refreshHz, pixelClockKHz: p.pixelClockKHz } : null).toEqual(e.preferred);
  expect(info.extensionCount).toBe(e.extensionCount);
  expect(info.checksumOk).toBe(e.checksumOk);
  expect(info.extensions.length).toBe(e.extensions!.length);
  for (const x of e.extensions!) {
    const got = info.extensions.find((g) => g.index === x.index)!;
    expect(got.type).toBe(x.type);
    expect(got.checksumOk).toBe(x.checksumOk);
    if (x.type !== "CTA-861") continue;
    const c = got.cta!;
    expect(c.revision).toBe(x.revision);
    expect({ u: c.underscan, a: c.basicAudio, y4: c.ycbcr444, y2: c.ycbcr422 }).toEqual({ u: x.underscan, a: x.basicAudio, y4: x.ycbcr444, y2: x.ycbcr422 });
    expect(c.vics).toEqual(x.vics);
    expect(c.nativeVics).toEqual(x.nativeVics);
    expect(c.audioDataBlock).toBe(x.audioDataBlock);
    expect(c.hdmi?.physicalAddress ?? null).toBe(x.physicalAddress);
    expect(c.hdmi?.maxTmdsMHz ?? null).toBe(x.hdmiMaxTmdsMHz);
    expect(c.hdmiForum?.maxTmdsMHz ?? null).toBe(x.hfMaxTmdsMHz);
    expect(c.hdmiForum?.source === "vsdb").toBe(x.hdmiForumVsdb);
    expect(!!c.hdrStaticMetadata).toBe(x.hdrStaticMetadata);
  }
}

describe("parseEdid vs edid-decode", () => {
  it("has a broad fixture set", () => {
    expect(readdirSync(DIR).filter((f) => f.endsWith(".bin")).length).toBe(Object.keys(expected).length);
    expect(real.length).toBeGreaterThanOrEqual(15);
    expect(real.filter((n) => n.startsWith("tv-")).length).toBeGreaterThanOrEqual(10);
    expect(real.some((n) => expected[n]!.version === "1.3") && real.some((n) => expected[n]!.version === "1.4")).toBe(true);
    expect(real.some((n) => expected[n]!.extensions!.some((x) => x.hdmiForumVsdb))).toBe(true);
  });

  for (const [name, e] of Object.entries(expected)) {
    if (!e.edidDecodeOk) continue;
    it(`${name}: every field matches edid-decode`, () => compare(parseEdid(bin(name)), e));
  }

  it("classifies the real TVs as tv and the monitors, laptop panels and projector as display", () => {
    for (const n of real) {
      const info = parseEdid(bin(n));
      expect({ n, kind: info.kindHint }).toEqual({ n, kind: n.startsWith("tv-") ? "tv" : "display" });
      expect(info.reasons.length).toBeGreaterThan(0);
    }
  });

  it("names registered makers, leaves unofficial codes unnamed", () => {
    expect(parseEdid(bin("tv-lg-gsm0001-1e5a343a6beb")).manufacturerName).toBe("LG (Goldstar)");
    expect(parseEdid(bin("tv-sony-sny0745-893d291cecd5")).manufacturerName).toBe("Sony");
    expect(parseEdid(bin("tv-vizio-viz0201-822783d519d7")).manufacturerName).toBe("Vizio");
    expect(parseEdid(bin("laptop-auo-auo0291-bbc30dacb4de")).manufacturerName).toBe("AU Optronics");
    const tcl = parseEdid(bin("tv-tcl-tcl0000-0067660d05bd"));
    expect(tcl.manufacturerName).toBeUndefined(); // "TCL" is registered to Technical Concepts Ltd; TCL Corporation is TOL
    expect(tcl.reasons.join(" ")).toMatch(/TCL TVs use/);
  });

  it("reports HDR transfer functions and the HDMI Forum TMDS rate", () => {
    const c = parseEdid(bin("tv-sony-sny0745-893d291cecd5")).extensions[0]!.cta!;
    expect(c.hdrStaticMetadata!.eotfs).toEqual(["SDR", "SMPTE ST2084 (PQ)", "HLG"]);
    expect(c.hdmiForum).toEqual({ source: "vsdb", version: 1, maxTmdsMHz: 600 });
  });
});

describe("broken EDIDs", () => {
  const ref = expected["crafted-truncated-128"]!; // same base block as the 200-byte cut
  it("bad header: nothing decoded, no throw", () => {
    expect(expected["crafted-bad-header"]!.error).toBe("no-header");
    const i = parseEdid(bin("crafted-bad-header"));
    expect(i.headerOk).toBe(false); expect(i.manufacturerId).toBeUndefined(); expect(i.errors[0]).toMatch(/header/);
  });
  it("bad base / extension checksums are flagged per block", () => {
    const a = parseEdid(bin("crafted-bad-checksum")), b = parseEdid(bin("crafted-bad-ext-checksum"));
    expect([a.checksumOk, a.extensions[0]!.checksumOk]).toEqual([false, true]);
    expect([b.checksumOk, b.extensions[0]!.checksumOk]).toEqual([true, false]);
  });
  it("truncated: base fields still decoded, extension dropped", () => {
    expect(expected["crafted-truncated-200"]!.error).toBe("length"); // edid-decode refuses a non-multiple of 128
    for (const n of ["crafted-truncated-128", "crafted-truncated-200"]) {
      const i = parseEdid(bin(n));
      expect(i.truncated).toBe(true); expect(i.extensions).toEqual([]);
      expect([i.manufacturerId, i.productCode, i.displayName, i.extensionCount]).toEqual([ref.manufacturerId, ref.productCode, ref.displayName, 1]);
    }
  });
  it("garbage and tiny inputs never throw", () => {
    for (const n of [0, 1, 7, 8, 50, 127, 128, 300]) {
      const g = new Uint8Array(n).map((_, i) => (i * 37 + 11) & 255);
      expect(() => parseEdid(g)).not.toThrow();
      const h = new Uint8Array(Math.max(n, 8)); h.set([0, 255, 255, 255, 255, 255, 255, 0]); h.fill(0xff, 8);
      expect(() => parseEdid(h)).not.toThrow();
    }
    const short = parseEdid(new Uint8Array([0, 255, 255, 255, 255, 255, 255, 0, 1, 2]));
    expect([short.headerOk, short.truncated]).toEqual([true, true]);
  });
  it("a capture with the EEPROM read twice decodes like the trimmed EDID", () => {
    const one = bin("tv-lg-gsm0001-1e5a343a6beb");
    const twice = new Uint8Array([...one, ...one]);
    const a = parseEdid(twice), b = parseEdid(one);
    expect({ ...a, length: 0 }).toEqual({ ...b, length: 0 });
  });
});

const hex = (b: Uint8Array) => Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");

describe("findEdidsInText", () => {
  const laptop = bin("laptop-apple-appa044-00e7f64d4b14");
  const dell = bin("monitor-dell-del2005-2a70ec304dd5");
  const lg = bin("tv-lg-gsm0001-1e5a343a6beb");

  it("Intel Mac ioreg -lw0 (IODisplayEDID)", () => {
    const ioreg = [
      `    | |   |   +-o AppleBacklightDisplay  <class AppleBacklightDisplay, id 0x100000a1b, registered, matched, active, busy 0 (0 ms), retain 9>`,
      `    | |   |       {`,
      `    | |   |         "IODisplayCapabilityString" = <>`,
      `    | |   |         "IODisplayEDID" = <${hex(laptop)}>`,
      `    | |   |         "DisplayVendorID" = 1552`,
      `    | |   |         "DisplayProductID" = 41028`,
      `    | |   |       }`,
      `    | |   |   +-o AppleDisplay  <class AppleDisplay, id 0x100000c2e, registered, matched, active, busy 0 (0 ms), retain 8>`,
      `    | |   |         "IODisplayEDIDOriginal" = <${hex(dell)}>`,
      `    | |   |         "IODisplayEDID" = <${hex(dell)}>`,
    ].join("\n");
    const found = findEdidsInText(ioreg);
    expect(found.map(hex)).toEqual([hex(laptop), hex(dell)]);
    expect(parseEdid(found[0]!).displayName).toBe("Color LCD");
  });

  it("Apple-silicon ioreg (EDID inside the display's attributes)", () => {
    const ioreg = [
      `    | |   +-o dispext0@3B0000000  <class AppleCLCD2, id 0x10000062c, registered, matched, active, busy 0 (0 ms), retain 8>`,
      `    | |       {`,
      `    | |         "EDID UUID" = "1E6D0100-0101-0101-0121-010380A05A78"`,
      `    | |         "DisplayAttributes" = {"SupportsSuspend"=No,"MaxHorizontalImageSize"=160,"ProductAttributes"={"ManufacturerID"="GSM","ProductName"="LG TV SSCR2","ProductID"=1}}`,
      `    | |         "EDID" = <${hex(lg)}>`,
      `    | |         "TransportType" = "HDMI"`,
      `    | |       }`,
      `    | |   +-o dispext1@3C0000000  <class AppleCLCD2>`,
      `    | |         "EDID" = <${hex(lg)}>`,
    ].join("\n");
    const found = findEdidsInText(ioreg);
    expect(found.length).toBe(1);
    expect(hex(found[0]!)).toBe(hex(lg));
    const dev = edidToDevice(parseEdid(found[0]!), { connector: "HDMI", via: "ioreg" });
    expect(dev).toMatchObject({ kind: "tv", transport: "hdmi", name: "LG TV SSCR2", vendor: "LG (Goldstar)", via: ["ioreg"], id: "display:GSM:0001:16843009" });
    expect(dev.modes).toEqual(expect.arrayContaining(["HDMI", "HDMI 2.x", "HDR10 (PQ)"]));
    expect(dev.details!.hdmiPhysicalAddress).toBe("3.0.0.0");
  });

  it("hex dumps: edid-decode/linuxhw spaced bytes and xrandr 32-digit lines", () => {
    const spaced = (b: Uint8Array) => Array.from({ length: b.length / 16 }, (_, r) => Array.from(b.subarray(r * 16, r * 16 + 16), (x) => x.toString(16).padStart(2, "0")).join(" ")).join("\n");
    const decodeDump = `edid-decode (hex):\n\n${spaced(dell)}\n\n${spaced(dell)}\n\n----------------\n\nBlock 0, Base EDID:\n`;
    expect(findEdidsInText(decodeDump).map(hex)).toEqual([hex(dell)]);
    const xr = `HDMI-1 connected 1366x768+0+0 (normal left inverted right x axis y axis) 410mm x 230mm\n\tEDID: \n${hex(dell).match(/.{32}/g)!.map((l) => "\t\t" + l).join("\n")}\n\tBrightness: 1.0\n`;
    expect(findEdidsInText(xr).map(hex)).toEqual([hex(dell)]);
  });

  it("ignores text without EDIDs and headers with too few bytes", () => {
    expect(findEdidsInText("")).toEqual([]);
    expect(findEdidsInText(`"IODisplayEDID" = <00ffffffffffff0012>`)).toEqual([]);
    expect(findEdidsInText("no displays here 00 ff ff")).toEqual([]);
  });
});

describe("edidToDevice", () => {
  it("monitor over DisplayPort, laptop panel internal, unknown connector", () => {
    const m = edidToDevice(parseEdid(bin("monitor-benq-bnq772f-1087b940ec86")), { connector: "DP-2", via: "sysfs" });
    expect(m).toMatchObject({ kind: "display", transport: "displayport", name: "BenQ GW2490T", serial: "A7R0379901Q", id: "display:BNQ:772f:A7R0379901Q" });
    expect(m.vendor).toBe("BNQ"); // BenQ's code is not in the PNP registry copy we verified against
    expect(edidToDevice(parseEdid(bin("laptop-auo-auo0291-bbc30dacb4de")), { connector: "eDP-1", via: "sysfs" }).transport).toBe("internal");
    expect(edidToDevice(parseEdid(bin("laptop-auo-auo0291-bbc30dacb4de")), { connector: "USB-C", via: "x" }).transport).toBe("displayport");
    const t = edidToDevice(parseEdid(bin("tv-tcl-tcl0000-0067660d05bd")), { via: "ioreg" });
    expect(t).toMatchObject({ kind: "tv", transport: "unknown", name: "43S451" });
    expect(t.details!.resolution).toBe("3840x2160 @ 30.00 Hz");
    expect(t.details!.size).toBe('95 × 54 cm (43.0")');
  });
});
