# Architecture

## System Overview

Media Markdown Converter is an Electron desktop application (plus a standalone Node CLI sharing the same services) that converts paper notes (photos/PDFs) and audio recordings into digital markdown using LLM vision and audio models. The app uses a renderer-process architecture where the React UI runs in a Vite-dev-server-backed Chromium window, with a Node.js main process handling file system access, native dialogs, credential encryption, and ffmpeg audio splitting.

```
┌─────────────────────────────────────────────────────────┐
│                      BrowserWindow                       │
│  ┌───────────────────────────────────────────────────┐  │
│  │              Renderer Process (React/Vite)        │  │
│  │  ┌─────────────┐  ┌──────────────┐  ┌─────────┐ │  │
│  │  │  Components  │  │   Services   │  │  Utils  │ │  │
│  │  │  (UI layer)  │  │(config, llm, │  │ (pdf,   │ │  │
│  │  │              │  │ providerDefs)│  │ prompt) │ │  │
│  │  └──────┬──────┘  └──────┬───────┘  └────┬────┘ │  │
│  │         │                 │               │       │  │
│  │         ▼                 ▼               │       │  │
│  │  ┌──────────────────────────────────┐     │       │  │
│  │  │   contextBridge → window.electronAPI │     │       │  │
│  │  └────────────────┬─────────────────┘     │       │  │
│  └───────────────────┼────────────────────────┘       │
│                      │ IPC (renderer → main)           │
│  ┌───────────────────┼────────────────────────┐       │
│  │      Main Process (Node.js)                │       │
│  │  ┌────────────────┴──────────────┐         │       │
│  │  │   IPC Handlers (ipcMain)      │         │       │
│  │  │   - config CRUD (safeStorage) │         │       │
│  │  │   - file dialogs (electron)   │         │       │
│  │  │   - file system (fs.promises) │         │       │
│  │  │   - ffmpeg audio splitting    │         │       │
│  │  │   - window management         │         │       │
│  │  └───────────────────────────────┘         │       │
│  └─────────────────────────────────────────────┘       │
└─────────────────────────────────────────────────────────┘
```

LLM SDK calls (OpenAI/Anthropic clients, Gemini/Ollama/Mistral/OpenRouter REST) happen **in the renderer**, not the main process — see "LLM SDK Browser Requirement" below.

## Data Flow

### Document (Vision) Pipeline

```
Image/PDF Input
    │
    ▼
┌──────────────┐
│  ImageUploader │  (drag-drop or file picker)
└──────┬───────┘
       │ readFileAsBase64 / readFileBytes + openPdfDocument() (lazy per-page)
       ▼
┌──────────────┐
│  ImagePreview  │  (multi-page navigation, zoom)
└──────┬───────┘
       │
       ▼
┌──────────────┐
│  handleConvert │  (shared batch loop over ConversionJobs, per-page conversion)
│   /WithFolder  │
└──────┬───────┘
       │ convertImageToMarkdown()
       ▼
┌──────────────┐
│   LLM Service  │  (OpenAI / Anthropic / Gemini / Ollama / Mistral / OpenRouter / OpenAI-compatible / LM Studio)
│              │  (credentials via resolveVisionSettings — always config.provider)
│              │  (model ids naming "unlimited-ocr" get the bare "OCR:" prompt, no
│              │   system message, and parseGroundedOcr post-processing)
│              │  (streaming chunks → full text)
│              │  (customInstructions appended as an
│              │   "Additional instructions" section, except
│              │   unlimited-ocr's bare-prompt contract)
└──────┬───────┘
       │ + optional buildFrontmatter() block (source/model/date)
       ▼
┌──────────────┐
│ write-file IPC │  (save <source-basename>.md to the output folder, or — outputMode
└──────┬───────┘   'source' — next to each source file; resolveOutTarget decides)
       ▼
   Markdown File
```

### Audio (Transcription) Pipeline

