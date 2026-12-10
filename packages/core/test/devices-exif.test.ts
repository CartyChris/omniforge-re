import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { cameraFromFolder, exifDateToIso, readExif, type ExifInfo } from "../src/hardware/devices/exif";

const DIR = join(__dirname, "fixtures", "devices", "exif");
/** Reference values Pillow read back from each fixture (scripts/devices/exif_fixture.py), never OmniForge's parser. */
interface Exp { format: string; byteOrder: "II" | "MM"; make: string | null; model: string | null; software: string | null; dateTime: string | null; orientation: number | null; dateTimeOriginal: string | null; bodySerialNumber: string | null; lensMake: string | null; lensModel: string | null }
const expected = (JSON.parse(readFileSync(join(DIR, "expected.json"), "utf8")) as { fixtures: Record<string, Exp> }).fixtures;
const file = (n: string) => new Uint8Array(readFileSync(join(DIR, n)));
const CONTAINER: Record<string, ExifInfo["container"]> = { JPEG: "jpeg", TIFF: "tiff", HEIF: "heif" };

describe("readExif vs Pillow", () => {
  it("covers JPEG, TIFF and HEIC in both byte orders", () => {
    expect(readdirSync(DIR).filter((f) => f !== "expected.json" && f !== "README.md").sort()).toEqual(Object.keys(expected).sort());
    const kinds = new Set(Object.values(expected).map((e) => `${e.format}/${e.byteOrder}`));
    for (const k of ["JPEG/II", "JPEG/MM", "TIFF/II", "TIFF/MM", "HEIF/II", "HEIF/MM"]) expect(kinds).toContain(k);
  });
  for (const [name, e] of Object.entries(expected)) {
    it(`${name}: every tag matches Pillow`, () => {
      const x = readExif(file(name))!;
      expect(x).not.toBeNull();
      expect(x.container).toBe(CONTAINER[e.format]);
      expect(x.byteOrder).toBe(e.byteOrder);
      const got = { make: x.make, model: x.model, software: x.software, dateTime: x.dateTime, orientation: x.orientation, dateTimeOriginal: x.dateTimeOriginal, bodySerialNumber: x.bodySerialNumber, lensMake: x.lensMake, lensModel: x.lensModel };
      const want = Object.fromEntries(Object.entries(e).filter(([k]) => k in got).map(([k, v]) => [k, v ?? undefined]));
      expect(got).toEqual(want);
    });
  }
});

describe("readExif robustness", () => {
  it("returns null for non-images and garbage", () => {
    expect(readExif(new Uint8Array())).toBeNull();
    expect(readExif(new TextEncoder().encode("hello world, not an image at all"))).toBeNull();
    let seed = 7;
    const rnd = () => ((seed = (seed * 1103515245 + 12345) >>> 0) >>> 16) & 255;
    for (let i = 0; i < 200; i++) {
      const g = Uint8Array.from({ length: 16 + (i % 64) * 13 }, rnd);
      if (i % 4 === 0) g.set([0xff, 0xd8, 0xff, 0xe1]);
      if (i % 4 === 1) g.set([0x49, 0x49, 0x2a, 0x00]);
      if (i % 4 === 2) g.set([0x4d, 0x4d, 0x00, 0x2a]);
      if (i % 4 === 3) g.set([0, 0, 0, 24, 0x66, 0x74, 0x79, 0x70]);
      expect(() => readExif(g)).not.toThrow();
    }
  });
  it("every fixture cut at every length never throws; a JPEG cut inside APP1 yields nothing", () => {
    for (const name of Object.keys(expected)) {
      const b = file(name);
      for (let n = 0; n < Math.min(b.length, 1500); n += 7) expect(() => readExif(b.subarray(0, n))).not.toThrow();
    }
    const j = file("jpeg-le-nikon-d750.jpg");
    expect(readExif(j.subarray(0, 36))).toBeNull(); // cut inside the TIFF header
    expect(readExif(j.subarray(0, 60))?.make).toBeUndefined(); // IFD0 entries cut off: no tag invented
  });
  it("flipped bytes never throw", () => {
    for (const name of Object.keys(expected)) {
      const b = file(name);
      for (let i = 0; i < Math.min(b.length, 600); i += 3) {
        const c = b.slice(); c[i] = c[i]! ^ 0xa5;
        expect(() => readExif(c)).not.toThrow();
      }
    }
  });
  it("survives IFD loops and offsets past the end", () => {
    const loop = tiff(true, 42, [[0x010f, "Make"], [0x8769, 8]], undefined); // Exif IFD pointer back to IFD0
    expect(readExif(loop)).toMatchObject({ make: "Make" });
    const far = tiff(true, 42, [[0x010f, "Make"], [0x8769, 0xfffffff0]], undefined);
    expect(readExif(far)).toMatchObject({ make: "Make" });
    const bad = tiff(false, 42, [[0x010f, "X"]], undefined); bad.set([0x7f, 0xff, 0xff, 0xff], 4); // IFD0 offset past the end
    expect(readExif(bad)).toBeNull();
    const empty = tiff(true, 42, [], undefined); // a valid but empty IFD0
    expect(readExif(empty)).toEqual({ container: "tiff", byteOrder: "II" });
  });
});

