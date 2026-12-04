// Single source of truth for colours the MAIN process needs before (or
// without) the renderer's CSS being loaded. Dependency-free on purpose:
// electron/main.ts imports this as a value, so anything added here ends up in
// the main-process bundle — same rule as fileKind.ts / pathGuards.ts.
//
// The hex values must mirror the :root tokens in src/styles.css. theme.test.ts
// parses the stylesheet and fails if they drift apart.

/**
 * Base app surface (`--bg` in src/styles.css). Used as the BrowserWindow
 * `backgroundColor`: Electron's default is #FFFFFF, which flashes white at
 * launch behind this dark app.
 */
export const APP_BACKGROUND = '#1e1e2e';
