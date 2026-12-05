/**
 * Pure arithmetic behind the resizable main-panel split (PLAN.md D12).
 *
 * The live output panel sits to the RIGHT of the drag handle, so dragging
 * the handle left WIDENS the panel. Everything measurable (pointer deltas,
 * key nudges, localStorage round-trip) is decided here so the hook in
 * src/hooks/useResizablePanel.ts stays plumbing and vitest can pin the
 * clamps without a DOM.
 */

/** Frozen localStorage key for the remembered panel width (D12). One key. */
export const LIVE_PANEL_WIDTH_KEY = 'mmc.livePanelWidth';

/** The panel never shrinks below this — its header actions + progress row
 *  need the room (spec: "panel never below ~320px"). */
export const LIVE_PANEL_MIN_WIDTH = 320;

/** The main content never shrinks below this (spec: "content never below
 *  ~480px"); below that the caller is in stack mode (the 56.25rem CSS tier),
 *  where no width is applied at all. */
export const CONTENT_MIN_WIDTH = 480;

/** Width of the drag-handle column itself (matches .live-output-panel__resize
 *  in styles.css); reserved out of the available width when clamping. */
export const PANEL_HANDLE_WIDTH = 16;

/** 26.25rem — the width `.live-output-panel` carried in CSS before D12 made
 *  the split draggable; the Home-key reset and the first ever mount land on
 *  it. */
export const LIVE_PANEL_DEFAULT_WIDTH = 420;

/** One ArrowLeft/ArrowRight press (keyboard-accessible resize). */
export const PANEL_RESIZE_STEP = 16;

/** Widest the panel may be for a given split-container width: whatever is
 *  left after the content's and the handle's minimums. In a window too
 *  narrow to honour both minimums the panel minimum wins and the flexible
 *  content (min-width: 0) absorbs the squeeze — stack mode takes over just
 *  below 56.25rem anyway. */
export function maxPanelWidth(availableWidth: number): number {
  return Math.max(LIVE_PANEL_MIN_WIDTH, availableWidth - CONTENT_MIN_WIDTH - PANEL_HANDLE_WIDTH);
}

/** Clamp a preferred width into `[LIVE_PANEL_MIN_WIDTH, maxPanelWidth]`.
 *  NaN (a malformed store read) resolves to the default width, itself
 *  clamped. ±Infinity pass through the arithmetic instead — `Math.min`/
 *  `Math.max` collapse them onto the nearest bound, which is exactly the
 *  right answer for an unbounded drag delta. */
export function clampPanelWidth(preferred: number, availableWidth: number): number {
  if (Number.isNaN(preferred)) {
    return clampPanelWidth(LIVE_PANEL_DEFAULT_WIDTH, availableWidth);
  }
  return Math.min(Math.max(preferred, LIVE_PANEL_MIN_WIDTH), maxPanelWidth(availableWidth));
}

/** Keyboard nudge (the separator's Arrow-key contract): ArrowLeft widens the
 *  right-hand panel, ArrowRight narrows it, Home resets to the default. Any
 *  other key just re-clamps the current width. */
export function nudgePanelWidth(width: number, key: string, availableWidth: number): number {
  switch (key) {
    case 'ArrowLeft':
      return clampPanelWidth(width + PANEL_RESIZE_STEP, availableWidth);
    case 'ArrowRight':
      return clampPanelWidth(width - PANEL_RESIZE_STEP, availableWidth);
    case 'Home':
      return clampPanelWidth(LIVE_PANEL_DEFAULT_WIDTH, availableWidth);
    default:
      return clampPanelWidth(width, availableWidth);
  }
}

/** The storage surface read/write need — injectable so tests pass a fake. */
export interface WidthStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

/**
 * The remembered width, or null when there is nothing usable (no entry, a
 * non-number, a below-minimum leftover from an older layout, or a storage
 * that throws). Deliberately NOT clamped here: the stored width may come
 * from a wider window than today's — the caller clamps it against the live
 * container at use time.
 */
export function readStoredPanelWidth(storage: WidthStorage | null): number | null {
  if (!storage) return null;
  try {
    const raw = storage.getItem(LIVE_PANEL_WIDTH_KEY);
    if (raw === null) return null;
    const parsed = Number(raw);
    if (!Number.isFinite(parsed) || parsed < LIVE_PANEL_MIN_WIDTH) return null;
    return parsed;
  } catch {
    return null;
  }
}

/** Persist the width; a throwing/blocked storage (private mode) is a silent
 *  no-op — losing a remembered width is never worth an error toast. */
export function writeStoredPanelWidth(storage: WidthStorage | null, width: number): void {
  if (!storage) return;
  try {
    storage.setItem(LIVE_PANEL_WIDTH_KEY, String(width));
  } catch {
    // best-effort
  }
}