```
Audio file (.mp3/.wav/.m4a/.flac/.ogg/.webm/.aac)
    │
    ▼
convertAudioToMarkdown()  — credentials via resolveAudioSettings, which may
    │                       resolve to a *different provider* than vision;
    │                       audioCustomInstructions rides the same request
    │                       (chat system prompt / multipart `prompt` / Gemini
    │                       text part) including per-chunk split posts
    ├─ gemini ────────► streamGenerateContent with transcription system prompt (model guesses grouping)
    ├─ openai / openrouter ─► chat completions with input_audio part first;
    │       on "transcription model" rejection, retry dedicated /audio/transcriptions.
    │       OpenRouter long recordings: split into 5-min MP3 chunks via ffmpeg over IPC
    │       (split-audio-file / split-audio), transcribe sequentially, stitch.
    ├─ mistral ───────► dedicated /audio/transcriptions (diarize=true, segment
    │                   timestamps) → deterministic speaker/gap grouping in code
    └─ openai-compatible ─► direct multipart POST to <baseUrl>/audio/transcriptions
                            (buildTranscriptionUrl; no chat-first attempt)
```

Output: grouped `**Speaker N · HH:MM:SS**` blocks where the transport provides segments/diarization (Mistral) or the model was prompted to produce them (OpenAI/Gemini chat); flat text paragraphized client-side otherwise.

### Config Loading Cascade

```
Env vars (VITE_LLM_* / VITE_AUDIO_*)
    │
    ▼  (if all of provider+model+apiKey present)
Return env config immediately (VITE_AUDIO_* fill the audio fields, each falling back to its VITE_LLM_* twin)
    │
    │  (if env vars incomplete)
    ▼
File config (userData/config.json)
    │
    ▼  (merge with provider defaults; the main provider's audioModel default
    │   applies only when no audioProvider override exists; audio env vars
    │   win over file values)
getDefaultConfig(fileConfig.provider)
    │
    │  (if file read fails / decrypt fails)
    ▼
Default config (OpenAI provider)
```

Caveat: with no saved `config.json` **and** no complete main `VITE_LLM_*` block, the `VITE_AUDIO_*` vars are never consulted — env-only setups must define the main block.

## IPC Contract

### Renderer → Main (invoke)

| Channel | Renderer Param | Main Return | Description |
|---|---|---|---|
| `load-config` | none | `Config \| null` | Read config.json from userData, decrypting `apiKey`/`apiKeys`/`audioApiKey`/`audioApiKeys` via `safeStorage` when their `*Encrypted` flags are set |
| `save-config` | `Config` | `void` | Write config.json to userData, encrypting the same four key fields |
| `read-file-as-base64` | `path` | `string` | File contents as a complete `data:<mime>;base64,…` URI |
| `read-file-bytes` | `path` | `Uint8Array` | Raw bytes — cheaper for PDFs/audio than base64 |
| `write-file` | `path, content, opts?` | `void` | Write text to file; `opts.exclusive` writes with `wx` (O_EXCL) so an existing target fails with EEXIST instead of being overwritten |
| `window-minimize` | none | `void` | Minimize window |
| `window-maximize` | none | `void` | Toggle maximize/unmaximize |
| `window-close` | none | `void` | Close window |
| `window-is-maximized` | none | `boolean` | Check maximized state |
| `open-directory-dialog` | none | `string \| null` | Folder picker |
| `open-folder` | `path` | `void` | Open folder in native file manager |
| `file-exists` | `path` | `boolean` | Check file existence |
| `split-audio-file` | `filePath, chunkSeconds` | `{ dir, files }` | ffmpeg-split an on-disk file into sequential MP3 chunks (preferred form) |
| `split-audio` | `audioBase64, chunkSeconds` | `{ dir, files }` | Same, for callers holding only bytes; stages base64 to a temp file first |
| `cleanup-temp-dir` | `dirPath` | `void` | Remove a chunk temp dir; confined to this app's `mmc-audio-*` dirs under the system temp dir |
| `take-initial-files` | none | `string[]` | Drain the OS open-file queue (argv / second-instance / `open-file`) — paths land in the batch without auto-convert |
| `watch-folder` | `path` | `void` | Start/replace the single watch session (fs.watch, 750ms de-bounce, `isWatchableNewFile` filter, per-session dedupe) |
| `unwatch-folder` | none | `void` | Close the watch session |
| `append-history` | `entry` | `void` | Sanitized JSONL append to `<userData>/conversion-history.jsonl` (one line per converted/partial/failed job; skipped jobs are not logged) |

All renderer-supplied paths pass `assertSafePath` (absolute, traversal-free) and, for reads/writes, `assertExtension` (known media types in, `.md` out).

### Preload-only (no IPC round trip)

