# Media Markdown Converter

Electron + React desktop app. Converts paper notes and audio recordings to markdown via LLM vision and audio models.

## Commands

- `npm run dev` — Starts Vite + Electron together (vite-plugin-electron). No separate electron command.
- `npm run build` — `tsc && vite build && electron-builder --config electron-builder.yml --publish never`. Builds an installer for the host OS. Runs in order.
- `npm run build-cli` — `tsc --project tsconfig.cli.json`, compiles the standalone CLI (`src/cli.ts`) to CommonJS in `dist-cli/`, launched via `bin/media-markdown-converter`. Separate from `npm run build`; the app build does not produce it.
- `npm run build:linux` / `build:mac` / `build:win` — Same pipeline, forced to a specific platform target via electron-builder's `--linux`/`--mac`/`--win` flag. Native deps (`@napi-rs/canvas`) mean these must actually run on the target OS — no cross-compiling. CI (`.github/workflows/build.yml`) runs all three on a GitHub Actions matrix, but only on `v*` tag pushes — see the workflow note under Architecture.
- `npm run preview` — Vite preview server.
- `npm test` — Vitest unit tests over the pure helpers (`vitest run`); `npm run test:watch` for the watcher. Config is `vitest.config.ts`, deliberately separate from `vite.config.ts` so a test run doesn't load the Electron plugins.
- `npm run lint` — ESLint (flat config in `eslint.config.js`). Narrow by design: hook rules, unused code, `preserve-caught-error`, `prefer-const`. Two `react-hooks/set-state-in-effect` warnings are known and documented in the config.
- `npm install` also runs `prepare`, which sets `core.hooksPath` to `.githooks/` — the pre-commit hook there refuses commits containing provider API-key-shaped strings or the secret-holding files (`.env`, `config.json`, `.media-markdown-converter.json`).

## Critical Gotchas

