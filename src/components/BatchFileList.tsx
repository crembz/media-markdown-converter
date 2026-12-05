import { memo, useEffect, useRef } from 'react';
import type { BatchFile } from '../types';
import type { JobOutcome } from '../utils/outcomes';
import { progressPercent } from '../utils/runSummary';
import FileTypeIcon from './FileTypeIcon';
import StatusBadgeIcon from './StatusBadgeIcon';
import type { StatusBadgeStatus } from './StatusBadgeIcon';

/** The focused running job's unit progress (pages of a document, chunks of a
 *  long recording). Anything else that is running renders the indeterminate
 *  line: App's single progress slot belongs to the focused job alone. */
export interface RunningRowProgress {
  index: number;
  current: number;
  total: number;
}

interface BatchFileListProps {
  files: Array<BatchFile | null>;
  currentIndex: number;
  showClear: boolean;
  /** Per-file conversion results, index-aligned with `files` (R2). May be
   *  empty (no run yet); entries keep identity until a mark changes them,
   *  so the memo below stays effective during a run. */
  outcomes: JobOutcome[];
  /** D12: the row whose output the live panel is currently showing (a row
   *  click opens it, clicking it again collapses). Null = the panel shows the
   *  run itself. */
  viewedIndex: number | null;
  /** D13: "Add files" — opens App's browse dialog. Queues into the batch;
   *  a drop anywhere in the window does the same thing through the same merge. */
  onAddFiles: () => void;
  /** D13: remove one row. The SAME callback the D6 Delete key calls (App's
   *  handleRemoveRow), so the two controls cannot drift. */
  onRemove: (index: number) => void;
  /** False while a run is in flight: removing a row would shift the indices
   *  the running jobs mark their outcomes under (the Delete gate's rule). */
  canRemove: boolean;
  /** D13: progress for the focused running row, or null. */
  progress: RunningRowProgress | null;
  onSelect: (index: number) => void;
  onClear: () => void;
}

const TYPE_LABELS: Record<BatchFile['fileType'], string> = {
  pdf: 'PDF',
  audio: 'Audio',
  image: 'Image',
};

// Row state class and badge per outcome status. Pending rows stay plain;
// invalid (null) entries never become jobs and so never leave pending.
// D17: the terminal statuses read from the BADGES icon's colour alone — the
// row classes stay applied as state hooks, and only --running still carries
// a border (the in-flight affordance).
const STATUS_CLASS: Record<JobOutcome['status'], string | null> = {
  pending: null,
  running: 'batch-file--running',
  converted: 'batch-file--converted',
  skipped: 'batch-file--skipped',
  failed: 'batch-file--failed',
};

// D17: the standardised line-icon set (StatusBadgeIcon) replaces the old
// text glyphs (● ✓ ⏭ ✗). Every title string stays byte-identical — it is
// both the tooltip and the badge span's aria-label. Colour comes from the
// batch-file__badge--${status} class; the icon draws with currentColor.
const BADGES: Record<StatusBadgeStatus, { glyph: React.ReactNode; title: string }> = {
  running: { glyph: <StatusBadgeIcon status="running" />, title: 'Converting…' },
  converted: { glyph: <StatusBadgeIcon status="converted" />, title: 'Converted' },
  skipped: { glyph: <StatusBadgeIcon status="skipped" />, title: 'Skipped — output file already existed' },
  failed: { glyph: <StatusBadgeIcon status="failed" />, title: 'Failed' },
};

function badgeTitle(outcome: JobOutcome, fallback: string): string {
  if (outcome.status === 'failed') return outcome.error ?? fallback;
  if (outcome.status === 'converted' && outcome.partial) {
    return 'Converted (partial output — the run was interrupted)';
  }
  return fallback;
}

