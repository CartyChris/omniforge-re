# OmniForge RE 1.8: work you don't lose, more AI automation, and building "Frankenstein" software

1.8 is about four things:

1. **Not losing work.** AI runs belong to the app, not to the page you started them on. Every file written, tool called
   and answer streamed is recorded, and you can rewind to any point.
2. **More for the AI to do on long and multi-agent tasks.** Craft loops, more orchestrator tools, more MCP tools, and
   single-file HTML + WebAssembly templates.
3. **Combining features from many sources.** The Frankenstein Builder takes parts from analysed apps, devices and files,
   tests where the result can run, and turns it all into a schematic and a blueprint.
4. **Looks and portability.** Five moving 3D scenes, and every piece of work can be exported on its own.

"Verified" (**V**) means the named test ran and passed on the merged build. **U** marks what could not be checked here,
usually because it needs a real cloud model or the user's own machine.

## 1. Work you don't lose

| What | How | Check |
|---|---|---|
| A run keeps going when you switch section | AI Chat, Remake, Repo Rip, Build Studio, the Workspace AI panel and an investigation's Ask AI tab run on a run registry (`lib/runs.ts`), not in the page. A Workspace AI edit that finishes while you are elsewhere is waiting as a diff; an Ask answer lands in the project it was asked in. The top bar lists every run that is still going, with Stop. Come back and the run shows live again: the plan, its inputs and its results are kept (`lib/kept.ts`, `lib/planRun.ts`). | **V** `e2e/durable.spec.ts`, `e2e/plan-keepalive.spec.ts` (Build plan and Workspace AI edit; fails when the plan goes back to page state). The Ask tab change is covered only by the existing `e2e/ask.spec.ts` (no leave-and-return test). |
| Agent runs never overwrite your edits | A run used to copy the workspace when it started and write the whole copy back, so an edit you made during the run (or a second run's files) was silently lost, and switching project mid-run wrote the run's files into the other project. Now a run records only what it changed and applies that on top of the current files, always in the project it started in (`lib/deltaFS.ts`). A failed save is kept and retried. | **V** `deltaFS.test.ts` (6 tests; 3 fail against the old behaviour) |
| Everything is traced | A journal in IndexedDB (`lib/trace.ts`, `core/trace/journal.ts`) records each run's text, tool calls and results, subagents, approvals, commands and every file version, and which run (or you) made each change. | **V** `trace.test.ts`, `e2e/durable.spec.ts` |
| Rewind to any point | History lists every run. Open one to replay it event by event, diff any file at any point, restore a file, rewind the whole workspace to before an event (with a preview of what changes), or branch a chat from any message. | **V** diff and workspace rewind with undo: `e2e/durable.spec.ts`; file-version storage and rewind: `trace.test.ts`. Restoring one file and branching a chat have no e2e of their own (**U**). |
| Reload or crash | An answer interrupted by a reload or a closed tab comes back in its conversation with the text and steps it had, and a Continue button. Answers that finished while the page was away are put back too. | **V** `trace.test.ts` (recovery), `e2e/durable.spec.ts` |
| Storage warnings before anything fails | The app checks how full the site's storage is every minute and after big saves. It shows a toast at 80% and a banner with **Export everything** at 90% and 95%. It asks the browser to keep the data (persistent storage). A save the browser refuses is never silent: a banner says the change is only in this tab. | **V** `e2e/storage.spec.ts` (fake 92% and 50% usage, refused save) |
| A prompt handed to AI Chat is kept | If no model is connected yet, the prompt waits (and says so) instead of being dropped. | **V** `e2e/frankenstein.spec.ts` (fails when the hand-off is taken too early) |

## 2. More AI automation

- **Craft loop** (Remake → Craft loop): the workflow of [Craft Anything](https://github.com/storytold/craft-anything)
  (MIT OR Apache-2.0), run inside OmniForge. A model studies the original page and builds it, OmniForge measures how alike
  the build is, sends the differences back, and keeps the best round. Each round's files are in History. Likeness is
  measured from HTML and CSS (text, headings, section order, navigation, colours, fonts, controls, media), **not pixels**.
  **V** `craft.test.ts`, `e2e/craft.spec.ts` with a scripted model; **U** with real models.
- **Craft Anything itself** (Mac app): if you have installed `craft-anything-cli`, the bridge runs `craft-anything-cli
  rebuild` and streams its output. OmniForge does not install it. **V** `packages/server/test/craft.test.ts` with a fake
  CLI; **U** with the real CLI.
- **Orchestrator tools in AI Chat:** `list_stacks`, `stack_guide`, `compare_investigations`, `run_code` (Code Runners;
  compiled languages go to Compiler Explorer only with consent, never in local-only mode), `fetch_reference_repo` and
  `read_reference` (GitHub reference packs), `scan_workspace_secrets` (values redacted) and `scan_workspace_dependencies`
  (OSV.dev). Running code and downloading packs are not given to subagents. **V** `orchestrator-tools.test.ts` (20 tests
  with mutation checks), `e2e/chat-automations.spec.ts`.
- **MCP server:** now 10 read-only tools, adding `analyze_repo` (public GitHub only, fenced as untrusted), `list_stacks`
  and `stack_guide`. **V** `mcp-server.test.ts`.
- **CLI chat delivers files:** a CLI agent (Codex, Claude Code, …) runs read-only in AI Chat, so it is told to deliver
  files as fenced blocks named by relative path, which OmniForge saves and previews, and never to write outside the
  working folder. This fixes "permission denied" when a CLI tried to save a file itself. **V** `composer-sync.test.ts`.

### Single-file HTML and WebAssembly templates

New stacks: single-file custom, WAT (WebAssembly text), TypeScript, WebGPU, WebLLM, three.js, three.js + wasm, and
build-only Rust/Zig/C → wasm. **Custom single file** (Remake and Build Studio) lets you pick languages and frameworks or
**let the AI choose** (it shows the likely pick and why), paste or attach examples, and add references: a GitHub repo
becomes a reference pack, an https page is read when the site allows the browser to fetch it (otherwise it is passed as a
link marked "not read"), anything else is a note.

Live Preview finishes single-file pages: WAT blocks are assembled (wabt) and TypeScript blocks transpiled (esbuild),
both loaded only when needed. Errors show with page line numbers. A page that fetches a missing `.wasm` asks you to attach
it, and **Download single file** gives one self-contained HTML file. **V** `singlefile.test.ts` (core and web),
`e2e/singlefile.spec.ts` (4 tests, under the production CSP).

## 3. Frankenstein Builder

Take features from apps, devices and files, test where the combination can run, and get a schematic and a blueprint
for a brand-new, upgraded app.

```mermaid
flowchart LR
    S[Spec: name, goal,<br/>must-haves, avoid, stack] --> P[Parts]
    I[Investigations<br/>REA / Craft findings] --> P
    D[Devices<br/>Hardware Lab] --> P
    F[Workspace folders<br/>craft/*, blueprints/*] --> P
    P --> M[Compatibility matrix<br/>33 capabilities x 8 targets]
    M --> V[Viable targets]
    P --> C[Clashes]
    M --> T[Transplant plan<br/>foundation, adapters, transplants, verify]
    T --> SC[Schematic<br/>SVG + Mermaid]
    T --> B[Blueprint<br/>Markdown, Mermaid, JSON, AI prompt]
    B --> AI[Build it with AI<br/>AI Chat orchestrator]
```

- **Sources:** investigations (features, endpoints, websockets, technologies), devices from Hardware Lab (by kind,
  transport and mode such as ADB, MTP, PTP, UVC), workspace folders (code scanned for WebGPU, three.js, WebAssembly,
  WebUSB/Serial/HID/Bluetooth, camera, service workers, sockets, file pickers, server, database and on-device AI
  dependencies) and the spec's must-haves.
- **Targets:** Chrome/Edge, Safari, Firefox, Android Chrome, iOS Safari, a single HTML file, a desktop app with a native
  helper, and a Node server. Each capability has a support level (yes / partial / no), a note and an adapter. Needs can be
  "any of" (USB works through WebUSB *or* a native helper).
- **Outputs:** the matrix (with the reason for every "no"), the targets with no blockers ranked by score, framework
  clashes, duplicate features and spec "avoid" hits, a transplant plan, a schematic (dashed red edges need an adapter),
  and a blueprint you can export, save to the workspace or hand to AI Chat.
- **V** `frankenstein.test.ts` (13 tests; mutation checks on the support merge and the Safari WebUSB row),
  `e2e/frankenstein.spec.ts`. The support table is conservative, hand-written data (`core/frankenstein/capabilities.ts`),
  not a live browser-compat feed.

## 4. Looks and export

- **Five moving 3D scenes:** Galaxy, Clouds, Beach, Mountains and Cyber, each with a matching theme (Deep Space, Cloud
  Nine, Coastline, Alpine, Neon Grid) and one-click presets in Settings → Appearance → Scenes. Scenes only use the theme's
  background and accent hues re-lit to equal brightness, behind a scrim, so text contrast is kept. **V**
  `e2e/backgrounds.spec.ts` (checks sampled pixels stay within the allowed colours; it caught the Beach sea rendering
  black), `e2e/backgrounds-webgpu.spec.ts` (all 9 scenes).
- **Export any single piece of work:** a chat (Markdown or JSON), a recorded run (ZIP with transcript and final files), a
  plan, a workspace file or folder, a checkpoint, a Craft result, an investigation or a project. Chats, runs, plans and
  projects can be imported back (History → Import). **V** `exportWork.test.ts`, `e2e/export.spec.ts`.

## Not done, or skipped

- **Desktop bridge binary file read:** the bridge reads files as UTF-8, so a built `.wasm` would be corrupted. Attach the
  `.wasm` in Live Preview instead.
- **AssemblyScript:** not added. It needs a nightly binaryen of about 108 MB, not verified under the app's CSP.
- Nothing here was run against real cloud models, the real Craft Anything CLI, GitHub, Compiler Explorer or OSV.dev:
  tests use scripted models and fakes.
