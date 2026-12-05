import React, { memo } from 'react';
import { estimateCost, UsageInfo } from '../services/llm';
import { formatWallClock, runTotalsText, watchRunText, type WatchRunSummary } from '../utils/runSummary';

interface StatusBarProps {
  isProcessing: boolean;
  error: string | null;
  hasImage: boolean;
  /**
   * D11: true only when the effective config came from a real source — the
   * env block or a saved config.json. The old `hasConfig` meant "loadConfig
   * returned an object", which the defaults fallback made ALWAYS true, so the
   * 'Configure your LLM provider' branch below was dead code; App now derives
   * this from loadConfig's reported source.
   */
  configured: boolean;
  convertingPage: { current: number; total: number } | null;
  isAudio: boolean;
  batchStatus: 'idle' | 'processing' | 'done' | 'error';
  totalFiles: number;
  filesConverted: number;
  filesSkipped: number;
  filesFailed: number;
  outputFolder: string | null;
  /** Mirrors App's convert gate: 'source' mode writes next to each source
   *  file, so a run is possible with no outputFolder set. */
  outputMode?: 'fixed' | 'source';
  showConflictDialog: boolean;
  activeModel: string | null;
  usageInfo: UsageInfo | null;
  /** Folder the main process is watching this session (lane G); non-null
   *  renders the 'Watching …' indicator + Stop. Settings owns the setting —
   *  Stop pauses the watcher without clearing it. */
  watchingFolder?: string | null;
  /** One-line watch note (no output folder set, or the watcher failed to
   *  start). Shown only when there is no error to show. */
  watchNote?: string | null;
  /** D10: the last completed watch (auto) run — the small persistent
   *  'Last auto-run 14:32 — 3 converted, 0 failed' line, so unattended-run
   *  feedback survives without hovering or watching the window. App owns it
   *  (set on watch-run completion, session-persistent); null/absent renders
   *  nothing. */
  lastAutoRun?: WatchRunSummary | null;
  onStopWatch?: () => void;
  onOpenFolder: () => void;
}

/**
 * The one summary chip's usage tail: tokens + a single cost figure.
 * D12 merged the old `est. $…` append line into here — one cost number,
 * never two: a provider-reported actual cost (OpenRouter paths) wins, the
 * static price-table estimate (estimateCost) fills in otherwise, and models
 * with no known price show tokens only.
 */
function formatUsage(usage: UsageInfo, costEstimate: { usd: number } | null): string | null {
  const parts: string[] = [];
  const total = usage.totalTokens ?? (usage.inputTokens ?? 0) + (usage.outputTokens ?? 0);
  if (total > 0) parts.push(`${total.toLocaleString()} tokens`);
  if (usage.cost !== undefined) parts.push(`$${usage.cost.toFixed(4)}`);
  else if (costEstimate) parts.push(`est. $${costEstimate.usd.toFixed(4)}`);
  return parts.length > 0 ? parts.join(' · ') : null;
}

/**
 * The status bar: the run's status text on the left — with the converted/
 * skipped/failed counts as PLAIN TEXT of the finished-run line (the same
 * wording the D10 completion toast carries, via the shared runTotalsText) —
 * and ONE summary chip on the right (model · tokens · est. cost). D12
 * retired the coloured per-count pills and the run telemetry pills: the
 * elapsed clock and the "Splitting recording…" line live in the live output
 * panel beside its progress bar now; the watch indicator and the last-
 * auto-run line are the bar's remaining extras.
 */
