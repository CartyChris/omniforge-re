"""Build mDNS fixtures with dnslib (an independent DNS implementation) for packages/core/test/devices-netdisco.test.ts.

Usage (from the repository root; dnslib 0.9.26):
  node --experimental-strip-types --no-warnings scripts/devices/dump_queries.ts > packages/core/test/fixtures/devices/mdns/queries.json
  python3 -I scripts/devices/mdns_fixture.py packages/core/test/fixtures/devices/mdns

1. Builds realistic mDNS responses with dnslib (dnslib applies DNS name compression on its own) and hand-crafts malformed
   packets. For every packet it stores the hex and dnslib's own decoded view (header, questions, records, rdata, TXT pairs),
   or, for malformed packets, whether dnslib rejected it.
2. Decodes the query bytes OmniForge's encoder produced (queries.json) with dnslib and records the question names,
   types and QU bits dnslib sees.
Everything goes to <dir>/expected.json. Names use one presentation convention on both sides: labels decoded as UTF-8,
"." and "\\" inside a label escaped with a backslash, labels joined with ".", no trailing dot.
"""
import ipaddress
import json
import os
import sys

import dnslib
from dnslib import AAAA, PTR, QTYPE, RD, RR, SRV, TXT, A, DNSHeader, DNSQuestion, DNSRecord
from dnslib.label import DNSLabel

assert dnslib.version == "0.9.26", dnslib.version
out_dir = sys.argv[1]

CF = 0x8001  # IN + cache-flush bit


def lab(name):
    """str → DNSLabel with raw UTF-8 labels (mDNS uses UTF-8, not IDNA/punycode, which DNSLabel("…") would apply);
    a list of str/bytes keeps dots inside labels."""
    parts = name if isinstance(name, list) else name.rstrip(".").split(".")
    return DNSLabel([x.encode() if isinstance(x, str) else x for x in parts])


def rr(name, rtype, rdata, ttl=120, rclass=1):
    return RR(lab(name), rtype, rclass=rclass, ttl=ttl, rdata=rdata)


def txt(*strings):
    return TXT([s.encode() if isinstance(s, str) else s for s in strings])


def response(answers, additionals=(), authorities=(), qid=0):
    return DNSRecord(DNSHeader(id=qid, qr=1, aa=1, rd=0), rr=list(answers), auth=list(authorities), ar=list(additionals))


def present(label):
    return ".".join(part.decode("utf-8", "replace").replace("\\", "\\\\").replace(".", "\\.") for part in label.label)


def txt_map(strings):
    """RFC 6763 §6.4/6.5: lowercased keys, first wins, bare key → True, values UTF-8 (lossy)."""
    m = {}
    for s in strings:
        if not s:
            continue
        k, eq, v = s.partition(b"=")
        key = k.decode("utf-8", "replace").lower()
        if not key or key in m:
            continue
        m[key] = v.decode("utf-8", "replace") if eq else True
    return m


def view_rr(r, raw_rdata=None):
    t = r.rtype
    d = r.rdata
    if t == QTYPE.A:
        data = {"kind": "A", "address": str(d)}
    elif t == QTYPE.AAAA:
        data = {"kind": "AAAA", "address": ipaddress.IPv6Address(bytes(d.data)).compressed, "dnslib": str(d)}
    elif t == QTYPE.PTR:
        data = {"kind": "PTR", "target": present(d.label)}
    elif t == QTYPE.SRV:
        data = {"kind": "SRV", "priority": d.priority, "weight": d.weight, "port": d.port, "target": present(d.target)}
    elif t == QTYPE.TXT:
        data = {"kind": "TXT", "strings_hex": [bytes(s).hex() for s in d.data], "txt": txt_map(d.data)}
    else:
        data = {"kind": "raw", "dnslib": str(d)}
        if raw_rdata is not None:
            data["raw_hex"] = raw_rdata.hex()
    return {"name": present(r.rname), "type": t, "class": r.rclass & 0x7FFF, "cache_flush": bool(r.rclass & 0x8000), "ttl": r.ttl, "data": data}


