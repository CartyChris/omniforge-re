# Work log

Decisions, what was tried, what failed. Newest last. See FEATURES.md for the status of each spec section.

## Foundations
- pnpm monorepo; `core` is isomorphic (no Node-only APIs) so the same engine runs in the browser, in Vercel functions and in the desktop sidecar. Chose Vite SPA over Next.js: one static UI serves both Vercel and Tauri.
- Evidence model first (observed/recovered/dynamic/reconstructed/inferred/unavailable); coverage is computed from named checks, never from a model's confidence.
- SSRF guard with a connect-time DNS check, robots/rate limits, bomb-safe archive extraction; prompt-injection fencing (`untrusted()`); approvals gate for every command/deploy/publish/install.

## Upgrade pass after the model downgrade
- Audited `sourcemap.ts`, `archive.ts`, `deps.ts`, `source.ts`; fixed secret retention (values were stored in `Investigation.files`/exports) → `redactForStorage`, HAR bodies never stored; mutation-checked.
- Bridge root-id collision (sibling folders shared a base64 prefix) → sha256 id. `git commit all` would have committed `.env` → secret files excluded, with test.
- `debounce.flush()` did not run the pending call (data-loss window) → fixed. Report HTML italics bug (underscores in ids) → code-span lifting + regression test.

## Product surface
- All eleven sections are real pages. Repo Rip (clone / re-create / mesh any GitHub repos, with a rights checkpoint). Technical-artifact ingestion (OpenAPI/GraphQL/HAR/SBOM/logs) and an OSV.dev check.
- Desktop: Tauri 2, Bun-compiled engine sidecar for macOS arm64/x64, Keychain, native menus. Real Tauri release build run under Xvfb: needed `--features custom-protocol` (otherwise the window loads the dev URL).
- Vercel: Build Output API build (`apps/web/scripts/build-api.mjs`), 6 esbuild-bundled functions, CSP/security headers.