// ---- hand-built TIFF variants (raw formats) and HEIF containers ----

type Entry = [tag: number, value: string | number];
/** A minimal TIFF: IFD0 at 8 (or `ifdAt`), ASCII/SHORT/LONG entries, optional Exif sub-IFD (tag 0x8769 filled in). */
function tiff(le: boolean, magic: number, ifd0: Entry[], sub: Entry[] | undefined, opts: { order?: string; ifdAt?: number } = {}): Uint8Array {
  const out: number[] = [];
  const u16 = (v: number) => (le ? [v & 255, v >> 8] : [v >> 8, v & 255]);
  const u32 = (v: number) => (le ? [v & 255, (v >> 8) & 255, (v >> 16) & 255, v >>> 24] : [v >>> 24, (v >> 16) & 255, (v >> 8) & 255, v & 255]);
  const ifdAt = opts.ifdAt ?? 8;
  out.push(...(opts.order ?? (le ? "II" : "MM")).split("").map((c) => c.charCodeAt(0)), ...u16(magic), ...u32(ifdAt));
  while (out.length < ifdAt) out.push(0x43); // e.g. CR2's "CR\2\0" lives here
  const all: Entry[] = sub ? [...ifd0, [0x8769, -1]] : ifd0;
  const ifdSize = (n: number) => 2 + n * 12 + 4;
  const subAt = ifdAt + ifdSize(all.length);
  let data = subAt + (sub ? ifdSize(sub.length) : 0);
  const blobs: number[][] = [];
  const write = (entries: Entry[]) => {
    out.push(...u16(entries.length));
    for (const [tag, v] of entries) {
      if (v === -1) { out.push(...u16(tag), ...u16(4), ...u32(1), ...u32(subAt)); continue; }
      if (typeof v === "number") { out.push(...u16(tag), ...u16(tag === 0x0112 ? 3 : 4), ...u32(1), ...(tag === 0x0112 ? [...u16(v), 0, 0] : u32(v))); continue; }
      const bytes = [...new TextEncoder().encode(v), 0];
      if (bytes.length <= 4) { out.push(...u16(tag), ...u16(2), ...u32(bytes.length), ...bytes, ...Array(4 - bytes.length).fill(0)); continue; }
      out.push(...u16(tag), ...u16(2), ...u32(bytes.length), ...u32(data)); blobs.push(bytes); data += bytes.length;
    }
    out.push(...u32(0));
  };
  write(all);
  if (sub) write(sub);
  for (const b of blobs) out.push(...b);
  return Uint8Array.from(out);
}

const box = (type: string, ...body: (number[] | Uint8Array)[]) => {
  const flat = body.flatMap((x) => Array.from(x));
  const n = 8 + flat.length;
  return [n >>> 24, (n >> 16) & 255, (n >> 8) & 255, n & 255, ...[...type].map((c) => c.charCodeAt(0)), ...flat];
};
const be = (v: number, n: number) => Array.from({ length: n }, (_, i) => Math.floor(v / 2 ** (8 * (n - 1 - i))) & 255);