- **LLM SDKs run in the renderer** — OpenAI/Anthropic clients are instantiated in `src/services/llm.ts` (browser env). Both constructors must include `dangerouslyAllowBrowser: true` or the SDKs throw on startup.
- **Config lives in Electron's userData** — `config.json` is read/written via IPC to `app.getPath('userData')`, never the project root. It's `.gitignore`d. The `apiKey` field (and `apiKeys` map entries, plus the audio-override `audioApiKey`/`audioApiKeys`) are encrypted with `safeStorage` before being written (`apiKeyEncrypted`/`apiKeysEncrypted`/`audioApiKeyEncrypted`/`audioApiKeysEncrypted` mark this); falls back to plaintext if OS-level encryption is unavailable. Decrypt failures on load throw from the IPC handler — `src/services/config.ts` catches this and falls back to `getDefaultConfig`, so the user just has to re-enter the key.
- **Env vars override file config** — `VITE_LLM_PROVIDER`, `VITE_LLM_MODEL`, `VITE_LLM_API_KEY`, `VITE_LLM_BASE_URL` in `.env` take precedence over the saved `config.json` (`src/services/config.ts`). `VITE_AUDIO_PROVIDER`/`_MODEL`/`_API_KEY`/`_BASE_URL` override the audio side independently (each falls back to its `VITE_LLM_*` twin; in the file-config branch an audio env var also beats the saved file value). Caveat: with *no* saved config.json and no complete main `VITE_LLM_*` block, the audio vars are never consulted — env-only setups must define the main block. `VITE_OUTPUT_FOLDER` is NOT supported — output folder must be set in the Settings panel.
- **Audio-vs-vision provider resolution lives only in `src/services/providerDefaults.ts`** — `resolveAudioSettings`/`resolveVisionSettings` are the single home of the inheritance rules: `audioProvider ?? provider`; blank audio key/URL inherit (`||`, so ConfigPanel must OMIT blank audio fields when saving); `audioModel` falls back to `model` ONLY when `audioProvider` is unset (an explicit different provider gets no vision-model guess). llm.ts, App.tsx, ConfigPanel live-form fallbacks, and the CLI must go through the resolvers/this pattern, never ad-hoc `audio*` reads. `openai-compatible` audio routes directly to `<baseUrl>/audio/transcriptions` (no chat-first attempt; generic servers' rejection strings are too varied) — see `buildTranscriptionUrl` / `convertAudioWithOpenAICompatible` in `src/services/llm.ts`. That endpoint is neither format- nor length-agnostic: llama.cpp-family servers decode only wav/mp3/flac natively (anything else → 400 "Failed to load image or audio file"; the path pre-transcodes to mp3 via the ffmpeg IPC), and LLM-backbone ASR models (Qwen3-ASR etc.) bill ~12.5 audio tokens/s so long uploads hit the server's context — `parseContextOverflow` recognizes that 400 and `chunkSecondsForContext` sizes a chunked retry from the reported `n_ctx`. Whisper-family servers hit neither limit. Both chunked paths share the `transcribeFfmpegChunks` loop — don't fork it.
- **Platform-specific window chrome** — `electron/main.ts` sets `frame: false` with a custom-drawn title bar on Windows/Linux, but `frame: true` + `titleBarStyle: 'hiddenInset'` on macOS to use native traffic-light controls. `electronAPI.platform` (exposed via preload) drives whether `App.tsx` renders the custom `window-controls` cluster — never render it unconditionally again.
- **Renderer hardening** — `sandbox: true` on the `BrowserWindow`, a CSP is injected via `session.defaultSession.webRequest.onHeadersReceived` in production only (would break Vite HMR in dev), and `will-navigate`/`setWindowOpenHandler` route any link click (e.g. from rendered markdown) to `shell.openExternal` instead of navigating/spawning app windows. Keep these in sync if `electron/main.ts` is restructured.
- **Shared types live in `src/types.ts`** — `AppConfig` and `ElectronAPI` are declared there once and imported by the renderer, `electron/main.ts`, `electron/preload.ts`, and `src/electron.d.ts`. They were previously redeclared in five places and kept in sync by hand. These are `import type`, so they erase completely. Main also *value*-imports `src/utils/fileKind.ts` for the MIME tables — that is safe only because it's a dependency-free leaf module; don't value-import anything from `src/` that pulls in the renderer's module graph.
- **pdfjs-dist worker** — `src/utils/pdf.ts` imports the worker URL straight from the package (`pdfjs-dist/build/pdf.worker.min.mjs?worker&url`), so Vite bundles it as a hashed asset; the type declaration for that import lives in `src/vite-env.d.ts`. (the leftover `public/pdf.worker.min.mjs` copy from an older setup has since been deleted.) Vite config excludes `pdfjs-dist` from `optimizeDeps`.
- **unlimited-ocr models need special prompting** — the self-hosted `unlimited-ocr` model family (any model id containing that string, served via openai-compatible or Gemini) collapses when given the generic OCR system prompt and answers in a grounded `type [x1,y1,x2,y2]text` line format. Detection (`isUnlimitedOcrModel`) and the grounded-output parser (`parseGroundedOcr`) live only in `src/utils/unlimited-ocr.ts`; `src/services/llm.ts` sends it the bare `"OCR:"` task prompt with *no* system message (the `systemPrompt` argument of `streamOpenAIChat` is `string | null` for exactly this reason) and post-processes through `parseGroundedOcr`. Don't add "generic" prompt handling for these model ids elsewhere.
- **pdfjs in Node is a different setup entirely** (`src/pdf-node.ts`, CLI only) — it needs the **legacy** build (`pdfjs-dist/legacy/build/pdf.mjs`; the default build silently drops every glyph and renders blank pages), `Path2D`/`DOMMatrix` globals from `@napi-rs/canvas` installed *before* pdfjs is evaluated (hence the separate `src/pdf-node-globals.ts`, which must stay the first import), a `Uint8Array` rather than a `Buffer` (v4 rejects Buffers), a locally-resolved `workerSrc` as a `file://` URL, and `standardFontDataUrl` as a plain path with a trailing separator (a `file://` URL fails — Node reads it with `fs`). All five are required; removing any one breaks CLI PDF conversion.
- **Promise.try polyfill** — lives in `src/polyfills.ts`, imported first by `src/main.tsx`. It cannot go inline in `main.tsx`: ES imports are evaluated before any statement in the importing file, so it would run after pdfjs was already loaded. It also only installs when `Promise.try` is missing.
- **Conversion uses refs for conflict strategy** — `handleConvert` reads `conflictStrategyRef` and `existingFilesRef` (not state) to avoid stale closures when called from the conflict dialog buttons. `conflictStrategyRef` is a ref *only*; it was previously mirrored from state nothing ever set, so it silently kept the previous run's strategy. Reset it explicitly, not via a setter.
- **Convert button disabled after completion** — `batchStatus === 'done'` disables the button in `StatusBar.tsx`. Reset by loading new files.
- **Model fetch must handle /v1 in baseUrl** — `fetchAvailableModels` in `src/services/llm.ts` checks if baseUrl ends with `/v1` before appending `/v1/models`. LM Studio's default base URL includes `/v1`, so blindly appending causes `/v1/v1/models`. `buildTranscriptionUrl` uses the same rule for `/audio/transcriptions` — the two must keep agreeing or the model dropdown and the transcription request point at different servers.
- **Bundled ffmpeg must be spawned from app.asar.unpacked** — `ffmpeg-static` resolves its binary to an `app.asar/...` path and does no asar rewriting; Electron's fs shim makes that path *readable*, but `spawn()` hits the kernel, which treats `app.asar` (a file) as a directory component and fails with ENOTDIR. `resolveFfmpegBinary` in `electron/main.ts` rewrites `app.asar/` → `app.asar.unpacked/` (a no-op in dev), and `electron-builder.yml` `asarUnpack`s `node_modules/ffmpeg-static/**`. Both halves are required for audio splitting in packaged builds.

## Architecture

- `electron/main.ts` — Main process: IPC handlers (config CRUD, directory dialog, file read/write, folder operations, audio splitting), navigation/window-open hardening, CSP header injection, platform-aware window chrome. Imports `AppConfig` from `src/types.ts`; on-disk `StoredConfig` additionally has `apiKeyEncrypted`/`apiKeysEncrypted` and the audio counterparts `audioApiKeyEncrypted`/`audioApiKeysEncrypted` (same safeStorage scheme, separate flags). Renderer-supplied paths go through `assertSafePath`/`assertExtension` first — absolute and traversal-free, writes limited to `.md`, reads to known media types — and `cleanup-temp-dir` is confined to this app's own `mmc-audio-*` directories under the system temp dir.
- `electron/preload.ts` — Implements the `ElectronAPI` contract from `src/types.ts` and exposes it as `window.electronAPI` via `contextBridge` (contextIsolation: true, sandbox: true). Also exposes `platform` (`process.platform`) for renderer-side OS branching, and `getPathForFile` — use that instead of `File.path`, which Electron removed in v32; it is backed by `webUtils.getPathForFile` (Electron 29+, the current Electron is 45), so there is no `File.path` fallback any more.
- `src/types.ts` — Single source of truth for `AppConfig` and `ElectronAPI`.
- `src/electron.d.ts` — Just binds `window.electronAPI` to `ElectronAPI` from `src/types.ts`. Nothing to keep in sync by hand any more.
- `src/services/llm.ts` — LLM client abstraction. Anthropic, OpenAI/openai-compatible/Gemini/Ollama/Mistral/OpenRouter paths (Ollama rides the OpenAI client with `/v1` appended). Both entry points resolve credentials through `resolveVisionSettings`/`resolveAudioSettings` first, so a saved `audioProvider` different from `provider` transcribes against its own endpoint. Audio routing per resolved provider: Gemini/audio + OpenAI/OpenRouter chat-first (`input_audio` content part) — OpenAI/OpenRouter fall back to their dedicated `/audio/transcriptions` endpoint when chat rejects the model (OpenRouter splits long recordings via ffmpeg IPC, 5-minute chunks); Mistral always uses its dedicated endpoint (`diarize: true`, real segments); `openai-compatible` posts multipart directly to `<baseUrl>/audio/transcriptions` (`buildTranscriptionUrl` handles the `/v1` question the same way the models endpoint does) — deliberately not chat-first. Vision models naming `unlimited-ocr` get the bare `"OCR:"` prompt, no system message, and `parseGroundedOcr` post-processing. API key check uses `resolved.useApiKey` instead of provider-based check. `fetchAvailableModels` handles provider-specific model API formats (OpenAI array, LM Studio single object, Anthropic `/v1/models?limit=1000`, Gemini, Ollama). `fetchAudioCapableModels` queries OpenRouter's `?output_modalities=transcription` catalog, name-matches on OpenAI/Mistral, and returns the unfiltered list for `openai-compatible` (generic servers expose no modality metadata; `ggml-large-v3`-style names defeat pattern matching).
- `src/services/config.ts` — Config loading with env → file → defaults cascade. Uses `import.meta.env.VITE_*` (not `process.env.*`). AppConfig includes `useApiKey` boolean and `outputFolder` string. `VITE_AUDIO_*` env vars merge over the file config independently; unset audio fields stay `undefined` (never `''`) so the resolver's inheritance fires.
- `src/utils/prompt.ts` — `OCR_SYSTEM_PROMPT` (document/vision) and `AUDIO_TRANSCRIPTION_SYSTEM_PROMPT` (chat-model transcription with the grouped speaker/timestamp markdown contract).
- `src/utils/markdown.ts` — `PAGE_SEPARATOR`, `stripExtension()`, `timestampedMarkdownName()` (the "rename" conflict strategy). Output filenames are `<source-basename>.md`.
- `src/utils/image.ts` — `MAX_IMAGE_DIMENSION`, `JPEG_QUALITY`, `fitScale()`, `resizeIfNeeded()`, shared by the PDF renderer and the uploader.
- `src/utils/unlimited-ocr.ts` — `isUnlimitedOcrModel()` detection and `parseGroundedOcr()` (strips the `type [x,y,x,y]` grounded prefix, drops no-text placeholder tags) for the self-hosted unlimited-ocr model family. Dependency-free leaf module; see the prompting gotcha above.
- `src/services/providerDefaults.ts` — `PROVIDER_DEFAULTS`, `getDefaultConfig()`, `supportsAudio()`, `AUDIO_CAPABLE_PROVIDERS` (openai, gemini, mistral, openrouter, openai-compatible), and the `resolveVisionSettings`/`resolveAudioSettings` inheritance rules. Shared with the CLI.
- `src/components/BatchFileList.tsx` — memoized batch list, rendered once and placed into either layout.
- `src/utils/pdf.ts` — PDF rendering via pdfjs-dist (renderer). Render scale capped at 2 and lowered further by `fitScale` to stay within `MAX_IMAGE_DIMENSION`; pages encode once straight to JPEG (no encode/re-encode round trip). Each page is rendered to its own data URI and sent to the LLM as a separate request — deliberate, so local models don't blow their context on a large document. Do not batch pages into one request.
- `src/cli.ts` — Standalone CLI entry (`bin/media-markdown-converter` shims into `dist-cli/cli.js`; build with `npm run build-cli`). Reads `.media-markdown-converter.json` + flags, builds an `AppConfig`, and calls the same `llm.ts` entry points; audio fallbacks go through `resolveAudioSettings`, never ad-hoc. Carries the `--audioProvider`/`--audioModel`/`--audioApiKey`/`--audioBaseUrl` flags. No bundled ffmpeg, so long OpenRouter recordings stay unsplit here.
- `src/main.tsx` — React entry point. Imports `./polyfills` first.
- `src/App.tsx` — App state orchestrator. Batch and single-file conversion share **one** loop: both build a list of `ConversionJob`s (filename, kind, index, deferred `loadPages`, optional `sourcePath`) and `handleConvert` runs it. They used to be two near-identical ~100-line branches — do not fork them again. `handleConvertWithFolder` checks conflicts and shows the dialog first. `batchStatus` tracks the lifecycle (`idle` → `processing` → `done`/`error`). Streamed deltas are coalesced through `handleStreamChunk` and flushed once per animation frame; anything setting an authoritative value must use `setLiveOutputNow`, which cancels the queued flush first (otherwise a late flush re-appends text). An empty conversion result is thrown so it lands in `filesFailed` rather than vanishing from the summary, and `writeFile` is always `await`ed inside the try/catch. The main panel tree is built once into `mainContent` and placed into either the split or plain layout. Renders the custom title bar controls only when `electronAPI.platform !== 'darwin'`.
- `src/components/StatusBar.tsx` — Status text + action buttons. Convert button enabled when config exists and files are loaded. Shows "Open Output Folder" button when folder is set. Shows colored conversion summary (converted/skipped/failed) on done/error.
- `src/components/LiveOutputPanel.tsx` — Real-time streaming output during conversion. Auto-scrolls, copy button, page progress bar. Used in split view during `batchStatus === 'processing'`.
- `src/components/ConfigPanel.tsx` — LLM config form split into a **Documents (vision)** section (provider selector, API key, base URL, model + "Fetch Models", manual model fallback) and an **Audio (transcription)** section with its own provider select (a `__same__` "Same as document provider" sentinel means "inherit" — saved as absent `audioProvider`), key, base URL, model, and independent fetch/recall maps (`audioApiKeys`/`audioBaseUrls`/`audioModelsByProvider`). Blank audio fields are omitted from the saved config so `resolveAudioSettings`' `||`-inheritance works; `syncDefaults`/provider switches touch audio fields only under `__same__`.
- `src/components/ImageUploader.tsx` — Drag-and-drop image/PDF upload.
- `src/components/ImagePreview.tsx` — Single-page image preview with page navigation.
- `electron-builder.yml` — electron-builder config: `mac`/`win`/`linux` targets, shared `icon: build/icon.png` (electron-builder auto-generates `.icns`/`.ico` from it), win signing left disabled, `asarUnpack: node_modules/ffmpeg-static/**` (see ffmpeg gotcha).
- `build/icon.png` (+ source `icon.svg`) — App icon, 1024x1024.
- `.github/workflows/build.yml` — `sanity` (tsc + vite build only, runs on every push/PR) and `package` (full electron-builder matrix across linux/mac/win, runs only on `v*` tag pushes, uploads installers as artifacts), followed by a `release` job that publishes the artifacts to a GitHub Release. Split this way so routine commits don't pay for three full native packaging builds — only tagged releases do.
- `scripts/` — Build helper scripts (`7za-wrap.js`, `prepare-wincodesign.cjs`).

## Conventions

- **Path alias**: `@/` → `./src/` (tsconfig + vite both configured). Note: alias path has trailing slash `./src/`.
- **TypeScript**: strict mode, `noUnusedLocals`, `noUnusedParameters` enabled.
- **CSS**: BEM-like naming (`component__element--modifier`). Dark theme is Catppuccin Mocha, hardcoded in `src/styles.css` — no CSS framework. `styles.css` opens with a `:root` block of custom properties (`--bg`, `--surface`, `--border`, `--text`, `--text-muted`, `--accent`, `--error`, `--success`); **new styles must use the custom properties**, older blocks below hardcode the same literals. All of it lives in `styles.css`; ConfigPanel used to inject its own via an inline `<style>` tag, don't reintroduce that.
- **Service layer**: business logic in `src/services/`, UI in `src/components/`.
- **Shared tables have one home**: provider defaults + audio-capability + audio/vision credential resolution in `src/services/providerDefaults.ts` (importable by the CLI, unlike `services/config.ts`, which uses `import.meta.env`), MIME/extension tables in `src/utils/fileKind.ts`, image downscaling in `src/utils/image.ts`, filename/separator helpers in `src/utils/markdown.ts`.
- **Config field `useApiKey`**: Controls whether a provider requires an API key. When `false` (e.g. LM Studio), API key field is optional and validation is skipped.
- **Conversion flow**: `handleConvertWithFolder` → checks output folder from config → checks file conflicts → shows conflict dialog → calls `handleConvert` with `conflictStrategyRef` set synchronously. Output folder is set in Settings, not prompted at conversion time.

## Dependencies

- **pdfjs-dist**: `^4.10.38` — downgraded for worker import compatibility. Worker imported in the renderer from the package via `?worker&url`; CLI resolves it from `node_modules` at runtime.
- **@anthropic-ai/sdk**: `^0.116.0`
- **openai**: `^7.4.0`
- **ffmpeg-static**: `^5.3.0` — bundled ffmpeg for OpenRouter long-recording splitting; must stay `asarUnpack`ed (see ffmpeg gotcha).
- **@napi-rs/canvas**: `^1.0.2` — `Path2D`/`DOMMatrix` for pdfjs under Node (CLI PDF only); native per-OS binaries.
- **commander**: `^15.0.0` — CLI argument parsing (camelCase flags like `--audioProvider` read back verbatim from `opts`).
- **electron-builder.yml**: External build config (not inline in package.json).

## Delegation

You are the primary orchestrator. For tasks within a subagent's domain, dispatch via `Task` — do not edit owned files directly.

### Subagents (defined in `.opencode/agents/`)

| Agent | Domain |
|---|---|
| `electron` | `electron/main.ts`, `electron/preload.ts`, Electron config, IPC handlers |
| `frontend` | `src/components/*`, `src/App.tsx`, `src/main.tsx`, `src/styles.css`, `index.html` |
| `infra` | `package.json`, `tsconfig*.json`, `vite.config.ts`, `.gitignore`, `src/services/config.ts`, `electron-builder.yml`, `scripts/` |
| `llm` | `src/services/llm.ts`, `src/utils/prompt.ts` |

### Skill Dispatch Matrix

Load the matching skill before dispatching the subagent:

| Task shape | Skill | Subagent(s) |
|---|---|---|
| New React component | `component-scaffold` | `frontend` |
| New config field / setting | `config-extension` | `infra` + `frontend` |
| Styling / CSS changes | `dark-theme` | `frontend` |
| New LLM provider | `provider-integration` | `llm` + `infra` + `frontend` |

### Scratch Files

Subagents must write findings/changes to `.opencode/tmp/<agent>-<task-slug>.md` before returning. Read that file yourself for detail.

### Rules

- Built-in `explore` and `general` agents must never dispatch further subagents.
- Before any tool call: does the file/task belong to a subagent's domain? If yes, dispatch via `Task`.