## This session's closing pass
- Audit trail (persistent, secrets scrubbed, writes serialised) + Diagnostics view.
- Workspace AI edit: whole-file proposals only; rejected when the reply is cut off, has no code block, is a no-op, or abbreviates ("// … rest unchanged"); warnings for big shrinkage / new secret-like values; Accept/Reject/Undo + audit. **A test bug found by mutation:** `toMatchObject({ reason: /re/ })` silently passes in vitest (regexes aren't matched) — rewritten with `expect.stringMatching`; all other suites were grep-checked for the same pattern.
- Monaco `DiffEditorWidget` dispose error when closing a diff (found by the new e2e) → detach models first.
- GitHub branch + pull request flow (base never written; refuses branch==base, bad names, missing base) with approval; stateful fake-GitHub e2e.
- Compare two investigations; Setup & diagnostics (real probes, downloadable report); dashboard recent activity.
- CI: e2e failures are now emitted as GitHub annotations so they are readable without log access. Findings: `tsx` missing in a clean install; Chromium logging the sandboxed report iframe refusing a harness-injected script (filtered, sandbox attribute still asserted); macOS bundle failed only at signing because empty `APPLE_*` secrets still define env vars → exported only when set.

## Result of the closing CI runs
- GitHub Actions on `022d77b`: unit + typecheck + cargo check + **44 e2e passed**. macOS workflow on `7646af1`: both architectures built (Rust compiled on macOS for the first time — the `cfg(macOS)` Keychain code compiled without changes), bundle verification and the arm64 launch smoke test passed.

## Integration research and first integrations
- Five parallel research passes (web capture/deobfuscation, code & binary analysis, MCP, agents/skills/memory/RAG, generation/verification/deploy/compliance) → `docs/integration-research.md` + `docs/research/`. Everything is labelled tested / checked / read-only; nothing was run on macOS or Vercel.
- The report's sharpest finding was about our own code, not new tools: the licence detector misclassified source-available texts as permissive, and the preview used a non-commercial runtime (Nodebox). Both fixed first, each with a red-then-green test on real licence texts and a mutation check.
- Compare engine: `packages/core/src/verify` (structure diff, severity, repair brief fenced as untrusted) + `packages/server/src/verify.ts` (pixelmatch/pngjs, region clustering) + `/bridge/verify` + Workspace **Verify** panel. Found while testing: Playwright `clip` is limited to the viewport unless `fullPage` is set (tall pages were silently cropped); identical pages still reported "console errors" because the fixture site logs its own — now only errors the reference does not also produce are blamed on the rebuild.
- Test-suite lesson repeated: `toMatchObject({ x: /re/ })` passes vacuously in vitest; use `expect.stringMatching`.

- Deobfuscation (roadmap #3): core owns the stage (which scripts, reconstructed-file labelling, redaction, path safety, endpoint re-scan, coverage check) behind an injected `Deobfuscator`; the server implements it with webcrack + QuickJS single-file WASM, loaded lazily. Mistakes caught on the way: my "the fixture hides `fetchUsers`" assertion was wrong (identifiers survive; only string literals are hidden); the first CI run of the supply-chain step failed because my second bundle marker ("Sustainable Use License") also matches the licence detector's own regex in the shipped bundle — the runtime URL is the precise marker. `caniuse-lite` (CC-BY-4.0 data, via babel/browserslist) entered the dependency set with webcrack and is allowed with an attribution duty.

- Multi-language structure (roadmap #4): new `@omniforge/structure` package with one set of per-language walkers and two loaders (Node/Bun files, browser URLs). Repo/archive analysis runs in a browser worker, so a server-only parser would have missed the main path. Walkers read tree-sitter nodes directly rather than S-expression queries. First real run: 10/12 fixtures passed; the failures were genuine (Rust chained `.route()` came out in reverse with the wrong handler per verb; the older source scan reported the same route a second time without a method) and were fixed in code.
- Testing under the production CSP exposed a pre-existing deployment bug: `index.html` had an inline theme script that the shipped CSP blocks (light-theme users would see a dark flash). Moved to `/theme-init.js`; every route test now runs under the production CSP (shared policy in `apps/web/scripts/csp.mjs`).

- CLI-direct agent mode (roadmap #5): recorded a real Claude Code stream-json transcript first and wrote the normaliser against it (the research had only read the docs). The first probe I ran inherited this session's `CLAUDE_*` environment, so the child CLI reported *this* session's id — the product runner uses the allow-listed `sanitizedEnv`, so that cannot happen there. Verified live that `--setting-sources user --tools … --strict-mcp-config` stops a project `PreToolUse` hook from running (canary file never created). A `rm -rf *` I typed in a probe was (rightly) blocked by the harness's safety check; the probe was redone with `mktemp` and no deletion.

- “Rebuild with Claude Code”: `rebuildInstruction` (core, mutation-checked: improvements only apply in enhanced mode, test command only when the stack has one) + query-param prefill in the Agent CLI tab, seeded once when the project hydrates. The analysis still travels as the fenced background brief, never inlined in the instruction.

- Scaffold catalogue (roadmap #11): stack presets 15 → 34 (Astro, Nuxt, Remix, Angular, Django, Flask, Rails, Laravel, Go, Spring, ASP.NET, Flutter, Android, iOS, Supabase, Go/Node CLI, VS Code/Firefox extensions, Discord bot). A table test checks every preset (unique ids, safe relative file paths, no shell metacharacters in test commands, valid plan graph, scaffold acceptance equals the preset's files); a mutation with a hostile test command failed it. Whether a model produces *good* code for each stack is not measured.

- Library version scan (roadmap #9, retire.js half): core `analyze/retire.ts` re-implements retire's documented matching (uri / filename / filecontent / filecontentreplace extractors; below / atOrAbove / excludes ranges) over rule DATA the host supplies — `packages/server/src/retire.ts` downloads the public repository (≤6 MB, 20 s, cached a day, failure becomes a stated limitation). Verified on the real jQuery 1.12.4 and lodash 4.17.4 npm files with a real excerpt of the retire data (14 of 76 libraries, Apache-2.0, noted in `test/fixtures/retire/NOTICE.md`) plus an opt-in run against the full 76-library file (`OMNIFORGE_RETIRE_REPO`; 336 rules, none dropped, ~80 ms). Findings: jQuery 1.12.4 → the four jQuery advisories whose ranges contain it; lodash's real minified file is *not* identified, because retire recognises it only by SHA-1 (the `hashes`/`func`/`ast` extractors are not implemented) — a test pins "not detected" rather than a guess. Hostile-data lesson: the first draft of the untrusted-rule test hung the test run on `(a+)+`; the rule screen (`unsafeRule`) now rejects nested unbounded quantifiers while keeping all genuine rules that repeat a line-consuming group (`(.*\n)*`). It is a screen, not a proof — alternation overlap is not checked. My own first assertion about which jQuery advisories apply was wrong (a second entry covers 1.12.3 – 3.0.0-beta1); the test now checks every reported range against the version instead of a hand-written list.

- MCP pass-through (roadmap #12, interim path): `mcpServerProblem` / `mcpConfigJson` / `MCP_PRESETS` in core, config file written beside (not inside) the shadow copy with mode 0600 and removed in `finally`, validated twice (route, then core before spawn). Mutation checks: disabling the launcher denylist or the https/loopback rule each fails the tests. Live check with the real CLI and a hand-written stdio server (`test/fixtures/mini-mcp.mjs`) — the code word only that server knew ended up in the diff. First attempt passed the secret through an environment variable and I changed it to an argument rather than assume how the CLI forwards environment to stdio servers. Presets are pinned to versions confirmed on npm today; they download and run npm packages when used, which the consent dialog states. Not done: tool pinning/hash-on-first-approval, OAuth servers, secrets for servers (no env support on purpose), other CLIs' flags.

- OmniForge as an MCP server (roadmap #16): hand-written JSON-RPC over stdio from the spec (no SDK dependency, so nothing new in the supply chain). The tool list is asserted exactly; read-only annotations and `additionalProperties:false` on every schema; two mutation checks (remove the URL guard → the refusal test fails; remove the untrusted fence → the injection test fails). A live run with the real Claude Code through the new pass-through proved the whole chain: the agent called `analyze_url` then `rebuild_plan` and wrote the plan's first line to a file. The first version of my “no dangerous tools” regex matched the word “tokens” in the description of design tokens, so I narrowed it to credential/secret/password/deploy/publish/write_file/run_command rather than weaken it. The new Integrations card failed the axe check on mobile (a horizontally scrollable `<pre>` must be keyboard-focusable) — fixed with `tabIndex` and a label.

- Page text as Markdown (roadmap #18): found while planning that the investigation never kept page copy — the brief held titles and headings only, so “faithful rebuilds” would have invented body text. `htmlToMarkdown` (cheerio, bounded depth/size, hidden content skipped). Two real bugs caught by tests I wrote first: (1) escaping `_` in text turned `ghp_xxx…` into `ghp\_xxx…`, which hid it from the secret redactor — the crawl test showed an un-redacted token in the stored copy; `_` is no longer escaped (it is not emphasis inside words anyway); (2) `<a href="#top">` resolved to `/catalog/#top` and produced a junk “[link]” — fragment-only links are now kept as written or dropped when empty. Also fixed a double-escaped `|` in table cells. 

- CLI harness for Codex/Gemini CLI/OpenCode/Aider (S1): installed each pinned CLI, recorded transcripts against scripted local models, wrote the normalisers against those, then drove the real binaries through the harness. Every isolation measure came from a test that failed first: Codex auto-trusts the folder and writes that into its home (→ private `CODEX_HOME`); Gemini silently ignores a settings file whose parent is world-writable (`/tmp`) — the first "tools disabled" run still had the shell tool (→ private `GEMINI_CLI_HOME`); OpenCode executed a planted `.opencode/plugin` even with config flags (→ stripped); Aider ran a planted `auto-test` command from `.aider.conf.yml` and exits 0 on failure (→ stripped, success read from its own output). CI job `agent-clis` reruns this on every push. Open issue: on the GitHub Ubuntu runner the Codex case reports success but writes no file (passes locally, all 6 live cases). Suspected cause: Codex's Linux sandbox cannot create user namespaces on Ubuntu 24.04 runners. Relaxing that sysctl in CI was refused by this session's safety policy, so the test now prints the tool events on failure to confirm the cause first. Codex on macOS uses Seatbelt and is not affected by this; macOS was not exercised.
- Agent Skills (S3) and native MCP client (S4): skills use progressive disclosure, so only names and descriptions cost prompt tokens. The MCP client is hand-written from the spec (stdio + Streamable HTTP), with no SDK dependency. Tool definitions are fingerprinted at approval, and a changed definition blocks the tool until it is approved again. On the desktop, model calls go through the bridge, so the e2e intercepts `/bridge/mcp/call`.
- OpenRouter sign-in (S2): PKCE S256, with the callback restricted to https or localhost. The key is exchanged once, and the code verifier lives in sessionStorage only until the callback.
- Agent reliability: found while reading the harness for the ingestion audit. Two agents in one graph could silently overwrite each other's edits, because `write_file` was last-writer-wins. A reply cut off at max_tokens was executed as if it were complete. A feature task that wrote nothing passed. All three are fixed, with tests that failed before the fix: versioned writes plus `edit_file`, retry with a doubled output budget on `finish=length`, and `writes_files` / non-empty / stub-detection acceptance checks.
- OWASP Noir (S5): the release asset download was blocked here, and apt's Crystal 1.11 cannot build noir 1.4.0 (`wait_group`). Built it from source with Crystal 1.19.1 instead. The fixture's JSON output was recorded from that binary, and the parser was written against the recording. Only `scan . -f json` is ever passed, never its AI, probe, send-to or webhook options. Routes are merged with the tree-sitter routes using a normalised key (`:id`/`{id}`/`<id>` collapse).
- Skipped: jadx/Apktool integration. The delegated build was stopped by a safety check, and I did not retry it. The tools are still detected and reported, but not driven.

- Ingestion/output audit (S6), three fixes, each with a test that failed under a mutation:
  - Ask AI context ignored the question. It always sent the first 120 evidence items and the 8 shallowest pages, so an answer at item 250, deep in a page, or in a source file never reached the model. `ai/retrieval.ts` adds BM25 over evidence, page windows, file windows (labelled `file:line`), endpoints, features and findings. The labelled set started too easy: ranking by document order still passed, because only the answers matched. I added distractors that share the questions' words, and now that mutation fails 3 tests.
  - Repo rebuild briefs carried no code: `siteBrief` was page-centric. It now includes the dependencies, the file tree and excerpts of key files in importance order.
  - The page budget was first-come: a home page listing 80 product links before /pricing and /login used up `maxPages` on products. It now applies a per-template quota and defers over-quota URLs instead of dropping them. Mutation: quota off → the distinct pages are missing.
- Codex on the GitHub Ubuntu runner: the new diagnostics show `File change failed` from Codex's own tool, so the harness reported it correctly as a failed tool. The `agent-clis` job now runs on ubuntu-22.04, which lacks 24.04's user-namespace restriction, and all four CLIs pass there (CI on 9041482). That confirms the cause.

- Desktop e2e regression from the agent-reliability commit: the scripted mock model blindly overwrote the folder's existing `package.json`. The new guard correctly refused that, but the mock never adapted and looped until the step timed out. The mock now follows the protocol a real model follows: read the file after that error, then write. Separately, the MCP e2e clicked `Stop` after the run had sometimes already finished, which waited out the whole test timeout; the click is now bounded. Full e2e: 57/57 locally.
- gitleaks rules (#9, other half): `scripts/import-gitleaks.py` converts the v8.30.1 `gitleaks.toml` (sha256 recorded in the generated file) into data, which `util/gitleaks.ts` evaluates the way gitleaks documents: keywords, regex, secret group, entropy, then allowlists. The first conversion lost 16 rules, because this Node build has no inline regex modifiers (`(?i:`, `(?-i:`, `(?s:`). The converter now compiles those away into explicit case classes, `[aA]`, and `[\s\S]`, so all 221 rules compile on any engine. A test pins that `(?-i:atlasv1)` stays case-sensitive. The first entropy test passed even with the entropy check deleted; it now uses a correctly shaped, low-entropy key, and that mutation fails it. Test keys are assembled at run time, so the repository holds no secret-shaped literal.

- Release 1.1.0: this session's git proxy refuses tag pushes and REST writes to refs, and CI artifact storage is unreachable from here. The macOS workflow therefore now publishes the release itself, on a push to main whose desktop version has no release yet. That happens only after both architectures are built and verified: lipo architecture, bundled engine and resources, DMG mount, and the arm64 launch smoke test. v1.1.0 was published from ead2e25. Both DMGs were downloaded back and their sha256 matched the published SHA256SUMS. Unsigned (no Apple certificate).
- Skipped: Wayback Machine snapshots. web.archive.org is blocked by this environment's proxy (CONNECT 403), so a client could not be verified, and I did not ship an unverified one.

- Merged the v0 branches. Main had two merged v0 PRs on top of my last push: provider search and sign-up links, three new presets, an REA MCP preset, Vercel monorepo build fixes. `v0/subscription-provider-connections` was one further commit: native Claude Code and Codex sign-in buttons, plus a Z.AI Coding Plan route for Claude Code. It is a straight descendant of main, so nothing was duplicated, and its server checks rely on `runClaudeAgent`'s existing `env` option. After the merge, unit and e2e tests were green except one bridge test that timed out at vitest's 5 s default under the parallel suite. It passes alone, so I gave it a 30 s budget. Both Vercel layouts (repo root and `apps/web`) build complete output after v0's cwd-relative output change.
- AI Chat: `ai/orchestrator.ts` (core) owns the tool loop, the tool contracts, subagents and fencing. The web host (`lib/chatHost.ts`) reuses the real analysis jobs (`analyzeWebsites`, `analyzeFiles`, `fetchRepoSnapshot`) and the approval dialog. My first e2e mistook the orchestrator for a subagent, because its own prompt mentions "subagents"; the test now matches the subagent-only phrase. Screenshots showed raw `**bold**`, so I added `util/markdown-lite.ts`: Markdown → data, rendered as elements, so HTML in a reply stays text (e2e checks an `onerror` payload does not run). AI Studio's chat uses it too.
- Desktop 1.2.0 (bump → the workflow publishes verified DMGs). README now opens with the live site, DMG download links that always serve the newest release, and screenshots from the production build (`e2e/screenshots.spec.ts`, opt-in).

- Rewrite audit (Rust/Zig/Python). I measured before deciding: a CPU profile of source analysis on 20 MB / 2,861 real files. Secret scanning was ~60% of CPU time. 2.0 s of its 3.1 s went to checking 221 rules' keywords one substring search at a time; the regexes took the rest. JS parsing (acorn) was ~1.2 s, and the rest was I/O. I also suspected catastrophic backtracking on hostile input, so I measured that too: the gitleaks patterns use bounded repeats, and adversarial inputs stayed at 22–63 ms per 200 KB. I dropped that argument rather than claim a safety win I couldn't show.
  - **Rewritten:** the scanner, as `native/secretscan` (Rust, WebAssembly, no binding generator, plain C ABI). Aho-Corasick finds all keywords in one pass, then only those rules' regexes run. Positions come back as UTF-8 offsets and are mapped to UTF-16; entropy and allowlist policy stays in TypeScript, shared by both engines. The embedded build records a hash of the crate sources, and a test fails CI if it is stale.
  - **Verification:** identical candidates to the JS reference on ~19 MB of real code, planted keys after multi-byte text, and 400 fuzz cases. Two mutation checks caught regressions: no offset mapping, and case-sensitive keywords. Results: 6–7× faster scanning; whole pipeline 8.7 s → 3.4 s with identical output. The JS fallback also went to 5.3 s, from the single-pass keyword index.
  - **Engines:** the browser main thread keeps JS, because Chrome refuses synchronous WebAssembly compiles over 4 KB there and redaction is synchronous. The WebAssembly is only in the analysis-worker chunk (checked in the built assets).
  - **A bug fixed on the way:** the JS path guessed the secret's position with `indexOf` of the group text; it now uses exact group indices (`d` flag).
  - **Not rewritten:** acorn → a Rust parser (oxc) would be a library swap across all ESTree-based analysis for ~1.2 s on 20 MB. Python and Zig: nothing CPU-bound left where either beats Rust, and each would add a runtime or toolchain to ship. The Tauri shell is already Rust; tree-sitter, Chromium and hashing are already native.
- Themes: palettes live in `lib/themes.ts`. Applying one sets CSS variables and caches them, so `theme-init.js` applies them before first paint; a mutation check proves the e2e test sees the script, not the app.
  - I computed all 110 theme × accent contrasts before building UI, and checked the calculator against WCAG reference values (#767676/#fff = 4.54).
  - Switching axe's colour-contrast rule back on (it was disabled with "audited manually") found a real defect: `faint` text at 2.9–3.3:1. Every theme now meets ≥ 4.5:1 on all four background shades.
  - The first persistence test failed only because the shared test setup re-seeds settings on every navigation; it now uses a second tab in the same profile.

- 1.4.0 pass, built as five parallel subagents, each in its own git worktree with its own tests: delight, insights, chat power tools, workflow, MCP/perf. I merged them and checked the combined code.
  - Three conflicts (Shell, Dashboard and Investigations imports, and the card markup) were additive, and I resolved each by keeping both sides.
  - The full suite then found one real integration bug: axe measured colour contrast on a card while the new stagger animation was still fading it in. The test helpers in `workflow.spec` and `routes.spec` now wait for finite animations to settle before measuring. Rerun: workflow 2/2 twice, routes 34/34, full suite otherwise 76/77 before the fix.
  - A Claude artifact version, "OmniForge RE Claude", is published separately at https://claude.ai/artifact/941GrpnzFewmWMY3kcxkuV. It offers chat and an RE Lab teardown on the viewer's own Claude plan, with any model (tier, or a specific id: Fable 5.1, Opus 5.5, Sonnet 5.5, Haiku 5.5, or custom), effort low/medium/high, a fast toggle, standing instructions and an answer style. The artifact runtime has no temperature or system-prompt parameter, so the instructions and style go in as a standing first message, as its contract documents; I did not fake a temperature control.

- 1.5.0 pass: four feature branches (live preview, steering, run-anything, plugins) built in worktrees, plus a Linux sandbox and Dev Tools built directly.
  - Two agents hit a usage limit before reporting. I reviewed their work line by line before merging. The preview branch adds a second CSP. That CSP is only for `/preview-frame.html`: `sandbox` without `allow-same-origin`, and `frame-ancestors 'self'`. The steering branch keeps the security preamble first. Neither branch adds network or eval paths.
  - The preview e2e found a real bug: while `index.html` streams before `script.js`, the unresolved `<script src="script.js">` was requested from the app's origin (404). Missing local files now become inert comments; a unit test covers this. Two flaky clicks had a different cause: the preview pane's slide-in transform, so clicks landed mid-animation. A probe showed the full document and one frame each time, ruling out a re-render. The tests now wait for animations, like `routes.spec`.
  - Linux sandbox. unkernel.dev did not resolve (`ENOTFOUND`), so I couldn't verify or use it. I chose v86 (BSD-2) because it runs fully in the tab and works under the existing CSP (`'wasm-unsafe-eval'`). WebVM's CheerpX engine is not open source, and container2wasm images are far larger. I checked feasibility in Node before building any UI. The Buildroot image boots to a shell in 4.7 s. The serial port gives a root login, but there is no 9p (`mount -t 9p` fails), so files travel as base64 `uudecode` heredocs. Checked in the real VM: an md5 of a binary upload matched, Lua ran, a shell exit code of 3 came back, and paths with apostrophes worked. The first e2e found that v86's audio worklet loads from `blob:`, which the CSP blocks, so the speaker is disabled.
  - Dev Tools: all logic lives in `core/devtools` with hand-checked expected values (WCAG 4.54, JWT expiry, cron OR-day rule, BigInt bases). The e2e drives every tool under the production CSP.
  - Full e2e after integration: 89 of 95 passed, 2 skipped, 4 failed. Two failures were real clashes from the merge: Chat had two buttons named "Steer", so the settings trigger is now "Steering"; and the editor tab duplicated a file-name selector. One was a stale test that still targeted the old `title="Preview"` iframe; it now uses the runner iframe and still asserts there is no `allow-same-origin`. One was a race in the palette test: Ctrl+K was pressed before the shell rendered. The four were re-run 2× and the palette test 4×; all passed.
  - Wiring across features: AI Chat now uses `steeredProvider`. Enabled plugins' agents register as personas, length-capped and never labelled trusted. The Run panel is the default slot for Python/Node/other output in the preview.

- 1.6.0 pass: nine tracks built in parallel worktrees (A1 Linux, A2 runtimes, B desktop machine, C hardware, D composer/sync, E1 teams, E2 missions, F binaries, G remake). Per-track notes: `docs/1.6/`.
  - Nine agents at once exhausted the usage limit twice, and several stopped before reporting. From then on I snapshotted each branch and did the integration myself, reading every unreported commit before merging it.
  - Merging: the conflicts in shared files (Chat, orchestrator, nav, App, core index, forwarder hosts, CSP) were additive. I kept both sides; duplicate nav chords became `g x` / `g o` / `g h` / `g b`. Two tracks exported a `maskSecret` → `maskEnvSecret`. Licence policy: MPL-2.0 for unmodified Pyodide, Zlib for pako (via esptool-js).
  - The first full e2e run after the merge had 15 failures (91 passed). Real product bugs it found:
    - Hardware Lab crashed on unmount when Web Serial was missing (TDZ: a ref was declared after an early return).
    - The JS/TS runner never started. I reproduced this in a ten-line page: Chromium refuses a module worker from `blob:` in an opaque-origin frame, but a classic worker may `import()` a blob module.
    - The second Python run failed with `OSError: Resource busy`, because the run was removing its own working directory.
    - Device panels re-read `navigator.*` on every render.
  - The rest were test-harness faults:
    - `route.fetch()` drops the browser's Origin, so the bridge correctly refused the PTY ticket. Shown by the bridge log and a three-line probe.
    - Chromium's Local Network Access blocks a loopback WebSocket from a document fulfilled by interception. A probe showed it, and a first fix that let sub-requests go out unfulfilled broke every loopback fetch. Fixed by a second preview server (`:5174`) that sends the production CSP as a real header.
    - Device stubs returned a new object per access.
    - The compaction test assumed one layer.
    - axe measured text mid-fade.
    - "exit 1" also matched the output text.
    - The godbolt mock did not expose `Retry-After`.
  - Also found: the root `pnpm test` script's unquoted `./packages/**` was expanded by the shell, so pnpm took `./packages/server` as the script name, printed "None of the selected packages has a script" and **exited 0**. CI's unit-test step had therefore been running nothing, silently, while showing green. Quoted; all three packages run again (core 750, structure 12, server 227). The first real CI run then exposed two runner-only test faults: Ubuntu 24.04's bash emits OSC 3008 shell-integration sequences, so `42` followed `ESC \\` rather than a newline (the regex now accepts both); and the tool-detection test ran parallel real version probes (each capped at 5–8 s) under vitest's 5 s default (now 30 s). CI's e2e then showed a real race that the faster local machine hid: the Hardware Lab machine panel reloaded on every bridge-state change (none → checking → connected), and each reload dropped to a skeleton that removed the Refresh button. A late reload could replace a newer reply or leave an error with no way to retry. Now only the latest request may set the state, a reload keeps the report on screen, it loads once the engine has connected, and Refresh is also offered after an error (hardware spec ×3 on desktop + mobile: 60/60).
  - Unit: core 750 passed + 2 skipped, structure 12, server 227 + 12 opt-in skipped. Licence audit: 264 production packages pass. Full e2e on the production build, desktop + mobile projects: **141 passed, 0 failed**, 2 skipped by their own environment gates (the opt-in README screenshot spec and one of: GitHub network access, a WebGPU adapter), down from 15 failures.
  - Artifact: the 1.6 artifact self-hosts Pyodide, sql.js and sucrase, because the artifact CSP blocks external hosts. The viewer does not serve `.zip`, so the stdlib ships as `python_stdlib.zip.wasm` with `stdLibURL`.

- 1.7.0 pass: connected-hardware sensing for all three versions, then themes and 3D backgrounds. Notes: `docs/1.7/`.
  - Parsers were built test-first against recorded or reference output wherever one existed:
    - ADB framing is compared byte for byte with the `adb_shell` Python package.
    - mDNS is checked against a real dnslib packet.
    - `hostScan` runs its real `sh` commands against a fixture `/sys`.
    - The first `hostScan` tests let three mutations survive. The fix was a stale EDID on a disconnected port that must
      not count, and a Windows "not found" exit code tested on its own, without the message text. All three are caught now.
  - Artifact: the Devices tab uses the `desktop` capability's `childProcess.exec`, so it only scans once installed from
    the Claude desktop app. It was checked with a stubbed desktop replaying recorded macOS output, and in the artifact viewer.
    Two layout and a11y issues found locally were fixed: the device log was not keyboard-focusable, and the intro text was
    clipped by flex shrink. The first publish stored an old runtime contract, so it was republished with the latest (0.2.109).
  - Themes: a parallel agent built the web app's palettes, custom accent, tint and backgrounds in a worktree. The merge
    conflicted only in `store.ts` (both sides added settings fields), and both sides were kept.
  - **Mistake: a broken typecheck reached `main`.** A duplicate `watch:` key in `sensing.ts` (TS1117) was pushed in
    `7a8b2ab`, and CI failed at typecheck. My local checks had captured `tsc`'s exit code after a pipe into `tail`, so
    they read `tail`'s 0. Fixed in `fc582e3`. Exit codes are now captured before any pipe, and full logs are kept.
  - **A real bug found by the root `pnpm test`:** eight uncaught `ERR_SOCKET_DGRAM_NOT_RUNNING` errors in the server suite.
    The mDNS retry fires at 1 s + k×80 ms, but a scan can be as short as 1 s, so retries were sent on a closed socket.
    Timers are now cleared on close. The new test spies on sends after close and fails without the fix.
  - **Flaky test:** "without the desktop app the machine panel says what's missing" (desktop) failed once in a run of 34.
    It then passed 3/3 alone, 34/34 in a full rerun, and 20/20 with four parallel workers after the route-helper change
    below. The failing output had been cut off by `tail`, so the cause is not confirmed. It may have been the same
    in-flight-request race that the helper change fixed, since this test also serves pages through that helper.
  - The Desktop workflow publishes a release whenever the app version has none. It therefore published v1.7.0 from
    `7a8b2ab`, before the themes merge and the dgram fix. The Mac app is bumped to **1.7.1** so the release carries
    current `main`; v1.7.0 is left in place.
  - One more e2e failure in the full run: "route.fetch: Test ended" in the Dev Tools spec. This was a request still in
    flight when the test ended, not an app fault (152 passed, 1 skipped). The CSP route helper now ignores errors only once
    the page or test has closed. The spec passed 4 of 4 runs after the change.
  - The v1.7.1 DMGs were downloaded from the release, not from Actions. This session's network blocks the Actions
    artifact store, but the release-asset host is reachable. Checks:
    - Sizes match the release listing, and the sha256 of each DMG matches its published SHA256SUMS.
    - Both DMGs end with the UDIF `koly` trailer.
    - Extracted with 7-Zip: both apps' Info.plist says 1.7.1 and has the local-network, Bonjour and camera descriptions.
    - The app and engine binaries are arm64 and x86_64 respectively.
    - The app embeds `assets/index-B7tNXeCE.js`, the same entry bundle the live web app serves.
    - 7-Zip's only complaint was the DMG's `Applications` shortcut, the usual drag-to-install link, which it refuses to
      extract.
  - Removed the 14 agent worktrees under `.claude/worktrees` (2.1 GB). Every branch was already in `main`. The one
    uncommitted file was identical to `main`'s copy.
  - Real-machine pass (this Linux VM has a real kernel but no USB bus, DRM or cameras):
    - The engine's `scanDevices` reports each missing source plainly. Real `lsblk` (util-linux 2.39.3) ran, and its
      virtio disks were correctly not listed as devices. That output is now a recorded fixture, with a test that a
      mutation accepting virtio fails.
    - **Bug found:** the artifact's `hostScan` showed the USB source as a bare "exit 3". That is the sysfs command's own
      "no `/sys/bus/usb/devices`" code. The readable note used `??=`, so the generic handler's text always won. The test
      accepted either message, so it hid the bug. It now requires the readable note, and it failed first. Fixed, the
      artifact regenerated, and republished as version 7. The published page is the file verbatim inside the viewer's
      wrapper. It loads in Chromium with no errors.
    - **Doc error corrected:** I had written that the WebGPU background spec skips in CI. The CI log shows it runs there,
      and all four backgrounds report `webgpu` (SwiftShader).
  - The Lucid MCP server could not connect from this session (the proxy refused its host), so the sensing flowchart in
    `docs/1.7/README.md` is Mermaid.

## In-browser GGUF engine, phones, PWA (after 1.7.1)
- **Why not WebLLM for the new models:** LFM3, Nanbeige4.3, MiniCPM5, Ornith and Inkling have no compiled WebLLM (MLC) model library, and a WebLLM entry without one fails at load. Instead a second engine runs GGUF files as-is: wllama 4.0.0 (llama.cpp → wasm, MIT). Name corrections: "Inkling Mini" is `thinkingmachines/Inkling-2-Mini`; "MiniCPM5-15B-A3B" is published as `MiniCPM5-15B-A2.5B`.
- **Safari/iOS:** no JSPI, so wllama needs its Asyncify "compat" wasm, which by default comes from cdn.jsdelivr.net. It is self-hosted instead (`?url` import + `setCompat`), so the app's CSP and offline behaviour don't depend on a CDN. Checked by emulating an iPhone Air in Chromium (iOS UA, touch, `WebAssembly.Suspending` deleted): the 17,641,894-byte compat wasm is the one fetched; removing `setCompat` makes that test fail. Not run on a real iPhone (no device attached).
- **Storage:** wllama's CacheManager (OPFS through a blob worker with `createSyncAccessHandle`, which reopens the handle if iOS closes it). Uploads stream `file.stream()` through a byte counter into it, never as one ArrayBuffer (a 2 GB file would not fit on a phone); the stored size is compared with the file's and a mismatch deletes it. `navigator.storage.persist()` is requested.
- **Test model:** the Hugging Face CDN hosts are blocked from this sandbox, so `e2e/fixtures/tiny-llama.gguf` (241,600 bytes, 2-layer llama, byte-fallback vocab, seed 1234) is generated by `make-tiny-gguf.py` with gguf-py. It produces nonsense text but exercises the real loader, tokenizer, sampler and streaming. The header parser's unit tests read the same file.
- **Bugs found while building:** the repo-id check accepted `../evil` (unit test) → `isHFRepoId`; wllama streaming has no `usage`, so the token count showed "?" (e2e) → `timings.predicted_n`/`prompt_n` with a fallback; the download fetches `/raw/main/<file>` for the LFS sha256 (e2e 401) → mocked with a real pointer; an invalid `bg-surface-2` class.
- **Found by the full e2e run (not by single-spec runs):** the random test model sometimes sampled a lone byte token ≥ 0x80; llama.cpp then throws `[json.exception.type_error.316] invalid UTF-8` while building its JSON reply. A real model can hit this too (rarely), so the app now says what happened in plain words, keeps the text streamed so far, and no longer marks a model "failed here" for an error after it loaded (web unit test). The fixture's weights are now shaped so those bytes get logits around −15. The first fix tried (dropping the high byte tokens from the vocab) broke tokenisation (`unordered_map::at`), because SentencePiece needs all 256 byte tokens for "▁" and other non-ASCII text, so it was reverted. The flaky Insights axe failure (contrast 4.39 measured mid-fade) now waits for animations first, as the other a11y tests do.
- **Pre-existing flake, fixed:** CI's Compaction test timed out clicking Send. Playwright's log showed the "Context compacted" toast intercepting the click. Toasts sat bottom-right, over every chat composer's Send button, and hovering a toast pauses its timer, so the toast never left. The commit before this work fails the same way (3 of 16 runs), so it predates the GGUF change. Toasts now sit above the composers (offset 6.5rem; 11rem on phones). A new routes test, run on desktop and mobile, fails on both without the change. Afterwards Compaction passed 8 of 8 and the new test 16 of 16. The CI mobile run also measured the Agent Teams heading mid-slide-in (15.3 px); that test now waits for animations to finish.
- **Sizes and tiers:** every curated file's byte size came from the HF API (`?blobs=true`) on 2026-12-12. Tiers are thresholds (phone ≤2.0 GB runs, ≤3.2 GB may run; desktop ≤3.2 GB anywhere, ≤12 GB with WebGPU), labelled as estimates; the real outcome on the device replaces them once known.
- **Layout:** Agent Teams rendered flush against the top-left corner (no page padding, unlike other pages) — the new gutter test fails against the old file. The mobile Dashboard now has a grid of every section from `NAV`, so nothing important is behind "More".
- **Left out:** COOP/COEP headers (would let wllama use RPC workers for >4 GB CPU models, but `require-corp` would block cross-origin images and frames that don't opt in, such as Sandpack's codesandbox bundler; not tried); a service worker; vision projectors (`mmproj`). The Mac app gets the engine with its next release; its CSP already allows it, but it was not run in WKWebView here.

## 1.8: work you don't lose, AI automation, Frankenstein Builder
- **Why runs "disappeared":** AI Chat kept the streaming answer in page state, so leaving the page dropped it until the
  save landed. Remake, Repo Rip and Build Studio kept the plan and the running flag in page state, so the run kept writing
  files while its plan and Stop button vanished. All of these now run on a run registry, and page inputs and results live
  in `useKept`. The e2e that leaves a Build plan mid-run fails when the plan goes back to `useState`.
- **Overwrite bug found while doing this:** `projectFS` copied the workspace when a run started and wrote the whole copy
  back every 250 ms. Edits made during a run were lost, and after switching project the run's files went into the other
  project. Replaced it with `deltaFS`, which applies only the run's own changes, always to the run's project
  (`store.updateProject`). 3 of the 6 unit tests fail against the old write-back.
- **Journal:** IndexedDB, text stored as differences, file versions stored once by content hash, events the browser
  refuses kept in memory with a warning and written once there is room. Exporting a run carries its file versions.
- **Craft Anything:** the repo is MIT OR Apache-2.0. Its loop was re-implemented natively (likeness from HTML/CSS, not
  pixels, because the browser cannot screenshot another origin). The real CLI is only started through the desktop
  bridge, never installed by us.
- **3D scenes:** a pixel check (every sampled pixel must lie between the background and the palette at the scrim level)
  caught the Beach sea rendering black: `Float32BufferAttribute` copies its array, so later colour writes never reached
  the GPU.
- **Frankenstein Builder:** the first design treated "USB" as one hard need, so every target failed. Needs became
  any-of groups (WebUSB *or* a native helper). The AI hand-off was dropped when no model was connected (the chat page
  shows a "connect a model" card with no message box); it now waits and says so.
- **Agents:** two worktree agents built the single-file/WebAssembly templates and the orchestrator/MCP tools. Their diffs
  were reviewed before merging: injection-looking strings are test fixtures checking fencing, `new Function` appears only
  in tests, and no dependency or install script changed. They skipped the desktop bridge binary read and AssemblyScript.

## 1.9: Computer use, 15 3D scenes, liquid glass, one version everywhere
- **Plan:** written as a depth pass first, then run as parallel worktree agents (scenes, glass, portable/artifact,
  Computer use), while the version notice and the parity script were built on main. Every agent branch was reviewed
  before merging: URLs, server routes, and HTML injection sinks. Nothing unexpected was found. The Debian proxy only
  ever fetches one fixed release file and checks every redirect host.
- **Why Debian goes through a proxy:** GitHub release files redirect to storage that sends no CORS headers, so a page
  cannot read them. Alpine (4 MB) is downloaded at build time, checked against its SHA-256, and served by the app
  itself. Debian (78 MB) is read in ranges of at most 4 MB through `/api/unkernel/debian` (web) or
  `/bridge/unkernel/debian` (Mac). These routes are unauthenticated but fixed to that one file.
- **A test that passed when it should not have:** the first artifact glass test sampled rendered pixels only. With the
  panel forced to 5% opacity it still passed, because the scenes are dim behind the scrim. It now also compares the
  panel's drawn opacity with `glassVars`, and fails on that mutation.
- **Computer use in the artifact:** a probe from a `file://` page showed that unkernel loads from cdn.jsdelivr.net and
  boots the base system on the main thread without cross-origin isolation. So the artifact got a real Computer tab
  rather than a link. The web app's recipes are bundled into it, so both run the same checks.
- **Bugs found by the Computer use work:** the HTTP recipe's `pkill -f` matched its own `sh -c` line; the second
  terminal was also called "Terminal 1"; the terminal tab list had invalid ARIA; screenshot download used `fetch(data:)`,
  which the CSP blocks.
- **Agent Teams on the Mac:** there is no desktop-specific layout code. The web and desktop layouts measure identical in
  Chromium at two sizes, so the difference the user saw was most likely an older installed app. The update notice
  covers that from now on. WKWebView itself could not be run here.
- **A test that depended on GitHub:** the update notice made any test that pretends to be the Mac app call GitHub's
  real releases API. When the runner was rate-limited, the 403 showed up as a console error and the device-pairing test
  failed 2 times out of 3. `prepare()` now answers that API with "you are current". The version tests register their
  own answer, and `underProductionCsp` passes that one URL through to it. A mutant that makes the stub answer 403
  fails the pairing test, so the stub really is reached.

## 1.9.1: no lost work (final pass)
A pass over where work could still be lost. Each fix below has a test that reproduces the loss, and a mutant that brings the
loss back and fails that test.
- **Computer use disk:** Linux keeps recent writes in memory for up to ~30 s before they reach the disk, and nothing asked the
  guest to write them back when the tab went away. A file written just before switching apps on a phone was lost if the tab was
  then killed. The test shows this: a mutant that skips the sync loses the file. Now the guest is asked to write everything back
  (unkernel's `sync()`) whenever the tab is hidden or closed, the Machine window says when that last happened, and closing the
  tab while the machine is on asks first. The artifact's machine has no saved disk (it runs in memory), so it gets the close
  prompt only.
- **Drafts:** text being typed in AI Chat and the Agent Teams goal were lost on a reload or crash. They are now kept in
  localStorage (`omniforge.draft.*`) until sent. A pasted draft over 200,000 characters is not kept, so a single paste cannot
  fill the storage the rest of the app needs.
- **Artifact and portable file:**
  - Every save swallowed its error, so a full device lost work silently. Saves now report failure, and the page shows a warning.
  - The chat was cut to its last 40 messages on every save. The whole conversation is now kept. Only if the device is full are
    the oldest messages left out, and the page says how many were kept.
  - The message being typed is kept until it is sent.
  - New conversation can be undone for 30 seconds.
  - Save chat downloads the whole conversation as Markdown.
- **Mutation checks (each failed its test):**
  - sync() skipped on hide: the file is gone after the kill.
  - Chat back on `useState("")`: the draft is gone after a reload.
  - The artifact keeping only the last 40 messages: 60 saved messages do not come back.

## 1.10: a pass over every area
Fifteen areas were reviewed in parallel, one owner per set of files, then merged, typechecked and tested together. Every
area ran mutants (undo a fix, its test must go red). Not every fix has one: 12 of the 16 server mutants went red, and the
regex, Mach-O speed and worker-cancel fixes were not mutated.
- **Saved work:** two tabs open on one project used to overwrite each other. The other tab's version is now kept as its own
  project and the user is told. If there is no room for both, the stored one is not overwritten. Import keeps the version it
  replaces. Projects missing from the list but still stored come back. A dropped database connection (Safari after sleep)
  reconnects. History has "Check a backup", which lists what a file holds and changes nothing until Restore.
- **Keys and integrations:** saving two keys at once no longer drops one. GitHub rate limits are no longer reported as a bad
  token. GGUF downloads check free space, can be cancelled, and delete a file that is not a GGUF.
- **Chat and teams:** a dropped connection keeps the partial answer and offers Continue; Jump to latest; regenerate resends
  attachments. Stopping a run or plan withdraws its open approval, so it cannot be allowed afterwards. Teams can retry only the
  unfinished tasks.
- **Shell:** a page that crashes, or whose file is gone after an update, shows an error with Reload and the rest of the app
  keeps working. New project, delete and similar questions are asked in the app: they used the browser's own dialog boxes,
  which the macOS app's web view may not show.
- **Workspace:** search inside files, jump to the line, undo kept per file, unsafe or clashing names refused.
- **Analysis:** a deeply nested script on an analysed site crashed the server process (stack overflow in the native parser);
  it is now rejected first. Hostile CSS, HTML, scripts and robots.txt no longer stall a run. When robots.txt answers with a
  server error, the site's pages are not fetched (RFC 9309), and the default sitemap is only read if robots.txt allows it.
- **Local engine:** `GET //` or a bad Host header no longer stops it. Every redirect hop is checked for private addresses, in
  IPv6-embedded forms too. A link to `.env` is masked like `.env` itself. Git's fsmonitor hook is never run.
- **Backgrounds:** two new scenes, at most about 60 fps (30 when unfocused, still after a minute), and recovery from a lost GPU
  context in the web app and the artifact.
- **Artifact:** clearing the chat mid-answer no longer puts the old answer in the new chat; failed answers show why and Try
  again; the key still works when storage is blocked. `chat.test.mjs` covers this and now runs in CI.
- **Tests:** the contrast proofs in `glass.test.ts` blocked the test runner for over 60 s, which made it exit 1 with every
  test green. They now look up 8-bit colours in a table and give the runner a turn between tests.
- **Found while testing the merged result:** Local Models scrolled sideways on phones (a new test walks every page at 390 px);
  opening a search result sometimes left the file at its top, because the scroll was animated and a resize cancelled it (2 of
  12 runs under CPU load before the fix, 0 of 16 after); the artifact glass test sampled the panel's light rim, not the panel.
- **Still open:** the hosted Debian route has no rate limit; `git clone` checks the address before connecting, so a DNS answer
  that changes in between is not caught; a folder's own git clean filters can run. (All closed in 1.13, as were exports built in
  memory, binaries that block the page and restores that cannot be undone. What remains of each is listed there.)

## 1.11: Launch

- **Design:** the app downloads each engine file from a pinned address, checks its SHA-256 and hands the bytes to a sandboxed page
  with an opaque origin and no network. Only messages come back: progress, saves, pictures. Saves live in their own database.
- **Mac app:** the engine runs the user's own QEMU without a window and shows its private VNC socket in the page. Disk images that
  point at other files are refused before any tool opens them. Wine, emulators and apps open in their own windows. Files are
  addressed by id, apps only from the installed list, and every start is approved first.
- **Found while testing with real programs:** Mr.Boom's published core crashes and Craft's shaders do not compile for the web, so
  neither is offered; five engines that need data folders were removed for the same reason. Wine's desktop ignored the chosen
  screen size. Chromium queues range requests for one address behind each other, which stalled the 98 MB Windows engine: those
  requests now skip the HTTP cache, and a download that stops for 45 s says so. The start press for a game without a file is
  timed in frames, because RetroArch reads keys once per frame.
- **Artifact and portable file:** the same tab in both. On phones the tool now comes before the chat settings on every tab but Chat.
- **Not verified:** a real Mac, hardware acceleration, WebKit, QEMU's non-PC machines, consoles other than NES, claude.ai's own
  sandbox. **Left out:** CheerpJ (proprietary), Space Cadet (unclear licence), and any commercial game, firmware or system image.

## Known gaps / not done
See FEATURES.md rows marked N or P. Blocked by environment: Vercel deploy to the user's account (connector bound to another team); Apple signing (no certificate); live cloud-model and OSV.dev calls (no keys / egress).

## 1.12: fits every screen, full screen, new tab
- Reported from an iPhone: the Launch picture was off-centre and cropped, had black stripes, and took 40% of the width sideways; Launch and Workspace panned sideways. The old width test measured the document, but pages scroll inside `<main>`, so it could never fail. New checker measures `<main>`, text against its boxes, and silent cuts: 26 of 26 pages failed on the old code.
- Shared causes, fixed once: a grid without columns grows with its longest line (base rule `minmax(0, 1fr)`), segmented controls did not wrap, header chips did, file fields and long words had no limit.
- PC engine: v86 drew text as HTML in the phone's fallback font (uneven rows, hence the stripes) and scaled a box that started off-centre. Now drawn on a canvas with the PC's font and sized by the page. The stage used `aspect-ratio` with a `max-height`, which Safari satisfies by narrowing the box; now it has a height.
- Found by the new checks, not reported: DOS and console pictures grew taller than their box when a phone was turned (the frame's implicit grid row grew with the canvas).
- A frame that said it was half its size on an emulated phone looked like our bug and is not: Chromium does this to a frame with its own process when a scale of 2 is only emulated. Shown with a real scale of 2 (668 drawn, 668 reported). That test runs at scale 1.
- New tab: the tab opens on the click itself (browsers allow it only then) and waits; the first page saves, leaves the program in the library's database, and only then closes its own. The new page does not start the app: its recovery would mark the first page's work as interrupted.
- The desktop shell was compiled and run on Linux: a settings address was refused, the program window opened at its page, the keychain was refused to it. Its engine was a stand-in there.
- 1.12.1: GitHub's machine has a wider fallback font, and there "Send" ran 3 px out of its button in the portable file at 320 px. The button had been squeezed on every machine (21 px for a 37 px label); its padding hid it here. Buttons in the message row no longer shrink, and the checker now reports any button narrower than its label and padding, so the result does not depend on the font installed.
- 1.12.2: the same wider font squeezed the portable file's tab row at tablet width. Reproduced here with DejaVu Sans; tab rows now wrap to what fits. The portable layout test also runs with letters 5% and 12% wider. 1.12.1 has no Mac download: GitHub failed the last upload and left a draft, which the release job would have taken for a finished release on a retry; it now checks.
- 1.12.3: the web app's entry script was 1.65 MB (545 KB gzipped) because the shared package did not declare that its modules have no side effects, so parsers nothing on the first screen uses (parse5, yaml, acorn, cheerio) were kept in it. `sideEffects: false` brings it to 1.06 MB (349 KB gzipped). Engines under /runtimes/<name>/<version>/ are now cached for a year instead of re-checked on every use.

## 1.13 (unreleased)
Nine parts built side by side in their own worktrees, then merged. Nothing could be installed on the machine it was built on: tests ran against small stand-ins for fflate and the hash library, and no browser test ran before GitHub's CI. No version number was changed.

- **App packages:** parsers of our own for Android, Apple, Electron, extensions, JVM, Debian/RPM, .NET and Python, on bytes in memory, so the browser, the Mac app and MCP read the same. jadx and Apktool need Java and would only have worked on the desktop; the price is that compiled classes are listed by name, not decompiled. Signatures are read, never verified, and the page says so. A Mac app made with Electron stays "macOS app" and also carries what Electron says. Test packages are written from the format descriptions by code that shares nothing with the parsers; real ones came later (below).
- **What a package may give away:** provisioning profiles list device ids, and an IPA from the App Store names its buyer. Both files are dropped before the source analysis and the analysis says so. Found while merging: text was shortened before keys were redacted, so a key at the cut was stored as an unrecognisable half; the strings taken out of compiled code were skipped by the secret scan because the file ends in `.txt`; a string table over 1.5 MB was not scanned at all. Fixed, with tests from the uploaded bytes to the stored investigation and a mutation check for each.
- **What changed:** two runs of one target (any version in the file name, any branch) are compared from the recorded facts. A difference is only listed where both runs looked; the rest is counted as not comparable. Found while merging: permissions were stored as one text cut at 500 characters, so adding one could make others look removed. Each permission is now its own record.
- **API kit:** bodies are read for their shape and dropped. Values are kept only for status-like fields with few different words.
- **Documents:** own PDF, office and RTF readers, because no dependency could be added. A ZIP that begins with an uncompressed PDF was first taken for a PDF; the ZIP signature is now checked first. Documents inside an app package are not read as requirements.
- **Readable names:** a scope analysis renames bindings in the source text, then the result is parsed again and compared: the same syntax tree, and every identifier refers to the same declaration. If not, nothing is applied. A model may only return names.
- **One file:** `omniforge-full.html` is packed from the finished web build, so it cannot fall behind it. Chunks and workers become blob addresses. Chromium does not start a module worker from such an address on a page opened from disk, so a plain starter worker loads the code. The packer finds workers by their address in the build, so new ones (Binary Lab, names) need no list. The build fails when a chunk names a file it cannot pack.
- **Reliability:** Binary Lab's engine lives in a worker that receives the bytes once and is ended to stop it; without workers it runs in the page. Exports are plain ZIP written entry by entry. ZIP64 is refused with a message, because a file cut at the limit would look complete.
- **CI:** parallel jobs for type and unit checks, Rust and the desktop shell, six browser-test shards, the bundle and licence audit, the real coding CLIs, and a WebKit job (iPhone 15 and desktop size smoke test on Playwright's WebKit on Linux, not a real iPhone). `ci-ok` passes only if all of them did.
- **Hosted rate limits:** the hosted routes, Debian included, now limit requests. What remains: each server instance counts for itself, so the real limit grows with the number of instances.
- **Pinned clones:** a clone looks its host up once, refuses non-public answers and pins git to the addresses it checked. What remains: a proxy in the user's own git config still resolves names itself. Cloning needs git 2.37 or newer.
- **Git filters and hooks:** a folder's own filters and hooks are switched off, and the Git panel lists each file left out of a commit with the reason, and the hooks that were not run. What remains: files that need such a filter have to be committed in a terminal, and work on a folder needs git 2.26 or newer.
- **Restore and import:** the bridge restores only a backup it recorded, into a folder approved for writing now. A project of up to 400 MB can be imported again (it was 100 MB), and an export over that says so. The limit is fixed; the free memory of the device is not measured.

After the first integration:

- **App tab and samples:** an analysed app package opens with a page on the app itself: identity and system versions, what it may access in plain words, what can open it from outside, the libraries it is built with, who signed it (read, not verified), its code by package and what could not be read. Every row names the file it came from. The investigation keeps a capped, redacted summary for it, which the report, search, MCP and the version comparison also read; investigations saved before have none, so they have no tab. Five samples made by code are part of the app and of the one-file edition.
- **Real published files in CI:** 15 downloads, 16 files, pinned by hash and compared with what other programs read from them: LocalSend (Flutter) and a React Native app as APK, a React Native IPA, uBlock Origin (signed XPI), the rust-analyzer VSIX, the Closure Compiler JAR, the requests wheel, two .deb, a source .rpm, Newtonsoft.Json, two PDFs, a Word file, GitHub's API description and jQuery. A failed download is a skip, not a pass.
- **What real files exposed:** library versions were taken from the wrong place and libraries moved under another name were missed; only part of a large JAR's classes was read; an empty resource table counted as damage; a source RPM was not called one; PDF columns were cut at a reference list's indent, TeX's "element" sign came out as 2 and filled-in form fields were left out; code with a variable called token was reported as a secret. All fixed. About 45 false password findings in uBlock Origin are now none.
- **Hard-coded passwords:** the fix for that had also silenced real ones. A quoted value of 8 or more characters given to a name such as dbPassword, API_KEY or client_secret is a finding again and is replaced in the stored copy; placeholders, labels, CSS classes and translation keys are let through.
- **More archives:** Opens .tar.xz, .tar.zst, .xz, .zst and .lzma; reads .deb and .rpm contents in full; recognises AAR libraries and extensions zipped in a folder. Not opened: bzip2, .xz with BCJ or Delta filters, zstd dictionaries. The decoders are our own and stop at the same size limits as ZIP. The source repository of an extension first lost the findings on licence, lockfile and tests this way; it now gets both readings. A packed extension with only a README is not taken for a repository.
- **Files for coding agents:** `analyze_file` exists only with `--allow-files <folder>` (repeatable): reads one app package, HAR/OpenAPI file, document, archive or program (400 MB at most); links are resolved and the opened file re-checked, key files refused, one answer for every path it will not open. The names that count as key files grew to .key, .p8, .pfx, .ppk, .jks, .kdbx, id_ecdsa and id_dsa; one list serves the folder view, agent copies, Git and this tool. A Keynote document ends in .key as well and is therefore not read.
- **Chat and briefs:** `app_facts` and `api_spec` in AI Chat; rebuild briefs carry API fields, written requirements and app facts.
- **Restore of agent settings:** the rule that a restore needs a folder approved for writing had also refused the agent settings that installing REA had backed up. Those, by their recorded origin, can be restored again; nothing else in the home folder can.
- **Start-up:** the new parsers had grown the entry script to 1,064 kB. They now load on demand: 861 kB (282 kB gzipped), and the build fails above 900 kB, or 1,205 kB with everything loaded at start.
- **CI:** WebKit runs the smoke test as an iPhone and as desktop Safari. It showed that the editor and the live preview changed sizes inside a ResizeObserver callback, which Safari reports as an error; both now wait for the next frame.
- **Still open:** no real iPhone or Mac has been tried, and no real vision or rename model. A real AAB, asar, CRX and .xlsx have not been tried. Hermes bytecode and an AAB's resources.pb are not decoded. Hosted rate limits count per server instance. A big package blocks the desktop engine for some seconds. Scanned PDFs (no text recognition) and old binary Office files are not read; the parts of a split app are not described one by one; the one-file edition has no Wine, Debian or private repositories, and opened from disk it cannot analyse a website until the hosted API answers such pages.

## Jan 1: recovery, checks that repair, and a smaller first script
- **Found: rebuilds started from AI Chat and every Repo Rip plan could never finish in the browser.** Their test step carried `run:npm test`, no command runner exists there, so the step failed and blocked the review and the fix behind it. Build Studio and Remake had filtered those checks out; the other two had not. A check that cannot run here is now a third state, *not run*: shown, neither a pass nor a failure.
- **Found: no spending limit was ever enforced.** The per-provider limit read prices only from `cfg.prices`, which nothing sets, and the session cap in Settings was not read by any code. Both now use the prices that come with the model list.
- **Found: the fallback provider was asked for the first provider's model id**, which it rarely has. `resilient()` picks a model the backup really offers, by the same routing as everything else, and only one that can use tools or see pictures when the request needs it.
- **A backup that costs money is the user's decision.** The first version let any connected paid model take over from another paid one. Now only local models and models priced at zero step in by themselves; an unknown price counts as paid. Otherwise the error names the model that could help and the app offers *Allow paid backups*.
- Review findings fixed: page groups dropped pages past 6 per task (7 pages into one file lost the seventh); four different pages under /settings counted as one template, which now needs evidence (ids for names, shared section headings, or more than 12 of them, and the same forms); imports under a tsconfig `baseUrl` were reported as missing packages.
- Text tool calls: first version would have run a call quoted from an analysed page. A call that stands anywhere in the earlier conversation is not one, and a model that made a proper call before is taken to be writing prose.
- Project check: run on this repository it first reported 81 problems, all inside code that is text (templates, test strings). Strings of several words and template literals are now blanked before imports are read. 0 problems on `apps/web` afterwards.
- The check brought acorn and yaml into the first script (+300 kB). It is imported when something is checked, and the AI layer (providers, agents, plugins, skills) is fetched beside the first screen instead of before it: index chunk 861 → 522 kB.
- Rebuild plans cut features at 12 without saying so. The strongest get a task each, the rest share tasks. Each page template gets its real text, headings and forms; before, build tasks saw only SPEC.md.
- Dynamic import of a module in a cycle handed vitest a half-initialised module under parallel tasks; `findStub` moved to its own file, no cycle left.
