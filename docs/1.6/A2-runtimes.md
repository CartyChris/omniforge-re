# A2 — Code Runners (real, free code runtimes in the browser)

## What users get
A **Code Runners** page (`#/runtimes`, sidebar "Code Runners", chord `u`): pick a language, edit in Monaco with multi-file tabs,
Run (button or Ctrl/Cmd+Enter), stdin box, arguments, coloured output (ANSI → styled spans), exit code and duration, examples per
language (hello world + a meaningful one: NumPy + matplotlib plot, Rust traits, Go goroutines, React todo list, SQL window functions,
Lua coroutines, Ruby classes + JSON …), open local files (language detected from extension/shebang), import from / save to the
project workspace, download, and a status line that says which engine ran and **where the code runs** (on this device vs godbolt.org).

| Language | Engine | Where it runs |
|---|---|---|
| Python 3.14 | Pyodide 314.0.8 (MPL-2.0) in a Web Worker; core self-hosted; numpy/pandas/matplotlib… auto-loaded on import from Pyodide's jsDelivr CDN; `requirements.txt` → micropip (pure-Python wheels from PyPI); matplotlib figures returned as PNG images; stdin, argv, `sys.exit` codes, tracebacks trimmed to user frames; multi-file imports | on device |
| JavaScript, TypeScript | esbuild-wasm 0.28.2 bundles the virtual file tree (relative imports, bare npm imports → `https://esm.sh/…`), runs in a Worker spawned inside the sandboxed preview runner (`/preview-frame.html`, opaque origin). console capture, `prompt()` reads stdin lines, `process.argv`/`process.exit`/`process.stdout.write` shims. **Browser JS, not Node** — `fs`, `child_process`, `net` etc. give a clear bundling error | on device (npm imports from esm.sh) |
| React (JSX/TSX) | same bundler; renders in the visible runner frame; `export default` component auto-mounted; react/react-dom pinned to 19.2.0 via import map so esm.sh packages share one React | on device (React from esm.sh) |
| SQL | sql.js 1.17.0 (SQLite → wasm); every other `.sql` file runs first (schema/seed), result tables printed | on device |
| Lua 5.4 | wasmoon 1.16.0; `require` of other files, `io.read`/`io.write`, `arg` | on device |
| Ruby 3.4 | ruby.wasm (`@ruby/wasm-wasi` 2.10.1 + browser_wasi_shim); files in `/work`, `require_relative`, stdin, ARGV, exit codes. The 30 MB interpreter is fetched from cdn.jsdelivr.net on first use (your code is not sent) | on device |
| Rust, Go, C, C++, Zig, Java, C#, Kotlin, Swift, Haskell, F#, OCaml, Scala, Dart, D, Crystal, Fortran, Pascal, Ada | Compiler Explorer public API; compiler chosen dynamically (CE default for the language if it executes, else newest stable of that family); compiler picker; multi-file via `files`; build errors ANSI-stripped; assembly view | **godbolt.org** — explicit consent dialog before the first send ("Remember my choice" or per-run), revocable ("Stop allowing godbolt.org") |

## API contract (for A1 / the Linux terminal)
`apps/web/src/lib/runtimes/index.ts`:
- `export type RuntimeLang = string`
- `runCode(lang, files, { entry, stdin, args, signal, onOutput })` → `{ stdout, stderr, code, durationMs, engine }` (+ optional extras:
  `build`, `images`, `rendered`, `tables`, `notes`, `timedOut`; extra options `onStatus`, `timeoutMs`, `compilerId`, `compilerArgs`, `mount`).
  Program errors resolve with a non-zero `code`; it **rejects** only when the runtime can't run: unknown language,
  `ConsentRequiredError` (`code: "CONSENT_REQUIRED"`, godbolt not yet allowed — call `setRemoteConsent(true)` after asking the user),
  network/rate-limit failures. Abort → code 130 ("Stopped."), timeout → 124 (workers are terminated; frames removed).
  Language names are normalised (`py`, `c++`, `C#`, `ts`, `react` …).
- `listRuntimes()` → `{ id, label, engine, offline, sendsCodeTo?, ready }[]`. `ready` = can run now without downloading an engine
  (on-device engine already warm, or godbolt allowed + online). `offline` = false for React (esm.sh), Ruby (CDN runtime) and godbolt langs.
