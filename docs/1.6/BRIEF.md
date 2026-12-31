# OmniForge RE 1.6 — shared brief for every builder

You are one of several builders working in parallel, each in its own git worktree and branch, on OmniForge RE
(a reverse-engineering + AI app-rebuilding studio). One integrator merges every branch at the end. Read this first.

## The product (three versions)
- Web app: Vite + React 19 + Tailwind 4, `apps/web` (deployed to Vercel; serverless API handlers in `packages/server`).
- macOS desktop: Tauri 2 (`apps/desktop`) + a Bun "engine" sidecar = `packages/server` (bridge at `packages/server/src/bridge/*`,
  started by `packages/server/src/main.ts`). The desktop UI is the same `apps/web` build talking to the bridge.
- A single-file Claude artifact (the integrator handles it; not your job).

## Non-negotiable rules
1. No fake functionality. Never simulate results, never hard-code a "success". If something needs a key, a binary or a
   network host the user doesn't have, show an honest, specific state ("needs X", "not installed — how to install").
2. Every stage needs a check that can fail: unit tests (vitest) for logic, Playwright e2e for UI flows. Test error paths too.
   Mock only third-party network services, and only inside tests (Playwright `page.route`), never in product code.
3. Never remove or downgrade an existing feature. Additive changes only; keep every existing test passing.
4. No secrets in git. API keys live in the existing vault/provider settings, never in source, logs or URLs.
5. Never bypass logins, paywalls, CAPTCHAs or robots.txt. Use official APIs and documented flows only. Don't use one product's
   subscription OAuth tokens inside another product (use the vendor's own CLI instead — that is how subscription logins are synced).
6. Security posture stays: production CSP is in `apps/web/scripts/csp.mjs` (`CSP` for the app, `PREVIEW_CSP` for the sandboxed
   preview runner). `script-src` is `'self' 'wasm-unsafe-eval'` — self-host scripts/wasm you need (copy from node_modules at build
   time into `apps/web/public/…`, like `public/linux/`). Do not add `'unsafe-eval'` to the main app CSP; if a runtime truly needs it,
   confine it to a dedicated sandboxed page/worker path with its own narrower header (see how `/preview-frame.html` does it in
   `scripts/csp.mjs` + `vercelConfig`). `connect-src` already allows `https:`.
7. Licences: new dependencies must be permissively licensed (MIT/BSD/Apache/ISC/MPL ok). Add them to `THIRD_PARTY_NOTICES.md`
   and make sure `node scripts/license-audit.mjs` (run from repo root) still passes. GPL code must not be bundled into the app.
8. Third-party services that receive user code or data (e.g. Compiler Explorer, Juice, TypeSafe) must be clearly disclosed in the
   UI before the first send ("sends your code to godbolt.org") and must be opt-in per use or per setting.

## Conventions
- Routing: `react-router` (NOT react-router-dom). Routes in `apps/web/src/App.tsx`; sidebar/palette entries in `apps/web/src/nav.ts`.
- UI primitives: `apps/web/src/components/ui/primitives.tsx` (Button, Badge, Card, CardBody, SectionTitle, Input, Select, …), overlays
  in `components/ui/overlay.tsx`, toasts via `sonner`. State: zustand. Icons: lucide-react. Match the existing look.
- Shared isomorphic logic goes in `packages/core/src/**` and is exported from `packages/core/src/index.ts`; unit-test it in
  `packages/core/test/*.test.ts`. Put pure logic in core so the desktop engine and web can share it.
- AI providers: `packages/core/src/ai/{registry,types,providers/*}.ts`; web wiring in `apps/web/src/lib/ai.ts`.
- e2e helpers: `apps/web/e2e/helpers.ts` (`prepare`, `noErrors`, `underProductionCsp`, `animationsDone`, mock provider settings).
  A mock OpenAI-compatible LLM runs at http://127.0.0.1:4599 during e2e (`fixtures/mock-llm.mjs`), a fixture site at :4010,
  the hosted API at :8787/:8788 and the desktop bridge at :4466 (token `ui-token-for-e2e-0123456789abcdef`).

## How to test (IMPORTANT — shared machine)
- Unit: `cd packages/core && npx vitest run [file]` (same for `packages/server`). Typecheck: `cd apps/web && npx tsc --noEmit`,
  `cd packages/server && npx tsc -p tsconfig.json --noEmit`. (pnpm filter globs can fail in worktrees; run per package.)
- First time in a fresh worktree run `pnpm install --frozen-lockfile` at the repo root (or `pnpm install` if you add a dependency).
- e2e: ALWAYS use `scripts/e2e-locked.sh e2e/your.spec.ts --project=desktop` from the worktree root. The e2e servers use fixed
  ports; the script serializes runs across all worktrees and frees the ports. Never start those servers by hand and leave them.
  The run rebuilds the web app (a couple of minutes) — batch your e2e runs. Pass `--project=mobile` too for layout-sensitive pages.
- The machine has 4 CPUs shared by several builders: avoid redundant full builds; prefer focused test files.

## What to hand back
- Commit your work on YOUR branch (several commits are fine). Do not add AI author or co-author trailers; acknowledge AI assistance under tools used instead. Retain this session reference for reproducibility:
  Claude-Session: https://claude.ai/code/session_01CcyWMxhcyyYWcFm2tgMm54
  Do not push, do not touch `main`, do not change version numbers.
- Do NOT edit FEATURES.md, WORKLOG.md or README.md (the integrator consolidates). Instead write `docs/1.6/<your-track>.md`:
  what you built (user-facing), files touched, how each piece was verified (exact test names and what they assert), what is
  NOT verified and why, new dependencies + licences, and any shared files you edited (App.tsx, nav.ts, core index.ts, csp.mjs,
  registry.ts, Chat.tsx …) so the integrator can merge cleanly.
- In your final message: branch name, commit list, test results (numbers), known limitations. Be factual; if something
  failed or was skipped, say so.