def view(packet_bytes, raw=None):
    p = DNSRecord.parse(packet_bytes)
    h = p.header
    raw = raw or {}
    return {
        "header": {"id": h.id, "qr": bool(h.qr), "opcode": h.opcode, "aa": bool(h.aa), "tc": bool(h.tc), "rd": bool(h.rd), "ra": bool(h.ra),
                   "rcode": h.rcode, "qdcount": h.q, "ancount": h.a, "nscount": h.auth, "arcount": h.ar},
        "questions": [{"name": present(q.qname), "type": q.qtype, "class": q.qclass & 0x7FFF, "unicastResponse": bool(q.qclass & 0x8000)} for q in p.questions],
        "answers": [view_rr(r, raw.get(("an", i))) for i, r in enumerate(p.rr)],
        "authorities": [view_rr(r, raw.get(("ns", i))) for i, r in enumerate(p.auth)],
        "additionals": [view_rr(r, raw.get(("ar", i))) for i, r in enumerate(p.ar)],
    }


packets = {}  # name → (from, DNSRecord, raw rdata map)

# 1. Chromecast Ultra: PTR answer, SRV/TXT/A in additionals (the usual Cast reply shape).
cc = "Chromecast-Ultra-3f1c2b7a9d0e4c5f8a6b1c2d3e4f5a6b"
cc_host = "3f1c2b7a-9d0e-4c5f-8a6b-1c2d3e4f5a6b.local"
packets["chromecast"] = ("192.168.1.50", response(
    [rr("_googlecast._tcp.local", QTYPE.PTR, PTR(lab(f"{cc}._googlecast._tcp.local")))],
    [
        rr(f"{cc}._googlecast._tcp.local", QTYPE.SRV, SRV(0, 0, 8009, lab(cc_host)), rclass=CF),
        rr(f"{cc}._googlecast._tcp.local", QTYPE.TXT, txt("id=3f1c2b7a9d0e4c5f8a6b1c2d3e4f5a6b", "cd=0A1B2C3D4E5F60718293A4B5C6D7E8F9", "rm=", "ve=05",
                                                          "md=Chromecast Ultra", "ic=/setup/icon.png", "fn=Living Room TV", "ca=4101", "st=0",
                                                          "bs=FA8FCA9E1A2B", "nf=1", "rs="), rclass=CF, ttl=4500),
        rr(cc_host, QTYPE.A, A("192.168.1.50"), rclass=CF),
    ]))

# 2. Apple TV 4K: AirPlay + RAOP + companion-link answers, A + two AAAA (link-local and ULA).
atv_host = "Living-Room.local"
packets["appletv"] = ("192.168.1.60", response(
    [
        rr("_airplay._tcp.local", QTYPE.PTR, PTR(lab("Living Room._airplay._tcp.local")), ttl=4500),
        rr("_raop._tcp.local", QTYPE.PTR, PTR(lab("A8B1C2D3E4F5@Living Room._raop._tcp.local")), ttl=4500),
        rr("_companion-link._tcp.local", QTYPE.PTR, PTR(lab("Living Room._companion-link._tcp.local")), ttl=4500),
    ],
    [
        rr("Living Room._airplay._tcp.local", QTYPE.SRV, SRV(0, 0, 7000, lab(atv_host)), rclass=CF),
        rr("Living Room._airplay._tcp.local", QTYPE.TXT, txt("acl=0", "deviceid=A8:B1:C2:D3:E4:F5", "features=0x4A7FDFD5,0xBC157FDE", "flags=0x18644",
                                                              "model=AppleTV11,1", "osvers=17.4", "protovers=1.1", "srcvers=750.14.1", "vv=2"), rclass=CF, ttl=4500),
        rr("A8B1C2D3E4F5@Living Room._raop._tcp.local", QTYPE.SRV, SRV(0, 0, 7000, lab(atv_host)), rclass=CF),
        rr("A8B1C2D3E4F5@Living Room._raop._tcp.local", QTYPE.TXT, txt("cn=0,1,2,3", "da=true", "et=0,3,5", "ft=0x4A7FDFD5,0xBC157FDE", "am=AppleTV11,1",
                                                                     "md=0,1,2", "sf=0x18644", "tp=UDP", "vn=65537", "vs=750.14.1"), rclass=CF, ttl=4500),
        rr("Living Room._companion-link._tcp.local", QTYPE.SRV, SRV(0, 0, 49153, lab(atv_host)), rclass=CF),
        rr("Living Room._companion-link._tcp.local", QTYPE.TXT, txt("rpMac=0", "rpHN=6c3a1e2f9b0d", "rpFl=0x36782", "rpHA=9e8f7a6b5c4d", "rpVr=530.6", "rpHI=1a2b3c4d5e6f"), rclass=CF, ttl=4500),
        rr(atv_host, QTYPE.A, A("192.168.1.60"), rclass=CF),
        rr(atv_host, QTYPE.AAAA, AAAA("fe80::1c2b:3cff:fe4d:5e6f"), rclass=CF),
        rr(atv_host, QTYPE.AAAA, AAAA("fd12:3456:789a:1:0:0:0:60"), rclass=CF),
    ]))

