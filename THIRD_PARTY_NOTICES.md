# Third-party notices

OmniForge RE includes data or code from the projects below. Their licence texts follow.

## gitleaks — default detection rules (v8.30.1)

`packages/core/src/util/gitleaks-rules.ts` is generated from `config/gitleaks.toml` in https://github.com/gitleaks/gitleaks (tag v8.30.1) by `scripts/import-gitleaks.py`. The regular expressions were converted from RE2 to flag-free JavaScript; no other changes.

```
MIT License

Copyright (c) 2019 Zachary Rice

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

## Code Runners engines (apps/web/src/lib/runtimes)

Copied unmodified from npm at build time into `/runtimes/<engine>/<version>/` of the web app, or bundled into the app's runtime workers:

- **Pyodide 314.0.8** — Mozilla Public License 2.0 (https://mozilla.org/MPL/2.0/). Source: https://github.com/pyodide/pyodide and the `pyodide` npm package. Includes CPython (Python Software Foundation License). Extra Python packages (numpy, pandas, matplotlib …) are not shipped; Pyodide downloads them from cdn.jsdelivr.net on first import, each under its own licence.
- **esbuild-wasm 0.28.2** — MIT, Copyright (c) 2020 Evan Wallace.
- **sql.js 1.17.0** — MIT, Copyright (c) 2017 sql.js authors; SQLite is in the public domain.
- **wasmoon 1.16.0** — MIT, Copyright (c) 2021 Ceifa; Lua 5.4 — MIT, Copyright (c) 1994–2024 Lua.org, PUC-Rio.
- **@ruby/wasm-wasi 2.10.1** — MIT, Copyright (c) 2021 Yuta Saito. The Ruby 3.4 interpreter itself (`@ruby/3.4-wasm-wasi`, Ruby licence / BSD-2-Clause) is not shipped; it is downloaded from cdn.jsdelivr.net on first use.
- **@bjorn3/browser_wasi_shim 0.4.2** — MIT OR Apache-2.0.

The MIT licence text is reproduced in the gitleaks section above.

## OmniForge RE 1.6 additions

- **@alexaltea/capstone-js 5.0.9** (Binary Lab disassembler) — BSD-3-Clause; Capstone engine © Nguyen Anh Quynh and contributors (BSD-3-Clause). Source: https://github.com/AlexAltea/capstone.js
- **wabt 1.0.39** (Binary Lab WebAssembly → WAT) — Apache-2.0, © WebAssembly Community Group participants. Source: https://github.com/WebAssembly/wabt
- **@wllama/wllama 4.0.0 and @wllama/wllama-compat 4.0.0** (in-browser GGUF engine: llama.cpp compiled to WebAssembly, served from the app itself) — MIT, © 2024 Xuan Son NGUYEN; includes llama.cpp/ggml — MIT, © The ggml authors. Source: https://github.com/ngxson/wllama. GGUF weights are downloaded on demand from Hugging Face (or uploaded by you), each under its own licence (shown before download).
- **@mlc-ai/web-llm 0.2.89** (in-browser GPU models) — Apache-2.0, © MLC contributors. Model weights are downloaded on demand from Hugging Face, each under its own licence (shown before download).
- **esptool-js 0.7.1** (Hardware Lab serial/ESP32 flashing) — Apache-2.0, © Espressif Systems. Includes **pako 2.2.0** — MIT AND Zlib, © Andrey Tupitsin, Vitaly Puzrin; zlib © Jean-loup Gailly, Mark Adler.
- **@xterm/addon-search 0.15.0, @xterm/addon-web-links 0.11.0, @xterm/addon-unicode11 0.8.0** — MIT, © The xterm.js authors.
- **Linux guest kernel** (`apps/web/public/linux/bzImage`) — Linux 6.8 (GPL-2.0) with an embedded BusyBox/Lua initramfs (GPL-2.0 / MIT), run as data inside the v86 emulator, not linked into the app. Build script, kernel config and overlay: `scripts/linux-image/`; sources: Ubuntu `linux-source-6.8.0`, https://www.kernel.org/, https://busybox.net/.

## Computer use: unkernel 0.3.0-261211-8c60aa6

The Computer use section runs **unkernel** (https://github.com/pithings/unkernel), the Linux kernel compiled to WebAssembly. The npm package declares `MIT AND GPL-2.0-only`; it is shipped exactly as published and is not modified by this app. Corresponding source for this exact version: https://github.com/pithings/unkernel/tree/v0.3.0-261211-8c60aa6.

- **SDK** (`unkernel`'s JavaScript, bundled into the Computer use chunk) — MIT, © 2026 Pooya Parsa.
- **Kernel bundle** (`unkernel.wasm`, emitted as a separate, lazily fetched asset) — **Linux 7.3, GPL-2.0** (kernel.org stable plus unkernel's `arch/wasm` patches, grown from linux-wasm by Joel Severin) and **BusyBox 1.37.0, GPL-2.0** (Alpine's `busybox-static`), with unkernel's own kernel-side code under GPL-2.0-or-later. It runs as a separate program inside the page's WebAssembly machine; it is not linked into the app's code.
- **Guest GL/Vulkan helpers** (`virgl.wasm`, `virgl.mjs`, `kwvk-naga.wasm`, emitted by the SDK's asset references and loaded only if a guest asks for GPU rendering, which this app does not enable) — virglrenderer (MIT, Mesa-derived), Emscripten runtime and musl (MIT), compiler-rt (Apache-2.0 WITH LLVM-exception); the module as a whole GPL-2.0-or-later.
- **Alpine Linux 3.24 image** (`unkernel/alpine.erofs`, downloaded at build time from the unkernel release and checked against its SHA-256) — packages under their own licences (mostly MIT, BSD, GPL-2.0, LGPL-2.1); source through Alpine's aports.
- **Debian 13 image** (optional; never shipped — read on demand through the app's range proxy from the unkernel release) — packages under their own licences, source at https://sources.debian.org/.

The built app ships, next to the image in `unkernel/`: `LICENSE-GPL-2.0.txt`, `LICENSE-MIT.txt`, unkernel's `THIRD-PARTY.md` and `NOTICE.txt` (the source offer). `scripts/license-audit.mjs` fails the build's audit if any of them is missing or if the unkernel version changes without review.

The Apache License 2.0 text: https://www.apache.org/licenses/LICENSE-2.0

## Launch: engines

The engines below are not part of the app or its installers. The user's browser downloads them, unmodified, from the publisher's own
address when a program first needs one, and each file is checked against its SHA-256 (`packages/core/src/launch/engines.generated.ts`).
They run as separate programs in an isolated page.

- **v86 0.5.530** — BSD-2-Clause, https://github.com/copy/v86 (with SeaBIOS and VGABIOS, LGPL, sources linked there).
- **Boxedwine 26R2** (with Wine 11, LGPL-2.1) — GPL-2.0, https://github.com/danoon2/Boxedwine.
- **js-dos emulators 8.5.3** (DOSBox, DOSBox-X) — GPL-2.0, https://github.com/js-dos/emulators.
- **EmulatorJS 4.2.3** — GPL-3.0, https://github.com/EmulatorJS/EmulatorJS; its cores under their own licences, linked there.
- **RetroArch 1.22.2 and libretro cores** — GPL-3.0 and the cores' own licences, https://github.com/libretro; web build https://github.com/arianrhodsandlot/retroarch-emscripten-build.
- **Nostalgist 0.23.0** — MIT, https://github.com/arianrhodsandlot/nostalgist.
- **Ruffle 0.8.0** — MIT or Apache-2.0, https://github.com/ruffle-rs/ruffle.
- **MikeOS** — BSD-style, https://github.com/mig-hub/mikeOS and https://mikeos.sourceforge.net.

Part of the app: **noVNC 1.7.0** — MPL-2.0, https://github.com/novnc/noVNC, unmodified. QEMU is the user's own installation.
