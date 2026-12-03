import { describe, expect, it } from 'vitest';
import { isUnlimitedOcrModel, parseGroundedOcr } from './unlimited-ocr';

describe('isUnlimitedOcrModel', () => {
  it('matches model ids containing unlimited-ocr, case-insensitively', () => {
    expect(isUnlimitedOcrModel('unlimited-ocr')).toBe(true);
    expect(isUnlimitedOcrModel('Unlimited-OCR')).toBe(true);
    expect(isUnlimitedOcrModel('models/unlimited-ocr-3b')).toBe(true);
  });

  it('rejects other model ids', () => {
    expect(isUnlimitedOcrModel('gpt-4o')).toBe(false);
    expect(isUnlimitedOcrModel('llama-ocr')).toBe(false);
    expect(isUnlimitedOcrModel('unlimited')).toBe(false);
    expect(isUnlimitedOcrModel('')).toBe(false);
  });
});

describe('parseGroundedOcr', () => {
  it('strips the grounded prefix and keeps the content, in order', () => {
    const raw = [
      'text [48, 33, 228, 92]P20260913',
      'title [266, 99, 639, 161]Missions Experiences',
      "text [43, 143, 993, 255]• Missionaries don't have access to church.",
    ].join('\n');
    expect(parseGroundedOcr(raw)).toBe(
      [
        'P20260913',
        'Missions Experiences',
        "• Missionaries don't have access to church.",
      ].join('\n'),
    );
  });

  it('tolerates coordinates with no spaces after the commas', () => {
    expect(parseGroundedOcr('text [10,20,30,40]compact coords')).toBe('compact coords');
  });

  it('drops lines whose content is a standalone no-text tag', () => {
    for (const tag of ['[Non-Text]', '[NO TEXT]', '[EMPTY]', '[Figure]', '[Table_Title]', '[Unreadable]']) {
      expect(parseGroundedOcr(`text [10, 20, 30, 40]${tag}`)).toBe('');
    }
  });

  it('passes non-matching lines through unchanged', () => {
    const raw = 'Sure, here is the OCR result:\nno coordinates at all';
    expect(parseGroundedOcr(raw)).toBe(raw);
  });

  it('preserves blank lines', () => {
    expect(parseGroundedOcr('text [1, 2, 3, 4]line one\n\nplain line two')).toBe('line one\n\nplain line two');
  });

  it('returns the empty string for empty input', () => {
    expect(parseGroundedOcr('')).toBe('');
  });

  it('handles a mixed page end to end', () => {
    const raw = [
      'Sure, here is the OCR result:',
      'text [48, 33, 228, 92]P20260913',
      'title [266, 99, 639, 161]Missions Experiences',
      'text [10, 20, 30, 40][Figure]',
      "text [43, 143, 993, 255]• Missionaries don't have access to church.",
    ].join('\n');
    expect(parseGroundedOcr(raw)).toBe(
      [
        'Sure, here is the OCR result:',
        'P20260913',
        'Missions Experiences',
        "• Missionaries don't have access to church.",
      ].join('\n'),
    );
  });
});
