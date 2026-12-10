"""EXIF fixtures and their independent reference values, for packages/core/test/devices-exif.test.ts.

Usage (always with `python3 -I`):
  python3 -I scripts/devices/exif_fixture.py <exif-samples-checkout> [--pyheif <dir>]

1. Writes small JPEGs and TIFFs with Pillow, in both byte orders, carrying known IFD0 tags (Make, Model, Software, DateTime,
   Orientation) and Exif sub-IFD tags (DateTimeOriginal, BodySerialNumber, LensMake, LensModel).
2. Writes HEICs with pillow-heif when it can be imported (pip install --only-binary :all: --target <dir> pillow-heif, then pass
   --pyheif <dir>; -I ignores PYTHONPATH). Without it the HEIC fixtures are skipped and only the test's hand-built HEIF containers
   check the HEIC path.
3. Copies real camera JPEGs from ianare/exif-samples (see the fixtures README for each file's licence).
4. Reads EVERY fixture back with Pillow (getexif() / get_ifd(0x8769)) and writes expected.json — the values OmniForge's
   readExif must reproduce. Nothing here uses OmniForge's own parser.
"""
import io, json, os, shutil, sys

HERE = os.path.dirname(os.path.abspath(__file__))
FIX = os.path.normpath(os.path.join(HERE, "..", "..", "packages", "core", "test", "fixtures", "devices", "exif"))
MAKE, MODEL, ORIENT, SOFTWARE, DATETIME, EXIF_IFD = 0x010F, 0x0110, 0x0112, 0x0131, 0x0132, 0x8769
DTO, SERIAL, LENS_MAKE, LENS_MODEL = 0x9003, 0xA431, 0xA433, 0xA434

# name, container, byte order, IFD0 tags, Exif sub-IFD tags (None = no sub-IFD)
GENERATED = [
    ("jpeg-le-nikon-d750.jpg", "JPEG", "<", {MAKE: "NIKON CORPORATION", MODEL: "NIKON D750", SOFTWARE: "Ver.1.10", DATETIME: "2023:07:14 10:11:12", ORIENT: 6},
     {DTO: "2023:07:14 10:11:12", SERIAL: "3001234", LENS_MAKE: "Nikon", LENS_MODEL: "24.0-120.0 mm f/4.0"}),
    ("jpeg-be-canon-eos-r6.jpg", "JPEG", ">", {MAKE: "Canon", MODEL: "Canon EOS R6", SOFTWARE: "Firmware Version 1.8.0", DATETIME: "2024:01:02 03:04:05", ORIENT: 8},
     {DTO: "2024:01:02 03:04:05", SERIAL: "012345678901", LENS_MAKE: "Canon", LENS_MODEL: "RF24-105mm F4 L IS USM"}),
    ("jpeg-le-iphone.jpg", "JPEG", "<", {MAKE: "Apple", MODEL: "iPhone 15 Pro", SOFTWARE: "17.5.1", DATETIME: "2024:06:01 12:00:00", ORIENT: 1},
     {DTO: "2024:06:01 12:00:00", LENS_MAKE: "Apple", LENS_MODEL: "iPhone 15 Pro back triple camera 6.765mm f/1.78"}),
    ("jpeg-be-sony-ifd0-only.jpg", "JPEG", ">", {MAKE: "SONY", MODEL: "ILCE-7M3", DATETIME: "2022:12:24 18:30:00", ORIENT: 3}, None),
    ("tiff-le-fujifilm-xt4.tif", "TIFF", "<", {MAKE: "FUJIFILM", MODEL: "X-T4", SOFTWARE: "Digital Camera X-T4 Ver2.00", DATETIME: "2021:05:06 07:08:09", ORIENT: 1},
     {DTO: "2021:05:06 07:08:09", SERIAL: "93A12345", LENS_MAKE: "FUJIFILM", LENS_MODEL: "XF16-80mmF4 R OIS WR"}),
    ("tiff-be-olympus-em1.tif", "TIFF", ">", {MAKE: "OLYMPUS CORPORATION", MODEL: "E-M1MarkIII", SOFTWARE: "Version 1.0", DATETIME: "2020:02:29 23:59:59", ORIENT: 6},
     {DTO: "2020:02:29 23:59:58", SERIAL: "BHL201234", LENS_MAKE: "OLYMPUS CORPORATION", LENS_MODEL: "OLYMPUS M.12-40mm F2.8"}),
    ("heic-apple-iphone.heic", "HEIF", "<", {MAKE: "Apple", MODEL: "iPhone 15 Pro", SOFTWARE: "17.5.1", DATETIME: "2024:06:01 12:00:00", ORIENT: 6},
     {DTO: "2024:06:01 12:00:00", LENS_MAKE: "Apple", LENS_MODEL: "iPhone 15 Pro back triple camera 6.765mm f/1.78"}),
    ("heic-samsung-galaxy.heic", "HEIF", ">", {MAKE: "samsung", MODEL: "SM-S918B", SOFTWARE: "S918BXXU3BWK5", DATETIME: "2023:11:30 08:15:00", ORIENT: 1},
     {DTO: "2023:11:30 08:15:00"}),
]
# real files: fixture name → path inside ianare/exif-samples
REAL = {"real-pentax-k10d.jpg": "jpg/Pentax_K10D.jpg"}


