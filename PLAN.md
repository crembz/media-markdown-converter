# Refactor Plan — Performance, Robustness, Code Health

Authored 2026-12-04 against `d8d98ff` (post-`db7b654`). Sizes today: `App.tsx` 616,
`llm.ts` 1355, `main.ts` 453, `ConfigPanel.tsx` 812, `styles.css` 1211 (3 `var()` uses).
All line refs below were verified against this tree.

## Sequencing rationale

- **Retry (W1) lands before concurrency and before the `llm.ts` split.** Concurrency
  multiplies 429 pressure; and the split should be a pure code move of code that
  already has retry in it, not a move-then-edit.
- **The three batch-engine items share `handleConvert` (App.tsx:212-360) and must be
  sequential, contract change first:** lazy PDF (changes the `loadPages` contract) →
  per-file outcomes (changes the loop's bookkeeping) → concurrency (final form).
- **All `electron/main.ts` behavior edits (O_EXCL, decrypt-rescue, guard extraction)
  land before the `electron/ipc/` split**, so the split is a pure move.
- **Styles migration is last** — its palette-unification commit needs visual sign-off
  and touches whatever the earlier waves render.
- One PR per item; `npm run test && npm run lint && npm run build` green each time.

## Wave 0 — independent quick wins (any order, no conflicts)

### P5 · Abort writes partial output — S (frontend) ✅ done 2026-12-04
`App.tsx:310` (`if (aborted) break`) and `:292` (page loop break) discard `result`.
- Hoist write+count out of the success-only path: on abort with non-empty `result`,
  write the partial under the conflict-safe name, counted as converted.
- Append a trailing marker line (e.g. `<!-- interrupted -->`) so partials aren't
  mistaken for complete transcripts — decision point #2.
- Skip-branch and rename logic unchanged; keep `writeFile` awaited in the try/catch.
- Add/extend a vitest where possible: the logic is loop-embedded, so extract
  "finalize result" into `src/utils/markdown.ts` (`interruptedNotice()`) to make it testable.

### R3 · Close the write TOCTOU (`O_EXCL`) — S (electron + frontend) ✅ done 2026-12-04
- `electron/main.ts` `write-file` (:267): accept `opts?: { exclusive?: boolean }`;
  when set, `fs.writeFile(path, content, { flag: 'wx' })` (EEXIST surfaces as
  `code === 'EEXIST'`).
- `src/types.ts` `ElectronAPI.writeFile(path, content, opts?)` + `electron/preload.ts`.
- `App.tsx:325`: pass `exclusive: strategy !== 'overwrite'`. On EEXIST, fail the job
  with "file appeared during conversion" rather than clobbering; rename strategy
  already picked a timestamped name, so collisions there are genuine races.
- `file-exists` (:318) is still unguarded by `assertSafePath` — add it while here
  (read-only today, but it's the one handler skipping the guard).

### R4 · Unit-test the main-process path guards — S (electron + infra) ✅ done 2026-12-04
- Move `assertSafePath` / `assertExtension` / the `cleanup-temp-dir` confinement check
  (`main.ts:37-55`, `:441-450`) into **`src/utils/pathGuards.ts`** — a dependency-free
  leaf, the established pattern (`fileKind.ts` is value-imported by main the same way;
  AGENTS.md documents why that's safe). `vitest.config.ts` includes only
  `src/**/*.test.ts`, so `src/utils/` is what makes it testable without an
  `electron` import or config change.
- `main.ts` imports from `../src/utils/pathGuards`; add `pathGuards.test.ts`:
  relative/absolute, `..` mid-path vs literal `..` filename components, trailing
  separators, case-insensitive extension check, the two confinement prefixes
  (`mmc-audio-*` vs `mmc-audio-in-*` under tmpdir — note the confinement currently
  only accepts `mmc-audio-` which covers both via prefix, test that intent), and a
  `cleanup-temp-dir`-style sibling-prefix escape (`/tmp/mmc-audio-evil` is a legit
  sibling; `/tmp/mmc-audio-x/../mmc-audio-evil` resolves fine — pin behavior with tests).

### R1 · Decrypt failure must not wipe the whole config — M (electron + frontend) ✅ done 2026-12-04
Today: one decrypt throw escapes `main.ts:198-217`, `config.ts:89` swallows it, and
`getDefaultConfig('openai')` erases output folder, models, URLs.
- `main.ts` `load-config`: wrap each of the four decrypt calls individually. On
  failure: blank that credential field only, set a new optional
  `credentialsDecryptFailed?: string[]` (labels of the failed fields) on the returned
  config. Corrupt-JSON / ENOENT keep returning `null` as today.
- `src/types.ts`: add the optional field to `AppConfig`. `config.ts`: pass it
  through in the file branch only.
- `ConfigPanel`: when the flag is non-empty, show a persistent notice ("OS keychain
  could not decrypt: <fields> — re-enter them and save") and prefill nothing for
  those fields. `App` keeps everything else — output folder survives.
- Save path already re-encrypts and flips the flags; no migration needed.

## Wave 1 — Retry with exponential backoff — M (llm) ✅ done 2026-12-04

Key finding: the OpenAI and Anthropic SDKs **already retry twice** (pre-stream only,
honoring `retry-after`/`retry-after-ms`) with `maxRetries` unconfigured. The TODO's
actual gap is the **9 raw-fetch sites** and **mid-stream deaths**.

### Design
- New `fetchWithRetry(url, init, opts)` built on `fetchOrThrow` (`llm.ts:81-92`) —
  it becomes the retry home for all raw sites R3-R11 (structure map in
  `.opencode/tmp/` analyst notes):
  - retry on network rejection + status ∈ {408, 409, 429, 500, 502, 503, 504};
  - parse `Retry-After` (delta-seconds **and** HTTP-date), clamp ≤ 60 s, else
    exponential + jitter; ≤ 3 attempts by default;
  - **return the Response unconsumed** — status checks stay in callers so
    `parseContextOverflow` keeps seeing the raw 400 body;
  - `AbortError` passes through untouched (App detects abort by exact message
    `App.tsx:348`); backoff sleeps race the `AbortSignal`.
- **Make the SDK budget deliberate:** set `maxRetries: 2` explicitly in
  `createOpenAIClient` (`llm.ts:228-252`) and the Anthropic ctor (`:278-281`).
  Outer wrapper must not stack onto them → keep total per-request attempts ≤ 3.
- **Streamed paths** (`streamOpenAIChat`, `convertWithAnthropic`, `streamGemini`):
  retry a whole attempt **only when zero deltas emitted** (`fullText === ''`);
  otherwise fail as today. Rationale: a mid-stream retry re-emits deltas into
  App's shared `handleStreamChunk` and double-appends the live preview.
- **`transcribeFfmpegChunks`** (`:684-716`): retry at the `postChunk` call site
  (`:704`), never around the loop — a loop retry re-runs the split IPC and
  re-emits every chunk. Order/stitching/paragraph-format/cleanup stay untouched.
- **`requestOpenAICompatibleTranscription`** (`:951-1000`): insert retry **inside**
  the POST, below the overflow classification; never retry
  `TranscriptionContextOverflowError` or 400s (that would burn the budget before
  the db7b654 chunked fallback at `:920-941`). Do not wrap/rewrite error messages —
  the chat-first fallback regex at `:1094` matches on `err.message`.
- Transcription endpoints cap at 2 attempts (re-upload cost; the OpenRouter 60-s
  killer re-pays a minute per blind retry).

### Tests
Existing `llm.test.ts` spies (`vi.stubGlobal('fetch')`) are attempt-count sensitive
(esp. the overflow→chunk test at `:426`). Give the retry helper an injectable policy
(defaults conservative), then add: Retry-After (both forms), clamping, abort-during-
sleep, zero-delta gate, overflow-not-retried, per-chunk retry keeps order.

## Wave 2 — Conversion engine (sequential, all touch `App.tsx` handleConvert)

### P3 · Single-file audio keeps a real path — S (frontend) ✅ done 2026-12-04
`llm.ts` already prefers `sourcePath` (`splitAudioFile` at `:748`, `:903`, `:932`);
the single-file job (`App.tsx:235-241`) just never sets it.
- `ImageUploader` audio branch (`:72-74`): also resolve `getPathForFile(file)` and
  pass it alongside the data URI (path may be `''` for path-less drops — keep
  base64 fallback, that's exactly what the TODO says to reserve it for).
- `App`: carry `currentSourcePath` state through `handleSingleFileLoaded`; set
  `sourcePath` on the single-file job. Preview keeps the renderer-side data URI
  (no IPC today, no change needed).

### P4 · Lazy PDF page rendering — M-L (frontend + llm-adjacent utils) ✅ done 2026-12-04
`renderPdfPages` (`src/utils/pdf.ts:50-70`) renders all pages to data URIs at load
and holds them in React state (`App.tsx:37`).
- `pdf.ts`: export `openPdfDocument(source): Promise<PdfDocHandle>` with
  `{ numPages, renderPage(i): Promise<string>, destroy() }` (pdf proxy lives in the
  handle, `renderPageToDataUri` reused verbatim); keep `renderPdfPages` as a thin
  all-pages wrapper for the single-file path and CLI-adjacent callers.
- Handles are non-serializable class instances → hold in a module-level cache or
  `useRef`, **not** state. `ConversionJob.loadPages` contract becomes
  `() => Promise<{ count: number; page(i: number): Promise<string> }>` (batch:
  `openPdfDocument` from bytes; images: `{count:1}` over `readFileAsBase64`).
- Convert loop: `for (let p…) await doc.page(p)` — memory now O(1 page).
- Preview: `ImagePreview` gets `getPage(i)` + page count instead of a `pages` array
  (it already renders one page at a time); small LRU of ~3 rendered pages keyed by
  index for prev/next. `handleSelectBatchFile` (`App.tsx:412-424`) opens a handle
  instead of loading all pages.
- Lifecycle: destroy the old handle in `resetConversionState` + on replacement, or
  pdfjs leaks a worker-side doc per dropped PDF.
- Do this **before** P1 so concurrency builds on the paged contract.

### R2 · Per-file outcomes + error list + "Retry failed only" — M (frontend) ✅ done 2026-12-04
- App state: `outcomes: Array<{ status: 'pending'|'running'|'converted'|'skipped'|'failed'; error?: string }>`
  (length = jobs), set per job inside the loop; derive the
  converted/skipped/failed counters from it (replaces the three `setFilesX`
  counters, which currently race under a concurrent loop anyway).
- `BatchFileList`: badge per row (✓/✗/⏭/spinner) + per-row tooltip/`title` with the
  error; drop the single shared `error` state's role as the only error carrier
  (keep it for load-time errors).
- StatusBar: when `batchStatus` is done/error and `failed > 0`, show "Retry N failed"
  → builds a jobs list from failed indices (batch entries already have `sourcePath`;
  single-file retry is just `handleConvert` again) and re-runs with strategy
  re-checked.
- This is the bookkeeping P1 needs — land it first.

### P1 · Batch concurrency — L (frontend) ✅ done 2026-12-04
- Replace the `for…of` in `handleConvert` with a small worker pool (2–4 workers
  pulling from the job queue). Per-file page loop stays strictly sequential
  (result concatenation + one-request-per-page rule).
- Pool size from `providerDefaults.ts`: `concurrencyFor(visionProvider, audioProvider)`
  → 3 for hosted (openai, anthropic, gemini, mistral, openrouter), **1** for
  `lmstudio`/`ollama`/`openai-compatible` (single-GPU servers). Mixed vision/audio
  batches: take the min. No new Settings UI yet — constant + tests first, knob later
  (decision point #1).
- Live preview with N>1 files: stream only the **focused** job —
  `currentFileIndex` (or first-running) gets the real `handleStreamChunk`,
  background jobs get a no-op `onChunk`. The rAF coalescer (`App.tsx:67-102`) is
  shared and would interleave deltas otherwise. `convertingPage` becomes
  per-focused-job (outcomes map can carry per-file page progress later).
- Usage: `handleUsage` currently resets per file (`setUsageInfo(null)` inside the
  loop). Under concurrency, make batch-run totals authoritative: accumulate via
  `mergeUsage` at run level (this also halfs the Features TODO "batch usage totals"),
  per-file usage lives in the outcomes map.
- Abort: pool drains (`throwIfAborted` at worker top), partial-write rule from P5
  applies per worker.
- Interaction check: with P4 done, `loadPages` is lazy and per-page; a worker holds
  its own `PdfDocHandle` — cache must be keyed per job, not global.

## Wave 3 — Structural refactors (behavior-preserving)

### C1 · Extract `ProviderFields` + `useProviderRecall` from ConfigPanel — L (frontend) ✅ done 2026-12-04
28 `useState` today (13 vision + 13 mirror + shared `errors` + `outputFolder`);
the recall-then-default dance exists in 5 spellings (both `handleProviderChange`
branches, `handleAudioProviderChange`, mount seed effect, `handleSave`). Full
analyst map: `.opencode/tmp/` notes + `subagent-summary-1-*.txt`.
- **Step 1 (test safety net first, no component tests exist):** extract the recall
  arithmetic into a pure module (`src/services/providerRecall.ts`) —
  `rememberModel(map, prov, defaults)` etc. — with vitest cases for the three
  asymmetric fallbacks (model always `|| default`; URL only-if-remembered on vision,
  blank-on-audio; credentials recall-or-blank = inherit; legacy flat-field seeding
  under `audioProvider ?? provider`).
- **Step 2:** `src/hooks/useProviderRecall.ts` (values + maps + fetch-token per side;
  `blankMeansInherit`, `urlFallback`, `effectiveProvider()` getter for `__same__`,
  `toPatch()` owning the blank→OMITTED rule — blank must never reach the payload or
  `resolveAudioSettings`' `||` inheritance snaps into an override).
- **Step 3:** `src/components/ProviderFields.tsx` presentational, rendered twice with
  `idPrefix` (8 ids collide otherwise), props for the 9 real deltas (option lists,
  `sameOption?`, toggle presence, `requiredUrlProviders`, labels/placeholders/hints,
  error keys). ConfigPanel keeps: `__same__` state, `validate`, save assembly,
  `audioSupports` gate **as a JSX conditional — never an unmount** (unmounting loses
  typed audio credentials), outputFolder, single seeding effect.
- Invariants to encode (the parallel-edit bug class): maps keyed by
  **effective** provider, never `__same__`; `syncDefaults`-then-recall ordering;
  `handleProviderChange`'s cross-coupling into audio under `__same__` becomes an
  explicit "follows document provider" subscription; audio has **no** `useApiKey`
  control (adding one changes `validate`'s `audioUseApiKey ?? useApiKey`).
- Check `react-hooks/set-state-in-effect` warning count before/after; manual
  Settings round-trip with a pre-split `config.json`.

### C2 · Split `llm.ts` behind the `ResolvedProvider` seam — M-L (llm) — after W1 ✅ done 2026-12-04
- `src/services/llm.ts` stays a **facade**: both entry points (guards + dispatch
  switches) + re-exports; the 16 stable exports (App/cli/ConfigPanel/StatusBar/
  `llm.test.ts`) keep their import paths — zero caller churn.
- `src/services/providers/types.ts` — the seam:
  `ConvertContext { resolved; signal; onChunk; onUsage?; onProgress?; sourcePath? }`;
  modules return final text and fire callbacks exactly once per logical success
  (retry depends on this).
- `providers/shared/`: `fetch.ts` (fetchOrThrow + fetchWithRetry), `usage.ts`,
  `openai-client.ts` (serves 6 providers — lives in shared, not `openai.ts`),
  `chat.ts` (`streamOpenAIChat` — **one copy**, the `llm.ts:323-342` default branch
  serves openai/compatible/lmstudio/ollama/mistral/openrouter; a naive per-provider
  split forks it 5×, violating "shared tables have one home"), `audio.ts`
  (FormData, formats, transcode tables, `TranscriptionContextOverflowError`,
  `parseContextOverflow`, `transcribeFfmpegChunks` — don't fork the loop).
- `providers/{anthropic,gemini,mistral,openrouter,openai-compatible}.ts` for the
  genuinely distinct paths. `unlimited-ocr`: detection stays in `utils/`;
  `parseGroundedOcr` runs exactly once on final text in the facade.
- Hard constraint: no module may touch `window.electronAPI` at top level (CLI
  compiles this to CJS; keep the `typeof window` guards at call sites).
- Pure move commit; `git mv` + import fixes; behavior identical (W1 already merged).

### C3 · Split `electron/main.ts` IPC into `electron/ipc/` — M (electron) — after W0 ✅ done 2026-12-04
- `electron/ipc/{config,files,audio,window,dialogs}.ts`, each exporting
  `register(deps)`; `main.ts` keeps lifecycle, window creation, CSP, nav hardening.
  `mainWindow` access via an injected getter. Path guards already extracted (R4);
  config crypto helpers move with the config module.
- Mechanical; guards keep their unit tests; sanity CI still covers tsc + vite build.

### C4 · `styles.css` token migration — M (frontend) — two commits, last ✅ done 2026-12-04 (unification applied, both groups in tree, uncommitted)
- **Commit A (zero visual diff):** the 34 token-exact literals in the Settings block
  (`L938-1210`) + the 21 other exact-value swaps the inventory lists. Also fix the
  dead `var(--bg-primary)/var(--bg-secondary)` gradient at `L45` (tokens never
  existed) — pointing it at real tokens *adds* a visible gradient, so decide
  separately: delete the gradient or adopt it.
- **Commit B (palette unification — needs sign-off, decision point #4):** legacy
  purple → Catppuccin: `#6c63ff`×10 (+hover twin), `#e0e0e0`×11, `#2a2a4a`×11,
  `#888`×6, `#1a1a2e`×5, `#ff6b6b`×2. New tokens with no current equivalent:
  `--warning` (pick `#f9e2af`), `--scrim`, `--shadow-color` (or `--shadow-sm/lg` —
  the two dialogs differ in geometry, don't merge whole shadows), `--on-accent`
  (currently contradictory white-vs-`#1e1e2e`), `--bg-sunken` (mantle/crust),
  `--chrome` (top/status bar/modal). 16 rgba/gradient/shadow contexts: pick
  **one** mechanism (`color-mix()`, Electron 45/Chromium supports it) and apply
  uniformly. Migrate **by block**, not by color — rules already mix palettes.
  Include `StatusBar.tsx` inline `SUMMARY_COLORS` (`#4ade80/#facc15/#f87171` →
  `--success/--warning/--error`) in commit B or theme-switch leaves them stranded.
  PR body carries before/after screenshots.

### C5 · E2E smoke — optional, M — only with product green-light
Re-add `playwright-core` solely alongside a real launch → drop → convert-against-
mock-endpoint test (Electron + `--no-sandbox` in CI, mock via `VITE_LLM_BASE_URL`
→ local `node:http` stub). Otherwise stays out.

## Dependency graph

```
W0: P5 ─┐  R3 ─┐  R4 ─────────────┐        P3 (any time)
        │      │                  │
W1: retry ─────┴──► C2 (split)    ├──► C3 (ipc split)
        │                         │
W2: P4 ──► R2 ──► P1              │
W3: C1 (independent)   C4 last    C5 optional
```
`App.tsx` is touched by P5, P3, P4, R2, P1 — strictly sequential among themselves.
`electron/main.ts` by R3, R1, R4 then C3 — sequential in that order.

## Effort summary

| Item | Size | Domain |
|---|---|---|
| P5 abort partial · R3 O_EXCL · R4 path guards · P3 audio path | S each | frontend / electron / electron+infra / frontend |
| R1 decrypt rescue · W1 retry | M | electron+frontend / llm |
| P4 lazy PDF · R2 outcomes · C3 ipc split · C4 styles | M-L | frontend / frontend / electron / frontend |
| P1 concurrency · C1 ProviderFields | L | frontend |
| C2 llm split | M-L | llm |

## Decision points before execution

1. **Concurrency default** — recommended 3 hosted / 1 local, constant in
   `providerDefaults.ts`, no UI yet. OK, or expose a Settings knob from day one?
2. **Interrupted-run partials** — write silently, or with an in-file
   "interrupted" marker line? (Recommended: marker.)
3. **Mistral OCR empty-200** — currently a hard failure ("no text produced"); leave
   as-is (recommended) or treat as retryable?
4. **Palette unification (purple → Catppuccin)** — visible redesign of
   dropzone/buttons/focus/progress. Approve commit B, or stop at commit A
   (zero-diff token plumbing)?
5. **E2E smoke** — in scope now or leave parked?