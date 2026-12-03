// Pure clipboard → File[] mapping for the uploader's paste-to-convert support
// (the paste event wiring itself lives in ImageUploader; this module is the
// part unit-tested in plain node — vitest runs environment: 'node', no jsdom).
//
// The interfaces below are the minimal structural subset of DataTransfer /
// DataTransferItem the mapping touches. Image blobs copied from images or
// screenshots arrive as `file` items with a blob-backed File; real file
// copies from the OS file manager arrive the same way, and their disk path is
// resolved later through webUtils.getPathForFile in the uploader (a clipboard
// blob has no path — the path-less '' fallback).

import { MIME_TYPES } from './fileKind';

export interface ClipboardItemLike {
  readonly kind: string;
  getAsFile(): File | null;
}

export interface ClipboardLike {
  readonly items: ArrayLike<ClipboardItemLike | undefined>;
}

/** First extension fileKind maps to each MIME — used to name unnamed clipboard blobs. */
const EXTENSION_BY_MIME: Record<string, string> = (() => {
  const map: Record<string, string> = {};
  for (const [ext, mime] of Object.entries(MIME_TYPES)) {
    if (!(mime in map)) map[mime] = ext;
  }
  return map;
})();

export function extensionForMime(mime: string): string {
  return EXTENSION_BY_MIME[mime] ?? '';
}

/**
 * Clipboard blobs sometimes arrive with an empty name; downstream extension
 * filtering (fileKind) and output naming both key off the filename, so give
 * the blob a placeholder built from its MIME (`pasted.png`). Unknown MIME gets
 * a bare `pasted` — the accept filter upstream will still reject it cleanly.
 */
function nameUnnamedFile(file: File): File {
  if (file.name) return file;
  const name = `pasted${extensionForMime(file.type)}`;
  try {
    return new File([file], name, { type: file.type, lastModified: file.lastModified });
  } catch {
    // Non-constructable File subclass from the paste event — keep it unnamed.
    return file;
  }
}

/**
 * All Files on a clipboard (paste events included), text items ignored.
 * Returns [] for text-only clips so callers can leave the browser's default
 * paste behavior alone.
 */
export function filesFromClipboard(clipboard: ClipboardLike | null | undefined): File[] {
  if (!clipboard || !clipboard.items) return [];
  const files: File[] = [];
  for (let i = 0; i < clipboard.items.length; i += 1) {
    const item = clipboard.items[i];
    if (!item || item.kind !== 'file') continue;
    const file = item.getAsFile();
    if (!file) continue;
    files.push(nameUnnamedFile(file));
  }
  return files;
}
