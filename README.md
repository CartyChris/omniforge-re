# OmniForge RE

**Understand any app. Rebuild it better.** Point OmniForge at a website, a GitHub repo, a folder, an archive or an installed app and get an **evidence-linked analysis** — every claim says whether it was observed, recovered, reconstructed or inferred, with a coverage score computed from real checks. Then chat with an AI orchestrator about it, extract features, re-create the app in another stack, edit it in a built-in workspace with AI, and ship it to GitHub, Vercel, Netlify or Cloudflare.

### ▶ Use it in your browser — **[omniforge-re.vercel.app](https://omniforge-re.vercel.app)**

### ✦ Use it inside Claude — **[OmniForge RE Claude](https://claude.ai/artifact/941GrpnzFewmWMY3kcxkuV)** (any Claude model and effort, on your own Claude plan)

### ⬇ Download the Mac app — [**Apple Silicon (.dmg)**](https://github.com/CartyChris/omniforge-re/releases/latest/download/OmniForge-RE_apple-silicon.dmg) · [**Intel (.dmg)**](https://github.com/CartyChris/omniforge-re/releases/latest/download/OmniForge-RE_intel.dmg) · [all releases & checksums](https://github.com/CartyChris/omniforge-re/releases)

The Mac app adds everything a browser can't do: local folders and installed apps, real-browser rendering, your installed AI coding CLIs (Claude Code, Codex, Gemini CLI, OpenCode, Aider) and local models. It is unsigned — the first time, **right-click → Open** ([details](#install-the-macos-app)).

| AI Chat — orchestrator with subagents | Dashboard |
|---|---|
| [![AI Chat: the orchestrator analysed a site, ran two subagents and answered from the evidence](docs/screenshots/ai-chat.png)](docs/screenshots/ai-chat.png) | [![Dashboard with a completed investigation](docs/screenshots/dashboard.png)](docs/screenshots/dashboard.png) |
| **Investigation — coverage, findings, evidence** | **Site graph** |
| [![Investigation overview with coverage checks and findings](docs/screenshots/investigation.png)](docs/screenshots/investigation.png) | [![Sitemap graph of the analysed site](docs/screenshots/graph.png)](docs/screenshots/graph.png) |
| **Themes — 11 palettes + System, 10 accents** | |
| [![Settings → Appearance with the Nord theme and cyan accent](docs/screenshots/themes.png)](docs/screenshots/themes.png) | |

<sub>Screenshots of the production build analysing the repository's test fixture site; the chat replies come from a scripted test model. Regenerate with `OMNIFORGE_SCREENSHOTS=1 pnpm --filter @omniforge/web exec playwright test e2e/screenshots.spec.ts --project=desktop`.</sub>

Two apps, one engine and one project format:

| | Web (Vercel) | macOS (Tauri 2) |
|---|---|---|
| Analyse sites / repos / ZIPs | ✅ (static HTML; SSRF-guarded server functions) | ✅ + real Chromium rendering |
| Local folders, installed apps, REA, AI CLIs, local models, git, terminal | — | ✅ via the local bridge |
| Credentials | encrypted in the browser (AES-GCM) | macOS Keychain |

**Themes:** 11 colour themes plus *System*, and 10 accent colours (Settings → Appearance), all meeting WCAG AA contrast. **AI Chat:** talk to any single model, or to an **orchestrator** that analyses the URLs, GitHub repos and files you give it with OmniForge's own pipelines, hands independent questions to **parallel subagents**, answers from the evidence (cited by id) and — only after you approve — rebuilds the app with the build agents. It also drives OmniForge's own automations: it looks up stack guides, runs code in the Code Runners (compiled languages only after you allow Compiler Explorer), saves and reads framework reference packs, scans the project workspace for secrets and vulnerable dependencies, and compares two analyses. Subscription CLIs used as chat models are told to deliver files as fenced code blocks named by relative path, which OmniForge saves and previews.

