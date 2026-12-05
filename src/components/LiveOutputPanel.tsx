import { useCallback, useEffect, useMemo, useRef, useState, memo } from 'react';
import type { CSSProperties, ReactElement } from 'react';
import ReactMarkdown from 'react-markdown';
import { formatClock } from '../utils/runSummary';
import { defaultModeForView, modeOnCompleteEdge, type ViewMode } from '../utils/livePanelMode';
import '../styles.preview.css';

interface LiveOutputPanelProps {
  currentFile: string;
  currentFileIndex: number;
  totalFiles: number;
  convertingPage: { current: number; total: number } | null;
  isAudio: boolean;
  output: string;
  /**
   * The conversion has finished and this panel is showing the final result
   * rather than a stream in progress. It stays mounted in that state until new
   * input is loaded, so the text can still be read and copied.
   */
  isComplete: boolean;
  /**
   * D10: a focused job has started but its first streamed delta has not
   * landed yet — the panel renders the waiting line instead of a blank
   * output area for that gap. App clears it the moment text arrives (a delta
   * or an authoritative page/result write) or the run's focus goes idle, so
   * the component only ever combines it with `!isComplete && output === ''`.
   */
  awaitingFirstDelta: boolean;
  /** A run is in flight (App: isProcessing || batchStatus === 'processing').
   *  D12: drives the telemetry line — the elapsed clock and the ffmpeg split
   *  progress moved here from StatusBar, next to the progress bar they
   *  belong with. */
  isRunning: boolean;
  /** Monotonic run counter; keys the elapsed clock so each run remounts it
   *  with a fresh start time — the mount-scoped interval pattern that adds
   *  no react-hooks/set-state-in-effect warning (the lint floor stays put).
   *  The App-side owner of this counter documents why remount-per-run beats
   *  syncing a start-time prop into state. */
  runId: number;
  /** Live ffmpeg split state for the focused audio job (App-owned, fed by
   *  getAudioDuration + onSplitProgress). Renders the 'Splitting recording'
   *  line while non-null during a run; a null totalSeconds (duration probe
   *  failed) renders the line without numbers. */
  audioSplit: { totalSeconds: number | null; outSeconds: number } | null;
  /** Absolute path of the `.md` being shown (App: the focused job's outcome
   *  path, or the clicked row's) — non-null renders the "Show in folder"
   *  control. Null while a job that has not written yet is streaming. */
  outputPath: string | null;
  /** App callback wrapping window.electronAPI.showInFolder (frozen wire name
   *  'show-in-folder'); surfaces failures through App's error line. */
  onShowInFolder: (path: string) => void;
  /** Which document this panel instance is showing: 'run' for the live/just-
   *  finished run, `row-<index>` for a batch row clicked open (D12). Changing
   *  it resets the view mode to that view's default — a row click opens on
   *  Preview, collapsing back onto a finished run does too, a fresh run
   *  starts on Raw. The once-per-run auto-switch guard lives INSIDE this
   *  state (prevComplete) so a panel remount between runs resets it — module
   *  scope would leak across runs. */
  viewId: string;
  /** Dragged width in px from useResizablePanel; null keeps the CSS width
   *  (never set while stacked — an inline width would beat the stack media
   *  query). */
  widthPx: number | null;
  /** Hook-owned callback ref for measuring the panel's rendered width —
   *  attached to the panel root element. */
  setPanelEl: (element: HTMLDivElement | null) => void;
}

/** 'elapsed 03:41' — a wall-clock timer ticking from this component's mount.
 *  App keys it by runId, so each run gets a fresh clock by remount; the
 *  alternative (syncing a run-start prop into state in an effect) is exactly
 *  the set-state-in-effect pattern the lint floor only budgets twice. The
 *  interval is the only setState caller, so no render-phase updates. Moved
 *  here from StatusBar with D12 — the run's telemetry line lives beside the
 *  progress bar now. */
function ElapsedClock(): ReactElement {
  const startRef = useRef(0);
  const [elapsed, setElapsed] = useState(0);
  useEffect(() => {
    // Assigned here, not in render: Date.now() is impure and the purity rule
    // (correctly) refuses it mid-render. setElapsed is still the effect's
    // only state touch, and it happens in the interval tick, not the body.
    startRef.current = Date.now();
    const id = setInterval(() => {
      setElapsed(Math.floor((Date.now() - startRef.current) / 1000));
    }, 1000);
    return () => clearInterval(id);
  }, []);
  return (
    <span className="live-output-panel__elapsed" title="Elapsed time for this run">
      elapsed {formatClock(elapsed)}
    </span>
  );
}

