import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { AppConfig, loadConfig, saveConfig, type ConfigSource } from './services/config';
import { concurrencyFor, resolveAudioSettings, resolveVisionSettings } from './services/providerDefaults';
import { convertImageToMarkdown, convertAudioToMarkdown, mergeUsage, UsageInfo } from './services/llm';
import { openPdfDocument } from './utils/pdf';
import { pageSourceFromPdfDoc, singlePageSource, type PageSource } from './utils/pageSource';
import { getFileKind, getAudioMimeType, type FileKind } from './utils/fileKind';
import { buildFrontmatter, interruptedNotice, PAGE_SEPARATOR, stripExtension, timestampedMarkdownName } from './utils/markdown';
import { joinOutPath, resolveOutTarget, type OutTarget } from './utils/out-target';
import { pathsToBatchFiles } from './utils/openFiles';
import {
  createOutcomes,
  markOutcome,
  markOutcomes,
  outcomeTotals,
  retryableIndices,
  storeFinalText,
  FINAL_TEXT_OVERFLOW_NOTICE,
  type JobOutcome,
  type OutcomePatch,
} from './utils/outcomes';
import { runPool } from './utils/pool';
import {
  dismissToast as removeToast,
  expireToast,
  pushToast as appendToast,
  type ToastEntry,
  type ToastTone,
} from './utils/toasts';
import { runTotalsText, watchRunText, type WatchRunSummary } from './utils/runSummary';
import { resolveHotkey } from './utils/hotkeys';
import { resolveScheme } from './utils/theme';
import { isDarwin } from './utils/platformGlyphs';
import type { BatchFile, ConversionHistoryEntry, MediaFileType } from './types';
import ImageUploader, { type ImageUploaderHandle } from './components/ImageUploader';
import ImagePreview, { type ImagePreviewHandle } from './components/ImagePreview';
import StatusBar from './components/StatusBar';
import CommandBar from './components/CommandBar';
import SetupState from './components/SetupState';
import ConfigPanel from './components/ConfigPanel';
import DropOverlay from './components/DropOverlay';
import LiveOutputPanel from './components/LiveOutputPanel';
import BatchFileList, { type RunningRowProgress } from './components/BatchFileList';
import Toasts from './components/Toasts';
import Modal from './components/Modal';
import { useResizablePanel } from './hooks/useResizablePanel';
import { useBatchIngest } from './hooks/useBatchIngest';

type ConflictStrategy = 'rename' | 'overwrite' | 'skip';

/**
 * D12: the live panel's "clicked row" view — which converted batch row's
 * output is on screen. `text` is the outcome's cached finalText, or
 * FINAL_TEXT_OVERFLOW_NOTICE when the output exceeded the cap (the written
 * path still drives "Show in folder"). Null = the panel shows the run's own
 * live/last output.
 */
interface RowView {
  index: number;
  filename: string;
  text: string;
  outputPath: string;
}

/**
 * One file to convert. The batch and single-file flows used to run two
 * near-identical ~100-line loops; both now describe their work as jobs and
 * share one pool run (runPool + runJob in handleConvert). `loadPages` is
 * deferred so batch entries are only read from disk when a worker claims
 * them — and it resolves to a lazy `PageSource`, not a page array: pages are
 * rendered one index at a time, strictly sequentially inside the file's own
 * worker. That worker owns whatever the job loads and disposes it the moment
 * the file's work is over.
 */
interface ConversionJob {
  filename: string;
  kind: FileKind;
  /** Index into batchFiles, so the list can highlight the current file. */
  index: number;
  loadPages: () => Promise<PageSource>;
  /** Set for batch entries and for a dropped single file whose on-disk path
   *  the preload bridge could resolve; undefined only for path-less sources
   *  (e.g. clipboard-style drops). Lets long audio be split by path instead
   *  of shipping its base64 body across IPC. */
  sourcePath?: string;
}

/**
 * Groups the conflict sweep's full output paths by directory so the dialog
 * can name each folder once and list bare basenames under it (PLAN.md D3),
 * instead of repeating the entire path per file. A 'source'-mode batch
 * scattered across directories yields one group per directory; the common
 * fixed-folder case is a single group. Both separators are understood —
 * joinOutPath joins with '/', but Windows-sourced directories arrive with
 * '\\'.
 */
function groupConflictPaths(paths: readonly string[]): Array<{ dir: string; names: string[] }> {
  const groups = new Map<string, string[]>();
  for (const fullPath of paths) {
    const cut = Math.max(fullPath.lastIndexOf('/'), fullPath.lastIndexOf('\\'));
    let dir: string;
    let name: string;
    if (cut === -1) {
      dir = '';
      name = fullPath;
    } else {
      const sep = fullPath.charAt(cut);
      dir = cut === 0 ? sep : fullPath.slice(0, cut);
      // Drive roots survive as "C:\" — "C:" alone reads like a typo.
      if (/^[a-zA-Z]:$/.test(dir)) dir += sep;
      name = fullPath.slice(cut + 1);
    }
    const bucket = groups.get(dir);
    if (bucket) bucket.push(name);
    else groups.set(dir, [name]);
  }
  return Array.from(groups, ([dir, names]) => ({ dir, names }));
}

/**
 * D6: true when a keypress belongs to the element itself — typing into an
 * input/textarea/select or a contenteditable region must never trigger an
 * app-wide shortcut. Computed at the listener site (the pure hotkeys module
 * stays DOM-free and receives the boolean).
 */
function isEditableTarget(target: Element | null): boolean {
  if (!target) return false;
  const tag = target.tagName;
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT'
    || (target as HTMLElement).isContentEditable === true;
}

/**
 * PLAN.md D8: true only while the platform draws the window caption buttons
 * itself (Windows/Linux titleBarOverlay). `navigator.windowControlsOverlay`
 * is the platform's own switch — the gate is its `visible` flag (measured on
 * headless Electron 45: the API object exists but never becomes visible;
 * older builds and macOS leave it undefined entirely), and where no visible
 * overlay exists the custom .window-controls cluster stays as the fallback.
 * Its 'changing' event covers maximize/fullscreen and rect changes;
 * useSyncExternalStore keeps the subscription out of the set-state-in-effect
 * lint floor (the repo's documented warning ceiling stays at one).
 */
function useTitleBarOverlayVisible(enabled: boolean): boolean {
  const subscribe = useCallback((onStoreChange: () => void) => {
    const overlay = enabled ? navigator.windowControlsOverlay : undefined;
    if (!overlay) return () => {};
    overlay.addEventListener('changing', onStoreChange);
    return () => overlay.removeEventListener('changing', onStoreChange);
  }, [enabled]);
  const getSnapshot = useCallback(
    () => (enabled ? navigator.windowControlsOverlay?.visible === true : false),
    [enabled],
  );
  return useSyncExternalStore(subscribe, getSnapshot);
}

