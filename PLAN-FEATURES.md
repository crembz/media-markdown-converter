# PLAN-FEATURES — TODO.md Features wave (2026-12-04)

Executes the 11 unchecked items in TODO.md (Features + the optional E2E item).
Predecessor: PLAN.md (Waves 0–C, all landed). Baselines at plan time:
tsc clean, vitest 199 passed / 0 failed, eslint 0 errors / 2 warnings
(documented `react-hooks/set-state-in-effect` floor).

## Sequencing rationale

Everything routes through three shared chokepoints — **src/App.tsx**,
**src/types.ts + electron/preload.ts (the IPC contract)**, and
**electron/main.ts** — so the wave is built as:

1. **Prep (parent)**: install + config-only changes (deps, publish config).
2. **Contract wave (W)**: one agent lands *all* new shared shapes atomically —
   the five new `AppConfig` fields + any new `ElectronAPI` members — because
   splitting a contract change across domain agents leaves the tree
   uncompilable between steps.
3. **Parallel lanes** on disjoint file sets. App.tsx is deliberately owned by
   exactly ONE lane (F1: renderer glue for output/prompt/watch/paste).
   electron/main.ts by exactly ONE lane (E: OS integration + window state).
   ConfigPanel/hooks by one lane (C). Anything that would touch another
   lane's file is moved into that lane or deferred to the IPC follow-up.
4. **IPC follow-up (G)** after lanes land: history log + watch folder +
   "file opened via OS" need new IPC handlers; contract types already exist
   from W, so only handler + preload impl + App glue remain, and they land on
   settled files.

Dependency graph:

```
          prep (parent: deps + publish config)
                        │
                        W  (types/preload/config contract — single agent)
                        │
     ┌──────────┬───────┼───────────┬───────────┐
     F1         P       C           L           E          K (CLI)
 (App.tsx,   (llm/    (ConfigPanel (LiveOutput  (electron/  (cli.ts,
  StatusBar,  prompt,  hooks,       Panel,       main.ts,   utils/
  markdown,   usage    recall)      react-       builder    ffmpeg,
  utils/      cost)                 markdown)    updater)   runPool)
  out-target)   │          │           │           │          │
     └──────────┴──────────┴───────────┴───────────┘          │
                        │                                     │
                        G  (ipc/history + watch + open-file → preload impl →
                            final App glue)  ← also waits on F1 (App.tsx)
                        │
                        Q  (e2e smoke, playwright-core)  [parallel with G]
                        │
                     verify + docs close-out (parent)
```

## Decisions baked in (defaults, override silently)

- **F1 output mode**: keep `outputFolder` as the explicit folder. When unset,
  a run converts to each file's own directory (single-file drop → its dir;
  batch → each source file's dir). No new conflict sweep needed: source-dir
  `.md` files still go through the same conflict check (per-directory sweep),
  and the O_EXCL write path stays. With an explicit folder, behavior is
  unchanged (single per-run dialog). No mid-run prompt spam.
- **Custom instructions** append to the system prompt as a trailing
  `## Additional instructions` section, per side (vision/audio). Not sent to
  unlimited-ocr (its contract forbids extra prompt text).
- **Frontmatter** is composed in the renderer (`src/utils/markdown.ts`) at
  write time, never inside llm.ts (provider-agnostic; abort-salvage gets it
  too). Fields `source`/`model`/`date`; opt-in per side? No — one global
  toggle + field checkboxes (source, model, date).
- **Cost estimate**: static price table (per 1M tokens, USD) for well-known
  model families, exact-match then prefix/contains match, unknown → null
  (shown only when priceable). Lives beside `UsageInfo` in
  `providers/shared/usage.ts`.
- **Markdown preview**: `react-markdown` behind a Raw ⇄ Preview toggle,
  default Raw, per-panel local state (App untouched).
- **Watch folder**: real fs.watch IPC, auto-converts *new files* in a chosen
  folder using current config; requires an explicit output folder (guard);
  de-bounce + ignore `.md` outputs + ignore own writes.
- **Updater**: lazy `require('electron-updater')` after ready (dev/no-
  app-update.yml is a silent no-op), `autoCheckUpdate` on, message-box
  notify (no new UI). `publish:` added to electron-builder.yml so packaged
  package.json carries `update`.
- **E2E**: `playwright-core` + `@playwright/test`, `e2e/` folder, opt-in
  script `test:e2e` (NOT in `npm test` — needs the built app + a display).
  Mock LLM endpoint = plain node http server fixture, OpenAI-compatible.
- **Paste**: document-level paste listener while the uploader is mounted
  (clipboard image or file items) → existing single-file handlers.

## Lanes (file ownership — exclusive while running)

### Prep (parent, before dispatch)
`npm i react-markdown electron-updater` + `npm i -D playwright-core
@playwright/test`; `publish: {provider: github, owner: crembz, repo:
media-markdown-converter}` in electron-builder.yml. Commit `chore(deps)`.

