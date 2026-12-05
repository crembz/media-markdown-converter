import { describe, expect, it } from 'vitest';
import { formatShortcut, isDarwin } from './platformGlyphs';

describe('isDarwin', () => {
  it('recognizes the darwin platform string', () => {
    expect(isDarwin('darwin')).toBe(true);
  });

  it('is false for the other NodeJS.Platform values', () => {
    expect(isDarwin('win32')).toBe(false);
    expect(isDarwin('linux')).toBe(false);
  });

  it('tolerates the missing electronAPI (undefined/null)', () => {
    expect(isDarwin(undefined)).toBe(false);
    expect(isDarwin(null)).toBe(false);
  });
});

describe('formatShortcut', () => {
  it('renders ⌘ variants on macOS', () => {
    expect(formatShortcut(true, 'Enter')).toBe('⌘Enter');
    expect(formatShortcut(true, ',')).toBe('⌘,');
    expect(formatShortcut(true, 'O')).toBe('⌘O');
    expect(formatShortcut(true, 'V')).toBe('⌘V');
  });

  it('renders Ctrl variants everywhere else', () => {
    expect(formatShortcut(false, 'Enter')).toBe('Ctrl+Enter');
    expect(formatShortcut(false, ',')).toBe('Ctrl+,');
    expect(formatShortcut(false, 'O')).toBe('Ctrl+O');
    expect(formatShortcut(false, 'V')).toBe('Ctrl+V');
  });

  it('takes the chord verbatim (no modifier pre-baked)', () => {
    // The chord is the bare key; the helper owns the modifier glyph.
    expect(formatShortcut(true, 'Enter')).not.toContain('Ctrl');
    expect(formatShortcut(false, 'Enter')).not.toContain('⌘');
  });
});