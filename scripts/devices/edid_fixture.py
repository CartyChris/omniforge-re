"""EDID fixtures and their independent reference values, for packages/core/test/devices-edid.test.ts.

Usage (always with `python3 -I`):
  python3 -I scripts/devices/edid_fixture.py import <linuxhw-EDID-checkout>   # (re)create the .bin fixtures (real + crafted)
  python3 -I scripts/devices/edid_fixture.py expected                        # run edid-decode on every .bin → expected.json

`import` reads the decoded-EDID text files of the linuxhw/EDID repository (CC BY 4.0, https://github.com/linuxhw/EDID), keeps the hex
dump, and trims it to 128 * (1 + extension count) bytes (hw-probe often captured the 256-byte EDID twice). It then crafts the broken
and edge-case fixtures from one real EDID. `expected` never looks at OmniForge's parser: every value in expected.json is what
`edid-decode` (https://git.linuxtv.org/edid-decode.git, /usr/bin/edid-decode) printed for that file.
"""
import json, os, re, subprocess, sys

HERE = os.path.dirname(os.path.abspath(__file__))
FIX = os.path.normpath(os.path.join(HERE, "..", "..", "packages", "core", "test", "fixtures", "devices", "edid"))

# fixture name → path inside the linuxhw/EDID repository ({TYPE}/{VENDOR}/{MODEL}/{MD5-of-EDID prefix})
LINUXHW = {
    "tv-samsung-sam0000-2d56a8334aa9": "Digital/Samsung/SAM0000/2D56A8334AA9",
    "tv-samsung-sam7202-149778e1824c": "Digital/Samsung/SAM7202/149778E1824C",
    "tv-lg-gsm0001-1e5a343a6beb": "Digital/Goldstar/GSM0001/1E5A343A6BEB",
    "tv-lg-gsm0001-ab0167a373db": "Digital/Goldstar/GSM0001/AB0167A373DB",
    "tv-lg-gsm0000-70241fb501f8": "Digital/Goldstar/GSM0000/70241FB501F8",
    "tv-sony-sny0745-893d291cecd5": "Digital/Sony/SNY0745/893D291CECD5",
    "tv-sony-sny0406-8f6e66e1c454": "Digital/Sony/SNY0406/8F6E66E1C454",
    "tv-tcl-tcl0000-0067660d05bd": "Digital/TCL/TCL0000/0067660D05BD",
    "tv-tcl-tcl0000-34d1873d31b8": "Digital/TCL/TCL0000/34D1873D31B8",
    "tv-hisense-his0000-5cf3dd033d64": "Digital/Hisense/HIS0000/5CF3DD033D64",
    "tv-hisense-hse4000-5bf3a114e063": "Digital/Hisense/HSE4000/5BF3A114E063",
    "tv-vizio-viz0201-822783d519d7": "Digital/Vizio/VIZ0201/822783D519D7",
    "tv-vizio-viz0000-923a90703515": "Digital/Vizio/VIZ0000/923A90703515",
    "tv-philips-phl0000-8b067722982f": "Digital/Philips/PHL0000/8B067722982F",
    "tv-panasonic-meia296-763bf01409bc": "Digital/Panasonic/MEIA296/763BF01409BC",
    "tv-xiaomi-xmd0030-a454b0258a8e": "Digital/Xiaomi/XMD0030/A454B0258A8E",
    "tv-toshiba-tsb0030-3d0e898630a5": "Digital/Toshiba/TSB0030/3D0E898630A5",
    "monitor-samsung-sam0000-4e7a9f011e22": "Digital/Samsung/SAM0000/4E7A9F011E22",
    "monitor-dell-del2005-2a70ec304dd5": "Digital/Dell/DEL2005/2A70EC304DD5",
    "monitor-benq-bnq772f-1087b940ec86": "Digital/BenQ/BNQ772F/1087B940EC86",
    "projector-benq-bnq0d04-7d9c15d0eaa9": "Digital/BenQ/BNQ0D04/7D9C15D0EAA9",
    "laptop-auo-auo0291-bbc30dacb4de": "Digital/AU Optronics/AUO0291/BBC30DACB4DE",
    "laptop-lgd-lgd0555-0662cc232359": "Digital/LG Display/LGD0555/0662CC232359",
    "laptop-cmn-cmn1132-62ef473f9745": "Digital/Chimei Innolux/CMN1132/62EF473F9745",
    "laptop-apple-appa044-00e7f64d4b14": "Digital/Apple/APPA044/00E7F64D4B14",
}
CRAFT_BASE = "tv-sony-sny0745-893d291cecd5"
HEXLINE = re.compile(r"^([a-f0-9]{32}|[a-f0-9 ]{47})$")