- `platform` — `process.platform`, drives custom title-bar rendering (see "Window Chrome").
- `getPathForFile(file)` — absolute path of a dropped File (`webUtils.getPathForFile`; the pre-Electron-32 `File.path` fallback was dropped when the app moved to Electron 45).

### Main → Renderer (send)

| Channel | Payload | Description |
|---|---|---|
| `window-state-changed` | `{ maximized: boolean }` | Fired on maximize/unmaximize |
| `open-files` | `string[]` | OS-opened media files pushed to the renderer; the send is a PEEK — the queue itself is drained only by the `take-initial-files` pull, so a reload can't lose files |
| `folder-files` | `string[]` | De-bounced batch of new realpath'd files from the watch session |

## Component Hierarchy

```
App (state orchestrator)
├── container (root wrapper)
│   ├── top-bar (title, Settings btn, window controls on win/linux only)
│   ├── main-panel
│   │   └── main-panel__split (during conversion)
│   │       ├── ImageUploader (dropzone, file picker)  ← initial state
│   │       ├── ImagePreview (image display, nav, zoom) ← loaded state
│   │       ├── BatchFileList (memoized batch file list)
│   │       └── LiveOutputPanel (real-time output during conversion)
│   │           └── textarea (read-only output)
│   └── StatusBar (status text, action buttons, usage/cost)
├── ConfigPanel (modal: "Documents (vision)" + "Audio (transcription)" sections, output folder)
│   └── ConflictDialog (modal, file conflict)    ← when showConflictDialog
└── overlay (backdrop)
```

### Component Details

| Component | Location | Purpose |
|---|---|---|
| `App` | `src/App.tsx` | State orchestrator, shared batch/single conversion loop, conflict handling, stream-delta coalescing |
| `TopBar` | `src/App.tsx` (inline) | Title, Settings button, custom window controls (non-macOS only) |
| `ImageUploader` | `src/components/ImageUploader.tsx` | Drag-drop zone (files + folders via `getFilesFromEvent`/`directoryDrop`), clipboard paste (`pasteFiles`), file picker, PDF loading indicator, resize-on-upload via `utils/image` |
| `ImagePreview` | `src/components/ImagePreview.tsx` | Image display, page navigation, zoom controls |
| `BatchFileList` | `src/components/BatchFileList.tsx` | Memoized batch list, rendered once and placed into either layout |
| `LiveOutputPanel` | `src/components/LiveOutputPanel.tsx` | Real-time streaming output, copy button (always raw), page progress, **Raw ⇄ Preview** toggle (react-markdown, no rehype-raw — model HTML renders as text; preview styles in `src/styles.preview.css`) |
| `StatusBar` | `src/components/StatusBar.tsx` | Status text, active model, token usage + estimated cost (`estimateCost`, shown only when the model is priced), Convert/Abort/Open Folder, done/failed summary, **Watching \<folder\>** indicator + session Stop |
| `ConfigPanel` | `src/components/ConfigPanel.tsx` | Modal with **Documents (vision)** and **Audio (transcription)** sections; audio provider select uses a `__same__` "inherit" sentinel; blank audio fields omitted when saving; per-provider recall maps on both sides; per-side **Test connection**; custom-instructions textareas; output-mode select (fixed / next-to-source); frontmatter enable+fields; watch-folder row. Save spreads the loaded config first so form-unowned fields survive. |
| `ConflictDialog` | `src/App.tsx` (inline) | File conflict resolution: skip, overwrite, rename |

## LLM Provider Matrix

