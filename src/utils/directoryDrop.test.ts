import { describe, expect, it } from 'vitest';
import {
  WALK_MAX_FILES,
  collectDroppedFiles,
  isAcceptedMediaName,
  readDataTransferItems,
  walkDirectoryEntries,
  type DataTransferItemLike,
  type DirectoryEntryLike,
  type DirectoryReaderLike,
  type EntryLike,
} from './directoryDrop';

interface FakeSpec {
  name: string;
  /** Present on files — becomes the File body. */
  content?: string;
  children?: FakeSpec[];
  /** File whose file() invokes the error callback. */
  unreadableFile?: boolean;
  /** Directory whose reader always errors on readEntries. */
  unreadableDir?: boolean;
  /** Directory delivering its entries in batches of N (regression guard for
   * the readEntries loop — a single call only ever sees the first batch). */
  batchSize?: number;
}

function makeDir(spec: FakeSpec): DirectoryEntryLike {
  const children = (spec.children || []).map(makeEntry);
  return {
    isFile: false,
    isDirectory: true,
    name: spec.name,
    createReader(): DirectoryReaderLike {
      if (spec.unreadableDir) {
        return {
          readEntries: (_ok, err) => {
            err?.(new Error('EACCES'));
          },
        };
      }
      let cursor = 0;
      const size = spec.batchSize ?? children.length;
      return {
        readEntries: (ok) => {
          const batch = children.slice(cursor, cursor + size);
          cursor += batch.length;
          ok(batch);
        },
      };
    },
  };
}

function makeEntry(spec: FakeSpec): EntryLike {
  if (spec.children) return makeDir(spec);
  return {
    isFile: true,
    isDirectory: false,
    name: spec.name,
    file: (ok, err) => {
      if (spec.unreadableFile) {
        err?.(new Error('vanished'));
        return;
      }
      ok(new File([spec.content ?? 'x'], spec.name, { type: 'application/octet-stream' }));
    },
  } as EntryLike & { file(ok: (f: File) => void, err?: (e: unknown) => void): void };
}

function names(files: File[]): string[] {
  return files.map((f) => f.name).sort();
}

describe('isAcceptedMediaName', () => {
  it('accepts every image/audio/pdf extension from the fileKind tables', () => {
    for (const name of [
      'a.png', 'a.jpg', 'a.jpeg', 'a.gif', 'a.bmp', 'a.webp', 'a.tiff', 'a.tif',
      'a.pdf',
      'a.mp3', 'a.wav', 'a.m4a', 'a.flac', 'a.ogg', 'a.webm', 'a.aac',
    ]) {
      expect(isAcceptedMediaName(name)).toBe(true);
    }
  });

  it('rejects documents, extensionless names, and unknown types', () => {
    for (const name of ['notes.txt', 'page.md', 'doc.docx', 'noext', 'archive.zip', 'a.PNG.txt']) {
      expect(isAcceptedMediaName(name)).toBe(false);
    }
  });
});

