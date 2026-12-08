# Track G: Remake (any source, any stack, framework packs, Ship It)

Branch: `worktree-agent-acc822d26dfe66748`

## What was built (user-facing)

### Remake page (`#/remake`)
The page has a nav entry ("Remake", chord `g x`) and is linked from:
- the **Remake** button on an investigation;
- "Remake in another stack →" on Analyze;
- "Advanced build options in AI Studio" on the page itself, which goes to the existing Studio build tab.

The flow has five steps.

1. **Source:**
   - **Website URL** uses the existing crawler job. The page watches the job and picks up the finished investigation.
   - **GitHub repo** uses `fetchRepoSnapshot` + `investigateSource`, with an optional token for private repos.
   - **Existing investigation** comes from a dropdown, or is preselected with `?inv=`.
   - **Files** uses the existing `analyzeFiles`.
   - **Screenshot** sends the image to a vision-capable model. The JSON description it returns becomes an *inferred* investigation (marked as such, with limitations listed). If no vision model is connected, the page says so and the button stays disabled.
   - An optional screenshot of the original can be attached for the side-by-side view.
2. **Target stack:** a searchable gallery with tag chips (all/web/game/mobile/desktop/backend/single-file). Each card shows a preview badge: Live preview / Code Runners / Needs build / Code only. The selected stack's preview note is shown underneath.
3. **Fidelity and features:**
   - Fidelity is one of Pixel-close visual, Functional clone, Modernised or Enhanced. These map onto the existing `REBUILD_MODES` visual/functional/modernized/enhanced. Enhanced requires an improvements list.
   - Free-text notes.
   - Checkboxes for the features to keep.
4. **Framework packs:**
   - Type `owner/repo`, or click one of the stack's suggested repos.
   - A compact, size-capped reference pack is built from GitHub and saved on the device (IndexedDB). It can be attached or removed.
   - The page discloses that it reads public files from api.github.com and raw.githubusercontent.com.
5. **Generate and run:**
   - `buildRemakePlan` wraps the existing `buildRebuildPlan` rather than forking it. It adds the stack guide, the pack passages and single-file rules.
   - The plan appears in the existing TaskRunner, where tasks can be edited or skipped.
   - "Run remake" creates a new workspace project and runs the plan with `runPlan`. `run:` acceptance checks are dropped in the browser, as the Studio build already does.
   - A "Grounding given to the model" card lists every pack file cited.
   - While the plan runs and afterwards, an **Original** pane (the screenshot, or a summary card with title, headings, colour swatches, fonts and page text) sits beside the **LivePreview** of the generated workspace files.
   - When the run finishes: **Open workspace** and **Publish…**.

### Stack catalogue (core `ai/plans.ts` + new `ai/stack-catalogue.ts`)
The catalogue has 64 stacks: all 35 original presets are kept, and 28 are new. Every preset now carries `tags`, an honest `preview` declaration (`live` | `runner` | `build` | `none`, with a note) and `previewable` (true only for `live`). New presets also carry a file layout, version targets, idioms and suggested pack repos.

New presets:
- **Single-file:**
  - one HTML file (inline CSS + JS);
  - one React `App.jsx`;
  - one Vue SFC;
  - one Svelte component;
  - Vue as a single HTML file;
  - Python scripts for Pygame, tkinter and Streamlit (each labelled "runs in Code Runners");
  - one LÖVE `main.lua`.
- **Games:** Phaser 3, Three.js, Babylon.js, PixiJS, Kaplay, Excalibur, Godot 4 (GDScript), Pygame, Bevy, LÖVE.
- **Frameworks:** Solid, Qwik, Preact, Lit, htmx+Go, htmx+Python, Hono/Bun, Deno Fresh, Expo Router, Tauri+Svelte.

`stackGuide(stack)` renders the generation hints into the prompt. For single-file stacks the planner:
- asks for exactly one file;
- does not demand README/test files;
- keeps every later task editing that one file.

Two related preview fixes:
- `detectPreview` no longer hands Solid/Qwik/Preact/Lit JSX to the React previewer. That output is shown as code only, honestly.
- A lone `App.jsx` gets a synthesised Sandpack entry so the single React component previews.

### Framework packs (core `remake/packs.ts`, web `lib/packs.ts`)
`fetchFrameworkPack` makes these calls:
- `GET /repos/{r}`;
- `/branches/{default}`, to get the commit sha;
- `/git/trees/{sha}?recursive=1`;
- the selected files from `raw.githubusercontent.com` at that sha. This avoids the contents API's size limit and most of the 60/h unauthenticated limit.

Selection takes:
- the README;
- root manifests (package.json, Cargo.toml, pyproject, project.godot…);
- `.d.ts` files and API entry files, following re-exports;
- up to 3 docs and up to 4 examples (one per example folder).

Caps: 120k chars in total, 16k per file and 14 files. It extracts an API surface and takes the version from the manifest (falling back to the latest tag). Not found, rate limit and non-GitHub URLs each produce a distinct error.

