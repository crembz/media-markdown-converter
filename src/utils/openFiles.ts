// Mapping for OS-opened and watch-folder paths (lane G): the main process
// hands the renderer plain absolute-path strings (`take-initial-files`,
// `open-files`, `folder-files`), and the batch list wants `BatchFile`
// entries. Pure leaf — `fileKind` tables only, no `node:path` (the renderer
// has no Node), so the mapping and its kind detection are unit-tested here.
//
// The extension filter re-derives from the same fileKind tables the main
// process reads (`READABLE_EXTENSIONS` is exactly `Object.keys(MIME_TYPES)`),
// so a stray or unsupported path from any channel is dropped, not loaded.

import type { BatchFile, MediaFileType } from '../types';
import { isAudioFile, isImageFile, isPdfFile } from './fileKind';

function baseName(filePath: string): string {
  return filePath.split(/[\\/]/).pop() || filePath;
}

/** Batch entry for an on-disk path, or null when the app cannot open it. */
export function batchFileFromPath(filePath: string): BatchFile | null {
  const filename = baseName(filePath);
  // Order matters only for exotic names: audio and PDF win over the image
  // table exactly like `getFileKind`/`openPageSourceFromPath` route them.
  let fileType: MediaFileType | null = null;
  if (isAudioFile(filename)) fileType = 'audio';
  else if (isPdfFile(filename)) fileType = 'pdf';
  else if (isImageFile(filename)) fileType = 'image';
  if (!fileType) return null;
  return { filePath, filename, fileType };
}

/**
 * Map a burst of paths to batch entries: non-strings and unsupported
 * extensions are dropped, and paths already seen — in this burst or
 * queued earlier by the caller — are skipped. The de-dup matters because
 * the mount-time `takeInitialFiles()` drain and the post-load `open-files`
 * push peek at the same main-process queue and can carry the same files.
 */
export function pathsToBatchFiles(paths: readonly unknown[], seen?: ReadonlySet<string>): BatchFile[] {
  const known = new Set<string>(seen ?? []);
  const files: BatchFile[] = [];
  for (const path of paths) {
    if (typeof path !== 'string' || !path || known.has(path)) continue;
    const file = batchFileFromPath(path);
    if (!file) continue;
    known.add(path);
    files.push(file);
  }
  return files;
}
