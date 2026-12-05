---
name: dark-theme
description: Use when adding or modifying CSS styles for the app. Triggers on "style", "CSS", "theme", "color", "dark mode", or visual design changes. Enforces Catppuccin Mocha palette, the design-token scales (PLAN.md D5) and BEM naming conventions.
---

# Dark Theme Skill

Use this skill whenever CSS styles are added or modified for the Media Markdown Converter. The style contract lives in `src/styles.css` `:root` — every colour, size, radius, duration, spacing, height, shadow and depth value in this app resolves through it or through `color-mix()` over it.

## Palette — Catppuccin Mocha (colours)

| Token | Hex | Usage |
|---|---|---|
| `--bg` (base) | `#1e1e2e` | App background |
| `--chrome` / `--bg-sunken` (mantle) | `#181825` | Top bar, status bar, recessed panels/rows |
| `--surface` (surface0) | `#313244` | Inputs, cards, secondary buttons |
| `--border` (surface1) | `#45475a` | Borders, dividers |
| `--overlay0` | `#585b70` | Scrollbar-thumb hover only — too dark for text |
| `--text` | `#cdd6f4` | Primary text |
| `--text-muted` (subtext) | `#a6adc8` | Secondary text, labels |
| `--text-faint` (overlay2) | `#9399b2` | Tertiary readouts on `--bg`/`--chrome` ONLY (not on `--surface`, 4.5:1) |
| `--on-accent` | `#1e1e2e` | Text drawn on filled `--accent`/`--error` |
| `--accent` (blue) | `#89b4fa` | Primary buttons, links, focus (`--focus-ring`) |
| `--accent-hover` (sapphire) | `#74c7ec` | Accent hover shade |
| `--error` (red) | `#f38ba8` | Errors, danger buttons (`--error-hover` is a crust mix) |
| `--success` (green) | `#a6e3a1` | Success states |
| `--warning` (yellow) | `#f9e2af` | Warnings |
| `--scrim` | `color-mix(#000 70%)` | Dialog backdrops |
| `--shadow-color` | `color-mix(#000 50%)` | Shadow colour, consumed by `--elevation-*` |

There is no mauve token any more — the legacy purple/grey literals were swept in PLAN.md C4. Alpha, tint and shadow needs use `color-mix(in srgb, var(--token) N%, transparent)`; never write fresh `rgba()`. The one colour-literal exception is `%23888` inside the select-chevron data-URI SVG (custom properties cannot interpolate inside `url()`).

## Design token scales v2 (PLAN.md D5, non-colour)

The root font size stays **16px**; the ramp normalises text, it never reflows globally.

| Scale | Tokens | Values |
|---|---|---|
| Type ramp | `--text-xs` / `--text-sm` / `--text-md` / `--text-lg` / `--text-xl` | 12 / 13 / 14 / 16 / 20 px (rem). **Nothing renders below 12px.** UI body copy is `--text-md`; `--text-lg` titles; `--text-xl` dialog headings |
| Weights | `--weight-regular` / `--weight-semibold` | 400 / 600 |
| Radii | `--radius-sm` / `--radius-md` / `--radius-lg` / `--radius-full` | 4 / 8 / 12 px + 9999px pills. Controls are `--radius-md`; no off-radii corners |
| Motion | `--motion-fast` / `--motion-base` / `--motion-slow` + `--ease-standard` | 120 / 180 / 240 ms + `cubic-bezier(0.2, 0, 0, 1)`. Transitions use these; keyframe ANIMATIONS (spinner, pulse) keep their own literal cadence |
| Spacing | `--space-1/2/3/4/5/6/8` | 4px grid: 4/8/12/16/20/24/32 px |
| Control heights | `--control-height-md` / `--control-height-lg` | 28 / 32 px (D1 pointer-target floors: compact in-panel buttons / standard rows) |
| Elevation | `--elevation-1` / `--elevation-2` | panel lift / dialog height (`0 8px 32px` / `0 24px 80px` of `--shadow-color`) |
| Depth | `--z-content` / `--z-status` / `--z-dialog` | 1 / 100 / 1000. Native `<dialog>` is on the browser's TOP LAYER and needs no z-index; `--z-dialog` is reserved for hypothetical non-dialog overlays |

Hairlines (1px borders, focus outlines) stay px — they are rendering boundaries, not spacing. Sizes that carry device semantics (caption buttons 46×36, scrollbar 10px) stay px too.

### Typography rules

