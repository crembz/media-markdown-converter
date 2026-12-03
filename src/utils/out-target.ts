// Where one job's .md actually lands. Extracted from App.tsx so the
// outputMode resolution (explicit folder vs next-to-source) is a pure,
// unit-tested decision: the conflict sweep and the write path must resolve
// every job's target the exact same way, or the sweep checks one file and
// the run writes another.
import type { AppConfig } from '../types';
import { stripExtension } from './markdown';

export interface OutTarget {
  /** Directory the .md is written into, taken verbatim from the source path
   *  or the configured folder (no separator added or removed here). */
  dir: string;
  /** Base output filename inside `dir` (e.g. `notes.md`) — before the
   *  conflict strategy turns it into a timestamped or overwritten name. */
  mdName: string;
}

export interface OutTargetInput {
  /** The job's source filename (basename as displayed in the list). */
  filename: string;
  /** Absolute on-disk path of the source file; undefined for path-less
   *  sources (clipboard/paste drops) and the only thing 'source' mode can
   *  derive a directory from. */
  sourcePath?: string;
  /** Config slice providing outputMode (and outputFolder as fallback when
   *  no explicit run folder is passed). */
  config: Pick<AppConfig, 'outputMode' | 'outputFolder'>;
  /** The run's explicit output folder — pass App's `config?.outputFolder ||
   *  null`. Wins over `config.outputFolder` when both are set. Empty string
   *  counts as unset (getDefaultConfig seeds one). */
  outputFolder?: string | null;
}

/** Appends `name` to a directory without ever doubling the separator (root
 *  dirs like `/` and `C:\` arrive from parentDir already terminated). */
export function joinOutPath(dir: string, name: string): string {
  return /[\\/]$/.test(dir) ? `${dir}${name}` : `${dir}/${name}`;
}

/**
 * Directory part of an absolute path, separator kept for drive/root parents
 * (`/x.png` → `/`, `C:\x.png` → `C:\`), stripped otherwise. Null when the
 * path has no directory component at all — nothing to write next to.
 */
function parentDir(path: string): string | null {
  const cut = Math.max(path.lastIndexOf('/'), path.lastIndexOf('\\'));
  if (cut === -1) return null;
  return path.slice(0, cut + 1);
}

/**
 * Resolve where `input`'s job writes its markdown:
 *
 * - An explicit output folder always wins — `fixed` mode, unchanged behavior,
 *   every job of the run shares it (including `outputMode: 'source'` runs:
 *   Settings still means Settings).
 * - `outputMode: 'source'` with no folder writes `<basename>.md` inside the
 *   source file's own directory (per job — batches scatter across dirs).
 *   A path-less source has no directory, and cwd fallbacks would scatter
 *   outputs into an arbitrary folder, so it fails with a clear error instead.
 * - Anything else without a folder: today's runs never start (the Convert
 *   button gates on it), but resolve loudly rather than invent a target.
 *
 * Throws with a user-facing message when no directory can be determined;
 * App turns that into a per-job failure.
 */
export function resolveOutTarget(input: OutTargetInput): OutTarget {
  const { filename, sourcePath, config } = input;
  const folder = (input.outputFolder ?? config.outputFolder) || '';
  const mdName = `${stripExtension(filename)}.md`;

  if (folder) return { dir: folder, mdName };

  if (config.outputMode === 'source') {
    const dir = sourcePath ? parentDir(sourcePath) : null;
    if (!dir) {
      throw new Error(
        `Save-next-to-source needs the file on disk — "${filename}" has no path. ` +
        'Set an output folder in Settings, or load the file from disk instead of the clipboard.',
      );
    }
    return { dir, mdName };
  }

  throw new Error('No output folder is set. Choose one in Settings, or switch the output mode to "Next to source file".');
}
