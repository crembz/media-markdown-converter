/**
 * Toast-region state (PLAN.md D10) — the pure, reducer-style helpers behind
 * the run-level feedback toasts. App owns the list in state and calls these;
 * the Toasts component (src/components/Toasts.tsx) is a pure view, and every
 * rule below is unit-tested (toasts.test.ts). No React, no DOM, no IPC.
 */

export type ToastTone = 'status' | 'alert';

export interface ToastEntry {
  /** Monotonic id supplied by App — React key and auto-dismiss timer target. */
  id: number;
  /** 'status' = run-level completion (announced politely by the container's
   *  role="status"); 'alert' = run-level error (the card escalates with its
   *  own role="alert"). */
  tone: ToastTone;
  text: string;
}

/**
 * How many toasts may be visible at once. Pushing past the cap drops the
 * OLDEST entry (the tail of the stack) — the newest completion always stays
 * on screen.
 */
export const MAX_VISIBLE_TOASTS = 4;

/**
 * Auto-dismiss delay in milliseconds. Mirrors the `--toast-lifetime` token
 * in src/styles.toasts.css: the JS copy exists because a CSS custom property
 * is not a usable timer value without a computed-style round-trip, and this
 * module must stay DOM-free for vitest. Change BOTH together.
 */
export const TOAST_AUTO_DISMISS_MS = 6000;

/**
 * Newest on top: prepends `entry` and caps the list at `max`, dropping the
 * oldest entries past it. Returns a new array; the input is never mutated.
 */
export function pushToast(
  toasts: readonly ToastEntry[],
  entry: ToastEntry,
  max: number = MAX_VISIBLE_TOASTS,
): ToastEntry[] {
  return [entry, ...toasts].slice(0, max);
}

/**
 * Removes one entry (the card's dismiss button fired). Returns the SAME
 * array reference when the id is unknown, so the setState in App bails
 * instead of re-rendering. (Mutable parameter to match: the identity bail
 * above has to hand the caller's own array back.)
 */
export function dismissToast(toasts: ToastEntry[], id: number): ToastEntry[] {
  const next = toasts.filter((toast) => toast.id !== id);
  return next.length === toasts.length ? toasts : next;
}

/**
 * The auto-dismiss timer for `id` fired. Identical mechanics to dismiss,
 * separate name because the callers have different lifetimes: a timer that
 * lands after a manual dismiss — or after the max-cap evicted the entry —
 * must be a no-op, which the same-reference bail above already guarantees.
 */
export function expireToast(toasts: ToastEntry[], id: number): ToastEntry[] {
  return dismissToast(toasts, id);
}