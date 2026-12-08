# E2 — Mission, grounding, context and verification (OmniForge RE 1.6)

## What was built (user-facing)

**AI Chat** (header, next to the existing **Steering** popover — unchanged, as is the mid-stream **Steer** box):

- **Mission** button → right-hand panel per conversation: goal, testable done-criteria, constraints, a plan ledger
  (status per step, edit/reorder/remove/add — also while a run is going), budget (max turns, minutes, $), verifier model,
  context-window meter + override + auto-compact toggle, status, checkpoints (restore), activity log, last verify report.
  - "Use this mission in every turn" injects the compact mission state into each turn and gives the model the tools
    `update_plan`, `mark_criterion` (done needs evidence; only the verifier can set *verified*) and `report_blocked`.
  - **Run until done** runs turns automatically (Single model or Orchestrator mode) inside the turn/time/cost/token budget,
    checkpointing after each turn. When every criterion is marked done, the verifier (LLM judge — same or another chosen
    model) checks them; failing ones come back with reasons as the next turn's input. It stops only when all criteria are
    *verified*, when the model reports it is blocked (reason shown), when the budget runs out, on error, or on Stop.
    Without criteria it refuses to run; the cost limit is only enforced for models with a known price (the UI says so).
  - Steering mid-run (the Steer box) is fed into the next automatic turn.
- **References** button → drawer: pin pasted text, a URL (fetched through the existing robots-respecting crawler — the
  hosted `/api/analyze` or the desktop bridge — with `maxPages: 1`, no investigation saved), a GitHub repo (existing repo
  fetcher; README + chosen files/folders), a workspace file, or an investigation. Pins are chunked, ranked per question with
  the existing BM25 (`retrieval.ts`) and sent fenced as untrusted with citation ids `[R1]…`. Toggles: **Cite sources**
  (the model must quote word for word; after the answer every citation is checked mechanically) and **Verify answers**
  (verifier pass on each answer). Reference **packs** can be saved and re-used in any chat or build.
- Under each answer: **citation report** (verified / supported / misattributed / fabricated / unsupported, with reasons; a
  citation opens its passage with the quote highlighted), **verify report** (structured pass/fail per criterion with reasons),
  and **Best-of-N report** (winner, why, scores, every draft viewable).
- **Compaction**: before each turn the prompt is estimated in tokens against the model's real context window
  (`contextWindowOf`: override → runtime-reported → family table). Above 80% the older turns are summarised by the chat's
  model into a "mission state" note (extractive fallback if it fails); pins, the plan and the latest turns are kept. A notice
  in the log shows token before/after, the summary, and **Undo compaction** (messages are never deleted).
- **Quick** mode (third chat mode): no tools, no plan, tight one-shot prompt, picks the fastest model the user marked with
  **Mark fast**; **Best of 3/5** runs N drafts in parallel (varied temperature) and the judge picks one and says why.

**AI Studio → Build**: the same Mission and References buttons (scope `studio:build`). Mission state + relevant reference
passages go to every build agent (`RunContext.grounding`); after the plan runs, the result (task outcomes + written files)
is verified against the mission's criteria (or the plan objectives when only "Verify answers" is on), updating the ledger
and showing the verify report.

## Core logic (`packages/core/src/ai/`, exported from `index.ts`)

- `mission.ts` — Mission/Criterion/PlanStep types, `createMission`, user edit helpers, `MISSION_TOOL_DEFS` + pure
  `applyMissionTool`, `missionStateText`/`missionSystemText`, `stopCheck`, `recordTurn` (usage, cost, checkpoint),
  `applyVerify`, `runMission` (continue-until-done, pluggable `TurnRunner`), `runToolTurn` (default tool loop).
- `grounding.ts` — references (`makeReference`, text/file/investigation helpers), `chunkReference`, `groundingContext`
  (BM25 via the now-generic `buildIndex`/`search`), `CITE_INSTRUCTIONS`, `verifyCitations`, `quoteOccurs`, `citationSegments`.
- `compaction.ts` — `estimateTokens`, `promptBudget`, `checkBudget`, `compactHistory`, `effectiveHistory`,
  `revertCompaction`, `fitMessages`, `extractiveSummary`.
- `judge.ts` — the pluggable **`Judge` interface** (`verify` → structured pass/fail per criterion, `compare` → winner +
  reasons) for E1 to plug a fast external judge into; `llmJudge` implementation (JSON mode; invalid JSON is reported as an
  error, never guessed); `bestOfN`, `oneShotRequest`, `pickFastModel`, `verifyFeedback`.
- `models.ts` — `guessContextWindow`, `contextWindowOf` (additive).

## Files touched

New: `packages/core/src/ai/{mission,grounding,compaction,judge}.ts`, `packages/core/test/mission.test.ts`,
`apps/web/src/lib/mission.ts`, `apps/web/src/components/ai/{MissionPanel,ReferencesDrawer,AnswerChecks}.tsx`,
`apps/web/e2e/mission.spec.ts`, this doc.