| Provider | SDK / Transport | Streaming | Base URL Default | API Key Required | Audio Transcription |
|---|---|---|---|---|---|
| OpenAI | `openai` npm package | Yes (`stream_options.include_usage`) | `https://api.openai.com` | Yes | chat `input_audio` first, dedicated `/audio/transcriptions` on rejection |
| Anthropic | `@anthropic-ai/sdk` | Yes (stream API) | `https://api.anthropic.com` | Yes | no |
| OpenAI-Compatible | `openai` npm package | Yes | (user-provided) | Yes | direct multipart POST to `/audio/transcriptions` |
| LM Studio | `openai` npm package | Yes | `http://localhost:1234/v1` | No (optional) | no (use `openai-compatible` to reach its Whisper endpoint) |
| Gemini | REST `fetch()` with `ReadableStream` | Yes (`alt=sse` framing) | `https://generativelanguage.googleapis.com` | Yes | yes (prompted markdown, all models multimodal) |
| Ollama | `openai` npm package (chat via `<baseUrl>/v1`) | Yes | `http://localhost:11434` | No | no |
| Mistral | REST (OCR: dedicated `/ocr`; audio: `/audio/transcriptions`) / OpenAI-compatible chat for other models | OCR/audio: no (single response) | `https://api.mistral.ai/v1` | Yes | yes — real diarization + segment timestamps |
| OpenRouter | `openai` npm package (`X-Title` header) | Yes | `https://openrouter.ai/api/v1` | Yes | chat first, dedicated STT endpoint on rejection; long files ffmpeg-split into 5-min chunks (desktop app only) |

Models naming `unlimited-ocr` (any OpenAI-compatible or Gemini deployment) bypass the generic OCR system prompt entirely — see "unlimited-ocr Special Case" below.

### Model Fetching

`fetchAvailableModels(provider, apiKey, baseUrl)` handles per-provider formats:

- **OpenAI / OpenAI-Compatible / LM Studio / Mistral / OpenRouter**: `GET <baseUrl>/models or /v1/models` → `{ data: [{ id, ... }] }`; LM Studio may also return a single `{ id, ... }` object instead of an array
- **Anthropic**: `GET https://api.anthropic.com/v1/models?limit=1000` → `{ data: [{ id, ... }] }` (needs the `anthropic-dangerous-direct-browser-access` header from the renderer)
- **Gemini**: `GET /v1beta/models?pageSize=1000` → `{ models: [{ name, supportedGenerationMethods }] }` — filters for `generateContent` support
- **Ollama**: `GET /api/tags` → `{ models: [{ name, ... }] }`

Filtered variants used by the Settings dropdowns:

- `fetchVisionCapableModels` — implemented for OpenRouter only (the Settings panel calls it just there): client-side filter on `architecture.input_modalities` including `image` (its ~400-model catalog is mostly text-only). Returns `[]` for every other provider, so callers must not treat an empty result as "nothing is vision-capable".
- `fetchAudioCapableModels` — OpenRouter queries the dedicated `?output_modalities=transcription` catalog; OpenAI/Mistral name-match (`audio|whisper|transcribe`, `voxtral`, minus Mistral `small|tts|realtime`); Gemini and openai-compatible return the full list unfiltered (no modality metadata / all-multimodal).

### URL Handling Gotcha

LM Studio's default base URL ends with `/v1`. Both `fetchAvailableModels` (for `/v1/models`) and `buildTranscriptionUrl` (for `/v1/audio/transcriptions`) check `baseUrl.endsWith('/v1')` before appending, so base URLs with or without `/v1` work for both endpoints. The two must keep agreeing, or the model dropdown and the actual transcription request point at different servers.

## Config System

### AppConfig Interface

```typescript
type LLMProvider = 'openai' | 'anthropic' | 'openai-compatible' | 'lmstudio' | 'gemini' | 'ollama' | 'mistral' | 'openrouter';

interface AppConfig {
  provider: LLMProvider;       // document/vision provider
  model: string;               // vision model
  audioModel?: string;         // transcription model (falls back to model only when audioProvider is unset)
  apiKey: string;
  apiKeys?: Record<string, string>;    // per-provider key recall
  baseUrl: string;
  baseUrls?: Record<string, string>;   // per-provider URL recall
  useApiKey: boolean;          // false = API key is optional (local providers)
  availableModels: string[];   // cached from fetchAvailableModels
  audioModels?: string[];      // cached from fetchAudioCapableModels
  modelsByProvider?: Record<string, string>;
  audioModelsByProvider?: Record<string, string>;
  // Independent audio side — absent fields inherit the vision ones via
  // resolveAudioSettings() in src/services/providerDefaults.ts.
  audioProvider?: LLMProvider;
  audioApiKey?: string;
  audioBaseUrl?: string;
  audioUseApiKey?: boolean;
  audioApiKeys?: Record<string, string>;   // per-audio-provider key recall
  audioBaseUrls?: Record<string, string>;  // per-audio-provider URL recall
  outputFolder?: string;       // set in Settings, not prompted at conversion time
  watchFolder?: string;        // auto-convert trigger folder (Settings-owned); absent/blank = no watch
  customInstructions?: string;       // appended as an "Additional instructions" section to the vision system prompt
  audioCustomInstructions?: string;  // audio-side twin — does NOT inherit the vision one
  outputMode?: 'fixed' | 'source';   // 'source' writes <basename>.md next to each source file (folder, when set, still wins)
  frontmatter?: {                    // opt-in provenance block composed at write time (buildFrontmatter)
    enabled?: boolean; source?: boolean; model?: boolean; date?: boolean;
  };
}
```

