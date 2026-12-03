/** Written between pages of a multi-page document in the combined output. */
export const PAGE_SEPARATOR = '\n\n---\n\n';

export function stripExtension(filename: string): string {
  const basenameStart = Math.max(filename.lastIndexOf('/'), filename.lastIndexOf('\\')) + 1;
  const dotIndex = filename.lastIndexOf('.');

  // A dot that opens the basename is part of the name (".env"), not an
  // extension — the previous regex stripped the whole thing and returned an
  // empty name. A dot belonging to a parent directory isn't an extension
  // either.
  if (dotIndex <= basenameStart) return filename;

  return filename.slice(0, dotIndex);
}

/**
 * Marker appended to output written when a conversion was aborted mid-file,
 * so a partial transcript isn't mistaken for a complete one.
 */
export function interruptedNotice(): string {
  return '\n\n<!-- conversion interrupted — partial output -->';
}

/** Optional provenance fields for `buildFrontmatter`; absent (or empty) = omitted. */
export interface FrontmatterFields {
  source?: string;
  model?: string;
  date?: string;
}

/**
 * YAML frontmatter block for a converted document, or '' when no field has a
 * value — so a config with frontmatter disabled (or all flags off) writes
 * byte-identical output to today. Emitted as
 * `---\nkey: "value"\n---\n\n` and meant to be prefixed to the body; the
 * blank line after the closing fence keeps the body's first line a paragraph
 * heading rather than frontmatter continuation.
 *
 * Values are double-quoted with JSON.stringify escaping: JSON string syntax
 * is a subset of YAML's double-quoted style, so quotes, backslashes,
 * newlines and control characters in a hostile filename can neither break
 * out of the scalar nor smuggle in extra keys. Fixed key order (source,
 * model, date) keeps output stable across runs.
 */
export function buildFrontmatter(fields: FrontmatterFields): string {
  const lines: string[] = [];
  for (const key of ['source', 'model', 'date'] as const) {
    const value = fields[key];
    if (value) lines.push(`${key}: ${JSON.stringify(value)}`);
  }
  if (lines.length === 0) return '';
  return `---\n${lines.join('\n')}\n---\n\n`;
}

/** `notes.md` -> `notes_2026-08-13T09-41-07.md`, for the "rename" conflict strategy. */
export function timestampedMarkdownName(baseName: string, now = new Date()): string {
  const timestamp = now.toISOString().replace(/[:.]/g, '-').slice(0, 19);
  return `${baseName}_${timestamp}.md`;
}