# 3. IPP printer (with a _universal subtype PTR) and its eSCL scanner.
pr = "HP LaserJet Pro M404n [A1B2C3]"
pr_host = "HPA1B2C3.local"
packets["printer"] = ("192.168.1.70", response(
    [
        rr("_ipp._tcp.local", QTYPE.PTR, PTR(lab(f"{pr}._ipp._tcp.local")), ttl=4500),
        rr("_universal._sub._ipp._tcp.local", QTYPE.PTR, PTR(lab(f"{pr}._ipp._tcp.local")), ttl=4500),
        rr("_uscan._tcp.local", QTYPE.PTR, PTR(lab(f"{pr}._uscan._tcp.local")), ttl=4500),
    ],
    [
        rr(f"{pr}._ipp._tcp.local", QTYPE.SRV, SRV(0, 0, 631, lab(pr_host)), rclass=CF),
        rr(f"{pr}._ipp._tcp.local", QTYPE.TXT, txt("txtvers=1", "qtotal=1", "rp=ipp/print", "ty=HP LaserJet Pro M404n", "product=(HP LaserJet Pro M404n)",
                                                   "pdl=application/octet-stream,application/pdf,image/urf,image/jpeg", "UUID=564e4333-4830-3938-3735-a0b1c2d3e4f5",
                                                   "Color=F", "Duplex=T", "usb_MFG=HP", "usb_MDL=HP LaserJet Pro M404n", "priority=10",
                                                   "adminurl=http://HPA1B2C3.local./#hId-pgDeviceInfo"), rclass=CF, ttl=4500),
        rr(f"{pr}._uscan._tcp.local", QTYPE.SRV, SRV(0, 0, 8080, lab(pr_host)), rclass=CF),
        rr(f"{pr}._uscan._tcp.local", QTYPE.TXT, txt("txtvers=1", "ty=HP LaserJet Pro M404n", "rs=eSCL", "vers=2.63", "pdl=application/pdf,image/jpeg",
                                                     "cs=color,grayscale", "is=platen"), rclass=CF, ttl=4500),
        rr(pr_host, QTYPE.A, A("192.168.1.70"), rclass=CF),
    ]))

# 4. Sonos: _sonos and _spotify-connect on one host.
so = "RINCON_48A6B8C0FFEE01400@Kitchen"
so_host = "Sonos-48A6B8C0FFEE.local"
packets["sonos"] = ("192.168.1.80", response(
    [
        rr("_sonos._tcp.local", QTYPE.PTR, PTR(lab(f"{so}._sonos._tcp.local")), ttl=4500),
        rr("_spotify-connect._tcp.local", QTYPE.PTR, PTR(lab("Kitchen._spotify-connect._tcp.local")), ttl=4500),
    ],
    [
        rr(f"{so}._sonos._tcp.local", QTYPE.SRV, SRV(0, 0, 1443, lab(so_host)), rclass=CF),
        rr(f"{so}._sonos._tcp.local", QTYPE.TXT, txt("info=/api/v1/players/RINCON_48A6B8C0FFEE01400/info", "vers=3", "protovers=1.24.1",
                                                     "mhhid=Sonos_abcdefghijklmnop", "locationid=lc_0123456789",
                                                     "location=http://192.168.1.80:1400/xml/device_description.xml"), rclass=CF, ttl=4500),
        rr("Kitchen._spotify-connect._tcp.local", QTYPE.SRV, SRV(0, 0, 1400, lab(so_host)), rclass=CF),
        rr("Kitchen._spotify-connect._tcp.local", QTYPE.TXT, txt("VERSION=1.0", "CPath=/spotifyzc"), rclass=CF, ttl=4500),
        rr(so_host, QTYPE.A, A("192.168.1.80"), rclass=CF),
    ]))

