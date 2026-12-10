# OmniForge RE 1.7: connected hardware, and more ways to theme the app

1.7 adds two things to all three versions of OmniForge (web app, Mac app, Claude artifact):

1. **Sensing what is plugged in**: USB and USB-C first, plus displays and TVs, phones, cameras, docks and network media
   devices.
2. **More appearance options**: the 10 theme-factory palettes, a custom accent and animated backgrounds, including 3D ones.

"Verified" below means the named test ran and passed on the merged build. **U** marks what could not be checked here.

## How sensing works

Nothing is sensed until the person allows it. Every method only **reads**: nothing is written to a device, nothing is
flashed, and no setting is changed. Every method turns what it saw into the same `SensedDevice` shape
(`packages/core/src/hardware/devices/types.ts`), and the same tested parsers do that in all three versions.

```mermaid
flowchart TD
    A([Person opens Devices / Hardware Lab]) --> B{Which version?}

    B -->|Web app in a browser| W1{Person clicks Allow<br/>for a method}
    W1 -->|WebUSB| W2[Choose a device in the browser picker] --> W3[Read descriptors<br/>classifyUsb: vendor table + interface classes]
    W3 --> W4{Camera speaking PTP?}
    W4 -->|yes| W5[Read-only PTP session:<br/>GetDeviceInfo, GetStorageIDs, GetStorageInfo only]
    W4 -->|Android with ADB| W6[ADB handshake with a browser-held key<br/>phone shows its own Allow prompt]
    W1 -->|Web Serial / WebHID / Bluetooth| W7[Browser picker, identify only]
    W1 -->|Cameras, screens, controllers| W8[mediaDevices labels, getScreenDetails, Gamepad API]
    W1 -->|Paired Mac app| P1

    B -->|Mac app| P1{Engine 'devices' scope granted?<br/>only the app's own UI can grant it}
    P1 -->|no| P0[403: Pair a browser and allow Connected hardware]
    P1 -->|yes| P2[Engine scan, each source in parallel]
    P2 --> P3[ioreg + system_profiler<br/>USB, displays, cameras, Bluetooth, Thunderbolt]
    P2 --> P4[adb / fastboot, idevice_id + ideviceinfo, gphoto2]
    P2 --> P5[Linux: /sys USB + DRM EDID + video4linux, lsblk]
    P2 --> P6[Network discovery on request:<br/>SSDP + UPnP description from the device's own private IP, mDNS]

    B -->|Claude artifact| C1{Installed as an app<br/>with full access?}
    C1 -->|no| C2[Offer Install / Open app<br/>browser checks + photo EXIF still work]
    C1 -->|yes| C3[hostScan through desktop.childProcess.exec<br/>macOS / Linux / Windows Get-PnpDevice]

    W3 & W5 & W6 & W7 & W8 & P3 & P4 & P5 & P6 & C3 --> M[Parse into SensedDevice<br/>tested parsers in packages/core]
    C2 --> E[Photos folder → EXIF make/model/lens<br/>never location]
    E --> M
    M --> N[Merge by id, group by kind<br/>phones, cameras, TVs, docks, storage…]
    N --> O{Missing tool?}
    O -->|yes| Q[Say so with the install command]
    O -->|no| R[Show devices; watch mode logs plug and unplug]
    Q --> R
```

## What was built

### Shared parsers (`packages/core/src/hardware/devices/`)

