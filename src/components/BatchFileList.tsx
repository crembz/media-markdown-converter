import { memo } from 'react';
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
function BatchFileList({ files, currentIndex, showClear, outcomes, onSelect, onClear }: BatchFileListProps) {
  const validCount = files.reduce((n, file) => (file ? n + 1 : n), 0);

  return (
    <div className="batch-view">
      <div className="batch-view__header">
        <span className="batch-view__count">{validCount} files loaded</span>
        {showClear && (
          <button className="btn-secondary batch-view__clear" onClick={onClear}>
            Clear
          </button>
        )}
      </div>
      <div className="batch-view__content">
        {files.map((file, index) => {
          const outcome = file ? outcomes[index] : undefined;
          const badge = outcome && outcome.status !== 'pending' ? BADGES[outcome.status] : undefined;
          const statusClass = outcome ? STATUS_CLASS[outcome.status] : null;
          return (
            <div
              key={file ? `${file.filePath}:${index}` : `invalid:${index}`}
              className={`batch-file ${file ? 'batch-file--valid' : 'batch-file--error'} ${currentIndex === index ? 'batch-file--current' : ''} ${statusClass ?? ''}`}
              onClick={() => onSelect(index)}
            >
              {badge && outcome && (
                <span className={`batch-file__badge batch-file__badge--${outcome.status}`} title={badgeTitle(outcome, badge.title)}>
                  {badge.glyph}
                </span>
              )}
              <span className="batch-file__name">{file?.filename ?? 'Failed to load'}</span>
              <span className="batch-file__pages">{file ? TYPE_LABELS[file.fileType] : 'Failed'}</span>
            </div>
          );
        })}
      </div>
    </div>
  );
}

export default memo(BatchFileList);