- also exported: `compileToAsm`, `compilersFor`, `hasRemoteConsent`, `setRemoteConsent`, `ConsentRequiredError`.
- `apps/web/src/pages/CodeRunners.tsx` default-exports the page component (embeddable as a tab).

## CSP
Verified empirically and in e2e: **every engine runs under the unchanged production CSP** (`script-src 'self' 'wasm-unsafe-eval'`).
Pyodide's `eval` paths are only for EM_ASM in side modules; numpy, pandas, matplotlib, micropip and `pyodide.http.pyfetch` all worked in a
worker under the strict policy, so **no `'unsafe-eval'` and no new header route were needed**; `csp.mjs`/`vercel-config.mjs` are untouched.
JS/TS/React user code runs only inside `/preview-frame.html` (existing PREVIEW_CSP sandbox, no app origin access).

## Sizes and load times
Engine files are copied from node_modules at build time by a Vite plugin (`scripts/runtime-assets.mjs`, served from node_modules in dev),
to versioned paths `/runtimes/<engine>/<version>/…`; nothing large is committed. All engines are lazy-loaded (page chunk + workers only).

| Asset | raw | gzip -9 |
|---|---|---|
| pyodide.asm.wasm | 9.6 MB | 3.5 MB |
| python_stdlib.zip | 2.5 MB | 2.5 MB |
| pyodide.asm.mjs + pyodide.mjs + lock | 1.4 MB | 0.29 MB |
| esbuild.wasm | 14.0 MB | 3.7 MB |
| sql-wasm-browser.wasm | 0.69 MB | 0.34 MB |
| wasmoon glue.wasm | 0.27 MB | 0.11 MB |
| Ruby 3.4 + stdlib (CDN, not shipped) | 30.6 MB | — |

Total added to the static output ≈ 28.5 MB raw (≈ 10.5 MB gzip). First-run timings (this sandbox, 4 shared CPUs, local server):
Pyodide cold load ≈ 2.6–3.0 s (probe) — the e2e logs `[runtimes] Python first run …` (see below); loading numpy ≈ 1–2 s, pandas ≈ 4.8 s,
matplotlib ≈ 3.1 s, micropip install of a pure wheel ≈ 1.7 s (all from the CDN, probe); esbuild init + first transform ≈ 0.7 s;
sql.js init ≈ 0.25 s; wasmoon ≈ 0.1 s; Ruby from CDN incl. compile ≈ 1.5 s (fast link in this sandbox).

## Verification
- **Unit** `packages/core/test/polyglot.test.ts` (19 tests; 18 offline + 1 opt-in live): language table invariants; extension/shebang
  detection (`env -S`, versioned interpreters); project language detection (React beats TS, C++ with `.h`); entry choice and its errors;
  ANSI strip + SGR segments (bold/bright/24-bit/256); the **exact** documented godbolt execute request, `files`, asm filters; compiler
  choice (default if it executes, numeric version ordering 1.100 > 1.90, skips nightly/arm/no-exec); result mapping for run / build
  failure (ANSI-free, compiler exit code) / timeout / truncation; asm extraction; 429/5xx messages; Java `public class` adaptation with a
  note; esm.sh URL mapping with pinned React; virtual import resolution. Live test `Compiler Explorer, live` runs only with
  `OMNIFORGE_LIVE_GODBOLT=1` (passed here with `NODE_USE_ENV_PROXY=1`: real Rust compile → `hi 42`).
