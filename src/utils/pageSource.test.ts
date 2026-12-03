import { describe, expect, it, vi } from 'vitest';
import { cachePage, pdfPageNumber, pageSourceFromPdfDoc, singlePageSource } from './pageSource';

describe('pdfPageNumber', () => {
  it('maps 0-based indexes to pdfjs 1-based page numbers', () => {
    expect(pdfPageNumber(0, 3)).toBe(1);
    expect(pdfPageNumber(1, 3)).toBe(2);
    expect(pdfPageNumber(2, 3)).toBe(3);
    expect(pdfPageNumber(0, 1)).toBe(1);
  });

  it('rejects indexes outside [0, numPages)', () => {
    expect(() => pdfPageNumber(-1, 3)).toThrow(RangeError);
    expect(() => pdfPageNumber(3, 3)).toThrow(RangeError);
    expect(() => pdfPageNumber(0, 0)).toThrow(RangeError);
    expect(() => pdfPageNumber(1.5, 3)).toThrow(RangeError);
    expect(() => pdfPageNumber(Number.NaN, 3)).toThrow(RangeError);
  });
});

describe('singlePageSource', () => {
  it('exposes one constant page', async () => {
    const source = singlePageSource('data:image/png;base64,AAA');
    expect(source.count).toBe(1);
    await expect(source.page(0)).resolves.toBe('data:image/png;base64,AAA');
    expect(source.dispose).toBeUndefined();
  });

  it('rejects any index other than 0', async () => {
    const source = singlePageSource('data:image/png;base64,AAA');
    await expect(source.page(1)).rejects.toThrow(RangeError);
  });
});

describe('pageSourceFromPdfDoc', () => {
  it('delegates count, render and dispose to the doc handle', async () => {
    const renderPage = vi.fn(async (i: number) => `page-${i}`);
    const destroy = vi.fn(async () => {});
    const source = pageSourceFromPdfDoc({ numPages: 4, renderPage, destroy });

    expect(source.count).toBe(4);
    await expect(source.page(2)).resolves.toBe('page-2');
    expect(renderPage).toHaveBeenCalledWith(2);
    await source.dispose!();
    expect(destroy).toHaveBeenCalledTimes(1);
  });
});

describe('cachePage', () => {
  const keys = (cache: Map<number, string>) => [...cache.keys()];

  it('keeps at most the limit of entries, evicting the oldest', () => {
    const cache = new Map<number, string>();
    for (let i = 0; i < 5; i++) cachePage(cache, i, `uri-${i}`);
    expect(cache.size).toBe(3);
    expect(keys(cache)).toEqual([2, 3, 4]);
    expect(cache.get(4)).toBe('uri-4');
  });

  it('treats a re-inserted index as newest (bump-on-set)', () => {
    const cache = new Map<number, string>();
    for (const i of [0, 1, 2]) cachePage(cache, i, `uri-${i}`);
    // Revisit page 0, then insert a new page: the evicted entry is 1, not 0.
    cachePage(cache, 0, 'uri-0-again');
    cachePage(cache, 3, 'uri-3');
    expect(keys(cache)).toEqual([2, 0, 3]);
    expect(cache.get(0)).toBe('uri-0-again');
  });

  it('does not grow past a tighter custom limit', () => {
    const cache = new Map<number, string>();
    cachePage(cache, 0, 'a', 1);
    cachePage(cache, 1, 'b', 1);
    expect(keys(cache)).toEqual([1]);
  });

  it('keeps one entry per index', () => {
    const cache = new Map<number, string>();
    cachePage(cache, 2, 'first');
    cachePage(cache, 2, 'second');
    expect(cache.size).toBe(1);
    expect(cache.get(2)).toBe('second');
  });
});
