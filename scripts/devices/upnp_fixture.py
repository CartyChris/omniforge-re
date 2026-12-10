"""Independent cross-check of OmniForge's UPnP description and SSDP parsing, using only the Python standard library.

Usage (from the repository root):
  python3 -I scripts/devices/upnp_fixture.py packages/core/test/fixtures/devices/upnp

* Every *.xml in the directory is parsed with xml.etree.ElementTree (expat: real namespace handling, CDATA, entities)
  and reduced to the fields parseUpnpDescription returns: root device fields, its service types, embedded devices
  (depth-first, at most 4 levels below the root, at most 32), URLBase and vendor-extension leaf elements.
* Every message in ssdp.json is parsed with http.client.parse_headers (the stdlib HTTP header parser): start line kind,
  status, and lowercased header names → first value.
The result is written to <dir>/expected.json and compared field by field by packages/core/test/devices-netdisco.test.ts.
"""
import http.client
import io
import json
import os
import re
import sys
import xml.etree.ElementTree as ET

d = sys.argv[1]
FIELDS = ["friendlyName", "manufacturer", "manufacturerURL", "modelName", "modelNumber", "modelDescription", "serialNumber", "UDN", "presentationURL"]
STANDARD = {x.lower() for x in FIELDS + ["deviceType", "UPC", "modelURL", "iconList", "serviceList", "deviceList"]}


def local(tag):
    return tag.rsplit("}", 1)[-1].rsplit(":", 1)[-1]


def child(el, name):
    for c in el:
        if isinstance(c.tag, str) and local(c.tag) == name:
            return c
    for c in el:
        if isinstance(c.tag, str) and local(c.tag).lower() == name.lower():
            return c
    return None


def children(el, name):
    return [c for c in el if isinstance(c.tag, str) and local(c.tag).lower() == name.lower()] if el is not None else []


def text(el):
    return "".join(el.itertext()).strip() if el is not None else ""


def info(dev):
    out = {"deviceType": text(child(dev, "deviceType"))}
    for f in FIELDS:
        v = text(child(dev, f))
        if v:
            out[f] = v
    types = []
    for s in children(child(dev, "serviceList"), "service"):
        t = text(child(s, "serviceType"))
        if t and t not in types:
            types.append(t)
    out["serviceTypes"] = types
    return out


def parse(path):
    root = ET.parse(path).getroot()
    dev = root if local(root.tag).lower() == "device" else child(root, "device")
    top = info(dev)
    embedded = []

    def walk(el, depth):
        if depth > 4:
            return
        for c in children(child(el, "deviceList"), "device"):
            if len(embedded) >= 32:
                return
            embedded.append(info(c))
            walk(c, depth + 1)

    walk(dev, 1)
    ext = {}
    for c in dev:
        if not isinstance(c.tag, str):
            continue
        n = local(c.tag)
        if n.lower() in STANDARD or len(c) or n in ext:
            continue
        v = (c.text or "").strip()
        if v:
            ext[n] = v
    top["embedded"] = embedded
    top["extensions"] = ext
    base = text(child(root, "URLBase"))
    if base:
        top["URLBase"] = base
    return top


def parse_ssdp(msg):
    start, _, rest = msg.partition("\n")
    start = start.rstrip("\r")
    m = re.match(r"^HTTP/1\.[01]\s+(\d{3})", start)
    kind = "response" if m else "notify" if start.startswith("NOTIFY * ") else "search" if start.startswith("M-SEARCH * ") else None
    hdrs = http.client.parse_headers(io.BytesIO(rest.encode("latin-1")))
    first = {}
    for k, v in hdrs.items():
        k = k.lower()
        if k not in first:
            first[k] = v.strip()
    out = {"kind": kind, "headers": first}
    if m:
        out["status"] = int(m.group(1))
    return out


docs = {}
for name in sorted(os.listdir(d)):
    if name.endswith(".xml"):
        docs[name] = parse(os.path.join(d, name))
ssdp = {m["name"]: parse_ssdp(m["text"]) for m in json.load(open(os.path.join(d, "ssdp.json"), encoding="utf-8"))}
with open(os.path.join(d, "expected.json"), "w", encoding="utf-8") as fh:
    json.dump({"generator": "scripts/devices/upnp_fixture.py (xml.etree.ElementTree + http.client.parse_headers)", "descriptions": docs, "ssdp": ssdp}, fh, indent=1, ensure_ascii=False)
    fh.write("\n")
print(f"{len(docs)} descriptions, {len(ssdp)} SSDP messages → {d}/expected.json")