| Module | What it does | Checked against |
| --- | --- | --- |
| `usb.ts` | Classifies a USB device from its IDs and interfaces. A 234-vendor table plus usb.org class codes give the kind and modes (MTP, PTP, ADB, fastboot, UVC, DFU, Billboard alt-mode…). | 77 unit tests |
| `inventory.ts` | Parses OS reports into devices. macOS: `ioreg` and `system_profiler`, including macOS 26's `SPUSBHostDataType`. Linux: sysfs and `lsblk`. Windows: `Get-PnpDevice`. Also `adb`, `fastboot`, `idevice_id`, `gphoto2` and video4linux, then merges and diffs scans. | 22 unit tests on recorded and constructed fixtures |
| `ptp.ts` | A read-only PTP/MTP client. It sends only GetDeviceInfo, OpenSession, GetStorageIDs, GetStorageInfo and CloseSession. | A scripted Canon session, built with an independent encoder |
| `adb.ts` | The ADB handshake and `getprop` identity, using a key kept in the browser. | 18 unit tests, compared byte for byte with reference output from the `adb_shell` Python package |
| `edid.ts` | Decodes EDID, including CTA-861, HDMI and HDR blocks, and decides TV or monitor. | `edid-decode` on 25 real EDIDs plus crafted bad ones |
| `exif.ts` | Reads camera identity from JPEG, TIFF/raw and HEIC. Identity tags only, never GPS. | Pillow |
| `netdisco.ts` | SSDP/UPnP and mDNS, for TVs, Chromecasts and speakers on the network. | dnslib and Python's `xml.etree` |
| `hostscan.ts` | **New in this pass.** Runs read-only shell commands through an injected `exec` and feeds the parsers above. It is how the artifact scans when installed as an app. | 10 unit tests. They run the real Linux shell commands against a fixture `/sys` tree. Three mutations were each caught. |

### Web app

Hardware Lab → **Connected devices** lists each method with its own Allow button. Grants are remembered per method and can be
revoked. Unplug events are logged. The Integrations page pairs a browser with the Mac app, and each paired site gets a
**Connected hardware** checkbox.

- **Verified:** e2e `devices-hardware.spec.ts`, 3 tests × desktop and mobile:
  - *"browser methods: nothing until allowed; USB camera picked and identified over PTP; webcam and TV found; grants survive a
    reload; unplug is logged; revoke forgets"*. This test also asserts that only the read-only PTP opcodes were sent.
  - *"desktop app: the engine's own device list, with honest notes for tools that are not installed"*.
  - *"pairing: the desktop app makes a code, lists paired sites and grants “devices” per site"*. It checks 403 → 200 → 403.

### Mac app (engine routes)

| Route | What it does |
| --- | --- |
| `GET /bridge/devices` | The engine scan, cached, with `?refresh` and `?sources=` |
| `POST /bridge/devices/discover` | Network discovery. One discovery runs at a time; a second gets 409. |

Both routes need the new dangerous scope `devices`. A paired site cannot grant that scope to itself; only the app's own UI
can. `Info.plist` gained local-network, Bonjour, camera and microphone usage descriptions, and the entitlements gained hardened-runtime camera and audio-input access.

- **Verified:** `packages/server/test/devices.test.ts` (11 tests). These include:
  - scope refusal and grant;
  - caching;
  - the 409 on a second discovery;
  - SSDP against a local responder, where the description is fetched once, a LOCATION on another host is never fetched, and
    loopback is refused;
  - mDNS with a real dnslib Chromecast packet.

### Claude artifact

A new **Devices** tab ([artifact README](../../apps/claude-artifact/README.md)):

- **Installed as an app** from the Claude desktop app, with full access: it scans with `hostScan` on macOS, Linux and Windows,
  and can watch for plug and unplug.
- **Otherwise:** it shows an Install or Open button, honest browser capability checks, and the photo-folder camera reader.

- **Verified** locally, with a stubbed `desktop` capability replaying recorded macOS output:
  - 26 devices from 9 sources;
  - axe clean;
  - markup in device names renders as text.
- **Verified in the artifact viewer:** the page starts and the tab renders. The published page (version 7) is the committed
  file, byte for byte, inside the viewer's standard document wrapper.

## Themes and backgrounds

### Web app and Mac app (Settings → Appearance)

- **21 themes plus System.** The ten new ones are the theme-factory palettes: Ocean Depths, Sunset Boulevard, Forest
  Canopy, Modern Minimalist, Golden Hour, Arctic Frost, Desert Rose, Tech Innovation, Botanical Garden and Midnight
  Galaxy. Each keeps its named colours where they can carry text. Where a colour can't (for example a mid-tone accent used
  as text), its lightness is moved until it meets the contrast minimum, and its hue is kept. Each palette also names a font
  stack with system fallbacks; nothing is downloaded.
