import { useRef, useEffect, useState, useCallback, useMemo, memo } from 'react';
import ReactMarkdown from 'react-markdown';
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
}

/** Header view toggle: raw stream text vs rendered markdown (PLAN-FEATURES.md L). */
type ViewMode = 'raw' | 'preview';

function LiveOutputPanel({
  currentFile,
  currentFileIndex,
  totalFiles,
  convertingPage,
  isAudio,
  output,
  isComplete,
  awaitingFirstDelta,
}: LiveOutputPanelProps) {
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const previewRef = useRef<HTMLDivElement>(null);
  const copiedTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [copied, setCopied] = useState(false);
  const [mode, setMode] = useState<ViewMode>('raw');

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

  // Always copies the raw markdown source, in both view modes.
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
    <div className="live-output-panel">
      <div className="live-output-panel__header">
        <div className="live-output-panel__info">
          <span className="live-output-panel__file">{label}</span>
          <span className="live-output-panel__filename">{currentFile}</span>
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
