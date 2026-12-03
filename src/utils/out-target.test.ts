import { describe, expect, it } from 'vitest';
import { joinOutPath, resolveOutTarget } from './out-target';

const cfg = (over: { outputMode?: 'fixed' | 'source'; outputFolder?: string } = {}) => ({
  outputMode: over.outputMode,
  outputFolder: over.outputFolder,
});

describe('resolveOutTarget', () => {
  it('writes into the explicit folder in default (unset outputMode) config — today\'s behavior', () => {
    expect(resolveOutTarget({
      filename: 'notes.png',
      sourcePath: '/elsewhere/notes.png',
      config: cfg(),
      outputFolder: '/out',
    })).toEqual({ dir: '/out', mdName: 'notes.md' });
  });

  it('treats explicit "fixed" mode the same as unset', () => {
    expect(resolveOutTarget({
      filename: 'scan.pdf',
      config: cfg({ outputMode: 'fixed' }),
      outputFolder: '/out',
    })).toEqual({ dir: '/out', mdName: 'scan.md' });
  });

  it('an explicit folder wins even in "source" mode (Settings still means Settings)', () => {
    expect(resolveOutTarget({
      filename: 'a.png',
      sourcePath: '/src/a.png',
      config: cfg({ outputMode: 'source' }),
      outputFolder: '/out',
    })).toEqual({ dir: '/out', mdName: 'a.md' });
  });

  it('"source" mode without a folder writes next to the source file', () => {
    expect(resolveOutTarget({
      filename: 'notes.png',
      sourcePath: '/home/alex/scan/notes.png',
      config: cfg({ outputMode: 'source' }),
      outputFolder: null,
    })).toEqual({ dir: '/home/alex/scan/', mdName: 'notes.md' });
  });

  it('"source" mode resolves each batch entry against its own directory', () => {
    const base = { config: cfg({ outputMode: 'source' }), outputFolder: null } as const;
    expect(resolveOutTarget({ ...base, filename: 'a.png', sourcePath: '/one/a.png' }).dir).toBe('/one/');
    expect(resolveOutTarget({ ...base, filename: 'b.png', sourcePath: '/two/b.png' }).dir).toBe('/two/');
  });

  it('handles Windows source paths, keeping the drive-root separator', () => {
    expect(resolveOutTarget({
      filename: 'scan.jpg',
      sourcePath: 'C:\\Users\\alex\\Notes\\scan.jpg',
      config: cfg({ outputMode: 'source' }),
      outputFolder: null,
    })).toEqual({ dir: 'C:\\Users\\alex\\Notes\\', mdName: 'scan.md' });

    expect(resolveOutTarget({
      filename: 'scan.jpg',
      sourcePath: 'C:\\scan.jpg',
      config: cfg({ outputMode: 'source' }),
      outputFolder: null,
    }).dir).toBe('C:\\');
  });

  it('resolves a filesystem-root source to "/" without doubling separators', () => {
    const target = resolveOutTarget({
      filename: 'x.png',
      sourcePath: '/x.png',
      config: cfg({ outputMode: 'source' }),
      outputFolder: null,
    });
    expect(target.dir).toBe('/');
    expect(joinOutPath(target.dir, target.mdName)).toBe('/x.md');
  });

  it('fails path-less sources (clipboard drops) with a clear save-next-to-source error', () => {
    expect(() => resolveOutTarget({
      filename: 'clipboard.png',
      config: cfg({ outputMode: 'source' }),
      outputFolder: null,
    })).toThrow(/Save-next-to-source needs the file on disk/);

    // An empty string path (getPathForFile's answer for path-less files) is
    // just as path-less.
    expect(() => resolveOutTarget({
      filename: 'clipboard.png',
      sourcePath: '',
      config: cfg({ outputMode: 'source' }),
      outputFolder: null,
    })).toThrow(/Save-next-to-source needs the file on disk/);
  });

  it('rejects a path with no directory component', () => {
    expect(() => resolveOutTarget({
      filename: 'rel.png',
      sourcePath: 'rel.png',
      config: cfg({ outputMode: 'source' }),
      outputFolder: null,
    })).toThrow(/Save-next-to-source needs the file on disk/);
  });

  it('without a folder and without source mode there is no valid target', () => {
    expect(() => resolveOutTarget({
      filename: 'notes.png',
      sourcePath: '/src/notes.png',
      config: cfg(),
      outputFolder: null,
    })).toThrow(/No output folder is set/);
  });

  it('treats an empty-string folder as unset (getDefaultConfig seeds "")', () => {
    expect(() => resolveOutTarget({
      filename: 'notes.png',
      config: cfg({ outputFolder: '' }),
      outputFolder: '',
    })).toThrow(/No output folder is set/);
  });

  it('falls back to config.outputFolder when no run folder is passed', () => {
    expect(resolveOutTarget({
      filename: 'notes.png',
      config: cfg({ outputFolder: '/from-config' }),
    })).toEqual({ dir: '/from-config', mdName: 'notes.md' });
  });

  it('derives the .md name from the stripped source filename', () => {
    expect(resolveOutTarget({
      filename: 'Meeting Notes.PNG',
      config: cfg(),
      outputFolder: '/out',
    }).mdName).toBe('Meeting Notes.md');
  });
});

describe('joinOutPath', () => {
  it('joins with a single separator for plain directories', () => {
    expect(joinOutPath('/out', 'notes.md')).toBe('/out/notes.md');
    expect(joinOutPath('C:\\out', 'notes.md')).toBe('C:\\out/notes.md');
  });

  it('never doubles a trailing separator', () => {
    expect(joinOutPath('/out/', 'notes.md')).toBe('/out/notes.md');
    expect(joinOutPath('C:\\', 'notes.md')).toBe('C:\\notes.md');
  });
});
