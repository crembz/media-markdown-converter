import { describe, expect, it } from 'vitest';
import { PAGE_SEPARATOR, buildFrontmatter, interruptedNotice, stripExtension, timestampedMarkdownName } from './markdown';

describe('stripExtension', () => {
  it('drops the final extension', () => {
    expect(stripExtension('notes.png')).toBe('notes');
    expect(stripExtension('scan.tar.gz')).toBe('scan.tar');
  });

  it('leaves names without an extension alone', () => {
    expect(stripExtension('README')).toBe('README');
  });

  it('does not eat a leading dot on a dotfile', () => {
    expect(stripExtension('.env')).toBe('.env');
    expect(stripExtension('.png')).toBe('.png');
  });

  it('ignores dots that belong to a parent directory', () => {
    expect(stripExtension('/home/alex/v1.2/notes')).toBe('/home/alex/v1.2/notes');
  });
});

describe('timestampedMarkdownName', () => {
  it('appends a filesystem-safe timestamp', () => {
    const name = timestampedMarkdownName('notes', new Date('2026-08-14T09:41:07.123Z'));
    expect(name).toBe('notes_2026-08-14T09-41-07.md');
  });

  it('produces a name with no characters that are illegal on Windows', () => {
    const name = timestampedMarkdownName('notes', new Date('2026-01-02T03:04:05.000Z'));
    expect(name).not.toMatch(/[\\/:*?"<>|]/);
  });
});

describe('PAGE_SEPARATOR', () => {
  it('is a markdown thematic break padded by blank lines', () => {
    expect(PAGE_SEPARATOR).toBe('\n\n---\n\n');
  });
});

describe('buildFrontmatter', () => {
  it('returns empty string for an empty field set', () => {
    expect(buildFrontmatter({})).toBe('');
    expect(buildFrontmatter({ source: '', model: '', date: '' })).toBe('');
    expect(buildFrontmatter({ source: undefined, model: undefined, date: undefined })).toBe('');
  });

  it('emits a fenced YAML block in fixed key order, followed by a blank line', () => {
    expect(buildFrontmatter({
      source: '/home/alex/notes.png',
      model: 'gpt-4o',
      date: '2026-12-04T10:00:00.000Z',
    })).toBe('---\nsource: "/home/alex/notes.png"\nmodel: "gpt-4o"\ndate: "2026-12-04T10:00:00.000Z"\n---\n\n');
  });

  it('omits fields without values but keeps the rest', () => {
    expect(buildFrontmatter({ model: 'gpt-4o' })).toBe('---\nmodel: "gpt-4o"\n---\n\n');
    expect(buildFrontmatter({ date: '2026-12-04T10:00:00.000Z' })).toBe('---\ndate: "2026-12-04T10:00:00.000Z"\n---\n\n');
  });

  it('quotes values so injection-hostile filenames cannot break out of the scalar', () => {
    // A filename carrying a quote, a colon+space (new YAML key) and a fake
    // fence line must stay ONE quoted scalar on ONE YAML line.
    const evil = 'x"\nmodel: "pwned\n---\nname.png';
    const block = buildFrontmatter({ source: evil });
    const sourceLine = block.split('\n').find((l) => l.startsWith('source: '));
    expect(sourceLine).toBeDefined();
    // Round-trip: the double-quoted scalar decodes to the original name, and
    // it is the ONLY key the block declares.
    expect(JSON.parse(sourceLine!.slice('source: '.length))).toBe(evil);
    expect(block.split('\n').filter((l) => /^[a-z]+: /.test(l))).toEqual(['source: ' + JSON.stringify(evil)]);
  });

  it('escapes embedded double quotes and backslashes', () => {
    expect(buildFrontmatter({ source: 'C:\\notes\\say "hi".png' })).toBe(
      '---\nsource: "C:\\\\notes\\\\say \\"hi\\".png"\n---\n\n',
    );
  });

  it('escapes newlines and tabs inside a value', () => {
    const block = buildFrontmatter({ source: 'a\nb\tc\r.png' });
    expect(block).toBe('---\nsource: "a\\nb\\tc\\r.png"\n---\n\n');
    // fence, ONE key line (the escaped value adds no lines), fence, then the
    // closing fence's newline and the blank line's newline — split yields a
    // trailing '' for each newline the string ends with, hence 5 entries.
    expect(block.split('\n')).toHaveLength(5);
  });

  it('prefixes a body without touching it', () => {
    const doc = buildFrontmatter({ model: 'gpt-4o' }) + 'Hello **world**';
    expect(doc).toBe('---\nmodel: "gpt-4o"\n---\n\nHello **world**');
    // Disabled frontmatter ('') leaves the body byte-identical.
    expect(buildFrontmatter({}) + 'Hello **world**').toBe('Hello **world**');
  });
});

describe('interruptedNotice', () => {
  it('is a newline-prefixed markdown comment line', () => {
    const notice = interruptedNotice();
    expect(notice.startsWith('\n\n')).toBe(true);
    expect(notice.trim()).toMatch(/^<!-- .* -->$/);
  });

  it('appending it to partial text yields text ending in the marker', () => {
    const partial = 'Some streamed text';
    const final = partial + interruptedNotice();
    expect(final.endsWith(interruptedNotice())).toBe(true);
    expect(final).toBe('Some streamed text\n\n<!-- conversion interrupted — partial output -->');
  });
});
