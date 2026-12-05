import { describe, expect, it } from 'vitest';
import { WALK_MAX_FILES } from './directoryDrop';
import {
  decideWindowDrop,
  dragCarriesFiles,
  dragCarriesUriList,
  filesToDiskPaths,
  ingestNotice,
  shouldCancelDropDefault,
  shouldShowDropOverlay,
} from './windowDrop';

/** Minimal File stand-in — only `name` is ever read. */
function fakeFile(name: string): File {
  return { name } as File;
}

describe('dragCarriesFiles', () => {
  it('recognises an external file drag', () => {
    expect(dragCarriesFiles(['Files'])).toBe(true);
    expect(dragCarriesFiles(['Files', 'text/plain', 'text/html'])).toBe(true);
    // Firefox's internal type (react-dropzone screens for it the same way).
    expect(dragCarriesFiles(['application/x-moz-file'])).toBe(true);
  });

  it('ignores internal text/link drags', () => {
    expect(dragCarriesFiles(['text/plain'])).toBe(false);
    expect(dragCarriesFiles(['text/uri-list', 'text/plain'])).toBe(false);
    expect(dragCarriesFiles([])).toBe(false);
    expect(dragCarriesFiles(null)).toBe(false);
    expect(dragCarriesFiles(undefined)).toBe(false);
  });

  it('reads a frozen DataTransfer.types array like any other', () => {
    expect(dragCarriesFiles(Object.freeze(['Files']) as readonly string[])).toBe(true);
  });
});

describe('dragCarriesUriList', () => {
  it('spots a dropped link (a navigation risk, never an ingestion)', () => {
    expect(dragCarriesUriList(['text/uri-list'])).toBe(true);
    expect(dragCarriesUriList(['Files'])).toBe(false);
    expect(dragCarriesUriList(null)).toBe(false);
  });
});

describe('decideWindowDrop', () => {
  it('ingests a file drop nobody claimed while no dialog is open', () => {
    expect(decideWindowDrop({ hasFiles: true, defaultPrevented: false, dialogOpen: false }))
      .toBe('ingest');
  });

  it('stands down when an earlier handler already claimed the drop', () => {
    // The single-ingestion guarantee: react-dropzone's own drop runs first
    // (React delegates at the root container, below window), and its
    // preventDefault is the claim. Ingesting again would add every file twice.
    expect(decideWindowDrop({ hasFiles: true, defaultPrevented: true, dialogOpen: false }))
      .toBe('claimed');
  });

  it('swallows a drop while a modal dialog owns the screen', () => {
    expect(decideWindowDrop({ hasFiles: true, defaultPrevented: false, dialogOpen: true }))
      .toBe('dialog');
  });

  it('leaves non-file drags entirely alone', () => {
    // Not-files outranks both other flags: a text drag into a textarea is
    // neither the layer's ingestion business nor its prevention business.
    expect(decideWindowDrop({ hasFiles: false, defaultPrevented: false, dialogOpen: false }))
      .toBe('not-files');
    expect(decideWindowDrop({ hasFiles: false, defaultPrevented: true, dialogOpen: true }))
      .toBe('not-files');
  });

  it('reports the claim ahead of the dialog (someone else already handled it)', () => {
    expect(decideWindowDrop({ hasFiles: true, defaultPrevented: true, dialogOpen: true }))
      .toBe('claimed');
  });
});

describe('shouldCancelDropDefault', () => {
  it('cancels the navigation default for files and links', () => {
    expect(shouldCancelDropDefault({ hasFiles: true, hasUriList: false })).toBe(true);
    expect(shouldCancelDropDefault({ hasFiles: false, hasUriList: true })).toBe(true);
    expect(shouldCancelDropDefault({ hasFiles: true, hasUriList: true })).toBe(true);
  });

  it('leaves a plain text drop to the browser (text into a field still works)', () => {
    expect(shouldCancelDropDefault({ hasFiles: false, hasUriList: false })).toBe(false);
  });
});

describe('shouldShowDropOverlay', () => {
  it('shows only for a file drag with no dialog up', () => {
    expect(shouldShowDropOverlay({ hasFiles: true, dialogOpen: false })).toBe(true);
    expect(shouldShowDropOverlay({ hasFiles: true, dialogOpen: true })).toBe(false);
    expect(shouldShowDropOverlay({ hasFiles: false, dialogOpen: false })).toBe(false);
  });
});

describe('filesToDiskPaths', () => {
  it('maps files to their bridge-resolved paths in order', () => {
    const paths = new Map([['a.png', '/tmp/a.png'], ['b.pdf', '/tmp/b.pdf']]);
    const out = filesToDiskPaths(
      [fakeFile('a.png'), fakeFile('b.pdf')],
      (file) => paths.get(file.name) ?? '',
    );
    expect(out).toEqual({ paths: ['/tmp/a.png', '/tmp/b.pdf'], unresolved: [] });
  });

  it('routes path-less and rejecting files to unresolved, never to a bogus path', () => {
    // webUtils.getPathForFile REJECTS renderer-synthesized Files; a real
    // path-less drop returns ''. Both are "no path", not "the empty path".
    const out = filesToDiskPaths(
      [fakeFile('blob.png'), fakeFile('pasted.png'), fakeFile('ok.png')],
      (file) => {
        if (file.name === 'pasted.png') throw new Error('no path for synthesized file');
        return file.name === 'ok.png' ? '/tmp/ok.png' : '';
      },
    );
    expect(out.paths).toEqual(['/tmp/ok.png']);
    expect(out.unresolved).toEqual(['blob.png', 'pasted.png']);
  });

  it('collapses a repeated path inside one drop so the notice never repeats a name', () => {
    const out = filesToDiskPaths(
      [fakeFile('a.png'), fakeFile('a copy.png')],
      () => '/tmp/a.png',
    );
    expect(out.paths).toEqual(['/tmp/a.png']);
  });

  it('names an unnamed blob rather than dropping it silently', () => {
    expect(filesToDiskPaths([fakeFile('')], () => '').unresolved).toEqual(['unnamed file']);
  });

  it('handles an empty drop', () => {
    expect(filesToDiskPaths([], () => '/tmp/x')).toEqual({ paths: [], unresolved: [] });
  });
});

describe('ingestNotice', () => {
  it('is silent on a clean add', () => {
    expect(ingestNotice({ added: 3, received: 3 })).toBeNull();
  });

  it('reports the walk cap with the real limit', () => {
    const text = ingestNotice({ added: WALK_MAX_FILES, truncated: true, received: WALK_MAX_FILES + 40 });
    expect(text).toContain(String(WALK_MAX_FILES));
    expect(text).toMatch(/more than \d+ convertible files/);
  });

  it('names path-less files and points at Add files', () => {
    const text = ingestNotice({ added: 1, unresolved: ['clip.png'], received: 2 });
    expect(text).toContain('clip.png');
    expect(text).toContain('Add files');
  });

  it('explains a drop that added nothing new', () => {
    expect(ingestNotice({ added: 0, received: 2 })).toMatch(/Nothing new to add/);
  });

  it('stays quiet when nothing convertible arrived at all', () => {
    // A .zip drop is filtered before the funnel; inventing a message here
    // would fight the browser's own "no drop" cursor for no gain.
    expect(ingestNotice({ added: 0, received: 0 })).toBeNull();
  });

  it('stacks the truncation and path messages instead of dropping one', () => {
    const text = ingestNotice({ added: 10, truncated: true, unresolved: ['x.png'], received: 20 });
    expect(text).toContain('convertible files');
    expect(text).toContain('x.png');
    expect(text).not.toMatch(/Nothing new to add/);
  });
});
