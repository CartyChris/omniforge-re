# OmniForge RE — Claude artifact

`index.html` is the single page published at https://claude.ai/artifact/941GrpnzFewmWMY3kcxkuV
(capabilities: `sample` with images, `downloads`, `desktop` with `full-access` in its manifest).

The Run tab loads self-hosted runtimes published next to the page under `rt/` (artifacts cannot reach other hosts).
They are not committed here (≈14 MB); fetch them from npm:

| Published path | Source |
| --- | --- |
| `rt/pyodide/{pyodide.mjs,pyodide.asm.mjs,pyodide.asm.wasm,pyodide-lock.json}` | `pyodide@314.0.8` (MPL-2.0) |
| `rt/pyodide/python_stdlib.zip.wasm` | `pyodide@314.0.8` `python_stdlib.zip`, bytes unchanged, renamed so the artifact host serves it |
| `rt/sql-wasm.js`, `rt/sql-wasm.wasm` | `sql.js` `dist/` (MIT) |
| `rt/sucrase.min.js` | `sucrase` browser bundle (MIT) |
| `rt/unkernel/<version>/unkernel.wasm` | `unkernel` (the exact version `apps/web` pins) `dist/unkernel.wasm`: the Linux kernel + BusyBox base system, GPL-2.0. The Computer tab loads the SDK module from cdn.jsdelivr.net (scripts may come from there) and this file from next to the page (an artifact can't fetch from other hosts). |
| `rt/unkernel/<version>/{LICENSE-GPL-2.0.txt,LICENSE-MIT.txt,THIRD-PARTY.md}` | the same package's `LICENSE`, `LICENSE-MIT`, `THIRD-PARTY.md` |

Checked in the artifact viewer: Python (stdlib, `input()`), JavaScript, TypeScript and SQLite all run and print their output.

## Generated parts (`node scripts/build-artifact.mjs`, `--check` in CI)

These blocks of `index.html` are generated; edit their sources, not the page:

| Marker | Source |
| --- | --- |
| `/*OF-PALETTES-BEGIN*/` … `END` | The 10 theme-factory palettes, derived in OKLCH by `scripts/build-artifact.mjs`. The build fails if any text or background pair in light or dark mode is under 4.5:1. |
| `/*OF-DEVICES-BEGIN*/` … `END` | `devices-entry.ts`, which is `packages/core`'s device parsers plus `hostScan`, bundled by esbuild into `window.OFDev` (≈67 KB). |
| `<!--OF-IMPORTMAP-BEGIN-->` … `END` | three.js on cdn.jsdelivr.net at the exact version `apps/web` depends on. |
| `/*OF-BG3D-BEGIN*/` … `END` | The web app's background list, scrim maths, glass presets and their contrast floor (`window.OFBg`), and its 3D scene engine (`OFBg.engine()`). |
| `/*OF-COMPUTER-BEGIN*/` … `END` | The web app's Computer use recipes (`apps/web/src/lib/computer/recipes.ts`) as `window.OFComputer`, and the pinned unkernel version. |

## Devices tab

* **Installed as an app** (Claude desktop app → Install as app, then allow full access): runs read-only commands through `desktop.childProcess.exec`. On macOS these are `ioreg`, `system_profiler`, `adb`, `fastboot`, `idevice_id`/`ideviceinfo` and `gphoto2`. On Linux it reads `/sys` (USB, DRM EDID, video4linux) and runs `lsblk` and `bluetoothctl`. On Windows it runs `Get-PnpDevice` and `adb`. Each source shows its commands, and a missing tool shows its install command. Turn on "Watch for plug and unplug" to rescan every 8 s and log changes.
* **In the browser viewer**: feature detection for WebUSB, Serial, HID, Bluetooth, Gamepad, media devices and Screen details. The artifact frame blocks most of these, and the page says so when it does. Camera and microphone counts are shown without names, controllers and screens are listed, and a WebUSB chooser appears where the frame allows it.
* **Photos**: choose a memory card or DCIM folder and the cameras that took the photos are identified from EXIF (identity tags only, never location).

Checked locally with a stubbed `claude.use("desktop")` that replays recorded macOS tool output (26 devices, 9 sources). Also checked: axe on the tab, a markup-in-device-name probe, and contrast for all 11 palettes in light and dark. In the artifact viewer, the page starts, the Devices tab renders and three.js loads (`cdn.jsdelivr.net`). Not checked: a real installed-app scan on real hardware.

## Appearance

Under Appearance in the left column:

* **Mode**: System, Light or Dark.
* **Palette**: OmniForge plus the 10 theme-factory palettes.
* **Background**: Plain, Soft gradient, Grid, Aurora (CSS), Starfield (canvas) or 3D waves. 3D waves uses three.js r170 WebGL, loaded only when chosen. If WebGL is off, it falls back to Aurora and says so. Reduced motion keeps every background still.

All choices are remembered in this browser.
