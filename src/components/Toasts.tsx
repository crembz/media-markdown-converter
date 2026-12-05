// Toast region view (PLAN.md D10) — renders App's toast list; the state
// rules (order, cap, dismiss/expire mechanics) live in the pure
// src/utils/toasts.ts helpers, so this file owns no list logic of its own.
// The only effect here is each card's auto-dismiss timer: a timer is an
// external-system sync and the dismissal lands in its callback, so the
// component adds nothing to the set-state-in-effect lint floor.
import { useEffect } from 'react';
import { TOAST_AUTO_DISMISS_MS, type ToastEntry } from '../utils/toasts';
import '../styles.toasts.css';

interface ToastsProps {
  toasts: readonly ToastEntry[];
  /** Stable App callback (useCallback, [] deps) — the dismiss button. */
  onDismiss: (id: number) => void;
  /** Stable App callback — the auto-dismiss timer. Kept separate from
   *  onDismiss so the two lifetimes stay distinguishable in App, even
   *  though both resolve through the same pure helpers. */
  onExpire: (id: number) => void;
}

/** One card + its auto-dismiss timer. Keyed by toast id in the list, so a
 *  re-render never restarts the timer and an evicted card's timer is
 *  cleaned up on unmount. */
function ToastCard({
  toast,
  onDismiss,
  onExpire,
}: {
  toast: ToastEntry;
  onDismiss: (id: number) => void;
  onExpire: (id: number) => void;
}) {
  useEffect(() => {
    const timer = setTimeout(() => onExpire(toast.id), TOAST_AUTO_DISMISS_MS);
    return () => clearTimeout(timer);
  }, [toast.id, onExpire]);

  return (
    // The region carries role="status" (polite); only the error-toned card
    // escalates, with role="alert" — D10's split between run-level
    // completions and run-level errors.
    <div
      className={`toasts__card${toast.tone === 'alert' ? ' toasts__card--alert' : ''}`}
      role={toast.tone === 'alert' ? 'alert' : undefined}
    >
      <span className="toasts__text">{toast.text}</span>
      <button
        type="button"
        className="toasts__dismiss"
        aria-label="Dismiss notification"
        onClick={() => onDismiss(toast.id)}
      >
        ×
      </button>
    </div>
  );
}

/**
 * The fixed toast stack: newest on top (the push order utils/toasts.ts
 * guarantees), at most MAX_VISIBLE_TOASTS cards. The region itself is
 * always mounted — an aria-live region that exists BEFORE its content
 * changes is the pattern screen readers announce reliably — and stays
 * click-through while empty (pointer-events live in styles.toasts.css).
 */
export default function Toasts({ toasts, onDismiss, onExpire }: ToastsProps) {
  return (
    <div className="toasts" role="status" aria-live="polite">
      {toasts.map((toast) => (
        <ToastCard key={toast.id} toast={toast} onDismiss={onDismiss} onExpire={onExpire} />
      ))}
    </div>
  );
}