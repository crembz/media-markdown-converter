# Developer Guide

## Development Workflow

### Prerequisites

- Node.js v18 or later
- An LLM API key (for testing cloud providers)
- LM Studio or Ollama running locally (for testing local providers)

### Setup

```bash
npm install
```

The `prepare` script points `core.hooksPath` at `.githooks/`. The pre-commit hook there refuses commits containing provider API-key-shaped strings or the secret-holding files (`.env`, `config.json`, `.media-markdown-converter.json`) — a backstop behind `.gitignore`, not a replacement for it.

### Running in Development

```bash
npm run dev
```

This starts both the Vite dev server (port 5173) and Electron simultaneously via `vite-plugin-electron`. The app loads the React app from `http://localhost:5173` in development mode and opens DevTools automatically.

### Building

```bash
npm run build
```

Runs the following in order:
1. `tsc` — TypeScript typecheck
2. `vite build` — Vite production build to `dist/` (renderer + electron main/preload via `dist-electron/`)
3. `electron-builder --config electron-builder.yml --publish never` — Package an installer for the host OS

### Building the CLI

```bash
npm run build-cli
node bin/media-markdown-converter --files notes.png --output ./out
```

Compiles `src/cli.ts` to CommonJS in `dist-cli/` via `tsconfig.cli.json`. The app build does **not** produce this; the `bin/` launcher prints a build hint when `dist-cli/` is missing. The CLI shares `src/services/llm.ts` and `src/services/providerDefaults.ts` but not `src/services/config.ts` (that one uses `import.meta.env`, which the CLI's CommonJS target rejects).

### Testing & Linting

```bash
npm test          # vitest run — unit tests over the pure helpers
npm run test:watch
npm run lint      # eslint (flat config, deliberately narrow rule set)
```

Tests live next to their sources (`*.test.ts`) and cover the pure modules — `llm.ts` transcript formatters, `providerDefaults.ts` resolvers, `fileKind.ts`, `markdown.ts`, `unlimited-ocr.ts`. `vitest.config.ts` is deliberately separate from `vite.config.ts` so test runs don't load the Electron plugins. Anything worth testing in `llm.ts` should stay a pure exported function (the transcript/URL helpers are exported for exactly this reason).

### Preview

```bash
npm run preview
```

Starts the Vite preview server for testing the production build without Electron.

### Environment Variables

Create a `.env` file (see `.env.example`):

| Variable | Description | Example |
|---|---|---|
| `VITE_LLM_PROVIDER` | LLM provider name | `openai` |
| `VITE_LLM_MODEL` | Model identifier | `gpt-4o` |
| `VITE_LLM_API_KEY` | API key | `sk-...` |
| `VITE_LLM_BASE_URL` | Custom API base URL | `http://localhost:1234/v1` |
| `VITE_AUDIO_PROVIDER` | Transcription provider (falls back to `VITE_LLM_PROVIDER`) | `openai-compatible` |
| `VITE_AUDIO_MODEL` | Transcription model (falls back to `VITE_LLM_MODEL`) | `whisper-1` |
| `VITE_AUDIO_API_KEY` | Transcription API key (falls back to `VITE_LLM_API_KEY`) | `sk-...` |
| `VITE_AUDIO_BASE_URL` | Transcription base URL (falls back to `VITE_LLM_BASE_URL`) | `http://localhost:8000/v1` |

**Note**: `VITE_LLM_PROVIDER`, `VITE_LLM_MODEL`, and `VITE_LLM_API_KEY` must all be set for the main env block to take effect. When all three are present, they completely override `config.json` — and with no saved config file, the `VITE_AUDIO_*` vars are only consulted through that main block. When the file branch is used, `VITE_AUDIO_*` override the audio fields independently (they don't require the main block) and win over saved values; each falls back to its `VITE_LLM_*` twin when unset.

## Code Style

### CSS Conventions

- **BEM-like naming**: `component__element--modifier`
- **Catppuccin Mocha palette**, hardcoded in `styles.css`. `styles.css` opens with a `:root` block of custom properties — **use these for new styles**:
  - `--bg`: `#1e1e2e` (base)
  - `--surface`: `#313244` (surface0); border: `#45475a` (surface1)
  - `--text`: `#cdd6f4` (text); `--text-muted`: `#a6adc8` (subtext1)
  - `--accent`: `#89b4fa` (blue)
  - `--success`: `#a6e3a1`, `--error`: `#f38ba8`
  - (Older blocks still hardcode some other literals, e.g. the green/yellow/red status shades `#4ade80`/`#facc15`/`#f87171`.)
- No CSS framework; all styles live in `src/styles.css` (ConfigPanel used to inject its own via an inline `<style>` tag — don't reintroduce that)

### TypeScript

- Strict mode enabled (`tsconfig.json`)
- `noUnusedLocals` and `noUnusedParameters` enabled
- Path alias `@/` → `./src/` (configured in both `tsconfig.json` and `vite.config.ts`)

### Naming

- Components: PascalCase (`ConfigPanel.tsx`, `ImageUploader.tsx`, `LiveOutputPanel.tsx`)
- Services: camelCase (`loadConfig`, `convertImageToMarkdown`, `renderPdfPages`)
- Utilities: camelCase (`fitScale`, `parseGroundedOcr`, `timestampedMarkdownName`)
- CSS classes: kebab-case (`image-preview__toolbar`, `live-output-panel__output`, `config-section__title`)
- IPC channels: kebab-case (`load-config`, `read-file-bytes`, `split-audio-file`)

## Adding a New LLM Provider

### 1. Update `LLMProvider` type

Add the provider name to the union in `src/types.ts`:

```typescript
export type LLMProvider =
  | 'openai' | 'anthropic' | 'openai-compatible' | 'lmstudio'
  | 'gemini' | 'ollama' | 'mistral' | 'openrouter' | 'new-provider';
```

### 2. Add provider defaults

Add entry to `PROVIDER_DEFAULTS` in `src/services/providerDefaults.ts` (not `config.ts` — the CLI imports the defaults from here):

```typescript
'new-provider': {
  provider: 'new-provider',
  model: 'default-model',
  baseUrl: 'https://api.example.com',
  useApiKey: true,
  availableModels: [],
},
```

If the provider can transcribe audio, also add it to `AUDIO_CAPABLE_PROVIDERS` in the same file (that gates the Settings panel's audio-provider dropdown, the CLI help, and `supportsAudio`). Audio credentials/model inheritance must stay encoded only in `resolveAudioSettings` — never special-case `audio*` fields elsewhere.

### 3. Add to `fetchAvailableModels` switch

In `src/services/llm.ts`, add a case to the switch statement in `fetchAvailableModels()`. Handle the provider's specific API format for listing models. Also consider `fetchAudioCapableModels`/`fetchVisionCapableModels` if the provider exposes modality metadata.

### 4. Add to `convertImageToMarkdown` conditional

In `src/services/llm.ts`, add a branch on the resolved provider before the OpenAI fallback (the entry points resolve credentials through `resolveVisionSettings`/`resolveAudioSettings` first):

```typescript
if (resolved.provider === 'new-provider') {
  // Implement conversion logic
  return convertWithNewProvider(resolved, imageBase64, onChunk, signal);
}
```

For audio, add the matching branch in `convertAudioToMarkdown` — remember it runs against the *audio-resolved* provider, which may differ from the vision one.

### 5. Add to provider selector

In `src/components/ConfigPanel.tsx`, add the provider to `LOCAL_PROVIDERS` or `REMOTE_PROVIDERS` (they compose `PROVIDER_OPTIONS` for the vision dropdown). The Audio provider dropdown is derived automatically — `AUDIO_CAPABLE_OPTIONS = PROVIDER_OPTIONS.filter(supportsAudio)` — so a provider added to `AUDIO_CAPABLE_PROVIDERS` in step 2 shows up there with no UI change.

### 6. Update validation

In `ConfigPanel.tsx` `validate()`, add any provider-specific field requirements (e.g., base URL).

### 7. Update documentation

Update `docs/ARCHITECTURE.md` provider matrix and `README.md` feature list (and the CLI help's provider list in `src/cli.ts`).

## Components

### LiveOutputPanel

`src/components/LiveOutputPanel.tsx` displays real-time conversion output during processing:

- Shows current file index (`File X/Y`) or "Converting" for single images
- Shows current page progress (`Page X/Y`) when converting multi-page PDFs
- Auto-scrolls to bottom as new content arrives
- Copy button copies output to clipboard with "Copied!" feedback
- Progress bar shows page completion percentage
- Used only during `batchStatus === 'processing'` (split view with input)

Streamed deltas arrive through `App.tsx`'s `handleStreamChunk` and are coalesced into one state update per animation frame; anything setting an authoritative panel value must go through `setLiveOutputNow`, which cancels a queued flush first (a late flush would re-append text).

### Output Filenames

There is no separate filename module. Output files are named `<source-basename>.md` via `stripExtension()` in `src/utils/markdown.ts`; the "rename" conflict strategy switches to `timestampedMarkdownName()` (e.g. `notes_2026-08-13T09-41-07.md`). Multi-page documents are joined with `PAGE_SEPARATOR` (`\n\n---\n\n`) inside the single output file.

## Config System Deep Dive

### Loading Order

1. **Env vars** — If `VITE_LLM_PROVIDER`, `VITE_LLM_MODEL`, and `VITE_LLM_API_KEY` are all set, return immediately (`VITE_AUDIO_*` fill/override the audio fields on either branch, falling back to their `VITE_LLM_*` twins)
2. **File config** — Read `<userData>/config.json` via IPC `load-config` (the main process decrypts the four credential fields via `safeStorage`)
3. **Merge with defaults** — Use `getDefaultConfig(fileConfig.provider)` to fill missing fields (the main provider's `audioModel` default applies only when no audio provider override exists)
4. **Final fallback** — OpenAI provider defaults if the file read (or a decryption) fails

### Saving

`saveConfig()` calls IPC `save-config`, which re-encrypts `apiKey`/`apiKeys`/`audioApiKey`/`audioApiKeys` via `safeStorage` when OS-level encryption is available (recording the `*Encrypted` flags) and writes `<userData>/config.json`. The config is reloaded on next app launch. Note the *on-disk* shape carries the extra `apiKeyEncrypted`/`apiKeysEncrypted`/`audioApiKeyEncrypted`/`audioApiKeysEncrypted` fields that never reach the renderer.

The renderer-side ConfigPanel omits blank audio fields when saving — an empty-string `audioApiKey`/`audioBaseUrl` must never reach disk, because `resolveAudioSettings` treats blank as "inherit" (`||`).

### Config File Format

What the renderer sees (`AppConfig`, after decryption):

```json
{
  "provider": "openai",
  "model": "gpt-4o",
  "apiKey": "sk-...",
  "baseUrl": "https://api.openai.com",
  "useApiKey": true,
  "availableModels": ["gpt-4o", "gpt-3.5-turbo"],
  "audioProvider": "openai-compatible",
  "audioModel": "whisper-1",
  "audioBaseUrl": "http://localhost:8000/v1",
  "outputFolder": "C:\\Users\\username\\Documents\\converted"
}
```

## LLM Integration Deep Dive

### Image Conversion Flow

1. `handleConvert` iterates the shared `ConversionJob` list (batch files or single image)
2. For each page, calls `convertImageToMarkdown(config, dataUri, onChunk, signal, onUsage)`
3. The entry point resolves credentials through `resolveVisionSettings(config)` and routes on `resolved.provider`: Anthropic SDK → Gemini REST → Mistral dedicated `/ocr` endpoint (model name contains `ocr`) → OpenAI-compatible chat streaming (covers openai, lmstudio, ollama, mistral non-OCR, openrouter)
4. Models whose id names `unlimited-ocr` skip the system prompt entirely and have their grounded output converted by `parseGroundedOcr` (see `src/utils/unlimited-ocr.ts`)
5. Page results concatenated with `\n\n---\n\n` separator
6. Final result written via `write-file` IPC

### Audio Conversion Flow

`convertAudioToMarkdown` resolves through `resolveAudioSettings` (possibly a different provider than vision), checks `supportsAudio`, then routes: Gemini and OpenAI/OpenRouter use chat with an `input_audio` part first (OpenAI/OpenRouter retry on the dedicated `/audio/transcriptions` endpoint when chat rejects the model — the rejection is detected by message regex, not pre-filtered); Mistral always posts to its dedicated endpoint with `diarize: true` (segments → deterministic speaker/gap grouping via `formatMistralTranscript`); openai-compatible posts multipart directly (`buildTranscriptionUrl`). Long OpenRouter recordings are split into 5-minute MP3 chunks by ffmpeg over IPC (`split-audio-file`, falling back to `split-audio`); the CLI keeps the old single-request behavior.

### Streaming Implementation

- **OpenAI-compatible providers**: `client.chat.completions.create({ stream: true })` with `for await` iteration, plus `stream_options: { include_usage: true }` so the final chunk carries token totals. The system message is omitted entirely when the system prompt is `null` (unlimited-ocr).
- **Anthropic**: `client.messages.stream()` with `content_block_delta` event filtering
- **Gemini**: streaming `fetch()` against `:streamGenerateContent?alt=sse` (without `alt=sse` the endpoint pretty-prints a JSON array whose objects span lines and break line-wise parsing) — tolerates both `data: {...}` SSE framing and bare JSON lines; usage totals are cumulative per chunk, last seen wins
- **Dedicated endpoints (Mistral OCR/transcription, OpenRouter STT, openai-compatible transcription)**: single non-streamed responses; the full text is delivered through `onChunk` once so the live panel still updates

### Error Handling

- Missing API key: throws `'API key is not configured...'`
- Missing model: throws `'Model is not configured...'` / `'Audio model is not configured...'`
- Invalid image format: throws `'Invalid image format...'`
- Unsupported audio provider: throws `'<provider> does not support audio transcription...'`
- Provider API error: throws with HTTP status and response body (`fetchOrThrow`)
- Abort: caught in `handleConvert`, sets `batchStatus` to `'error'`
- Empty conversion results are thrown in `App.tsx` so they land in the failed count rather than vanishing from the summary

## PDF Rendering Deep Dive

### Worker Setup (Renderer)

The worker URL is imported straight from the package, so Vite bundles it as a hashed `dist/assets/pdf.worker.min-*.js` asset:

```typescript
import PdfJsWorker from 'pdfjs-dist/build/pdf.worker.min.mjs?worker&url';
pdfjsLib.GlobalWorkerOptions.workerSrc = PdfJsWorker;
```

(`public/pdf.worker.min.mjs` is a leftover copy from an older setup — nothing loads it.)

### Vite Config

`pdfjs-dist` is excluded from `optimizeDeps` in `vite.config.ts` to prevent Vite from bundling the worker incorrectly.

### Rendering Pipeline (Renderer)

1. `renderPdfPages(source)` takes the file bytes as a `Uint8Array` (`readFileBytes`)
2. `getDocument({ data, verbosity: ERRORS })` loads the PDF
3. For each page (1-indexed): viewport scale = `min(2, fitScale(...))` so the page stays within `MAX_IMAGE_DIMENSION` (2048px) → canvas → `canvas.toDataURL('image/jpeg', 0.75)`
4. Canvas backing stores are zeroed and pages cleaned up immediately; returns array of JPEG data URIs, one per page (one LLM request per page — do not batch)

### Rendering Pipeline (CLI / Node)

`src/pdf-node.ts` uses the **legacy** pdfjs build with `@napi-rs/canvas` globals — five environment quirks (legacy build, pre-installed `Path2D`/`DOMMatrix`, `Uint8Array` input, `file://` worker, plain-path `standardFontDataUrl`) are all mandatory; see the matching gotcha in `AGENTS.md`.

## Build Process Details

### electron-builder Configuration

`electron-builder.yml`: `appId`/`productName`, `files` (dist + dist-electron + ffmpeg-static), `asarUnpack` for the ffmpeg binary, shared `icon: build/icon.png`, targets per platform (nsis on Windows — oneClick disabled — dmg+zip on macOS, AppImage+deb on Linux), win signing disabled.

### CI (.github/workflows/build.yml)

Two paths: `sanity` (tsc + vite build, every push/PR) and `package` (three-OS electron-builder matrix, `v*` tags only) followed by a `release` job that publishes the installers to a GitHub Release with `gh release create`.

### Build Scripts

- `scripts/7za-wrap.js` — 7-Zip wrapper for electron-builder compression
- `scripts/prepare-wincodesign.cjs` — Windows code signing preparation

## Troubleshooting

### LLM Returns Empty Response

- Check that the provider server is running (LM Studio / Ollama)
- Verify the model name matches an available model
- Check network connectivity for cloud providers
- Verify API key in config panel
- If the model name contains `unlimited-ocr`: it ignores the generic OCR prompt by design and only understands `OCR:` — garbage/looping output usually means the endpoint is serving something other than the real unlimited-ocr weights under that name

### PDF Rendering Fails

- Check that `vite.config.ts` excludes `pdfjs-dist` from `optimizeDeps` (the worker is bundled from the package, not served from `public/`)
- Large PDFs may cause memory pressure — pages render sequentially and canvases are released per page
- CLI PDF conversion going blank is almost always a missing pdfjs-in-Node quirk (legacy build / canvas globals / Uint8Array input) — see the AGENTS.md gotcha

### Audio Splitting Fails in a Packaged Build

- `ffmpeg exited with code N` or ENOTDIR means the asar unpacking pair came apart: `electron-builder.yml` must `asarUnpack` `node_modules/ffmpeg-static/**` **and** `resolveFfmpegBinary` in `electron/main.ts` must rewrite the spawn path to `app.asar.unpacked`

### Config Not Saved

- Check that `userData` directory is writable
- On Windows: `%APPDATA%/media-markdown-converter/`
- On macOS: `~/Library/Application Support/media-markdown-converter/`

### Config Resets on Launch

- A `safeStorage` decrypt failure (key moved between machines, OS keychain reset) makes the IPC handler throw and the app falls back to defaults — the fix is re-entering the key; check the console for the decrypt error

### LM Studio Connection Refused

- Start LM Studio server (bottom-right "Local Server" → "Start Server")
- Verify base URL matches the server port (default: `http://localhost:1234/v1`)
- Check that "Require API Key" setting matches your `useApiKey` toggle
- For audio through LM Studio, set the audio provider to `openai-compatible` (LM Studio's own entry has no audio path) — the transcription endpoint follows the same `/v1`-suffix rule as the models endpoint

### Model Fetch Fails

- Verify base URL is correct for the provider
- LM Studio: models may only be available after loading a model in the UI
- Ollama: run `ollama list` to verify models are installed
- Cloud providers: verify API key has correct permissions
- Anthropic from the renderer additionally needs the `anthropic-dangerous-direct-browser-access` header (set in `fetchAvailableModels`)