function StatusBar({
  isProcessing,
  error,
  hasImage,
  configured,
  convertingPage,
  isAudio,
  batchStatus,
  totalFiles,
  filesConverted,
  filesSkipped,
  filesFailed,
  outputFolder,
  outputMode,
  showConflictDialog,
  activeModel,
  usageInfo,
  watchingFolder,
  watchNote,
  lastAutoRun,
  onStopWatch,
  onOpenFolder,
}: StatusBarProps): React.ReactElement {
  // 'source' mode with no folder set writes each .md next to its own source
  // file, so the folder requirement (ready text) drops away — the mirror of
  // App's handleConvert / runWithConflictCheck gates.
  const saveNextToSource = outputMode === 'source';
  // Every branch below assigns both, so no initialiser is needed — the `''`
  // one was dead in every path.
  let statusClass: string;
  let statusContent: React.ReactNode;

  if (error) {
    statusContent = error;
    statusClass = 'status-error';
  } else if (isProcessing && convertingPage) {
    statusContent = convertingPage.total > 1
      ? isAudio
        ? `Transcribing chunk ${convertingPage.current} of ${convertingPage.total}…`
        : `Converting page ${convertingPage.current} of ${convertingPage.total}…`
      : 'Converting…';
    statusClass = 'status-processing';
  } else if (isProcessing) {
    statusContent = 'Converting…';
    statusClass = 'status-processing';
  } else if (batchStatus === 'processing') {
    statusContent = `Processing files… (${filesConverted}/${totalFiles})`;
    statusClass = 'status-processing';
  } else if (batchStatus === 'done' || batchStatus === 'error') {
    // One summary for both outcomes — the counts are TEXT (runSummary's
    // shared wording, what the completion toast already mirrors), coloured
    // per-count pills retired by D12; the outcomes differ only in the prefix
    // and the status class.
    const totalsText = runTotalsText({ converted: filesConverted, skipped: filesSkipped, failed: filesFailed });
    statusContent = totalsText
      ? `${batchStatus === 'done' ? 'Done' : 'Error'} — ${totalsText}`
      : batchStatus === 'done'
        ? 'Done — no files converted'
        : `Error — ${filesConverted} of ${totalFiles} files converted`;
    statusClass = batchStatus === 'done' ? 'status-done' : 'status-error';
  } else if (!configured) {
    // D11: this branch used to be DEAD — `hasConfig` tested the config object,
    // which the defaults fallback always returned. App now passes `configured`
    // (loadConfig source 'environment' or 'file' only), so a first run really
    // does land here, matching the setup state in the content area.
    statusContent = 'Configure your LLM provider to begin';
    statusClass = '';
  } else if (!hasImage) {
    statusContent = 'Ready — drop notes, images, PDFs, or audio to convert';
    statusClass = '';
  } else if (!outputFolder && !saveNextToSource) {
    statusContent = 'Ready to convert — set output folder in Settings';
    statusClass = '';
  } else if (!outputFolder) {
    statusContent = 'Ready to convert — saving next to each source file';
    statusClass = '';
  } else {
    const displayPath = outputFolder.split(/[\\/]/).pop() || outputFolder;
    statusContent = `Ready to convert — output: ${displayPath}`;
    statusClass = '';
  }

  // The single summary chip (D12): model + tokens + estimated cost. The
  // costEstimate is the static price-table figure (lane P's estimateCost);
  // null for models with no known price, and the tail omits cost then.
  const costEstimate = usageInfo && activeModel ? estimateCost(usageInfo, activeModel) : null;
  const usageText = usageInfo ? formatUsage(usageInfo, costEstimate) : null;

  return (
    <div className="status-bar">
      {/* Live region (PLAN.md D2): a plain <span> announces nothing when a run
          updates it. role="status" is a polite live region for the normal
          status lines; the hard-error branch (the `error` prop — the run-level
          failure, not a batch with failures inside it, which keeps its polite
          summary) escalates to role="alert" so the failure interrupts. */}
      <span className={`status-text ${statusClass}`} role={error ? 'alert' : 'status'}>
        {isProcessing && <Spinner />}
        {statusContent}
      </span>

      {activeModel && (
        <span
          className="status-bar__model"
          title={usageText ? 'This run: model, token usage, and estimated cost' : 'Model in use'}
        >
          {activeModel}
          {usageText && <span className="status-bar__usage"> · {usageText}</span>}
        </span>
      )}

      {/* Lane G watch indicators — existing status-bar__model styling, no
          new CSS; visual polish (spacing when several spans share the bar)
          deferred to the docs/design pass. */}
      {watchNote && !error && (
        <span className="status-bar__model" title={watchNote}>{watchNote}</span>
      )}
      {watchingFolder && (
        <span className="status-bar__model" title={`Watching ${watchingFolder} for new files`}>
          Watching {watchingFolder.split(/[\\/]/).pop() || watchingFolder}
        </span>
      )}

      {/* D10 last-auto-run line: the unattended run's report stays on the bar
          itself, so nobody has to hover or watch the window for it (the OS
          notification carries the same numbers at completion time). Reuses
          the status-bar__model pill — the same no-new-CSS precedent the watch
          indicators above set; the stamp is runSummary's formatWallClock
          (a time of day), distinct from the duration clock (formatClock) the
          live panel's telemetry line now renders. */}
      {lastAutoRun && (
        <span
          className="status-bar__model"
          title={`Last automatic watch run completed at ${formatWallClock(lastAutoRun.at)}`}
        >
          Last auto-run {formatWallClock(lastAutoRun.at)} — {watchRunText(lastAutoRun.converted, lastAutoRun.failed)}
        </span>
      )}

      {/* D11: no primary action here anymore — Convert/Abort/Retry live in
          the CommandBar above the content. D12: no run telemetry either —
          the elapsed clock and the split-progress line moved into the live
          output panel. What remains are the two contextual secondary
          controls, tied to the readouts beside them. */}
      <div className="status-bar__actions">
        {watchingFolder && onStopWatch && (
          <button className="btn-secondary" onClick={onStopWatch}>
            Stop watching
          </button>
        )}

        {hasImage && outputFolder && !showConflictDialog && !isProcessing && batchStatus !== 'processing' && (
          <button
            className="btn-secondary"
            onClick={onOpenFolder}
          >
            Open output folder
          </button>
        )}
      </div>
    </div>
  );
}

function Spinner(): React.ReactElement {
  return (
    // D17: no inline style here. It used to carry `animation: spin 1s` +
    // margin, which beat the .status-bar__spinner class's 0.6s cadence and
    // defeated the reduced-motion `animation: none` (inline beats the
    // stylesheet). Animation, gap and cadence now live in the class only.
    <svg
      className="status-bar__spinner"
      xmlns="http://www.w3.org/2000/svg"
      width="16"
      height="16"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d="M12 2v4" />
      <path d="M12 18v4" />
      <path d="M4.93 4.93l2.83 2.83" />
      <path d="M16.24 16.24l2.83 2.83" />
      <path d="M2 12h4" />
      <path d="M18 12h4" />
      <path d="M4.93 19.07l2.83-2.83" />
      <path d="M16.24 7.76l2.83-2.83" />
    </svg>
  );
}

export default memo(StatusBar);