/** HEIF with one hvc1 item and one Exif item, located by iloc (file offset, or inside idat with construction method 1). */
function heif(tiffBytes: Uint8Array, o: { ilocVersion: 0 | 1 | 2; inIdat?: boolean; exifPrefix?: boolean; infeVersion?: 2 | 3; offSize?: 4 | 8; extraLeadingItems?: number }): Uint8Array {
  const payload = [...be(o.exifPrefix ? 6 : 0, 4), ...(o.exifPrefix ? [0x45, 0x78, 0x69, 0x66, 0, 0] : []), ...tiffBytes];
  const iv = o.infeVersion ?? 2;
  const id = (v: number) => be(v, iv === 2 ? 2 : 4);
  const infe = (itemId: number, type: string) => box("infe", [iv, 0, 0, 0], id(itemId), [0, 0], [...type].map((c) => c.charCodeAt(0)), [0]);
  const items = [infe(1, "hvc1"), infe(2, "Exif")];
  const iinf = box("iinf", [0, 0, 0, 0], be(items.length, 2), ...items);
  const ftyp = box("ftyp", [..."heic"].map((c) => c.charCodeAt(0)), [0, 0, 0, 0], [..."mif1heic"].map((c) => c.charCodeAt(0)));
  const offSize = o.offSize ?? 4;
  const v = o.ilocVersion;
  const idLen = v < 2 ? 2 : 4;
  const ilocFor = (exifOffset: number) => {
    const entry = (itemId: number, method: number, off: number, len: number) => [
      ...be(itemId, idLen), ...(v >= 1 ? be(method, 2) : []), 0, 0, /* data_reference_index */ ...be(1, 2), ...be(off, offSize), ...be(len, 4),
    ];
    return box("iloc", [v, 0, 0, 0], [(offSize << 4) | 4, 0], be(2, idLen), entry(1, 0, 0, 0), entry(2, o.inIdat ? 1 : 0, exifOffset, payload.length));
  };
  const pitm = box("pitm", [0, 0, 0, 0], [0, 1]);
  const idat = o.inIdat ? box("idat", [0xee, 0xee], payload) : [];
  // two passes: the Exif payload's file offset depends on the meta box size, which does not depend on the offset value
  const metaFor = (exifOffset: number) => box("meta", [0, 0, 0, 0], box("hdlr", [0, 0, 0, 0], [0, 0, 0, 0], [..."pict"].map((c) => c.charCodeAt(0)), Array(13).fill(0)), pitm, iinf, ilocFor(exifOffset), idat);
  const metaLen = metaFor(0).length;
  const mdatStart = ftyp.length + metaLen + 8;
  const exifOffset = o.inIdat ? 2 : mdatStart + 3;
  return Uint8Array.from([...ftyp, ...metaFor(exifOffset), ...box("mdat", [1, 2, 3], o.inIdat ? [] : payload, [9, 9])]);
}

describe("raw formats and HEIF variants (built here: no raw samples ship with the repo)", () => {
  const ifd0: Entry[] = [[0x010f, "Canon"], [0x0110, "Canon EOS 5D Mark IV"], [0x0112, 6], [0x0132, "2019:09:01 10:00:00"]];
  const sub: Entry[] = [[0x9003, "2019:09:01 09:59:58"], [0xa431, "025021000123"], [0xa434, "EF24-70mm f/2.8L II USM"]];
  const want = { make: "Canon", model: "Canon EOS 5D Mark IV", orientation: 6, dateTime: "2019:09:01 10:00:00", dateTimeOriginal: "2019:09:01 09:59:58", bodySerialNumber: "025021000123", lensModel: "EF24-70mm f/2.8L II USM" };
  it("CR2/NEF/ARW/DNG (TIFF), ORF (IIRO / MMOR), RW2 (IIU)", () => {
    expect(readExif(tiff(true, 42, ifd0, sub, { ifdAt: 16 }))).toMatchObject({ container: "tiff", byteOrder: "II", ...want }); // CR2: IFD0 at 0x10 after "CR\2\0"
    expect(readExif(tiff(false, 42, ifd0, sub))).toMatchObject({ byteOrder: "MM", ...want }); // NEF-style big-endian
    expect(readExif(tiff(true, 0x4f52, ifd0, sub))).toMatchObject({ byteOrder: "II", ...want }); // ORF "IIRO"
    expect(readExif(tiff(false, 0x4f52, ifd0, sub))).toMatchObject({ byteOrder: "MM", ...want }); // ORF "MMOR"
    expect(readExif(tiff(true, 0x55, ifd0, sub))).toMatchObject({ byteOrder: "II", ...want }); // RW2 "IIU\0"
    expect(readExif(tiff(true, 43, ifd0, sub))).toBeNull(); // BigTIFF / unknown magic
  });
  const t = tiff(false, 42, ifd0, sub);
  for (const [label, o] of [
    ["iloc v0, file offset", { ilocVersion: 0 }],
    ["iloc v1, file offset, Exif\\0\\0 prefix (iPhone layout)", { ilocVersion: 1, exifPrefix: true }],
    ["iloc v1, construction method 1 (idat)", { ilocVersion: 1, inIdat: true }],
    ["iloc v2, 64-bit offsets, infe v3", { ilocVersion: 2, offSize: 8, infeVersion: 3 }],
  ] as const) {
    it(`HEIF: ${label}`, () => expect(readExif(heif(t, o))).toMatchObject({ container: "heif", byteOrder: "MM", ...want }));
  }
  it("HEIF without an Exif item, or with a broken iloc, is null", () => {
    const h = heif(t, { ilocVersion: 1 });
    const s = new TextDecoder("latin1").decode(h);
    const noExif = h.slice(); noExif.set([0x6d, 0x69, 0x6d, 0x65], s.indexOf("Exif")); // item type "mime"
    expect(readExif(noExif)).toBeNull();
    const cut = h.slice(0, s.indexOf("iloc") + 10);
    expect(readExif(cut)).toBeNull();
  });
  it("JPEG with JFIF and XMP segments before the Exif APP1", () => {
    const xmp = [...new TextEncoder().encode("http://ns.adobe.com/xap/1.0/\0<x:xmpmeta/>")];
    const seg = (m: number, body: number[]) => [0xff, m, (body.length + 2) >> 8, (body.length + 2) & 255, ...body];
    const jpeg = Uint8Array.from([0xff, 0xd8, ...seg(0xe0, [0x4a, 0x46, 0x49, 0x46, 0, 1, 1, 0, 0, 1, 0, 1, 0, 0]), ...seg(0xe1, xmp), ...seg(0xe1, [0x45, 0x78, 0x69, 0x66, 0, 0, ...t]), 0xff, 0xda, 0, 2, 0xff, 0xd9]);
    expect(readExif(jpeg)).toMatchObject({ container: "jpeg", ...want });
  });
});

