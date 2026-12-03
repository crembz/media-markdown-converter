import { describe, expect, it } from 'vitest';
import { extensionForMime, filesFromClipboard, type ClipboardItemLike, type ClipboardLike } from './pasteFiles';

function fileItem(file: File): ClipboardItemLike {
  return { kind: 'file', getAsFile: () => file };
}

function clipboard(...items: Array<ClipboardItemLike | undefined>): ClipboardLike {
  return { items };
}

describe('filesFromClipboard', () => {
  it('maps file items to Files and ignores text items', () => {
    const clip = clipboard(
      { kind: 'string', getAsFile: () => null },
      fileItem(new File(['a'], 'note.png', { type: 'image/png' })),
      fileItem(new File(['b'], 'voice.m4a', { type: 'audio/mp4' })),
    );
    const files = filesFromClipboard(clip);
    expect(files.map((f) => f.name)).toEqual(['note.png', 'voice.m4a']);
  });

  it('skips items whose getAsFile returns null and non-file kinds', () => {
    const clip = clipboard(
      { kind: 'file', getAsFile: () => null },
      { kind: 'string', getAsFile: () => new File(['x'], 'ghost.txt') },
      fileItem(new File(['a'], 'ok.pdf', { type: 'application/pdf' })),
    );
    expect(filesFromClipboard(clip).map((f) => f.name)).toEqual(['ok.pdf']);
  });

  it('names unnamed clipboard blobs from their MIME type', () => {
    const clip = clipboard(fileItem(new File(['blob'], '', { type: 'image/png' })));
    const [file] = filesFromClipboard(clip);
    expect(file.name).toBe('pasted.png');
    // Content survives the rename (the File was rebuilt from the blob).
    return file.text().then((text) => expect(text).toBe('blob'));
  });

  it('names unknown-type blobs with a bare placeholder', () => {
    const clip = clipboard(fileItem(new File(['x'], '', { type: '' })));
    expect(filesFromClipboard(clip)[0].name).toBe('pasted');
  });

  it('keeps named files byte-identical (no needless File rebuild)', () => {
    const original = new File(['img'], 'screenshot.png', { type: 'image/png' });
    const [mapped] = filesFromClipboard(clipboard(fileItem(original)));
    expect(mapped).toBe(original);
  });

  it('returns [] for a text-only clip and for a null clipboard', () => {
    expect(filesFromClipboard(clipboard({ kind: 'string', getAsFile: () => null }))).toEqual([]);
    expect(filesFromClipboard(null)).toEqual([]);
    expect(filesFromClipboard(undefined)).toEqual([]);
  });
});

describe('extensionForMime', () => {
  it('resolves the first table extension per MIME', () => {
    expect(extensionForMime('image/png')).toBe('.png');
    // .jpg precedes .jpeg in fileKind's table — first wins.
    expect(extensionForMime('image/jpeg')).toBe('.jpg');
    expect(extensionForMime('audio/mpeg')).toBe('.mp3');
    expect(extensionForMime('application/pdf')).toBe('.pdf');
  });

  it('returns empty for unknown types', () => {
    expect(extensionForMime('text/plain')).toBe('');
    expect(extensionForMime('')).toBe('');
  });
});
