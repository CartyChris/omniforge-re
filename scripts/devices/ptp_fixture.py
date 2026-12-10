#!/usr/bin/env python3
"""Independent PTP (PIMA 15740 / ISO 15740) fixture encoder for packages/core/src/hardware/devices/ptp.ts.

Run with the standard library only:

    python3 -I scripts/devices/ptp_fixture.py

It writes packages/core/test/fixtures/devices/ptp/expected.json. Nothing here imports or mirrors the TypeScript code:
the encoders below were written from the spec's dataset tables (ISO 15740:2013 section 5.5 DeviceInfo, 5.6.3
StorageInfo, USB Still Image Capture Device Definition rev 1.0 section 7 container layout), with the code values
cross-checked against libgphoto2's camlibs/ptp2/ptp.h (LGPL-2.1, read online, not copied into this repo).

Layout reminders (all little-endian):
  container  = u32 length (header + payload), u16 type (1 command, 2 data, 3 response, 4 event), u16 code,
               u32 transactionId, payload (command/response: 0..5 u32 params)
  PTP string = u8 numChars (including the terminating NUL, 0 = empty string), then numChars UCS-2LE code units
  PTP array  = u32 count, then count elements

The synthetic devices are plausible, not captured: model names and firmware strings follow what those makers'
devices report, serial numbers are made up. A real capture (Nexus 7, MTP) is included from go-mtpfs's test suite,
see the fixtures README for its source and licence; its expected values are produced by the decoder below.
"""

import json
import os
import struct

HERE = os.path.dirname(os.path.abspath(__file__))
OUT_DIR = os.path.normpath(os.path.join(HERE, "..", "..", "packages", "core", "test", "fixtures", "devices", "ptp"))

# ---- codes (ISO 15740 tables; MTP from the MTP 1.1 spec) ----------------------------------------------------------
OC_GetDeviceInfo = 0x1001
OC_OpenSession = 0x1002
OC_CloseSession = 0x1003
OC_GetStorageIDs = 0x1004
OC_GetStorageInfo = 0x1005
RC_OK = 0x2001
RC_DeviceBusy = 0x2019
RC_SessionAlreadyOpen = 0x201E
RC_OperationNotSupported = 0x2005
T_COMMAND, T_DATA, T_RESPONSE, T_EVENT = 1, 2, 3, 4


# ---- primitive encoders -------------------------------------------------------------------------------------------
def u16(v):
    return struct.pack("<H", v)


def u32(v):
    return struct.pack("<I", v)


def u64(v):
    return struct.pack("<Q", v)


def ptp_string(s):
    if s == "":
        return b"\x00"
    units = s.encode("utf-16-le") + b"\x00\x00"
    n = len(units) // 2
    assert n <= 255, "PTP strings hold at most 255 code units including the NUL"
    return bytes([n]) + units


def arr16(values):
    return u32(len(values)) + b"".join(u16(v) for v in values)


def arr32(values):
    return u32(len(values)) + b"".join(u32(v) for v in values)


def container(ctype, code, tid, payload=b""):
    return u32(12 + len(payload)) + u16(ctype) + u16(code) + u32(tid) + payload


def command(code, tid, params=()):
    return container(T_COMMAND, code, tid, b"".join(u32(p) for p in params))


def response(code, tid, params=()):
    return container(T_RESPONSE, code, tid, b"".join(u32(p) for p in params))


def data(code, tid, payload):
    return container(T_DATA, code, tid, payload)


# ---- dataset encoders ---------------------------------------------------------------------------------------------
def encode_device_info(d):
    return (
        u16(d["standardVersion"])
        + u32(d["vendorExtensionId"])
        + u16(d["vendorExtensionVersion"])
        + ptp_string(d["vendorExtensionDesc"])
        + u16(d["functionalMode"])
        + arr16(d["operationsSupported"])
        + arr16(d["eventsSupported"])
        + arr16(d["devicePropertiesSupported"])
        + arr16(d["captureFormats"])
        + arr16(d["imageFormats"])
        + ptp_string(d["manufacturer"])
        + ptp_string(d["model"])
        + ptp_string(d["deviceVersion"])
        + ptp_string(d["serialNumber"])
    )


def encode_storage_info(s):
    return (
        u16(s["storageType"])
        + u16(s["filesystemType"])
        + u16(s["accessCapability"])
        + u64(s["maxCapacity"])
        + u64(s["freeSpaceInBytes"])
        + u32(s["freeSpaceInImages"])
        + ptp_string(s["storageDescription"])
        + ptp_string(s["volumeLabel"])
    )