describe("cameraFromFolder", () => {
  const ex = (make: string, model: string, more: Partial<ExifInfo> = {}): ExifInfo => ({ container: "jpeg", byteOrder: "II", make, model, ...more });
  it("groups duplicate spellings, keeps counts, dates, lenses and serials", () => {
    const devs = cameraFromFolder([
      { path: "/Volumes/NIKON D750/DCIM/100NIKON/DSC_0001.NEF", exif: ex("NIKON CORPORATION", "NIKON D750", { dateTimeOriginal: "2023:07:14 10:11:12", bodySerialNumber: "3001234", lensModel: "24.0-120.0 mm f/4.0" }) },
      { path: "/Volumes/NIKON D750/DCIM/100NIKON/DSC_0002.JPG", exif: ex("NIKON", "NIKON D750", { dateTimeOriginal: "2023:07:13 08:00:00", lensModel: "50.0 mm f/1.8" }) },
      { path: "/Volumes/NIKON D750/DCIM/100NIKON/DSC_0003.JPG", exif: ex("Nikon Corporation", "D750", { dateTime: "2023:07:15 20:00:00" }) },
      { path: "/photos/IMG_0001.CR3", exif: ex("Canon", "Canon EOS R6", { dateTimeOriginal: "2024:01:02 03:04:05" }) },
      { path: "/photos/IMG_0002.JPG", exif: ex("Canon", "Canon EOS R6") },
      { path: "/photos/IMG_1234.HEIC", exif: ex("Apple", "iPhone 15 Pro", { lensMake: "Apple", lensModel: "iPhone 15 Pro back triple camera 6.765mm f/1.78" }) },
      { path: "/photos/20231130_081500.jpg", exif: ex("samsung", "SM-S918B") },
      { path: "/photos/Pentax.jpg", exif: ex("PENTAX Corporation", "PENTAX K10D") },
      { path: "/photos/ipad.jpg", exif: ex("Apple", "iPad Pro (11-inch)") },
    ]);
    const by = Object.fromEntries(devs.map((d) => [d.id, d]));
    expect(Object.keys(by).sort()).toEqual(["exif:apple:ipad-pro-(11-inch)", "exif:apple:iphone-15-pro", "exif:canon:eos-r6", "exif:nikon:d750:3001234", "exif:pentax:k10d", "exif:samsung:sm-s918b"]);
    const nikon = by["exif:nikon:d750:3001234"]!;
    expect(nikon).toMatchObject({ name: "Nikon D750", kind: "camera", transport: "unknown", via: ["folder-exif"], vendor: "Nikon", serial: "3001234" });
    expect(nikon.details).toMatchObject({ photos: "3", firstPhoto: "2023-07-13T08:00:00", lastPhoto: "2023-07-15T20:00:00", lenses: "24.0-120.0 mm f/4.0, 50.0 mm f/1.8", folders: "100NIKON" });
    expect(by["exif:canon:eos-r6"]).toMatchObject({ name: "Canon EOS R6", kind: "camera", details: { photos: "2" } });
    expect(by["exif:apple:iphone-15-pro"]).toMatchObject({ name: "Apple iPhone 15 Pro", kind: "phone" });
    expect(by["exif:apple:ipad-pro-(11-inch)"]!.kind).toBe("tablet");
    expect(by["exif:samsung:sm-s918b"]).toMatchObject({ kind: "phone", vendor: "Samsung" });
    expect(by["exif:pentax:k10d"]).toMatchObject({ name: "Pentax K10D", kind: "camera" });
  });
  it("two bodies of the same model stay apart by serial", () => {
    const devs = cameraFromFolder([
      { path: "a/1.jpg", exif: ex("SONY", "ILCE-7M3", { bodySerialNumber: "111" }) },
      { path: "b/2.jpg", exif: ex("SONY", "ILCE-7M3", { bodySerialNumber: "222" }) },
      { path: "c/3.jpg", exif: ex("SONY", "ILCE-7M3") },
    ]);
    expect(devs.map((d) => d.id).sort()).toEqual(["exif:sony:ilce-7m3", "exif:sony:ilce-7m3:111", "exif:sony:ilce-7m3:222"]);
  });
  it("DCIM folder hints for photos without EXIF", () => {
    const devs = cameraFromFolder([
      { path: "/Volumes/EOS_DIGITAL/DCIM/100CANON/IMG_0001.JPG", exif: null },
      { path: "/Volumes/EOS_DIGITAL/DCIM/100CANON/IMG_0002.JPG", exif: null },
      { path: "E:\\DCIM\\100MSDCF\\DSC00001.JPG", exif: null },
      { path: "/sd/DCIM/100OLYMP/P1010001.JPG", exif: null },
      { path: "/sd/DCIM/101_FUJI/DSCF0001.JPG", exif: null },
      { path: "/sd/DCIM/100GOPRO/GOPR0001.MP4", exif: null },
      { path: "/sd/DCIM/DJI_001/DJI_0001.JPG", exif: null },
      { path: "/iphone/DCIM/100APPLE/IMG_0001.HEIC", exif: null },
      { path: "/sdcard/DCIM/Camera/IMG_20240101_120000.jpg", exif: null },
      { path: "/random/folder/photo.jpg", exif: null },
    ]);
    const by = Object.fromEntries(devs.map((d) => [d.id, d]));
    expect(Object.keys(by).sort()).toEqual(["exif:android:dcim", "exif:apple:dcim", "exif:canon:dcim", "exif:dji:dcim", "exif:fujifilm:dcim", "exif:gopro:dcim", "exif:olympus:dcim", "exif:sony:dcim"]);
    expect(by["exif:canon:dcim"]).toMatchObject({ name: "Canon camera", kind: "camera", details: { photos: "2", folders: "100CANON" } });
    expect(by["exif:apple:dcim"]!.kind).toBe("phone");
    expect(by["exif:android:dcim"]).toMatchObject({ kind: "phone", name: "Android phone" });
    expect(by["exif:sony:dcim"]!.reasons![0]).toMatch(/100MSDCF/);
  });
  it("an EXIF-less photo in a brand's DCIM folder joins that brand's only camera", () => {
    const devs = cameraFromFolder([
      { path: "/DCIM/100CANON/IMG_1.JPG", exif: ex("Canon", "Canon EOS R6") },
      { path: "/DCIM/100CANON/IMG_2.JPG", exif: null },
    ]);
    expect(devs.length).toBe(1);
    expect(devs[0]!.details!.photos).toBe("2");
  });
  it("dates", () => {
    expect(exifDateToIso("2024:01:02 03:04:05")).toBe("2024-01-02T03:04:05");
    expect(exifDateToIso("0000:00:00 00:00:00")).toBeUndefined();
    expect(exifDateToIso("garbage")).toBeUndefined();
  });
});
