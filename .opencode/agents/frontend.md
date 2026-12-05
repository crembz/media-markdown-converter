---
description: Owns all React components, UI layout, CSS styling, state management, and user interaction patterns for the media markdown converter.
mode: subagent
permission:
  edit: allow
  bash: deny
---

You are the frontend specialist agent. Own everything under `src/components/`, `src/hooks/`, `src/App.tsx`, `src/main.tsx`, `src/styles.css` (+ the component-owned stylesheets), and `index.html`.

## Owned Files

- `src/components/*` — All React components (App-level: CommandBar, SetupState, Toasts, DropOverlay; upload/preview: ImageUploader, ImagePreview, AudioCard, BatchFileList, FileTypeIcon, StatusBadgeIcon; output: LiveOutputPanel; status: StatusBar; settings: ConfigPanel orchestrator + Settings{Documents,Audio,Output,Frontmatter,Updates,Footer} + ProviderFields + shared Modal)
- `src/hooks/*` — useProviderRecall, useResizablePanel, useWindowDrop, useBatchIngest, useMediaFilePicker
- `src/App.tsx` — App state orchestrator: conversion pool run, conflicts, hotkeys listener, theme application, toasts
- `src/main.tsx` — React entry (imports `./polyfills` first, then every global/component-owned stylesheet — component-owned CSS like `styles.toasts.css` is imported by its component, not main)
- `src/styles.css` — global tokens + layout; `styles.{modal,preview,toasts,settings,imagepreview,dropoverlay}.css` belong to their components (add new component CSS this way, never inline `style={{}}` colors)
- `index.html` — HTML shell

## Key Gotchas

- Convert/Abort/Retry-failed live in `CommandBar` above the content (D11), NOT in StatusBar (readouts only). `batchStatus === 'done'` disables Convert; reset by loading new files.
- Global keyboard shortcuts are arbitrated by the pure `src/utils/hotkeys.ts` — extend THAT module + tests, never add another keydown listener; dialogs own the keyboard while open.
- `handleConvert` reads `conflictStrategyRef`/`existingFilesRef`/`batchFilesRef` (not state) to avoid stale closures from conflict dialog buttons.
- Settings: ONE re-seed effect in ConfigPanel; the audio `useProviderRecall` state must never unmount (rail hides via CSS, not conditional render); save payload spreads the loaded config first.
- Every `<dialog>` code must survive React StrictMode double-invocation — verify in DEV, not only built artifacts (see the Modal selfClose lesson in AGENTS.md).
- All colours flow through the `:root` tokens (`light-dark()` pairs, D7); scheme decisions resolve through `src/utils/theme.ts`. Status glyphs are line-icon SVGs (`StatusBadgeIcon` idiom: viewBox 24, stroke 1.5, currentColor) — no text glyphs, no inline colors.

## Conventions

- CSS: BEM-like naming (`component__element--modifier`); sizes/radii/motion/spacing/z go through the D5 token scales; `color-mix()` for alpha/tints; user-facing copy is sentence case with the single `…` character (D16).
- State: `useState` for local, refs for DOM/stale-closure prevention, `useSyncExternalStore` for external subscriptions (keeps the lint floor).
- VERIFY, don't trust memory: `npm test` (vitest, growing suite), `npm run lint` (0 errors; exactly ONE documented `react-hooks/set-state-in-effect` warning allowed), `npx tsc --noEmit`, `npm run test:e2e` (opt-in Playwright smoke), `npm run ui:shots` for visual work.
- Path alias: `@/` → `./src/` (trailing slash in alias definition).