# 5. Sony Android TV: Cast and Android TV Remote under different host names that resolve to the same address.
packets["androidtv"] = ("192.168.1.85", response(
    [
        rr("_androidtvremote2._tcp.local", QTYPE.PTR, PTR(lab("BRAVIA 4K VH2._androidtvremote2._tcp.local")), ttl=4500),
        rr("_googlecast._tcp.local", QTYPE.PTR, PTR(lab("BRAVIA-4K-VH2-6b1e0c2a._googlecast._tcp.local"))),
    ],
    [
        rr("BRAVIA 4K VH2._androidtvremote2._tcp.local", QTYPE.SRV, SRV(0, 0, 6466, lab("Android.local")), rclass=CF),
        rr("BRAVIA 4K VH2._androidtvremote2._tcp.local", QTYPE.TXT, txt("bt=A0:B1:C2:D3:E4:F5"), rclass=CF, ttl=4500),
        rr("BRAVIA-4K-VH2-6b1e0c2a._googlecast._tcp.local", QTYPE.SRV, SRV(0, 0, 8009, lab("6b1e0c2a-1111-2222-3333-444455556666.local")), rclass=CF),
        rr("BRAVIA-4K-VH2-6b1e0c2a._googlecast._tcp.local", QTYPE.TXT, txt("id=6b1e0c2a111122223333444455556666", "md=BRAVIA 4K VH2", "fn=Bedroom TV",
                                                                          "ca=264709", "st=0", "ve=05", "rs="), rclass=CF, ttl=4500),
        rr("Android.local", QTYPE.A, A("192.168.1.85"), rclass=CF),
        rr("6b1e0c2a-1111-2222-3333-444455556666.local", QTYPE.A, A("192.168.1.85"), rclass=CF),
    ]))

# 6. Android 11+ wireless debugging.
adb = "adb-R58N12ABCDE-Xy1Z2a"
packets["adb"] = ("192.168.1.90", response(
    [rr("_adb-tls-connect._tcp.local", QTYPE.PTR, PTR(lab(f"{adb}._adb-tls-connect._tcp.local")))],
    [
        rr(f"{adb}._adb-tls-connect._tcp.local", QTYPE.SRV, SRV(0, 0, 37145, lab("Android-2.local")), rclass=CF),
        rr(f"{adb}._adb-tls-connect._tcp.local", QTYPE.TXT, txt("v=ADB_SECURE_SERVICE_VERSION_1"), rclass=CF),
        rr("Android-2.local", QTYPE.A, A("192.168.1.90"), rclass=CF),
    ]))

# 7. HomeKit accessory reachable over IPv6 only (AAAA records, no A).
hk = "Eve Energy 1A2B"
packets["homekit"] = ("fe80::2a0:c9ff:fe12:3456", response(
    [rr("_hap._tcp.local", QTYPE.PTR, PTR(lab(f"{hk}._hap._tcp.local")), ttl=4500)],
    [
        rr(f"{hk}._hap._tcp.local", QTYPE.SRV, SRV(0, 0, 80, lab("Eve-Energy-1A2B.local")), rclass=CF),
        rr(f"{hk}._hap._tcp.local", QTYPE.TXT, txt("c#=3", "ff=1", "id=AA:BB:CC:DD:EE:FF", "md=Eve Energy 20EBO8301", "pv=1.1", "s#=1", "sf=0", "ci=7", "sh=q2v4Zg=="), rclass=CF, ttl=4500),
        rr("Eve-Energy-1A2B.local", QTYPE.AAAA, AAAA("fe80::2a0:c9ff:fe12:3456"), rclass=CF),
        rr("Eve-Energy-1A2B.local", QTYPE.AAAA, AAAA("fd00:0:0:0:2a0:c9ff:fe12:3456"), rclass=CF),
    ]))

