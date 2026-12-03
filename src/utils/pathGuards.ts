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
