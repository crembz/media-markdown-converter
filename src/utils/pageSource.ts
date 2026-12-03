// PageSource: media you can address *by page index* without ever holding all
// pages in memory at once.
//
// The old flow rendered every PDF page to a JPEG data URI at load time and
// parked the whole array in React state — hundreds of MB for a long scan,
// almost all of it never looked at. Everything that consumes pages (the
// convert loop, the preview's Prev/Next) touches one index at a time, so the
// abstraction exposes exactly that: a count and a `page(i)` that renders on
// demand. A PDF is the lazy case (one pdfjs doc kept open, pages rendered per
// call); a single image or audio file is the trivial case (`singlePageSource`
// over one already-read data URI).
//
// Lives here rather than in `pdf.ts` so the pure parts are unit-testable:
// `pdf.ts` pulls in pdfjs-dist and the `?worker&url` Vite import, which the
// node-env vitest project cannot load. Same leaf-module precedent as
// `pathGuards.ts` / `fileKind.ts`.

/**
 * An index-addressable sequence of page images (JPEG/PNG data URIs, or for
 * audio the one recording data URI).
 *
 * `dispose` releases whatever the source holds open — only PDFs need it (the
 * pdfjs document and its worker-side allocations). Callers that *open* a
 * source own it and must call `dispose` when done; a long batch frees each
 * file's document as soon as that file's turn is over instead of leaking one
 * doc per file.
 */
export interface PageSource {
  readonly count: number;
  /** Renders (or returns, if constant) the page at `index0`, 0-based. */
  page(index0: number): Promise<string>;
  dispose?(): Promise<void>;
}

/**
 * Maps a 0-based external page index to pdfjs's 1-based `getPage` number,
 * guarding the range. One home for the off-by-one so the handle, the convert
 * loop and the preview can never disagree about what "page 3" means.
 */
export function pdfPageNumber(index0: number, numPages: number): number {
  if (!Number.isInteger(index0) || index0 < 0 || index0 >= numPages) {
    throw new RangeError(
      `Page index ${index0} is out of range for a ${numPages}-page document`,
    );
  }
  return index0 + 1;
}

/**
 * A constant one-page source: the data URI is already in hand (image/audio
 * previews, path-less single-file loads), so `page` just returns it. Nothing
 * to dispose.
 */
export function singlePageSource(dataUri: string): PageSource {
  return {
    count: 1,
    async page(index0: number): Promise<string> {
      if (index0 !== 0) {
        throw new RangeError(
          `Page index ${index0} is out of range for a single-page source`,
        );
      }
      return dataUri;
    },
  };
}

/**
 * Adapts a `PdfDocHandle` (see `utils/pdf.ts`) to a `PageSource`. Typed
 * structurally on purpose — a type-only view of the handle keeps this module
 * free of any pdfjs import, which keeps it loadable in node-env tests.
 */
export function pageSourceFromPdfDoc(doc: {
  readonly numPages: number;
  renderPage(index0: number): Promise<string>;
  destroy(): Promise<void>;
}): PageSource {
  return {
    count: doc.numPages,
    page: (index0) => doc.renderPage(index0),
    dispose: () => doc.destroy(),
  };
}

/** Upper bound on the preview's rendered-page cache (see `cachePage`). */
export const PAGE_CACHE_LIMIT = 3;

/**
 * Inserts `uri` for `index` into the preview's page cache and evicts the
 * oldest entries until at most `limit` remain.
 *
 * `delete`-before-`set` makes a revisited index the newest, so repeatedly
 * walking Prev/Next over the same window keeps that window hot. Lookup is a
 * plain `get` (no touch): preview navigation is ±1, so insertion-order
 * eviction is good enough at 3 entries, and a touch-on-read path would add a
 * mutation the callers have to remember. Mutates in place so the caller can
 * keep one Map in a ref.
 */
export function cachePage(
  cache: Map<number, string>,
  index: number,
  uri: string,
  limit: number = PAGE_CACHE_LIMIT,
): void {
  cache.delete(index);
  cache.set(index, uri);
  while (cache.size > limit) {
    const oldest = cache.keys().next();
    if (oldest.done) break;
    cache.delete(oldest.value);
  }
}
