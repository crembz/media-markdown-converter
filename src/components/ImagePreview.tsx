import { useState, useRef, useCallback, useEffect, memo, forwardRef, useImperativeHandle } from 'react';
import { cachePage, type PageSource } from '../utils/pageSource';

/**
 * Imperative zoom handle for App's global +/−/0 shortcuts (PLAN.md D6).
 * App holds this ref and calls it only while the preview is showing; the
 * handle is null while ImagePreview is unmounted, which is exactly when
 * the zoom keys must not fire.
 */
export interface ImagePreviewHandle {
  zoomIn(): void;
  zoomOut(): void;
  zoomReset(): void;
}

interface ImagePreviewProps {
  /**
   * Pages come from a lazy source (a PDF renders on demand; an image/audio
   * file returns its one constant data URI). Identity matters: memo() and the
   * page cache below both key on it, so App keeps it stable between renders.
   */
  source: PageSource;
  filename?: string;
  onReplace: () => void;
  currentPage?: number;
  onPageChange?: (page: number) => void;
}

function extractDimensions(img: HTMLImageElement): { width: number; height: number } {
  return {
    width: img.naturalWidth,
    height: img.naturalHeight,
  };
}

// Zoom bounds shared by the wheel handler and the D6 keyboard handle, so
// the two can never drift apart. The keyboard step is larger on purpose:
// a deliberate increment per press, not a trackpad notch.
const ZOOM_MIN = 0.25;
const ZOOM_MAX = 4;
const WHEEL_ZOOM_STEP = 0.1;
const KEY_ZOOM_STEP = 0.25;

function clampZoom(next: number): number {
  return Math.min(Math.max(next, ZOOM_MIN), ZOOM_MAX);
}

