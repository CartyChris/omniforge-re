# UPnP / SSDP fixtures

Used by `packages/core/test/devices-netdisco.test.ts`. `expected.json` is generated, not hand-written:

```
python3 -I scripts/devices/upnp_fixture.py packages/core/test/fixtures/devices/upnp
```

It parses every `*.xml` here with Python's `xml.etree.ElementTree` (expat) and every message in `ssdp.json` with
`http.client.parse_headers`, independently of the TypeScript parser, and the test compares the two field by field.

## Sources and licences

| File | Source | Licence |
|---|---|---|
| `denon-avr-x1600h.xml` | Real device description captured from a Denon AVR-X1600H, copied verbatim from `tests/xml/AVR-X1600H_upnp.xml` in the `denonavr` 1.3.3 sdist on PyPI (github.com/ol-iver/denonavr). The capture already had serial and UDN replaced with `XXX`. | MIT. Copyright (c) 2016 Oliver Götz. The MIT notice applies to this file: "Permission is hereby granted, free of charge, to any person obtaining a copy of this software and associated documentation files (the "Software"), to deal in the Software without restriction, including without limitation the rights to use, copy, modify, merge, publish, distribute, sublicense, and/or sell copies of the Software, and to permit persons to whom the Software is furnished to do so, subject to the following conditions: The above copyright notice and this permission notice shall be included in all copies or substantial portions of the Software. THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND." |
| `async-upnp-client-dmr.xml`, `async-upnp-client-dms.xml`, `async-upnp-client-igd.xml` | Copied verbatim from `tests/fixtures/dlna/dmr/device.xml`, `tests/fixtures/dlna/dms/device.xml` and `tests/fixtures/igd/device.xml` of github.com/StevenLooman/async_upnp_client (branch `development`). These are that project's test devices (manufacturer "Steven"), structurally real UPnP descriptions but not captures of retail hardware. | Apache-2.0 (async_upnp_client `LICENSE.txt`). |
| `roku-ultra.xml`, `roku-tv.xml` | Written for OmniForge, modelled on the Roku ECP root description served at `http://<roku>:8060/` (device type `urn:roku-com:device:player:1-0`, `ecp` + DIAL services). Serials/UDNs are invented. | Original to this repository. |
| `samsung-tv-rcr.xml` | Written for OmniForge, modelled on the `RemoteControlReceiver` description Samsung Tizen TVs serve on port 7676 (`sec:` and `dlna:` prefixed vendor elements, `MultiScreenService`). Identifiers invented. | Original to this repository. |
| `lg-webos-tv.xml` | Written for OmniForge, modelled on LG webOS TVs' `Basic:1` description with the `webos-second-screen` service. Identifiers invented. | Original to this repository. |
| `chromecast-dial.xml` | Written for OmniForge, modelled on the Chromecast DIAL description at `:8008/ssdp/device-desc.xml` (`Eureka Dongle`, `URLBase`). | Original to this repository. |
| `sonos-one.xml` | Written for OmniForge, modelled on a Sonos `ZonePlayer:1` description (vendor `roomName`, embedded MediaServer/MediaRenderer). Trimmed. | Original to this repository. |
| `synology-dms.xml`, `hp-printer.xml` | Written for OmniForge (Synology DLNA media server, UPnP `Printer:1`). | Original to this repository. |
| `edge-prefixed-cdata.xml` | Written for OmniForge: every element in a prefixed namespace, CDATA, named and numeric entities, comments inside text, a processing instruction, duplicate service types and 5 levels of embedded devices (the 5th is beyond the depth limit). | Original to this repository. |
| `ssdp.json` | Written for OmniForge. `roku-ecp-response` follows the response example in Roku's External Control Protocol documentation; the others follow the shape of real Chromecast (DIAL), Samsung NOTIFY and MiniUPnPd answers. Includes an LF-only message and a duplicate `Location` header. | Original to this repository. |

Not found under a usable licence in the time available: real captures of Roku, Samsung, LG, Sonos and Chromecast
descriptions (GitHub's API was not reachable from the build environment, so repository test trees could not be listed).