- **10 accents plus a custom colour.** If a custom accent would fail a contrast minimum, it is adjusted and the picker says so.
- **Background tint** (up to 60%) mixes the accent into the surfaces. Reset undoes everything.
- **Seven backgrounds:**
  - **None** (the default) and two CSS ones, Gradient and Grid.
  - **Four 3D ones,** Aurora, Particles, Starfield and Waves. These use three.js 0.187.0, which is loaded only when one is
    chosen. The renderer is WebGPU (`WebGPURenderer`) where the browser has an adapter, then WebGL, then a CSS fallback.
    The renderer that actually ran is recorded in `data-renderer`.
  - Each has an intensity slider and a motion switch. Under `prefers-reduced-motion`, or with motion off, a 3D background
    draws one still frame and stops. It also pauses in hidden tabs.
  - A scrim in the theme's background colour keeps text readable. For each theme, `safeReveal` works out how much of the
    background may show through before any text colour would drop below its contrast minimum. The intensity slider only
    moves within that range.
- **Checks that can fail:**
  - Web unit tests (16): palette derivation, contrast and the reveal cap.
  - e2e `themes.spec` (4): every theme × accent is measured on the rendered page, axe finds no violations in any theme, and
    the custom accent and tint keep every minimum.
  - e2e `backgrounds.spec` (3): runs under the production CSP, and covers the renderer label, persistence, reduced motion,
    and None drawing no canvas.
  - `backgrounds-webgpu.spec` drives all four 3D backgrounds with SwiftShader's software WebGPU adapter. It runs in CI,
    where all four report `webgpu` (`renderers: Aurora:webgpu Particles:webgpu Starfield:webgpu Waves:webgpu`).
- **Cost:** 4.7 KiB gzip on the initial bundle. three.js is a separate chunk.

| Aurora (dark) | Waves (light) |
|---|---|
| ![Aurora background, dark theme](screenshots/background-aurora-dark.png) | ![Waves background, light theme](screenshots/background-waves-light.png) |

### Claude artifact (Settings → Appearance)

- **The same ten palettes, plus the default.** Each works in light, dark or System mode.
- **Palettes are generated by `scripts/build-artifact.mjs`.** It derives each palette in OKLCH and fails if any text pair
  is under 4.5:1. The lowest pair is 4.60 (Sunset, light, accent on raised surfaces).
- **CI fails** when the committed artifact is older than its sources (`build-artifact.mjs --check`).
- **Backgrounds:** None, Aurora (CSS), Starfield (canvas) and Waves. Waves is three.js from jsDelivr, loaded only after a
  WebGL probe succeeds; otherwise it falls back to Aurora.
- **Checked:**
  - axe: no contrast violations across 11 palettes × 2 modes.
  - Every background renders in local Chromium, and the setting persists.
  - In the artifact viewer the page starts, and with WebGL off Waves falls back to Aurora.

## Not verified here (U)

- **Real hardware.** No USB device, phone, camera or TV was plugged in during development. Every path runs against recorded
  or constructed tool output, or the browser's fakeable APIs.
- **macOS key names** for `SPUSBHostDataType` on macOS 26 come from third-party reports. The parser accepts both the old and
  new keys.
- **Windows** `Get-PnpDevice` handling is checked only against a constructed fixture, and only the artifact uses it.
- **Whether macOS honours the new `Info.plist` keys and entitlements.** No one has seen the local-network or camera
  prompts on a real Mac. The shipped v1.7.1 DMGs (both architectures) do contain them: their Info.plist has the usage
  descriptions, and both signed binaries carry the camera and audio-input entitlements from `entitlements.plist`.
- **The artifact's installed-app scan** was not run inside the real Claude desktop app.
- **WebGPU on a real GPU, and the 3D backgrounds in the macOS webview.** WebGPU ran only on SwiftShader (software) here.
  The WebGPU path runs in CI on SwiftShader, and the WebGL and CSS fallbacks are covered too.
- **A narrow `unhandledrejection` guard.** While a WebGPU background is active, the engine ignores one kind of rejection:
  an `OperationError` whose message contains "popErrorScope". Some Chromium builds raise it even though the pipeline was
  created and renders. No other rejection is ignored.
- **Backgrounds on light themes are faint by design.** The contrast cap leaves little room on a near-white page.