# ---- an independent decoder, used only for the real captured dump ------------------------------------------------
class Reader:
    def __init__(self, b):
        self.b, self.o = b, 0

    def take(self, n):
        assert self.o + n <= len(self.b), "read past end"
        v = self.b[self.o:self.o + n]
        self.o += n
        return v

    def u16(self):
        return struct.unpack("<H", self.take(2))[0]

    def u32(self):
        return struct.unpack("<I", self.take(4))[0]

    def string(self):
        n = self.take(1)[0]
        if n == 0:
            return ""
        s = self.take(2 * n).decode("utf-16-le")
        return s.split("\x00", 1)[0]

    def arr16(self):
        n = self.u32()
        return [self.u16() for _ in range(n)]


def decode_device_info(b):
    r = Reader(b)
    d = {}
    d["standardVersion"] = r.u16()
    d["vendorExtensionId"] = r.u32()
    d["vendorExtensionVersion"] = r.u16()
    d["vendorExtensionDesc"] = r.string()
    d["functionalMode"] = r.u16()
    for k in ("operationsSupported", "eventsSupported", "devicePropertiesSupported", "captureFormats", "imageFormats"):
        d[k] = r.arr16()
    for k in ("manufacturer", "model", "deviceVersion", "serialNumber"):
        d[k] = r.string()
    assert r.o == len(b), "trailing bytes after DeviceInfo"
    return d


# ---- realistic synthetic devices ----------------------------------------------------------------------------------
BASE_OPS = [0x1001, 0x1002, 0x1003, 0x1004, 0x1005, 0x1006, 0x1007, 0x1008, 0x1009, 0x100A, 0x100B, 0x100C, 0x100D,
            0x1014, 0x1015, 0x1016, 0x101B]
MTP_OPS = BASE_OPS + [0x9801, 0x9802, 0x9803, 0x9804, 0x9805, 0x9810, 0x9811]
BASE_EVENTS = [0x4002, 0x4003, 0x4004, 0x4005, 0x4006, 0x4008, 0x400C]
JPEG, TIFF, ASSOC, UNDEF, MP4, MOV = 0x3801, 0x380D, 0x3001, 0x3000, 0xB982, 0x300D

GB = 1000 ** 3