def fix_checksum(b, block):
    o = block * 128
    b[o + 127] = (-sum(b[o:o + 127])) & 0xFF


def do_import(root):
    os.makedirs(FIX, exist_ok=True)
    for name, rel in LINUXHW.items():
        text = open(os.path.join(root, rel), encoding="utf-8").read()
        raw = bytes.fromhex("".join(l.replace(" ", "") for l in text.splitlines() if HEXLINE.match(l)))
        assert raw[:8] == bytes.fromhex("00ffffffffffff00"), name
        n = 128 * (1 + raw[126])
        assert len(raw) >= n, name
        open(os.path.join(FIX, name + ".bin"), "wb").write(raw[:n])
    base = bytearray(open(os.path.join(FIX, CRAFT_BASE + ".bin"), "rb").read())
    crafted = {}
    b = bytearray(base); b[16] = 0xFF; b[17] = 34; fix_checksum(b, 0); crafted["crafted-model-year"] = b      # week 0xFF → model year 2024
    b = bytearray(base); b[1] = 0x00; crafted["crafted-bad-header"] = b
    b = bytearray(base); b[0x5F] ^= 0x01; crafted["crafted-bad-checksum"] = b                                # a name byte flipped, checksum left
    b = bytearray(base); b[128 + 40] ^= 0x10; crafted["crafted-bad-ext-checksum"] = b
    crafted["crafted-truncated-128"] = bytearray(base[:128])                                                  # says 1 extension, has none
    crafted["crafted-truncated-200"] = bytearray(base[:200])
    # 1920x1080i60 as the preferred timing: the interlaced DTD the Hisense TV lists in its CTA block, copied over the first base DTD
    his = open(os.path.join(FIX, "tv-hisense-his0000-5cf3dd033d64.bin"), "rb").read()
    dtd = bytes.fromhex("01 1d 80 18 71 1c 16 20 58 2c 25 00 c4 8e 21 00 00 9e")
    assert his.find(dtd) > 128, "interlaced DTD not found in the Hisense CTA block"
    b = bytearray(base); b[54:72] = dtd; fix_checksum(b, 0); crafted["crafted-interlaced-preferred"] = b
    for name, data in crafted.items(): open(os.path.join(FIX, name + ".bin"), "wb").write(bytes(data))


def decode(path):
    p = subprocess.run(["edid-decode", "--skip-sha", "-s", path], capture_output=True, text=True)
    return p.stdout + p.stderr