Shared files edited (all additive):
- `packages/core/src/index.ts` — 4 export lines.
- `packages/core/src/ai/retrieval.ts` — `Bm25Index`/`buildIndex`/`search` made generic (default type = `Chunk`, same behaviour).
- `packages/core/src/ai/orchestrator.ts` — optional `extraTools`, `systemAppend`; result gains `usage`.
- `packages/core/src/ai/agents.ts` — optional `RunContext.grounding` appended after the project brief.
- `packages/core/src/ai/models.ts` — context-window helpers appended.
- `apps/web/src/pages/Chat.tsx` — Quick mode, Mission/References buttons, `send` now returns `{text, usage}` and uses a
  busy ref (needed for automatic turns), prepare/check hooks, answer reports, compaction notice. Existing controls unchanged.
- `apps/web/src/components/ai/StudioBuild.tsx` — Mission/References buttons, grounding passed to `runPlan`, build verify card.
- `apps/web/src/lib/ai.ts` — `runPlan` accepts `grounding`.
- `apps/web/src/lib/analyze.ts` — new exported `crawlPage` (one-page crawl through the existing analyze endpoint).
- `fixtures/mock-llm.mjs` — `e2Script` branch, keyed on markers only E2 requests carry (verifier, best-of judge, summariser,
  one-shot, cite mode, mission tools); other specs never reach it.

## Verification

Unit (`cd packages/core && npx vitest run test/mission.test.ts`) — 25 tests, all pass; full core suite 48 files /
575 passed (1 skipped, pre-existing):
- *mission ledger*: `update_plan writes a plan, then updates steps by id; invalid calls change nothing`;
  `mark_criterion needs evidence, cannot self-verify, and report_blocked blocks`; `user edits: add/move steps, editing a
  criterion re-opens it, checkpoints restore`; `stop conditions: done only when every criterion is verified; turn, time,
  cost and token budgets`; `recordTurn prices turns from the model's price table`; `the compact state lists …`.
- *runMission*: `runs several automatic turns, updates the plan via tools, verifies, and stops when all criteria are
  verified` (one criterion fails verification first; asserts the reason is fed into the next turn and the judge ran twice);
  `stops on the turn budget, never claiming done`; `stops when the model reports it is blocked, with the reason`;
  `without a verifier it stops at needs-review; without criteria it refuses to run; aborting stops`; `user edits made
  during a run are kept`; `the orchestrator accepts mission tools and system text and reports usage`.
- *grounding*: `injects passages with citation ids, fenced as untrusted`; `ranks with BM25 when the references do not
  fit`; `verifies a true quote and flags a fabricated one, a misattributed one and an unknown id`; `tolerates formatting
  differences and ellipses, but not changed words`; `checks unquoted claims lexically`.
- *context*: `estimates tokens … and knows context windows`; `compacts older turns into a note, keeps the latest turns
  verbatim, stays under budget, and keeps pins and plan` (also revert); `falls back to an extractive summary when the
  summariser fails, and stacks compactions`; `fitMessages clips huge messages so a request fits`.
- *judges*: `parses judge JSON loosely and covers every criterion (skipped ones fail)`; `the LLM judge sends JSON-mode
  requests and reports invalid JSON honestly`; `Best of N runs drafts in parallel and the judge picks one, with reasons`
  (+ failed draft, judge picking an unknown draft, all drafts failing); `one-shot requests are tight … fast model …`.

e2e (`scripts/e2e-locked.sh e2e/mission.spec.ts e2e/chat.spec.ts e2e/steering.spec.ts e2e/preview.spec.ts --project=desktop`):
RESULTS_PLACEHOLDER

Typecheck: `apps/web` `tsc --noEmit` clean; `packages/core` `tsc --noEmit` clean.

## Not verified / limitations / dropped

- The e2e model is a scripted mock: it proves the plumbing (tool calls update the ledger, verification gates "done",
  citations are checked mechanically, compaction summarises and reverts, the judge's pick is shown), not answer quality.
- URL and GitHub references are not covered by e2e (they reuse the existing crawler / repo fetcher, which have their own
  specs); errors are surfaced as toasts with the crawler's message (e.g. robots.txt / private address).
- AI Studio build mission/verify is typechecked but has no e2e of its own (dropped for time). There is no "Run until done"
  loop for builds — a build runs its plan once, then is verified; re-running is manual.
- AI Studio → Chat tab (the simple studio chat) did not get mission/references; AI Chat and Build did.
- Token counts are an estimate (no tokenizer dependency), calibrated to err high.
- Inline highlighting of citations inside the rendered Markdown was dropped; highlights are in the citation report
  (passage with the quote marked).
- Mission/reference state is stored per browser (IndexedDB `omniforge.mission.v1`; preferences in localStorage
  `omniforge.mission.prefs`), not inside the project file, so it does not travel with project export.

## Dependencies

None added.