`packContext` chunks the attached packs and ranks them with the existing BM25 (`retrieval.ts`) against a query built from the investigation and stack. It injects the top chunks, up to a 12k budget, inside an `untrusted(...)` fence. Each chunk is tagged `[pack:owner/repo/path]`, and the model is told to cite those tags in SPEC.md under "References". The returned `cites` drive the UI list.

### Publish dialog (`components/deploy/PublishDialog.tsx`)
Used from Remake ("Publish…") and the Workspace toolbar ("Publish"). It has three tabs:
- **New repository:** the name plus Private/Public. Reuses `publishToGitHub` and its approval prompt.
- **Existing repository:** pick a repo, a base branch and a new branch, then either:
  - **with a PR:** the existing `publishPullRequest`;
  - **without a PR:** the new `publishBranch` → core `github.pushBranch`. It validates everything before any write (branch name, branch ≠ base, base exists, branch does not exist yet). It then creates blobs, a tree and a commit parented on the base head, and does `POST refs/heads/<branch>`. It never PATCHes or PUTs anything, so the base branch cannot move. It has its own approval prompt ("Push to a new branch of X?") and an audit entry ("branch pushed").
- **Deploy:** the existing Vercel and Netlify/static panels, re-exported from Deployments.

Results are recorded in the project's deployment history. Without a GitHub connection the dialog shows "Connect GitHub" instead of the forms.

Not built: AI Studio has no Publish button of its own. AI Studio links to Remake, and its generated files are reachable through the Workspace Publish button, which covers the same files.

## Files touched

New:
- `packages/core/src/ai/stack-catalogue.ts`
- `packages/core/src/remake/packs.ts`
- `packages/core/src/remake/remake.ts`
- `packages/core/test/remake.test.ts`
- `packages/core/test/fixtures/github/zustand.json`
- `scripts/record-pack-fixture.mts`
- `apps/web/src/pages/Remake.tsx`
- `apps/web/src/lib/packs.ts`
- `apps/web/src/lib/remake.ts`
- `apps/web/src/components/deploy/PublishDialog.tsx`
- `apps/web/e2e/remake.spec.ts`
- `docs/1.6/G-remake.md`

Shared files edited (merge notes):
- `packages/core/src/ai/plans.ts`:
  - `StackPreset` gained optional fields plus `tags`/`preview`.
  - The original list was renamed `BASE_STACKS`, and `STACKS` is now built from base + extra + `any`. `nextjs` is still first and `any` still last.
  - New exports: `stackGuide`, `STACK_TAGS`, `RebuildOptions.references`.
  - Single-file branches in `buildRebuildPlan`.
- `packages/core/src/index.ts`: two `export *` lines (remake/packs, remake/remake).
- `packages/core/src/preview/files.ts`: Solid/Qwik/Preact/Lit → code-only.
- `packages/core/src/preview/sandpack.ts`: synthesised entry for a lone App.jsx.
- `packages/core/src/integrations/github.ts`: `pushBranch` added. Nothing else changed.
- `apps/web/src/lib/github.ts`: `publishBranch` added.
- `apps/web/src/App.tsx`: lazy `Remake` and the `remake` route.
- `apps/web/src/nav.ts`: a `remake` entry (Wand2, chord `x`; integrator: `k` clashed with Connect) before AI Studio.
- `apps/web/src/pages/Deployments.tsx`: `VercelPanel` and `StaticPanel` are now exported. No behaviour change.
- `apps/web/src/pages/InvestigationDetail.tsx`: Remake button.
- `apps/web/src/pages/Analyze.tsx`: SectionTitle link.
- `apps/web/src/pages/Workspace.tsx`: Publish button + `PublishDialog`.
- `fixtures/mock-llm.mjs`: when a prompt contains `SINGLE-FILE DELIVERABLE` and the file is `.html`, it writes a self-contained page (heading "Remade by the scripted mock model", an inline-script click counter). All other outputs are unchanged.

## Verification

### Unit tests
`packages/core/test/remake.test.ts` has 16 tests. Full core suite: 48 files, 566 passed, 1 skipped.

**stack catalogue**
- *has unique ids, required fields, valid tags and honest preview flags*:
  - ≥60 stacks; `nextjs` first and `any` last;
  - every tag is in `STACK_TAGS`;
  - `previewable === (preview.mode === "live")`;
  - Python single-file stacks are `runner` and mention Code Runners;
  - single-file stacks have exactly one file.
- *contains every requested target*: every id from the brief is present.
- *the stack guide carries layout, versions, idioms and the single-file rule*: also checks the guide stays under 2,200 chars.

**preview detection for catalogue outputs**
- *does not hand non-React JSX frameworks to the React previewer*: a Solid package.json gives code-only.
- *a lone App.jsx gets an entry so the single React component previews*: the synthesised entry imports `./App.jsx` and mounts it on `#root`.

**framework pack builder (recorded GitHub fixture: pmndrs/zustand)**
- *selects README, manifest, types, API entry + re-exports, docs and examples from the real tree*.
- *builds a capped pack with version, licence and API surface, using only recorded requests*:
  - version 5.1.0, MIT, the commit sha;
  - the API includes `createStore`;
  - the total stays under `maxBytes`, also with a tight 8,000 cap;
  - every request matches a recorded one.
