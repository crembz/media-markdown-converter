import { describe, expect, it } from 'vitest';
import { OCR_SYSTEM_PROMPT, withCustomInstructions } from './prompt';

describe('withCustomInstructions', () => {
  it('returns the base verbatim when no extra is given', () => {
    expect(withCustomInstructions('BASE')).toBe('BASE');
    expect(withCustomInstructions('BASE', undefined)).toBe('BASE');
  });

  it('treats blank and whitespace-only extras as absent (unset config = byte-identical requests)', () => {
    expect(withCustomInstructions('BASE', '')).toBe('BASE');
    expect(withCustomInstructions('BASE', '   ')).toBe('BASE');
    expect(withCustomInstructions('BASE', '\n \t ')).toBe('BASE');
  });

  it('appends a trailing section with the trimmed extra', () => {
    expect(withCustomInstructions('BASE', '  Prefer markdown tables.  '))
      .toBe('BASE\n\n## Additional instructions\nPrefer markdown tables.');
  });

  it('keeps the base intact and the multi-line extra intact (only outer whitespace trimmed)', () => {
    const extra = '\n- The speaker is Mara.\n- Transcribe in Portuguese.\n';
    const out = withCustomInstructions(OCR_SYSTEM_PROMPT, extra);
    expect(out.startsWith(OCR_SYSTEM_PROMPT)).toBe(true);
    expect(out).toBe(`${OCR_SYSTEM_PROMPT}\n\n## Additional instructions\n- The speaker is Mara.\n- Transcribe in Portuguese.`);
  });

  it('does not mention the section when the base is unchanged', () => {
    expect(withCustomInstructions(OCR_SYSTEM_PROMPT, '  ')).not.toContain('## Additional instructions');
    expect(withCustomInstructions(OCR_SYSTEM_PROMPT, 'tables')).toContain('## Additional instructions');
  });
});
