import { describe, expect, it } from 'vitest';
import { batchFileFromPath, pathsToBatchFiles } from './openFiles';

describe('batchFileFromPath', () => {
  it('maps image, PDF and audio paths to their batch kind', () => {
    expect(batchFileFromPath('/scans/page1.png')).toEqual({
      filePath: '/scans/page1.png', filename: 'page1.png', fileType: 'image',
    });
    expect(batchFileFromPath('/scans/contract.PDF')).toEqual({
      filePath: '/scans/contract.PDF', filename: 'contract.PDF', fileType: 'pdf',
    });
    expect(batchFileFromPath('/recs/meeting.m4a')).toEqual({
      filePath: '/recs/meeting.m4a', filename: 'meeting.m4a', fileType: 'audio',
    });
  });

  it('drops extensions the app cannot open (including its own .md output)', () => {
    expect(batchFileFromPath('/tmp/notes.txt')).toBeNull();
    expect(batchFileFromPath('/tmp/output.md')).toBeNull();
    expect(batchFileFromPath('/tmp/Makefile')).toBeNull();
    expect(batchFileFromPath('/tmp/archive.zip')).toBeNull();
  });

  it('takes the filename from the last path segment, on either separator', () => {
    expect(batchFileFromPath('C:\\Users\\me\\scan.jpg')?.filename).toBe('scan.jpg');
    expect(batchFileFromPath('/a/b/c/d.wav')?.filename).toBe('d.wav');
  });
});

describe('pathsToBatchFiles', () => {
  it('maps a burst, dropping unsupported and non-string entries', () => {
    const files = pathsToBatchFiles(['/a/ok.png', 'relative/nope.png', 7, null, '/a/bad.txt', '/a/ok2.mp3']);
    // 'relative/nope.png' maps (extension filter only — the main process
    // is the one guaranteeing absolute paths); 7/null/bad.txt do not.
    expect(files.map((f) => f.filename)).toEqual(['ok.png', 'nope.png', 'ok2.mp3']);
  });

  it('de-duplicates within the burst and against a caller-supplied seen set', () => {
    // The mount pull and the early open-files push can carry the same path;
    // the second sighting must not add a second batch row.
    const dupes = pathsToBatchFiles(['/a/x.png', '/a/x.png']);
    expect(dupes).toHaveLength(1);
    expect(pathsToBatchFiles(['/a/x.png', '/a/y.png'], new Set(['/a/x.png'])))
      .toEqual([{ filePath: '/a/y.png', filename: 'y.png', fileType: 'image' }]);
  });

  it('returns an empty list for no usable paths', () => {
    expect(pathsToBatchFiles([])).toEqual([]);
    expect(pathsToBatchFiles(['', '/x/notes.txt'])).toEqual([]);
  });
});
