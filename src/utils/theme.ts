// Single source of truth for colours the MAIN process needs before (or
// without) the renderer's CSS being loaded. Dependency-free on purpose:
// electron/main.ts imports this as a value, so anything added here ends up in
// the main-process bundle — same rule as fileKind.ts / pathGuards.ts.
//
// The hex values must mirror the :root tokens in src/styles.css. theme.test.ts
// parses the stylesheet and fails if they drift apart — for BOTH schemes now
// (PLAN.md D7): every colour token there is a light-dark(light, dark) pair
// whose dark value is the pre-D7 Catppuccin Mocha palette, byte-identical.

/**
 * The user's UI-scheme choice (`AppConfig.appearance`, PLAN.md D7). Absent
 * from config.json means 'system'; ConfigPanel persists that choice as
 * ABSENT (see appearanceToPatch), so 'system' never sits on disk.
 */
export type Appearance = 'system' | 'light' | 'dark';

/** The scheme a paint actually resolves to. */
export type Scheme = 'light' | 'dark';

/**
 * Base app surface (`--bg` in src/styles.css) per scheme. Used as the
 * BrowserWindow `backgroundColor`: Electron's default is #FFFFFF, which
 * flashes at launch behind whichever scheme the app opens in. The dark value
 * is the Mocha base; the light value the Latte base.
 */
export const APP_BACKGROUND = '#1e1e2e'; // Mocha base — dark scheme
export const APP_BACKGROUND_LIGHT = '#eff1f5'; // Latte base — light scheme

/** The window-background hex for a resolved scheme (see APP_BACKGROUND). */
export function backgroundForScheme(scheme: Scheme): string {
  return scheme === 'light' ? APP_BACKGROUND_LIGHT : APP_BACKGROUND;
}

// Title bar overlay colours (PLAN.md D8). Windows/Linux let the OS draw the
// caption buttons (titleBarStyle 'hidden' + titleBarOverlay); their backdrop
// and glyph colours must mirror the app's own title bar — the --chrome and
// --text tokens in src/styles.css — so the buttons read as part of it. Same
// leaf-module rules as APP_BACKGROUND: electron/main.ts imports these as
// values, and theme.test.ts pins the stylesheet's light-dark() pairs so the
// two can never drift apart.
/** Overlay backdrop — `--chrome` dark (Mocha mantle). */
export const TITLEBAR_COLOR = '#181825';
/** Overlay backdrop — `--chrome` light (Latte mantle). */
export const TITLEBAR_COLOR_LIGHT = '#e6e9ef';
/** Overlay caption glyphs — `--text` dark. */
export const TITLEBAR_SYMBOL_COLOR = '#cdd6f4';
/** Overlay caption glyphs — `--text` light. */
export const TITLEBAR_SYMBOL_COLOR_LIGHT = '#4c4f69';

/** Caption-button strip height in px — matches the custom cluster's 36 px buttons. */
export const TITLEBAR_HEIGHT = 36;

/**
 * The full `titleBarOverlay` option set for a resolved scheme — one home for
 * the BrowserWindow constructor AND the setTitleBarOverlay() re-apply, which
 * every theme signal must run because the overlay colours do not follow
 * nativeTheme on Windows (electron/electron#45958).
 */
export function titleBarOverlayForScheme(
  scheme: Scheme,
): { color: string; symbolColor: string; height: number } {
  return scheme === 'light'
    ? { color: TITLEBAR_COLOR_LIGHT, symbolColor: TITLEBAR_SYMBOL_COLOR_LIGHT, height: TITLEBAR_HEIGHT }
    : { color: TITLEBAR_COLOR, symbolColor: TITLEBAR_SYMBOL_COLOR, height: TITLEBAR_HEIGHT };
}

/**
 * The pure resolver — the single home of "what does the UI look like":
 * an explicit 'light'/'dark' wins outright; 'system' (and an absent config
 * field, normalised by callers to undefined) follows the system signal.
 * `systemDark` is the caller's prefers-color-scheme reading — matchMedia in
 * the renderer, nativeTheme.shouldUseDarkColors in main.
 */
export function resolveScheme(appearance: Appearance | undefined, systemDark: boolean): Scheme {
  if (appearance === 'light') return 'light';
  if (appearance === 'dark') return 'dark';
  return systemDark ? 'dark' : 'light';
}

/**
 * ConfigPanel's save-payload rule: 'system' IS the absent default (types.ts
 * contract — absent means today's behaviour), so it is OMITTED rather than
 * persisted; only an explicit choice reaches config.json. Unit-pinned in
 * theme.test.ts.
 */
export function appearanceToPatch(appearance: Appearance): { appearance?: 'light' | 'dark' } {
  return appearance === 'system' ? {} : { appearance };
}