# 8. A Mac: companion-link + SMB (SRV) and _device-info (TXT only, no SRV); non-ASCII instance name.
mac = "Jane’s MacBook Pro"
packets["mac"] = ("192.168.1.100", response(
    [
        rr("_companion-link._tcp.local", QTYPE.PTR, PTR(lab(f"{mac}._companion-link._tcp.local")), ttl=4500),
        rr("_smb._tcp.local", QTYPE.PTR, PTR(lab(f"{mac}._smb._tcp.local")), ttl=4500),
        rr(f"{mac}._device-info._tcp.local", QTYPE.TXT, txt("model=MacBookPro18,3", "osxvers=23", "ecolor=157,157,160"), ttl=4500),
    ],
    [
        rr(f"{mac}._companion-link._tcp.local", QTYPE.SRV, SRV(0, 0, 54321, lab("Janes-MacBook-Pro.local")), rclass=CF),
        rr(f"{mac}._companion-link._tcp.local", QTYPE.TXT, txt("rpMac=1", "rpHN=0f1e2d3c4b5a", "rpFl=0x20000", "rpVr=540.1"), rclass=CF, ttl=4500),
        rr(f"{mac}._smb._tcp.local", QTYPE.SRV, SRV(0, 0, 445, lab("Janes-MacBook-Pro.local")), rclass=CF),
        rr(f"{mac}._smb._tcp.local", QTYPE.TXT, txt(b""), rclass=CF, ttl=4500),
        rr("Janes-MacBook-Pro.local", QTYPE.A, A("192.168.1.100"), rclass=CF),
    ]))

# 9. A query (QU question, known-answer PTR in the answer section): decoded, but never turned into a device.
q = DNSRecord(DNSHeader(id=0, qr=0, rd=0), q=DNSQuestion(lab("_googlecast._tcp.local"), QTYPE.PTR, 0x8001),
              rr=[rr("_googlecast._tcp.local", QTYPE.PTR, PTR(lab("Kitchen-speaker-0f0e._googlecast._tcp.local")), ttl=3000)])
packets["query_known_answer"] = ("192.168.1.20", q)

# 10. Goodbye (TTL 0) for the Chromecast instance.
packets["goodbye"] = ("192.168.1.50", response([rr("_googlecast._tcp.local", QTYPE.PTR, PTR(lab(f"{cc}._googlecast._tcp.local")), ttl=0)]))

# 11. TXT edge cases, a dotted instance label, an NSEC (kept raw) and an unknown type (HINFO, kept raw), non-zero id.
# NSEC rdata: next domain name (uncompressed) + type bitmap window 0, 5 bytes: TXT (16) and SRV (33).
nsec_raw = b"\x04Edge\x05_http\x04_tcp\x05local\x00" + bytes([0, 5, 0, 0, 0x80, 0, 0x40])
hinfo_raw = b"\x05ARM64\x05Linux"
edge = DNSRecord(DNSHeader(id=0x2a2a, qr=1, aa=1, rd=0), rr=[
    rr(["My.Printer", "_http", "_tcp", "local"], QTYPE.TXT, txt("Key=Value", "key=dup", "flag", "empty=", "=novalue", b"bin=\xff\xfe\x00\x01", b"", "UPPER=Case"), ttl=4500),
    rr("_http._tcp.local", QTYPE.PTR, PTR(lab(["My.Printer", "_http", "_tcp", "local"])), ttl=4500),
], ar=[
    rr("Edge._http._tcp.local", 47, RD(nsec_raw), rclass=CF),
    rr("Edge._http._tcp.local", 13, RD(hinfo_raw)),
])
packets["edge"] = ("192.168.1.110", edge)
raw_rdata = {"edge": {("ar", 0): nsec_raw, ("ar", 1): hinfo_raw}}

fixtures = []
for name, (src, rec) in packets.items():
    b = rec.pack()
    fixtures.append({"name": name, "from": src, "hex": b.hex(), "dnslib": view(b, raw_rdata.get(name))})

