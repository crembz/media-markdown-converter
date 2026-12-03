import * as pdfjsLib from 'pdfjs-dist';
import PdfJsWorker from 'pdfjs-dist/build/pdf.worker.min.mjs?worker&url';
import { JPEG_QUALITY, fitScale } from './image';
import { pdfPageNumber } from './pageSource';

pdfjsLib.GlobalWorkerOptions.workerSrc = PdfJsWorker;

// Upper bound on render scale. The effective scale is the smaller of this and
// whatever keeps the page within MAX_IMAGE_DIMENSION.
const RENDER_SCALE = 2;

async function renderPageToDataUri(pdf: pdfjsLib.PDFDocumentProxy, pageNum: number): Promise<string> {
  const page = await pdf.getPage(pageNum);

  // Size the canvas correctly up front. This used to render at RENDER_SCALE,
  // encode to JPEG, then decode that JPEG back into an Image and re-encode it
  // if the result was too large — a wasted decode per page, and two rounds of
  // lossy compression on the exact image the OCR model has to read. Final
  // dimensions are identical; the pixels are just cleaner.
  const unscaled = page.getViewport({ scale: 1 });
  const viewport = page.getViewport({
    scale: fitScale(unscaled.width, unscaled.height, RENDER_SCALE),
  });

  const canvas = document.createElement('canvas');
  canvas.width = viewport.width;
  canvas.height = viewport.height;

  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Failed to get canvas context');

  try {
    await page.render({ canvasContext: ctx, viewport }).promise;
    return canvas.toDataURL('image/jpeg', JPEG_QUALITY);
  } finally {
    // Drop the backing store now rather than waiting for GC; a long document
    // otherwise holds every page's canvas at once.
    canvas.width = 0;
    canvas.height = 0;
    page.cleanup();
  }
}

/**
 * A opened PDF whose pages render on demand. The pdfjs document proxy stays
 * open inside the handle — `renderPage` renders one page at a time and
 * `destroy()` releases the document. Callers that open a handle own it and
 * MUST call `destroy()` when done (or leak a worker-side doc per dropped
 * PDF); `destroy()` is idempotent so shared teardown paths can't double-fire.
 *
 * Page indexes are 0-based at this boundary; the pdfjs 1-based mapping lives
 * in `pdfPageNumber` (src/utils/pageSource.ts), shared with tests.
 */
export interface PdfDocHandle {
  readonly numPages: number;
  /** Renders page `index0` (0-based) to its own JPEG data URI. */
  renderPage(index0: number): Promise<string>;
  destroy(): Promise<void>;
}

/**
 * Parses a PDF and returns a lazy handle over it. Only the document
 * structure is touched here — no page is rasterized until `renderPage` is
 * called — which is the whole point: a 200-page scan used to cost 200 JPEG
 * data URIs held in React state up front, and previews/conversions almost
 * never look at most of them.
 *
 * Each page still renders to its own data URI and is sent to the LLM as a
 * separate request — deliberate, so local models don't blow their context on
 * a large document. Do not batch pages into one request.
 */
export async function openPdfDocument(source: File | Uint8Array): Promise<PdfDocHandle> {
  const data = source instanceof Uint8Array ? source : new Uint8Array(await source.arrayBuffer());

  // verbosity replaces what used to be done by swapping out console.warn and
  // console.error around the render loop to hide pdfjs's XFA chatter —
  // reassigning globals raced with anything else logging at the same time.
  const pdf = await pdfjsLib.getDocument({
    data,
    verbosity: pdfjsLib.VerbosityLevel.ERRORS,
  }).promise;

  let destroyed = false;
  const numPages = pdf.numPages;

  return {
    numPages,
    renderPage: async (index0: number): Promise<string> => {
      // pdfjs lets render() calls race on a destroyed doc and fail with
      // opaque worker errors; fail plainly here instead.
      if (destroyed) {
        throw new Error('PDF document has already been destroyed');
      }
      return renderPageToDataUri(pdf, pdfPageNumber(index0, numPages));
    },
    destroy: async (): Promise<void> => {
      if (destroyed) return;
      destroyed = true;
      await pdf.destroy();
    },
  };
}
