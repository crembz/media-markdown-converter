// Full-window "Drop to add" affordance (PLAN.md D13). Rendered by App while
// hooks/useWindowDrop reports a FILE drag over the window — never for a text
// drag, never while a modal dialog owns the screen (both decided by the pure
// utils/windowDrop.shouldShowDropOverlay).
//
// Two invariants the CSS encodes and this file must keep honouring:
//  - the layer is pointer-events: none, so a drop lands on whatever is
//    underneath it — including the uploader's own dropzone, which keeps owning
//    its drops. The overlay is a signal, never a target.
//  - it is decorative. Screen readers get the outcome (the batch list's count
//    and rows change) instead of a live-region shout on every drag enter.

import '../styles.dropoverlay.css';

interface DropOverlayProps {
  /** A run is in flight — dropped files queue behind it instead of converting. */
  isRunning?: boolean;
}

export default function DropOverlay({ isRunning = false }: DropOverlayProps) {
  return (
    <div className="drop-overlay" aria-hidden="true">
      <div className="drop-overlay__card">
        <svg
          className="drop-overlay__icon"
          xmlns="http://www.w3.org/2000/svg"
          width="40"
          height="40"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.5"
          strokeLinecap="round"
          strokeLinejoin="round"
        >
          <path d="M12 3v11" />
          <path d="m7.5 10 4.5 4 4.5-4" />
          <path d="M4 16v3a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-3" />
        </svg>
        <p className="drop-overlay__title">Drop to add</p>
        <p className="drop-overlay__hint">
          {isRunning
            ? 'Queues behind the current run'
            : 'Images, PDFs and recordings join the batch'}
        </p>
      </div>
    </div>
  );
}