`resolveVisionSettings(config)` / `resolveAudioSettings(config)` in `src/services/providerDefaults.ts` are the **single** home of the audio-vs-vision inheritance rules (`audioProvider ?? provider`; blank audio key/URL inherit; `audioModel` falls back to `model` only when `audioProvider` is unset; `audioUseApiKey ?? useApiKey`). The renderer, the CLI, and App.tsx's displayed-model logic all go through them.

### Provider Defaults

| Provider | Default Model | Default Audio Model | Default Base URL | useApiKey | Audio capable |
|---|---|---|---|---|---|
| openai | gpt-4o | gpt-4o-audio-preview | https://api.openai.com | true | yes |
| anthropic | claude-opus-5 | — | https://api.anthropic.com | true | no |
| openai-compatible | (empty) | (empty) | (empty) | true | yes (direct `/audio/transcriptions`) |
| lmstudio | (empty) | — | http://localhost:1234/v1 | false | no (use openai-compatible to reach its Whisper endpoint) |
| gemini | gemini-2.5-flash | gemini-2.5-flash | https://generativelanguage.googleapis.com | true | yes |
| ollama | (empty) | — | http://localhost:11434 | false | no |
| mistral | pixtral-large-latest | voxtral-mini-latest | https://api.mistral.ai/v1 | true | yes |
| openrouter | (empty) | (empty) | https://openrouter.ai/api/v1 | true | yes |

### Config Storage

Config is stored at `<userData>/config.json` where `userData` is:
- **Windows**: `%APPDATA%/media-markdown-converter/config.json`
- **macOS**: `~/Library/Application Support/media-markdown-converter/config.json`
- **Linux**: `~/.config/media-markdown-converter/config.json`

On disk the four credential fields (`apiKey`, `apiKeys`, `audioApiKey`, `audioApiKeys`) are base64 `safeStorage`-encrypted whenever OS-level encryption is available, each marked by a companion flag (`apiKeyEncrypted`, `apiKeysEncrypted`, `audioApiKeyEncrypted`, `audioApiKeysEncrypted`); otherwise they're plaintext. A per-field decrypt failure is RESCUED in the `load-config` handler (`src/utils/decryptRescue.ts`): only that credential blanks, the rest of the config survives, and a transient `credentialsDecryptFailed: string[]` rides to the renderer (never persisted). A total load failure (corrupt JSON/missing file) still yields `null` → defaults. The ConfigPanel save payload spreads the loaded config first, so config fields the form doesn't own (instructions, outputMode, frontmatter, watchFolder, …) survive a save round-trip.

### useApiKey Field

The `useApiKey` boolean controls validation behavior:
- `true` → API key required, validation enforced
- `false` → API key optional, validation skipped (for local providers like LM Studio and Ollama)

`audioUseApiKey` overrides it for the audio pipeline only (`??`, not `||` — a false override must stick).

## PDF Rendering

### Renderer (`src/utils/pdf.ts`, Electron app)

PDFs are rendered to image pages using `pdfjs-dist`. The effective render scale is capped at 2 and lowered as needed by `fitScale` so no page exceeds `MAX_IMAGE_DIMENSION` (2048px). Each page is drawn to a canvas and encoded **once** to a JPEG data URI (quality 0.75) — no decode/re-encode round trip. The worker is imported from the package (`pdfjs-dist/build/pdf.worker.min.mjs?worker&url`), so Vite bundles it as a hashed asset; `pdfjs-dist` is excluded from `optimizeDeps`.

- One data URI per page; callers send one request per page so local models' contexts survive large documents (do not batch)
- Pages rendered sequentially (not parallel) to avoid memory pressure; canvas backing stores released as soon as encoded
- `GlobalWorkerOptions.workerSrc` set once at module load time
- `verbosity: ERRORS` suppresses pdfjs XFA chatter (replacing an older console-global swap)

