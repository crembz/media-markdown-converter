// The command bar (PLAN.md D11, decision point 4): a strip above the content
// area carrying the file count on the left and the PRIMARY action on the right
// — the role Convert held in the status bar until D11 moved it next to the
// work it drives. During a run, Abort takes Convert's exact slot; after a run
// with failures, "Retry N failed" sits beside Convert. The status bar keeps no
// run-level actions anymore (only its status text, pills, and the contextual
// Stop-watching / Open-folder controls).
//
// Convert is aria-disabled + click-guarded rather than `disabled` (D11): a
// truly disabled button is not focusable, so its reason — rendered as the
// visible line on the bar's left and referenced by aria-describedby — would
// be unreachable by screen readers. The guard rejects the clicks a focused
// aria-disabled button still dispatches.
import React, { memo } from 'react';
import { formatShortcut, isDarwin } from '../utils/platformGlyphs';

interface CommandBarProps {
  /** Files this run would convert: valid batch rows, or 1 for a single-file
   *  preview. 0 renders "No files loaded". */
  fileCount: number;
  /** True while any run is in flight — Convert steps out and Abort takes its
   *  slot (App's isProcessing || batchStatus === 'processing'). */
  isRunning: boolean;
  onConvert: () => void;
  onAbort: () => void;
  /** Non-null while Convert is unavailable: the one-line reason why. It is
   *  both the visible explanation and the aria-describedby description of
   *  the aria-disabled button. Null means the button is fully enabled. */
  convertBlocked: string | null;
  /** Show "Retry N failed" (App: a finished run with failed entries). */
  showRetry: boolean;
  retryCount: number;
  onRetryFailed: () => void;
}

/** The reason line's fixed id — the bar renders exactly one, and only the
 *  Convert button references it. */
const CONVERT_REASON_ID = 'command-bar-convert-reason';

function fileCountLabel(count: number): string {
  if (count === 0) return 'No files loaded';
  return count === 1 ? '1 file loaded' : `${count} files loaded`;
}

function CommandBar({
  fileCount,
  isRunning,
  onConvert,
  onAbort,
  convertBlocked,
  showRetry,
  retryCount,
  onRetryFailed,
}: CommandBarProps): React.ReactElement {
  // D6 carry-over: the Convert tooltip names its global shortcut with the
  // platform's glyph (⌘Enter on macOS, Ctrl+Enter elsewhere), exactly as the
  // status-bar button did. Platform never changes at runtime.
  const isMac = isDarwin(window.electronAPI?.platform);
  const blocked = convertBlocked !== null;

  return (
    <div className="command-bar">
      <div className="command-bar__meta">
        <span className="command-bar__count">{fileCountLabel(fileCount)}</span>
        {convertBlocked && (
          <span className="command-bar__reason" id={CONVERT_REASON_ID}>
            {convertBlocked}
          </span>
        )}
      </div>
      <div className="command-bar__actions">
        {showRetry && (
          <button type="button" className="btn-secondary" onClick={onRetryFailed}>
            Retry {retryCount} failed
          </button>
        )}
        {isRunning ? (
          <button type="button" className="btn-danger" onClick={onAbort}>
            Abort
          </button>
        ) : (
          <button
            type="button"
            className="btn-primary"
            aria-disabled={blocked || undefined}
            aria-describedby={blocked ? CONVERT_REASON_ID : undefined}
            title={blocked ? (convertBlocked ?? undefined) : `Convert (${formatShortcut(isMac, 'Enter')})`}
            onClick={() => {
              // aria-disabled buttons still take clicks — reject them here.
              if (!blocked) onConvert();
            }}
          >
            Convert
          </button>
        )}
      </div>
    </div>
  );
}

export default memo(CommandBar);
