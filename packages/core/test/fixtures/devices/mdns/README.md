# mDNS / DNS-SD fixtures

Used by `packages/core/test/devices-netdisco.test.ts`. Both JSON files are generated:

```
node --experimental-strip-types --no-warnings scripts/devices/dump_queries.ts > packages/core/test/fixtures/devices/mdns/queries.json
python3 -I scripts/devices/mdns_fixture.py packages/core/test/fixtures/devices/mdns
```

* `queries.json`: the bytes OmniForge's `encodeDnsQuery` / `mdnsBrowseQuery` produce for a fixed set of questions.
* `expected.json`, written by Python with dnslib 0.9.26 (an independent DNS implementation):
  * `packets`: realistic mDNS responses built with dnslib (which applies name compression itself) — Chromecast, Apple TV
    (AirPlay/RAOP/companion-link, A + AAAA), IPP printer + eSCL scanner, Sonos + Spotify Connect, Sony Android TV
    (Cast + Android TV Remote on two host names), Android wireless debugging, an IPv6-only HomeKit accessory, a Mac
    (`_device-info` TXT-only), a query with a known answer, a TTL-0 goodbye, and TXT/NSEC/unknown-type edge cases —
    each with hex and dnslib's own decoded view (header, questions, records, rdata, TXT pairs).
  * `malformed`: hand-crafted bad packets (pointer self-loop, two-pointer cycle, out-of-range pointer, truncation,
    reserved label type, rdlength past the end, short A record, name over 255 bytes, TXT string past its rdata, counts
    larger than the packet) with dnslib's verdict. OmniForge must reject all of them; dnslib accepts two
    (`rdlength_past_end` — its A parser ignores rdlength — and `name_over_255_bytes`, which it does not limit).
  * `queries`: dnslib's decoding of `queries.json` (names, types, QU bits); the script asserts it matches what the
    encoder was asked to send.

Names use one presentation form on both sides: labels decoded as UTF-8, `.` and `\` inside a label escaped with a
backslash, labels joined with `.`, no trailing dot. All content is original to this repository (no third-party captures).
