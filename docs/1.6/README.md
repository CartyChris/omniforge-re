# OmniForge RE 1.6: what was built and how it was checked

Nine parallel tracks were each built on their own branch, then merged and verified together. Tracks A2, D, E2 and G have their
own notes in this folder (`A2-runtimes.md`, `D-composer-sync.md`, `E2-mission-grounding.md`, `G-remake.md`). This page covers
the other five tracks (A1, B, C, E1, F), written from their commits and tests, and the integration work.

Test names below are the exact Playwright titles or vitest files. "Verified" means that test ran and passed on the merged build.

## A1: Linux Sandbox, upgraded (web, desktop and artifact use the same page)
- **A new guest kernel.** The VM now boots our own Linux 6.8 (i686) `bzImage` with an embedded initramfs. It has PCI, ne2k and
  virtio-net, 9P, 32-bit time compatibility, and a RAM root with a PATH overlay. The kernel is GPL-2.0. It is a separate file the
  VM loads, not part of the app bundle. Build scripts and source location: `scripts/linux-image/`. Notice: `public/linux/NOTICE.txt`.
- **Networking**, chosen in settings (`LinuxNetworkMode`):
  - `off`;
  - `fetch`: v86's fetch backend. `wget` goes through it as an HTTP proxy, with an optional CORS proxy;
  - `wisp`: a full TCP relay at a `wss://` URL you supply.
  `ws(s):` was added to the app's `connect-src`.
- **Larger uploads.** The limit scales with VM RAM (64–512 MB): 40% of RAM, because the file sits in RAM twice while it is
  copied in (`maxUploadBytes`). The fixed 512 KB limit is gone.
- **Host bridge** (`core/linux/hostbridge.ts`). Inside the VM, `python`, `node`, `rustc`, `go`, `gcc`, … are shell wrappers
  around `omni`. The wrapper writes a marked, base64 request to the serial line. The page runs it with the browser runtimes
  (track A2) and types the result back. So `python s.py` really runs CPython (Pyodide) on the files you have in the VM.
  - Compiled languages go through Compiler Explorer, which asks for consent first (A2).
  - Languages with no runtime (php, perl) answer with an honest "Unknown language".
- **Terminal.** xterm search, Unicode 11 widths and clickable links; themes; a font-size setting.
- **Verified:**
  - e2e *"Linux Sandbox: boots a real Linux VM in the browser under the production CSP, runs commands, takes uploads, survives
    navigation"*. It also runs `python s.py` inside the VM and checks the printed result `py: 45 3`.
  - e2e *"…the BIOS and Linux image ship with the app (same origin, no third-party host)"*. This includes `/linux/bzImage` > 2 MB.
  - Unit: `linux-hostbridge.test.ts`, `linux-settings.test.ts`.
- **Not verified here:** the Wisp relay mode, because no public relay could be reached from this build machine.

## B: Desktop machine access (macOS app engine)
- **Real PTY terminals over WebSocket.** Workspace → Terminal → **Shell** opens your login shell.
  - It asks for full-access approval once.
  - It connects with single-use tickets bound to the requesting origin.
  - Output is replayed when the socket reconnects.
  - **Container** mode runs the same shell in a Docker/Podman sandbox: network off, CPU/memory limits, the project mounted at
    `/work`. Without a container runtime it explains how to install one.
  - **Run command** mode is also available.
- **Bridge endpoints:**
  - `GET /bridge/system/hardware`: CPU, RAM, GPUs/Metal, disks, battery, Ollama models. It needs the safe `detect` scope.
  - Env-key sync: the names of AI keys in your login shell. Values are sent only on an explicit POST, never logged or stored.
- **Verified:**
  - Unit: `machine.test.ts` (parsers against real Linux and Docker captures), `terminal.test.ts` (real PTY round trips through
    `script` and native Bun; WebSocket auth refusals), `containers.test.ts` (a real Docker sandbox when Docker exists, otherwise
    an honest no-runtime state).
  - e2e *"desktop: Workspace Shell — full-access approval once, real PTY over WebSocket (42, Ctrl-C, exit), under the production
    CSP"*. It runs against the real engine and checks that the CSP header allows `ws://127.0.0.1:*`.
  - e2e *"desktop: Container mode shows the real runtime state"*.
- **Not verified here:** macOS-specific hardware fields (Metal, battery) on a real Mac. Parsers are tested on documented
  `system_profiler` samples.

## C: Hardware Lab and in-browser GPU models
- **Hardware Lab page** (`g h`):
  - Device overview.
  - GPU & benchmark: a WGSL matmul checked against a CPU reference.
  - Machine & model fit: what this machine can run, natively and in the browser.
  - Serial / ESP32: an xterm terminal at any baud rate, line endings, hex view, reset pulse, log export, and an ESP32/ESP8266
    flasher via esptool-js (Apache-2.0).
  - USB descriptors, HID input reports, a Bluetooth GATT explorer, gamepad, MIDI, camera/mic/screen and sensors.
  - Missing browser APIs are reported as "not supported in this browser".