# Malformed packets: OmniForge must throw DnsDecodeError for each; dnslib's verdict is recorded alongside.
hdr = lambda qd=0, an=0: bytes([0, 0, 0x84, 0, 0, qd, 0, an, 0, 0, 0, 0])
long_name = b"".join(bytes([63]) + b"a" * 63 for _ in range(5)) + b"\x00"
malformed = {
    "pointer_self_loop": hdr(qd=1) + b"\xc0\x0c" + b"\x00\x0c\x00\x01",
    "pointer_two_cycle": hdr(qd=1) + b"\xc0\x0e" + b"\xc0\x0c" + b"\x00\x0c\x00\x01",
    "pointer_out_of_bounds": hdr(qd=1) + b"\xc0\xff" + b"\x00\x0c\x00\x01",
    "truncated": bytes.fromhex(fixtures[0]["hex"])[: len(fixtures[0]["hex"]) // 2 * 6 // 10],
    "header_only_5_bytes": b"\x00\x00\x84\x00\x00",
    "label_type_0x40": hdr(qd=1) + b"\x41abc\x00" + b"\x00\x0c\x00\x01",
    "rdlength_past_end": hdr(an=1) + b"\x01a\x05local\x00" + b"\x00\x01\x00\x01\x00\x00\x00\x78\x00\xc8" + b"\xc0\xa8\x01\x01",
    "a_record_3_bytes": hdr(an=1) + b"\x01a\x05local\x00" + b"\x00\x01\x00\x01\x00\x00\x00\x78\x00\x03" + b"\xc0\xa8\x01",
    "name_over_255_bytes": hdr(qd=1) + long_name + b"\x00\x0c\x00\x01",
    "txt_string_past_rdata": hdr(an=1) + b"\x01a\x05local\x00" + b"\x00\x10\x00\x01\x00\x00\x00\x78\x00\x03" + b"\x05ab" + b"cdef",
    "answer_count_too_high": hdr(an=3) + b"\x01a\x05local\x00" + b"\x00\x01\x00\x01\x00\x00\x00\x78\x00\x04" + b"\xc0\xa8\x01\x01",
}
bad = []
for name, b in malformed.items():
    try:
        DNSRecord.parse(b)
        verdict, err = "accepted", None
    except Exception as e:  # dnslib raises DNSError / BufferError
        verdict, err = "rejected", f"{type(e).__name__}: {e}"
    bad.append({"name": name, "hex": b.hex(), "dnslib": verdict, "dnslib_error": err})

# Queries produced by OmniForge's encoder, decoded by dnslib.
queries = []
qpath = os.path.join(out_dir, "queries.json")
for qc in json.load(open(qpath, encoding="utf-8")):
    p = DNSRecord.parse(bytes.fromhex(qc["hex"]))
    seen = [{"name": present(x.qname), "type": x.qtype, "class": x.qclass & 0x7FFF, "unicastResponse": bool(x.qclass & 0x8000)} for x in p.questions]
    for want, got in zip(qc["questions"], seen):  # the encoder said what it meant to send; dnslib must agree
        assert want["name"].rstrip(".") == got["name"], (want, got)
        assert want["type"] == got["type"] and bool(want.get("unicastResponse")) == got["unicastResponse"] and got["class"] == 1, (want, got)
    assert p.header.id == qc["id"] and not p.header.qr and p.header.a == 0 and p.header.auth == 0 and p.header.ar == 0
    queries.append({"label": qc["label"], "id": qc["id"], "hex": qc["hex"], "dnslib": {"id": p.header.id, "qr": bool(p.header.qr), "rd": bool(p.header.rd), "questions": seen}})

doc = {
    "generator": "scripts/devices/mdns_fixture.py",
    "dnslib": dnslib.version,
    "name_convention": "UTF-8 labels, '.' and '\\\\' escaped with a backslash, joined with '.', no trailing dot",
    "packets": fixtures,
    "malformed": bad,
    "queries": queries,
}
with open(os.path.join(out_dir, "expected.json"), "w", encoding="utf-8") as fh:
    json.dump(doc, fh, indent=1, ensure_ascii=False)
    fh.write("\n")
print(f"{len(fixtures)} packets, {len(bad)} malformed, {len(queries)} queries → {out_dir}/expected.json")
for b in bad:
    print(f"  {b['name']}: dnslib {b['dnslib']}" + (f" ({b['dnslib_error']})" if b["dnslib_error"] else ""))