### Node (`src/pdf-node.ts`, CLI)

Completely different setup: legacy pdfjs build, `Path2D`/`DOMMatrix` globals from `@napi-rs/canvas` installed before pdfjs loads (`src/pdf-node-globals.ts` must stay the first import), `Uint8Array` input, `file://` `workerSrc`, plain-path `standardFontDataUrl`. All five quirks are required — see the corresponding gotcha in `AGENTS.md`.

## Known Technical Decisions

### Stale Closure Prevention

`handleConvert` reads `conflictStrategyRef`, `existingFilesRef` and `batchFilesRef` instead of state so the conflict-dialog buttons and the watch-folder auto-run can't fire against a stale closure. `conflictStrategyRef` is a ref *only* — set synchronously by `handleConvertWithFolder`/the dialog handlers and reset explicitly (it previously mirrored state nothing ever wrote, silently keeping the previous run's strategy). `existingFilesRef`/`batchFilesRef` mirror state in an effect, and `batchFilesRef` is additionally updated synchronously by the OS-open merge before returning — so `handleConvert`/`runWithConflictCheck` read the batch that actually exists, not the one App has rendered.

### Promise.try Polyfill

`globalThis.Promise.try` is polyfilled in `src/polyfills.ts`, which `src/main.tsx` imports **first** — the polyfill must run before pdfjs is evaluated, and an inline snippet in `main.tsx` would run after its imports. It only installs when `Promise.try` is missing.

### Window Chrome

`electron/main.ts` is platform-aware: `frame: true` + `titleBarStyle: 'hiddenInset'` on macOS (native traffic lights, hidden title), fully frameless (`frame: false`) on Windows/Linux with custom window controls rendered by `App.tsx` — gated on `window.electronAPI.platform !== 'darwin'`, never rendered unconditionally. Frameless windows rely on CSS `-webkit-app-region: drag` for drag-to-move.

### Renderer Hardening

`sandbox: true` + `contextIsolation: true` on the BrowserWindow. In production a CSP is injected via `session.defaultSession.webRequest.onHeadersReceived` (`script-src 'self'`; `connect-src` stays open because users point providers at arbitrary local/remote base URLs) — dev skips it to keep Vite HMR working. `will-navigate` and `setWindowOpenHandler` send any `http(s)` link (e.g. inside rendered markdown) to `shell.openExternal` and deny in-app navigation/window spawns.

### ffmpeg Audio Splitting (OpenRouter Long Recordings)

OpenRouter's synchronous `/audio/transcriptions` endpoint kills long single requests (documented 60s upstream timeout plus an observed client/connection-duration limit), so recordings over 5 minutes are split into sequential MP3 chunks (128kbps) by a bundled ffmpeg binary spawned in the **main** process, transcribed in order, and stitched with space-separated deltas. MP3 keeps each upload small; streaming via ffmpeg keeps memory flat regardless of length (the earlier Web-Audio-based splitter held whole recordings as PCM and crashed the renderer).

`ffmpeg-static` resolves its binary to an `app.asar/...` path that `spawn()` can't execute (ENOTDIR — the kernel walks the asar *file* as a directory), so `electron/main.ts` rewrites the path to `app.asar.unpacked/` and `electron-builder.yml` unpacks `node_modules/ffmpeg-static/**`. The CLI does the same asar rewrite in `src/utils/ffmpegCli.ts` (`resolveFfmpegBinary` + `splitAudioToMp3Segments`) and runs its own `--chunk-seconds` split loop — no IPC — so long recordings chunk there too (temp dirs cleaned in `finally`).

### OS Integration & Unattended Mode

`requestSingleInstanceLock` at module scope: a second instance quits after its
argv media paths are forwarded to the first, which focuses/restores its window.
Opened files (initial argv, second-instance argv, macOS `open-file`) are
extension-filtered (`READABLE_EXTENSIONS`), realpath'd and queued in main;
`drainPendingOpenFiles()` is the only drain, exposed via `take-initial-files`
while `open-files` pushes a PEEK of the same queue (a reload can re-pull, nothing
is lost). The renderer merges paths into the batch (`src/utils/openFiles.ts`:
replace-when-empty else append, de-dupe by path) — **no auto-convert** from
open-with. `electron-builder.yml` advertises `fileAssociations` for the supported
types and `publish: github` for the updater.