describe('walkDirectoryEntries', () => {
  it('collects nested accepted files and skips everything fileKind rejects', async () => {
    const root = makeDir({
      name: 'scans',
      children: [
        { name: 'page1.png', content: '1' },
        { name: 'readme.txt' },
        { name: 'meeting.m4a', content: 'm' },
        { name: 'sub', children: [{ name: 'scan.pdf' }, { name: 'meta.json' }] },
      ],
    });
    const result = await walkDirectoryEntries([root]);
    expect(names(result.files)).toEqual(['meeting.m4a', 'page1.png', 'scan.pdf']);
    expect(result.truncated).toBe(false);
  });

  it('honors maxDepth (root is depth 0, so maxDepth 2 reaches two folder levels)', async () => {
    const root = makeDir({
      name: 'r',
      children: [
        { name: 'top.png' },
        { name: 'd1', children: [
          { name: 'one.png' },
          { name: 'd2', children: [
            { name: 'two.png' },
            { name: 'd3', children: [{ name: 'three.png' }] },
          ] },
        ] },
      ],
    });
    const limited = await walkDirectoryEntries([root], undefined, { maxDepth: 2 });
    expect(names(limited.files)).toEqual(['one.png', 'top.png', 'two.png']);
    const deeper = await walkDirectoryEntries([root], undefined, { maxDepth: 3 });
    expect(names(deeper.files)).toContain('three.png');
  });

  it('applies the default depth bound at 4 folder levels', async () => {
    const nest = (depth: number, leaf: FakeSpec): FakeSpec =>
      depth === 0 ? leaf : { name: `d${depth}`, children: [nest(depth - 1, leaf)] };
    // 4 folders below the drop → inside the default bound; 5 → past it.
    const inside = makeDir(nest(5, { name: 'ok.png' }));
    expect((await walkDirectoryEntries([inside])).files).toHaveLength(1);
    const outside = makeDir(nest(6, { name: 'ok.png' }));
    expect((await walkDirectoryEntries([outside])).files).toHaveLength(0);
  });

  it('caps at maxFiles and only reports truncated when work was actually dropped', async () => {
    const many = makeDir({
      name: 'r',
      children: ['a.png', 'b.png', 'c.png', 'd.png', 'e.png'].map((name) => ({ name })),
    });
    const over = await walkDirectoryEntries([many], undefined, { maxFiles: 3 });
    expect(over.files).toHaveLength(3);
    expect(over.truncated).toBe(true);

    const exact = await walkDirectoryEntries([many], undefined, { maxFiles: 5 });
    expect(exact.files).toHaveLength(5);
    expect(exact.truncated).toBe(false);
  });

  it('pumps readEntries until it returns an empty batch', async () => {
    const root = makeDir({
      name: 'r',
      batchSize: 2,
      children: ['a.png', 'b.png', 'c.png', 'd.png', 'e.png'].map((name) => ({ name })),
    });
    const result = await walkDirectoryEntries([root]);
    expect(result.files).toHaveLength(5);
  });

  it('skips an unreadable directory but keeps its siblings', async () => {
    const root = makeDir({
      name: 'r',
      children: [
        { name: 'locked', unreadableDir: true, children: [{ name: 'x.png' }] },
        { name: 'ok.png' },
        { name: 'fine', children: [{ name: 'y.pdf' }] },
      ],
    });
    const result = await walkDirectoryEntries([root]);
    expect(names(result.files)).toEqual(['ok.png', 'y.pdf']);
  });

  it('skips files that fail to open instead of failing the whole walk', async () => {
    const root = makeDir({
      name: 'r',
      children: [
        { name: 'gone.png', unreadableFile: true },
        { name: 'good.png' },
      ],
    });
    const result = await walkDirectoryEntries([root]);
    expect(names(result.files)).toEqual(['good.png']);
  });

  it('walks several dropped folders', async () => {
    const a = makeDir({ name: 'a', children: [{ name: 'one.png' }] });
    const b = makeDir({ name: 'b', children: [{ name: 'two.wav' }] });
    const result = await walkDirectoryEntries([a, b]);
    expect(names(result.files)).toEqual(['one.png', 'two.wav']);
  });
});

function fileItem(file: File): DataTransferItemLike {
  return { kind: 'file', getAsFile: () => file, webkitGetAsEntry: () => null };
}

function dirItem(entry: EntryLike): DataTransferItemLike {
  return { kind: 'file', getAsFile: () => null, webkitGetAsEntry: () => entry };
}

describe('readDataTransferItems', () => {
  it('separates loose files from folders and ignores non-file items', () => {
    const folder = makeDir({ name: 'notes', children: [{ name: 'p.png' }] });
    const items = [
      fileItem(new File(['x'], 'loose.pdf')),
      dirItem(folder),
      { kind: 'string', getAsFile: () => null },
    ];
    const { files, directories } = readDataTransferItems(items);
    expect(files.map((f) => f.name)).toEqual(['loose.pdf']);
    expect(directories.map((d) => d.name)).toEqual(['notes']);
  });

  it('falls back to getAsFile when webkitGetAsEntry is missing or returns null', () => {
    const noEntryApi = { kind: 'file', getAsFile: () => new File(['x'], 'a.png') };
    const { files, directories } = readDataTransferItems([noEntryApi]);
    expect(files.map((f) => f.name)).toEqual(['a.png']);
    expect(directories).toHaveLength(0);
  });

  it('tolerates a null item list', () => {
    expect(readDataTransferItems(null)).toEqual({ files: [], directories: [] });
  });
});

describe('collectDroppedFiles', () => {
  it('lists the loose files first, then the folder contents', async () => {
    const folder = makeDir({
      name: 'scans',
      children: [{ name: 'b.png' }, { name: 'skip.txt' }],
    });
    const result = await collectDroppedFiles([fileItem(new File(['x'], 'a.pdf')), dirItem(folder)]);
    expect(result.files.map((f) => f.name)).toEqual(['a.pdf', 'b.png']);
    expect(result.truncated).toBe(false);
  });

  it('caps the merged list and flags it truncated', async () => {
    const folder = makeDir({
      name: 'big',
      children: ['1.png', '2.png', '3.png'].map((name) => ({ name })),
    });
    const items = [
      fileItem(new File(['x'], 'loose.png')),
      dirItem(folder),
    ];
    const result = await collectDroppedFiles(items, undefined, { maxFiles: 3 });
    expect(result.files).toHaveLength(3);
    expect(result.truncated).toBe(true);
  });

  it('passes loose files through unfiltered (the accept gate screens them)', async () => {
    const result = await collectDroppedFiles([fileItem(new File(['x'], 'weird.xyz'))]);
    expect(result.files.map((f) => f.name)).toEqual(['weird.xyz']);
  });

  it('uses the default cap constant', async () => {
    expect(WALK_MAX_FILES).toBe(500);
  });
});
