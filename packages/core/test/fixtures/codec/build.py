#!/usr/bin/env python3
"""Rebuilds xz.json with Python's lzma module (liblzma) and the xz program: small files of every kind the decoder must read, as base64.
The texts are made by a rule, so codec.test.ts makes them again by itself instead of trusting a copy."""
import base64, io, json, lzma as L, os, subprocess, tarfile
text = "".join(f"{i} {i * i % 97} {'abcdefghij'[i % 10] * (i % 7)}\n" for i in range(200)).encode()
def noise(n):
    out, s = bytearray(), 1
    for _ in range(n):
        s = s * 16807 % 2147483647
        out.append(s >> 8 & 255)
    return bytes(out)
lz2 = lambda **o: [{"id": L.FILTER_LZMA2, "preset": 6, **o}]
def tar(files):
    b = io.BytesIO()
    with tarfile.open(fileobj=b, mode="w", format=tarfile.USTAR_FORMAT) as t:
        for name, data in files:
            i = tarfile.TarInfo(name); i.size = len(data); t.addfile(i, io.BytesIO(data))
    return b.getvalue()
plain = L.compress(text, format=L.FORMAT_XZ, check=L.CHECK_NONE)
# a .lzma file of known size without an end marker, as the LZMA SDK writes it: the body of an .xz chunk has that form
chunk = plain[24:]; packed = (chunk[3] << 8 | chunk[4]) + 1; assert chunk[0] == 0xE0
sdk = chunk[5:6] + (1 << 23).to_bytes(4, "little") + len(text).to_bytes(8, "little") + chunk[6:6 + packed]; assert L.decompress(sdk) == text
alone = L.compress(text, format=L.FORMAT_ALONE); both = alone[:5] + len(text).to_bytes(8, "little") + alone[13:]; assert L.decompress(both) == text
files = {
    "empty.xz": L.compress(b""), "crc64.xz": L.compress(text), "crc32.xz": L.compress(text, check=L.CHECK_CRC32), "sha256.xz": L.compress(text, check=L.CHECK_SHA256), "none.xz": plain,
    "settings.xz": L.compress(text, format=L.FORMAT_XZ, filters=lz2(lc=1, lp=3, pb=4)), "noise.xz": L.compress(noise(700)), "mixed.xz": L.compress(text + noise(300) + text + noise(300)),
    "streams.xz": L.compress(text[:1000]) + bytes(8) + L.compress(b"") + L.compress(text[1000:], check=L.CHECK_CRC32) + bytes(4),
    "blocks.xz": subprocess.run(["xz", "-T2", "--block-size=1000", "-c"], input=text, capture_output=True, check=True).stdout,
    "x86.xz": L.compress(text, format=L.FORMAT_XZ, filters=[{"id": L.FILTER_X86}, *lz2()]), "zeros.xz": L.compress(bytes(17_000_000)),
    "marker.lzma": alone, "size.lzma": sdk, "both.lzma": both,
    "tar.xz": L.compress(tar([("app-1/readme.txt", b"hello\n"), ("app-1/src/a.js", b"let a = 1;\n"), ("../evil", b"x")])),
}
with open(os.path.join(os.path.dirname(os.path.abspath(__file__)), "xz.json"), "w") as f:
    json.dump({k: base64.b64encode(v).decode() for k, v in files.items()}, f, indent=1); f.write("\n")