DEVICES = [
    {
        "name": "canon-eos-dslr",
        "usb": {"vendorId": 0x04A9, "productId": 0x3294},
        "expectedKind": "camera",
        "info": {
            "standardVersion": 100, "vendorExtensionId": 0x0B, "vendorExtensionVersion": 100,
            "vendorExtensionDesc": "", "functionalMode": 0,
            "operationsSupported": BASE_OPS + [0x9101, 0x9102, 0x9103, 0x9104, 0x9105, 0x9110, 0x9114, 0x9115,
                                               0x9116, 0x9117, 0x911B, 0x911C, 0x9127, 0x912C, 0x9153, 0x9154],
            "eventsSupported": BASE_EVENTS + [0xC181, 0xC182],
            "devicePropertiesSupported": [0x5001, 0xD402, 0xD406, 0xD407],
            "captureFormats": [JPEG, 0xB103, 0xB108],
            "imageFormats": [ASSOC, JPEG, TIFF, 0xB103, 0xB108, MOV, UNDEF],
            "manufacturer": "Canon Inc.", "model": "Canon EOS 5D Mark IV", "deviceVersion": "3-1.6.0",
            "serialNumber": "6c3b2a9f0e1d4c5b8a7f6e5d4c3b2a19",
        },
        # second card slot empty: StorageID with low 16 bits 0 means "logical store not available"
        "storageIds": [0x00010001, 0x00020000],
        "storages": {
            0x00010001: {"storageType": 4, "filesystemType": 3, "accessCapability": 0, "maxCapacity": 63_864_569_856,
                         "freeSpaceInBytes": 51_200_000_000, "freeSpaceInImages": 1712,
                         "storageDescription": "CF", "volumeLabel": "EOS_DIGITAL"},
        },
        "behaviour": [],
    },
    {
        "name": "nikon-dslr",
        "usb": {"vendorId": 0x04B0, "productId": 0x0441},
        "expectedKind": "camera",
        "info": {
            "standardVersion": 100, "vendorExtensionId": 0x0A, "vendorExtensionVersion": 100,
            "vendorExtensionDesc": "", "functionalMode": 0,
            "operationsSupported": BASE_OPS + [0x90C0, 0x90C1, 0x90C2, 0x90C3, 0x90C4, 0x90C7, 0x90C8, 0x90CA,
                                               0x9201, 0x9202, 0x9203, 0x9204],
            "eventsSupported": BASE_EVENTS + [0xC101, 0xC102],
            "devicePropertiesSupported": [0x5001, 0x5003, 0x5004, 0x5005, 0x5007, 0x500A, 0x500D, 0x500E,
                                          0x500F, 0x5010, 0xD016, 0xD100],
            "captureFormats": [JPEG],
            "imageFormats": [ASSOC, JPEG, 0x3800, MOV, UNDEF],
            "manufacturer": "Nikon Corporation", "model": "D850", "deviceVersion": "V1.20",
            "serialNumber": "000006012345",
        },
        "storageIds": [0x00010001],
        "storages": {
            0x00010001: {"storageType": 4, "filesystemType": 3, "accessCapability": 0, "maxCapacity": 127_865_454_592,
                         "freeSpaceInBytes": 98_304_000_000, "freeSpaceInImages": 2104,
                         "storageDescription": "", "volumeLabel": "NIKON D850"},
        },
        "behaviour": ["busy-once"],  # first OpenSession answers DeviceBusy, the retry succeeds
    },
    {
        "name": "sony-alpha",
        "usb": {"vendorId": 0x054C, "productId": 0x0C33},
        "expectedKind": "camera",
        "info": {
            "standardVersion": 100, "vendorExtensionId": 0x11, "vendorExtensionVersion": 200,
            "vendorExtensionDesc": "Sony PTP Extensions", "functionalMode": 0,
            "operationsSupported": BASE_OPS + [0x9201, 0x9202, 0x9205, 0x9207, 0x9209],
            "eventsSupported": BASE_EVENTS + [0xC201, 0xC203],
            "devicePropertiesSupported": [0x5001, 0x5007, 0x500A, 0x500D, 0xD200, 0xD201],
            "captureFormats": [JPEG, 0xB101],
            "imageFormats": [ASSOC, JPEG, 0xB101, MP4, UNDEF],
            "manufacturer": "Sony Corporation", "model": "ILCE-7M3", "deviceVersion": "4.01",
            "serialNumber": "00000000000000003282933003845623",
        },
        "storageIds": [0x00010001],
        "storages": {
            0x00010001: {"storageType": 4, "filesystemType": 3, "accessCapability": 0, "maxCapacity": 63_831_015_424,
                         "freeSpaceInBytes": 40_123_456_512, "freeSpaceInImages": 0xFFFFFFFF,
                         "storageDescription": "Memory Card 1", "volumeLabel": ""},
        },
        "behaviour": ["already-open"],  # OpenSession answers SessionAlreadyOpen (a stale session from a previous run)
    },
    {
        "name": "android-phone-mtp",
        "usb": {"vendorId": 0x18D1, "productId": 0x4EE1},
        "expectedKind": "phone",
        "info": {
            "standardVersion": 100, "vendorExtensionId": 6, "vendorExtensionVersion": 100,
            "vendorExtensionDesc": "microsoft.com: 1.0; android.com: 1.0;", "functionalMode": 0,
            "operationsSupported": MTP_OPS + [0x95C1, 0x95C2, 0x95C3, 0x95C4, 0x95C5],
            "eventsSupported": [0x4002, 0x4003, 0x4004, 0x4005, 0x4006, 0xC801],
            "devicePropertiesSupported": [0xD401, 0xD402, 0x5003, 0x5001],
            "captureFormats": [],
            "imageFormats": [ASSOC, 0x3004, 0x3008, 0x3009, 0x300B, JPEG, 0x3807, 0x3808, 0x380B, 0xB982, 0xB984,
                             UNDEF],
            "manufacturer": "Google", "model": "Pixel 7", "deviceVersion": "1.0",
            "serialNumber": "28311FDH2001KX",
        },
        "storageIds": [0x00010001],
        "storages": {
            0x00010001: {"storageType": 3, "filesystemType": 2, "accessCapability": 0, "maxCapacity": 118_031_220_736,
                         "freeSpaceInBytes": 71_513_632_768, "freeSpaceInImages": 0x40000000,
                         "storageDescription": "Internal shared storage", "volumeLabel": ""},
        },
        "behaviour": [],
    },
    {
        "name": "iphone-ptp",
        "usb": {"vendorId": 0x05AC, "productId": 0x12A8},
        "expectedKind": "phone",
        "info": {
            "standardVersion": 100, "vendorExtensionId": 0, "vendorExtensionVersion": 0,
            "vendorExtensionDesc": "", "functionalMode": 0,
            "operationsSupported": [0x1001, 0x1002, 0x1003, 0x1004, 0x1005, 0x1006, 0x1007, 0x1008, 0x1009, 0x100A,
                                    0x100B, 0x101B, 0x9001, 0x9002],
            "eventsSupported": [0x4002, 0x4003, 0x4004, 0x4005],
            "devicePropertiesSupported": [0x5001],
            "captureFormats": [],
            "imageFormats": [ASSOC, JPEG, 0x3000, 0x300D, 0xB982, 0x3811],
            "manufacturer": "Apple Inc.", "model": "iPhone", "deviceVersion": "17.5.1",
            "serialNumber": "00008110001A2B3C0E8B801E",
        },
        "storageIds": [0x00010001],
        "storages": {
            0x00010001: {"storageType": 3, "filesystemType": 3, "accessCapability": 2, "maxCapacity": 255_869_184_000,
                         "freeSpaceInBytes": 98_765_000_704, "freeSpaceInImages": 0,
                         "storageDescription": "", "volumeLabel": ""},
        },
        "behaviour": [],
    },
    {
        "name": "gopro-mtp",
        "usb": {"vendorId": 0x2672, "productId": 0x0059},
        "expectedKind": "camera",
        "info": {
            "standardVersion": 100, "vendorExtensionId": 6, "vendorExtensionVersion": 100,
            "vendorExtensionDesc": "microsoft.com: 1.0;", "functionalMode": 0,
            "operationsSupported": MTP_OPS,
            "eventsSupported": [0x4002, 0x4003, 0x4004, 0x4005],
            "devicePropertiesSupported": [0xD401, 0xD402, 0x5001],
            "captureFormats": [],
            "imageFormats": [ASSOC, JPEG, MP4, UNDEF],
            "manufacturer": "GoPro", "model": "HERO11 Black", "deviceVersion": "H22.01.02.10.00",
            "serialNumber": "C3471325054321",
        },
        "storageIds": [0x00010001],
        "storages": {
            0x00010001: {"storageType": 4, "filesystemType": 2, "accessCapability": 0, "maxCapacity": 127_831_113_728,
                         "freeSpaceInBytes": 127_000_000_000, "freeSpaceInImages": 0xFFFFFFFF,
                         "storageDescription": "External SD memory card", "volumeLabel": ""},
        },
        "behaviour": ["storageinfo-unsupported"],  # GetStorageInfo answers OperationNotSupported
    },
]

