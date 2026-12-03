import { useCallback, useMemo, useState } from 'react';
import { useDropzone, type DropzoneOptions } from 'react-dropzone';
import { isAudioFile } from '../utils/fileKind';
import { resizeIfNeeded } from '../utils/image';
import type { BatchFile } from '../types';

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

const ACCEPTED_TYPES: Record<string, string[]> = {
  'image/png': ['.png'],
  'image/jpeg': ['.jpg', '.jpeg'],
  'image/tiff': ['.tiff', '.tif'],
  'image/webp': ['.webp'],
  'application/pdf': ['.pdf'],
  'audio/mpeg': ['.mp3'],
  'audio/wav': ['.wav'],
  'audio/mp4': ['.m4a'],
  'audio/flac': ['.flac'],
  'audio/ogg': ['.ogg'],
  'audio/webm': ['.webm'],
  'audio/aac': ['.aac'],
};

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

export default function ImageUploader({ onImageSelect, onPdfSelect, onAudioSelect, onFilesSelected, onLoadingState, onError }: ImageUploaderProps) {
  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const onDrop = useCallback(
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
            const filePath = typeof window.electronAPI !== 'undefined'
              ? window.electronAPI.getPathForFile(file)
              : '';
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
          //
          // Resolved through the preload bridge rather than the non-standard
          // File.path, which Electron removed in v32.
          const filePath = typeof window.electronAPI !== 'undefined'
            ? window.electronAPI.getPathForFile(file)
            : '';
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

  const dropzoneOptions = useMemo<DropzoneOptions>(
    () => ({ onDrop, accept: ACCEPTED_TYPES, multiple: true }),
    [onDrop],
  );

  const { getRootProps, getInputProps, isDragActive, open } = useDropzone(dropzoneOptions);

  return (
    <div className="image-uploader">
      <div
        className={`dropzone ${isDragActive ? 'dropzone--active' : ''} ${isLoading ? 'dropzone--loading' : ''}`}
        {...getRootProps()}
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
                  : 'Drag & drop images, PDFs, or audio, or click to browse'}
              </p>

              <p className="dropzone__hint">PNG, JPG, TIFF, WEBP, PDF, MP3, WAV, M4A, FLAC, OGG, WEBM, AAC — multiple files supported</p>
            </>
          )}
        </div>
      </div>

      <button
        type="button"
        className="btn-secondary"
        disabled={isLoading}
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
}
