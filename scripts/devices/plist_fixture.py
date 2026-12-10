"""Writes plist fixtures with Python's plistlib (the independent reference) and records plistlib's own decoded view.

Run: python3 -I scripts/devices/plist_fixture.py   (from the repo root)
Outputs packages/core/test/fixtures/devices/inventory/{types.plist,ioreg-usb.plist,plist-expected.json}.
The ioreg tree mirrors `ioreg -a -r -c IOUSBHostDevice -l` structure and IOKit property names
(idVendor, idProduct, locationID, kUSBProductString, "USB Product Name", bInterfaceClass, IORegistryEntryChildren, IOObjectClass).
"""
import base64, datetime, json, pathlib, plistlib, sys

out = pathlib.Path(sys.argv[1] if len(sys.argv) > 1 else "packages/core/test/fixtures/devices/inventory")
out.mkdir(parents=True, exist_ok=True)

types = {
    "str": "Ünïcødé & <tags> \"q\" 'a'", "empty": "", "int": 42, "neg": -7, "big": 2**60, "real": 3.25,
    "t": True, "f": False, "data": bytes(range(0, 40)), "date": datetime.datetime(2026, 12, 10, 8, 30, 0),
    "arr": [1, "two", [3], {"four": 4}], "nested": {"a": {"b": {"c": []}}}, "emptydict": {},
}

def iface(n, c, s, p, name=None, extra=None):
    d = {"IOObjectClass": "IOUSBHostInterface", "bInterfaceNumber": n, "bInterfaceClass": c, "bInterfaceSubClass": s, "bInterfaceProtocol": p}
    if name: d["kUSBString"] = name
    if extra: d.update(extra)
    return d

def dev(cls, vid, pid, loc, product, vendor, serial=None, dclass=0, speed=2, bcd=0x0200, children=()):
    d = {"IOObjectClass": cls, "idVendor": vid, "idProduct": pid, "locationID": loc, "bDeviceClass": dclass, "bDeviceSubClass": 0, "bDeviceProtocol": 0,
         "USB Product Name": product, "kUSBProductString": product, "USB Vendor Name": vendor, "kUSBVendorString": vendor, "USBSpeed": speed, "bcdUSB": bcd,
         "IORegistryEntryChildren": list(children)}
    if serial: d["USB Serial Number"] = serial; d["kUSBSerialNumberString"] = serial
    return d

iphone = dev("IOUSBHostDevice", 0x05AC, 0x12A8, 0x01100000, "iPhone", "Apple Inc.", "00008101-001A2B3C4D5E6F70", children=[
    {"IOObjectClass": "AppleUSBHostCompositeDevice", "IORegistryEntryChildren": []},
    iface(0, 6, 1, 1, "PTP"), iface(1, 1, 1, 0), iface(2, 1, 2, 0), iface(3, 0xFF, 0xFE, 2, "Apple USB Multiplexor"), iface(4, 0xFF, 0xFD, 1)])
webcam = dev("IOUSBHostDevice", 0x046D, 0x085E, 0x01210000, "BRIO 4K Stream Edition", "Logitech", "8F1A2B3C", 0xEF, 3, 0x0320, children=[
    iface(0, 0x0E, 1, 0, "BRIO Video"), iface(1, 0x0E, 2, 0), iface(2, 1, 1, 0), iface(3, 1, 2, 0)])
hub = dev("IOUSBHostDevice", 0x2109, 0x2817, 0x01200000, "USB2.0 Hub", "VIA Labs, Inc.", None, 9, 2, 0x0210, children=[webcam])
canon = dev("IOUSBHostDevice", 0x04A9, 0x3294, 0x01300000, "Canon Digital Camera", "Canon Inc.", "0123456789ABCDEF", children=[iface(0, 6, 1, 1)])
# a stick whose driver personality carries a different bInterfaceClass: only the node's own value counts
stick = dev("IOUSBHostDevice", 0x0781, 0x5583, 0x00100000, "Ultra Fit", "SanDisk", "4C530001", 0, 3, 0x0320, children=[
    iface(0, 8, 6, 0x50, None, {"IOMatchedPersonality": {"bInterfaceClass": 3, "IOClass": "IOUSBMassStorageDriver"}})])
ioreg = [iphone, hub, webcam, canon, stick]  # -r lists each matching device as a root, so the webcam also appears under its hub

(out / "types.plist").write_bytes(plistlib.dumps(types, fmt=plistlib.FMT_XML))
(out / "ioreg-usb.plist").write_bytes(plistlib.dumps(ioreg, fmt=plistlib.FMT_XML))

def view(v):
    if isinstance(v, bool): return v
    if isinstance(v, int): return {"int": str(v)}
    if isinstance(v, float): return {"real": v}
    if isinstance(v, bytes): return {"data": base64.b64encode(v).decode()}
    if isinstance(v, datetime.datetime): return {"date": v.strftime("%Y-%m-%dT%H:%M:%SZ")}
    if isinstance(v, list): return [view(x) for x in v]
    if isinstance(v, dict): return {k: view(x) for k, x in v.items()}
    return v

expected = {"reference": f"Python {sys.version.split()[0]} plistlib", "types": view(plistlib.loads((out / "types.plist").read_bytes())), "ioreg": view(plistlib.loads((out / "ioreg-usb.plist").read_bytes()))}
(out / "plist-expected.json").write_text(json.dumps(expected, indent=1, ensure_ascii=False) + "\n")
print("wrote", out)