### W — Contract (single agent) — files: src/types.ts, src/services/config.ts,
src/services/config.test.ts, electron/preload.ts, src/cli.ts (config-shape
only), ConfigPanel passthrough (see ⚠).

- `AppConfig` adds:
  `customInstructions?: string; audioCustomInstructions?: string;
  outputMode?: 'fixed' | 'source'; frontmatter?: { enabled?: boolean;
  source?: boolean; model?: boolean; date?: boolean };`
  (all absent = today's behavior; NO migration).
- `src/services/config.ts`: passthrough both new prompt fields + outputMode +
  frontmatter in the file branch (env branch: omit; they're Settings-only,
  like outputFolder). Unit test passthrough with a stubbed `window.electronAPI`.
- **⚠ ConfigPanel save-payload preservation (CRITICAL):** ConfigPanel
  assembles a fresh object on save — new fields would silently evaporate on
  every save until lane C lands its UI. W adds `...(config ?? {})` spread
  FIRST in handleSave (explicit fields override it), preserving every field
  ConfigPanel doesn't own.
- Pre-declare in `ElectronAPI` (impl comes later in G; preload throws
  'not implemented' stubs so the surface compiles):
  `appendHistory(entry): Promise<void>`,
  `watchFolder(path): Promise<void>` / `unwatchFolder(): Promise<void>` /
  `onFolderFiles(callback): () => void`,
  `takeInitialFiles(): Promise<string[]>` / `onOpenFiles(cb): () => void`.
  Hmm — preload stubs would break nothing; G replaces them with real ipc.
- Gate: tsc + vitest ≥199 + lint ≤2 warnings.

### F1 — App.tsx lane — files: src/App.tsx, src/components/StatusBar.tsx,
src/utils/markdown.ts(+test), src/utils/out-target.ts(+test), new
src/utils/openFiles.ts optional.
Implements: outputMode resolution (source-dir targets incl. per-directory
conflict sweep), frontmatter composition at write time (success +
abort-salvage paths), cost line via `estimateCost` passed from usage,
folder-drop expansion wiring (receives expanded BatchFiles from C's uploader
work — F1 owns App handler), watch-folder trigger (calls G's API surface;
until G lands, guard on function existence), paste wiring (App passes an
`onPasteFiles` down or listens at window level — F1 decides, App side),
final glue for `takeInitialFiles`/`onOpenFiles` (G-provided).
Consumes W's types; may add props to ImageUploader/LiveOutputPanel? NO —
components are other lanes' files; F1 wires only what C/L expose. F1 runs
AFTER C and L expose their prop contracts… but C/L don't change their prop
surface for F1's items (folder-drop expansion lives INSIDE C's uploader;
paste lives inside C's uploader; the markdown toggle lives inside L's panel).
→ F1 needs nothing from C/L except stable existing props: run F1 in
parallel, but F1 must NOT edit ImageUploader/ConfigPanel/LiveOutputPanel.
App.tsx glue for paste = pass a new optional callback? To keep exclusivity:
C implements paste + folder-drop ENTIRELY inside ImageUploader using ONLY
existing props (`onFilesSelected`, `onImageSelect`, …). F1 adds nothing to
those components. ✔