def parse(out):
    """Reference values from edid-decode's text output (only what edid-decode itself printed)."""
    r = {"edidDecodeOk": True}
    if "No EDID header found" in out: return {"edidDecodeOk": False, "error": "no-header"}
    if "is not a multiple of 128" in out: return {"edidDecodeOk": False, "error": "length"}
    blocks = out.split("----------------")
    base = next((b for b in blocks if "Block 0, Base EDID:" in b), "")
    m = re.search(r"EDID Structure Version & Revision: (\d+\.\d+)", base); r["version"] = m.group(1) if m else None
    m = re.search(r"Manufacturer: (\w{3})", base); r["manufacturerId"] = m.group(1) if m else None
    m = re.search(r"Model: (\d+)", base); r["productCode"] = int(m.group(1)) if m else None
    m = re.search(r"Serial Number: (\d+)", base); r["serialNumber"] = int(m.group(1)) if m else 0
    m = re.search(r"Made in: week (\d+) of (\d+)", base)
    if m: r["week"], r["year"] = int(m.group(1)), int(m.group(2))
    else:
        m = re.search(r"Made in: (\d+)", base)
        if m: r["week"], r["year"] = None, int(m.group(1))
        m = re.search(r"Model year: (\d+)", base)
        if m: r["modelYear"] = int(m.group(1))
    r["digital"] = "Digital display" in base
    m = re.search(r"Bits per primary color channel: (\d+)", base); r["bitDepth"] = int(m.group(1)) if m else None
    m = re.search(r"\n\s+(DVI|HDMI-a|HDMI-b|MDDI|DisplayPort) interface", base); r["interface"] = m.group(1) if m else None
    m = re.search(r"Maximum image size: (\d+) cm x (\d+) cm", base); r["screenCm"] = [int(m.group(1)), int(m.group(2))] if m else None
    m = re.search(r"Display Product Name: '(.*)'", base); r["displayName"] = m.group(1).strip() if m else None
    m = re.search(r"Display Product Serial Number: '(.*)'", base); r["serialText"] = m.group(1).strip() if m else None
    r["unspecifiedText"] = [s.strip() for s in re.findall(r"Alphanumeric Data String: '(.*)'", base)]
    m = re.search(r"Monitor ranges \([^)]*\): (\d+)-(\d+) Hz V, (\d+)-(\d+) kHz H(?:, max dotclock (\d+) MHz)?", base)
    r["rangeLimits"] = ({"minV": int(m.group(1)), "maxV": int(m.group(2)), "minHkHz": int(m.group(3)), "maxHkHz": int(m.group(4)),
                         "maxPixelClockMHz": int(m.group(5)) if m.group(5) else None} if m else None)
    m = re.search(r"DTD 1:\s+(\d+)x(\d+)(i?)\s+([\d.]+) Hz.*?([\d.]+) MHz", base)
    r["preferred"] = ({"hActive": int(m.group(1)), "vActive": int(m.group(2)), "interlaced": m.group(3) == "i",
                       "refreshHz": round(float(m.group(4)), 2), "pixelClockKHz": round(float(m.group(5)) * 1000)} if m else None)
    m = re.search(r"Extension blocks: (\d+)", base); r["extensionCount"] = int(m.group(1)) if m else 0
    m = re.search(r"\nChecksum: (0x[0-9a-f]+)( \(should be)?", base); r["checksumOk"] = bool(m) and not m.group(2)
    exts = []
    for b in blocks:
        m = re.search(r"Block (\d+), (.*?) Extension Block", b)
        if not m or m.group(1) == "0": continue
        ck = re.search(r"\nChecksum: (0x[0-9a-f]+)( \(should be)?", b)
        e = {"index": int(m.group(1)), "type": m.group(2), "checksumOk": bool(ck) and not ck.group(2)}
        if m.group(2) == "CTA-861":
            rv = re.search(r"Revision: (\d+)", b); e["revision"] = int(rv.group(1)) if rv else None
            e["underscan"] = "Underscans IT Video Formats by default" in b
            e["basicAudio"] = "Basic audio support" in b
            e["ycbcr444"] = "Supports YCbCr 4:4:4" in b
            e["ycbcr422"] = "Supports YCbCr 4:2:2" in b
            vdb = re.search(r"\n  Video Data Block:\n((?:    .*\n)+)", b)
            e["vics"] = [int(v) for v in re.findall(r"^    VIC\s+(\d+)", vdb.group(1), re.M)] if vdb else []
            e["nativeVics"] = [int(v) for v in re.findall(r"^    VIC\s+(\d+).*\(native\)", vdb.group(1), re.M)] if vdb else []
            e["audioDataBlock"] = "\n  Audio Data Block:" in b
            pa = re.search(r"Source physical address: (\d+\.\d+\.\d+\.\d+)", b); e["physicalAddress"] = pa.group(1) if pa else None
            tm = re.search(r"Maximum TMDS clock: (\d+) MHz", b); e["hdmiMaxTmdsMHz"] = int(tm.group(1)) if tm else None
            hf = re.search(r"Maximum TMDS Character Rate: (\d+) MHz", b); e["hfMaxTmdsMHz"] = int(hf.group(1)) if hf else None
            e["hdmiForumVsdb"] = "OUI C4-5D-D8" in b
            e["hdrStaticMetadata"] = "HDR Static Metadata Data Block:" in b
        exts.append(e)
    r["extensions"] = exts
    return r


def do_expected():
    ver = subprocess.run(["edid-decode", "--version"], capture_output=True, text=True).stdout.strip()
    res = {}
    for f in sorted(os.listdir(FIX)):
        if not f.endswith(".bin"): continue
        res[f[:-4]] = parse(decode(os.path.join(FIX, f)))
    doc = {"_generator": "scripts/devices/edid_fixture.py expected", "_edidDecode": ver, "fixtures": res}
    with open(os.path.join(FIX, "expected.json"), "w") as fh: json.dump(doc, fh, indent=1, sort_keys=True); fh.write("\n")
    print(f"{len(res)} fixtures → {os.path.join(FIX, 'expected.json')}")


if __name__ == "__main__":
    if len(sys.argv) >= 3 and sys.argv[1] == "import": do_import(sys.argv[2]); do_expected()
    elif len(sys.argv) == 2 and sys.argv[1] == "expected": do_expected()
    else: sys.exit(__doc__)