- **e2e** `apps/web/e2e/runtimes.spec.ts` (desktop, all under `underProductionCsp`, `noErrors`):
  1. *Python runs in Pyodide…* — `print(sum(range(10)))` → exactly `45\n`, exit 0, engine "Pyodide 314.x"; two-file import whose helper
     divides by zero → traceback naming `helper.py", line 2, in boom`, `ZeroDivisionError`, exit 1; `input()` + quoted args + `sys.exit(3)`.
  2. *TypeScript is bundled by esbuild-wasm…* — typed two-file TS → `total: 6` + stderr line, exit 0; thrown `TypeError` → exit 1; syntax
     error → esbuild `main.ts:1:` diagnostic, exit 1.
  3. *a React component renders…* — two-file TSX renders a heading inside the preview frame and a clickable counter (41 → 42).
     esm.sh is mocked with the real React from node_modules bundled to ESM (the e2e browser has no internet).
  4. *SQL … and Lua…* — table output (`b    | 42`, `(2 rows)`), missing table → exit 1; Lua `require` + `io.read` from stdin →
     `lua\t42\tLua 5.4`, `name=Ada`; `error()` → exit 1.
  5. *Rust runs on Compiler Explorer only after consent…* — godbolt mocked with `page.route`; asserts nothing is sent before the dialog's
     consent, the POST body equals exactly the documented shape, output `hi 42`, compiler name in the status line; then (remembered
     consent) an ANSI-coloured build error is shown without escapes with exit 1; then HTTP 429 + retry-after → "try again in 17 s".
  6. *the engine files ship with the app* — the five versioned engine assets are served same-origin with plausible sizes.
- Typecheck: `apps/web` `tsc --noEmit` clean. Licence audit passes (see below).

## Not verified / limitations
- Ruby is not in the e2e (the brief asked for one of Lua/Ruby; the e2e browser has no internet and the runtime comes from jsDelivr).
  Verified manually in Chromium under the strict worker CSP with the same code path (stdin, `require 'json'`, RUBY_VERSION 3.4.1).
- Pyodide CDN packages (numpy, pandas, matplotlib, micropip, pyfetch) verified only manually (probe in Chromium via the proxy), not in e2e.
- Real godbolt calls from the UI are not in e2e (mocked by design); the live vitest covers the API contract.
- JS/TS has no type-checking at run time (esbuild strips types; Monaco shows type errors while editing). Code after `done`
  (timers firing later) still prints to the visible frame but not into the returned result. An endless loop in a **React** component
  blocks the runner frame until Stop/timeout removes it; plain JS/TS loops run in a worker and are terminated cleanly.
- Python stdin is non-interactive (all lines given up front); Python network calls are subject to browser CORS (pyfetch/`requests`
  shims only reach CORS-enabled hosts). Default timeouts: Python 300 s (includes first package downloads), Ruby 180 s, others 60 s.
- Dropped stretch items: xterm-based output (styled `<pre>` with ANSI colours instead), Vercel immutable caching for `/runtimes/*`
  (default static caching applies), per-file compiler flags UI (API accepts `compilerArgs`).

## Files
New: `packages/core/src/run/polyglot.ts`, `packages/core/test/polyglot.test.ts`, `apps/web/src/lib/runtimes/{index,protocol,godbolt,js-frame,examples}.ts`,
`apps/web/src/lib/runtimes/{python,engines}.worker.ts`, `apps/web/src/components/runtimes/RunnerEditor.tsx`, `apps/web/src/pages/CodeRunners.tsx`,
`apps/web/scripts/runtime-assets.{mjs,d.mts}`, `apps/web/e2e/runtimes.spec.ts`, this doc.

**Shared files edited** (merge carefully): `packages/core/src/index.ts` (+1 export line), `apps/web/src/App.tsx` (+lazy import, +route `runtimes`),
`apps/web/src/nav.ts` (+`Play` icon import, +"runtimes" entry, chord `u`), `apps/web/vite.config.ts` (+`codeRunnerAssets()` plugin, +`define.__RUNTIME_VERSIONS__`),
`apps/web/package.json` + `pnpm-lock.yaml`, `scripts/license-policy.json` (+`MPL-2.0` allowed, comment), `THIRD_PARTY_NOTICES.md` (+section).
Not touched: `csp.mjs`, `vercel-config.mjs`, `helpers.ts`.

## New dependencies
`pyodide` 314.0.8 (MPL-2.0, shipped unmodified), `esbuild-wasm` 0.28.2 (MIT), `sql.js` 1.17.0 (MIT), `wasmoon` 1.16.0 (MIT),
`@ruby/wasm-wasi` 2.10.1 (MIT), `@bjorn3/browser_wasi_shim` 0.4.2 (MIT OR Apache-2.0); dev: `@types/sql.js` (MIT).
Runtime-downloaded (not shipped): `@ruby/3.4-wasm-wasi` 2.10.1 from jsDelivr; Pyodide packages from jsDelivr; React/npm modules from esm.sh.
