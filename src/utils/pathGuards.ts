// Path guards for renderer-supplied filesystem paths, moved verbatim out of
// electron/main.ts so they can be unit-tested: vitest only includes
// src/**/*.test.ts, and a leaf module here needs no `electron` import.
// main.ts value-imports this exactly like it does fileKind.ts (see AGENTS.md:
// safe because dependency-free leaves pull nothing else of the renderer's
// module graph into the main-process bundle).
//
// These handlers take paths from the renderer, which renders LLM-generated
// markdown. The guards below don't assume the renderer is hostile, but they
// keep a bug or an injection there from turning into arbitrary filesystem
// access: every path must be absolute and traversal-free, writes are limited
// to .md files, and reads to the media types the app actually opens.

import { isAbsolute, normalize, resolve, sep } from 'path';
import type { ConversionHistoryEntry } from '../types';
import { MIME_TYPES } from './fileKind';

export function assertSafePath(filePath: string, label: string): string {
  if (typeof filePath !== 'string' || !filePath || !isAbsolute(filePath)) {
    throw new Error(`${label}: an absolute path is required`);
  }
  const normalized = normalize(filePath);
  if (normalized.split(sep).includes('..')) {
    throw new Error(`${label}: path traversal is not allowed`);
  }
  return normalized;
}

export function assertExtension(filePath: string, allowed: string[], label: string): string {
  const normalized = assertSafePath(filePath, label);
  const lastDot = normalized.lastIndexOf('.');
  // A name with no dot at all (e.g. "Makefile") has no extension. Slicing
  // straight from lastIndexOf('.') would return -1 → the final character of
  // the path, which read as `unsupported file type "e"` in the error.
  const ext = lastDot === -1 ? '' : normalized.slice(lastDot).toLowerCase();
  if (!allowed.includes(ext)) {
    throw new Error(`${label}: unsupported file type "${ext}"`);
  }
  return normalized;
}

export const READABLE_EXTENSIONS = Object.keys(MIME_TYPES);

/**
 * Confinement check for the cleanup-temp-dir handler — the one handler where
 * an unchecked path is genuinely destructive (recursive delete). The target
 * must live directly under `tempRoot` (the system temp directory) inside a
 * directory this app created. The single 'mmc-audio-' prefix deliberately
 * covers both kinds: the ffmpeg chunk dirs ('mmc-audio-') and the split-audio
 * staging dirs ('mmc-audio-in-'). Returns the resolved target.
 */
export function assertCleanupTempTarget(dirPath: string, tempRoot: string): string {
  const target = resolve(assertSafePath(dirPath, 'cleanup-temp-dir'));
  const root = resolve(tempRoot);

  if (!target.startsWith(root + sep)) {
    throw new Error('cleanup-temp-dir: only directories under the system temp directory can be removed');
  }
  if (!target.slice(root.length + 1).startsWith('mmc-audio-')) {
    throw new Error('cleanup-temp-dir: only this app\'s own temp directories can be removed');
  }

  return target;
}

/**
 * Event filter for the watch folder (lane G). `fs.watch` fires for every
 * create/rename in the directory — including the temp files scanner and
 * download software leaves behind — so every event name passes through
 * this pure gate before it is stat'd and forwarded: dotfiles ignored,
 * extensions outside `READABLE_EXTENSIONS` ignored (which includes the
 * app's own `.md` output in a fixed-folder watch setup — listed
 * explicitly below so that intent survives any future table change), and
 * part-download/scanner temp extensions ignored. Accepts a bare filename
 * or a full path.
 */
const WATCH_IGNORED_EXTENSIONS = ['.md', '.tmp', '.part', '.partial', '.crdownload', '.download', '.filepart'];

export function isWatchableNewFile(nameOrPath: string): boolean {
  // Deliberately not node:path's basename(): the name arrives already
  // split by the watcher, and split-on-both-separators keeps the helper
  // usable from renderer-side code if the filter is ever reused there.
  const base = nameOrPath.split(/[\\/]/).pop() ?? '';
  if (!base || base.startsWith('.')) return false;
  const lastDot = base.lastIndexOf('.');
  if (lastDot <= 0) return false;
  const ext = base.slice(lastDot).toLowerCase();
  if (WATCH_IGNORED_EXTENSIONS.includes(ext)) return false;
  return READABLE_EXTENSIONS.includes(ext);
}

/** Free-text caps for the history log: one JSONL line per job must not be
 *  able to grow unbounded on a pathological LLM error body. */
const HISTORY_CLIP_FILENAME = 500;
const HISTORY_CLIP_MODEL = 300;
const HISTORY_CLIP_ERROR = 2000;

function clip(value: string, max: number): string {
  return value.length <= max ? value : `${value.slice(0, max - 1)}…`;
}

/**
 * Validate and normalise one renderer-supplied history entry before it is
 * appended to JSONL (IPC args are runtime data, not compiler-checked):
 * `filename` and `kind` are required, `output` goes through the same
 * absolute-and-traversal-free guard every other renderer path gets,
 * unknown/blank fields are dropped, free text is length-capped, and a
 * non-string `ts` is replaced with this process's clock. The returned
 * object is exactly what gets serialised.
 */
export function sanitizeHistoryEntry(entry: unknown): ConversionHistoryEntry {
  if (typeof entry !== 'object' || entry === null) {
    throw new Error('append-history: entry must be an object');
  }
  const raw = entry as Partial<ConversionHistoryEntry>;
  if (typeof raw.filename !== 'string' || !raw.filename) {
    throw new Error('append-history: filename is required');
  }
  if (raw.kind !== 'document' && raw.kind !== 'audio') {
    throw new Error('append-history: kind must be "document" or "audio"');
  }
  const clean: ConversionHistoryEntry = {
    ts: typeof raw.ts === 'string' && raw.ts ? raw.ts : new Date().toISOString(),
    filename: clip(raw.filename, HISTORY_CLIP_FILENAME),
    kind: raw.kind,
  };
  if (typeof raw.model === 'string' && raw.model) clean.model = clip(raw.model, HISTORY_CLIP_MODEL);
  if (typeof raw.output === 'string' && raw.output) clean.output = assertSafePath(raw.output, 'append-history');
  if (raw.partial === true) clean.partial = true;
  if (typeof raw.error === 'string' && raw.error) clean.error = clip(raw.error, HISTORY_CLIP_ERROR);
  return clean;
}
