import { describe, expect, it } from 'vitest';
import {
  ACCEPT_BY_MIME_TYPE,
  MIME_TYPES,
  getAudioMimeType,
  getFileKind,
  isAudioFile,
  isImageFile,
  isPdfFile,
  mimeTypeForPath,
} from './fileKind';

describe('extension matching', () => {
  it('is case-insensitive', () => {
    expect(isAudioFile('Recording.MP3')).toBe(true);
    expect(isImageFile('Scan.PNG')).toBe(true);
    expect(isPdfFile('Report.PDF')).toBe(true);
  });

  it('matches on the basename, not on directories that contain dots', () => {
    expect(isAudioFile('/home/a.mp3/notes.png')).toBe(false);
    expect(isImageFile('/home/a.mp3/notes.png')).toBe(true);
  });

  it('handles Windows separators', () => {
    expect(isImageFile('C:\\Users\\alex\\scan.jpg')).toBe(true);
  });

  it('rejects files with no extension', () => {
    expect(isAudioFile('recording')).toBe(false);
    expect(isImageFile('scan')).toBe(false);
  });
});

describe('getFileKind', () => {
  it('routes audio to the transcription path and everything else to OCR', () => {
    expect(getFileKind('interview.wav')).toBe('audio');
    expect(getFileKind('page.png')).toBe('document');
    expect(getFileKind('report.pdf')).toBe('document');
  });
});

describe('mime types', () => {
  it('maps .mp3 to audio/mpeg, not audio/mp3', () => {
    expect(getAudioMimeType('a.mp3')).toBe('audio/mpeg');
  });

  it('maps .m4a to audio/mp4', () => {
    expect(getAudioMimeType('a.m4a')).toBe('audio/mp4');
  });

  it('covers both tiff spellings', () => {
    expect(mimeTypeForPath('a.tif')).toBe('image/tiff');
    expect(mimeTypeForPath('a.tiff')).toBe('image/tiff');
  });

  it('falls back to audio/mpeg for unknown audio input', () => {
    expect(getAudioMimeType('a.unknown')).toBe('audio/mpeg');
  });
});

describe('ACCEPT_BY_MIME_TYPE', () => {
  // D13: ImageUploader's dropzone `accept` map used to be a hand-written copy
  // of this table (13 lines that had to be edited in lock-step with it).
  it('is the exact inverse of MIME_TYPES — every extension, under its own type', () => {
    const inverted = Object.entries(ACCEPT_BY_MIME_TYPE).flatMap(
      ([mime, extensions]) => extensions.map((ext) => [ext, mime] as const),
    );
    expect(new Set(inverted.map(([ext]) => ext))).toEqual(new Set(Object.keys(MIME_TYPES)));
    for (const [ext, mime] of inverted) {
      expect(MIME_TYPES[ext]).toBe(mime);
    }
  });

  it('groups the multi-spelling types the way the hand-written map did', () => {
    expect(ACCEPT_BY_MIME_TYPE['image/jpeg']).toEqual(['.jpg', '.jpeg']);
    expect(ACCEPT_BY_MIME_TYPE['image/tiff']).toEqual(['.tiff', '.tif']);
    expect(ACCEPT_BY_MIME_TYPE['application/pdf']).toEqual(['.pdf']);
  });

  it('uses only type/subtype shapes react-dropzone will not warn about', () => {
    for (const mime of Object.keys(ACCEPT_BY_MIME_TYPE)) {
      expect(mime).toMatch(/^\w+\/[-+.\w]+$/);
    }
  });
});
