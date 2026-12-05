import { useState, useRef, useCallback, useEffect, memo, forwardRef, useImperativeHandle } from 'react';
import { cachePage, type PageSource } from '../utils/pageSource';
import { formatShortcut, isDarwin } from '../utils/platformGlyphs';
import AudioCard from './AudioCard';
import '../styles.imagepreview.css';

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

  // D16: shortcut copy carries the platform's glyph (D6's mechanism).
  const isMac = isDarwin(window.electronAPI?.platform);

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

  // D15: a plain wheel is deliberately left to native scrolling — that is how
  // a zoomed-in, overflowing page pans, and the old unconditional
  // preventDefault blocked exactly that. Only Ctrl (⌘ on mac: the trackpad
  // pinch gesture reports as ctrlKey, but a real ⌘+wheel must be caught too)
  // hijacks the wheel for zoom; its discoverability comes from the toolbar's
  // % reset button and the zoom tooltips, not from the gesture itself.
  const handleWheel = useCallback(
    (e: WheelEvent) => {
      if (!e.ctrlKey && !e.metaKey) return;
      e.preventDefault();
      const delta = e.deltaY > 0 ? -WHEEL_ZOOM_STEP : WHEEL_ZOOM_STEP;
      setScale((prev) => clampZoom(prev + delta));
    },
    [],
  );

  const zoomIn = useCallback(() => {
    setScale((prev) => clampZoom(prev + KEY_ZOOM_STEP));
  }, []);

  const zoomOut = useCallback(() => {
    setScale((prev) => clampZoom(prev - KEY_ZOOM_STEP));
  }, []);

  const handleResetZoom = useCallback(() => {
    setScale(1);
  }, []);

  // D6: App's +/−/0 shortcuts call this; since D15 the toolbar's zoom buttons
  // share the same callbacks, keeping the step/clamp source single. Functional
  // setScale keeps it safe against whatever scale the wheel/page effects last
  // left behind; the page-change effect below still resets to 100% like any
  // other zoom path.
  useImperativeHandle(ref, () => ({
    zoomIn,
    zoomOut,
    zoomReset: handleResetZoom,
  }), [zoomIn, zoomOut, handleResetZoom]);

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
  // non-passive listener is the only way Ctrl/⌘+wheel can cancel the
  // browser's own zoom. Plain wheel is deliberately NOT cancelled (D15):
  // it stays native container scroll, and only Ctrl/⌘+wheel hijacks to
  // zoom. The listener stays mounted for that single modifier case;
  // discoverability of the gesture comes from the % reset button and the
  // zoom tooltips, not from hijacking every wheel event.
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

        {/* D15: the custom AudioCard replaces the bare native <audio controls>
            (light-themed, inline width). The card owns its own hidden media
            element; PageSource/disposal above are untouched by the branch. */}
        <div className="image-preview__container image-preview__container--audio">
          <AudioCard src={pageUri!} filename={filename} />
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
        <span className="image-preview__spacer" />
        {/* D15 icon toolbar: page stepper (multi-page only) and zoom group.
            The % readout IS the reset action — one control per D15 spec, and
            the visible proof that zoom exists. Labels and tooltips are in the
            sentence case the D16 pass will keep. */}
        {isMultiPage && (
          <div className="image-preview__group">
            <button
              type="button"
              className="image-preview__tool-btn"
              onClick={handlePrevPage}
              disabled={currentPage === 0}
              aria-label="Previous page"
              title="Previous page"
            >
              <svg width="12" height="12" viewBox="0 0 12 12" aria-hidden="true">
                <polyline points="7.5,2.5 4,6 7.5,9.5" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
              </svg>
            </button>
            <button
              type="button"
              className="image-preview__tool-btn"
              onClick={handleNextPage}
              disabled={currentPage >= source.count - 1}
              aria-label="Next page"
              title="Next page"
            >
              <svg width="12" height="12" viewBox="0 0 12 12" aria-hidden="true">
                <polyline points="4.5,2.5 8,6 4.5,9.5" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
              </svg>
            </button>
          </div>
        )}
        <div className="image-preview__group">
          <button
            type="button"
            className="image-preview__tool-btn"
            onClick={zoomOut}
            aria-label="Zoom out"
            title={`Zoom out (${formatShortcut(isMac, 'scroll')})`}
          >
            <svg width="12" height="12" viewBox="0 0 12 12" aria-hidden="true">
              <circle cx="5.2" cy="5.2" r="3" fill="none" stroke="currentColor" strokeWidth="1.5" />
              <line x1="7.5" y1="7.5" x2="10.5" y2="10.5" stroke="currentColor" strokeWidth="1.5" />
              <line x1="3.6" y1="5.2" x2="6.8" y2="5.2" stroke="currentColor" strokeWidth="1.5" />
            </svg>
          </button>
          <button
            type="button"
            className="image-preview__tool-btn image-preview__tool-btn--readout"
            onClick={handleResetZoom}
            aria-label="Reset zoom"
            title="Reset zoom to 100%"
          >
            {Math.round(scale * 100)}%
          </button>
          <button
            type="button"
            className="image-preview__tool-btn"
            onClick={zoomIn}
            aria-label="Zoom in"
            title={`Zoom in (${formatShortcut(isMac, 'scroll')})`}
          >
            <svg width="12" height="12" viewBox="0 0 12 12" aria-hidden="true">
              <circle cx="5.2" cy="5.2" r="3" fill="none" stroke="currentColor" strokeWidth="1.5" />
              <line x1="7.5" y1="7.5" x2="10.5" y2="10.5" stroke="currentColor" strokeWidth="1.5" />
              <line x1="3.6" y1="5.2" x2="6.8" y2="5.2" stroke="currentColor" strokeWidth="1.5" />
              <line x1="5.2" y1="3.6" x2="5.2" y2="6.8" stroke="currentColor" strokeWidth="1.5" />
            </svg>
          </button>
        </div>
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
