// The drop/paste/browse entry point. Everything that yields files — drop,
// paste (window-level while mounted), the Browse dialog — funnels through
// `processFiles`, so single-file (preview) and multi-file (batch) handling
// exists exactly once.
//
// Folder drops: react-dropzone's built-in folder walk has no depth/count
// bound, so `getFilesFromEvent` replaces it with src/utils/directoryDrop
// (depth <= 4, max 500 convertible files, fileKind-filtered). The DataTransfer
// items MUST be snapshotted synchronously inside the handler — that's what
// readDataTransferItems does at the top of collectDroppedFiles, before its
// first await. Folder-walked files arrive as real File objects, so the
// existing webUtils.getPathForFile logic resolves their disk paths exactly
// like a loose-file drop; clipboard blobs have no path and land on the ''
// path-less fallback.
//
// Since D13 this component is ONE of two drop surfaces: while it is mounted its
// dropzone keeps owning drops on its own subtree (so a one-file drop still
// yields the rich single-file preview), and everything outside it — the moment
// a preview or the batch list replaces it, and every pixel of chrome while it
// is up — belongs to the window-level layer in src/hooks/useWindowDrop.ts,
// which routes through the same collectDroppedFiles funnel and App's merge
// rules. The hand-off is the `preventDropOnDocument: false` option below; read
// that comment before changing either side.
import { forwardRef, useCallback, useEffect, useImperativeHandle, useMemo, useState } from 'react';
import { useDropzone, type DropEvent, type DropzoneOptions } from 'react-dropzone';
import { ACCEPT_BY_MIME_TYPE, isAudioFile } from '../utils/fileKind';
import { resolveDiskPath } from '../utils/diskPath';
import { resizeIfNeeded } from '../utils/image';
import {
  WALK_MAX_FILES,
  collectDroppedFiles,
  isAcceptedMediaName,
} from '../utils/directoryDrop';
import { filesFromClipboard } from '../utils/pasteFiles';
import { formatShortcut, isDarwin } from '../utils/platformGlyphs';
import type { BatchFile } from '../types';

/**
 * Imperative handle for App's global Ctrl/⌘+O shortcut (PLAN.md D6) — the
 * chord routes through react-dropzone's own opener, the same path the
 * "Browse Files" button and the dropzone root's Enter/Space use, so there
 * is exactly one picker-opening code path. Null in App while the uploader
 * is unmounted (a batch or preview is showing), which is exactly when the
 * chord must not fire.
 */
export interface ImageUploaderHandle {
  /** Opens the native file picker. A no-op while a PDF is rendering. */
  openFilePicker(): void;
}

interface ImageUploaderProps {
  onImageSelect: (dataUri: string, filename: string) => void;
  /**
   * A single-file PDF is handed up unparsed — App opens a lazy page source
   * (pages render on demand). Awaited so the "Rendering PDF pages..." flag
   * below still covers the openPdfDocument step.
   */
  onPdfSelect: (pdfFile: File) => Promise<void>;
  onAudioSelect: (dataUri: string, filename: string, filePath: string) => void;
  onFilesSelected: (files: BatchFile[]) => void;
  onLoadingState: (loading: boolean) => void;
  onError?: (message: string) => void;
}

// The dropzone's accept filter, derived from the fileKind table (the single
// home of "the app can convert this") — see ACCEPT_BY_MIME_TYPE.
const ACCEPTED_TYPES = ACCEPT_BY_MIME_TYPE;

async function readFileAsDataUri(file: File): Promise<string> {
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const result = reader.result;
      if (typeof result === 'string') {
        resolve(result);
      } else {
        reject(new Error('Failed to read file as DataURL'));
      }
    };
    reader.onerror = () => reject(reader.error ?? new Error('File read error'));
    reader.readAsDataURL(file);
  });
}

async function processUploadedImage(file: File, dataUri: string): Promise<string> {
  if (file.size > 2 * 1024 * 1024) {
    return resizeIfNeeded(dataUri);
  }
  return dataUri;
}

/**
 * Absolute disk path of a File, or '' when it has none (path-less fallback).
 * The shared src/utils/diskPath.ts helper now serves this file and the
 * window-level drop layer alike.
 */