// Extracted from App.tsx, where this markup appeared twice — once in the
// converting split view and once in the idle view — and had to be edited in
// lockstep. Memoized because App re-renders on every streamed output update.
//
// Rows are real <button type="button">s (PLAN.md D2): focusable, announced as
// buttons, Enter/Space activates natively, and ArrowUp/ArrowDown move the
// selection (and focus) to the neighbouring row. The CSS for .batch-file
// undoes the global button chrome so the rows look identical to the old divs.
//
// D12: a converted row (one with a written .md) additionally opens its output
// in the live panel — App decides that on onSelect; here it is a subtle
// hover/selected treatment only (token colours). D17 retired the converted
// green border (the badge icon's colour now carries the terminal status), so
// this accent hover is the only accent signal on a terminal row besides the
// focused row's border — the affordance and the outcome no longer double-
// signal.
//
// D13 (queue management): each row is wrapped in a `.batch-row` flex line that
// holds the row button PLUS its remove control. The × is a SIBLING of the
// button, never a child — a <button> inside a <button> is invalid HTML — which
// also keeps it outside the `.batch-file` selector App's Delete gate matches,
// so the × owns its own Delete keypress (below) and the global chord never
// double-fires.
function BatchFileList({ files, currentIndex, showClear, outcomes, viewedIndex, onAddFiles, onRemove, canRemove, progress, onSelect, onClear }: BatchFileListProps) {
  const validCount = files.reduce((n, file) => (file ? n + 1 : n), 0);
  const listRef = useRef<HTMLDivElement>(null);
  // Row index to re-focus once the removal has been committed (see the effect
  // below). A ref, not state: nothing about rendering depends on it.
  const refocusRowRef = useRef<number | null>(null);

  // D13: the × lives and dies with its row, so a click would drop focus on
  // <body>. After the commit that removed the row, hand focus to the row that
  // took its place (or the last one, when the tail row went away). DOM only —
  // no state, so nothing re-renders and the set-state-in-effect floor is
  // untouched. No dependency array: the pending index is set by an event
  // handler, and the effect has to look at it after whichever commit follows.
  useEffect(() => {
    const pending = refocusRowRef.current;
    if (pending === null) return;
    refocusRowRef.current = null;
    const rows = listRef.current?.querySelectorAll<HTMLButtonElement>('.batch-file');
    if (!rows || rows.length === 0) return;
    rows[Math.min(pending, rows.length - 1)]?.focus();
  });

  // Index-based so focus and selection always land on the row that matches
  // the `files` index — every entry renders a row (invalid ones too), so the
  // DOM order here is exactly the files order.
  const handleRowKeyDown = (event: React.KeyboardEvent<HTMLButtonElement>, index: number) => {
    if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
    event.preventDefault();
    const next = index + (event.key === 'ArrowDown' ? 1 : -1);
    if (next < 0 || next >= files.length) return;
    const button = listRef.current?.querySelectorAll<HTMLButtonElement>('.batch-file')[next];
    if (!button) return;
    button.focus();
    // Same handler a click runs; a no-op in App for invalid (null) entries.
    onSelect(next);
  };

  // A focused × answers Delete/Backspace the same way Enter/Space does. The
  // event is claimed here (preventDefault + stopPropagation) so App's window
  // chord, which matches `.batch-file`, cannot also fire on it.
  const handleRemoveKeyDown = (event: React.KeyboardEvent<HTMLButtonElement>, index: number) => {
    if (event.key !== 'Delete' && event.key !== 'Backspace') return;
    event.preventDefault();
    event.stopPropagation();
    refocusRowRef.current = index;
    onRemove(index);
  };

  return (
    <div className="batch-view">
      <div className="batch-view__header">
        <span className="batch-view__count">{validCount} files loaded</span>
        <div className="batch-view__actions">
          {/* D13: the queue is editable while it fills — "Add files" works
              exactly like a window drop (App's one ingestion path), including
              during a run, where new rows simply queue behind it. */}
          <button className="btn-secondary" onClick={onAddFiles}>
            Add files
          </button>
          {showClear && (
            <button className="btn-secondary" onClick={onClear}>
              Clear
            </button>
          )}
        </div>
      </div>
      <div className="batch-view__content" ref={listRef}>
        {files.map((file, index) => {
          const outcome = file ? outcomes[index] : undefined;
          const badge = outcome && outcome.status !== 'pending' ? BADGES[outcome.status] : undefined;
          const statusClass = outcome ? STATUS_CLASS[outcome.status] : null;
          const errorText = outcome?.status === 'failed' ? outcome.error : undefined;
          // A row whose .md was written is "openable" (finalText may be
          // capped — the row still opens the panel with Show-in-folder).
          const viewable = outcome?.status === 'converted' && !!outcome.outputPath;
          const viewing = viewable && viewedIndex === index;
          const running = outcome?.status === 'running';
          // Determinate only for the focused job with a real multi-unit total;
          // every other running row gets the shimmer (progressPercent 0 =
          // "nothing determinate is known", which is what App tracks for
          // background jobs and what a single-page document reports).
          const percent = running && progress && progress.index === index
            ? progressPercent(progress.current, progress.total)
            : 0;
          const name = file?.filename ?? 'Failed to load';
          return (
            <div className="batch-row" key={file ? `${file.filePath}:${index}` : `invalid:${index}`}>
              <button
                type="button"
                className={`batch-file ${file ? 'batch-file--valid' : 'batch-file--error'} ${currentIndex === index ? 'batch-file--current' : ''} ${statusClass ?? ''} ${viewable ? 'batch-file--viewable' : ''} ${viewing ? 'batch-file--viewing' : ''}`}
                onClick={() => onSelect(index)}
                onKeyDown={(event) => handleRowKeyDown(event, index)}
                aria-current={currentIndex === index ? 'true' : undefined}
                // Toggle semantics for the output view: pressing a viewed row
                // collapses it again (App), so the AT state says which is which.
                aria-pressed={viewing ? true : undefined}
                aria-disabled={file ? undefined : 'true'}
              >
                {/* Decorative — .batch-file__type carries the same word for AT. */}
                {file && <FileTypeIcon type={file.fileType} />}
                {/* role="img" + aria-label carry the badge's accessible name —
                    same strings as its tooltip. The D17 icon inside is
                    aria-hidden, so AT reads the label and never a glyph
                    description (the pre-D17 text glyphs were read verbatim:
                    "heavy check mark" / "black circle"). */}
                {badge && outcome && (
                  <span
                    className={`batch-file__badge batch-file__badge--${outcome.status}`}
                    title={badgeTitle(outcome, badge.title)}
                    role="img"
                    aria-label={badgeTitle(outcome, badge.title)}
                  >
                    {badge.glyph}
                  </span>
                )}
                <span className="batch-file__name">{name}</span>
                <span className="batch-file__pages">{file ? TYPE_LABELS[file.fileType] : 'Failed'}</span>
                {/* Failed rows carry their reason as visible text (PLAN.md D2) —
                    width:100% + the row's flex-wrap puts it on a second line. */}
                {errorText && <span className="batch-file__error">{errorText}</span>}
                {running && (
                  percent > 0 ? (
                    <span
                      className="batch-file__progress"
                      role="progressbar"
                      aria-valuemin={0}
                      aria-valuemax={100}
                      aria-valuenow={percent}
                      aria-label={`Page ${progress?.current} of ${progress?.total}`}
                    >
                      <span className="batch-file__progress-fill" style={{ width: `${percent}%` }} />
                    </span>
                  ) : (
                    // Indeterminate: the row says "working" and nothing more —
                    // no per-job counter exists to promise a fraction with
                    // (App's progress slot belongs to the focused job only).
                    <span className="batch-file__progress batch-file__progress--indeterminate" aria-hidden="true">
                      <span className="batch-file__progress-fill" />
                    </span>
                  )
                )}
              </button>
              {canRemove && (
                <button
                  type="button"
                  className="batch-row__remove"
                  // Named per row: a run of anonymous "Remove" buttons in a
                  // tab sweep says nothing about which file goes away.
                  aria-label={`Remove ${name}`}
                  title={`Remove ${name}`}
                  onClick={() => {
                    refocusRowRef.current = index;
                    onRemove(index);
                  }}
                  onKeyDown={(event) => handleRemoveKeyDown(event, index)}
                >
                  {/* The same 1.5-stroke line idiom as the window controls. */}
                  <svg
                    width="14"
                    height="14"
                    viewBox="0 0 12 12"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="1.5"
                    strokeLinecap="round"
                    aria-hidden="true"
                  >
                    <line x1="2.5" y1="2.5" x2="9.5" y2="9.5" />
                    <line x1="9.5" y1="2.5" x2="2.5" y2="9.5" />
                  </svg>
                </button>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}

export default memo(BatchFileList);