function LiveOutputPanel({
  currentFile,
  currentFileIndex,
  totalFiles,
  convertingPage,
  isAudio,
  output,
  isComplete,
  awaitingFirstDelta,
  isRunning,
  runId,
  audioSplit,
  outputPath,
  onShowInFolder,
  viewId,
  widthPx,
  setPanelEl,
}: LiveOutputPanelProps) {
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const previewRef = useRef<HTMLDivElement>(null);
  const copiedTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [copied, setCopied] = useState(false);

  // D12 (decision point 5): mode + the guards that make the Raw→Preview
  // auto-switch fire exactly once per run. Both prop-syncs are render-phase
  // state adjustments — the pattern React documents for "derived from the
  // previous value of a prop", which is why they sit OUTSIDE an effect (the
  // documented lint floor has no budget for a third set-state-in-effect
  // site).
  const [ui, setUi] = useState(() => ({
    viewId,
    mode: defaultModeForView(isComplete),
    prevComplete: isComplete,
  }));
  let viewState = ui;
  if (ui.viewId !== viewId) {
    // Run → row view, row → row, or row → run: the new view opens on its own
    // default, and the completion-edge guard follows the view (a collapse
    // onto a finished run must not re-switch, a new run re-arms).
    viewState = { viewId, mode: defaultModeForView(isComplete), prevComplete: isComplete };
    setUi(viewState);
  } else if (ui.prevComplete !== isComplete) {
    const switched = modeOnCompleteEdge(ui.prevComplete, isComplete, ui.mode);
    viewState = { viewId, mode: switched ?? ui.mode, prevComplete: isComplete };
    setUi(viewState);
  }
  const mode = viewState.mode;
  const setMode = useCallback((next: ViewMode) => {
    setUi((prev) => (prev.mode === next ? prev : { ...prev, mode: next }));
  }, []);

  useEffect(() => {
    if (textareaRef.current) {
      textareaRef.current.scrollTop = textareaRef.current.scrollHeight;
    }
  }, [output]);

  // Keep the rendered preview pinned to the growing tail while streaming. Not
  // once complete, so switching to Preview on a finished document starts at
  // the top instead of jumping to the end.
  useEffect(() => {
    if (mode === 'preview' && !isComplete && previewRef.current) {
      previewRef.current.scrollTop = previewRef.current.scrollHeight;
    }
  }, [output, mode, isComplete]);

  // Clear the pending "Copied!" reset on unmount, so it can't fire a state
  // update against an unmounted component.
  useEffect(() => () => {
    if (copiedTimerRef.current !== null) clearTimeout(copiedTimerRef.current);
  }, []);

  // Always copies the raw markdown source, in both view modes (decision 5:
  // the auto-switch changes the VIEW, never what lands on the clipboard).
  const handleCopy = useCallback(async () => {
    try {
      await navigator.clipboard.writeText(output);
      setCopied(true);
      if (copiedTimerRef.current !== null) clearTimeout(copiedTimerRef.current);
      copiedTimerRef.current = setTimeout(() => setCopied(false), 2000);
    } catch {
      // ignore
    }
  }, [output]);

  // Re-parsed only when the (already coalesced upstream) output string
  // changes, and only while Preview is open — Raw never pays for markdown
  // parsing during streaming. No rehype-raw is configured on purpose: model
  // output is untrusted, so raw HTML in it renders as literal text.
  const preview = useMemo(
    () => (mode === 'preview' ? <ReactMarkdown>{output}</ReactMarkdown> : null),
    [output, mode],
  );

  const modeToggleClass = (view: ViewMode) =>
    `live-output-panel__mode-toggle-btn${
      mode === view ? ' live-output-panel__mode-toggle-btn--active' : ''
    }`;

  const isSingleImage = totalFiles === 0;

  const label = isComplete
    ? (isSingleImage ? 'Converted' : `${totalFiles} file${totalFiles === 1 ? '' : 's'} converted`)
    : (isSingleImage ? 'Converting' : `File ${currentFileIndex + 1}/${totalFiles}`);

  // The bar renders only when it can tell a true story: multi-page PDFs and
  // the ffmpeg-chunked audio path report real n/N totals, and a finished run
  // pins at 100%. A neutral audio start ({0, 0}) or a 1-of-1 total renders
  // NO bar at all — a full bar the instant a 3-hour recording starts read as
  // complete, and an empty one held at 0% for minutes read as a hang.
  const showProgressBar = isComplete || (convertingPage !== null && convertingPage.total > 1);
  const progressPct = isComplete
    ? 100
    : convertingPage && convertingPage.total > 0
      ? (convertingPage.current / convertingPage.total) * 100
      : 0;

  // D10: the waiting line replaces the blank output area for exactly the gap
  // its prop describes — still converting (not complete), nothing streamed
  // yet, and a focused job is known to be running. The neutral {0, 0} audio
  // start and the no-bar rule above are untouched: this is about the OUTPUT
  // area, never the progress bar.
  const showWaiting = awaitingFirstDelta && !isComplete && output.length === 0;

  return (
    <div
      ref={setPanelEl}
      className="live-output-panel"
      style={widthPx !== null ? ({ width: `${widthPx}px` } satisfies CSSProperties) : undefined}
    >
      <div className="live-output-panel__header">
        <div className="live-output-panel__info">
          <span className="live-output-panel__file">{label}</span>
          {/* title: the flex treatment truncates long names to the available
              width — the tooltip carries the full one. */}
          <span className="live-output-panel__filename" title={currentFile}>{currentFile}</span>
          {convertingPage && convertingPage.total > 1 && (
            <span className="live-output-panel__page">
              {isAudio ? 'Chunk' : 'Page'} {convertingPage.current}/{convertingPage.total}
            </span>
          )}
        </div>
        <div className="live-output-panel__actions">
          <div
            className="live-output-panel__mode-toggle"
            role="group"
            aria-label="Output view mode"
          >
            <button
              type="button"
              className={modeToggleClass('raw')}
              aria-pressed={mode === 'raw'}
              onClick={() => setMode('raw')}
            >
              Raw
            </button>
            <button
              type="button"
              className={modeToggleClass('preview')}
              aria-pressed={mode === 'preview'}
              onClick={() => setMode('preview')}
            >
              Preview
            </button>
          </div>
          {/* D12: reveal the written .md in the OS file manager. Present
              whenever a written file backs this view (after the focused job's
              write, or any row clicked open) — App owns the IPC call. */}
          {outputPath !== null && (
            <button
              type="button"
              className="btn-secondary live-output-panel__reveal"
              onClick={() => onShowInFolder(outputPath)}
            >
              Show in folder
            </button>
          )}
          <button
            type="button"
            className="btn-secondary live-output-panel__copy"
            onClick={handleCopy}
            disabled={output.length === 0}
          >
            {copied ? 'Copied!' : 'Copy'}
          </button>
        </div>
      </div>

      {showProgressBar && (
        <div className="live-output-panel__progress">
          <div
            className="live-output-panel__progress-bar"
            style={{ width: `${progressPct}%` }}
          />
        </div>
      )}

      {/* D12: the run's honest-wait telemetry line, moved out of StatusBar —
          the ffmpeg split progress (App feeds it from getAudioDuration +
          onSplitProgress; null totalSeconds = probe failed → no numbers) and
          the run's elapsed clock, both beside the progress bar they
          qualify. */}
      {isRunning && (
        <div className="live-output-panel__status">
          {audioSplit && (
            <span className="live-output-panel__split" title="Splitting the recording into transcribable chunks">
              {audioSplit.totalSeconds === null
                ? 'Splitting recording…'
                : `Splitting recording — ${formatClock(audioSplit.outSeconds)} / ${formatClock(audioSplit.totalSeconds)}`}
            </span>
          )}
          <ElapsedClock key={runId} />
        </div>
      )}

      {mode === 'raw' ? (
        showWaiting ? (
          <div className="live-output-panel__waiting">Waiting for first token…</div>
        ) : (
          <textarea
            ref={textareaRef}
            className="live-output-panel__output"
            value={output}
            readOnly
            placeholder="Converted text will appear here..."
          />
        )
      ) : (
        <div ref={previewRef} className="live-output-panel__preview">
          {showWaiting ? (
            <p className="live-output-panel__waiting">Waiting for first token…</p>
          ) : output.length === 0 ? (
            <p className="live-output-panel__preview-empty">
              Converted text will appear here...
            </p>
          ) : (
            preview
          )}
        </div>
      )}
    </div>
  );
}

// Memoized: App re-renders on every flushed batch of streamed output.
export default memo(LiveOutputPanel);