const ImageUploader = forwardRef<ImageUploaderHandle, ImageUploaderProps>(function ImageUploader(
  { onImageSelect, onPdfSelect, onAudioSelect, onFilesSelected, onLoadingState, onError },
  ref,
) {
  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // The one funnel every input path ends in: 1 file → the single-file
  // preview branches (PDF / audio / image), 2+ → the batch queue.
  const processFiles = useCallback(
    async (acceptedFiles: File[]) => {
      if (acceptedFiles.length === 0) return;

      setError(null);

      if (acceptedFiles.length === 1) {
        const file = acceptedFiles[0];
        try {
          if (file.type === 'application/pdf') {
            // No rendering here any more: the File goes straight up to App,
            // which opens a lazy handle and rasterizes only the pages actually
            // looked at. Awaiting keeps the loading flag (and its label) on
            // for the parse, and routes open failures into the error states.
            setIsLoading(true);
            onLoadingState(true);
            await onPdfSelect(file);
          } else if (isAudioFile(file.name)) {
            const dataUri = await readFileAsDataUri(file);
            // The data URI is only for the <audio> preview; conversion reads
            // from disk via filePath (same bridge as the batch branch) so the
            // whole base64 body never crosses IPC for ffmpeg splitting. ''
            // for path-less drops keeps the base64 fallback alive.
            const filePath = resolveDiskPath(file);
            onAudioSelect(dataUri, file.name, filePath);
          } else {
            const dataUri = await readFileAsDataUri(file);
            const processed = await processUploadedImage(file, dataUri);
            onImageSelect(processed, file.name);
          }
        } catch (err: unknown) {
          const message = err instanceof Error ? err.message : 'Failed to process file';
          setError(message);
          onError?.(message);
        } finally {
          setIsLoading(false);
          onLoadingState(false);
        }
      } else {
        // No loading state here: this branch only reads paths off the File
        // objects, so it finishes in the same tick — flipping the flag on and
        // straight back off just flashed "Rendering PDF pages..." at the user.
        const batchFiles: BatchFile[] = [];
        const unresolved: string[] = [];

        for (const file of acceptedFiles) {
          // Batch conversion reads each file from disk by path — the renderer
          // never holds the bytes. Queueing an entry with an empty path
          // produced a file that was never converted and never reported as
          // failed, so drop it here and name it in an error instead.
          const filePath = resolveDiskPath(file);
          if (!filePath) {
            unresolved.push(file.name);
            continue;
          }

          const isPdf = file.type === 'application/pdf';
          const isAudio = isAudioFile(file.name);
          batchFiles.push({
            filePath,
            filename: file.name,
            fileType: isPdf ? 'pdf' : isAudio ? 'audio' : 'image',
          });
        }

        if (batchFiles.length > 0) {
          onFilesSelected(batchFiles);
        }

        // Reported after onFilesSelected, which resets the app-level error.
        if (unresolved.length > 0) {
          const message = `Could not read a file path for: ${unresolved.join(', ')}. Add them with "Browse Files" instead.`;
          setError(message);
          onError?.(message);
        }
      }
    },
    [onImageSelect, onPdfSelect, onAudioSelect, onFilesSelected, onLoadingState, onError],
  );

  // Replaces react-dropzone's built-in event→File extraction so folder drops
  // go through the bounded directoryDrop walk (the built-in one is unbounded).
  // Click-to-browse (input change events) keeps react-dropzone's old behavior:
  // its target.files pass straight through.
  const getFilesFromEvent = useCallback(async (event: DropEvent): Promise<File[]> => {
    if (typeof event === 'object' && event !== null && 'dataTransfer' in event && event.dataTransfer) {
      const result = await collectDroppedFiles(event.dataTransfer.items);
      setError(result.truncated
        ? `That drop held more than ${WALK_MAX_FILES} convertible files — only the first ${WALK_MAX_FILES} were added.`
        : null);
      return result.files;
    }
    if (typeof event === 'object' && event !== null && 'target' in event && event.target) {
      const inputFiles = (event.target as HTMLInputElement).files;
      if (inputFiles) return Array.from(inputFiles);
    }
    return [];
  }, []);

  const onDrop = useCallback(
    (acceptedFiles: File[]) => {
      void processFiles(acceptedFiles);
    },
    [processFiles],
  );

  const dropzoneOptions = useMemo<DropzoneOptions>(
    () => ({
      onDrop,
      accept: ACCEPTED_TYPES,
      multiple: true,
      getFilesFromEvent,
      // D13 — the single-ingestion contract with the window-level drop layer
      // (src/hooks/useWindowDrop.ts), measured against Chromium/Electron 45
      // rather than assumed: react-dropzone's root handlers are delegated at
      // the React root container, which sits BELOW `window` in the bubble
      // chain, so this dropzone always claims a drop on its own subtree first
      // (preventDefault → the window layer reads defaultPrevented and stands
      // down). But react-dropzone's DEFAULT preventDropOnDocument also attaches
      // its OWN document-level dragover/drop handlers that preventDefault
      // EVERY drop in the document, claimed or not — measured: with the default
      // true, a drop on the status bar arrived at window already
      // defaultPrevented:true, i.e. indistinguishable from a claim, and the
      // window layer would have skipped every drop outside the dropzone (the
      // exact bug this lane exists to fix). Turning it off hands the outside-
      // the-dropzone case to the window layer, which cancels the navigation
      // default itself (utils/windowDrop.shouldCancelDropDefault).
      preventDropOnDocument: false,
    }),
    [onDrop, getFilesFromEvent],
  );

  const { getRootProps, getInputProps, isDragActive, open } = useDropzone(dropzoneOptions);

  // D6: App's Ctrl/⌘+O chord calls this. Mirrors the "Browse Files"
  // button's guard exactly — never open the picker while a PDF is
  // rendering, and clear a stale upload error the same way the button does.
  useImperativeHandle(ref, () => ({
    openFilePicker: () => {
      if (isLoading) return;
      setError(null);
      open();
    },
  }), [isLoading, open]);

  // The platform's modifier glyph for the paste hint below (D6): ⌘V on
  // macOS, Ctrl+V everywhere else. Platform never changes at runtime.
  const isMac = isDarwin(window.electronAPI?.platform);

  // Paste-to-convert, active while the uploader is mounted (which is while no
  // preview/batch is loaded — exactly when there's something to paste INTO).
  // Text-only clips map to zero files and leave the browser's default paste
  // untouched; file/image clips take the same processFiles funnel as a drop,
  // with getPathForFile deciding on-disk vs path-less per file.
  useEffect(() => {
    const onPaste = (e: ClipboardEvent) => {
      const files = filesFromClipboard(e.clipboardData);
      if (files.length === 0) return;
      e.preventDefault();
      if (isLoading) return;
      const accepted = files.filter((file) => isAcceptedMediaName(file.name));
      if (accepted.length === 0) {
        setError(`Clipboard files are not a convertible type: ${files.map((file) => file.name || 'unnamed file').join(', ')}`);
        return;
      }
      void processFiles(accepted);
    };
    window.addEventListener('paste', onPaste);
    return () => window.removeEventListener('paste', onPaste);
  }, [processFiles, isLoading]);

  return (
    <div className="image-uploader">
      {/* role="button" (PLAN.md D2): react-dropzone's default root props are
          role="presentation" + tabIndex=0 — a focusable element with no role,
          announced as nothing by screen readers. The name comes from the
          content below. Enter/Space already open the picker: react-dropzone's
          built-in root onKeyDown fires open() on those keys when the event
          target is the root, so no custom handler is wired (adding one would
          double-invoke open()). "Browse Files" below stays the redundant
          keyboard path. */}
      <div
        className={`dropzone ${isDragActive ? 'dropzone--active' : ''} ${isLoading ? 'dropzone--loading' : ''}`}
        {...getRootProps({ role: 'button' })}
      >
        <input {...getInputProps()} />

        <div className="dropzone__content">
          {isLoading ? (
            <p className="dropzone__text">Rendering PDF pages...</p>
          ) : error ? (
            <p className="dropzone__text dropzone__text--error">{error}</p>
          ) : (
            <>
              <svg
                className="dropzone__icon"
                xmlns="http://www.w3.org/2000/svg"
                width="48"
                height="48"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.5"
                strokeLinecap="round"
                strokeLinejoin="round"
              >
                <rect x="3" y="3" width="18" height="18" rx="2" ry="2" />
                <circle cx="8.5" cy="8.5" r="1.5" />
                <polyline points="21 15 16 10 5 21" />
              </svg>

              <p className="dropzone__text">
                {isDragActive
                  ? 'Drop the files here'
                  : // D6: the paste hint carries the platform glyph (⌘V on
                    // macOS, Ctrl+V elsewhere) instead of a hard-coded Ctrl+V.
                    `Drag & drop images, PDFs, audio, or folders — or paste (${formatShortcut(isMac, 'V')}) — or click to browse`}
              </p>

              <p className="dropzone__hint">PNG, JPG, GIF, BMP, TIFF, WEBP, PDF, MP3, WAV, M4A, FLAC, OGG, WEBM, AAC — multiple files and folders supported</p>
            </>
          )}
        </div>
      </div>

      <button
        type="button"
        className="btn-secondary"
        disabled={isLoading}
        title={`Browse files (${formatShortcut(isMac, 'O')})`}
        onClick={() => {
          setError(null);
          // react-dropzone's own opener, rather than reaching into the DOM for
          // its hidden input by class name.
          open();
        }}
      >
        Browse Files
      </button>
    </div>
  );
});

export default ImageUploader;