### P — llm/prompt/usage lane — files: src/utils/prompt.ts,
src/services/llm.ts, src/services/providers/**, +tests,
src/utils/frontmatter helper NOT here (it's F1's markdown.ts).
Implements: custom-instructions append in the two entry points (helper
`withCustomInstructions(base, extra)` in prompt.ts; skipped for
unlimited-ocr paths); audio instructions on the audio path (chat-first +
transcription-endpoint prompt field where the endpoint accepts one —
multipart `prompt` field for /audio/transcriptions); `estimateCost(usage,
model)` + price table in providers/shared/usage.ts (+test). llm.ts entry
points read `config.customInstructions`/`audioCustomInstructions` — callers
(App/CLI) pass config as today, ZERO App changes.

### C — Settings + uploader lane — files: src/components/ConfigPanel.tsx,
src/components/ProviderFields.tsx, src/hooks/useProviderRecall.ts,
src/services/providerRecall.ts(+test), src/components/ImageUploader.tsx,
src/utils/directoryDrop.ts(+test), src/styles.css.
Implements:
- Custom-instructions textareas (vision + audio sections; NOT inside
  ProviderFields' shared contract unless trivial — ConfigPanel-level is fine).
- Frontmatter section: enable toggle + 3 checkboxes. Output-mode select
  (Fixed folder / Next to source file).
- "Test connection" button per side: runs the side's existing fetch through
  useProviderRecall.fetchModelsNow + explicit result line ("Connected: N
  models" / error). Friendlier first-run errors ride on it.
- Paste-to-convert: paste event (window-level while uploader mounted;
  `clipboardData.items`/`webUtils.getPathForFile` for file items;
  clipboard image → `File` from blob → existing single-file flow, treated as
  path-less drop).
- Folder drop: `DataTransferItem.webkitGetAsEntry()` recursive walk (guard
  depth/count; filter by ACCEPTED extensions via fileKind), feeds
  `onFilesSelected`. `noClick`? no — keep click-to-browse.
- styles.css: new controls, textarea, toggle, BEM, tokens only.

### L — Live preview lane — files: src/components/LiveOutputPanel.tsx,
package.json dep (prep), src/styles.css?? CONFLICT with C → L's classes go
in a new `src/styles.preview.css` imported by LiveOutputPanel (Vite handles
CSS imports; avoids styles.css contention). Raw ⇄ Preview toggle; react
-markdown render, no raw HTML (no rehype-raw). Streaming-safe (memo).

### E — electron main lane — files: electron/main.ts, electron-builder.yml,
package.json (electron-updater dep line only), electron/ipc/window.ts? no —
window state lives in main.ts (window creation owns it).
- `requestSingleInstanceLock` + second-instance → focus + forward argv files.
- `fileAssociations` for png/jpg/pdf/audio exts (win+linux; mac via
  documentTypes), argv/open-file paths: stash + deliver via W's
  `takeInitialFiles`/`onOpenFiles` — BUT handler impl is G's ipc files.
  Resolution: E stores pending paths in a module-level queue exposed through
  a getter passed into G's registration (deps seam, same pattern as
  getMainWindow). E does NOT touch preload/ipc.
- Window state persistence: `window-state.json` in userData — save bounds +
  maximized on move/resize (debounce)/close, restore on create with
  display-bounds sanity check.
- electron-updater lazy import + check; dev no-op.

### K — CLI lane — files: src/cli.ts, src/utils/ffmpeg.ts(+test),
src/utils/pool.ts (read-only reuse).
- `--concurrency <n>` via runPool; `--print-usage` via onUsage; CLI audio
  chunking: transcode-free mp3 split via bundled ffmpeg-static spawn
  (direct node port of the same shape `transcribeFfmpegChunks` expects —
  split into N mp3s, per-chunk POST loop is already in providers/shared/
  audio.ts via an injected splitter? CHECK: llm audio path uses
  window.electronAPI for splitting — K threads a CLI splitter through the
  same seam; if no seam exists, K adds an optional `splitter` param to
  convertAudioToMarkdown via ConvertContext, keeping renderer behavior
  byte-identical and adding unit tests).
  Also `--customInstructions` flag + ConfigFile keys, frontmatter parity.
- CLI writes files itself: add `--frontmatter` flag reusing
  src/utils/markdown.ts helper (F1's) — K runs AFTER F1 lands? markdown.ts
  is F1's file… K imports the helper; if signature lands first, fine. Order:
  K after F1 (sequential dependency on markdown.ts), OR F1's helper API is
  fixed in this plan: `buildFrontmatter(opts:{source?:string;model?:string;
  date?:string}) => string` in markdown.ts. Fixed → K parallel, imports only.

### G — IPC follow-up (after F1 + E) — files: electron/ipc/files.ts (or new
electron/ipc/system.ts), electron/preload.ts, src/App.tsx (final glue),
src/utils/outcomes read-only.
- history log JSONL in userData + append-history handler (called per
  converted file, from App write path).
- watch folder: fs.watch handler pair + forward events; App auto-run with
  guard + de-dupe.
- takeInitialFiles/onOpenFiles real impl backed by E's queue.
- Replace W's preload stubs.

### Q — E2E (parallel with G, no src/ edits) — files: e2e/**, package.json
test:e2e script (prep added deps; Q adds script line), vitest.config.ts
read-only (e2e outside include glob).
- @playwright/test electron launch of built app (vite build first), mock
  OpenAI-compatible server fixture, drop png → convert → assert .md written.
- Run headless via xvfb-run (this host) with --no-sandbox; document exact
  command in the scratch note. If blocked by missing system libs, report,
  don't fake.

## Verification gates (parent between lanes)

`tsc --noEmit` && `npm test` (floor 199, ≥0 fail) && `npm run lint` (0 errors,
≤2 known warnings) && `vite build` && `npm run build-cli`. E2E only after Q
lands + full build.

## Commit split (parent, at close-out)

1. chore(deps): prep
2. feat(config): contract fields + passthrough (W)
3. feat(app): output modes, frontmatter, cost line (F1)
4. feat(llm): custom instructions + cost table (P)
5. feat(ui): settings fields, test-connection, paste, folder drop (C)
6. feat(ui): markdown preview toggle (L)
7. feat(electron): OS integration + window state (E)
8. feat(cli): concurrency, usage, chunking (K)
9. feat(app): history, watch folder, open-with (G)
10. test(e2e): smoke (Q)
11. docs: TODO/AGENTS/PLAN close-out
