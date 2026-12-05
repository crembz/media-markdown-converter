// Window-level drag-and-drop listener (PLAN.md D13) — the "drop anywhere"
// half of the lane. Mounted ONCE by App (through hooks/useBatchIngest) so the
// window accepts files even when the uploader's dropzone is unmounted, i.e.
// while a preview or the batch list is showing.
//
// The listeners are bubble-phase on `window`, which puts them LAST in the
// chain: drop target → ancestors → the React root container (where
// react-dropzone's own drop handler runs) → document → window. That is what
// makes the single-ingestion guarantee possible — the pure
// utils/windowDrop.decideWindowDrop reads `event.defaultPrevented` and stands
// the layer down for any drop an earlier handler already claimed.
//
// The hook owns no ingestion policy: it hands the raw dropped Files up (through
// the same bounded collectDroppedFiles funnel the dropzone uses) and reports
// the one piece of view state the drag needs — whether a FILE drag is currently
// over the window.

import { useEffect, useRef, useState } from 'react';
import { collectDroppedFiles } from '../utils/directoryDrop';
import {
  decideWindowDrop,
  dragCarriesFiles,
  dragCarriesUriList,
  shouldCancelDropDefault,
  shouldShowDropOverlay,
} from '../utils/windowDrop';

/** Raw dropped files (folder-walked, extension-filtered, capped) + the cap flag. */
export type DroppedFilesHandler = (files: File[], truncated: boolean) => void;

export function useWindowDrop(onFilesDropped: DroppedFilesHandler): boolean {
  const [fileDragOverWindow, setFileDragOverWindow] = useState(false);
  // Read at drop time, never captured: App re-renders per streamed token, and
  // the listeners must not re-attach for that.
  const handlerRef = useRef(onFilesDropped);
  // Mirrors the state so the "did this event change anything?" test stays
  // cheap — dragover fires continuously while a drag moves.
  const activeRef = useRef(false);
  // The elements the drag has entered and not yet left. dragenter/dragleave
  // each bubble to window once per element crossed, so "the drag left the
  // window" is exactly "this list emptied" (react-dropzone tracks its own root
  // the same way; a plain depth counter drifts when an element disappears
  // mid-drag).
  const enteredRef = useRef<Array<EventTarget | null>>([]);

  useEffect(() => {
    handlerRef.current = onFilesDropped;
  }, [onFilesDropped]);

  useEffect(() => {
    const setOverWindow = (next: boolean) => {
      if (activeRef.current === next) return;
      activeRef.current = next;
      setFileDragOverWindow(next);
    };
    const forgetDrag = () => {
      enteredRef.current = [];
      setOverWindow(false);
    };
    const typesOf = (event: DragEvent): readonly string[] | null =>
      event.dataTransfer ? Array.from(event.dataTransfer.types) : null;
    // The same DOM fact the D6 shortcut listener reads: a modal <dialog>
    // (Settings, the conflict dialog) owns the screen while it is open.
    const dialogOpen = () => document.querySelector('dialog[open]') !== null;
    const cancelDefault = (event: DragEvent, hasFiles: boolean) => {
      // An unhandled file/link drop would NAVIGATE the renderer to the dropped
      // thing — Electron included. Text drags keep the browser's default.
      if (shouldCancelDropDefault({ hasFiles, hasUriList: dragCarriesUriList(typesOf(event)) })) {
        event.preventDefault();
      }
    };

    const onDragEnter = (event: DragEvent) => {
      if (!dragCarriesFiles(typesOf(event))) return;
      enteredRef.current.push(event.target);
      setOverWindow(shouldShowDropOverlay({ hasFiles: true, dialogOpen: dialogOpen() }));
    };

    const onDragOver = (event: DragEvent) => {
      const hasFiles = dragCarriesFiles(typesOf(event));
      cancelDefault(event, hasFiles);
      if (!hasFiles) return;
      // A drag that entered before this layer existed (or whose dragenter got
      // lost) still deserves the affordance: dragover only ever fires while the
      // pointer is inside the window.
      if (enteredRef.current.length === 0) enteredRef.current.push(event.target);
      setOverWindow(shouldShowDropOverlay({ hasFiles: true, dialogOpen: dialogOpen() }));
    };

    const onDragLeave = (event: DragEvent) => {
      if (!dragCarriesFiles(typesOf(event))) return;
      const entered = enteredRef.current;
      const at = entered.lastIndexOf(event.target);
      if (at !== -1) entered.splice(at, 1);
      if (entered.length === 0) setOverWindow(false);
    };

    const onDrop = (event: DragEvent) => {
      const types = typesOf(event);
      const hasFiles = dragCarriesFiles(types);
      // READ THE CLAIM BEFORE CANCELLING ANYTHING. Measured, not assumed: with
      // preventDefault() called first, event.defaultPrevented read back true on
      // EVERY drop — the layer mistook its own cancellation for a claim and
      // ingested nothing at all.
      const claimedElsewhere = event.defaultPrevented;
      cancelDefault(event, hasFiles);
      if (!hasFiles) return;
      forgetDrag();
      if (decideWindowDrop({
        hasFiles,
        defaultPrevented: claimedElsewhere,
        dialogOpen: dialogOpen(),
      }) !== 'ingest') {
        return;
      }
      const items = event.dataTransfer?.items;
      if (!items) return;
      // DataTransferItems go stale as soon as this task ends, so the snapshot
      // collectDroppedFiles takes has to happen synchronously in here — the
      // await below is deliberately AFTER it.
      void collectDroppedFiles(items)
        .then((result) => handlerRef.current(result.files, result.truncated))
        .catch((err: unknown) => {
          console.warn('Could not read the dropped items:', err);
        });
    };

    // dragend is the drag's guaranteed end even when the drop landed outside
    // the window — without it a cancelled drag would leave the overlay up.
    const onDragEnd = () => forgetDrag();

    window.addEventListener('dragenter', onDragEnter);
    window.addEventListener('dragover', onDragOver);
    window.addEventListener('dragleave', onDragLeave);
    window.addEventListener('drop', onDrop);
    window.addEventListener('dragend', onDragEnd);
    return () => {
      window.removeEventListener('dragenter', onDragEnter);
      window.removeEventListener('dragover', onDragOver);
      window.removeEventListener('dragleave', onDragLeave);
      window.removeEventListener('drop', onDrop);
      window.removeEventListener('dragend', onDragEnd);
      forgetDrag();
    };
  }, []);

  return fileDragOverWindow;
}