**More than a crawler:** page copy is kept as Markdown for faithful rebuilds · jQuery/Angular/lodash/… versions and their known vulnerabilities are identified (retire.js rules) · Python/Java/Go/Rust/C#/TS source is parsed with tree-sitter · minified or obfuscated JS can be made readable in a sandbox (desktop) · a pixel + structure compare checks a rebuild against its reference · your installed **Claude Code, Codex CLI, Gemini CLI, OpenCode or Aider** can rebuild or edit a private copy of a folder (with its own sign-in, using your existing subscription), with a per-file diff you approve before anything is written, optionally with pinned **MCP** tools · OmniForge's own agents load **Agent Skills** (`SKILL.md`, from `~/.claude/skills` and friends on the Mac) and call **MCP servers** directly, with tool pinning · **Sign in with OpenRouter** (no key to paste) next to Anthropic, OpenAI, Gemini, xAI, Moonshot and local Ollama/LM Studio/llama.cpp/MLX/vLLM · **Ask AI** retrieves the evidence, page copy and source passages that match your question · on the Mac, **OWASP Noir** (if installed) adds endpoints from 50+ frameworks to folder analysis · secrets are redacted with our rules plus all 221 **gitleaks** rules · and OmniForge itself is an **MCP server** (`omniforge-bridge mcp`, setup on the Integrations page) so Claude Code, Cursor or Claude Desktop can analyse a site or a public GitHub repository, search and export what was found, look up the stacks it can target, say what changed between two analyses, export its endpoints as OpenAPI, Postman, a TypeScript client or a mock server, and ask for a rebuild brief (eleven read/plan tools; none writes, runs or deploys; a twelfth, `analyze_file`, reads app packages, HAR/OpenAPI files, documents, archives and programs from folders you name with `--allow-files`, and does not exist otherwise).

**New in 1.13 (unreleased)** (details in [WORKLOG](WORKLOG.md)):
- **Answers that survive a failing model:** a busy model is tried again, an answer cut off half way is continued, and when a model keeps
  failing a local or free one finishes the answer and is named, with the reason. A model that costs money never steps in by itself:
  you are asked, and can allow it (Settings → General → Paid backups). Local work never moves to the cloud unless you chose that
  fallback yourself.
- **Rebuilds that check themselves:** each page is rebuilt from its own text, no feature is left out, and the finished files are checked:
  every import, file, name and package must be there and every file must be readable. What fails goes back to the agent for repair.
  Workspace → Problems runs the same check on any project, with *Fix with AI*.
- **Spending limits that hold:** the cap per session and the limit per provider now count the prices providers report, and stop the next
  paid call.
- **Take an app package apart:** drop an Android APK/AAB/APKS/XAPK or AAR library, iPhone IPA, zipped Mac app, Electron app, browser or
  VS Code extension, JAR/WAR/EAR, .deb, .rpm, .NET assembly, NuGet, Python wheel or zipapp on Analyze. It is read on your device.
- **App tab:** an analysed app package opens with a page on the app itself: identity and system versions, what it may access in plain
  words, what can open it from outside, the libraries it is built with, who signed it (read, not verified), its code by package and
  what could not be read. Every row names the file it came from. Compiled code is listed by name, not decompiled.
- **Try it with one press:** five small made-up samples on Analyze show what a result looks like, also without a network.
- **See what changed:** press Analyse again and the earlier run is kept. The Changes tab ranks what is different, with before, after
  and evidence. Nothing is called removed unless both runs looked there.
- **Write down an API you only have traffic for:** drop a HAR capture or an OpenAPI document and export OpenAPI 3.1, a Postman
  collection, a TypeScript client or a Node mock server. Bodies are read for their shape and dropped.
- **Start from documents and screenshots:** PDF, Word, PowerPoint, Excel, ODT, RTF and notes become searchable text with requirements,
  stories and endpoints. Screenshots are measured on the device and, with a vision model, described.
- **Let the AI use all of it:** AI Chat looks up an app's facts and an API's fields, and rebuild briefs carry API fields, written
  requirements and app facts. Coding agents get the same over MCP, with files from folders you name with `--allow-files`.
- **Open more archives:** .tar.xz, .tar.zst, .xz, .zst and .lzma, and the full contents of .deb and .rpm packages. Not opened: bzip2,
  .xz with BCJ or Delta filters, zstd dictionaries.
- **Read a minified script:** Make names readable (Files tab) gives short variables names the code gives away, each with its reason.
  It is applied only if nothing but names changed.
- **Carry the whole web app in one file:** `omniforge-full.html` has every section and opens from disk. Python, Linux and other large
  engines are downloaded on first use and checked against SHA-256 before they run.