const ImagePreview = forwardRef<ImagePreviewHandle, ImagePreviewProps>(function ImagePreview(
  { source, filename, onReplace, currentPage = 0, onPageChange },
  ref,
) {
  const [scale, setScale] = useState<number>(1);
  const [dimensions, setDimensions] = useState<{ width: number; height: number } | null>(null);
  // The current page's data URI, rendered on demand by the effect below —
  // the component never holds more than this plus the small revisit cache.
  const [pageUri, setPageUri] = useState<string | null>(null);
  const [pageError, setPageError] = useState<string | null>(null);
  const containerRef = useRef<HTMLDivElement>(null);
  // Last PAGE_CACHE_LIMIT rendered pages, keyed by index, so walking
  // Prev/Next back over them is instant instead of re-rasterizing.
  const pageCacheRef = useRef(new Map<number, string>());
  const cacheOwnerRef = useRef<PageSource | null>(null);
  const isMultiPage = source.count > 1;
  // Audio previews are exactly what the URI says they are — the old prop was
  // a data URI too, so the branch keys unchanged; only how the URI arrives
  // (page 0 of the source) is new.
  const isAudio = pageUri !== null && pageUri.startsWith('data:audio/');

  // Rebind per source so a PageSource implementation that uses `this` stays
  // valid and the effect below only depends on `loadPage`.
  const loadPage = useCallback((index: number) => source.page(index), [source]);

  const handleLoad = useCallback(
    (e: React.SyntheticEvent<HTMLImageElement>) => {
      const target = e.currentTarget;
      setDimensions(extractDimensions(target));
    },
    [],
  );

  const handleWheel = useCallback(
    (e: WheelEvent) => {
      e.preventDefault();
      const delta = e.deltaY > 0 ? -WHEEL_ZOOM_STEP : WHEEL_ZOOM_STEP;
      setScale((prev) => clampZoom(prev + delta));
    },
    [],
  );

  const handleResetZoom = useCallback(() => {
    setScale(1);
  }, []);

  // D6: App's +/−/0 shortcuts call this. Functional setScale keeps it safe
  // against whatever scale the wheel/page effects last left behind; the
  // page-change effect below still resets to 100% like any other zoom path.
  useImperativeHandle(ref, () => ({
    zoomIn: () => setScale((prev) => clampZoom(prev + KEY_ZOOM_STEP)),
    zoomOut: () => setScale((prev) => clampZoom(prev - KEY_ZOOM_STEP)),
    zoomReset: handleResetZoom,
  }), [handleResetZoom]);

  const handlePrevPage = useCallback(() => {
    if (onPageChange && currentPage > 0) {
      onPageChange(currentPage - 1);
    }
  }, [onPageChange, currentPage]);

  const handleNextPage = useCallback(() => {
    if (onPageChange && currentPage < source.count - 1) {
      onPageChange(currentPage + 1);
    }
  }, [onPageChange, currentPage, source.count]);

  // Left/Right arrows page while the preview container has focus (PLAN.md D2).
  // Scoped to the container's own keydown, so it coexists with D6's planned
  // window-level shortcuts and with typing in the (audio-less) toolbar area.
  // Single-page previews leave the arrows to the browser's native scrolling.
  const handleContainerKeyDown = useCallback(
    (e: React.KeyboardEvent<HTMLDivElement>) => {
      if (!isMultiPage) return;
      if (e.key === 'ArrowLeft') {
        e.preventDefault();
        handlePrevPage();
      } else if (e.key === 'ArrowRight') {
        e.preventDefault();
        handleNextPage();
      }
    },
    [isMultiPage, handlePrevPage, handleNextPage],
  );

  useEffect(() => {
    // A new source (different file) invalidates the previous file's pages.
    if (cacheOwnerRef.current !== source) {
      cacheOwnerRef.current = source;
      pageCacheRef.current.clear();
    }
    let cancelled = false;
    const cached = pageCacheRef.current.get(currentPage);
    const request = cached !== undefined ? Promise.resolve(cached) : loadPage(currentPage);
    // setState only inside the callbacks (never synchronously in the effect
    // body) so a cache hit costs a microtask, not a cascade warning — see
    // the react-hooks note in eslint.config.js.
    request.then(
      (uri) => {
        if (cancelled) return;
        if (cached === undefined) cachePage(pageCacheRef.current, currentPage, uri);
        setPageError(null);
        setPageUri(uri);
      },
      (err: unknown) => {
        if (cancelled) return;
        console.error(`Failed to render page ${currentPage}:`, err);
        setPageUri(null);
        setPageError(err instanceof Error ? err.message : 'Failed to render page');
      },
    );
    return () => {
      cancelled = true;
    };
  }, [loadPage, source, currentPage]);

  useEffect(() => {
    setScale(1);
    setDimensions(null);
  }, [pageUri]);

  // React attaches `wheel` as a passive listener at the root, so
  // e.preventDefault() inside an onWheel prop is a no-op — a native
  // non-passive listener is the only way to stop the container scrolling
  // underneath while zooming.
  useEffect(() => {
    const el = containerRef.current;
    // The audio branch renders early and never mounts this div; while a page
    // is still rendering there is no image container either.
    if (!el) return;
    el.addEventListener('wheel', handleWheel, { passive: false });
    return () => el.removeEventListener('wheel', handleWheel);
  }, [handleWheel, pageUri]);

  if (isAudio) {
    return (
      <div className="image-preview">
        <div className="image-preview__toolbar">
          {filename && <span className="image-preview__filename">{filename}</span>}
          <span className="image-preview__spacer" />
          <button type="button" className="btn-secondary" onClick={onReplace}>
            Replace
          </button>
        </div>

        <div className="image-preview__container">
          <audio controls src={pageUri!} style={{ width: '100%', maxWidth: 480 }} />
        </div>
      </div>
    );
  }

  return (
    <div className="image-preview">
      <div className="image-preview__toolbar">
        {filename && <span className="image-preview__filename">{filename}</span>}
        {dimensions && (
          <span className="image-preview__dimensions">
            {dimensions.width} &times; {dimensions.height}
          </span>
        )}
        {isMultiPage && (
          <span className="image-preview__pagenum">
            Page {currentPage + 1} / {source.count}
          </span>
        )}
        <span className="image-preview__zoom">{Math.round(scale * 100)}%</span>
        {isMultiPage && (
          <>
            <button type="button" className="btn-secondary" onClick={handlePrevPage} disabled={!currentPage}>
              Prev
            </button>
            <button type="button" className="btn-secondary" onClick={handleNextPage} disabled={currentPage >= source.count - 1}>
              Next
            </button>
          </>
        )}
        <button type="button" className="btn-secondary" onClick={handleResetZoom}>
          Reset Zoom
        </button>
        <button type="button" className="btn-secondary" onClick={onReplace}>
          Replace
        </button>
      </div>

      {/* Focusable so its arrow-key paging (and scrolling a zoomed page) is
          reachable from the keyboard; the global :focus-visible ring draws on
          it. role="group" + aria-label give it a name instead of an unnamed
          tab stop. The audio branch above has no pages, so it stays out of
          the tab order. */}
      <div
        ref={containerRef}
        className="image-preview__container"
        tabIndex={0}
        role="group"
        aria-label={
          isMultiPage
            ? `Document preview, page ${currentPage + 1} of ${source.count}. Use Left and Right arrow keys to change page.`
            : 'Document preview'
        }
        onKeyDown={handleContainerKeyDown}
      >
        {pageUri ? (
          <img
            src={pageUri}
            alt="Uploaded document"
            className="image-preview__image"
            style={{ transform: `scale(${scale})` }}
            onLoad={handleLoad}
          />
        ) : (
          <p className="image-preview__rendering">
            {pageError ?? 'Rendering page…'}
          </p>
        )}
      </div>
    </div>
  );
});

// Memoized: App re-renders often during conversion (every streamed chunk),
// and re-rendering the preview means re-decoding nothing less than re-running
// its effects. Meaningful because `source`/`onPageChange` are stable
// references in App state and `currentPage` only changes on navigation.
// memo() forwards the ref through to the forwardRef component, so App's
// zoom handle (D6) survives the memo boundary.
export default memo(ImagePreview);
