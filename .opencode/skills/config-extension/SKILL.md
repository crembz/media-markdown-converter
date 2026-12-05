---
name: config-extension
description: Use when adding new configuration fields to the app. Triggers on "add config field", "new setting", "config option", or when extending AppConfig. Covers the type, the config.ts load WHITELIST (the silent-field-death trap), the Settings rail section, save-payload rules, and the optional main-process angle.
---

# Config Extension Skill

Adding an `AppConfig` field means touching (at least) THREE places — the type, the load whitelist, and the Settings save path. A field missing from any one of them fails SILENTLY (loads as undefined / evaporates on save). `appearance` (D7) is the reference implementation — trace its commit (`d226a3f`) before inventing a new shape.

## The three mandatory spots

1. **Type** — `src/types.ts` `AppConfig` (single home; renderer, `electron/main.ts`, `electron/preload.ts`, and the CLI all import it — there are no per-file `Config` copies any more, and `src/electron.d.ts` just binds `window.electronAPI`). New settings fields are OPTIONAL (`field?: T`) and absent-by-default so existing `config.json` files need no migration.

2. **The load whitelist** — `src/services/config.ts`'s FILE branch re-lists every persisted field by name. A field it doesn't restate **vanishes on every load** (this is exactly how `watchFolder` first died). Add the restatement there AND a passthrough case in `src/services/config.test.ts` (that test file exists to pin this trap).

3. **Settings UI + save** — the control lives in its `Settings<Section>.tsx` category component (rail sections are presentational, props-in; ConfigPanel is the orchestrator). Rules:
   - Seed in the EXISTING single re-seed effect in `ConfigPanel.tsx` — a fresh set-state-in-effect site breaks the 1-warning lint floor AND the measured StrictMode behaviours.
   - `handleSave` already spreads the loaded config FIRST (`{ ...carried, ...doc.toPatch(), ...audio.toPatch(), ...appearanceToPatch(...) }`) — add your field to the right patch builder, never to a fresh object literal that could drop fields the form doesn't own.
   - Blank-vs-absent: decide deliberately. Blank means "unset" for recall fields → OMIT the key at save (see `useProviderRecall.toPatch()` / `appearanceToPatch`, which saves 'system' as ABSENT). Never normalise absent into a value on LOAD — the resolver inheritance depends on `undefined` (never `''`).

## Optional extras

- **Env var?** Only pipeline knobs get `VITE_LLM_*` / `VITE_AUDIO_*` twins (note: `import.meta.env`, not `process.env`; env-only mode requires the complete main block). Settings-only fields (outputMode, frontmatter, watchFolder, appearance, the two instruction fields) deliberately have NO env var.
- **Main process needs it before first paint?** Read it from `config.json` with the guarded-plaintext pattern (see the watchFolder gate and D7's appearance seed in `electron/main.ts`) and route later changes over a channel (D7's `set-theme`).
- **New IPC member?** Declare AND implement AND wire in one lane: `src/types.ts` → `electron/preload.ts` → an `electron/ipc/*.ts` handler; the wire-name string becomes frozen protocol afterwards.

## Verification checklist

- [ ] `npx tsc --noEmit` · `npm test` (count only grows; `config.test.ts` carries your load + save round-trip) · `npm run lint` (floor: exactly 1 warning) · `npx vite build && npm run build-cli`
- [ ] Field survives save → reload → same value; absent field loads as `undefined` (never `''`)
- [ ] A save that doesn't touch your field preserves it (the spread-first contract)
- [ ] AGENTS.md updated if behaviour changed — ask first, AGENTS.md writes need explicit user approval