- **Find passwords written into code:** a password or key given as plain text is reported, and the stored copy holds a placeholder.
  Files that hold private keys are listed by the Mac app but never read out, committed or given to an agent.
- **Large files, backups and start-up:** Binary Lab works in the background with Stop, a backup is written project by project and a
  restore can be undone after a failed write. The web app's first script is a fifth smaller (1,064 to 861 kB).

**New in 1.11** (details in [WORKLOG](WORKLOG.md)):
- **Launch:** run apps, games and whole operating systems inside the app, from your own files. In the browser: a PC emulator for
  old and small systems, 16/32-bit Windows programs through Wine, DOS, about 60 consoles and home computers, Flash and web games.
  Progress is saved and restored.
- **Full screen and a tab of its own:** every launched program can fill the screen (on an iPhone, where pages have no full screen, it
  fills the window) or move to a new tab, or a window in the Mac app, exactly as it stands. On a phone, "Type here" types into it.
- **Launch in the Mac app** adds QEMU machines for 15 processor types with their screen in the app, and opens Windows programs
  (Wine, CrossOver, Whisky), installed emulators and Mac apps in their own windows, each after you approve it.

**New in 1.10** (details in [WORKLOG](WORKLOG.md)):
- **Your work is harder to lose:** two open tabs no longer overwrite each other, an import keeps the version it replaces, and
  History can check a backup before restoring it.
- **Problems stay small:** a page that crashes, or is missing after an update, offers Reload while the rest keeps working.
  AI answers cut off by a dropped connection are kept and can be continued. Agent Teams can retry only what did not finish.
- **Workspace:** search inside every file and jump to the line. Undo survives switching files.
- **Two new 3D backgrounds**, Lanterns and Tunnel (17 in all), with matching themes, and less battery use for all of them.