- *reports errors honestly (not found, rate limit, non-GitHub)*.
- *extracts API lines from TS, Rust and Python*.

**remake prompt assembly**
- *maps fidelity onto the existing rebuild modes*.
- *single-file target: one-file scaffold, stack hints and pack passages in the prompts, cites, size caps*:
  - the scaffold acceptance is exactly `["file_exists:index.html"]`;
  - its inputs contain "SINGLE-FILE", the stack line, the pack block and `[pack:pmndrs/zustand/`;
  - cites match pack files;
  - references respect the budget;
  - every task input is under 70k.
- *features to keep narrow the plan; enhanced carries improvements; no packs means no pack block*. Also checks that an empty feature list throws.
- *the shared rebuild planner still produces README-checked scaffolds for multi-file stacks*.

**screenshot → investigation**
- *parses a fenced JSON description and builds an inferred, plannable investigation*.

**GitHub: push to a new branch without a pull request**
- *creates only the new branch ref, parented on base, never PATCHing anything*: no PATCH, no PUT, no /pulls.
- *refuses the base branch, an existing branch, a missing base and bad names — before any write*.

### Typecheck, build and licences
- `apps/web`: `npx tsc --noEmit` is clean.
- `packages/core` and `packages/server`: `tsc --noEmit` is clean.
- `node scripts/license-audit.mjs` passed: 238 production packages. No new dependencies.

### e2e
Command: `scripts/e2e-locked.sh e2e/remake.spec.ts e2e/preview.spec.ts e2e/deployments.spec.ts e2e/routes.spec.ts --project=desktop`. The results are listed under "e2e results" at the end.

`e2e/remake.spec.ts` contains one test: *Remake: fixture site → single HTML file with a GitHub framework pack, live preview, then publish to a new branch (no PR) and a new repo*. It runs as follows.
1. Connects GitHub against a `page.route` fake.
2. Analyses `http://127.0.0.1:4010/` from the Remake page.
3. Filters the gallery by `single-file` and "html", and asserts that Phaser is filtered out.
4. Picks the single HTML stack and checks its preview note. Picks the Pixel-close fidelity.
5. Builds a `pmndrs/zustand` pack. The api.github.com and raw.githubusercontent.com responses are replayed from the committed fixture. The test asserts "Built pmndrs/zustand@5.1.0" and that the pack is attached.
6. Generates the plan, asserts the cites card, and runs the plan against the mock LLM on :4599.
7. Asserts that the Original pane is visible and that the generated `index.html` renders in the live preview iframe ("Remade by the scripted mock model"). The inline JS works: a click sets the counter to 1.
8. Asserts what the model was sent: `STACK GUIDE`, `SINGLE-FILE DELIVERABLE`, `[pack:pmndrs/zustand/`, `file_exists:index.html`, and no `file_exists:README.md`.
9. **Publish to a new branch without a PR:**
   - nothing is written before approval;
   - the only ref POST is `refs/heads/remake/e2e-single-html`;
   - there is no PATCH or PUT on `octo/demo` and no `/pulls`;
   - the commit's parent is the base head;
   - the fake's `main` ref is still `headsha`.
10. **New public repo:**
    - the approval mentions PUBLIC;
    - exactly one `POST /user/repos` is sent, with body ⊇ `{name:"remade-site", private:false, auto_init:false}`;
    - blobs are posted to the new repo.
11. Checks that `index.html` is in the Workspace, and that there are no console or page errors apart from the 404/409 GitHub probes.

## Not verified, and why
- **Live GitHub:** this sandbox's proxy blocks `api.github.com` (403 "not enabled for this session"; Node fetch got 429). The pack fixture's three API responses (repo, branch, tree) were therefore rebuilt from a real `git clone` of pmndrs/zustand at e76346b and are marked `"source": "git-clone"` in the fixture. The nine file bodies are real `raw.githubusercontent.com` responses. Pack building against the live API has not been exercised from this sandbox.
- **Screenshot source:** no vision model is available in tests. The core parsing and investigation building are unit-tested; the network call to a vision model is not.
- **GitHub-repo source** on the Remake page reuses the existing `fetchRepoSnapshot`, which is covered elsewhere. It is not covered by this e2e.
- **Real model quality** for the new stacks: only the plumbing is tested, using the scripted mock.
- **Previews:**
  - Vue, Svelte, Godot, Bevy, LÖVE, Qwik and other build-step stacks are not previewed live. The catalogue declares this, and the UI shows "Needs build" or "Code only".
  - Python stacks run only via Code Runners or the desktop engine.
  - React single-file preview needs Sandpack, which needs internet.
- **The original is not shown in a live iframe.** The main app CSP (`frame-src 'self' blob: codesandbox`) forbids framing arbitrary sites, and that policy is unchanged. The Original pane therefore shows a user-supplied screenshot or a summary of what the crawl captured.

## Dropped / reduced scope (to converge)
- No Publish button inside AI Studio. Studio links to Remake, and Workspace has Publish for the same files.
- `e2e/studio*` specs do not exist in this checkout. The adjacent specs (preview, deployments, routes) were run instead.

## Dependencies
None added.

## e2e results
See the final report.
