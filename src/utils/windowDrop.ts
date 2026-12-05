/**
 * D13 — pure arbitration for the window-level drop layer (PLAN.md D13).
 *
 * Same shape as `utils/hotkeys.ts`: this module decides, the hook
 * (`hooks/useWindowDrop.ts`) computes the DOM facts and acts. Dependency-free
 * (no window, no React, no electronAPI), so the single-ingestion rules are
 * unit-testable in plain node.
 *
 * Why a window layer at all: drag-and-drop used to be dropzone-scoped, so the
 * moment a preview or the batch list showed there was no drop target left and
 * files could not be added to an existing batch.
 *
 * The single-ingestion guarantee (a file added twice by one drop is a bug):
 * the dropzone keeps its own drop handling (single-file → preview, click to
 * browse), and the window layer — which sits on `window`, LAST in the bubble
 * chain (target → … → the React root container, where react-dropzone's handler
 * runs → document → window) — stands down for any drop an earlier handler
 * already claimed. `decideWindowDrop` encodes that order.
 */

import { WALK_MAX_FILES } from './directoryDrop';

/** dataTransfer.types entries that mean "an external file drag". Chromium
 *  reports 'Files'; the Mozilla-internal type is what Firefox used to report
 *  (react-dropzone screens for the same pair). */
const FILE_DRAG_TYPES: readonly string[] = ['Files', 'application/x-moz-file'];
const URI_LIST_TYPE = 'text/uri-list';

function hasType(types: readonly string[] | null | undefined, wanted: string): boolean {
  if (!types) return false;
  for (let i = 0; i < types.length; i += 1) {
    if (types[i] === wanted) return true;
  }
  return false;
}

/** True when the drag carries files (as opposed to selected text or a link). */
export function dragCarriesFiles(types: readonly string[] | null | undefined): boolean {
  if (!types) return false;
  for (let i = 0; i < types.length; i += 1) {
    if (FILE_DRAG_TYPES.includes(types[i] as string)) return true;
  }
  return false;
}

/** True when the drag carries a dropped link. The app cannot ingest those,
 *  but their browser default is to NAVIGATE the window, which is worse. */
export function dragCarriesUriList(types: readonly string[] | null | undefined): boolean {
  return hasType(types, URI_LIST_TYPE);
}

/** Why a window-level drop did or did not reach the ingestion funnel. */
export type DropDecision =
  /** Ingest it: files, no earlier claim, no modal in the way. */
  | 'ingest'
  /** A component handled the drop first (react-dropzone's own dropzone). */
  | 'claimed'
  /** A modal `<dialog>` owns the screen — the drop is swallowed, not queued. */
  | 'dialog'
  /** Not a file drag (text, links) — the layer stays out of it entirely. */
  | 'not-files';

export interface DropDecisionFlags {
  /** `dragCarriesFiles(event.dataTransfer.types)`. */
  hasFiles: boolean;
  /** `event.defaultPrevented` — some earlier handler already claimed it. */
  defaultPrevented: boolean;
  /** `document.querySelector('dialog[open]') !== null` at event time. */
  dialogOpen: boolean;
}

/**
 * The one ingestion decision. Order is the contract:
 *  - a non-file drag is never the layer's business (text drops into a field
 *    must keep working untouched),
 *  - a claimed drop belongs to whoever prevented it — ingesting here too is
 *    exactly the double-add this lane must not regress,
 *  - an open dialog owns the screen: the drop is consumed (never navigates)
 *    but nothing is queued behind a modal nobody can see the list under.
 */
export function decideWindowDrop(flags: DropDecisionFlags): DropDecision {
  if (!flags.hasFiles) return 'not-files';
  if (flags.defaultPrevented) return 'claimed';
  if (flags.dialogOpen) return 'dialog';
  return 'ingest';
}

/**
 * Whether the browser's default drop action must be cancelled at window level.
 * Files and links would load the dropped thing in the renderer (Electron
 * navigates on an unhandled file drop); a plain text drag keeps its default so
 * dropping a text selection into a textarea still inserts it.
 */
export function shouldCancelDropDefault(flags: { hasFiles: boolean; hasUriList: boolean }): boolean {
  return flags.hasFiles || flags.hasUriList;
}

/**
 * The "Drop to add" overlay shows only while a FILE drag is over the window and
 * no dialog owns the screen — a text drag over the app must not flash it.
 */
export function shouldShowDropOverlay(flags: { hasFiles: boolean; dialogOpen: boolean }): boolean {
  return flags.hasFiles && !flags.dialogOpen;
}

export interface DiskPathOutcome {
  /** Absolute paths, in drop order. */
  paths: string[];
  /** Names of the dropped files the bridge could not resolve a path for. */
  unresolved: string[];
}

/**
 * Drop/picker Files → the absolute paths the batch queue is keyed by.
 * `getPathForFile` is injected (the preload bridge in the app, a fake in
 * tests): it THROWS for renderer-synthesized Files (clipboard blobs) and
 * returns '' for path-less drops — both land in `unresolved`, matching
 * ImageUploader's reserved '' path-less signal. Duplicate paths are collapsed
 * here so the user-facing notice never repeats a name; the merge de-dupes
 * against the batch itself.
 */
export function filesToDiskPaths(
  files: readonly File[],
  getPathForFile: (file: File) => string,
): DiskPathOutcome {
  const paths: string[] = [];
  const unresolved: string[] = [];
  const seen = new Set<string>();
  for (const file of files) {
    let path: string;
    try {
      path = getPathForFile(file);
    } catch {
      path = '';
    }
    if (!path) {
      unresolved.push(file.name || 'unnamed file');
      continue;
    }
    if (seen.has(path)) continue;
    seen.add(path);
    paths.push(path);
  }
  return { paths, unresolved };
}

export interface IngestReport {
  /** Batch slots the merge actually added. */
  added: number;
  /** Names the bridge gave no path for. */
  unresolved?: readonly string[];
  /** The bounded folder walk (utils/directoryDrop) cut the drop short. */
  truncated?: boolean;
  /** Files the funnel handed over before the path/extension filters. */
  received?: number;
}

/**
 * The one-line user-facing result of an ingestion, or null when it was a
 * clean, complete add (the batch list is its own feedback then). Built here so
 * the wording has one home and a test, not three call sites.
 */
export function ingestNotice(report: IngestReport): string | null {
  const parts: string[] = [];
  if (report.truncated) {
    parts.push(
      `That drop held more than ${WALK_MAX_FILES} convertible files — only the first ${WALK_MAX_FILES} were added.`,
    );
  }
  const unresolved = report.unresolved ?? [];
  if (unresolved.length > 0) {
    parts.push(
      `Could not read a file path for: ${unresolved.join(', ')}. Add them with "Add files" instead.`,
    );
  }
  if (report.added === 0 && parts.length === 0 && (report.received ?? 0) > 0) {
    parts.push('Nothing new to add — those files are already in the batch or not a convertible type.');
  }
  return parts.length > 0 ? parts.join(' ') : null;
}