def build_exif(Image, endian, ifd0, sub):
    ex = Image.Exif()
    ex.endian = endian
    for k, v in ifd0.items(): ex[k] = v
    if sub:
        ex.get_ifd(EXIF_IFD).update(sub)
        ex[EXIF_IFD] = 0  # placeholder so the TIFF writer emits the sub-IFD (Pillow fills in the offset)
    return ex


def generate(have_heif):
    from PIL import Image
    made = []
    for name, fmt, endian, ifd0, sub in GENERATED:
        if fmt == "HEIF" and not have_heif: continue
        ex = build_exif(Image, endian, ifd0, sub)
        buf = io.BytesIO()
        if fmt == "JPEG": Image.new("RGB", (8, 8), (200, 60, 30)).save(buf, "JPEG", exif=ex, quality=50)
        elif fmt == "TIFF": Image.new("RGB" if endian == "<" else "I;16B", (4, 4)).save(buf, "TIFF", exif=ex)  # I;16B is how Pillow writes MM TIFFs
        else: Image.new("RGB", (16, 16), (30, 60, 200)).save(buf, "HEIF", exif=ex.tobytes(), quality=30)
        open(os.path.join(FIX, name), "wb").write(buf.getvalue()); made.append(name)
    return made


def read_back(path, Image):
    im = Image.open(path)
    x = im.getexif()
    sub = x.get_ifd(EXIF_IFD)
    s = lambda v: v.strip() if isinstance(v, str) else None  # readExif trims ASCII values; Pillow keeps trailing spaces
    return {
        "format": im.format, "byteOrder": {"<": "II", ">": "MM"}.get(x.endian),
        "make": s(x.get(MAKE)), "model": s(x.get(MODEL)), "software": s(x.get(SOFTWARE)), "dateTime": s(x.get(DATETIME)),
        # pillow-heif rotates HEIC pixels on open and resets Orientation to 1, keeping the stored value in info["original_orientation"]
        "orientation": im.info.get("original_orientation") or x.get(ORIENT), "dateTimeOriginal": s(sub.get(DTO)), "bodySerialNumber": s(sub.get(SERIAL)),
        "lensMake": s(sub.get(LENS_MAKE)), "lensModel": s(sub.get(LENS_MODEL)),
    }


def main():
    args = sys.argv[1:]
    if not args: sys.exit(__doc__)
    samples = args[0]
    if "--pyheif" in args: sys.path.append(args[args.index("--pyheif") + 1])  # appended: the system Pillow stays first
    from PIL import Image
    try:
        import pillow_heif
        pillow_heif.register_heif_opener(); have_heif = True; heif_ver = f"pillow-heif {pillow_heif.__version__} (libheif {pillow_heif.libheif_info()['libheif']})"
    except ImportError:
        have_heif = False; heif_ver = None
    os.makedirs(FIX, exist_ok=True)
    names = generate(have_heif)
    for name, rel in REAL.items():
        shutil.copyfile(os.path.join(samples, rel), os.path.join(FIX, name)); names.append(name)
    res = {n: read_back(os.path.join(FIX, n), Image) for n in sorted(names)}
    import PIL
    doc = {"_generator": "scripts/devices/exif_fixture.py", "_pillow": PIL.__version__, "_pillowHeif": heif_ver, "fixtures": res}
    with open(os.path.join(FIX, "expected.json"), "w") as fh: json.dump(doc, fh, indent=1, sort_keys=True); fh.write("\n")
    print(f"{len(res)} fixtures → {os.path.join(FIX, 'expected.json')}" + ("" if have_heif else " (no pillow-heif: HEIC skipped)"))


if __name__ == "__main__":
    main()