export default function App() {
  const [config, setConfig] = useState<AppConfig | null>(null);
  // D11: where `config` came from, as reported by loadConfig. null until the
  // load resolves — neither setup nor "configured" is decided mid-flight, so
  // a machine that HAS a saved config never flickers the setup state.
  const [configSource, setConfigSource] = useState<ConfigSource | null>(null);
  // The page source backing the preview — a single-file load or the selected
  // batch entry. Held by reference (a lazy PDF is an object, not an array of
  // data URIs); pages render on demand, so nothing here scales with page
  // count anymore. previewRef mirrors it for teardown paths that must not
  // read a stale closure.
  const [preview, setPreview] = useState<PageSource | null>(null);
  const [currentPage, setCurrentPage] = useState(0);
  const [isProcessing, setIsProcessing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [showConfig, setShowConfig] = useState(false);
  const [isMaximized, setIsMaximized] = useState(false);
  const [pdfLoading, setPdfLoading] = useState(false);
  const [convertingPage, setConvertingPage] = useState<{ current: number; total: number } | null>(null);
  // Honest wait-state for the focused audio job: ffmpeg split progress fed by
  // a best-effort getAudioDuration probe plus onSplitProgress pushes (~1/s
  // while ffmpeg is segmenting). Null = no split story to tell; a null
  // totalSeconds means the probe failed and the live panel's split line
  // renders no numbers ('Splitting recording…').
  const [audioSplit, setAudioSplit] = useState<{ totalSeconds: number | null; outSeconds: number } | null>(null);
  // Monotonic run counter — keys the live panel's elapsed clock (D12) so
  // every run remounts it fresh. Remount-per-run avoids a third
  // react-hooks/set-state-in-effect warning (documented floor).
  const [runId, setRunId] = useState(0);
  const [batchFiles, setBatchFiles] = useState<Array<BatchFile | null>>([]);
  const [currentFileIndex, setCurrentFileIndex] = useState(0);
  const [batchStatus, setBatchStatus] = useState<'idle' | 'processing' | 'done' | 'error'>('idle');
  // R2: per-file conversion results, one slot per batch entry — or a single
  // slot at index 0 in single-file mode. Replaces the three counters:
  // StatusBar totals derive from it, BatchFileList badges rows from it, and
  // retryableIndices(outcomes) drives "Retry failed only".
  const [outcomes, setOutcomes] = useState<JobOutcome[]>([]);
  const outputFolder = config?.outputFolder || null;
  const [currentFilename, setCurrentFilename] = useState<string | null>(null);
  // On-disk path of the single loaded file, when the drop carried one — only
  // audio conversion uses it (path-based splitting); preview stays data-URI.
  const [currentSourcePath, setCurrentSourcePath] = useState<string | null>(null);
  const [existingFiles, setExistingFiles] = useState<string[]>([]);
  const [showConflictDialog, setShowConflictDialog] = useState(false);
  const [liveOutput, setLiveOutput] = useState('');
  // D10: a focused job has started but its first delta has not landed — the
  // LiveOutputPanel waiting-line gate. Set at focus adoption, cleared by the
  // first delta / authoritative write (handleStreamChunk, setLiveOutputNow),
  // by the run's focus going idle (releaseFocus), and at every run reset.
  const [awaitingFirstDelta, setAwaitingFirstDelta] = useState(false);
  const [usageInfo, setUsageInfo] = useState<UsageInfo | null>(null);
  // D12: which converted row's output the live panel is showing (null = the
  // run's own live/last output). Clicking a converted row opens it, clicking
  // it again collapses; new input and every run start clear it.
  const [rowView, setRowView] = useState<RowView | null>(null);
  // D12: pointer/keyboard resize for the processing split (handle element
  // props, remembered width, and the "stacked below 56.25rem" flag). The
  // destructuring is load-bearing, not cosmetic: react-hooks v7's refs rule
  // taints an entire hook-return object that contains refs, so a
  // `split.attachContainer` in JSX reads as a ref access during render,
  // while the plain bindings destructuring yields stay lint-clean.
  const {
    attachContainer: attachSplitContainer,
    attachPanel: attachSplitPanel,
    stacked: splitStacked,
    panelWidth: splitPanelWidth,
    handleProps: splitHandleProps,
  } = useResizablePanel();

  // ── Watch folder (lane G) ─────────────────────────────────────────────────
  // `watchPaused` is the StatusBar Stop control: it closes the main-process
  // watcher for this session only — Settings owns config.watchFolder, and the
  // next save (or an app restart) resumes the watch. `watchStartError` is the
  // one-line reason the watcher isn't running (folder gone etc.).
  const [watchPaused, setWatchPaused] = useState(false);
  const [watchStartError, setWatchStartError] = useState<string | null>(null);
  // A watch run (or any run) in flight blocks the next queued one; events
  // arriving meanwhile stay in watchQueueRef (indices into batchFiles) and
  // drain when batchStatus lands on done/error — see the effects below.
  const watchRunActiveRef = useRef(false);
  const watchQueueRef = useRef<number[]>([]);

  // ── D10 run-level feedback ────────────────────────────────────────────────
  // The toast list (view: components/Toasts.tsx, state rules: the pure
  // utils/toasts.ts helpers) and the last completed watch run behind the
  // StatusBar's persistent line. Loading new input never clears lastWatchRun:
  // it is history, not run state.
  const [toasts, setToasts] = useState<ToastEntry[]>([]);
  const [lastWatchRun, setLastWatchRun] = useState<WatchRunSummary | null>(null);
  const toastSeqRef = useRef(0);
  // Set by startWatchRun, CONSUMED at handleConvert's entry (read into a
  // local + cleared in the same tick) — the same stale-closure ref pattern as
  // conflictStrategyRef: the scoped run can start in the tick the flag is
  // set, and every handleConvert exit path then clears it, so a flag can
  // never leak into a later manual run's report.
  const watchRunPendingRef = useRef(false);
  // Committed-outcomes mirror, read once at a RETRY run's start for the
  // run-local tally's base (handleConvert deliberately does not depend on
  // the `outcomes` state — see runTally below).
  const outcomesRef = useRef(outcomes);

  // Read (not subscribed to) inside handleConvert, which the conflict dialog
  // calls immediately after setting them — state wouldn't be visible yet.
  // conflictStrategy is a ref only: it was previously mirrored from state that
  // nothing ever set to a non-null value, so the mirroring effect never fired
  // and the ref kept the previous run's strategy forever.
  const conflictStrategyRef = useRef<ConflictStrategy | null>(null);
  // Batch indices the open conflict dialog is scoped to ('Retry failed only'
  // re-runs just those); null for a full run. A ref for the same reason as
  // conflictStrategyRef: startWithStrategy fires before state is visible.
  const retryIndicesRef = useRef<number[] | null>(null);
  const existingFilesRef = useRef(existingFiles);
  // Lane G: watch/open-with events append batch entries and start a scoped
  // run in the same tick — the state mirror isn't visible to handleConvert
  // yet, so the batch source and the run-completion check read these refs
  // (same stale-closure pattern as conflictStrategyRef above). The merge
  // updates batchFilesRef synchronously; everything else mirrors state.
  const batchFilesRef = useRef(batchFiles);
  const batchStatusRef = useRef(batchStatus);
  const abortControllerRef = useRef<AbortController | null>(null);
  const previewRef = useRef<PageSource | null>(null);
  // Original File of a single-file PDF drop, kept so a conversion can open
  // its own lazy handle (the preview's handle must survive the run).
  const singlePdfFileRef = useRef<File | null>(null);
  // Guards rapid batch selection: an open that resolves after a newer click
  // must not replace the newer preview.
  const selectSeqRef = useRef(0);
  // D6 shortcut handles: the uploader's picker trigger (Ctrl/⌘+O) and the
  // preview's zoom handle (+/−/0). Both are null while their component is
  // unmounted — exactly when those chords must not fire — so the keydown
  // listener reads them at event time instead of mirroring render state.
  const uploaderRef = useRef<ImageUploaderHandle>(null);
  const previewZoomRef = useRef<ImagePreviewHandle>(null);

  // Streamed deltas are coalesced and flushed once per animation frame.
  // Applying every chunk immediately re-rendered the whole app per token.
  const pendingChunksRef = useRef('');
  const flushHandleRef = useRef<number | null>(null);

  const cancelPendingChunks = useCallback(() => {
    if (flushHandleRef.current !== null) {
      cancelAnimationFrame(flushHandleRef.current);
      flushHandleRef.current = null;
    }
    pendingChunksRef.current = '';
  }, []);

  const handleStreamChunk = useCallback((chunk: string) => {
    // D10: the first delta ends the panel's waiting gap. Only focused jobs
    // reach here (showChunk gates), so a background worker's chunks never
    // touch the flag. Re-setting false is a React bail — free per token.
    setAwaitingFirstDelta(false);
    pendingChunksRef.current += chunk;
    if (flushHandleRef.current !== null) return;

    flushHandleRef.current = requestAnimationFrame(() => {
      flushHandleRef.current = null;
      const pending = pendingChunksRef.current;
      pendingChunksRef.current = '';
      if (pending) setLiveOutput((prev) => prev + pending);
    });
  }, []);

  /**
   * Replaces the live output with an authoritative value (end of page, end of
   * file, or a reset). Drops any queued deltas first — otherwise a pending
   * flush could land afterwards and re-append text already included here.
   */
  const setLiveOutputNow = useCallback((text: string) => {
    cancelPendingChunks();
    setLiveOutput(text);
    // D10: an authoritative non-empty write (a finished page, the final
    // result, an abort salvage) ends the waiting gap even when no delta ever
    // streamed. The empty writes (run start, focus adoption) must NOT clear
    // it — adoption sets the flag right after clearing the panel.
    if (text) setAwaitingFirstDelta(false);
  }, [cancelPendingChunks]);

  // ── D10 toast helpers ─────────────────────────────────────────────────────
  // Thin setState wrappers over the pure utils/toasts.ts reducers; both are
  // stable so ToastCard's auto-dismiss timers never restart on App re-renders
  // (App re-renders on every flushed streaming batch). D13 added a second
  // caller with the same needs: the ingestion notices (hooks/useBatchIngest)
  // are app feedback, not run state — the status bar's error branch outranks
  // every status line there is, so a drop notice must not go through setError.
  const pushRunToast = useCallback((tone: ToastTone, text: string) => {
    const id = ++toastSeqRef.current;
    setToasts((prev) => appendToast(prev, { id, tone, text }));
  }, []);

  const handleDismissToast = useCallback((id: number) => {
    setToasts((prev) => removeToast(prev, id));
  }, []);

  const handleExpireToast = useCallback((id: number) => {
    setToasts((prev) => expireToast(prev, id));
  }, []);

  useEffect(() => cancelPendingChunks, [cancelPendingChunks]);

  // Accumulates usage across every request of the whole run — every page of
  // every file — because with concurrent workers a per-file slot would just
  // flicker whichever worker finished last. This also delivers the "batch
  // usage totals" half of the Features TODO. Resets live in
  // resetConversionState and at the top of each run, nowhere else.
  const handleUsage = useCallback((usage: UsageInfo) => {
    setUsageInfo(prev => mergeUsage(prev ?? undefined, usage) ?? null);
  }, []);

  // Audio files aren't paginated (the audio branch reports the neutral
  // {0, 0} instead), but a long recording sent through OpenRouter or an
  // overflowing local server does get split into several sequential chunks —
  // reusing convertingPage's {current, total} shape for that lets the same
  // progress UI show real progress ("chunk 2 of 5") instead of a
  // meaningless "page 1 of 1". Under batch concurrency the worker calls it
  // through a focus gate, so only the focused job's progress reaches the UI.
  const handleAudioProgress = useCallback((current: number, total: number) => {
    setConvertingPage({ current, total });
  }, []);

  useEffect(() => {
    existingFilesRef.current = existingFiles;
  }, [existingFiles]);

  useEffect(() => {
    batchFilesRef.current = batchFiles;
  }, [batchFiles]);

  useEffect(() => {
    batchStatusRef.current = batchStatus;
  }, [batchStatus]);

  useEffect(() => {
    outcomesRef.current = outcomes;
  }, [outcomes]);

  useEffect(() => {
    // D11: the source rides along with the config — 'defaults' means nothing
    // real was ever configured and gates the first-run setup state. Setters
    // run in the .then(), not the effect body, so this is no
    // set-state-in-effect site.
    loadConfig().then(({ config: loaded, source }) => {
      setConfig(loaded);
      setConfigSource(source);
    });
  }, []);

  // D7 theme application: resolve config.appearance against the system
  // signal (resolveScheme, src/utils/theme.ts — the same pure resolver main
  // uses for the window backgroundColor) and paint via data-theme on <html>,
  // which styles.css turns into the light-dark() token choice; the choice is
  // also pushed to main so native widgets follow. DOM writes and IPC only —
  // no setState here, so this adds nothing to the set-state-in-effect floor.
  // The matchMedia listener keeps 'system' live across OS theme switches; an
  // explicit choice simply resolves to the same scheme on every event.
  const appearance = config?.appearance;
  useEffect(() => {
    const mq = window.matchMedia('(prefers-color-scheme: dark)');
    const apply = () => {
      document.documentElement.dataset.theme = resolveScheme(appearance, mq.matches);
      if (typeof window.electronAPI !== 'undefined') {
        window.electronAPI.setTheme(appearance ?? 'system');
      }
    };
    apply();
    mq.addEventListener('change', apply);
    return () => mq.removeEventListener('change', apply);
  }, [appearance]);

  useEffect(() => {
    if (typeof window.electronAPI === 'undefined') return;

    window.electronAPI.isMaximized().then(setIsMaximized);

    const unsubscribe = window.electronAPI.onWindowStateChanged((data) => {
      setIsMaximized(data.maximized);
    });

    return () => {
      if (typeof unsubscribe === 'function') unsubscribe();
    };
  }, []);

  // Swaps the preview's page source, disposing whatever it replaces: a PDF
  // handle left unreleased leaks a worker-side document per dropped PDF, so
  // every replacement/reset/unmount funnels through here. Disposal errors are
  // logged, never rethrown — teardown must not break the new input's flow.
  const replacePreview = useCallback((next: PageSource | null) => {
    const prev = previewRef.current;
    previewRef.current = next;
    setPreview(next);
    if (prev?.dispose) {
      prev.dispose().catch((err) => console.error('Failed to dispose page source:', err));
    }
  }, []);

  // Replacements and new-input resets dispose through replacePreview above;
  // this catches unmount (window close / HMR remount) with a handle still open.
  useEffect(() => () => {
    const open = previewRef.current;
    previewRef.current = null;
    if (open?.dispose) {
      open.dispose().catch((err) => console.error('Failed to dispose page source:', err));
    }
  }, []);

  // Shared by every "new input arrived" handler; they previously repeated
  // these eleven setters almost verbatim.
  const resetConversionState = useCallback(() => {
    setCurrentPage(0);
    setError(null);
    setConvertingPage(null);
    setAudioSplit(null);
    setAwaitingFirstDelta(false);
    setBatchStatus('idle');
    setOutcomes([]);
    setUsageInfo(null);
    setLiveOutputNow('');
    conflictStrategyRef.current = null;
    retryIndicesRef.current = null;
    setExistingFiles([]);
    setShowConflictDialog(false);
    setCurrentSourcePath(null);
    setRowView(null);
    singlePdfFileRef.current = null;
    replacePreview(null);
  }, [setLiveOutputNow, replacePreview]);

  const handleImageLoaded = useCallback((dataUri: string, filename: string) => {
    resetConversionState();
    // resetConversionState nulls the source path, so an image load can never
    // inherit a stale audio path.
    replacePreview(singlePageSource(dataUri));
    setBatchFiles([]);
    setCurrentFilename(filename);
  }, [resetConversionState, replacePreview]);

  // A single-file PDF now comes up unparsed: the uploader used to render
  // every page here and hand over a string[] — that array in React state is
  // exactly what this replaces. The returned handle is owned by the preview
  // (disposed by replacePreview / reset / unmount); the File is kept for the
  // convert loop, which opens its own per-run handle. The openPdfDocument
  // await is what the uploader's "Rendering PDF pages..." flag now covers.
  const handlePdfFileSelected = useCallback(async (file: File) => {
    // Open first: a corrupt PDF rejects here before any state is touched,
    // matching the uploader catching render failures the same way.
    const source = pageSourceFromPdfDoc(await openPdfDocument(file));
    resetConversionState();
    singlePdfFileRef.current = file;
    replacePreview(source);
    setBatchFiles([]);
    setCurrentFilename(file.name);
  }, [resetConversionState, replacePreview]);

  const handleAudioLoaded = useCallback((dataUri: string, filename: string, filePath: string) => {
    resetConversionState();
    // After the reset, which nulls the path — '' (path-less drop) also
    // normalizes to null.
    setCurrentSourcePath(filePath || null);
    // One PageSource shape for every media kind: audio's single "page" is the
    // recording data URI, which doubles as the <audio> preview source.
    replacePreview(singlePageSource(dataUri));
    setBatchFiles([]);
    setCurrentFilename(filename);
  }, [resetConversionState, replacePreview]);

  const handleFilesSelected = useCallback((files: BatchFile[]) => {
    resetConversionState();
    setBatchFiles(files);
    setCurrentFileIndex(0);
    setCurrentFilename(null);
  }, [resetConversionState]);

  /**
   * Lane G merge for OS-opened (`open-files`/`take-initial-files`) and
   * watch-folder (`folder-files`) paths: unsupported extensions are dropped
   * and everything lands in the batch list, de-duplicated by path — the
   * mount pull and the post-load push peek at the same main-process queue,
   * and a watcher can re-report a path the user already dropped in. The
   * batch takes them wholesale when nothing is loaded (a lone single-file
   * preview is torn down through the usual swap path so its PageSource is
   * disposed), appends otherwise. Returns the new entries' batch indices;
   * open-with callers convert nothing (the user presses Convert), a watch
   * event scopes its auto-run to exactly these.
   *
   * Deliberately synchronous: batchFilesRef is updated before returning so
   * the scoped run started in the same tick (conflict sweep → handleConvert)
   * sees entries React hasn't committed yet.
   */
  const mergePathsIntoBatch = useCallback((paths: readonly unknown[]): number[] => {
    const incoming = pathsToBatchFiles(paths);
    if (incoming.length === 0) return [];
    const current = batchFilesRef.current;
    const appending = current.length > 0;
    const known = new Set(current.flatMap((file) => (file ? [file.filePath] : [])));
    const additions = incoming.filter((file) => {
      if (known.has(file.filePath)) return false;
      known.add(file.filePath);
      return true;
    });
    if (additions.length === 0) return [];
    if (!appending) {
      // Same full reset a manual drop does; the setters below immediately
      // re-populate what it cleared (it also disposes a lone preview).
      resetConversionState();
      setCurrentFilename(null);
      setCurrentFileIndex(0);
    }
    const start = appending ? current.length : 0;
    const merged = appending ? [...current, ...additions] : additions;
    batchFilesRef.current = merged;
    setBatchFiles(merged);
    // Grow the outcome badges to cover the new rows (a replace starts from
    // the empty array resetConversionState queued; an append keeps existing
    // badges and adds pending slots).
    setOutcomes((prev) => {
      const grown: JobOutcome[] = appending ? [...prev] : [];
      while (grown.length < merged.length) grown.push({ status: 'pending' });
      return grown;
    });
    return additions.map((_, i) => start + i);
  }, [resetConversionState]);

  // ── D13: drop anywhere + the batch's own browse dialog ─────────────────────
  // One ingestion path for files that arrive while something is already on
  // screen: the whole window accepts drops (DropOverlay is the only visual for
  // it) and the batch list's "Add files" opens a picker. Both funnel through
  // mergePathsIntoBatch — the very rules the open-with and watch-folder
  // channels use — so a batch fills identically however the files arrived, and
  // nothing auto-converts: a drop during a run queues rows behind it, and a
  // drop after a finished run is the "new input" that re-arms Convert.
  const { isFileDragActive, openFilePicker: openMediaFilePicker } = useBatchIngest({
    mergePaths: mergePathsIntoBatch,
    runIsDone: batchStatus === 'done',
    onArriveAfterRun: resetConversionState,
    // The toast region, deliberately not setError: StatusBar's `error` branch
    // outranks every status line, so mid-run a drop notice would have replaced
    // "Processing files…" and then the completion summary, and announced itself
    // with role="alert" over the run's own polite live region (measured — see
    // the run-state probe path recorded in .opencode/tmp/frontend-d13.md).
    // Ingestion problems are app feedback: ephemeral, self-dismissing. A
    // successful queue says nothing at all; the new rows are the feedback.
    notice: useCallback((text: string) => pushRunToast('status', text), [pushRunToast]),
  });

  // OS-opened files (lane E's queue, lane G's delivery): pull the launch
  // queue once and subscribe to later pushes. Both may carry the same paths
  // on a cold start (push is a peek, pull is the drain) — the merge's path
  // de-dup is the guard. No auto-convert: the user presses Convert.
  useEffect(() => {
    if (typeof window.electronAPI === 'undefined') return;
    const mergeWithLog = (paths: string[]) => {
      const added = mergePathsIntoBatch(paths);
      if (added.length > 0) {
        console.log(`Added ${added.length} OS-opened file(s) to the batch`);
      }
    };
    const unsubscribe = window.electronAPI.onOpenFiles(mergeWithLog);
    window.electronAPI.takeInitialFiles()
      .then(mergeWithLog)
      .catch((err: unknown) => {
        console.warn('Failed to pull OS-opened files:', err);
      });
    return () => unsubscribe();
  }, [mergePathsIntoBatch]);

  const handleRemoveImage = useCallback(() => {
    resetConversionState();
    setBatchFiles([]);
    setCurrentFilename(null);
  }, [resetConversionState]);

  const openPageSourceFromPath = useCallback(async (filePath: string, fileType: MediaFileType): Promise<PageSource> => {
    // Returning [] here made a pathless entry look like a zero-page document:
    // the conversion loop did nothing and the file was neither written nor
    // reported. Fail loudly instead — callers already handle the rejection.
    if (!filePath) {
      throw new Error('This file has no readable path. Load it again with "Browse Files".');
    }

    if (fileType === 'pdf') {
      // Raw bytes straight into pdfjs. This used to come back as a base64
      // data URI that was decoded here with a per-character loop and wrapped
      // in a File — an extra encode, decode and copy of the whole document.
      const bytes = await window.electronAPI.readFileBytes(filePath);
      // The caller owns the returned handle and must dispose it once the
      // file's work is done — the convert loop does this per job, previews
      // via replacePreview — or every PDF processed leaks a pdfjs document.
      return pageSourceFromPdfDoc(await openPdfDocument(bytes));
    }

    return singlePageSource(await window.electronAPI.readFileAsBase64(filePath));
  }, []);

  /**
   * Runs the conversion. `onlyIndices` scopes the run to those batch slots
   * ('Retry failed only', R2): jobs are filtered at construction, the pool
   * run below stays the single batch/single-file path (a single-file batch
   * is simply a pool of one). The first parameter is a dummy slot so a DOM
   * event passed to `handleConvert` used as a `() => void` handler can never
   * land in `onlyIndices`.
   */
  const handleConvert = useCallback(async (_event?: unknown, onlyIndices?: number[]) => {
    // D10: consume the watch-run flag FIRST — reportRunEnd (below) reports
    // through the local, so every exit path (including the early returns and
    // a conflict-dialog hand-off) leaves the ref cleared and a manual run can
    // never inherit a previous watch run's notification.
    const isWatchRun = watchRunPendingRef.current;
    watchRunPendingRef.current = false;

    if (!config) return;
    // A 'source'-mode run with no folder set writes each .md next to its own
    // source file (resolveOutTarget), so it needs no outputFolder; an
    // explicit folder always wins, everything else keeps requiring one.
    if (!outputFolder && config.outputMode !== 'source') return;

    abortControllerRef.current?.abort();

    const abortController = new AbortController();
    abortControllerRef.current = abortController;
    const strategy = conflictStrategyRef.current;
    // Full paths (dir + name) of the targets the conflict sweep found —
    // 'source'-mode batches scatter across directories, so a bare-name list
    // could skip/rename the wrong job. Both the sweep and every membership
    // check below build keys through joinOutPath(resolveOutTarget(...)).
    const existing = existingFilesRef.current;
    // Tracked locally rather than read back from the outcomes state, since
    // state updates aren't visible synchronously within this same closure.
    // (Outcomes also carry prior runs' failures on retry — hadFailure must
    // describe *this* run only, to pick done vs error.)
    let hadFailure = false;

    // Provenance frontmatter for one job, composed at write time (never in
    // llm.ts) so the abort-salvage write gets it too. Each field is gated by
    // its own checkbox; `model` comes from the resolver matching the job's
    // pipeline (audio may run on a different provider than vision), and
    // `date` is captured at the moment of writing, not at run start.
    const frontmatterFor = (job: ConversionJob): string => {
      const fm = config.frontmatter;
      if (!fm?.enabled) return '';
      return buildFrontmatter({
        source: fm.source ? (job.sourcePath ?? job.filename) : undefined,
        model: fm.model
          ? (job.kind === 'audio' ? resolveAudioSettings(config).model : resolveVisionSettings(config).model)
          : undefined,
        date: fm.date ? new Date().toISOString() : undefined,
      });
    };

    // Conflict-safe output name for a job, shared by the success path and the
    // abort-partial path so the two can never drift apart.
    const targetNameFor = (job: ConversionJob, target: OutTarget): string =>
      strategy === 'rename' && existing.includes(joinOutPath(target.dir, target.mdName))
        ? timestampedMarkdownName(stripExtension(job.filename))
        : target.mdName;

    // Best-effort run log (lane G): one JSONL line per job that reaches a
    // converted (abort-salvage partials included, flagged `partial`) or
    // failed outcome; skipped jobs wrote nothing and are not logged. A
    // history failure only warns — it must never change a job's outcome.
    const logHistory = (
      job: ConversionJob,
      fields: Pick<ConversionHistoryEntry, 'output' | 'partial' | 'error'>,
    ): void => {
      window.electronAPI.appendHistory({
        ts: new Date().toISOString(),
        filename: job.filename,
        kind: job.kind,
        // Per-kind resolver, the same one the conversion ran through — an
        // audio row under a split provider must not claim the vision model.
        model: job.kind === 'audio'
          ? resolveAudioSettings(config).model
          : resolveVisionSettings(config).model,
        ...fields,
      }).catch((err: unknown) => {
        console.warn(`Failed to record conversion history for ${job.filename}:`, err);
      });
    };

    // Live-preview focus (the rule is explained at the runPool call below):
    // exactly one job — the lowest-index RUNNING one — may touch the
    // streaming panel, the list highlight, or the page progress at a time,
    // because the rAF chunk coalescer is a single shared slot. `focus.index`
    // is read (never captured) by every worker's gated helpers, so a
    // background job promoted on the focused job's completion starts
    // streaming the moment it is promoted. Per-run state: fresh closure per
    // handleConvert call, mutated only by this run's workers.
    const runningIndices = new Set<number>();
    const focus = { index: -1 };
    // Which job currently owns the live panel's split line (audio runs only).
    // Like `focus` it is per-run state read through the closure, never
    // captured — the duration probe and every delta check it before writing.
    const splitOwner = { index: -1 };
    const adoptFocus = (index: number) => {
      focus.index = index;
      splitOwner.index = -1;
      setCurrentFileIndex(index);
      // The preview is cleared at *adoption*, not at job start: a worker
      // that starts in the background must not wipe the focused job's text.
      setLiveOutputNow('');
      // D10: the waiting gap opens with the focus — cleared by the first
      // delta (handleStreamChunk) or authoritative write (setLiveOutputNow).
      setAwaitingFirstDelta(true);
      setAudioSplit(null);
    };
    const releaseFocus = (index: number) => {
      runningIndices.delete(index);
      if (focus.index !== index) return;
      let lowest = -1;
      for (const running of runningIndices) {
        if (lowest === -1 || running < lowest) lowest = running;
      }
      // The last job out leaves its finished text on screen — focus simply
      // goes idle until a new run adopts a job.
      if (lowest === -1) {
        focus.index = -1;
        // D10: no job holds the preview anymore — the waiting line must not
        // outlive the run's last focused job (the pool is settling; an abort
        // that streamed nothing would otherwise leave it hanging).
        setAwaitingFirstDelta(false);
      } else adoptFocus(lowest);
    };

    /**
     * Abort mid-file: the text streamed so far is still worth keeping, so it
     * gets written — preceded by any enabled frontmatter and flagged with
     * `interruptedNotice()` — under the same conflict-safe name the success
     * path would use. Counts as a converted outcome flagged `partial` — the
     * old counters' semantics. A failed write throws to the caller, which
     * then marks the job as failed instead.
     */
    const writeAbortedPartial = async (job: ConversionJob, target: OutTarget, partial: string) => {
      const text = frontmatterFor(job) + partial + interruptedNotice();
      const outputPath = joinOutPath(target.dir, targetNameFor(job, target));
      await window.electronAPI.writeFile(outputPath, text, {
        exclusive: strategy !== 'overwrite',
      });
      // Authoritative final value for this file: cancels queued deltas first
      // so a late rAF flush can't re-append text already included here. Only
      // while this job holds the preview — a background job's salvage must
      // not overwrite the focused job's text.
      if (focus.index === job.index) setLiveOutputNow(text);
      // D12: the salvaged text is the outcome's finalText — cached (capped)
      // exactly like the success write's, so a row click can show it.
      markRunOutcome(job.index, {
        status: 'converted',
        partial: true,
        outputPath,
        finalText: storeFinalText(text),
      });
      logHistory(job, { output: outputPath, partial: true });
    };

    // Read through the ref, not the state closure: a watch-folder event
    // appends entries and starts this scoped run in the SAME tick, before
    // React has committed the new batchFiles (mirrors conflictStrategyRef —
    // the manual paths arrive via effects well before any run starts).
    const batch = batchFilesRef.current;
    const jobs: ConversionJob[] = batch.length > 0
      ? batch.flatMap((file, index) => (file
        ? [{
          filename: file.filename,
          kind: (file.fileType === 'audio' ? 'audio' : 'document') as FileKind,
          index,
          loadPages: () => openPageSourceFromPath(file.filePath, file.fileType),
          sourcePath: file.filePath,
        }]
        : []))
      : currentFilename
        ? [{
          filename: currentFilename,
          kind: getFileKind(currentFilename),
          index: 0,
          // Builds a fresh source per run instead of reusing the preview's:
          // the worker disposes whatever it loads, yet the preview handle has
          // to survive its own conversion — and a new input dropped mid-run
          // (which disposes the preview) must not pull the ground out from
          // under a running conversion, which used to hold its own page
          // array. PDFs open their own lazy handle (must dispose — the
          // worker does); images/audio just re-wrap one constant data URI.
          loadPages: async (): Promise<PageSource> => {
            const previewSource = previewRef.current;
            if (!previewSource) {
              throw new Error('No file is loaded to convert.');
            }
            if (singlePdfFileRef.current) {
              return pageSourceFromPdfDoc(await openPdfDocument(singlePdfFileRef.current));
            }
            return singlePageSource(await previewSource.page(0));
          },
          // null (path-less drop / clipboard) → undefined → llm.ts keeps the
          // reserved base64 split-audio fallback instead of the path form.
          sourcePath: currentSourcePath ?? undefined,
        }]
        : [];

    // Retry scoping happens at construction — the pool run below is not forked.
    const activeJobs = onlyIndices
      ? jobs.filter((job) => onlyIndices.includes(job.index))
      : jobs;

    // Batch size K for this run comes from providerDefaults.concurrencyFor
    // (the single home of provider policy): hosted APIs take ~3 files in
    // flight, single-GPU local servers stay serial. An audio job in the batch
    // also pulls in the *resolved audio* provider's limit, so a
    // hosted-vision + local-audio batch caps at the local server's 1 instead
    // of jamming one GPU with concurrent transcriptions.
    let concurrency = concurrencyFor(resolveVisionSettings(config).provider);
    if (activeJobs.some((job) => job.kind === 'audio')) {
      concurrency = Math.min(concurrency, concurrencyFor(resolveAudioSettings(config).provider));
    }

    setIsProcessing(true);
    setError(null);
    setBatchStatus('processing');
    // A full run gets a fresh slot per job (single-file mode: one slot at
    // index 0). A retry leaves converted/skipped badges where they are and
    // only re-queues the retried slots — clearing their stale error.
    //
    // D10: the same base seeds the run-local tally (`runTally`) — the mirror
    // every mark below updates ALONGSIDE the state (markRunOutcome), so the
    // run-end feedback (summary toast, watch notification, last-auto-run
    // line) has exact totals synchronously when the pool settles, before
    // React has committed the final marks. Reading the `outcomes` state at
    // that moment would report the PREVIOUS run; the retry base reads the
    // committed-outcomes mirror (outcomesRef), which at run start IS the
    // committed state (handleConvert deliberately does not depend on the
    // state itself). A watch event arriving mid-run grows the state array
    // (mergePathsIntoBatch) but not this mirror — those extra slots are
    // pending, never marked by this run, and outcomeTotals ignores them, so
    // the totals stay exact.
    const requeuePatch: OutcomePatch = {
      status: 'pending', error: undefined, partial: undefined,
      // D12: stale output data must not survive a requeue — a retried slot
      // only shows a file/text once THIS run has written it.
      outputPath: undefined, finalText: undefined,
    };
    const runTally: { list: JobOutcome[] } = {
      list: onlyIndices
        ? markOutcomes(outcomesRef.current, onlyIndices, requeuePatch)
        : createOutcomes(batch.length > 0 ? batch.length : currentFilename ? 1 : 0),
    };
    if (onlyIndices) {
      setOutcomes((prev) => markOutcomes(prev, onlyIndices, requeuePatch));
    } else {
      setOutcomes(runTally.list);
    }
    const markRunOutcome = (index: number, patch: OutcomePatch): void => {
      runTally.list = markOutcome(runTally.list, index, patch);
      setOutcomes((prev) => markOutcome(prev, index, patch));
    };

    /**
     * D10 run-end feedback — fired synchronously where the pool settles, so
     * the exact totals come from the run-local tally instead of uncommitted
     * state. ONE summary toast per run (done → polite status, error → alert;
     * a fatal message wins over the totals), plus — for a WATCH run only —
     * the unattended pair: the StatusBar's persistent last-auto-run line and
     * an OS notification. The notification and the line share the fixed
     * "N converted, M failed" format and fire only when the run actually
     * converted or failed something (an all-skipped run has no report worth
     * interrupting for). The notification is best-effort by contract
     * (types.ts): a failure logs, never changes the run; the electronAPI
     * guard keeps the path inert outside Electron (unit tests).
     */
    const reportRunEnd = (outcome: 'done' | 'error', fatal: string | null): void => {
      const totals = outcomeTotals(runTally.list);
      const text = fatal ?? runTotalsText(totals) ?? 'Done — no files converted';
      pushRunToast(fatal !== null || hadFailure ? 'alert' : 'status', text);
      if (!isWatchRun || totals.converted + totals.failed === 0) return;
      setLastWatchRun({ at: Date.now(), converted: totals.converted, failed: totals.failed });
      const title = outcome === 'done' ? 'Conversion finished' : 'Conversion finished with errors';
      if (typeof window.electronAPI !== 'undefined') {
        void window.electronAPI
          .notify(title, watchRunText(totals.converted, totals.failed))
          .catch((err: unknown) => {
            console.warn('Failed to raise the watch-run notification:', err);
          });
      }
    };

    // Usage is run-wide now (see handleUsage): reset once here, not per file.
    setUsageInfo(null);
    setLiveOutputNow('');
    // D12: a row view open from the previous run must not outrank this run's
    // stream — the panel shows the run from here.
    setRowView(null);
    // Fresh run: drop the last run's split line and hand the live panel's
    // elapsed clock a new key so it restarts at 00:00 (the clock resets by
    // remount, which is why this adds no new set-state-in-effect warning).
    setAudioSplit(null);
    setRunId((n) => n + 1);
    // D10: the waiting gap opens with the first focus adoption, not with the
    // run — a stale true from a previous run must not pre-mark this one.
    setAwaitingFirstDelta(false);

    /**
     * Convert exactly one job: the old sequential for-of's per-iteration body,
     * moved verbatim. Pages of one file stay strictly sequential (one request
     * per page, results concatenated with PAGE_SEPARATOR, the worker owns and
     * disposes its own PageSource), and every outcome mark goes through the
     * functional setOutcomes, so concurrent workers can't clobber each other's
     * slots. Only two kinds of edit: `break` became `return` (the pool drains
     * the queue instead of a loop breaking out of it), and every live-preview
     * /progress touch goes through the focus-gated helpers below.
     */
    const runJob = async (job: ConversionJob): Promise<void> => {
      if (abortController.signal.aborted) return;

      // Where this job's .md lands, resolved per job: a 'source'-mode batch
      // scatters across directories, so every membership check and write
      // below uses this job's own target — never a shared folder + name.
      // Resolution failure (path-less source in 'source' mode, or no folder
      // outside it) is a per-job failure carrying resolveOutTarget's
      // user-facing message, raised before focus/streaming state is touched.
      let target: OutTarget;
      try {
        target = resolveOutTarget({
          filename: job.filename,
          sourcePath: job.sourcePath,
          config,
          outputFolder,
        });
      } catch (err: unknown) {
        const message = err instanceof Error ? err.message : `Could not resolve an output path for ${job.filename}`;
        console.error(`Failed to resolve output path for ${job.filename}:`, err);
        markRunOutcome(job.index, { status: 'failed', error: message });
        logHistory(job, { error: message });
        hadFailure = true;
        return;
      }

      // A skipped file never enters 'running' and never takes the focus.
      // Keys are full paths (exactly what the runWithConflictCheck sweep
      // stored), so same-named outputs in different source directories
      // can't collide.
      if (strategy === 'skip' && existing.includes(joinOutPath(target.dir, target.mdName))) {
        markRunOutcome(job.index, { status: 'skipped' });
        return;
      }

      runningIndices.add(job.index);
      if (focus.index === -1 || job.index < focus.index) adoptFocus(job.index);
      setOutcomes((prev) => markOutcome(prev, job.index, { status: 'running' }));

      // The chunk coalescer, the preview panel and the progress bar are all
      // single slots: only the focused job reaches them, background workers
      // stream into a no-op (see the focus machinery earlier in this
      // callback).
      const focused = () => focus.index === job.index;
      const showChunk = (chunk: string) => {
        if (focused()) handleStreamChunk(chunk);
      };
      const showOutput = (text: string) => {
        if (focused()) setLiveOutputNow(text);
      };
      const showProgress = (current: number, total: number) => {
        if (focused()) handleAudioProgress(current, total);
      };

      // Declared outside the try so the catch and the abort-return can still
      // reach whatever streamed before the abort.
      let result = '';

      try {
        const source = await job.loadPages();
        try {
          // No per-file usage reset anymore — usageInfo is run-wide now
          // (reset once at the top of the run) — and no per-file preview
          // clear either: this job's text was cleared when it adopted the
          // focus, or will be when it is promoted to it.

          if (job.kind === 'audio') {
            // Audio isn't paginated: the old showProgress(1, 1) pinned the
            // panel bar at 100% the moment the job started — minutes before
            // the first token, it read as *complete*. {0, 0} is the neutral
            // state (LiveOutputPanel renders no bar/label below total > 1);
            // the ffmpeg-chunked path inside convertAudioToMarkdown calls
            // onProgress(n, N) with real totals and that display keeps
            // working untouched.
            showProgress(0, 0);
            // A long recording's wait has a silent first act: ffmpeg
            // segments/transcodes the file before the first request leaves.
            // Make it visible — focus-gated like every other single-slot
            // UI touch — by claiming the split line and probing the
            // duration best-effort; the App-level onSplitProgress
            // subscription feeds outSeconds afterwards.
            if (focused() && job.sourcePath && typeof window.electronAPI !== 'undefined') {
              splitOwner.index = job.index;
              setAudioSplit({ totalSeconds: null, outSeconds: 0 });
              window.electronAPI.getAudioDuration(job.sourcePath)
                .then((totalSeconds) => {
                  // Probe failure (null) or a focus switch since: leave the
                  // numbers-less 'Splitting recording…' line as-is.
                  if (totalSeconds === null || splitOwner.index !== job.index) return;
                  setAudioSplit((prev) => (prev ? { ...prev, totalSeconds } : prev));
                })
                .catch(() => {
                  // Best-effort probe; never fails the job.
                });
            }
            // The first streamed delta ends the silent phase the split line
            // describes (chunks only POST after ffmpeg finished) — retire
            // the line. Re-setting the same null is a React bail, not a
            // re-render, so this costs nothing per token.
            const showAudioChunk = (chunk: string) => {
              if (focused() && splitOwner.index === job.index) {
                splitOwner.index = -1;
                setAudioSplit(null);
              }
              showChunk(chunk);
            };
            result = await convertAudioToMarkdown(
              config,
              await source.page(0),
              getAudioMimeType(job.filename),
              showAudioChunk,
              abortController.signal,
              handleUsage,
              showProgress,
              job.sourcePath,
            );
            showOutput(result);
          } else {
            showProgress(1, source.count);
            // One request per page, deliberately — sending a whole document
            // at once would exhaust a local model's context. Do not batch
            // these. Each page also only exists as a data URI for the
            // duration of its own request: the source renders on demand and
            // the binding is overwritten next iteration, so a long PDF
            // costs O(1 page) of memory instead of every page at once.
            // Batch concurrency is file-level only — this page loop never
            // overlaps, focused or not.
            for (let p = 0; p < source.count; p++) {
              if (abortController.signal.aborted) break;

              showProgress(p + 1, source.count);

              const pageUri = await source.page(p);
              result += await convertImageToMarkdown(
                config,
                pageUri,
                showChunk,
                abortController.signal,
                handleUsage,
              );

              if (p < source.count - 1) result += PAGE_SEPARATOR;

              showOutput(result);
            }
          }

          if (abortController.signal.aborted) {
            // Aborting used to throw this file's accumulated text away; keep
            // it instead, flagged as partial. Nothing streamed (e.g. an
            // abort before the first token) still writes nothing, as before.
            // A failed partial write falls to the catch below, which counts
            // the job as failed — it retries the write, then ends this
            // worker.
            if (result) {
              await writeAbortedPartial(job, target, result);
            }
            return;
          }

          // An empty result used to fall through every branch: not written,
          // not counted as converted, not counted as failed — the file
          // simply vanished from the summary. Treat it as a failure instead.
          if (!result) {
            throw new Error(`No text was produced for ${job.filename}`);
          }

          const targetName = targetNameFor(job, target);
          const outputPath = joinOutPath(target.dir, targetName);
          const fullText = frontmatterFor(job) + result;

          // Always awaited inside this try/catch: a failed write must land
          // as a failed outcome, never silently count as converted.
          // Exclusive unless the user explicitly chose 'overwrite': the
          // fileExists conflict check ran *before* conversion, so a file can
          // appear at this path during the LLM round-trip (TOCTOU) — fail
          // the job on EEXIST instead of clobbering it. 'rename' already
          // picked a timestamped name, so an EEXIST under it is a genuine
          // race. `frontmatterFor` is '' unless frontmatter is enabled, so
          // default output stays byte-identical to before the feature.
          await window.electronAPI.writeFile(outputPath, fullText, {
            exclusive: strategy !== 'overwrite',
          });
          // D12: the outcome carries the written path and (capped) final
          // text — "Show in folder" and the row-click panel view read them.
          markRunOutcome(job.index, { status: 'converted', outputPath, finalText: storeFinalText(fullText) });
          logHistory(job, { output: outputPath });
        } finally {
          // Free this file's pages the moment its work is done — success,
          // abort-return or failure alike — so a batch never accumulates one
          // open document per processed PDF (with K>1, one per in-flight
          // worker). Teardown must not reclassify a converted file, so
          // errors are logged, not thrown.
          if (source.dispose) {
            await source.dispose().catch((disposeErr) => {
              console.error(`Failed to release pages for ${job.filename}:`, disposeErr);
            });
          }
        }
      } catch (err: unknown) {
        const message = err instanceof Error ? err.message : 'An unknown error occurred';
        console.error(`Failed to convert ${job.filename}:`, err);
        if (abortController.signal.aborted && result) {
          // The abort rejection threw out of the request while this file
          // still had streamed text — salvage it as a partial file rather
          // than losing it to a failed outcome. Only a failed partial write
          // counts as a failure; either way this worker is done, and the
          // pool's abort check keeps it from pulling another job.
          try {
            await writeAbortedPartial(job, target, result);
          } catch (writeErr: unknown) {
            console.error(`Failed to write partial output for ${job.filename}:`, writeErr);
            markRunOutcome(job.index, { status: 'failed', error: message });
            // The salvage write threw, so writeAbortedPartial logged nothing —
            // this is the job's outcome line.
            logHistory(job, { error: message });
            hadFailure = true;
          }
          return;
        }
        // The per-file error lives on the outcome (badge tooltip, and the
        // input to 'Retry failed only') — not in the app-wide `error`
        // string, so the status bar can show the run summary instead of
        // the last raw message.
        markRunOutcome(job.index, { status: 'failed', error: message });
        logHistory(job, { error: message });
        hadFailure = true;
      } finally {
        // Always free the running slot — and hand the preview to the lowest
        // still-running job when this worker held the focus.
        releaseFocus(job.index);
      }
    };

    // ── Batch concurrency (PLAN P1) ─────────────────────────────────────────
    // K comes from providerDefaults.concurrencyFor (computed above): hosted
    // APIs fan a batch out to 3 files, single-GPU local servers (and any
    // batch containing audio on such a server) stay at 1 — and runPool's
    // limit=1 lane is exactly the old sequential for-of over activeJobs, so
    // local providers see zero behavioral change. Pages of one file stay
    // strictly sequential inside runJob regardless of K.
    //
    // Focus rule: the rAF chunk coalescer, the preview panel, the list
    // highlight and the progress bar are single shared slots, so exactly one
    // job streams at a time — the lowest-index RUNNING one. runJob registers
    // itself in runningIndices and adopts the focus when it is the lowest
    // (preview cleared at *adoption*, never at background job start); when
    // the focused job finishes, releaseFocus promotes the lowest job still
    // running. Deltas from non-focused workers are dropped rather than
    // interleaved into a panel that would scramble them.
    try {
      await runPool(activeJobs, concurrency, runJob, abortController.signal);

      if (abortController.signal.aborted) {
        setBatchStatus('error');
        // D10: no completion feedback on an abort — the user just pressed it,
        // and the status bar already carries the salvaged partials' summary.
        // The watch flag was consumed at entry, so nothing leaks either.
      } else {
        // A failure shouldn't leave the Convert button permanently disabled
        // (batchStatus === 'done' disables it) — falling back to 'error' lets
        // the user retry immediately instead of reloading the file(s).
        const outcome = hadFailure ? 'error' : 'done';
        setBatchStatus(outcome);
        conflictStrategyRef.current = null;
        setExistingFiles([]);
        reportRunEnd(outcome, null);
      }
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : 'An unknown error occurred';
      if (message !== 'The operation was aborted') {
        setError(message);
        setBatchStatus('error');
        // D10: the run-level fatal — the toast carries the message itself,
        // which beats any totals for a run that never got going; a watch run
        // still gets its notification pair (the report is the point of the
        // unattended mode).
        reportRunEnd('error', message);
      }
    } finally {
      setIsProcessing(false);
      setConvertingPage(null);
      // The run is over — the split line must not outlive it (late split
      // ticks then bail in the subscription, which only patches a live slot).
      setAudioSplit(null);
      abortControllerRef.current = null;
      // Anything still 'running' here (an abort that streamed nothing, or an
      // unexpected throw outside the pool workers) wrote nothing and counted
      // as nothing before R2 — badge it back to pending rather than a spinner
      // that spins forever.
      setOutcomes((prev) => prev.map((o) => (o.status === 'running' ? { status: 'pending' as const } : o)));
    }
  }, [
    config, outputFolder, currentFilename, currentSourcePath,
    openPageSourceFromPath, handleStreamChunk, handleUsage, handleAudioProgress,
    setLiveOutputNow, pushRunToast,
  ]);

  const handleAbort = useCallback(() => {
    abortControllerRef.current?.abort();
  }, []);

  const handleOpenFolder = useCallback(async () => {
    if (!outputFolder) return;
    try {
      await window.electronAPI.openFolder(outputFolder);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to open output folder');
    }
  }, [outputFolder]);

  /**
   * D12: the live panel's "Show in folder" — reveal the written `.md` in the
   * OS file manager (the frozen `show-in-folder` channel; a stale path
   * resolves silently main-side, so only an unsafe path or a failed reveal
   * lands in the error line).
   */
  const handleShowInFolder = useCallback(async (path: string) => {
    try {
      await window.electronAPI.showInFolder(path);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to show the file in its folder');
    }
  }, []);

  /**
   * The shared conflict-check flow (R2): sweep the targets this run would
   * write for existing .md files, then start immediately or hand off to the
   * conflict dialog. `indices` scopes both the sweep and the run — the
   * plain Convert button passes nothing, 'Retry failed only' passes the
   * failed job indices. When the dialog opens, the scoping rides in
   * retryIndicesRef because startWithStrategy fires before state is visible.
   *
   * Each entry resolves through resolveOutTarget before checking, so a
   * 'source'-mode batch sweeps each file's own directory (keys are full
   * paths, deduplicated — the same keys runJob's skip/rename checks use).
   * Like handleConvert, a 'source' run needs no outputFolder; anything else
   * still refuses to start without one.
   */
  const runWithConflictCheck = useCallback(async (indices?: number[]) => {
    if (typeof window.electronAPI === 'undefined') return;
    if (!config) return;
    if (!outputFolder && config.outputMode !== 'source') return;

    retryIndicesRef.current = indices ?? null;

    const sources: Array<{ index: number; filename: string; sourcePath?: string }> =
      batchFilesRef.current.length > 0
        ? batchFilesRef.current.flatMap((f, i) => (f ? [{ index: i, filename: f.filename, sourcePath: f.filePath }] : []))
        : currentFilename
          ? [{ index: 0, filename: currentFilename, sourcePath: currentSourcePath ?? undefined }]
          : [];

    const sweepPaths = new Set<string>();
    for (const s of sources) {
      if (indices && !indices.includes(s.index)) continue;
      try {
        const target = resolveOutTarget({
          filename: s.filename,
          sourcePath: s.sourcePath,
          config,
          outputFolder,
        });
        sweepPaths.add(joinOutPath(target.dir, target.mdName));
      } catch {
        // No target to check (path-less source in 'source' mode) — nothing
        // can exist at a path we can't name. runJob fails the job with
        // resolveOutTarget's own message when the run starts.
      }
    }

    const existing: string[] = [];
    for (const path of sweepPaths) {
      if (await window.electronAPI.fileExists(path)) {
        existing.push(path);
      }
    }

    if (existing.length > 0) {
      setExistingFiles(existing);
      setShowConflictDialog(true);
      return;
    }

    await handleConvert(undefined, indices);
  }, [config, outputFolder, currentFilename, currentSourcePath, handleConvert]);

  // ── Watch-folder auto-run (lane G) ───────────────────────────────────────
  const watchFolderSetting = config?.watchFolder?.trim() || null;
  // The indicator's condition: folder configured, somewhere to write, and
  // the session neither stopped nor failed to start. (The watcher itself is
  // owned by the main process; this mirrors when the effect above runs it.)
  const watching = !!watchFolderSetting && !!outputFolder && !watchPaused && !watchStartError;
  // One-line status note for the watch states the user must see: a watch
  // with nowhere to write (silent, explained) or a watcher that failed to
  // start. Stopped sessions need no note — the user just pressed Stop.
  const watchNote = !watchFolderSetting
    ? null
    : watchStartError
      ? `Watch folder failed: ${watchStartError}`
      : (!outputFolder && !watchPaused)
        ? 'Watch folder set — choose an output folder in Settings to auto-convert new files'
        : null;

  /**
   * One scoped watch run: the same conflict-check → pool path as manual
   * Convert, restricted to the indices the event just added. The active
   * flag is cleared by the batchStatus transition below (the run actually
   * finishing) or by dialog dismissal — a conflict surfaced by a watch run
   * opens the very same modal, and the user's answer decides the run.
   */
  const startWatchRun = useCallback((indices: number[]) => {
    watchRunActiveRef.current = true;
    // D10: marks this run's completion as one that owes the unattended
    // report (notification + last-auto-run line). handleConvert consumes it
    // at entry; dismissConflictDialog clears it if the run is dropped.
    watchRunPendingRef.current = true;
    void runWithConflictCheck(indices).catch((err: unknown) => {
      console.warn('Watch-folder run failed:', err);
      watchRunActiveRef.current = false;
      watchRunPendingRef.current = false;
    });
  }, [runWithConflictCheck]);

  /**
   * `folder-files` handler: merge, then start a scoped run — or queue the
   * indices if any run (watch- or user-started) is in flight. Queuing keeps
   * the files visible in the batch list; nothing is lost, the drain effect
   * below picks them up when the current run lands.
   */
  const handleFolderFiles = useCallback((paths: string[]) => {
    const indices = mergePathsIntoBatch(paths);
    if (indices.length === 0) return;
    if (watchRunActiveRef.current || batchStatusRef.current === 'processing') {
      watchQueueRef.current.push(...indices);
      console.log(`Watch folder: ${indices.length} new file(s) queued — a run is already in progress`);
      return;
    }
    startWatchRun(indices);
  }, [mergePathsIntoBatch, startWatchRun]);

  // Subscribe once with a ref hop so watcher events don't churn the IPC
  // subscription every time a handler's identity changes.
  const folderFilesHandlerRef = useRef(handleFolderFiles);
  useEffect(() => {
    folderFilesHandlerRef.current = handleFolderFiles;
  }, [handleFolderFiles]);

  useEffect(() => {
    if (typeof window.electronAPI === 'undefined') return;
    return window.electronAPI.onFolderFiles((paths) => folderFilesHandlerRef.current(paths));
  }, []);

  // ffmpeg split/transcode progress: fires ~1/s while ffmpeg is segmenting a
  // long recording (audio runs only). Feeds ONLY the outSeconds of the
  // audioSplit slot set by the focused audio job — with no tracked split
  // (null slot) the updater returns the previous value unchanged, so React
  // bails and a stray tick costs no re-render.
  useEffect(() => {
    if (typeof window.electronAPI === 'undefined') return;
    return window.electronAPI.onSplitProgress((progress) => {
      setAudioSplit((prev) => (prev ? { ...prev, outSeconds: progress.outSeconds } : prev));
    });
  }, []);

  // Drain after a run lands (done/error — whether it was the watch run, a
  // queued one, or a manual one; only one run can be in flight, so this is
  // also the one-watch-run-at-a-time guarantee). The sync effect above has
  // already mirrored batchStatus by the time this runs.
  useEffect(() => {
    if (batchStatus !== 'done' && batchStatus !== 'error') return;
    watchRunActiveRef.current = false;
    const queued = [...new Set(watchQueueRef.current)];
    if (queued.length === 0) return;
    watchQueueRef.current = [];
    startWatchRun(queued);
  }, [batchStatus, startWatchRun]);

  // Watch session lifecycle: on while Settings has a watchFolder AND an
  // outputFolder (a watch run with nowhere to write is a note, not a run),
  // off when either goes away or the session Stop button paused it. The
  // cancelled flag covers a re-run while watch-folder is still in flight:
  // whichever watcher the main process ends up owning, the losing one
  // closes itself.
  useEffect(() => {
    if (typeof window.electronAPI === 'undefined') return;
    if (!watchFolderSetting || !outputFolder || watchPaused) return;
    const api = window.electronAPI;
    let replaced = false;
    api.watchFolder(watchFolderSetting)
      .then(() => {
        if (replaced) {
          void api.unwatchFolder().catch(() => {});
          return;
        }
        setWatchStartError(null);
      })
      .catch((err: unknown) => {
        if (replaced) return;
        const message = err instanceof Error ? err.message : 'Failed to watch folder';
        console.warn('Watch folder start failed:', err);
        setWatchStartError(message);
      });
    return () => {
      replaced = true;
    };
  }, [watchFolderSetting, outputFolder, watchPaused]);

  // Pause this session only — never clear config.watchFolder (Settings owns
  // it); the next Settings save or app restart resumes the watch.
  const handleStopWatch = useCallback(() => {
    setWatchPaused(true);
    if (typeof window.electronAPI !== 'undefined') {
      window.electronAPI.unwatchFolder().catch((err: unknown) => {
        console.warn('Failed to stop watch folder:', err);
      });
    }
  }, []);

  const handleConvertWithFolder = useCallback(
    () => runWithConflictCheck(),
    [runWithConflictCheck],
  );

  const handleRetryFailed = useCallback(() => {
    const indices = retryableIndices(outcomes);
    if (indices.length > 0) void runWithConflictCheck(indices);
  }, [outcomes, runWithConflictCheck]);

  // Stable so ConfigPanel's Esc-key effect doesn't re-attach on every App render.
  const closeConfig = useCallback(() => setShowConfig(false), []);

  const handleConfigSaved = useCallback(async (savedConfig: AppConfig) => {
    try {
      await saveConfig(savedConfig);
      setConfig(savedConfig);
      // D11: a Settings save IS an explicit configuration — the file config
      // now exists, so the first-run setup state must never return, even if
      // this save (or a later one) keeps the provider loadConfig once
      // defaulted to. On the next launch the file branch reports 'file'.
      setConfigSource('file');
      setShowConfig(false);
      // A Settings save is the resume signal for a session StatusBar had
      // paused (Stop never touches config.watchFolder itself).
      setWatchPaused(false);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to save configuration');
    }
  }, []);

  // Opens a lazy preview source for the clicked entry — a PDF is parsed, not
  // rasterized; ImagePreview renders only the page on display (page 0 at
  // first) instead of the whole document. replacePreview disposes the
  // previously selected entry's source.
  const handleSelectBatchFile = useCallback(async (index: number) => {
    const file = batchFiles[index];
    if (!file) return;

    const seq = ++selectSeqRef.current;
    setCurrentFileIndex(index);
    try {
      const source = await openPageSourceFromPath(file.filePath, file.fileType);
      if (seq !== selectSeqRef.current) {
        // A newer click won while this was loading — drop this handle rather
        // than leak it or show the wrong file.
        if (source.dispose) {
          source.dispose().catch((err) => console.error('Failed to dispose page source:', err));
        }
        return;
      }
      replacePreview(source);
      setCurrentPage(0);
    } catch (err: unknown) {
      if (seq !== selectSeqRef.current) return;
      setError(err instanceof Error ? err.message : 'Failed to load file preview');
    }
  }, [batchFiles, openPageSourceFromPath, replacePreview]);

  /**
   * D12: batch row click. On top of the existing selection semantics
   * (handleSelectBatchFile — highlight + source preview), a CONVERTED row
   * opens its written output in the live panel from the outcome's cached
   * finalText (or the overflow notice when the text exceeded the cap; the
   * Show-in-folder affordance still works there). Clicking the row already
   * viewed collapses the view again. While any run is in flight rows only
   * select — the stream owns the panel, never a click.
   */
  const handleSelectRow = useCallback((index: number) => {
    const running = isProcessing || batchStatus === 'processing';
    const file = batchFiles[index];
    const outcome = outcomes[index];
    if (!running && file && outcome?.status === 'converted' && outcome.outputPath) {
      if (rowView?.index === index) {
        setRowView(null);
      } else {
        setRowView({
          index,
          filename: file.filename,
          text: outcome.finalText ?? FINAL_TEXT_OVERFLOW_NOTICE,
          outputPath: outcome.outputPath,
        });
      }
    } else if (rowView) {
      // Selecting anything else ends the row view too — leaving another
      // file's output up while a different row is selected would lie.
      setRowView(null);
    }
    void handleSelectBatchFile(index);
  }, [isProcessing, batchStatus, batchFiles, outcomes, rowView, handleSelectBatchFile]);

  /**
   * D6 (Delete key) + D13 (the row's × control) — ONE removal path, so the two
   * controls cannot drift. Delete removes the selected batch row (the keydown
   * listener only fires this while a row holds focus — see the targetIsBatchRow
   * gate in utils/hotkeys); the × names its own row. Outcomes are index-aligned
   * with the rows, so the badge slot is spliced at the same index or every
   * remaining badge would sit on the wrong file. The clamped successor row
   * inherits the selection and — because handleSelectBatchFile keeps "the
   * preview mirrors the selection" (and Clear's visibility keys off it) — its
   * page source loads under the same stale-click guard. Deleting the last row
   * falls back to the full teardown a Clear runs. Note: focus lands on <body>
   * afterwards (the focused row is gone) — inherent to removing the focused
   * element; arrows/click re-focus a row, and D2's row handlers pick it up
   * there. The × path hands focus to the successor itself (BatchFileList owns
   * that, the index being a DOM concern of the list).
   *
   * D13 widens it past the Delete gate in one way: an INVALID row (null entry)
   * is removable too, because the × is the only way to get a failed-to-load
   * entry out of the list. The Delete chord can never reach one (canDeleteShortcut
   * requires a valid selection), so its behaviour is unchanged.
   */
  const handleRemoveRow = useCallback((index: number) => {
    // The ref, not the state closure: a watch-folder append updates the ref
    // in the same tick it queues the state (mergePathsIntoBatch), so the
    // delete always sees the latest batch.
    const files = batchFilesRef.current;
    if (index < 0 || index >= files.length) return;

    const nextFiles = files.filter((_, i) => i !== index);
    // Sync mirror before the state commit — the same pattern
    // mergePathsIntoBatch uses — so the preview load below (and anything
    // else reading the ref in this tick) sees the shortened batch.
    batchFilesRef.current = nextFiles;
    setBatchFiles(nextFiles);
    setOutcomes((prev) => prev.filter((_, i) => i !== index));
    // D12's row view holds a batch INDEX: the viewed row going away closes the
    // panel, and rows removed before it shift that index onto a different file
    // (the snapshot text/outputPath stay valid — only the highlight would lie).
    setRowView((prev) => {
      if (!prev) return prev;
      if (prev.index === index) return null;
      return prev.index > index ? { ...prev, index: prev.index - 1 } : prev;
    });

    if (nextFiles.length === 0) {
      // Last row gone: the teardown a full Clear runs, plus the selection
      // reset handleFilesSelected would do.
      resetConversionState();
      setCurrentFileIndex(0);
      setCurrentFilename(null);
      return;
    }

    const nextIndex = Math.min(index, nextFiles.length - 1);
    setCurrentFileIndex(nextIndex);
    const nextFile = nextFiles[nextIndex];
    if (!nextFile) {
      // The successor is an invalid row: nothing to preview — dispose the
      // removed row's source instead of holding a handle for a file that
      // is no longer in the batch.
      replacePreview(null);
      return;
    }
    // Mirror handleSelectBatchFile's load for the new selection (identical
    // seq guard: a newer click or delete must win over this late open).
    const seq = ++selectSeqRef.current;
    openPageSourceFromPath(nextFile.filePath, nextFile.fileType)
      .then((source) => {
        if (seq !== selectSeqRef.current) {
          if (source.dispose) {
            source.dispose().catch((err) => console.error('Failed to dispose page source:', err));
          }
          return;
        }
        replacePreview(source);
        setCurrentPage(0);
      })
      .catch((err: unknown) => {
        if (seq !== selectSeqRef.current) return;
        setError(err instanceof Error ? err.message : 'Failed to load file preview');
      });
  }, [resetConversionState, openPageSourceFromPath, replacePreview]);

  const handleDeleteSelectedRow = useCallback(
    () => handleRemoveRow(currentFileIndex),
    [handleRemoveRow, currentFileIndex],
  );

  const dismissConflictDialog = useCallback(() => {
    // Dismissing a watch run's dialog drops that run — its entries stay in
    // the batch for a manual Convert — but events queued BEHIND the modal
    // still deserve their shot, so drain them now: the modal is down and
    // the batch is not processing (a dialog only ever opens pre-run).
    const wasWatchRun = watchRunActiveRef.current;
    watchRunActiveRef.current = false;
    // D10: the dropped run never reaches handleConvert, so it never consumes
    // the flag — clear it here or the NEXT run would report as a watch run.
    watchRunPendingRef.current = false;
    setShowConflictDialog(false);
    conflictStrategyRef.current = null;
    retryIndicesRef.current = null;
    setExistingFiles([]);
    if (wasWatchRun) {
      const queued = [...new Set(watchQueueRef.current)];
      if (queued.length > 0) {
        watchQueueRef.current = [];
        startWatchRun(queued);
      }
    }
  }, [startWatchRun]);

  const startWithStrategy = useCallback((strategy: ConflictStrategy) => {
    conflictStrategyRef.current = strategy;
    setShowConflictDialog(false);
    // Whatever runWithConflictCheck queued: the failed indices on a scoped
    // retry, null on a plain Convert run.
    void handleConvert(undefined, retryIndicesRef.current ?? undefined);
  }, [handleConvert]);

  const hasPreview = preview !== null;
  const hasBatchFiles = batchFiles.length > 0;
  // D13: App's own browse dialog (hooks/useMediaFilePicker) covers the views
  // where the uploader — and with it the app's only dropzone input — is NOT
  // mounted: a batch or a preview is showing. Read at render (state, not a
  // ref) so the shortcut effect below can list it as a dependency; the
  // uploader's ref stays an event-time read, as it has always been.
  const appPickerShowing = hasBatchFiles || hasPreview;
  // D6: the ⌘-vs-Ctrl decision (chords AND the glyphs StatusBar/ImageUploader
  // render) routes through utils/platformGlyphs — one home, never two opinions.
  const isMac = isDarwin(window.electronAPI?.platform);
  // D8: the OS draws the caption buttons only where a live window-controls
  // overlay reports visible; everywhere else (and on macOS, which never draws
  // the custom cluster anyway) the fallback below stands in.
  const titleBarOverlayVisible = useTitleBarOverlayVisible(!isMac);

  // ── D11: setup state and the ONE convert gate ──────────────────────────────
  // The phantom defaults config ('defaults') boots the app but is not a
  // choice anyone made — that distinction is what separates a configured run
  // from a first run. isSetup swaps the setup view in for the upload
  // dropzone and flips ConfigPanel's seeding to "nothing configured yet";
  // `configured` feeds the status bar's (no longer dead) setup branch.
  const isSetup = configSource === 'defaults';
  const configured = config !== null && (configSource === 'environment' || configSource === 'file');

  const isRunning = isProcessing || batchStatus === 'processing';

  // THE convert gate — previously mirrored independently in StatusBar's
  // button and D6's shortcut flag. A null reason means Convert is enabled;
  // non-null means the command-bar button is aria-disabled with this text as
  // its visible + aria-described explanation, and the Ctrl/⌘+Enter chord is
  // inert. The conditions carry StatusBar's old Convert `disabled` exactly:
  // configured + something loaded + a writable target + not done. ('error'
  // deliberately does NOT disable — an immediate retry after a failure is
  // intended.)
  const convertBlocked: string | null = !configured
    ? 'Connect a model in Settings to get started.'
    : !(hasPreview || hasBatchFiles)
      ? 'Load files to convert — drop, paste or browse for images, PDFs or recordings.'
      : !outputFolder && config?.outputMode !== 'source'
        ? 'Set an output folder in Settings, or choose to save next to each source file.'
        : batchStatus === 'done'
          ? 'Conversion finished — load new files to convert again.'
          : null;
  const canConvertShortcut = convertBlocked === null && !isRunning;
  const runningRowProgress = useMemo<RunningRowProgress | null>(() => {
    // App tracks exactly ONE progress slot: the focused job's convertingPage
    // (background workers stream into a no-op by design, and nothing per-job
    // exists to thread through runPool). So the focused running row is the only
    // one that can be determinate; the rest get the indeterminate line.
    if (!isRunning) return null;
    if (outcomes[currentFileIndex]?.status !== 'running') return null;
    return {
      index: currentFileIndex,
      current: convertingPage?.current ?? 0,
      total: convertingPage?.total ?? 0,
    };
  }, [isRunning, outcomes, currentFileIndex, convertingPage]);
  // Delete's gate: a valid row is selected AND no run is in flight —
  // removing a row mid-run would shift the indices the running jobs mark
  // their outcomes under.
  const canDeleteShortcut = hasBatchFiles
    && batchFiles[currentFileIndex] != null
    && !isProcessing
    && batchStatus !== 'processing';

  // ── D6: the ONE global keyboard-shortcut listener ────────────────────────
  // Window-level keydown, attached once per gate-value change (the values
  // below are primitives/handlers, so streaming chunks — which re-render
  // App per rAF flush but don't change any of them — never re-attach it).
  // The listener decides NOTHING itself: DOM facts (dialog open? target
  // editable? target inside a batch row?) are computed here, the chord →
  // action decision lives in the pure utils/hotkeys module, and the DOM
  // handles (picker, zoom) are read from refs at event time — the same
  // stale-closure discipline the conflict refs use.
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      // A component-local handler that already claimed the key wins
      // (react-dropzone's root Enter/Space, the D2 arrow handlers, the
      // dialog's Escape veto — none of them overlap the chord set, but
      // the precedence rule is the contract).
      if (event.defaultPrevented) return;

      const target = event.target instanceof Element ? event.target : null;
      const action = resolveHotkey(
        {
          isMac,
          // Suppression facts computed HERE — the pure module stays
          // DOM-free: an open <dialog> owns the keyboard, and an editable
          // target owns its keystrokes.
          dialogOpen: document.querySelector('dialog[open]') !== null,
          targetEditable: isEditableTarget(target),
          // Delete's "only in the list" rule: rows carry .batch-file (and
          // are buttons, never editable, so the editable gate above
          // already passes for them).
          targetIsBatchRow: target?.closest('.batch-file') != null,
          previewShowing: previewZoomRef.current != null,
          hasSelection: canDeleteShortcut,
          canConvert: canConvertShortcut,
          // The picker only exists while the uploader (and its hidden
          // input) is mounted — and, since D13, wherever App's own browse
          // dialog is the picker instead (batch/preview views).
          canOpenFilePicker: uploaderRef.current != null || appPickerShowing,
        },
        {
          key: event.key,
          ctrlKey: event.ctrlKey,
          metaKey: event.metaKey,
          altKey: event.altKey,
          shiftKey: event.shiftKey,
        },
      );
      if (action === 'none') return;
      // Claimed: keep the platform from acting on the chord too (its own
      // Ctrl+O, zoom bindings, form submissions, …).
      event.preventDefault();

      // Every action except 'none' (returned above) — the switch is
      // exhaustive over the narrowed union, so no default is needed.
      switch (action) {
        case 'convert':
          // The same entry the Convert button calls — the conflict sweep
          // and the dialog hand-off included.
          void handleConvertWithFolder();
          break;
        case 'openSettings':
          setShowConfig(true);
          break;
        case 'openFilePicker':
          // Whichever picker the current view owns (see canOpenFilePicker).
          if (uploaderRef.current) uploaderRef.current.openFilePicker();
          else openMediaFilePicker();
          break;
        case 'deleteSelected':
          handleDeleteSelectedRow();
          break;
        case 'zoomIn':
          previewZoomRef.current?.zoomIn();
          break;
        case 'zoomOut':
          previewZoomRef.current?.zoomOut();
          break;
        case 'zoomReset':
          previewZoomRef.current?.zoomReset();
          break;
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isMac, canConvertShortcut, canDeleteShortcut, appPickerShowing, openMediaFilePicker, handleConvertWithFolder, handleDeleteSelectedRow]);

  const validFileCount = useMemo(
    () => batchFiles.reduce((n, file) => (file ? n + 1 : n), 0),
    [batchFiles],
  );

  // StatusBar summary numbers derived from the outcomes (R2) instead of the
  // retired per-counter setters.
  const totals = useMemo(() => outcomeTotals(outcomes), [outcomes]);

  // ── D11 command-bar inputs ─────────────────────────────────────────────────
  // The batch size the run would use: valid batch rows, or the single
  // preview file counted as one.
  const loadedFileCount = hasBatchFiles ? validFileCount : hasPreview ? 1 : 0;
  // "Retry N failed" moved to the command bar beside Convert (D11); the
  // batchStatus values that show it exclude a run in flight, so it can never
  // sit next to Abort.
  const showRetry = (batchStatus === 'done' || batchStatus === 'error') && totals.failed > 0;

  // Conflict dialog display only (D3): basenames grouped under one folder
  // line per affected directory. The strategy machinery keeps reading the
  // raw full-path existingFiles list (and conflictStrategyRef /
  // retryIndicesRef) exactly as before — handleConvert runs from
  // startWithStrategy and must see the refs, not fresh state.
  const conflictGroups = useMemo(() => groupConflictPaths(existingFiles), [existingFiles]);

  // Which model is/will be used for whatever's currently loaded. With the
  // audio-provider split this has to come from the same resolvers the
  // conversion itself uses — audio may run on a different provider whose
  // model does not fall back to the vision one — so "what's shown" always
  // matches "what will actually run".
  const currentFileKind = hasBatchFiles
    ? batchFiles[currentFileIndex]?.fileType ?? null
    : currentFilename ? getFileKind(currentFilename) : null;
  const isAudio = currentFileKind === 'audio';
  const activeModel = config
    ? (isAudio ? resolveAudioSettings(config).model : resolveVisionSettings(config).model)
    : null;

  // The panel stays up after a successful run so the result can be read and
  // copied, and is torn down only when new input arrives — every "file
  // loaded" handler runs resetConversionState, which puts batchStatus back to
  // 'idle'. A run that produced no text (everything skipped) has nothing to
  // show, so it doesn't linger. A failed run isn't held open either: the
  // status bar carries the summary and each failed row's badge carries its
  // error, and the Convert button stays enabled. D12 adds one more reason to
  // mount: a clicked row's output (works from 'error' too — a mixed batch's
  // successes are still worth reading).
  const showLiveOutput = batchStatus === 'processing'
    || (batchStatus === 'done' && liveOutput.length > 0)
    || rowView !== null;

  // Rendered once and placed into either layout below. Both branches used to
  // carry their own full copy of this tree.
  const mainContent = hasBatchFiles ? (
    <BatchFileList
      files={batchFiles}
      currentIndex={currentFileIndex}
      outcomes={outcomes}
      viewedIndex={rowView?.index ?? null}
      showClear={!hasPreview && !pdfLoading}
      onAddFiles={openMediaFilePicker}
      onRemove={handleRemoveRow}
      canRemove={!isRunning}
      progress={runningRowProgress}
      onSelect={handleSelectRow}
      onClear={handleRemoveImage}
    />
  ) : isSetup && !hasPreview ? (
    // D11 first run: nothing real is configured, so the landing slot shows
    // the setup prompt instead of the dropzone. A batch that arrived by
    // open-with/watch still lists normally above — Convert stays blocked in
    // the command bar with its reason until Settings is saved.
    <SetupState onOpenSettings={() => setShowConfig(true)} />
  ) : (!hasPreview || pdfLoading) ? (
    <ImageUploader
      ref={uploaderRef}
      onImageSelect={handleImageLoaded}
      onPdfSelect={handlePdfFileSelected}
      onAudioSelect={handleAudioLoaded}
      onFilesSelected={handleFilesSelected}
      onLoadingState={setPdfLoading}
      onError={setError}
    />
  ) : (
    <ImagePreview
      ref={previewZoomRef}
      source={preview!}
      filename={currentFilename ?? undefined}
      onReplace={handleRemoveImage}
      currentPage={currentPage}
      onPageChange={setCurrentPage}
    />
  );

  return (
    <div className="container">
      <div className={`top-bar ${isMac ? 'top-bar--mac' : ''}${titleBarOverlayVisible ? ' top-bar--titlebar-overlay' : ''}`}>
        <h1>Media → Markdown Converter</h1>
        <div className="top-bar__controls">
          <button className="btn-secondary" onClick={() => setShowConfig(true)}>
            Settings
          </button>
          {/* PLAN.md D8 fallback: rendered ONLY where the OS does not draw the
              caption buttons (no windowControlsOverlay / not visible) — on
              overlay hosts the OS strip replaces this cluster and the title
              bar insets itself via env(titlebar-area-*). Accessible names
              (PLAN.md D2): the buttons contain only a decorative SVG, so
              without these a screen reader announces "button" three times in
              a row. The maximize label follows the tracked maximized state.
              Retirement of this cluster + its IPC waits for the hand checks
              on real Windows/Linux desktops the plan defers. */}
          {!isMac && !titleBarOverlayVisible && (
            <div className="window-controls">
              <button className="window-controls__btn window-controls__btn--minimize" aria-label="Minimize" onClick={() => window.electronAPI.minimizeWindow()}>
                <svg width="12" height="12" viewBox="0 0 12 12" aria-hidden="true"><line x1="2" y1="6" x2="10" y2="6" stroke="currentColor" strokeWidth="1.5"/></svg>
              </button>
              <button className="window-controls__btn window-controls__btn--maximize" aria-label={isMaximized ? 'Restore' : 'Maximize'} onClick={() => window.electronAPI.maximizeWindow()}>
                {isMaximized ? (
                  <svg width="12" height="12" viewBox="0 0 12 12" aria-hidden="true"><rect x="3" y="3" width="7" height="7" fill="none" stroke="currentColor" strokeWidth="1.5"/><line x1="3" y1="7" x2="9" y2="7" stroke="currentColor" strokeWidth="1.5"/><line x1="9" y1="3" x2="9" y2="7" stroke="currentColor" strokeWidth="1.5"/></svg>
                ) : (
                  <svg width="12" height="12" viewBox="0 0 12 12" aria-hidden="true"><rect x="2" y="2" width="8" height="8" fill="none" stroke="currentColor" strokeWidth="1.5"/></svg>
                )}
              </button>
              <button className="window-controls__btn window-controls__btn--close" aria-label="Close" onClick={() => window.electronAPI.closeWindow()}>
                <svg width="12" height="12" viewBox="0 0 12 12" aria-hidden="true"><line x1="2" y1="2" x2="10" y2="10" stroke="currentColor" strokeWidth="1.5"/><line x1="10" y1="2" x2="2" y2="10" stroke="currentColor" strokeWidth="1.5"/></svg>
              </button>
            </div>
          )}
        </div>
      </div>

      {/* D11 (decision point 4): the command bar lives in the content column,
          between the title bar and the content area — the title-bar drag
          region and the D8 overlay insets are entirely inside .top-bar, so
          this strip cannot shift them. Abort replaces Convert here during a
          run; the status bar below carries no run action anymore. */}
      <CommandBar
        fileCount={loadedFileCount}
        isRunning={isRunning}
        convertBlocked={isRunning ? null : convertBlocked}
        onConvert={handleConvertWithFolder}
        onAbort={handleAbort}
        showRetry={showRetry}
        retryCount={totals.failed}
        onRetryFailed={handleRetryFailed}
      />

      <div className="main-panel">
        {showLiveOutput ? (
          // D12: the processing split is resizable — a focusable separator
          // between the content and the panel (pointer drag + Arrow keys,
          // clamped in utils/splitWidth, remembered in localStorage). It
          // disappears when CSS stacks the pair below 56.25rem, where a
          // horizontal drag means nothing.
          <div className="main-panel__split" ref={attachSplitContainer}>
            <div className="main-panel__content">{mainContent}</div>
            {!splitStacked && <div className="live-output-panel__resize" {...splitHandleProps} />}
            <LiveOutputPanel
              setPanelEl={attachSplitPanel}
              widthPx={splitStacked ? null : splitPanelWidth}
              viewId={rowView ? `row-${rowView.index}` : 'run'}
              currentFile={rowView ? rowView.filename : (batchFiles[currentFileIndex]?.filename ?? (currentFilename ?? 'document'))}
              currentFileIndex={rowView ? rowView.index : currentFileIndex}
              // totalFiles 0 = the panel's "single document" label branch —
              // a row view shows ONE converted file, not the batch.
              totalFiles={rowView ? 0 : validFileCount}
              convertingPage={rowView ? null : convertingPage}
              isAudio={rowView ? false : isAudio}
              output={rowView ? rowView.text : liveOutput}
              isComplete={rowView ? true : batchStatus === 'done'}
              awaitingFirstDelta={rowView ? false : awaitingFirstDelta}
              isRunning={rowView ? false : isRunning}
              runId={runId}
              audioSplit={rowView ? null : audioSplit}
              // Run view: the focused/selected row's written file (null until
              // a job has written anything — no button during streaming).
              outputPath={rowView ? rowView.outputPath : (outcomes[currentFileIndex]?.outputPath ?? null)}
              onShowInFolder={handleShowInFolder}
            />
          </div>
        ) : (
          <div className="main-panel__content">{mainContent}</div>
        )}
      </div>

      <StatusBar
        isProcessing={isProcessing}
        error={error}
        hasImage={hasPreview || hasBatchFiles}
        configured={configured}
        convertingPage={convertingPage}
        isAudio={isAudio}
        batchStatus={batchStatus}
        totalFiles={validFileCount}
        filesConverted={totals.converted}
        filesSkipped={totals.skipped}
        filesFailed={totals.failed}
        outputFolder={outputFolder}
        outputMode={config?.outputMode}
        showConflictDialog={showConflictDialog}
        activeModel={activeModel}
        usageInfo={usageInfo}
        watchingFolder={watching ? watchFolderSetting : null}
        watchNote={watchNote}
        lastAutoRun={lastWatchRun}
        onStopWatch={handleStopWatch}
        onOpenFolder={handleOpenFolder}
      />

      {showConfig && (
        <ConfigPanel
          config={config}
          unconfigured={isSetup}
          onSave={handleConfigSaved}
          onClose={closeConfig}
        />
      )}

      {showConflictDialog && (
        // Native modal (PLAN.md D3): Esc dismisses exactly like the old
        // overlay click did — the platform fires close and Modal relays it
        // to dismissConflictDialog (the unmount teardown close is NOT
        // relayed, so strategy buttons never trigger the watch-drain side
        // effects). Initial focus lands on "Rename & process" — the primary
        // action and the least destructive option (decision point 1);
        // Overwrite is the styled destructive choice.
        <Modal labelledBy="conflict-heading" className="conflict-dialog" onClose={dismissConflictDialog}>
          <h2 id="conflict-heading" className="conflict-dialog__title">Existing files found</h2>
          <p className="conflict-dialog__text">
            The following output files already exist:
          </p>
          {conflictGroups.map((group) => (
            <div key={group.dir} className="conflict-dialog__group">
              <p className="conflict-dialog__folder">In {group.dir || '/'}:</p>
              <ul className="conflict-dialog__list">
                {group.names.map((name) => (
                  <li key={name} className="conflict-dialog__file">{name}</li>
                ))}
              </ul>
            </div>
          ))}
          <p className="conflict-dialog__question">How would you like to proceed?</p>
          <div className="conflict-dialog__actions">
            <button type="button" className="btn-secondary" onClick={() => startWithStrategy('skip')}>
              Skip existing files
            </button>
            <button type="button" className="btn-danger" onClick={() => startWithStrategy('overwrite')}>
              Overwrite existing
            </button>
            <button type="button" className="btn-primary" data-initial-focus onClick={() => startWithStrategy('rename')}>
              Rename &amp; process
            </button>
          </div>
        </Modal>
      )}

      {/* D13: the whole window is a drop target while the app can take files.
          The veil is pointer-events: none (see styles.dropoverlay.css), so it
          never steals a drop from the dropzone underneath it, and it appears
          only for a FILE drag with no dialog open — hooks/useWindowDrop decides
          that through the pure utils/windowDrop rules. Files it accepts merge
          into the batch exactly like open-with/watch arrivals; nothing
          auto-converts. It shares the toast region's z (--z-dialog), so it is
          mounted BEFORE Toasts: at equal stacking level the later node paints
          on top, and a run's completion toast must not be dimmed under a veil. */}
      {isFileDragActive && <DropOverlay isRunning={isRunning} />}

      {/* D10 toast region — fixed, above the status bar (z-index --z-dialog);
          position and stacking live in the component-owned styles.toasts.css,
          so placement in this tree is irrelevant except for the ordering above.
          Run-level feedback plus (D13) ingestion notices: one summary toast per
          finished run, one per run-level fatal error — never per file. */}
      <Toasts toasts={toasts} onDismiss={handleDismissToast} onExpire={handleExpireToast} />
    </div>
  );
}
