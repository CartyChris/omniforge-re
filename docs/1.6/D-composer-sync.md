# 1.6 track D: paste anything into a chat box, and sync providers

Branch: `worktree-agent-a90ee7949de83eb53`

## What users get

### A. Paste anything into every prompt box
- **Ctrl/Cmd+V** of screenshots and image files, **drag-and-drop**, and the paperclip picker all feed one shared attachment tray. Images show as thumbnail chips, text files as file chips. Each chip shows its size and any processing note ("downscaled from 3000×1000", "first 195 KB of 1.2 MB") and has a remove button.
- **Images are downscaled in the browser** so the longest side is at most 1568 px. Screenshots, GIF and WebP stay lossless PNG; JPEG photos stay JPEG. If an image is still over 3.75 MB it is re-encoded as JPEG at decreasing quality, then made smaller. Small supported images are sent byte for byte.
- **Text-like files** (code, md, json, csv, txt, logs, svg, Dockerfile …) become text attachments: 200 KB per file, 400 KB per message. They are sent fenced as untrusted data. Larger files are truncated with a note. Binary files stay visible as a chip with an honest note and are never silently dropped.
- **Plain text and HTML paste as text**, as before. Only clipboard *files* become attachments.
- **Models without vision:** the tray says "<model> can't read images" and offers three choices: **Include images anyway**, **Switch to <vision model>** (when one is connected), or **remove the images**. Send stays disabled until the user picks one. Images are never dropped on their own.
- **Where it works:**

| Prompt box | File | Paste | Drop | Pick | Images reach the model |
|---|---|---|---|---|---|
| AI Chat composer (single and orchestrator) | `pages/Chat.tsx` | yes | yes (whole card) | yes | yes |
| AI Chat mid-stream **Steer** box | `pages/Chat.tsx` | yes | yes (card, while streaming) | – | yes (sent with the steering turn) |
| AI Studio → Chat | `components/ai/StudioChat.tsx` | yes | yes | yes (new paperclip) | yes |
| AI Studio → Build (description and improvements) | `components/ai/StudioBuild.tsx` | yes | yes | yes | to every agent task. Vision models get the images; other models are told the images exist but can't see them. Text files are fenced references. |
| Code Workspace → AI tab (Propose edit / Explain) | `components/workspace/AIPanel.tsx` | yes | yes | – | yes. "Switch to" overrides the routed code model for that request only. |
| Investigation → Ask | `components/investigation/AskTab.tsx` | yes | yes | – | yes |

Prompt boxes **not wired**, and why:
- Agent CLI prompt (`CliAgent.tsx`): the CLI agents take text prompts only.
- Repo Rip goal/repos (`RepoRip.tsx`): planning input, not a model chat.
- "Edit & resend" in Chat: it reuses the original turn.
- Steering system-prompt field: settings, not a prompt.

### B. Use any of your models
- **New presets** (`packages/core/src/ai/registry.ts`):
  - **Z.ai GLM Coding Plan** (`zai-coding`): uses `https://api.z.ai/api/coding/paas/v4`. Its note quotes the FAQ: plan benefits are limited to officially supported tools, and OmniForge is not on that list. The note points to Claude Code with the plan through Agent CLI as a supported route.
  - **Z.ai GLM Coding Plan (Anthropic protocol)** (`zai-coding-anthropic`): uses `https://api.z.ai/api/anthropic/v1` with a bearer token. This needed a new `authScheme: "bearer"` field on `ProviderConfig`, which the Anthropic adapter honours.
  - **Ollama Cloud** (`ollama-cloud`): uses `https://ollama.com` and the `/api/*` paths with `Authorization: Bearer`. It is marked non-local, and a `-cloud` suffix is removed from model names.
  - The pay-as-you-go **Z.ai (GLM)** preset is unchanged, apart from a note pointing to the plan preset.
- **Ollama adapter:**
  - Sends the bearer key when one is set.
  - `local` follows the config.
  - Health no longer fails when `/api/version` is missing; it now relies on `/api/tags`.
  - Local Ollama behaviour is unchanged: no header, model names untouched.
- **OpenAI:**
  - The list from `api.openai.com/v1/models` drops models that don't work with `/chat/completions`: TTS, Whisper, DALL·E / gpt-image, moderation, realtime/audio/transcribe, Sora, search-api, and Responses-only models (`*-pro`, codex, deep-research). Embedding models are kept.
  - Streaming, tool calls, `max_completion_tokens` and image parts are covered by a unit test.
  - "Test connection" makes a real `GET /models` call.
