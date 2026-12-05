# PLAN — single source of truth

Last updated 2026-12-05. This file consolidates every plan the project has had:
the 2026-12-03 whole-app analysis (formerly `TODO.md`), the 2026-12-04 refactor
pass (formerly `PLAN.md`, Waves 0–C), the 2026-12-04 features wave (formerly
`PLAN-FEATURES.md`), the two waves that followed without a plan file (updater,
long audio), and the design audit of 2026-12-05 that opens the current wave.

Product (from IDEA.md): convert handwritten and voice notes to markdown.

## How to use this file

- **Open work comes first**, below. Every item has a stable lane ID. New work
  takes a new ID from its wave's prefix; IDs are never reused. When a lane
  lands, append `✅ done <date> (<commit>)` to its heading and move it to the
  [Shipped index](#shipped-index).
- **Lane IDs are anchors.** Dozens of code comments cite one (`PLAN.md R1`,
  `PLAN.md C3`, `PLAN-FEATURES.md L`, `TODO.md "OS integration"`, `lane G`,
  `(R2)`…). Leave those comments alone and resolve them through the Shipped
  index — the old file names in them mean this file.
- **Gate before merge**, one PR per lane:
  `npx tsc --noEmit && npm test && npm run lint && npx vite build && npm run build-cli`
  — 0 type errors, tests at or above the floor, 0 lint errors, at most 2
  warnings (the documented `react-hooks/set-state-in-effect` floor).
- **File ownership** follows `.opencode/agents/` (frontend / electron / infra /
  llm). A file has exactly one owning lane at a time. `src/App.tsx` and
  `src/styles.css` are the usual contention points.
- **Visual lanes ship before/after screenshots** from the D0 harness.
- Scratch notes from past lanes live in `.opencode/tmp/` (gitignored). They are
  findings, not plans.

Baselines at consolidation (commit `b2b37c7`, v0.12.0): tsc clean · vitest 315
passed across 19 files · eslint 0 errors / 2 warnings · Electron 45.6.0 /
Chromium 156. All line references below were verified against this commit.

---

## Open work

### Wave D — Design modernisation (current)

**Wave D Stages 1–2 shipped 2026-12-05** (D0–D5, D19, D6–D8; D9 parked
pending real-desktop hand checks) — see the [Shipped index](#shipped-index).
**Wave D is COMPLETE for stages 1–4** (D0–D8, D10–D19 shipped 2026-12-05; B6 landed with them). Open tails: **D9 parked** pending D8's real-Windows/Linux hand checks (checklist in `.opencode/tmp/electron-d8.md`), and the AGENTS.md Stage-3 sync bullet waits on explicit owner approval.

**Why this order.** Accessibility comes first because the fixes are small, the
gap is the largest, and every later lane adds UI that must meet the same bar.
Tokens come before layout because the layout work uses them. Window-chrome
work needs hand checks on real desktops, so it sits after the foundations.
Visual polish is last because it touches whatever the earlier lanes render —
the lesson of C4.

**Audit method.** The built app was launched headlessly (`--ozone-platform=headless`
through Playwright's `_electron`, a throwaway `--user-data-dir`, a local mock
LLM). Nineteen UI states were captured at 1200×800 and control sizes, focus
order and contrast were measured. Benchmarks: WCAG 2.2 AA (WCAG 3.0 is still a
draft), the WAI-ARIA dialog pattern, Apple's HIG, Microsoft's Windows 11 type
guidance, and Electron's window APIs. Limit: only the Linux web contents were
seen; macOS and Windows window chrome was not.

| Area | Measured 2026-12-05 | Target |
|---|---|---|
| Focus ring | One `:focus-visible` rule, scoped to two buttons; other buttons show Chromium's default amber ring | One accent ring on every interactive element |
| Dialogs | No `role="dialog"`; focus stays on the button behind the scrim | `<dialog>`, focus inside, background inert |
| Batch rows | `<div onClick>`, never focusable | Buttons, arrow-key selection |
| Contrast | Usage text 3.4:1; placeholders 2.8–3.3:1 | At least 4.5:1 |
| Target size | Checkboxes 13 px; Raw/Preview toggle 23 px tall | At least 24 px |
| Native widgets | `color-scheme: normal`, so checkboxes, select popups and the audio player paint light | Dark |
| Motion | No `prefers-reduced-motion` handling | Honoured |
| Window | Minimum size 0×0; background `#FFFFFF`; default Electron menu installed; custom caption buttons | Minimum 720×480, themed background, no default menu |
| Theme | Dark only | Follows the system, overridable |
| Type | 11 font sizes from 11.2 to 20 px; most UI text 12.8–13.6 px | Five-role ramp, nothing under 12 px |
| Radius and units | 10 corner radii; 117 px against 121 rem declarations | 3 radii; rem through tokens |
| Tokens | 18 colour tokens and nothing else | Spacing, type, radius, motion, elevation, control sizes |

#### Stage 1 — Accessibility and foundations ✅ done 2026-12-05

D0–D5 all shipped; the lane specs moved to the Shipped index with their
commits. Stage 2 starts when Stage 1 has landed — which it has.
Stage 2 has since shipped too (D6–D8, 2026-12-05; D9 parked): Stage 3 is the
next open work.

#### Stage 1 follow-up

##### D19 · Modal focus hygiene (Stage-1 regression) — S (frontend) — ✅ done 2026-12-05 (`ede5d65`)
Post-land audit 2026-12-05 measured two Modal focus bugs in a live DOM:
- The conflict dialog's initial focus landed on "Skip existing files"
  (first focusable), not on the `autoFocus`ed "Rename & process": React
  applies autofocus imperatively at mount while the `<dialog>` is still
  closed, and `showModal()` then falls back to first-focusable. A stray
  Enter skips files — the opposite of settled decision 1.
- Unmount-first closes (Settings Save, Cancel→Discard, every conflict
  strategy button) dropped focus to `<body>`; only the native Esc path
  returns it to the opener.
Fix: marker attribute + explicit focus after `showModal()`; remember
`document.activeElement` before `showModal()` and restore it in the
unmount cleanup. Acceptance (live probe): activeElement is "Rename &
process" on open, and the Settings/Convert button after Save, Discard or
any strategy button.
- Measured after the fix: conflict opens with focus on "Rename & process"
  and Enter writes the renamed target (original `.md` untouched); Cancel→
  Discard and pristine Esc both return focus to the Settings button. One
  nuance recorded: after a STRATEGY button the run starts and Convert
  becomes `disabled`, so the opener cannot take focus and it lands on
  `<body>` — inherent to the disable-after-done design, not a focus bug.
- SECOND regression found by the user (dev only): Settings "would not open"
  under `npm run dev`. React StrictMode double-invokes the mount effect; the
  cleanup's `close()` queues a `close` event that lands AFTER the effect
  re-run, and the mount-time `selfCloseRef.current = false` reset cleared
  the "our own close()" flag before it arrived — the queued event got
  relayed as a user dismissal and the parent unmounted the dialog ~8 ms
  after opening (traced: added → REMOVED → EVENT-close ×2; prod, where
  effects run once, was unaffected, which is why every prod-mode test
  missed it). Fix: the flag is cleared only where the event is consumed.
  Lesson for every future `<dialog>`/queued-event code: verify in DEV,
  not just built artifacts.

#### Stage 2 — Platform integration ✅ done 2026-12-05 (D6 `97764d5`, D7 `d226a3f`, D8 `c7ef726`)

**Closed out.** D6–D8 shipped serially via `opencode run --auto -m
radiance/qwen4-35b-a3b` (no thinking). The plan's "D6, D7 and D8 are
independent" held for behaviour but NOT for files — all three touch
`styles.css`/`App.tsx`/`main.ts` — so the serial order was mandatory.
D9 stays parked pending D8's real-desktop hand checks (Windows 11 mica +
macOS vibrancy should ride that same session). The lane specs moved to the
[Shipped index](#shipped-index); **the manual QA gate from D8 is open** —
checklist in `.opencode/tmp/electron-d8.md`; retiring `electron/ipc/window.ts`
and the custom cluster waits for it.

**Execution plan (approved run, 2026-12-05).** Lanes run through `opencode run
--auto -m radiance/qwen4-35b-a3b` (no `--thinking`), strictly serially: the
plan's "D6, D7 and D8 are independent" holds for behaviour but not for files —
D6 and D7 both land styles in `src/styles.css`, D7 and D8 both edit
`src/App.tsx`, `src/types.ts`/`electron/preload.ts` (appearance IPC), and
`electron/main.ts` (window background). Order: **D6 → D7 → D8**; each lane is
gated by the parent (`npx tsc --noEmit && npm test && npm run lint && npx vite
build && npm run build-cli` + e2e smoke) and committed separately before the
next brief is dispatched.
**D9 is deferred this run** (recommended): mica is Windows-11-only and cannot
be verified on this Linux host; it should ship only after D8's hand checks on
real Windows hardware, in the same session.

Pre-flight: commit the uncommitted D19 + PLAN consolidation (it changes
`App.tsx`, `Modal.tsx`, `styles*.css` — exactly the contention files).

- **D6 brief facts.** No global keydown handler exists today (only Modal's
  Escape, `Modal.tsx:153`; dropzone/paste, `ImageUploader.tsx`; batch-row and
  preview arrows). New pure module `src/utils/hotkeys.ts` decides event →
  action: no-op when a `<dialog>` is open, when `event.target` is editable, or
  when a component-local handler claims the key. Precedence rules: left/right
  arrows belong to `BatchFileList` rows and `ImagePreview` (D2) when they or an
  ancestor have focus — the global handler only fires `+`/`−`/`0` zoom and the
  chord set (Ctrl/⌘+Enter convert, Ctrl/⌘+, settings, Ctrl/⌘+O browse,
  Delete removes the focused batch row only). Platform glyphs ride
  `electronAPI.platform` through a new `src/utils/platformGlyphs.ts`
  (⌘ vs Ctrl); replaces the hard-coded "Ctrl+V" (`ImageUploader.tsx:282`) and
  titles the Convert button with its shortcut.
- **D7 brief facts.** `:root` (`styles.css:20+`) already holds every colour
  token; give each a light value with `light-dark()` and switch
  `color-scheme: dark` (`:24`) to `light dark`; a `data-theme` attribute on
  `<html>` overrides (`forced-light`/`forced-dark`). Catppuccin Latte pairs for
  every token, contrast ≥4.5:1 in both schemes (D0 sets + a contrast probe).
  New `appearance?: 'system' | 'light' | 'dark'` on `AppConfig` through all
  three whitelist spots (`types.ts`, `config.ts` file branch, ConfigPanel
  save-payload passthrough), a pure resolver in `src/utils/theme.ts` (which
  already owns `APP_BACKGROUND` and gains the scheme→background mapping the
  main process needs via one small IPC, plus re-push on change). The 18
  `color-mix()` uses and `%23888` chevron (`styles.css:444`) become
  `currentColor` masks where they break.
- **D8 brief facts.** `electron/main.ts:268` is `frame: isMac` +
  `titleBarStyle: 'hiddenInset'` on mac only. Swap Windows/Linux to
  `titleBarStyle: 'hidden'` + `titleBarOverlay` whose colours come from the
  (D7) resolved theme, re-set on `nativeTheme` update (electron#45958 caveat).
  Renderer: `navigator.windowControlsOverlay` (needs a DOM lib declaration)
  decides whether the custom cluster (`App.tsx:1326-1340`) renders; drag region
  via `env(titlebar-area-*)`. The `window.ts` IPC and maximized tracking stay
  until hand checks on real Windows and Linux desktops pass — that manual QA
  gate is explicit and NOT waived by the automated suite.
- **D9.** Parked (see above).

*(D6, D7 and D8 lane specs moved to the Shipped index.)*

#### Stages 3 & 4 — shipped 2026-12-05 (specs moved to the [Shipped index](#shipped-index))

#### Decision points — settled 2026-12-05

All seven were put to the owner and decided. They are requirements now, not
open questions; the `Decision point N` markers in the lanes resolve here.

1. **Conflict dialog default (D3).** "Rename & process" is the primary action;
   "Overwrite existing" is styled destructive.
2. **Default appearance (D7).** Follow the system by default; the Appearance
   setting (System/Light/Dark) is the opt-out.
3. **Caption buttons (D8).** Adopt the OS-drawn overlay on Windows and Linux
   after the spike, with the custom buttons kept as fallback.
4. **Convert button location (D11).** Command bar above the content; Abort
   takes its place during a run.
5. **Live panel after a run (D12).** Auto-switch Raw → Preview on completion.
   Copy keeps always copying raw text.
6. **Application menu on Windows and Linux (D4).** Remove it
   (`Menu.setApplicationMenu(null)`); macOS keeps its default menu for Edit roles.
7. **Automated accessibility scan (B6).** Yes — axe-core joins the e2e smoke
   test once D2 and D3 have landed.

### Carried-over backlog (not part of Wave D)

- **B1 · Concurrency setting.** `concurrencyFor()` in
  `src/services/providerDefaults.ts` is a constant with no Settings UI.
- **B2 · Watch-mode reporting.** Tracked in D10 and D12.
- **B3 · Price table.** `PRICES_USD_PER_MTOK` is maintained by hand. Fetching
  per-model prices from OpenRouter is optional.
- **B4 · e2e coverage.** Paste, watch auto-run and frontmatter are unit-tested
  but not in the smoke spec. The headless half landed with D0 (`1168669`) —
  the smoke spec and `ui:shots` both run with no display.
- **B5 · Mistral OCR with an empty response.** On record as a hard failure.
  Revisit only if it is reported.
- **B6 · Automated accessibility scan.** ✅ done 2026-12-05 (`84c81e2`) — axe-core runs 4 scans in the smoke spec, zero serious/critical violations, zero exclusions.

---

## Shipped index

Lane IDs are listed in plan order. "Where" is the commit that landed the lane.

### Wave D Stage 3+4 — 2026-12-05 (layout, flow, polish — opencode lanes, default model)

| ID | What shipped | Where |
|---|---|---|
| D10 | Toast region, live-panel waiting line, `notify` contract + watch-run desktop notifications, last-auto-run line | `8027bf7` |
| D11 | `loadConfig` source reporting, first-run SetupState, CommandBar (Convert⇄Abort⇄Retry) | `8225edd` |
| D12 | Summary chip, live-panel telemetry row, resizable split (localStorage), auto Raw→Preview, `show-in-folder` + clickable rows w/ capped finalText | `c4c80af` |
| D13 | Window-level drop + DropOverlay (single-ingestion measured; dropzone `preventDropOnDocument:false`), batch add/remove/icons/progress | `6a9be16` |
| D14 | Settings rail ≥640px + five section components + sticky footer, merged Connect action, 24px checkboxes; DEV-probe caught 2 real bugs pre-land | `f1bc5c7` |
| D15 | Icon toolbar + Ctrl-wheel zoom rule, AudioCard replacing native `<audio controls>` | `3c39f69` |
| D16 | Sentence case, single `…`, audio-aware copy, shortened dropzone | `993681d` |
| D17 | Four-role depth model (dialogs equalized on elevation), line-icon status badges, standard scrollbars (`scrollbar-width` does NOT inherit), motion tokens | `c4d4c84` |
| B6 | axe-core in the smoke spec (4 states, 0 serious/critical, 0 exclusions; fixed required-badge contrast + toast-fade scan race) + live-panel header wrap fix (container query) | `84c81e2` |
| D18 | ARCHITECTURE/agents/skills sync | `6d091ad` |

Gate at landing: tsc clean · 486 tests (+127 over Stage 2's floor) · 0 lint errors / 1 warning · vite + CLI builds · e2e smoke with axe green · `ui:shots` reviewed (one real defect caught visually — the header "61" starvation, fixed in B6; one contrast violation fixed token-level). Model: `radiance/qwen4-35b-a3b` flaked twice, then opencode's configured default `radiance/flashnext-uncensored` for the rest (PLAN Stage-3 note).

### Stages 3+4 original lane specs (moved from Open work)

**Execution plan (2026-12-05).** Same pipeline as Stage 2: serial `opencode run
--auto` (no thinking). Model: `radiance/qwen4-35b-a3b` from D10 until it
flaked twice (ECONNRESET→404, then 9 read-only turns + an empty completion
with zero edits); from then on per the owner's instruction the lanes run
opencode's configured default, `radiance/flashnext-uncensored` — the same model
the orchestrating session uses — by OMITTING `-m` rather than naming it.
Parent-run gates + one commit
per lane. Order **D10 → D11 → D12 → D13 → D14 → D15 → D16** (the plan's
"D13/D14/D15 in parallel" is impossible for opencode — one working tree — and
they contend on `App.tsx`/`styles.css` anyway; D16 last touches every
component's strings). Facts re-verified post-D8: `!hasConfig` is dead at
`StatusBar.tsx:216` because `config.ts:120` always returns the default `openai`
config (D11's premise holds); the bare `<audio controls>` sits at
`ImagePreview.tsx:194` with an inline width style; `.live-output-panel__filename`
at `styles.css:1062`; both Fetch/Test go through `recall.fetchModelsNow`
(`ConfigPanel.tsx:636/732/796`); drop handling is dropzone-scoped
(`ImageUploader.tsx:205-232` over `collectDroppedFiles`). App.tsx is now 1692
lines, ConfigPanel 1111, styles.css 1544 — lanes must not grow App.tsx without
extracting (D11's command bar and D13's drop layer are the likely offenders;
component-scaffold pattern, component-owned CSS files where precedented).
Two lanes add `ElectronAPI` members — D10 (notification) and D12
(show-in-folder); each declares AND implements AND wires its member atomically
(types+preload+main handler+caller), wire names frozen on landing.
New per-lane floors: test count only grows; lint floor is now **1** warning.

##### D10 · Feedback that does not rely on hover — M (frontend + electron) — ✅ done 2026-12-05 (`8027bf7`, via flashnext-uncensored after two qwen4 flakes)
- Add a toast region (`role="status"`) for run-level errors and completions.
- Add a waiting state to the live panel between the start of a job and its
  first delta.
- For unattended watch runs, add a system notification and a "last auto-run"
  summary (this carries over a TODO follow-up). The notification needs a new
  `ElectronAPI` member, so the electron lane lands the contract first.

##### D11 · First run and the primary action — M (infra + frontend) — ✅ done 2026-12-05 (`8225edd`)
- Today a missing config still yields the default `openai` config
  (`src/services/config.ts:117`). The status bar therefore says "Ready", the
  "Configure your LLM provider" branch can never run
  (`src/components/StatusBar.tsx:210`), and Settings opens on "openai
  (current)", a provider its own list does not offer
  (`src/components/ConfigPanel.tsx:85`).
- Make `loadConfig()` in `src/services/config.ts` report where the config came
  from (file, environment or defaults), with tests.
- Render a setup state in its place: a headline, a primary "Open Settings"
  button, and Convert disabled with its reason exposed through
  `aria-describedby`. Settings opens on the first offered provider.
- Move Convert out of the status bar into a command bar above the content,
  beside "N files loaded". Abort takes its place during a run.
- Decided (point 4): command bar above the content.

##### D12 · Status bar and live panel — M (frontend) — ✅ done 2026-12-05 (`c4c80af`)
- Status bar: keep the status on the left and replace the stacked pills on the
  right (`src/components/StatusBar.tsx:241-273`) with one summary chip (model,
  tokens, estimated cost). Move the elapsed time and the "Splitting recording"
  line into the live panel, next to the progress bar.
- Live panel: make the split resizable with a drag handle and remember the
  width. Fix the header, which truncates the filename to "i…"
  (`.live-output-panel__filename`, `src/styles.css:941`). Switch from Raw to
  Preview automatically when a run completes (decided, point 5: yes).
- After a run, add "Show in folder" (a new `ElectronAPI` member, electron lane)
  and let a converted row be clicked to show its output. Store the final text
  on `JobOutcome`.

##### D13 · Drop anywhere and queue management — M (frontend) — ✅ done 2026-12-05 (`6a9be16`)
- Drag-and-drop only works on the empty-state dropzone. Once a preview or the
  batch list is showing there is no drop target (`src/App.tsx:1256-1282`), so
  files cannot be added to an existing batch.
- Handle dragenter, dragover and drop at window level and route them through
  the existing `collectDroppedFiles` funnel and the merge rules in
  `src/utils/openFiles.ts`. Show a full-window "Drop to add" affordance while
  dragging.
- Batch list: add an "Add files" button, a per-row remove control, file-type
  icons and a progress line on the running row.

##### D14 · Settings restructure — L (frontend) — ✅ done 2026-12-05 (`f1bc5c7`)
- Today Settings is a 420 px column (`src/styles.css:1027`) with five sections,
  and Cancel and Save sit below the fold. Widen it to at least 640 px with a
  category rail (Documents, Audio, Output, Frontmatter, Updates) and a sticky
  Cancel/Save footer.
- "Fetch Models" and "Test connection" run the same fetch
  (`src/components/ConfigPanel.tsx:540-549`). Merge them into one Connect action
  with the result line.
- Make Save the only accent-filled button. "Fetch Models" and "Browse" become
  secondary, and "Required" stops using the error colour.
- Extract the sections into components on the `ProviderFields` pattern while
  keeping the invariants: one re-seed effect, the audio hook never unmounted,
  the save payload spreading the loaded config first, and the lint floor.

##### D15 · Preview toolbars and the audio card — M (frontend) — ✅ done 2026-12-05 (`3c39f69`)
- Image and PDF toolbar (`src/components/ImagePreview.tsx:148-177`): icon
  buttons with tooltips, and zoom buttons. Wheel zoom is invisible until used
  and it blocks scrolling (`:54-61`). A thumbnail rail for multi-page PDFs is
  optional and last.
- Replace the bare native `<audio controls>` (`:140`, light-themed, with an
  inline width style) with a styled card: filename, duration, size and custom
  controls.

##### D16 · Microcopy pass — S (frontend) — ✅ done 2026-12-05 (`993681d`)
- Use sentence case everywhere: "Open output folder", "Stop watching",
  "Browse files", "Test connection", "Fetch models", "Reset zoom".
- Make status lines mention audio, and use one ellipsis character ("Fetching..."
  and "Checking for updates…" differ today).
- Shorten the dropzone: a short headline, with the formats as secondary text.
- Run this last in Stage 3, because it touches strings in every component.

#### Stage 4 — Visual polish (specs)

##### D17 · Depth, surfaces and motion — M (frontend) — after D5 and D7 — ✅ done 2026-12-05 (`c4d4c84`)
- Adopt one depth model: base, sunken well, raised card, chrome. Apply it to the
  title bar, the status bar, the panels and both dialogs. Today the conflict
  dialog has a border and Settings does not, and the modal paints a gradient
  (`src/styles.css:389`).
- Dropzone hover: accent border and a light tint. Remove the lift, the glow and
  the icon scale (`:466-504`).
- Scrollbars: `scrollbar-width: thin` and `scrollbar-color` instead of the
  gradient `::-webkit-scrollbar` rules (`:412-433`).
- Replace the ✓ ✗ ⏭ ● status glyphs, which vary with the platform font, with
  one line-icon set at 1.5 px stroke. The window-control SVGs already use that
  style. Converted rows lose their green border in favour of the icon colour.
- Move every transition onto the motion tokens.

##### D18 · Docs and skills sync — S (docs) — last — ✅ done 2026-12-05 (`6d091ad`; AGENTS.md bullets pending owner approval)
- Update `.opencode/skills/dark-theme` (tokens, light theme),
  `.opencode/skills/component-scaffold` (primitives, dialog, keyboard) and
  `.opencode/skills/config-extension`, which is stale (a carried-over TODO
  item).
- Fix `.opencode/agents/frontend.md`. It still says no test or lint commands
  exist and lists a `MarkdownEditor` component that is gone.
- Sync AGENTS.md and `docs/ARCHITECTURE.md`.

**Stage order.** Stage 2 starts when Stage 1 has landed; D6, D7 and D8 are
independent of each other and D9 follows them. Stage 3 starts after D5 and D6:
D10 and D11 run first, then D12, then D13, D14 and D15 in parallel (they own
different components), and D16 last. Stage 4 runs after that, with D18 last of
all.

### Wave D Stage 2 — 2026-12-05 (platform integration)

| ID | What shipped | Where |
|---|---|---|
| D6 | Global keyboard shortcuts (pure arbiter `src/utils/hotkeys.ts`, strict chords, dialog/editable suppression, Delete-on-row, +/−/0 zoom) + ⌘/Ctrl glyphs via `platformGlyphs.ts` | `97764d5` |
| D7 | Light scheme: all tokens `light-dark(Latte, Mocha)` (dark slot byte-identical), `appearance` config field, pure resolver in `theme.ts`, themed window background following every theme signal | `d226a3f` |
| D8 | `titleBarStyle:'hidden'` + `titleBarOverlay` on Windows/Linux (colours re-applied per theme signal, headless-ozone SIGSEGV gated off), custom cluster now `windowControlsOverlay.visible`-gated fallback, `env(titlebar-area-*)` drag region | `c7ef726` |

Gate at landing: tsc clean · 359 tests · 0 lint errors / **1** warning (the D6
zoom refactor eliminated one of the two documented `set-state-in-effect`
sites; the floor is now one — update eslint config comments when convenient) ·
vite + CLI builds · e2e smoke green after every lane · D7 also verified by a
headless computed-style probe of the built CSS in both schemes (ALL MATCH) and
a full contrast matrix (tightest live cell 4.54:1). **Open manual-QA gate:**
D8's real-Windows/real-Linux checklist (`.opencode/tmp/electron-d8.md`) — until
it passes, the custom cluster, the `window-*` IPC and maximized tracking stay.

#### Original lane specs (moved from Open work)

##### D6 · Keyboard shortcuts and platform-aware copy — S (frontend) — ✅ done 2026-12-05 (opencode/qwen4-35b-a3b)
- Measured after: pure arbiter `src/utils/hotkeys.ts` (chords strict — wrong
  platform modifier, Alt or Shift makes a different chord; Delete only on a
  batch row; zoom keys only with a preview showing and no modifiers but
  Shift), `src/utils/platformGlyphs.ts`, one window-level listener in App,
  `forwardRef` handles for the picker (ImageUploader) and zoom (ImagePreview),
  Convert title names its shortcut. 351 tests (+34), lint warnings dropped to
  1 (the ImagePreview one was eliminated by the zoom refactor — ConfigPanel:257
  remains), e2e smoke green.
- Add shortcuts: Ctrl/⌘+Enter converts, Ctrl/⌘+, opens Settings, Ctrl/⌘+O adds
  files, Delete removes the selected file, left and right change page, +, −
  and 0 zoom. Today the only key handlers are Escape in the two dialogs and
  paste (`src/components/ImageUploader.tsx:222`).
- Show the glyph for the platform. The dropzone copy hard-codes "Ctrl+V"
  (`:274`); use `electronAPI.platform` to show ⌘ on macOS.

##### D7 · Follow the system appearance — M–L (frontend + infra) — ✅ done 2026-12-05 (opencode/qwen4-35b-a3b)
- Measured after: every colour token is a `light-dark(Latte, Mocha)` pair,
  dark slot byte-identical; `color-scheme: light dark` + `[data-theme]`
  override; chevron became a `currentColor` mask on a new `.select-wrap` host
  (accepted scope extension into `ProviderFields.tsx` — selects can't carry
  `::after`). Pure `resolveScheme`/`backgroundForScheme`/`appearanceToPatch` in
  `theme.ts`, drift pin extended to both schemes; `appearance` whitelisted in
  the config file branch, 'system' saved as ABSENT (tests pinned). App effect
  applies `data-theme` + pushes theme to main (backgroundColor re-set on
  `set-theme` and `nativeTheme` flips). Headless computed-style probe of the
  built CSS: ALL MATCH both schemes, incl. nested
  `color-mix(light-dark(…))` composites; contrast matrix in
  `.opencode/tmp/frontend-d7.md` (tightest live cell 4.54:1 — `--accent`
  deviates ×0.80 from canonical Latte blue, documented at the token). 356
  tests (+5), lint floor still 1 warning, e2e green.
- Give every colour token a light value with `light-dark()` and set
  `color-scheme: light dark`. Catppuccin Latte is the matching palette; no
  Latte values exist in the repo yet.
- Re-check every `color-mix()`, `--scrim`, `--shadow-color` and the dropzone
  tints. Replace the select chevron's hard-coded `%23888` (`src/styles.css:320`)
  with a `currentColor` mask.
- Add an Appearance setting (System, Light, Dark) as one new `AppConfig` field
  through the config-extension skill: `src/types.ts`, the `config.ts`
  whitelist, and the ConfigPanel passthrough. Apply it in the renderer with a
  `data-theme` attribute on `<html>`; no IPC is needed. D4's window background
  should follow it, which needs one small IPC call.
- Decided (point 2): follow the system by default.
- Acceptance: D0 sets in both appearances; every text pair at least 4.5:1 in
  both; native widgets follow the theme.

##### D8 · OS-drawn caption buttons on Windows and Linux — M (electron + frontend) — spike first
- Replace `frame: false` and the custom controls with `titleBarStyle: 'hidden'`
  plus `titleBarOverlay: { color, symbolColor, height }`
  (`electron/main.ts:249`, `src/App.tsx:1292-1308`).
- In the renderer, `navigator.windowControlsOverlay.visible` decides whether
  the custom buttons are still drawn, as the fallback for desktops without the
  overlay. Lay out the drag region with `env(titlebar-area-*)`. TypeScript's
  DOM library has no types for `windowControlsOverlay`; add a declaration.
- Known caveat: the overlay colours do not follow `nativeTheme` on Windows
  (electron/electron#45958). Set them explicitly and again on its `updated`
  event.
- Only after hand checks on a real Windows and a real Linux desktop: retire the
  minimize, maximize and close IPC (`electron/ipc/window.ts`) and the
  maximized tracking.
- Decided (point 3): adopt the OS-drawn overlay, custom buttons stay the fallback.

##### D9 · Optional materials — S (electron)
- After D7 and D8, try `backgroundMaterial: 'mica'` on Windows 11 and
  `vibrancy` on macOS. Both need transparent base layers in the CSS. Skip
  either if it costs legibility.

### Wave D Stage 1 — 2026-12-05 (accessibility and foundations)

| ID | What shipped | Where |
|---|---|---|
| D0 | Headless UI shot harness (npm run ui:shots); the smoke spec now passes with no display (closes the harness half of B4) | `1168669` |
| D1 | `color-scheme: dark`, one accent focus ring, contrast fixes, reduced motion, target sizes | `b3b1927` |
| D2 | Keyboard and screen-reader semantics: batch rows as buttons, roles/labels, described errors, arrow-key paging | `8d4b802` |
| D3 | Native `<dialog>` Modal (focus trap, inert background); Settings + conflict dialogs swapped; keydown Escape guard (see the Chromium cancelable=false gotcha in AGENTS.md) | `b10299c` |
| D4 | 720x480 window minimum, themed background from `src/utils/theme.ts`, default menu removed on Windows/Linux | `125d7cd` |
| D5 | Design tokens v2 (type/radius/motion/spacing/elevation/z), dead-rule sweep, single 45rem small breakpoint, scoped element rules | `6704275` |

Gate at landing: tsc clean · 317 tests · 0 lint errors / 2 documented warnings ·
vite + CLI builds · e2e smoke with the D3 focus-trap and Esc-flow assertions ·
`ui:shots` after-set reviewed against the before-set (one fix: the conflict action
row switched to `flex: 1 1 auto` so `flex-wrap` can fire — the 14px ramp labels
had exposed a latent zero-basis overflow that clipped the primary button).
Known gap left open: Settings checkboxes are still 13 px (audit target is >=24 px;
neither D1 nor D5 claimed it — fold it into a later visual lane).

#### Original lane specs (moved from Open work)

##### D0 · Headless UI audit harness ✅ done 2026-12-05 (1168669)
- Turn the audit prototype into `e2e/ui-shots.mjs` behind `npm run ui:shots`. It
  launches the built app, seeds a config that points at the local mock, and
  screenshots the standard state set into gitignored `test-results/ui/`:
  first run, landing, Settings, image/PDF/audio preview, batch, conflict,
  converting, done in both views, and two narrow sizes.
- Call `page.setViewportSize({ width: 1200, height: 800 })` after
  `firstWindow()`. The headless platform reports a 1×1 screen, so the window
  comes up 1×1 without it. Do not use `--screen-info`; it crashes Electron
  45.6 with SIGTRAP.
- `e2e/mock-llm-server.mjs` answers too fast to capture mid-stream states. Add
  a chunk-delay environment variable to it rather than a second server.
- A working prototype with a fixture generator and a metrics dump is at
  `/home/alex/.hermes/profiles/coder/cache/scratch/opencode/mmc-design-audit/audit-shots.mjs`
  (machine-local, not in the repo).
- Also try the headless flag in `e2e/smoke.spec.mjs` (B4). If the smoke test
  passes without a display, drop "needs a display" from its documentation.
- Acceptance: `npm run e2e:build && npm run ui:shots` produces the full set on
  a machine with no display, and writes nothing outside gitignored paths.

##### D1 · CSS quick wins ✅ done 2026-12-05 (b3b1927) — `src/styles.css` only
- Add `color-scheme: dark` to `:root`. Native checkboxes, `<select>` popups,
  the audio player and scrollbars currently paint light inside the dark UI.
- Add one focus ring for every interactive element, driven by a `--focus-ring`
  token. The accent colour is 5.97:1 against the lightest surface, so it passes
  non-text contrast.
- Fix contrast: `--text-faint` from `#6c7086` to `#9399b2` (Catppuccin
  `overlay2`; 5.8:1 on `--bg`, 6.2:1 on `--chrome`). Placeholders from 55 % to
  85 % of `--text-muted` (4.55:1 on `--surface`, the worst case). Do not reuse
  `#9399b2` for text on inputs: it is only 4.45:1 there.
- Honour `prefers-reduced-motion: reduce` with explicit per-rule overrides, no
  `!important`: the spinner and the running-row pulse stop, `.overlay` and
  `.modal` lose their keyframe animations, the dropzone loses its transforms.
- Target sizes: the Raw/Preview buttons and Copy at least 28 px tall; conflict
  dialog buttons `white-space: nowrap` (they wrap to two lines today).
- Delete the duplicate `@keyframes slideUp` (`:227` and `:401`).
- Acceptance: re-capture the D0 set; Tab through every screen and see one accent
  ring; with the OS set to reduce motion nothing spins, pulses or slides; native
  checkboxes render dark; the contrast pairs above measure at least 4.5:1.

##### D2 · Keyboard and screen-reader semantics ✅ done 2026-12-05 (8d4b802)
- Give the window-control buttons accessible names (Minimize, Maximize or
  Restore, Close) — `src/App.tsx:1294-1306`. Moot if D8 removes them.
- The dropzone root is a focusable `div` with no role. Recommended: `role="button"`
  and open the picker on Enter/Space. The alternative is to drop it from the
  tab order, since "Browse Files" is already the keyboard path.
- Batch rows (`src/components/BatchFileList.tsx:70-83`): render each row as a
  `<button type="button">`; arrow keys move the selection, Enter selects. Undo
  the global `button` padding and border for `.batch-file`. Badges carry a
  label for assistive technology. A failed row shows its error as visible text;
  the `title` tooltip (`:76`) is no longer the only carrier.
- `.status-text` gets `role="status"` (`src/components/StatusBar.tsx:236`); the
  error branch gets `role="alert"`.
- In `src/components/ProviderFields.tsx`, give each `.error` span an id and
  reference it with `aria-describedby` on its input or select.
- In `src/components/ImagePreview.tsx`, left and right arrows change page when
  the preview has focus.
- Acceptance: add files, select one, convert, read the result, open the folder
  and change Settings using only the keyboard; a screen reader announces status
  changes and failures.

##### D3 · Real dialogs ✅ done 2026-12-05 (b10299c)
- Add a `Modal` component (component-scaffold skill) on `<dialog>` with
  `showModal()`. The platform then moves focus in, makes the background inert,
  handles Esc and returns focus. Add `aria-labelledby` pointing at the existing
  `h2`, and style `::backdrop` with `--scrim` and blur. Both `@starting-style`
  and `transition-behavior: allow-discrete` are available for enter and exit
  transitions (verified in Chromium 156).
- Replace the Settings overlay (`src/components/ConfigPanel.tsx:594`) and the
  conflict overlay (`src/App.tsx:1368-1393`). Put the component's CSS in a new
  `src/styles.modal.css`, following `styles.preview.css`, so it does not
  collide with D5.
- Clicking outside Settings must no longer discard edits. Esc or Cancel with
  unsaved changes asks first, inline.
- Conflict dialog: list basenames with one folder line instead of full paths,
  and move initial focus to the least destructive option.
- Decided (point 1): "Rename & process" is primary; "Overwrite existing" is styled destructive.
- Acceptance: with Settings open, `document.activeElement` is inside the dialog
  and Tab never reaches the window controls behind it. Assert this in the e2e
  smoke test.

##### D4 · Window basics ✅ done 2026-12-05 (125d7cd)
- In `electron/main.ts:241` set `minWidth: 720` and `minHeight: 480`.
- Set `backgroundColor` to the base surface. Electron's default is `#FFFFFF`,
  so a dark app can open with a white flash. Put the colour constant in a new
  dependency-free `src/utils/theme.ts` rather than a second copy of the hex
  (main already value-imports `fileKind.ts` and `pathGuards.ts` the same way).
- On Windows and Linux call `Menu.setApplicationMenu(null)` (decided, point 6: remove).
  Packaged builds currently install Electron's default menu — File, Edit, View,
  Window — including Reload and Toggle Dev Tools. Leave macOS on the default
  menu: its Edit roles provide copy and paste.
- Acceptance: the window cannot shrink below 720×480; no white flash at launch;
  no default menu on Windows or Linux. The last two need a manual check on each
  OS, because CI cannot see window chrome.

##### D5 · Design tokens v2 ✅ done 2026-12-05 (6704275)
- Extend `:root` (`src/styles.css:14-42`) with the non-colour scales:
  - Type: `--text-xs` 12 px, `--text-sm` 13 px, `--text-md` 14 px, `--text-lg`
    16 px, `--text-xl` 20 px; weights 400 and 600.
  - Radius: 4, 8 and 12 px, plus full.
  - Motion: 120, 180 and 240 ms; one standard easing.
  - Spacing on a 4 px grid; control heights 32 and 28 px; two elevation
    shadows; a z-index scale.
- Keep the 16 px root. The ramp sets text sizes; the root does not change, so
  nothing reflows globally.
- Migrate block by block: 11 font sizes to the ramp (nothing under 12 px),
  10 radii to 3, and the Settings block's px values to rem.
- Delete the unreferenced classes: `.markdown-editor*` (5), `.header*` (3),
  `.status-bar__content` and `.status-bar__status`. Remove the class hooks that
  have no rule (`.batch-view__clear`, `.image-preview__pagenum`,
  `.dropzone--loading`) or give them rules.
- Replace the 480 px and 768 px mobile breakpoints with one narrow-window
  breakpoint tied to D4's minimum. Keep the 900 px breakpoint that stacks the
  split view.
- Scope the element-level `button`, `input`, `select` and `textarea` rules to
  component classes, so a new button does not inherit a form's look. The window
  controls already have to undo `border-radius` and `padding`.
- The visual diff should be normalisation only, for example 13.6 px becoming
  14 px. Capture before and after with D0 and get sign-off.
- Update `.opencode/skills/dark-theme` to document the new tokens.

**Stage 1 order.** D0, D1 and D4 touch disjoint files and run in parallel. D2
follows D1 (it resets `.batch-file` styles). D3 follows D2 (both edit
`App.tsx`). D5 is last on `src/styles.css`; it may overlap D3 because D3 keeps
its CSS in its own file.


### Refactor pass — 2026-12-04 (formerly `PLAN.md`, Waves 0–C)

| ID | What shipped | Where |
|---|---|---|
| P5 | Aborting a run writes the partial output, with a marker | `6ce1514` |
| R3 | Non-overwriting strategies write without clobbering (`wx` flag) | `ab6937a` |
| R4 | Main-process path guards extracted and unit-tested | `7e8ca40` |
| R1 | A credential that fails to decrypt blanks only that field | `ab6937a` |
| W1 | Layered retry with backoff and `Retry-After` | `758fd44` |
| P3 | Single-file audio keeps its disk path | `de72e6d` |
| P4 | PDF pages render on demand | `de72e6d` |
| R2 | Per-file outcomes and "Retry N failed" | `de72e6d` |
| P1 | Batch concurrency through a worker pool | `de72e6d` |
| C1 | `ProviderFields` and `useProviderRecall` extracted | `a8b2b72` |
| C2 | `llm.ts` split into `src/services/providers/` | `758fd44` |
| C3 | IPC handlers split into `electron/ipc/` | `ab6937a` |
| C4 | Every colour moved to `:root` tokens; palette unified | `b2d0907` |
| C5 | E2E smoke test (optional item) | delivered by Q, `7bd885c` |
| — | Documentation close-out | `fc842c3` |

### Features wave — 2026-12-04 (formerly `PLAN-FEATURES.md`)

| ID | What shipped | Where |
|---|---|---|
| Prep | Dependencies and `publish` config | `b5349ed` |
| W | Contract: new `AppConfig` fields and `ElectronAPI` members | `de8a5e7` |
| P | Custom instructions on every provider path; cost estimate | `9925270` |
| F1 | Save-next-to-source mode, frontmatter, cost line | `4ae4e47` |
| C | Settings fields, Test connection, paste, folder drop | `6144577` |
| L | Raw ⇄ Preview toggle in the live output panel | `0c75f0c` |
| E | Single instance, file associations, window state, updater base | `f96b671`, fixed in `8a08306` |
| K | CLI: concurrency, usage, chunking, instructions, frontmatter | `2d41ff3` |
| G | History log, watch folder, open-with delivery | `5ecc11e` |
| Q | Playwright Electron smoke test | `7bd885c` |
| — | Documentation close-out | `3c39129` |

### Waves that ran without a plan file

| What shipped | Where |
|---|---|
| Updater surface in Settings; release channel files | `f06fa43`, `962f135`, `66e5bb4` (v0.10.0) |
| Long recordings chunk ahead of time and report honest progress | `b1cc477` (v0.12.0) |

Both are documented in AGENTS.md rather than in a plan.

### Earlier history

The 2026-12-03 analysis (formerly `TODO.md`) raised the items the refactor pass
and the features wave closed. Releases before v0.9.2 had no plan files; `git
log` is the record, and AGENTS.md carries the gotchas they left behind.

### Decisions on record

These were settled during earlier waves and are not spelled out in AGENTS.md.

1. Concurrency is a constant, 3 for hosted providers and 1 for local ones, with
   no Settings UI (see B1).
2. Output written after an abort carries the `interruptedNotice()` marker.
3. A Mistral OCR response with no text is a hard failure (see B5).
4. The palette is Catppuccin Mocha and every colour goes through a token. D7
   adds a light counterpart.
5. The e2e smoke test is opt-in and is not part of `npm test`.