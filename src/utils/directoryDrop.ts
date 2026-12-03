// Pure recursive walk of folders dropped onto the uploader.
//
// react-dropzone's built-in folder handling (the file-selector package) walks
// with NO depth and NO count bound — a whole home-directory drop blocks the
// renderer until every entry has been file()'ed. This module replaces it via
// the dropzone's `getFilesFromEvent` seam: at most WALK_MAX_DEPTH levels and
// WALK_MAX_FILES files, keeping only names fileKind accepts (the single home
// of "the app can convert this extension").
//
// DOM-free by design: the EntryLike / DataTransferItemLike interfaces below
// are the minimal structural subset of FileSystemEntry / DataTransferItem the
// code touches, so the walker is unit-testable against fake entries in plain
// node (vitest runs environment: 'node' — no jsdom).

import { isAudioFile, isImageFile, isPdfFile } from './fileKind';

export const WALK_MAX_DEPTH = 4;
export const WALK_MAX_FILES = 500;

export interface DirectoryReaderLike {
  readEntries(
    onSuccess: (entries: EntryLike[]) => void,
    onError?: (err: unknown) => void,
  ): void;
}

/** FileSystemEntry (file or directory variant — discriminate on isDirectory). */
export interface EntryLike {
  readonly isFile: boolean;
  readonly isDirectory: boolean;
  readonly name: string;
}

export interface FileEntryLike extends EntryLike {
  file(onSuccess: (file: File) => void, onError?: (err: unknown) => void): void;
}

export interface DirectoryEntryLike extends EntryLike {
  createReader(): DirectoryReaderLike;
}

export interface WalkLimits {
  maxDepth?: number;
  maxFiles?: number;
}

export interface WalkResult {
  files: File[];
  /**
   * True when the count cap stopped the walk — the caller tells the user the
   * set is partial. Depth trimming is policy, not reported.
   */
  truncated: boolean;
}

/** Names the app can actually convert (the fileKind extension tables). */
export function isAcceptedMediaName(name: string): boolean {
  return isImageFile(name) || isAudioFile(name) || isPdfFile(name);
}

/**
 * Drain a directory reader. readEntries delivers only a fraction of the
 * entries per call, so it must be pumped until it returns an empty batch —
 * a single readEntries call silently truncates large folders.
 */
async function readAllEntries(dir: DirectoryEntryLike): Promise<EntryLike[]> {
  const reader = dir.createReader();
  const all: EntryLike[] = [];
  await new Promise<void>((resolve, reject) => {
    const readBatch = (): void => {
      reader.readEntries(
        (batch) => {
          if (batch.length === 0) {
            resolve();
            return;
          }
          all.push(...batch);
          readBatch();
        },
        (err) => reject(err),
      );
    };
    readBatch();
  });
  return all;
}

function fileFromEntry(entry: FileEntryLike): Promise<File> {
  return new Promise<File>((resolve, reject) => {
    entry.file(resolve, reject);
  });
}

/**
 * Breadth-first walk of the given directories. The root folders are depth 0,
 * so maxDepth: 4 admits files nested four folders below a dropped folder.
 * Unreadable directories and files that vanish before file() are skipped —
 * one protected entry must not sink the whole drop.
 */
export async function walkDirectoryEntries(
  roots: DirectoryEntryLike[],
  accept: (name: string) => boolean = isAcceptedMediaName,
  limits: WalkLimits = {},
): Promise<WalkResult> {
  const maxDepth = limits.maxDepth ?? WALK_MAX_DEPTH;
  const maxFiles = limits.maxFiles ?? WALK_MAX_FILES;
  const files: File[] = [];
  let truncated = false;
  const queue: Array<{ entry: DirectoryEntryLike; depth: number }> = roots.map((entry) => ({
    entry,
    depth: 0,
  }));

  outer: while (queue.length > 0) {
    const next = queue.shift();
    if (!next) break;
    const { entry, depth } = next;
    let children: EntryLike[];
    try {
      children = await readAllEntries(entry);
    } catch {
      // Unreadable directory (permissions, vanished mid-walk) — skip it,
      // keep everything else the drop contained.
      continue;
    }
    for (const child of children) {
      if (child.isDirectory) {
        if (depth + 1 > maxDepth) continue;
        queue.push({ entry: child as DirectoryEntryLike, depth: depth + 1 });
        continue;
      }
      if (!accept(child.name)) continue;
      if (files.length >= maxFiles) {
        truncated = true;
        break outer;
      }
      try {
        files.push(await fileFromEntry(child as FileEntryLike));
      } catch {
        // Entry vanished between listing and reading — skip it.
      }
    }
  }

  return { files, truncated };
}

/** DataTransferItem, structurally (kind 'file' items only are consumed). */
export interface DataTransferItemLike {
  readonly kind: string;
  getAsFile(): File | null;
  webkitGetAsEntry?(): EntryLike | null;
}

/**
 * Synchronous snapshot of a drop's items — DataTransferItems go stale as soon
 * as the event task ends, so webkitGetAsEntry()/getAsFile() MUST be called
 * inside the drop handler, never after an await. Loose files pass through
 * unfiltered (react-dropzone's own accept gate still screens them, exactly
 * as before); only the folder list needs separating out here.
 */
export function readDataTransferItems(
  items: ArrayLike<DataTransferItemLike> | null | undefined,
): { files: File[]; directories: DirectoryEntryLike[] } {
  const files: File[] = [];
  const directories: DirectoryEntryLike[] = [];
  if (!items) return { files, directories };
  for (let i = 0; i < items.length; i += 1) {
    const item = items[i];
    if (!item || item.kind !== 'file') continue;
    const entry = item.webkitGetAsEntry ? item.webkitGetAsEntry() : null;
    if (entry && entry.isDirectory) {
      directories.push(entry as DirectoryEntryLike);
      continue;
    }
    // Regular file item — getAsFile also covers browsers without
    // webkitGetAsEntry (Firefox) and entries the browser did not back.
    const file = item.getAsFile();
    if (file) files.push(file);
  }
  return { files, directories };
}

/**
 * Everything a drop yields: the loose files first (unchanged semantics),
 * then the folder contents, filtered and capped. `truncated` covers both the
 * walk hitting its cap and the merged list exceeding it.
 */
export async function collectDroppedFiles(
  items: ArrayLike<DataTransferItemLike> | null | undefined,
  accept: (name: string) => boolean = isAcceptedMediaName,
  limits: WalkLimits = {},
): Promise<WalkResult> {
  const maxFiles = limits.maxFiles ?? WALK_MAX_FILES;
  const { files: loose, directories } = readDataTransferItems(items);
  if (directories.length === 0) return { files: loose, truncated: false };
  const walked = await walkDirectoryEntries(directories, accept, limits);
  const merged = [...loose, ...walked.files];
  const truncated = walked.truncated || merged.length > maxFiles;
  return { files: truncated ? merged.slice(0, maxFiles) : merged, truncated };
}
