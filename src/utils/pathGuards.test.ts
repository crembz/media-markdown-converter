import { tmpdir } from 'os';
import { join, resolve, sep } from 'path';
import { describe, expect, it } from 'vitest';
import { MIME_TYPES } from './fileKind';
import {
  READABLE_EXTENSIONS,
  assertCleanupTempTarget,
  assertExtension,
  assertSafePath,
} from './pathGuards';

// An absolute directory on every platform — the guards demand absolute input,
// and paths are assembled with join()/sep so the suite is portable.
const ROOT = process.cwd();
const abs = (...segments: string[]) => join(ROOT, ...segments);

describe('assertSafePath', () => {
  it('rejects empty strings, relative paths, and non-strings', () => {
    expect(() => assertSafePath('', 'x')).toThrow('x: an absolute path is required');
    expect(() => assertSafePath('relative/note.png', 'x')).toThrow('x: an absolute path is required');
    expect(() => assertSafePath(42 as unknown as string, 'x')).toThrow('x: an absolute path is required');
    expect(() => assertSafePath(null as unknown as string, 'x')).toThrow('x: an absolute path is required');
  });

  it('rejects a leading ".." traversal — the absolute-path check catches it first', () => {
    // "../etc/passwd" is relative, so it never even reaches the
    // post-normalize traversal branch, on any platform.
    expect(() => assertSafePath(join('..', 'etc', 'passwd.png'), 'x')).toThrow('x: an absolute path is required');
  });

  it('resolves mid-path ".." segments lexically instead of rejecting them', () => {
    // Pinned normalize() behavior: on an absolute path, path.normalize()
    // collapses every ".." it can (one that would escape the root is clamped
    // to the root), so no ".." component survives and the "path traversal is
    // not allowed" branch only fires on platforms whose normalize() keeps
    // ".." segments (Windows UNC prefixes). A literal ".." can therefore
    // never survive as a filename component — it is always resolved away.
    expect(assertSafePath(`${ROOT}${sep}sub${sep}..${sep}note.png`, 'x')).toBe(join(ROOT, 'note.png'));
    expect(assertSafePath(`${ROOT}${sep}..${sep}note.png`, 'x')).toBe(resolve(ROOT, '..', 'note.png'));
  });

  it('returns the normalized path', () => {
    expect(assertSafePath(`${ROOT}${sep}.${sep}sub${sep}note.png`, 'x')).toBe(join(ROOT, 'sub', 'note.png'));
    expect(assertSafePath(abs('sub', 'note.png'), 'x')).toBe(join(ROOT, 'sub', 'note.png'));
  });
});

describe('assertExtension', () => {
  it('accepts a listed extension, case-insensitively, and returns the normalized path', () => {
    expect(assertExtension(`${ROOT}${sep}scan.PNG`, ['.png'], 'read')).toBe(join(ROOT, 'scan.PNG'));
    expect(assertExtension(abs('sub', 'note.Md'), ['.md'], 'write-file')).toBe(join(ROOT, 'sub', 'note.Md'));
  });

  it('rejects an unlisted extension', () => {
    expect(() => assertExtension(abs('notes.txt'), ['.md'], 'write-file'))
      .toThrow('write-file: unsupported file type ".txt"');
  });

  it('treats a dot-less name as an empty extension, not its last character', () => {
    // Historically ext = slice(lastIndexOf('.')) returned the final
    // character of a dot-less name, so this read `unsupported file type "e"`.
    expect(() => assertExtension(abs('Makefile'), ['.md'], 'write-file'))
      .toThrow('write-file: unsupported file type ""');
  });

  it('propagates the absolute-path guard', () => {
    expect(() => assertExtension('note.png', ['.png'], 'read')).toThrow('read: an absolute path is required');
  });

  it('READABLE_EXTENSIONS mirrors the fileKind MIME table', () => {
    expect(READABLE_EXTENSIONS).toEqual(Object.keys(MIME_TYPES));
    expect(READABLE_EXTENSIONS).toContain('.pdf');
    expect(READABLE_EXTENSIONS).toContain('.mp3');
    expect(READABLE_EXTENSIONS).toContain('.tif');
  });
});

