import { memo, useRef } from 'react';
import type { BatchFile } from '../types';
import type { JobOutcome } from '../utils/outcomes';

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
  onSelect: (index: number) => void;
  onClear: () => void;
}

const TYPE_LABELS: Record<BatchFile['fileType'], string> = {
  pdf: 'PDF',
  audio: 'Audio',
  image: 'Image',
};

// Row tint and badge per outcome status. Pending rows stay plain; invalid
// (null) entries never become jobs and so never leave pending.
const STATUS_CLASS: Record<JobOutcome['status'], string | null> = {
  pending: null,
  running: 'batch-file--running',
  converted: 'batch-file--converted',
  skipped: 'batch-file--skipped',
  failed: 'batch-file--failed',
};

const BADGES: Record<'running' | 'converted' | 'skipped' | 'failed', { glyph: string; title: string }> = {
  running: { glyph: '●', title: 'Converting…' },
  converted: { glyph: '✓', title: 'Converted' },
  skipped: { glyph: '⏭', title: 'Skipped — output file already existed' },
  failed: { glyph: '✗', title: 'Failed' },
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
// hover/selected treatment only (token colours, no icons: D17 owns the glyph
// work, and the converted green border is not reused for the affordance).
function BatchFileList({ files, currentIndex, showClear, outcomes, viewedIndex, onSelect, onClear }: BatchFileListProps) {
  const validCount = files.reduce((n, file) => (file ? n + 1 : n), 0);
  const listRef = useRef<HTMLDivElement>(null);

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

  return (
    <div className="batch-view">
      <div className="batch-view__header">
        <span className="batch-view__count">{validCount} files loaded</span>
        {showClear && (
          <button className="btn-secondary" onClick={onClear}>
            Clear
          </button>
        )}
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
          return (
            <button
              key={file ? `${file.filePath}:${index}` : `invalid:${index}`}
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
              {/* role="img" + aria-label: without it a screen reader reads the
                  glyph itself ("heavy check mark" / "black circle") instead of
                  what it stands for. ARIA allows naming a role="img" span. */}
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
              <span className="batch-file__name">{file?.filename ?? 'Failed to load'}</span>
              <span className="batch-file__pages">{file ? TYPE_LABELS[file.fileType] : 'Failed'}</span>
              {/* Failed rows carry their reason as visible text (PLAN.md D2) —
                  width:100% + the row's flex-wrap puts it on a second line. */}
              {errorText && <span className="batch-file__error">{errorText}</span>}
            </button>
          );
        })}
      </div>
    </div>
  );
}

export default memo(BatchFileList);