# A real DeviceInfo dataset (Nexus 7 in MTP mode), copied verbatim from go-mtpfs mtp/encoding_test.go (BSD-3-Clause,
# Copyright (c) 2012 Google Inc.). Source: https://github.com/hanwen/go-mtpfs/blob/master/mtp/encoding_test.go
REAL_NEXUS7_HEX = """6400 0600
0000 6400 266d 0069 0063 0072 006f 0073
006f 0066 0074 002e 0063 006f 006d 003a
0020 0031 002e 0030 003b 0020 0061 006e
0064 0072 006f 0069 0064 002e 0063 006f
006d 003a 0020 0031 002e 0030 003b 0000
0000 001e 0000 0001 1002 1003 1004 1005
1006 1007 1008 1009 100a 100b 100c 100d
1014 1015 1016 1017 101b 1001 9802 9803
9804 9805 9810 9811 98c1 95c2 95c3 95c4
95c5 9504 0000 0002 4003 4004 4005 4003
0000 0001 d402 d403 5000 0000 001a 0000
0000 3001 3004 3005 3008 3009 300b 3001
3802 3804 3807 3808 380b 380d 3801 b902
b903 b982 b983 b984 b905 ba10 ba11 ba14
ba82 ba06 b905 6100 7300 7500 7300 0000
084e 0065 0078 0075 0073 0020 0037 0000
0004 3100 2e00 3000 0000 1130 0031 0035
0064 0032 0035 0036 0038 0035 0038 0034
0038 0030 0032 0031 0062 0000 00"""


