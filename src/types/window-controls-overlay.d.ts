// PLAN.md D8: Chromium's Window Controls Overlay (WCO) surface, declared
// minimally — TypeScript's DOM lib ships no types for it. Only what the app
// actually consumes: `visible` (is the OS drawing the caption buttons right
// now?) and the 'changing' event (fires when the overlay's rect or visibility
// changes — resize, maximize, theme-driven relayout). getBoundingClientRect()
// is declared because the platform spec pairs it with `visible`, but the app
// positions its title bar through the CSS env(titlebar-area-*) variables
// instead (src/styles.css), so it never calls this.
//
// A global-script declaration file (no import/export at top level): it
// augments Window for the whole renderer program — tsconfig.json includes
// src/. The CLI build (tsconfig.cli.json) uses an explicit file list and
// never pulls this in.

interface WindowControlsOverlay {
  /** True while the OS draws the caption buttons over the client area. */
  readonly visible: boolean;
  /** The caption-button strip's rect, in CSS pixels. */
  getBoundingClientRect(): DOMRect;
  addEventListener(type: 'changing', listener: () => void): void;
  removeEventListener(type: 'changing', listener: () => void): void;
}

interface Navigator {
  /** Undefined on hosts without the feature (macOS, headless Chromium,
   *  older builds) — the renderer reads absence as "draw the custom caption
   *  buttons" (src/App.tsx fallback cluster). */
  readonly windowControlsOverlay?: WindowControlsOverlay;
}