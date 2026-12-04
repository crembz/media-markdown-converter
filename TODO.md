# TODO

Backlog from the 2026-12-03 whole-app analysis. The 2026-12-04 execution pass
(PLAN.md Waves 0–C) closed Performance, Robustness/correctness and Code health;
the 2026-12-04 features wave (PLAN-FEATURES.md, lanes W/F1/P/C/L/E/K/G/Q,
commits de8a5e7..7bd885c) closed every remaining item including the optional
e2e smoke test. Notes below point at where each landed. Possible follow-ups
are at the bottom.

## Performance

- [x] **Batch concurrency.** `runPool` at `concurrencyFor(provider)` (3 hosted /
  1 local); pages of one file stay strictly sequential (`src/App.tsx`, `src/utils/pool.ts`).
- [x] **Retry with exponential backoff.** Three deliberate layers in
  `src/services/llm.ts` (`fetchWithRetry` / SDK `maxRetries` / `runZeroDeltaRetry`),
  `Retry-After` honored.
- [x] **Lazy PDF page rendering.** `PdfDocHandle` / `PageSource` render pages on
  demand (`src/utils/pdf.ts`, `src/utils/pageSource.ts`).
- [x] **Stop round-tripping single-file audio through base64.** `sourcePath`
  rides the job; `split-audio-file` by path, base64 only for path-less drops.
- [x] **Abort writes partial output.** `writeAbortedPartial` + `interruptedNotice()`.

## Robustness / correctness

- [x] **Decrypt failure must not wipe the whole config.** `src/utils/decryptRescue.ts`
  per-field rescue + transient `credentialsDecryptFailed` signal.
- [x] **Per-file outcomes + error list.** `src/utils/outcomes.ts`, BatchFileList
  badges, "Retry failed only".
- [x] **Close the write TOCTOU.** `write-file` `opts.exclusive` (O_EXCL) fails the
  job on EEXIST.
- [x] **Unit-test the main-process path guards.** `src/utils/pathGuards.ts` + tests.

## Code health

- [x] **Extract `ProviderFields` from ConfigPanel** (+ `useProviderRecall` hook,
  `services/providerRecall` arithmetic).
- [x] **Split `llm.ts`** into `src/services/providers/**` behind the
  `ResolvedProvider` seam; providerDefaults stays the inheritance home.
- [x] **Split `electron/main.ts` IPC handlers** into `electron/ipc/`
  (config/files/audio/window — plus `system.ts` from the features wave).
- [x] **`styles.css` token migration.** 18-token `:root`, `color-mix()` for alpha.
- [x] **E2E smoke test.** `npm run test:e2e`: Playwright `_electron` launch of the
  BUILT app (temp `--user-data-dir` + seeded config) against a mock
  OpenAI-compatible SSE server; drives the OS open-with queue → batch → Convert
  and asserts the mock markdown + converted badge + usage line. Opt-in — stays
  out of `npm test` (needs a display).

## Features

- [x] **Custom instructions field** — `customInstructions` / `audioCustomInstructions`
  Settings textareas; `withCustomInstructions` (`src/utils/prompt.ts`) appends an
  "Additional instructions" section on every vision and audio path (chat system
  prompt / multipart `prompt` / Gemini text part; per-chunk ffmpeg-split posts
  included) except unlimited-ocr's bare-prompt contract. CLI: `--customInstructions` /
  `--audioCustomInstructions`. No audio→vision cross-inheritance.
- [x] **"Save next to source"** — `outputMode: 'source'`: each job's output
  resolves next to its own file (`src/utils/out-target.ts`), conflict sweep
  grouped per resolved directory, Convert no longer gated on `outputFolder` in
  that mode. Explicit folder always wins; path-less single drops fail the job
  with a clear message. ("Pick folder at convert time" stayed Settings-only.)
- [x] **Paste-to-convert** — window-level paste while the uploader is mounted;
  clipboard images/files route through the existing single/multi paths
  (`src/utils/pasteFiles.ts`).
- [x] **Folder drop + watch folder** — dropped folders expanded via a
  `webkitGetAsEntry` walk through react-dropzone's `getFilesFromEvent` seam
  (`src/utils/directoryDrop.ts`, depth/count guarded); Settings-owned
  `watchFolder` auto-converts new files (`electron/ipc/system.ts` fs.watch →
  de-bounced `folder-files` push, `isWatchableNewFile` filter; App runs one
  scoped run at a time through the existing conflict-check/pool path; StatusBar
  Watching indicator + session Stop). Updater startup check is skipped while a
  watch folder is set (unattended mode).
- [x] **OS integration** — `requestSingleInstanceLock` (second instance focuses the
  window and forwards its media files), `fileAssociations` + extension-filtered
  open-file queue (`drainPendingOpenFiles` → `take-initial-files` invoke +
  `open-files` push; `src/utils/openFiles.ts` merges into the batch, no
  auto-convert), lazy `electron-updater` against GitHub Releases (`publish:` in
  electron-builder.yml; dev/no-app-update.yml = silent no-op).
- [x] **Rendered markdown preview** — Raw ⇄ Preview toggle in `LiveOutputPanel`
  (react-markdown, no rehype-raw so model HTML can't execute; copy always
  copies raw; `src/styles.preview.css`).
- [x] **Batch usage totals + cost estimate** — run-wide `mergeUsage` totals plus
  `estimateCost` / `PRICES_USD_PER_MTOK` (`providers/shared/usage.ts`,
  longest-prefix model match, null = unpriced); StatusBar shows "est. $…" when
  the active model is priced. CLI: `--print-usage`.
- [x] **Frontmatter/provenance option** — `frontmatter.{enabled,source,model,date}`
  checkboxes in Settings; `buildFrontmatter` (`src/utils/markdown.ts`) composes
  the YAML block at write time on both the success and abort-salvage writes
  (per-kind model via the resolvers). CLI: `--frontmatter[=fields]`. Conversion
  history JSONL appended per outcome to `<userData>/conversion-history.jsonl`
  (`append-history`, sanitized).
- [x] **CLI parity** — `--concurrency <n>` (runPool; default 1 byte-identical),
  `--print-usage` (+ cost line), `--chunk-seconds <n>` splitting long audio with
  the bundled ffmpeg via `src/utils/ffmpegCli.ts` (asar-unpacked rewrite),
  instructions + frontmatter flags, all echoed in `--dry-run`.
- [x] **Window state persistence + Test connection** — `<userData>/window-state.json`
  (debounced un-maximized bounds, display sanity check, maximized re-apply);
  per-side "Test connection" button in Settings running that side's model fetch
  with an explicit "Connected — N models available" / error line.

## Possible next steps (none committed)

- Watch UX is a StatusBar indicator only; a "last auto-run" summary line (seen /
  converted / failed) would make unattended runs debuggable. Several
  `status-bar__model`-class spans can now share the bar — small design debt.
- `PRICES_USD_PER_MTOK` is hand-kept; unknown models deliberately show no cost.
  OpenRouter per-model price fetching is optional polish.
- e2e covers one happy path; paste, watch auto-run and frontmatter are unit-tested
  but not yet in the smoke spec.
- `.opencode/skills/config-extension` predates the `src/types.ts` +
  providerDefaults homes and the no-new-env-var decision — refresh before use.
