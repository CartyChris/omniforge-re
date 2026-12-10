"""Independent check data for OmniForge's curated USB vendor table.

Reads the vendor IDs from `USB_VENDORS` in packages/core/src/hardware/devices/usb.ts (regex over that one object
literal) and looks each one up in usb.ids (the Linux USB ID Repository, Ubuntu package `usb.ids`, installed at
/usr/share/hwdata/usb.ids). Writes packages/core/test/fixtures/devices/usb/usb-ids-vendors.json:

  {"source": "usb.ids <Version> (<Date>)", "vendors": {"05ac": "Apple, Inc.", ...}, "absent": ["303a", ...]}

`absent` lists table IDs that usb.ids does not have; test/devices-usb.test.ts requires each of them to carry a cited
source in usb.ts. The vitest test then checks every table entry against this file, so a wrong ID fails CI.

Usage (from the repo root): python3 -I scripts/devices/usb_vendor_fixture.py [usb.ids] [usb.ts] [out.json]
"""
import json, re, sys
from pathlib import Path

root = Path(__file__).resolve().parents[2]
ids_path = Path(sys.argv[1]) if len(sys.argv) > 1 else Path("/usr/share/hwdata/usb.ids")
ts_path = Path(sys.argv[2]) if len(sys.argv) > 2 else root / "packages/core/src/hardware/devices/usb.ts"
out_path = Path(sys.argv[3]) if len(sys.argv) > 3 else root / "packages/core/test/fixtures/devices/usb/usb-ids-vendors.json"

# ── Table IDs from usb.ts ──
ts = ts_path.read_text(encoding="utf-8")
m = re.search(r"export const USB_VENDORS: Record<number, string> = \{\n(.*?)\n\};", ts, re.S)
if not m: sys.exit("USB_VENDORS block not found in " + str(ts_path))
table = []
for line in m.group(1).splitlines():
    code = line.split("//", 1)[0]
    for k in re.findall(r"\b0x([0-9a-fA-F]{4})\s*:", code): table.append(k.lower())
if len(table) != len(set(table)): sys.exit("duplicate IDs in USB_VENDORS: " + ", ".join(sorted({k for k in table if table.count(k) > 1})))

# ── usb.ids vendors (top-level lines: 4 hex digits, two spaces, name; device lines start with a tab) ──
raw = ids_path.read_bytes()
try: text = raw.decode("utf-8")
except UnicodeDecodeError: text = raw.decode("latin-1")
version = re.search(r"^#\s*Version:\s*(\S+)", text, re.M)
date = re.search(r"^#\s*Date:\s*(.+?)\s*$", text, re.M)
source = "usb.ids " + (version.group(1) if version else "unknown version") + (f" ({date.group(1)})" if date else "")
vendors_all = {}
for line in text.splitlines():
    if line.startswith("C ") or line.startswith("AT ") or line.startswith("HID ") or line.startswith("R ") or line.startswith("BIAS ") or line.startswith("PHY ") or line.startswith("HUT ") or line.startswith("L ") or line.startswith("HCC ") or line.startswith("VT "):
        break  # the vendor section is over; class/language lists follow
    vm = re.match(r"^([0-9a-f]{4})  (.+)$", line)
    if vm: vendors_all[vm.group(1)] = vm.group(2).strip()

found = {k: vendors_all[k] for k in sorted(set(table)) if k in vendors_all}
absent = sorted(k for k in set(table) if k not in vendors_all)
out_path.parent.mkdir(parents=True, exist_ok=True)
out_path.write_text(json.dumps({"source": source, "vendors": found, "absent": absent}, indent=1, ensure_ascii=False) + "\n", encoding="utf-8")
print(f"{source}: {len(table)} table IDs, {len(found)} found, absent: {', '.join(absent) or 'none'} -> {out_path.relative_to(root) if out_path.is_relative_to(root) else out_path}")