- **WebLLM** (Apache-2.0): Local Models → *in-browser GPU models*. It runs in a worker under the CSP, with streaming, abort and
  a try box. Without WebGPU it refuses clearly.
- **Verified:** ten e2e tests in `hardware.spec.ts`, including the real SwiftShader WebGPU matmul and stubbed Serial, USB, HID
  and Bluetooth devices. Unit: `hardware.test.ts`, `serial.test.ts`, `webllm.test.ts`.
- **Not verified here:** real boards and real GPUs (headless CI has none). Device flows are driven through stubs with the real
  API shapes, and those stubs live only in the tests.

## E1: Agent Teams, Jev (TypeSafe) and Juice-1
- **Agent Teams** (`/agents`). Define agents, each with:
  - its own model, tools, file scope (globs), step budget and sampling settings;
  - parallel scheduling with dependencies.
  Three template squads are included:
  - Full-stack: researcher, architect, frontend and backend coders, designer, QA tester, DevSecOps, reviewer.
  - Game.
  - Reverse-engineering: discovery, behaviour, API mapper, spec writer, rebuild coder, QA, security.
  - Scope is enforced in the tool layer: a write outside an agent's globs is refused, however the model is prompted.
  - Overlapping edits are reported as conflicts.
  - The **QA agent** drives the live preview.
  - **DevSecOps** runs the secret and dependency scans.
- **Jev (TypeSafe).** An optional stricter judge:
  - a completion gate that can send work back;
  - refusal of dangerous commands.
  Your API key is verified through the forwarder. The judge can only make the team stricter, never looser.
- **Juice-1 for UI/UX.** It is disclosed and needs your approval before each send. Each call carries an `Idempotency-Key`, is
  polled, then saved and previewed. HTTP 402 (out of credits) is explained.
- **In the AI Chat orchestrator:** it can define an agent on a chosen model and delegate to it after your approval. The run shows
  in the trace.
- **Verified:** the four e2e tests in `agents.spec.ts`; unit `team.test.ts`, `specialists.test.ts`.
- **Not verified here:** live Jev and Juice calls, which need your keys and credits. They were tested against mocked APIs only.

## F: Binary Lab (REA/Ghidra-style analysis for any binary or URL)
- **In the browser:**
  - ELF, PE, Mach-O and WebAssembly parsers.
  - Strings, entropy and hashes.
  - Capstone (BSD) disassembly with function discovery.
  - WASM → WAT via wabt (Apache-2.0).
  - Reports, export to an investigation, and grounded AI prompts.
  - A URL yields binary candidates. `/api/binary/fetch` checks robots.txt and caps the size.
- **Desktop deep analysis:** a Ghidra headless script and radare2/rizin when installed (`/bridge/binary/fetch`, `binre.ts`).
- **Verified:**
  - e2e *"Binary Lab: parses and disassembles a real ELF in the browser under the production CSP"*: format, arch x86_64, entry
    point, `main` found.
  - e2e *"…WebAssembly modules become WAT; a non-binary is refused with a clear error"*.
  - Unit: `binary.test.ts` (26 tests on real fixtures) and `binre.test.ts`, which includes a real radare2 run.
- **Not verified here:** Ghidra itself, which is not installed on this build machine. The script is tested for shape only.

## Integration (merging the nine branches)
- **Shared files merged by keeping both sides:** `Chat.tsx`, `orchestrator.ts`, `nav.ts`, `App.tsx`, `core/index.ts`,
  `net.ts` (forwardable hosts), `csp.mjs`. Duplicate nav chords were re-keyed:
  - Remake: `g x`;
  - Connect: `g o`;
  - Hardware: `g h`;
  - Binary Lab: `g b`.
- **Real bugs the merged e2e run found, each fixed in the product:**
  - Hardware Lab crashed on unmount without Web Serial: a ref was declared after an early return.
  - The JS/TS runner never started. Chromium refuses a *module* worker from a `blob:` URL inside the opaque-origin
    sandboxed runner frame. Reproduced in isolation; it now uses a classic worker that `import()`s the user's module.
  - The second Python run failed with `OSError: Resource busy`, because the run's own working directory could not be removed.
    It now changes out of the directory first.
  - Device panels read `navigator.serial`/`usb`/`hid`/`bluetooth` on every render. They now read each once.
- **Test-harness fixes (the product was right):**
  - Playwright's `route.fetch()` drops the browser's `Origin` header. The bridge correctly refused the PTY ticket.
  - Chromium refuses a loopback WebSocket from a document injected by request interception. The PTY test now uses a second
    preview server (`:5174`) that sends the production CSP as a real header.
  - Device stubs returned a fresh object on each access. Real browser APIs are singletons, and the stubs now are too.
  - Stacked compactions: Undo removes one layer.
  - axe now measures settled pages.
  - Exact selectors for "exit 1" and "Send".
  - The mock now exposes `Retry-After` to CORS.
- **Licences:** MPL-2.0 is allowed for unmodified Pyodide, and Zlib for pako (via esptool-js). `node scripts/license-audit.mjs`
  passes. See `THIRD_PARTY_NOTICES.md` → "OmniForge RE 1.6 additions".