describe('assertCleanupTempTarget', () => {
  // Exactly what main.ts passes: the system temp dir, no trailing separator.
  const tempRoot = tmpdir();
  const underRoot = (...segments: string[]) => join(tempRoot, ...segments);
  const TMP_ROOT_MSG = 'cleanup-temp-dir: only directories under the system temp directory can be removed';
  const OWN_DIRS_MSG = "cleanup-temp-dir: only this app's own temp directories can be removed";

  it('accepts mmc-audio-* chunk dirs and mmc-audio-in-* staging dirs under the temp root', () => {
    // One prefix deliberately covers both kinds this app creates (split-audio
    // staging uses 'mmc-audio-in-', ffmpeg chunk dirs use 'mmc-audio-').
    expect(assertCleanupTempTarget(underRoot('mmc-audio-ab12cd'), tempRoot))
      .toBe(resolve(tempRoot, 'mmc-audio-ab12cd'));
    expect(assertCleanupTempTarget(underRoot('mmc-audio-in-xy99'), tempRoot))
      .toBe(resolve(tempRoot, 'mmc-audio-in-xy99'));
  });

  it('rejects a path outside the temp root', () => {
    const outside = join(resolve(tempRoot, '..'), 'mmc-audio-x');
    expect(() => assertCleanupTempTarget(outside, tempRoot)).toThrow(TMP_ROOT_MSG);
  });

  it('rejects the sibling-prefix escape (tempRoot + "-evil")', () => {
    // "/tmp-evil/mmc-audio-x" passes a bare startsWith(tempRoot) check;
    // the separator appended in the comparison is what blocks it.
    expect(() => assertCleanupTempTarget(`${tempRoot}-evil${sep}mmc-audio-x`, tempRoot)).toThrow(TMP_ROOT_MSG);
  });

  it('rejects the temp root itself', () => {
    expect(() => assertCleanupTempTarget(tempRoot, tempRoot)).toThrow(TMP_ROOT_MSG);
  });

  it("rejects other apps' temp directories", () => {
    expect(() => assertCleanupTempTarget(underRoot('other', 'x'), tempRoot)).toThrow(OWN_DIRS_MSG);
  });

  it('rejects ".." traversals, whether they stay under the root or escape it', () => {
    // normalize/resolve collapse the "..", so /temp/mmc-audio-evil/../evil
    // lands in /temp/evil: still under the root, but past the app-prefix
    // check. Pinning both outcomes.
    expect(() => assertCleanupTempTarget(underRoot('mmc-audio-evil', '..', 'evil'), tempRoot)).toThrow(OWN_DIRS_MSG);
    expect(() => assertCleanupTempTarget(underRoot('mmc-audio-x', '..', '..', 'outside'), tempRoot)).toThrow(TMP_ROOT_MSG);
  });

  it('rejects a relative or empty dirPath via the absolute-path guard', () => {
    expect(() => assertCleanupTempTarget('mmc-audio-x', tempRoot)).toThrow('cleanup-temp-dir: an absolute path is required');
    expect(() => assertCleanupTempTarget('', tempRoot)).toThrow('cleanup-temp-dir: an absolute path is required');
  });

  it('works whether or not tempRoot carries a trailing separator', () => {
    expect(tempRoot.endsWith(sep)).toBe(false);
    const target = underRoot('mmc-audio-x');
    expect(assertCleanupTempTarget(target, tempRoot)).toBe(resolve(tempRoot, 'mmc-audio-x'));
    expect(assertCleanupTempTarget(target, tempRoot + sep)).toBe(resolve(tempRoot, 'mmc-audio-x'));
  });
});