def session_script(dev):
    """The exact host commands the TS session runner must send, and the device's answers (one USB transfer each)."""
    steps = []
    info = encode_device_info(dev["info"])
    steps.append({"host": command(OC_GetDeviceInfo, 0),
                  "device": [data(OC_GetDeviceInfo, 0, info), response(RC_OK, 0)]})
    if "busy-once" in dev["behaviour"]:
        steps.append({"host": command(OC_OpenSession, 0, [1]), "device": [response(RC_DeviceBusy, 0)]})
    open_rc = RC_SessionAlreadyOpen if "already-open" in dev["behaviour"] else RC_OK
    steps.append({"host": command(OC_OpenSession, 0, [1]), "device": [response(open_rc, 0)]})
    tid = 1
    ids = dev["storageIds"]
    steps.append({"host": command(OC_GetStorageIDs, tid),
                  "device": [data(OC_GetStorageIDs, tid, arr32(ids)), response(RC_OK, tid)]})
    tid += 1
    for sid in ids:
        if sid & 0xFFFF == 0:
            continue  # unavailable store: the runner must not ask about it
        if "storageinfo-unsupported" in dev["behaviour"]:
            steps.append({"host": command(OC_GetStorageInfo, tid, [sid]),
                          "device": [response(RC_OperationNotSupported, tid)]})
        else:
            steps.append({"host": command(OC_GetStorageInfo, tid, [sid]),
                          "device": [data(OC_GetStorageInfo, tid, encode_storage_info(dev["storages"][sid])),
                                     response(RC_OK, tid)]})
        tid += 1
    steps.append({"host": command(OC_CloseSession, tid), "device": [response(RC_OK, tid)]})
    return [{"host": s["host"].hex(), "device": [d.hex() for d in s["device"]]} for s in steps]


def main():
    os.makedirs(OUT_DIR, exist_ok=True)
    devices = []
    for dev in DEVICES:
        storages = []
        for sid in dev["storageIds"]:
            s = dev["storages"].get(sid)
            storages.append({"id": sid, "available": sid & 0xFFFF != 0,
                             "infoHex": encode_storage_info(s).hex() if s else None, "info": s})
        devices.append({
            "name": dev["name"], "usb": dev["usb"], "expectedKind": dev["expectedKind"],
            "behaviour": dev["behaviour"],
            "deviceInfoHex": encode_device_info(dev["info"]).hex(), "deviceInfo": dev["info"],
            "storageIdsHex": arr32(dev["storageIds"]).hex(), "storageIds": dev["storageIds"],
            "storages": storages, "session": session_script(dev),
        })

    real_bytes = bytes.fromhex("".join(REAL_NEXUS7_HEX.split()))
    real = [{
        "name": "nexus7-mtp-go-mtpfs",
        "source": "https://github.com/hanwen/go-mtpfs/blob/master/mtp/encoding_test.go (deviceInfoStr)",
        "license": "BSD-3-Clause, Copyright (c) 2012 Google Inc.",
        "deviceInfoHex": real_bytes.hex(),
        "deviceInfo": decode_device_info(real_bytes),
        "expectedKind": "tablet",
    }]

    # Plain container encodings, including the corner cases of the params list.
    containers = [
        {"code": OC_GetDeviceInfo, "tid": 0, "params": [], "hex": command(OC_GetDeviceInfo, 0).hex()},
        {"code": OC_OpenSession, "tid": 0, "params": [1], "hex": command(OC_OpenSession, 0, [1]).hex()},
        {"code": OC_GetStorageInfo, "tid": 7, "params": [0x00010001],
         "hex": command(OC_GetStorageInfo, 7, [0x00010001]).hex()},
        {"code": 0x1015, "tid": 0xFFFFFFFE, "params": [0x5001],
         "hex": command(0x1015, 0xFFFFFFFE, [0x5001]).hex()},
        {"code": 0x9999, "tid": 3, "params": [1, 2, 3, 4, 0xFFFFFFFF],
         "hex": command(0x9999, 3, [1, 2, 3, 4, 0xFFFFFFFF]).hex()},
    ]
    responses = [
        {"type": 3, "code": RC_OK, "tid": 5, "params": [], "hex": response(RC_OK, 5).hex()},
        {"type": 3, "code": RC_OK, "tid": 9, "params": [0x00010001, 42], "hex": response(RC_OK, 9, [0x00010001, 42]).hex()},
        {"type": 4, "code": 0x4002, "tid": 0xFFFFFFFF, "params": [0x1234],
         "hex": container(T_EVENT, 0x4002, 0xFFFFFFFF, u32(0x1234)).hex()},
    ]

    out = {
        "generator": "scripts/devices/ptp_fixture.py (python3 -I, standard library struct only)",
        "spec": "ISO 15740 / PIMA 15740 PTP over USB (Still Image Capture Device bulk containers); MTP 1.1 for vendor extension 6",
        "devices": devices, "real": real, "commands": containers, "responses": responses,
    }
    path = os.path.join(OUT_DIR, "expected.json")
    with open(path, "w") as f:
        json.dump(out, f, indent=1)
        f.write("\n")
    print("wrote", path, "devices:", len(devices), "real:", len(real))


if __name__ == "__main__":
    main()
