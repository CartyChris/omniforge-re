# OmniForge RE 1.9: a Linux computer to test on, liquid glass, 15 3D scenes, and one portable file

1.9 covers four things:

1. **Computer use.** A real Linux machine ([unkernel](https://github.com/pithings/unkernel): a Linux kernel compiled to
   WebAssembly) runs inside the app. You can use it yourself, run ready-made test recipes on it, or let an AI operator
   drive it.
2. **Looks.** Fifteen moving 3D scenes, plus five liquid-glass panel styles with a strength slider. Text on glass keeps
   its contrast; this is measured on rendered pixels.
3. **One version everywhere.** The web app, the Mac app and the Claude artifact are checked against each other in CI.
   The artifact also ships as a single HTML file that runs from disk, on a phone too, with your own model keys.
4. **Knowing your Mac app is current.** The Mac app tells you when a newer release exists.

"Verified" (**V**) means the named test ran and passed on the merged build. **U** marks what could not be checked here.

## 1. Computer use (`/computer`, chord `g v`)

| What | How | Check |
|---|---|---|
| A Linux machine in the page | unkernel `0.3.0-261211-8c60aa6` (pinned exactly). Systems: the BusyBox base system (built into the kernel package), **Alpine 3.24** (4 MB image served by the app itself, checked against its SHA-256 at build time and again before boot) and **Debian 13** (78 MB, read lazily in ranges of at most 4 MB through the app's own proxy, because GitHub's release files have no CORS headers). Memory, persistence (IndexedDB) and an optional Wisp network relay are settings. | **V** `e2e/computer-use.spec.ts` (all three systems; Debian printed `13.7`) |
| Terminals | Full xterm terminals, each its own pty, several tabs. The machine keeps running when you leave the page. Suspend and resume are supported when the disk is persistent (a machine whose disk lives only in memory refuses to suspend, and says why). | **V** same spec |
| Testing recipes | Deterministic checks with assertions and **PASS / FAIL / SKIPPED** reports (Markdown or JSON): smoke-test a shell script, run a CLI and assert its output, check a package installs (`apk add`), an HTTP server inside the guest reached with `vm.fetch` / `vm.connect`, syscall benchmark, kernel facts. A recipe that cannot run on this machine is **SKIPPED with its reason, never PASS**. | **V** `computer.test.ts`, e2e |
| AI operator | Any chat model that can call tools drives the machine with `run_command`, `type_text`, `press_key`, `screenshot` (the framebuffer as an image for vision models), `read_file` and `write_file`. It runs on the run registry (top bar, Stop, History). | **V** `operator.test.ts`; e2e with a scripted model (the guest computes `op-42`) · **U** with real models |
| Licences | The SDK is MIT; the kernel (Linux 7.3) and BusyBox are GPL-2.0. The licence texts, third-party notices and a source offer ship in the build, and the licence audit fails if any of them is missing or if the version changes without review. | **V** `supply-chain.test.ts`, `scripts/license-audit.mjs` |

**Limits:** `apk add` needs a network: configure a Wisp relay that can reach Alpine's mirror. Without one, the recipe is
SKIPPED and says so. The Mac app runs in WKWebView. If that WebView lacks JSPI, the page says so instead of booting
(the CSP was not loosened). That path has not been tested on a Mac here.

## 2. Looks

- **15 moving 3D scenes:** Aurora, Particles, Starfield, Waves, Galaxy, Clouds, Beach, Mountains, Cyber, and new in
  1.9 **Nebula, Rain, Underwater, Dunes, Snow and Helix**, each with a matching theme. A scene draws only the theme's
  background and three palette colours, and shows through at most 50%. **V** `math.test.ts` and
  `e2e/backgrounds.spec.ts`: every sampled pixel must lie between the background and the palette. Setting the rain
  streaks to white made that test fail.
- **Liquid glass:** Off, Frosted, Liquid, Clear, Tinted and Smoked, with a strength slider. Panels, the top bar, the
  sidebar and floating menus all use it. `glassVars` works out each style's opacity, and the slider never goes below the
  lowest opacity at which every text colour on a panel still meets its contrast minimum over anything that can be behind
  it. For floating menus and dialogs, which can sit over anything, that means pure black and pure white. **V** `glass.test.ts` and
  `e2e/glass.spec.ts`: they screenshot the panel over a moving scene and measure the text against every sampled pixel.
  Reduced transparency, more contrast, forced colours and browsers without `backdrop-filter` get solid panels, with a
  note saying so.

## 3. One version everywhere

| What | Check |
|---|---|
| `docs/parity.json` maps each web section to its artifact tab, or gives a reason it is web/desktop-only. `scripts/parity.mjs` fails on any gap. It runs in CI. | **V** deleting the `computer` entry makes it exit 1 |
| The artifact has the web app's 18 backgrounds, the same 3D engine, the same glass presets and contrast floor, and the same Computer use recipes. All of these are bundled from the web app's own source files by `scripts/build-artifact.mjs`, and CI fails if the artifact is stale. | **V** `build-artifact --check`, `e2e/portable.spec.ts` |
| **Computer use in the artifact:** the same pinned unkernel, loaded only when you press Boot. Inside claude.ai the SDK module comes from cdn.jsdelivr.net and the kernel from `rt/unkernel/<version>/` published next to the page, because an artifact can't fetch from other hosts. The portable file takes both from the CDN. It boots the BusyBox base system, runs commands to completion (the working directory is kept), runs the web app's recipes, and offers the AI operator with `run_command` / `read_file` / `write_file`. | **V** `e2e/portable.spec.ts` from `file://` at phone size (a real kernel boots; two mutations, dropping the working directory and running a different command, both fail it) · **U** inside claude.ai (depends on its sandbox allowing WebAssembly from the CDN; the tab says so if it can't) |
| **Portable single file:** `omniforge-portable.html` is attached to every release and served at `/portable.html` (downloaded as a file, with Settings linking to it). It runs from disk or any web server. Add an Anthropic, OpenAI, OpenRouter, Gemini or local (Ollama, LM Studio) key under Keys; keys stay in that browser's localStorage, and the build fails if a key-like string is ever in the file. | **V** `e2e/portable.spec.ts` |
| Agent Teams looks the same in the web app and the Mac app. There is no desktop-specific layout code; the test renders the page in web and desktop mode at two sizes and compares the layout box by box. | **V** `e2e/version-parity.spec.ts` (Chromium) · **U** in WKWebView |

## 4. Knowing your Mac app is current

Settings → General → **About this build** shows the version and checks GitHub for the latest release. The Mac app checks
on its own 4 s after start, at most every 12 hours, and shows a banner with **Download** (only ever a link to this repo's
releases) and **Dismiss**. If you saw an older Agent Teams page in the Mac app, it was most likely an older install:
this notice is how you will know. **V** `version.test.ts`, `e2e/version-parity.spec.ts`.

## Mutation checks run for 1.9

| Change made on purpose | Result |
|---|---|
| Rain streaks drawn white | scene pixel test fails |
| Glass opacity forced to 5% in the artifact | the first version of the artifact glass test **passed**, so it was strengthened to compare the panel's drawn opacity with `glassVars`; it now fails |
| Version compare by string length | 2 unit tests fail |
| Update-banner dismiss ignored | e2e fails |
| `parseMarked` without ANSI stripping / `type_text` routed via `run_command` / end marker accepting any nonce / old HTTP-recipe start line | Computer use unit tests fail (the nonce mutation first survived; a test for a late marker was added) |
| Parity entry removed | `parity.mjs` exits 1 |
| Artifact Computer tab: no working-directory carry-over / operator runs another command | portable e2e fails |