The watch folder (`config.watchFolder`, set only in Settings) runs one main-side
fs.watch session (`electron/ipc/system.ts`): new-file events are de-bounced
750ms, filtered by the pure, unit-tested `isWatchableNewFile` (supported
extension, not `.md`/hidden/`.part`/`.crdownload`), de-duped per session, and
pushed as `folder-files`. App auto-runs them through the same
`runWithConflictCheck` → `handleConvert` path scoped to the new indices,
one run at a time (later arrivals queue); it requires an explicit `outputFolder`.
Because watching implies unattended, `setupAutoUpdater` early-returns when a
watchFolder is configured (guarded plaintext read of config.json; unreadable =
treated as unset). Otherwise electron-updater is lazily required after ready
(dev/no-`app-update.yml` = silent no-op, never crash) and prompts
restart-to-install on `update-downloaded`.

Window bounds + maximized flag persist to `<userData>/window-state.json`
(debounced, saved only for un-maximized bounds, restored behind a
`screen.getAllDisplays` sanity check; corrupt file = 1200x800 defaults).
Each job outcome also appends a sanitized JSONL line to
`<userData>/conversion-history.jsonl` (best-effort `.catch`, never fails a job).

### unlimited-ocr Special Case

The self-hosted `unlimited-ocr` model family is trained on exactly two bare task prompts (`OCR:`, `Advanced Recognition:`) and answers in a grounded `type [x1, y1, x2, y2]content` line format. Sending it the generic OCR system prompt makes it collapse, so `llm.ts` detects it by model name (`isUnlimitedOcrModel` in `src/utils/unlimited-ocr.ts`), omits the system message entirely (`streamOpenAIChat`'s system prompt is `string | null`), sends `"OCR:"` as a user text part, and converts the grounded output back to plain text (`parseGroundedOcr`), dropping standalone no-text placeholder tags.

### Env Var Precedence

`VITE_LLM_PROVIDER`, `VITE_LLM_MODEL`, `VITE_LLM_API_KEY` in `.env` take precedence over saved `config.json`. If all three are set, `loadConfig()` returns immediately without reading the file. `VITE_LLM_BASE_URL` is used as a fallback for the base URL. `VITE_AUDIO_PROVIDER`/`_MODEL`/`_API_KEY`/`_BASE_URL` override the audio side independently (in the file branch they win over saved values) and fall back to their `VITE_LLM_*` twins when unset; unset audio fields stay `undefined` (never `''`) so the resolver's inheritance fires.

### LLM SDK Browser Requirement

Both `openai` and `@anthropic-ai/sdk` are instantiated in the renderer process (browser env). Both constructors must include `dangerouslyAllowBrowser: true` or they throw on startup. This is a security warning bypass — the SDKs are designed for Node.js but work in the browser with proper CORS and API key handling.

## Testing

- **Unit** (`npm test`, vitest, node env, glob `src/**/*.test.ts`): the pure leaves — path guards, outcomes, pool, pageSource, provider defaults/recall, decrypt rescue, markdown/frontmatter, out-target, directoryDrop/pasteFiles mappers, openFiles merge, fileKind, unlimited-ocr, and `llm.test.ts` which treats `src/services/llm.ts` as a black box (asserting outgoing request bodies).
- **E2E** (`npm run test:e2e`, opt-in): `@playwright/test` `_electron.launch` of the **built** app (`e2e/global-setup.mjs` runs `tsc && vite build` when `dist/`/`dist-electron/` are stale) under a temp `--user-data-dir` with a seeded plaintext `config.json` pointing at `e2e/mock-llm-server.mjs` (OpenAI-compatible `/v1/models` + streaming `/v1/chat/completions` with `stream_options.include_usage`). The spec launches with a real PNG in argv (exercising the OS open-with queue), clicks Convert, and asserts the exact mock markdown in the output folder plus the converted badge and usage line. Runs fully headless (`--ozone-platform=headless`, plus `setViewportSize` because the headless platform reports a 1×1 screen — do NOT add `--screen-info`, it SIGTRAP-crashes Electron 45.6); the seed config must use provider `openai-compatible`, since `createOpenAIClient` deliberately ignores `baseUrl` for plain `openai` and would hit the real API.
