// The one ingestion path for files that arrive while the app is already
// showing something (PLAN.md D13): a window drop, or the batch list's
// "Add files" dialog. Both land here, so the batch behaves identically for
// every route — and this composes the pieces that make that true:
//
//   useWindowDrop      → raw dropped Files (bounded collectDroppedFiles funnel,
//                        the same one the dropzone's getFilesFromEvent uses)
//   filesToDiskPaths   → the absolute paths the queue is keyed by
//   mergePaths         → App's EXISTING merge rules (utils/openFiles semantics:
//                        replace when nothing is loaded, append otherwise,
//                        de-dupe by path) — the same entry point the OS
//                        open-with and watch-folder channels use
//
// No auto-convert anywhere: dropping files queues them. During a run that is
// literally all that happens (the rows appear and the run ignores them); after a
// finished run the arriving input is what re-arms Convert.

import { useCallback } from 'react';
import { useMediaFilePicker } from './useMediaFilePicker';
import { useWindowDrop } from './useWindowDrop';
import { resolveDiskPath } from '../utils/diskPath';
import { filesToDiskPaths, ingestNotice } from '../utils/windowDrop';

export interface BatchIngestOptions {
  /** App's `mergePathsIntoBatch` — returns the batch slots it added. */
  mergePaths: (paths: readonly unknown[]) => number[];
  /** True while a FINISHED run still holds the UI (batchStatus 'done'). */
  runIsDone: boolean;
  /** Tear the finished run's state down so the new input re-arms Convert. */
  onArriveAfterRun: () => void;
  /**
   * Where an ingestion PROBLEM is reported. This is the app's toast region
   * (utils/toasts.ts), NOT the status bar's error line — measured, not assumed:
   * StatusBar's `error` branch outranks every other status line, so an
   * "Add them with Add files instead" notice dropped mid-run replaced
   * "Processing files…" and then the completion summary, and escalated to
   * role="alert" on top of a live run's polite live region. Nothing here is a
   * run-level failure, so it gets the ephemeral surface instead; a successful
   * queue says nothing at all (the new rows ARE the feedback).
   */
  notice: (message: string) => void;
}

export interface BatchIngest {
  /** A FILE drag is over the window — DropOverlay's only condition. */
  isFileDragActive: boolean;
  /** Opens the app-level browse dialog (the batch list's "Add files"). */
  openFilePicker: () => void;
}

export function useBatchIngest({
  mergePaths,
  runIsDone,
  onArriveAfterRun,
  notice,
}: BatchIngestOptions): BatchIngest {
  const handleFiles = useCallback((files: File[], truncated: boolean) => {
    if (files.length === 0) return;
    // 'done' parks Convert on "load new files to convert again"; input that
    // arrives now IS that input, so clear the finished run first (it also
    // disposes the preview the merge is about to replace). Every other state —
    // idle, a run in flight, an error run — keeps its outcomes on screen and
    // simply gains rows.
    if (runIsDone) onArriveAfterRun();
    const { paths, unresolved } = filesToDiskPaths(files, resolveDiskPath);
    const added = paths.length > 0 ? mergePaths(paths) : [];
    // Null = nothing worth saying (the rows appearing on screen already are the
    // feedback). Only an exception — nothing readable, a few names unresolvable,
    // a 500-file cap hit — puts a card in the toast region.
    const message = ingestNotice({
      added: added.length,
      unresolved,
      truncated,
      received: files.length,
    });
    if (message) notice(message);
  }, [mergePaths, notice, onArriveAfterRun, runIsDone]);

  const openFilePicker = useMediaFilePicker(
    useCallback((files: File[]) => handleFiles(files, false), [handleFiles]),
  );
  const isFileDragActive = useWindowDrop(
    useCallback((files: File[], truncated: boolean) => handleFiles(files, truncated), [handleFiles]),
  );

  return { isFileDragActive, openFilePicker };
}