- Font: `system-ui, -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif` (body); `'Consolas', 'Monaco', 'Courier New', monospace` for code/markdown surfaces.
- New text must pick one of the five ramp tokens — no new one-off `font-size` values.
- Rendered-markdown document headings in `styles.preview.css` are deliberately literal: content typography has its own h1 > h2 > h3 hierarchy the five-step UI ramp cannot carry.

## CSS Location & element scoping

- App styles go in `src/styles.css`. Component-owned overrides go in their own imported file following the established precedent: `src/styles.preview.css` (LiveOutputPanel) and `src/styles.modal.css` (the `Modal` component). `main.tsx` imports `./App` before `./styles.css`, so component-owned files land EARLIER in the bundle — never fight a `styles.css` class at equal-or-lower specificity from them.
- **There are no element-level `button` / `input` / `select` / `textarea` rules** (D5). A bare `<button>` keeps UA defaults. Button skins are `.btn-primary/secondary/danger` (+ the Settings button classes) with a shared font-family/cursor/:disabled base; form-field chrome is scoped to `.form-group :is(input, select, textarea)`. A new control outside those contexts declares its own skin (including `font-family: inherit` — the UA font is not the app font).
- **Modals are native `<dialog>` via `src/components/Modal.tsx`; their styles live in `src/styles.modal.css`, not `styles.css`.** Chromium gotcha encoded there and in the e2e suite: once a `cancel` event on a modal dialog has been `preventDefault()`ed, the NEXT Escape-dispatched `cancel` arrives `cancelable: false` and `preventDefault()` on it is a silent no-op ("dismiss-pending"). Guard Escape at **keydown** on the dialog element, not in the `cancel` event. The backdrop (`.modal-dialog::backdrop`, `--scrim` + blur) is platform-drawn; the dialog renders on the top layer above every `z-index` ("the dock").
- No inline styles except dynamic data (progress width, zoom transforms).

## Layout & breakpoints

- Flexbox for most layouts; grid only for complex 2D layouts; `gap` for spacing, no margin hacks.
- **ONE narrow-window breakpoint: `@media (max-width: 45rem)` (720px).** D4 set the window minimum to 720×480 — the minimum IS the small layout, so anything narrower never renders and the old 480px tier is gone. Keep it a single tier in every stylesheet.
- The 900px (`56.25rem`) split-view stacking breakpoint is separate on purpose: it flips a layout (side-by-side → stacked), it is not a "mobile" breakpoint. The 1200px (`75rem`) live-panel trim likewise stays.
- Media queries are written in `rem`, never px.

## Interactive states

```css
.foo-btn { transition: background-color var(--motion-fast) var(--ease-standard); }
.foo-btn:hover:not(:disabled) { background-color: /* token or color-mix tint */; }
/* focus: the global :focus-visible ring in styles.css covers everything —
   do not add per-component focus outlines */
.foo-btn:disabled { opacity: 0.5; cursor: not-allowed; }
```

`prefers-reduced-motion` (D1 philosophy): kill MOTION per rule (transforms, slides, spinners, pulses), keep colour-only transitions; live at the end of the owning file, no `!important`.

## Scrollbars

Custom scrollbars are themed globally at the top of `styles.css` (`--border`/`--overlay0` gradients, `--radius-sm` thumb); components do not re-theme them.

## Adding New Styles

1. Define the block class (`.component-name`), element classes (`.component-name__element` — two underscores), modifier classes (`.component-name--modifier` — two dashes). Component name matches the React component name (kebab-case).
2. Take every value from the token scales above — colour, size, radius, spacing, motion, elevation.
3. Include `:focus-visible` handling (the global ring usually suffices) and a `:disabled` state for interactive elements.
4. New dialogs: render through `Modal` (`src/components/Modal.tsx`) and style in `src/styles.modal.css` — never hand-roll an overlay div.

## Anti-Patterns

- Hardcoded hex colours outside `:root`; fresh `rgba()` instead of `color-mix()` over tokens
- `!important` overrides
- Inline styles for non-dynamic values
- Nested selectors deeper than 3 levels
- Margin-based spacing (use `gap` or padding)
- px units for responsive values (`rem`/`em` instead; media queries in rem)
- New font sizes off the ramp, corners off the radius scale, transitions off the motion tokens, or spacing off the 4px grid
- Element-level `button`/`input`/`select`/`textarea` styling — a global rule makes every future control inherit it; scope to the component class
- A second narrow-window breakpoint or a px-based media query
- Component `<style>` tags / CSS-in-JS (ConfigPanel used to inject one — keep it out)
