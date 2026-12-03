# TODO

Backlog from the 2026-12-03 whole-app analysis. The quick wins from that pass
(dead deps, orphan `public/pdf.worker.min.mjs`, `shell.openPath`, passive-wheel
zoom fix, real filenames in preview, config-crypto dedupe, Esc-closes-modals)
are already implemented; everything below is not.

2026-12-04 execution pass (PLAN.md Wave 0): abort partial-writes, O_EXCL
writes, path-guard extraction + unit tests, and single-file audio sourcePath are
done (uncommitted). Wave 1+ in progress.

## Performance

- [x] **Batch concurrency.** `handleConvert` (src/App.tsx) runs strictly
  one file → one page → one request. Add a small concurrency knob (2–4) for
  hosted providers; keep 1 for `lmstudio`/`ollama`. The shared `ConversionJob`
  list makes this the natural next step.
- [x] **Retry with exponential backoff.** A single 429/5xx/network blip fails
  the file for the whole batch run. Wrap per-page/per-file requests in 2–3
  attempts, honor `Retry-After`.
- [x] **Lazy PDF page rendering.** `renderPdfPages` (src/utils/pdf.ts) renders
  all pages at load and holds every page as a base64 data URI in React state —
  hundreds of MB for a long scan. Render on demand by page index (preview
  navigation and the convert loop both access by index).
- [x] **Stop round-tripping single-file audio through base64.** Dropped files
  have real paths (`getPathForFile`), but `ImageUploader` reads the whole
  recording into a data URI and `split-audio` ships it back across IPC. Keep a
  `sourcePath` for single-file loads too; reserve the base64 `split-audio` form
  for path-less drops.
- [x] **Abort writes partial output.** Aborting mid-file discards everything
  streamed so far (`App.tsx` breaks before `writeFile`). Persist the partial
  transcript, optionally flagged.

## Robustness / correctness

- [x] **Decrypt failure must not wipe the whole config.** `load-config` throws,
  `src/services/config.ts` catches everything and falls back to
  `getDefaultConfig('openai')` — the user loses output folder, models, URLs,
  everything. Return the config with just the key blanked plus a "re-enter key"
  flag instead.
- [x] **Per-file outcomes + error list.** `BatchFileList` shows no per-file
  ✓/✗/skipped result, and only the last error survives in `error` state. Track
  per-job outcomes, render badges, add "Retry failed only".
- [x] **Close the write TOCTOU.** `handleConvertWithFolder` checks existence,
  then `handleConvert` writes without re-checking. A no-clobber `writeFile`
  variant (flag `fs.constants.O_EXCL` in the main handler) closes it.
- [x] **Unit-test the main-process path guards.** `assertSafePath`,
  `assertExtension`, `cleanup-temp-dir` confinement (electron/main.ts) are
  pure, security-relevant, and untested — extract them to a testable module.

## Code health

- [x] **Extract `ProviderFields` from ConfigPanel** (src/components/ConfigPanel.tsx):
  the vision/audio sections are near-mirror copies (~20 useState, parallel-edit
  bug history). One component used twice + a `useProviderRecall` hook for the
  recall-then-default dance repeated in 4 handlers.
- [x] **Split `llm.ts` (1200+ lines)** into `providers/{openai,anthropic,gemini,
  mistral,openrouter}.ts` + shared stream/transcribe modules behind the
  existing `ResolvedProvider` seam. Keep providerDefaults.ts as the single
  inheritance home (AGENTS.md rule).
- [x] **Split `electron/main.ts` IPC handlers** into `electron/ipc/`
  (config/files/audio/window).
- [x] **`styles.css` token migration.** Only 3 `var(--…)` uses in 1200+ lines;
  the `:root` block exists. Migrate old blocks — prerequisite for a light theme
  or accent customization.
- [ ] **E2E smoke test (optional).** `playwright-core` was removed as unused in
  the 2026-12-03 cleanup; re-add it only together with an actual launch → drop
  → convert-against-mock-endpoint smoke test.

## Features

- [ ] **Custom instructions field** appended to `OCR_SYSTEM_PROMPT` /
  `AUDIO_TRANSCRIPTION_SYSTEM_PROMPT` (per vision/audio side) — domain hints,
  language preference. Highest-leverage prompting knob for near-zero code.
- [ ] **"Save next to source" / pick folder at convert time.** Output folder is
  Settings-only today; a per-run choice (or "same folder as input" for batches)
  matches one-off scan workflows.
- [ ] **Paste-to-convert.** Clipboard screenshot → paste in app → convert.
- [ ] **Folder drop + watch folder.** Expand a dropped directory into a batch
  (paths already do the work); optional watch-folder auto-convert for scanner
  workflows.
- [ ] **OS integration.** `requestSingleInstanceLock`, `fileAssociations` +
  "Open With" (electron-builder), and `electron-updater` against the existing
  GitHub Releases.
- [ ] **Rendered markdown preview.** Re-add `react-markdown` (removed as unused
  2026-12-03) behind a Raw ⇄ Preview toggle in `LiveOutputPanel`.
- [ ] **Batch usage totals + cost estimate.** (totals DONE with batch concurrency — run-wide `mergeUsage`; per-model cost estimate still open) `usageInfo` resets per file
  (App.tsx); accumulate across the run and optionally price per model (cost
  today only appears when OpenRouter returns it).
- [ ] **Frontmatter/provenance option** (`source`, `model`, `date`) plus a
  local conversion history log in userData.
- [ ] **CLI parity.** ffmpeg chunking for long OpenRouter recordings (the CLI
  still hits the 60s timeout — see AGENTS.md), plus `--concurrency` and
  `--print-usage`.
- [ ] **Window state persistence** (size/position) and an explicit
  "Test connection" button in Settings with friendlier first-run errors.