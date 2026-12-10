# EDID fixtures

Used by `packages/core/test/devices-edid.test.ts`. `expected.json` holds what **edid-decode** printed for each `.bin`. It is the
independent reference that `parseEdid` is compared with field by field. Regenerate it with:

```sh
python3 -I scripts/devices/edid_fixture.py import <linuxhw-EDID checkout>   # rewrite the .bin files, then expected.json
python3 -I scripts/devices/edid_fixture.py expected                        # expected.json only
```

## Real EDIDs: linuxhw/EDID, CC BY 4.0

Source: <https://github.com/linuxhw/EDID> at commit `9c0c1bffc9c0f1cb2044115149a5ecb1652803f8` (8 Jan 2026), licensed under
**Creative Commons Attribution 4.0 International (CC BY 4.0)**. The EDIDs come from the probes that Linux users uploaded to
<https://linux-hardware.org> (linuxhw / hw-probe contributors).

Change made to them: each file is the hex dump from the repository's decoded-EDID text, cut to 128 × (1 + extension count) bytes,
because hw-probe often captured the 256-byte EDID twice. The bytes are otherwise unchanged. Serial numbers are still present, as
they are in the published dumps.

| Fixture | linuxhw path (`Digital/…`) | What it covers |
|---|---|---|
| tv-samsung-sam0000-2d56a8334aa9 | Samsung/SAM0000/2D56A8334AA9 | Samsung TV ("SAM-TV") |
| tv-samsung-sam7202-149778e1824c | Samsung/SAM7202/149778E1824C | Samsung 4K TV (QBQ90), HDMI Forum VSDB, HF-EEODB |
| tv-lg-gsm0001-1e5a343a6beb | Goldstar/GSM0001/1E5A343A6BEB | LG 4K TV 2023, HDMI Forum VSDB, HDR |
| tv-lg-gsm0001-ab0167a373db | Goldstar/GSM0001/AB0167A373DB | LG TV 2006, EDID 1.3 |
| tv-lg-gsm0000-70241fb501f8 | Goldstar/GSM0000/70241FB501F8 | LG TV 2003, EDID 1.1, CTA-861 rev 1 (no HDMI VSDB) |
| tv-sony-sny0745-893d291cecd5 | Sony/SNY0745/893D291CECD5 | Sony 4K TV, HDR10/HLG, HDMI Forum VSDB |
| tv-sony-sny0406-8f6e66e1c454 | Sony/SNY0406/8F6E66E1C454 | Sony 4K TV |
| tv-tcl-tcl0000-0067660d05bd | TCL/TCL0000/0067660D05BD | TCL 4K TV (unregistered "TCL" PNP code) |
| tv-tcl-tcl0000-34d1873d31b8 | TCL/TCL0000/34D1873D31B8 | TCL 1080p TV |
| tv-hisense-his0000-5cf3dd033d64 | Hisense/HIS0000/5CF3DD033D64 | Hisense TV ("HIS") |
| tv-hisense-hse4000-5bf3a114e063 | Hisense/HSE4000/5BF3A114E063 | Hisense TV ("HSE") |
| tv-vizio-viz0201-822783d519d7 | Vizio/VIZ0201/822783D519D7 | Vizio 4K TV |
| tv-vizio-viz0000-923a90703515 | Vizio/VIZ0000/923A90703515 | Vizio 1080p TV |
| tv-philips-phl0000-8b067722982f | Philips/PHL0000/8B067722982F | Philips TV, year only (week 0) |
| tv-panasonic-meia296-763bf01409bc | Panasonic/MEIA296/763BF01409BC | Panasonic 4K TV |
| tv-xiaomi-xmd0030-a454b0258a8e | Xiaomi/XMD0030/A454B0258A8E | Xiaomi Mi TV (unregistered "XMD") |
| tv-toshiba-tsb0030-3d0e898630a5 | Toshiba/TSB0030/3D0E898630A5 | Toshiba 4K TV |
| monitor-samsung-sam0000-4e7a9f011e22 | Samsung/SAM0000/4E7A9F011E22 | Samsung C24F390 monitor, made by a TV maker |
| monitor-dell-del2005-2a70ec304dd5 | Dell/DEL2005/2A70EC304DD5 | Dell D1918H monitor, serial descriptor |
| monitor-benq-bnq772f-1087b940ec86 | BenQ/BNQ772F/1087B940EC86 | BenQ GW2490T monitor, native VIC |
| projector-benq-bnq0d04-7d9c15d0eaa9 | BenQ/BNQ0D04/7D9C15D0EAA9 | BenQ 4K projector, HDMI Forum VSDB |
| laptop-auo-auo0291-bbc30dacb4de | AU Optronics/AUO0291/BBC30DACB4DE | laptop panel, EDID 1.4, 6 bpc DisplayPort |
| laptop-lgd-lgd0555-0662cc232359 | LG Display/LGD0555/0662CC232359 | laptop panel, "Bare Limits" range descriptor |
| laptop-cmn-cmn1132-62ef473f9745 | Chimei Innolux/CMN1132/62EF473F9745 | laptop panel |
| laptop-apple-appa044-00e7f64d4b14 | Apple/APPA044/00E7F64D4B14 | MacBook panel, DisplayID extension |

## Crafted EDIDs (made by the script from tv-sony-sny0745 / tv-hisense-his0000)

| Fixture | Change |
|---|---|
| crafted-model-year | week 0xFF, year byte 34 → model year 2024; checksum fixed |
| crafted-interlaced-preferred | the 1920x1080i DTD from the Hisense CTA block copied over the first DTD; checksum fixed |
| crafted-bad-header | header byte 1 zeroed (edid-decode: no header) |
| crafted-bad-checksum | one name byte flipped, base checksum left as it was |
| crafted-bad-ext-checksum | one CTA byte flipped, extension checksum left as it was |
| crafted-truncated-128 | base block only, while it still declares one extension |
| crafted-truncated-200 | cut at 200 bytes (edid-decode refuses lengths that are not multiples of 128) |

## What the test labels itself

`kindHint` is not something edid-decode reports. The test expects `tv` for every `tv-*` fixture and `display` for the rest. Those
labels come from the linuxhw vendor/model and the product names.

## PNP manufacturer names

`edid.ts` names a manufacturer only when its code is in the PNP ID registry copy that hwdata ships (`/usr/share/hwdata/pnp.ids`,
checked when these files were written). Codes that TV brands use without being their registered owner (TCL, HIS, HSE, XMD) count
toward the TV heuristic, but they are never given a name.