- **Forwarders:** `ollama.com` was added to the hosted and bridge `FORWARD_ALLOW` (`packages/server/src/handlers.ts`). `ollama.com`, Unaligned, Venice and Chutes were added to the web `FORWARDABLE` set (`apps/web/src/lib/net.ts`).
- **Connect everything page** (route `/connect`, nav entry "Connect", shortcut `g o`, link from Settings): one matrix, one **Sync** button.
  - *Saved API keys:* each provider is tested with a real model-list call. A disabled provider that works is enabled. The exact error is shown when a call fails, and "No API key saved" when the key is missing.
  - *Local servers:* the existing `discoverLocalServices` probe. Reachable servers are added as providers, servers that need a key are flagged, and servers that don't answer show the reason.
  - *Subscription CLIs:* `GET /bridge/cli`. Each CLI shows as ready (chat model), not signed in (with a **Sign in** button that calls `/bridge/cli/login`), not installed (with the install command), or another state with its detail. Without the desktop app this row says what is needed.
  - *OpenRouter sign-in:* tests the saved OpenRouter key, otherwise offers **Sign in with OpenRouter** (the existing PKCE flow).
  - *Keys in your shell:* built against builder B's contract, `GET /bridge/sync/env-keys` and `POST /bridge/sync/env-keys {names}`.
    - The list shows names and masked values only. Each key is mapped to a preset (`presetForEnvKey`, with the bridge's provider hint first). Unset or unknown keys can't be selected.
    - **Import selected** opens a confirmation dialog that names each key, its provider, and whether it replaces a saved key.
    - On confirm, values are fetched and written to the vault (or Keychain), the provider is created or reused, and each one is tested. The per-row result includes the exact HTTP error.
    - An engine without the endpoint (404) is reported as "cannot read environment keys yet". An import is recorded in the audit log by key name only.
- **Subscription CLIs as chat models:** this already existed (`BridgeCliProvider` in `apps/web/src/lib/ai.ts` → `/bridge/cli/run`). Each CLI runs in its read-only, non-interactive mode, as defined in `packages/server/src/bridge/clis.ts`:
  - Claude Code: `-p` print mode with the default permission mode, so edits and shell need approvals that print mode can't give.
  - Codex: `--sandbox read-only`.
  - Gemini CLI: `--approval-mode plan`.
  - OpenCode: edit and bash denied.

  The prompt flattening moved into core (`cliChatPrompt`), which now lists images as omitted instead of dropping them silently. CLI models have no vision capability, so the tray also warns.

## Files
- New in core: `packages/core/src/ai/attachments.ts`, `clichat.ts`, `connect.ts`; test `packages/core/test/composer-sync.test.ts`.
- Core edits: `ai/registry.ts` (presets, `authScheme`, `modelHint`), `ai/types.ts` (`ProviderConfig.authScheme`), `ai/providers/ollama.ts`, `ai/providers/openai.ts`, `ai/providers/anthropic.ts`, `ai/agents.ts` (`RunContext.images` / `references`), `index.ts` (3 exports).
- New in web: `apps/web/src/lib/attachments.ts` (canvas downscale), `components/ai/useComposerAttachments.ts`, `components/ai/AttachmentTray.tsx`, `pages/Connect.tsx`, e2e `e2e/composer.spec.ts`, `e2e/connect.spec.ts`.
- Web edits: `pages/Chat.tsx` (old `files` state replaced by the hook; test ids `chat-image-thumb`, `chat-vision-notice`, "Attached files" and "Remove <name>" kept), `components/ai/StudioChat.tsx`, `StudioBuild.tsx`, `components/workspace/AIPanel.tsx`, `components/investigation/AskTab.tsx`, `lib/ai.ts` (`ask`/`proposeEdit` take `images`, `model`, `context`; `runPlan` takes `images` and `references`; CLI provider uses `cliChatPrompt`), `lib/net.ts`.
- Shared files edited (for the merge): `App.tsx` (lazy `Connect` + route), `nav.ts` (entry `connect`, chord `o` (integrator: `k` clashed with Remake), icon `Cable`), `pages/Settings.tsx` (header link), `packages/core/src/index.ts`, `registry.ts`, `Chat.tsx`, `packages/server/src/handlers.ts` (`FORWARD_ALLOW` += `ollama.com`).

## Verification
- **Unit:** `packages/core/test/composer-sync.test.ts`, 20 tests:
  - classification
  - fit to 1568 px; passthrough; PNG/JPEG choice; the over-cap encode ladder
  - base64/data-URL helpers
  - UTF-8-safe truncation; binary detection
  - `composeMessage` fencing, plus image parts reaching the OpenAI, Anthropic and Ollama wire formats
  - text budget skip; vision check and alternative
  - Z.ai coding URL and bearer `/models`
  - Z.ai Anthropic bearer vs Anthropic `x-api-key`
  - Ollama Cloud URL, header, `-cloud` mapping, `local: false`, health without `/api/version`; local Ollama unchanged
  - OpenAI `/models` filtering and the test-connection call
  - OpenAI streaming, tool calls, `max_completion_tokens` and image parts
  - env-key → preset mapping; sync summary and masking
  - CLI prompt flattening

  Full core suite: 48 files, 570 passed, 1 skipped (run after the core commit). `packages/server/test/handlers.test.ts` 18/18: it asserts every remote preset host, including `ollama.com`, is in `FORWARD_ALLOW`. Typecheck is clean for `apps/web`, `packages/core` and `packages/server`.
- **e2e** (`scripts/e2e-locked.sh e2e/composer.spec.ts e2e/connect.spec.ts e2e/chat.spec.ts e2e/steering.spec.ts --project=desktop`): results are in the "e2e result" section below.
  - `composer.spec.ts`:
    1. *AI Chat paste:* plain text creates no attachment. A 1×1 PNG pasted through a real `ClipboardEvent` with a `DataTransfer` File arrives byte for byte as `image_url`. A 3000×1000 canvas PNG arrives as a 1568×523 PNG (read from IHDR in the request body).
    2. *AI Chat drag-drop* of an image and a `.ts` file onto a non-vision model: notice, Send disabled, **Include images anyway** → request has the fenced file and the image. Then **Switch to Mock Vision** → the request goes to `mock-vision` with the image.
    3. *Steer box:* a screenshot pasted mid-stream is in the steering turn's request.
    4. *AI Studio chat* (paste of image + markdown file reaches the request), *Workspace AI tab* (non-vision warning, Include images anyway, Explain request carries the image), and a drop onto the Workspace box.
  - `connect.spec.ts`:
    1. *Sync:* saved mock provider OK, a disabled working one gets enabled (checked in localStorage). CLI rows come from the real engine. OpenRouter needs action. Env keys: unset/unknown can't be selected; nothing is posted before confirmation; the confirmation dialog names key → provider. After import, the OpenAI key is used as `Bearer …` on a mocked `api.openai.com/v1/models` and shows "1 model" (`tts-1` filtered). Anthropic shows the exact `HTTP 401: invalid x-api-key`. Secrets appear in neither page text nor localStorage. The Settings link opens the page.
    2. *No desktop app:* the CLI row is "Needs the OmniForge desktop app". An engine that answers 404 is reported.
    3. *CLI chat:* the bridge's `/bridge/info` CLI list (augmented) and `/bridge/cli/run` (mocked SSE) show AI Chat sending the flattened prompt to `claude-code` and rendering the reply.

## Not verified, or limits
- **`/bridge/sync/env-keys` is builder B's endpoint and is mocked with page.route.** The real e2e engine on this branch returns 404 (also tested). The CLI-chat e2e mocks `/bridge/cli/run` because the e2e engine has no CLI installed. The real `runCli` path is covered by the existing `packages/server/test/bridge-process.test.ts`.
- **Live calls** to api.z.ai, ollama.com and api.openai.com were not made; there are no keys. Whether Z.ai's coding endpoint serves `GET /models` is unconfirmed, so the preset says to add `glm-5.4` by hand if the list is empty.
- **Ollama Cloud:** CORS at ollama.com is unknown, so the browser goes through the forwarder. `:cloud` tags (e.g. `gemma4:cloud`) have no derivable direct name and are passed through, so the server's error is shown.
- **Build tasks with images:** `runAgentTask` (`RunContext.images` / `references`) is typechecked but not unit-tested. AskTab is wired but has no e2e.
- **Mobile:** the new page was not run in the mobile project.
- **Dropped:** retina-aware screenshot handling (images are judged by format, not content), and a "paste long text as attachment" option.

## Dependencies
None added.