**New in 1.9** ([details](docs/1.9/README.md)):
- **Computer use:** a real Linux machine ([unkernel](https://github.com/pithings/unkernel), Linux compiled to WebAssembly)
  inside the app, with BusyBox, Alpine or Debian. Use it in full terminals, run test recipes that report PASS / FAIL /
  SKIPPED with evidence, or let an AI operator drive it (run commands, type, press keys, read the screen and files).
- **15 moving 3D scenes** (new: Nebula, Rain, Underwater, Dunes, Snow, Helix) and **liquid glass** panels (Frosted,
  Liquid, Clear, Tinted, Smoked, with a strength slider). Text on glass stays readable; this is measured on rendered pixels.
- **One version everywhere:** CI checks the web app, Mac app and Claude artifact against each other. The artifact now
  has Computer use, the glass styles and all 20 backgrounds. It also ships as **one HTML file**
  ([`omniforge-portable.html`](https://github.com/CartyChris/omniforge-re/releases/latest/download/omniforge-portable.html),
  or [/portable.html](https://omniforge-re.vercel.app/portable.html)) that runs from disk on a phone or computer with
  your own Anthropic, OpenAI, OpenRouter, Gemini or local model key, kept only in that browser.
- **The Mac app tells you when a newer version exists** (Settings → About this build, and a banner).

**New in 1.8** ([details](docs/1.8/README.md)):
- **You don't lose work anymore.** AI runs (AI Chat, Remake, Repo Rip, Build Studio, Workspace AI, Ask AI) keep going when you switch section,
  show in the top bar with Stop, and come back live with their plan and inputs. Agent runs apply only their own changes,
  so edits you make meanwhile are never overwritten. Every answer, tool call and file version is journaled: **History**
  replays any run, diffs files at any point and rewinds the workspace. A reload or crash brings an answer back with
  Continue. Storage warnings appear at 80/90/95% with **Export everything**, and a refused save is never silent.
- **More AI automation:** a **Craft loop** (study → build → measure likeness → refine, after
  [Craft Anything](https://github.com/storytold/craft-anything), MIT OR Apache-2.0; the Mac app can also run your own
  `craft-anything-cli`), new orchestrator tools (run code, reference repos, secret and dependency scans, stack guides,
  compare analyses), 3 more MCP tools, and CLI chats that deliver files instead of failing to save them.
- **Single-file HTML + WebAssembly templates:** WAT, TypeScript, WebGPU, WebLLM, three.js, Rust/Zig/C → wasm, and a
  **Custom single file** where you pick languages or let the AI choose, with examples and references (GitHub repos,
  links, notes). Live Preview assembles WAT, transpiles TypeScript and downloads one self-contained file.
- **Frankenstein Builder:** take features from analysed apps, devices and files, test compatibility across 8 targets,
  see clashes and the adapters you need, and get a schematic and a blueprint to export, save or build with AI.
- **Five moving 3D scenes** (Galaxy, Clouds, Beach, Mountains, Cyber) with matching themes, and **export any single
  piece of work** (chat, run, plan, file, folder, checkpoint, project), with import back.

**New since 1.7.1 (web app / PWA):**
- **Run any GGUF model in the browser — on a phone too.** Upload a `.gguf` from your iPhone, iPad or Mac, or pick any
  GGUF repo on Hugging Face, and chat with it on the device (llama.cpp via WebAssembly; WebGPU when available). A curated
  list covers LFM3 (official, uncensored, coder), MiniCPM5 2B, Nanbeige4.3 3B, Ornith 1.5 9B and other 8–9B uncensored
  and coding models, and the bigger Inkling 2 Mini, MiniCPM5 15B-A2.5B and Qwen4 35B-A3B (with Ollama/llama.cpp commands
  for running those natively). Each file says whether it fits your device before you download it.
- **Install as an app:** Share → Add to Home Screen (iOS) now gives a proper icon and full-screen app.
- The mobile Dashboard links every section; Agent Teams has proper page spacing.

**New in 1.7** ([details](docs/1.7/README.md)):
- **Connected hardware, in every version.** OmniForge can now sense what is plugged into or near your machine: USB and
  USB-C devices, displays and TVs (with their EDID names), cameras, phones (Android over ADB, iPhone over usbmuxd), PTP
  cameras, Bluetooth, Thunderbolt and storage. It also finds Chromecasts, AirPlay, DLNA and Roku devices on your network.
  Nothing is read until you grant it:
  - **Web app:** the browser's own USB, HID, Serial, Bluetooth, camera and gamepad permissions, plus a camera's photo
    folder (EXIF). A paired browser can also read the Mac app's list once you allow the new "devices" permission.
  - **Mac app:** a full scan with `system_profiler`, `ioreg`, `adb` and `idevice*`, network discovery, and a list that refreshes every 6 seconds.
  - **Claude artifact:** a new Devices tab. Installed as an app from the Claude desktop app, it scans macOS, Linux or
    Windows itself.
- **Themes and 3D backgrounds.** Ten new palettes (21 themes in all), a custom accent and a background tint, all kept above
  WCAG AA. Seven backgrounds, including animated 3D ones (three.js on WebGPU, with WebGL and CSS fallbacks). These respect
  reduced motion and pause in hidden tabs. The artifact gets the same palettes and its own backgrounds.

**New in 1.6:**
- **Code Runners**: Python (Pyodide), TypeScript/JavaScript, React, SQLite and Lua run on your device. Rust, Go, C/C++ and others
  run on Compiler Explorer, only after you consent.
- **Linux Sandbox**:
  - Linux 6.8 with networking (fetch or Wisp relay).
  - Uploads sized to the VM's RAM.
  - `python`/`node`/… inside the VM run on those runtimes.
  - A much richer terminal.
- **Paste or drop images and files into every chat box.** Images go to vision models; a model without vision warns you rather
  than dropping them.
- **Connect**: one-click provider sync covering:
  - saved keys;
  - local servers (Ollama, LM Studio, …);
  - installed AI CLIs (Claude Code, Codex, Gemini CLI, …);
  - shell keys on the Mac app;
  - presets for the z.AI GLM Coding Plan, OpenAI (pay-as-you-go) and Ollama Cloud.
- **Mission mode**: run until done, with a plan, a ledger and verified acceptance criteria. Also: grounding with citations that
  are checked against your references, automatic context compaction (undoable), quick one-shots and best-of-3 with a judge.
- **Agent Teams**: researcher, coder, designer, QA, DevSecOps and reviewer agents, each on its own model and file scope. The QA
  agent drives the live preview. Optional judges: **Jev** (TypeSafe) as a stricter gate, and **Juice-1** for UI/UX.
- **Hardware Lab**:
  - GPU benchmark;
  - which models fit this machine;
  - Serial/ESP32 terminal and flasher;
  - USB, HID, Bluetooth, MIDI, camera and sensors;
  - in-browser GPU models (WebLLM).
- **Remake**: rebuild any analysed site in any stack, including framework packs loaded from GitHub repos. Publish to a new repo
  or a new branch.
- **Binary Lab**: ELF, PE, Mach-O and WASM parsing; Capstone disassembly; WAT; binaries found from a URL. The Mac app adds
  Ghidra and radare2.
- **Mac app**: real PTY terminals, container sandboxes (Docker/Podman) and a machine hardware report.

Per-track notes: [docs/1.6](docs/1.6/README.md).

**New in 1.5:** apps, games and files are **generated inside OmniForge** and shown in a **live, interactive preview** on the right while the AI writes them (device emulation for iPhone/iPad/Pixel/Galaxy/desktop, console, steer mid-stream) · **model steering** (temperature, output budget, reasoning, personas, system prompt, notes) · **plugins** from GitHub repos or ZIPs · **Run anything** on the Mac (Node, Python, Go, Rust …) · a **free Linux sandbox** that boots a real Linux VM in your browser tab (`/linux`, v86 + Buildroot, no account) · **Dev Tools** (`/tools`: JSON/TS, JWT, regex, diff, hashes, colours, cron, HTTP client and more).

What is and isn't done, section by section: **[FEATURES.md](FEATURES.md)**. Build history and decisions: **[WORKLOG.md](WORKLOG.md)**.

## Run it

```bash
pnpm install
pnpm dev                          # web UI on http://localhost:5173
pnpm --filter @omniforge/server dev   # (optional) local API on :8787 for hosted-style analysis
pnpm test                         # unit tests (core + server)
pnpm e2e                          # Playwright, desktop + mobile, on the production build
```
Node ≥ 22.19, pnpm 10.

## The web app on Vercel

Live at **https://omniforge-re.vercel.app**; every push to `main` redeploys. Either project layout builds the same output (Build Output API: static UI + serverless functions + security headers):

- **Root Directory = `apps/web`** (the current project): settings come from `apps/web/vercel.json`.
- **Root Directory = repository root**: settings come from `vercel.json`.

Framework preset *Other*; no environment variables are required. Check a deploy with `curl https://omniforge-re.vercel.app/api/health` (JSON with `"ok":true`). If you see a Vercel login page instead of the app, turn off *Settings → Deployment Protection → Vercel Authentication*.

## Install the macOS app

Download the DMG for your Mac from the links at the top (or **[Releases](https://github.com/CartyChris/omniforge-re/releases)**, which also lists SHA-256 checksums). Every release is built and verified on real macOS runners before it is published: architecture of the app and its engine, bundled resources, DMG contents, and a launch smoke test. Bumping the desktop version on `main` publishes a new release.

The app is **unsigned** unless the repository has the Apple secrets below, so macOS will warn on first launch:

- Drag *OmniForge RE* to Applications, then **right-click → Open → Open** (once), or
- `xattr -dr com.apple.quarantine "/Applications/OmniForge RE.app"`

The app starts its engine on a random loopback port with a per-launch token; nothing listens on the network. Logs: `~/Library/Logs/com.omniforge.re/engine.log`. Optional signing/notarisation secrets: `APPLE_CERTIFICATE` (base64 .p12), `APPLE_CERTIFICATE_PASSWORD`, `APPLE_SIGNING_IDENTITY`, and for notarisation `APPLE_ID`, `APPLE_PASSWORD` (app-specific), `APPLE_TEAM_ID`.

## Safety model (short)

Analysed material is untrusted: it is fenced before reaching a model, secrets are redacted before storage/export, private/loopback/metadata addresses are refused (re-checked at connect time), robots.txt and rate limits are honoured, login/paywall/CAPTCHA are never bypassed, every command/deploy/publish/install needs your approval, local-only mode keeps everything off cloud models, and sensitive actions are written to an audit trail (Settings → Diagnostics).

## Layout

`packages/core` isomorphic engine · `native/secretscan` Rust secret-scan engine (WebAssembly, embedded in core; rebuild with `node native/secretscan/build.mjs`) · `packages/server` portable handlers + loopback bridge · `apps/web` UI · `apps/desktop` Tauri shell · `fixtures` test fixtures (including a **scripted** stand-in model used only for plumbing tests).
