/**
 * D6 — platform-aware shortcut copy (PLAN.md D6).
 *
 * The single home of the ⌘-vs-Ctrl decision for UI copy. The renderer's
 * only platform signal is `window.electronAPI.platform` (NodeJS.Platform
 * from preload); everything that shows a shortcut — the dropzone's paste
 * hint, the Convert button's tooltip — routes through these helpers so the
 * two can never disagree about which key the user actually has.
 *
 * Dependency-free leaf module (no window, no electron imports) — the
 * caller passes the platform string in, so vitest covers it without
 * Electron. Same shape as src/utils/theme.ts.
 */

/** True on macOS, where the command chord is ⌘ instead of Ctrl. Tolerates
 *  the undefined the renderer sees outside Electron. */
export function isDarwin(platform: string | undefined | null): boolean {
  return platform === 'darwin';
}

/**
 * Renders one shortcut label for the platform: '⌘Enter' on macOS,
 * 'Ctrl+Enter' elsewhere. `chord` is the bare key — 'Enter', ',', 'O',
 * 'V' — never a pre-composed string with the modifier baked in.
 */
export function formatShortcut(isMac: boolean, chord: string): string {
  return isMac ? `⌘${chord}` : `Ctrl+${chord}`;
}