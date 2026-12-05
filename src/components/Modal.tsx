// Native <dialog> modal (PLAN.md D3) — the single primitive behind Settings
// and the conflict dialog. showModal() does the heavy lifting the old
// hand-rolled overlays got wrong: focus moves into the dialog, the rest of
// the document goes inert (Tab cannot reach the window controls behind it,
// clicks cannot land there), Esc runs the cancel step, and a NATIVE close
// hands focus back to the element focused before showModal() — a close the
// unmount teardown performs does NOT (the manual restore in the mount
// effect exists for exactly that gap). There is
// deliberately NO click-outside handler: the backdrop is not a dismiss
// affordance, because closing Settings that way used to discard edits
// nobody had agreed to lose. A dialog whose close can be VETOED must guard
// Escape at keydown (onEscapeKeyDown), not at `cancel` — Chromium's
// dismiss-pending makes the second cancel event non-cancelable; see the
// prop docs.
//
// Styles live in src/styles.modal.css (imported below), the styles.preview.css
// precedent for component-owned CSS — this lane's rules must not collide
// with D5's sweep of styles.css.
import { useEffect, useRef } from 'react';
import type { ReactNode } from 'react';
import '../styles.modal.css';

type ModalProps = {
  /**
   * id of the visible heading rendered inside the modal. Wired as
   * aria-labelledby so assistive tech names the dialog exactly what the
   * user sees.
   */
  labelledBy: string;
  /**
   * Fired by the native `close` event. Closes the Modal itself performs
   * (the unmount teardown) are NOT relayed — the parent is already tearing
   * the dialog down, and its close handler carries dismissal side effects
   * (the conflict dialog, for instance, clears the run refs and drains
   * queued watch runs). So this fires on closes initiated from inside:
   * Esc, or a child that let the native close run.
   */
  onClose: () => void;
  /**
   * Fired by the `cancel` event (the platform's cancel step). BACKSTOP
   * path — the keyboard's primary path is `onEscapeKeyDown`, because
   * Chromium's dismiss-pending behaviour makes a `cancel` event fire
   * NON-cancelable once an earlier cancel was prevented (the Esc after a
   * held Esc closes no matter what preventDefault says). This event still
   * covers non-keyboard cancel sources (AT-driven cancels). Call
   * `event.preventDefault()` to keep the dialog open when it is
   * cancelable; a non-cancelable cancel cannot be held here — suppress the
   * dismissal at keydown instead.
   */
  onCancel?: (event: Event) => void;
  /**
   * Escape keydown while the dialog is open (the listener lives on the
   * dialog element; focus is inside a modal dialog, so the event always
   * bubbles through it). THE primary keyboard path: `event.preventDefault()`
   * here suppresses the native cancel step before any `cancel` event is
   * dispatched, so the dismiss-pending counter never arms and every
   * guarded Escape stays guardable.
   */
  onEscapeKeyDown?: (event: KeyboardEvent) => void;
  /** Extra classes for size/role modifiers, e.g. `modal-dialog--settings`. */
  className?: string;
  children: ReactNode;
};

export default function Modal({ labelledBy, onClose, onCancel, onEscapeKeyDown, className, children }: ModalProps) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  // Marks the close() the unmount teardown performs, so its close event is
  // not mistaken for an in-dialog dismissal.
  const selfCloseRef = useRef(false);

  // Mount → showModal(): focus moves into the dialog and the browser
  // remembers the current activeElement so a native close (Esc) restores it.
  // Two measured gaps that raw native behavior leaves, both patched here:
  //  - React's `autoFocus` fires while the <dialog> is still closed
  //    (display:none — focus() is a no-op) and the attribute is consumed, so
  //    the intended initial target silently loses to the first focusable.
  //    Children mark it with data-initial-focus instead; we focus it AFTER
  //    showModal(). With no marker, native first-focusable behavior stands.
  //  - Teardown → close(): cleanup runs while the node is still in the DOM,
  //    but the native focus restore it queues lands after the node is gone,
  //    so parents that unmount instead of letting the dialog close natively
  //    (Settings Save, Cancel→Discard, every conflict strategy button) would
  //    leave focus on <body>. Hence: capture the opener BEFORE showModal()
  //    and restore it manually in cleanup — only when nothing else already
  //    holds focus, so a native Esc close (which restored the opener itself
  //    before cleanup runs) stays untouched.
  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    const opener = document.activeElement as HTMLElement | null;
    // NO selfCloseRef reset here on purpose. dev (React.StrictMode) runs this
    // effect twice; the teardown in between queues a `close` event that lands
    // AFTER the re-run. A mount-time reset cleared the "our own close()" flag
    // before that event arrived, the handler relayed it as a user dismissal,
    // and the parent unmounted the dialog milliseconds after opening it —
    // Settings appeared not to open at all in dev while prod (single invoke)
    // worked. The flag is cleared only by the consumer in handleClose.
    if (!dialog.open) dialog.showModal();
    dialog.querySelector<HTMLElement>('[data-initial-focus]')?.focus();
    return () => {
      if (dialog.open) {
        selfCloseRef.current = true;
        dialog.close();
      }
      if (opener && document.contains(opener) && opener !== document.activeElement) {
        opener.focus();
      }
    };
  }, []);

  // Native listeners rather than React's onCancel/onClose: dialog's
  // cancel/close events are non-bubbling, and a direct listener gets the
  // real cancelable Event `preventDefault()` has to act on. Re-attached
  // when the callbacks change identity — cheap and keeps exhaustive-deps
  // honest about the latest props.
  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    const handleClose = () => {
      if (selfCloseRef.current) {
        selfCloseRef.current = false;
        return;
      }
      onClose();
    };
    const handleCancel = (event: Event) => {
      if (onCancel) onCancel(event);
    };
    dialog.addEventListener('close', handleClose);
    dialog.addEventListener('cancel', handleCancel);
    return () => {
      dialog.removeEventListener('close', handleClose);
      dialog.removeEventListener('cancel', handleCancel);
    };
  }, [onClose, onCancel]);

  // Escape at keydown — the PRIMARY keyboard path (see onEscapeKeyDown).
  // Bubble phase on the dialog element: a modal dialog traps focus, so
  // every Escape pressed anywhere in the app is dispatched to a node
  // inside this dialog and bubbles through the dialog itself. Preventing
  // the default here stops the cancel step before a `cancel` event ever
  // exists, which is the only guard that survives Chromium's
  // dismiss-pending behaviour (a second Esc after a prevented cancel
  // arrives with cancelable=false and can no longer be held at the
  // cancel event).
  useEffect(() => {
    if (!onEscapeKeyDown) return;
    const dialog = dialogRef.current;
    if (!dialog) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onEscapeKeyDown(event);
    };
    dialog.addEventListener('keydown', handleKeyDown);
    return () => dialog.removeEventListener('keydown', handleKeyDown);
  }, [onEscapeKeyDown]);

  return (
    <dialog
      ref={dialogRef}
      className={className ? `modal-dialog ${className}` : 'modal-dialog'}
      aria-labelledby={labelledBy}
    >
      {children}
    </dialog>
  );
}
