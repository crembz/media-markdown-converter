---
name: component-scaffold
description: Use when creating a new React component under src/components/. Triggers on "add component", "new component", "create component", or "scaffold component". Follows project conventions for props, exports, dark theme, and accessibility.
---

# Component Scaffold Skill

Use this skill whenever a new React component needs to be created under `src/components/`.

## Checklist

Every component must satisfy all items below:

### Structure
1. File: `src/components/<PascalName>.tsx`
2. Props interface at top, named `<ComponentName>Props`
3. `export default function <ComponentName>(props)` — default export, named function
4. No barrel exports, no named exports besides the component

### TypeScript
5. Strict mode — zero `any` types
6. All props typed; use `| null` or `| undefined` explicitly
7. Event handlers typed with React event types (`React.ChangeEvent<HTMLInputElement>`, etc.)

### React Patterns
8. Functional component only — no class components
9. `useState` for local state, `useRef` for DOM refs, `useEffect` for side effects
10. `useMemo`/`useCallback` only when needed for performance or deps
11. Clean up effects in teardown functions

### Styling
12. BEM-like class names: `component-name__element--modifier`
13. Use CSS custom properties from `:root` — every colour is a dual-scheme `light-dark()` token (see `dark-theme` skill); never hardcoded hex, never inline colours
14. CSS goes in a component-owned `src/styles.<name>.css` imported BY THE COMPONENT (the `styles.modal.css` precedent) unless it is genuinely global
15. No inline styles except for dynamic values (transforms, computed dimensions)
16. Every interactive element needs `:focus-visible` (the global ring usually covers it) and a `:disabled` state
17. Icons are line-icon inline SVGs — viewBox 24, stroke 1.5, `currentColor`, round caps (the `StatusBadgeIcon`/`FileTypeIcon` idiom); no status text-glyphs (✓ ✗ ●)

### Accessibility
18. Semantic HTML elements (`<button>`, `<label>`, `<nav>`)
19. `aria-*` attributes where needed; status surfaces get `role="status"`, errors `role="alert"`
20. Keyboard navigable; NO global keydown listeners — global chords live in the pure `src/utils/hotkeys.ts` arbiter, extend that instead
21. New dialogs render through `Modal` (`<dialog>`), never a hand-rolled overlay
22. No color-only state indicators
23. The e2e smoke spec runs axe-core — keep new UI scan-clean (no serious violations) or justify a narrow exclusion

### States
24. Handle empty state (placeholder text, icon)
25. Handle loading state (spinner, disabled buttons)
26. Handle error state (error message, retry option)

## After Creating

1. Import and use in `App.tsx` (or parent component)
2. Verify — all of: `npx tsc --noEmit` · `npm test` (add a vitest file for any pure helper you extracted; the pass count only grows) · `npm run lint` (0 errors; the floor is exactly ONE `set-state-in-effect` warning, in ConfigPanel) · `npx vite build` · visual states via `npm run ui:shots`
3. If it holds state that must survive dialog tab-switches, read the ConfigPanel no-unmount invariant in AGENTS.md first
