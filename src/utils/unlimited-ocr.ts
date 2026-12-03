// The self-hosted "unlimited-ocr" model (served through an OpenAI-compatible
// endpoint) is a narrow OCR model trained on exactly two task prompts —
// "OCR:" and "Advanced Recognition:" — and it answers in a grounded line
// format rather than plain text:
//
//   text [48, 33, 228, 92]P20260913
//   title [266, 99, 639, 161]Missions Experiences
//
// Each line is `<type> [x1, y1, x2, y2]<content>`: the type is one non-space
// token (text, title, header, table, ...), the coordinates are 0-1000
// relative ints, and the content is the element's text. Elements that carry
// no text get one of a handful of standalone placeholder tags instead.
// Sending it a generic OCR system prompt makes it collapse (it regurgitates
// training-corpus fragments and loops), so the LLM service prompts it with
// the bare "OCR:" task prompt and no system message, and parseGroundedOcr
// below converts the grounded output back to plain text.

const GROUNDED_LINE = /^\S+\s+\[\d+(?:\s*,\s*\d+){3}\](.*)$/;

// Standalone contents that carry no text — a grounded line whose content is
// one of these is dropped instead of emitted as literal tag text.
const NO_TEXT_TAGS = new Set([
  '[Non-Text]',
  '[NO TEXT]',
  '[EMPTY]',
  '[Figure]',
  '[Table_Title]',
  '[Unreadable]',
]);

/** True for any model id naming the unlimited-ocr family, e.g. "unlimited-ocr" or "unlimited-ocr-3b". */
export function isUnlimitedOcrModel(modelId: string): boolean {
  return modelId.toLowerCase().includes('unlimited-ocr');
}

/**
 * Converts unlimited-ocr's grounded output to plain text: the
 * `<type> [x1, y1, x2, y2]` prefix is stripped from every matching line,
 * lines whose content is only a standalone no-text tag are dropped, and
 * everything else — blank lines, stray preamble lines, lines without
 * coordinates — passes through unchanged, in the original order.
 */
export function parseGroundedOcr(raw: string): string {
  return raw
    .split(/\r?\n/)
    .flatMap((line) => {
      const match = GROUNDED_LINE.exec(line);
      if (!match) return [line];
      const content = match[1];
      return NO_TEXT_TAGS.has(content.trim()) ? [] : [content];
    })
    .join('\n');
}
