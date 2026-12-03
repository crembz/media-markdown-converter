import { useState, useRef, useCallback, useEffect, memo } from 'react';

interface ImagePreviewProps {
  image: string;
  filename?: string;
  onReplace: () => void;
  totalPages?: number;
  currentPage?: number;
  onPageChange?: (page: number) => void;
}

function extractDimensions(img: HTMLImageElement): { width: number; height: number } {
  return {
    width: img.naturalWidth,
    height: img.naturalHeight,
  };
}

function ImagePreview({ image, filename, onReplace, totalPages, currentPage, onPageChange }: ImagePreviewProps) {
  const [scale, setScale] = useState<number>(1);
  const [dimensions, setDimensions] = useState<{ width: number; height: number } | null>(null);
  const containerRef = useRef<HTMLDivElement>(null);
  const isMultiPage = totalPages && totalPages > 1;
  const isAudio = image.startsWith('data:audio/');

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
      const delta = e.deltaY > 0 ? -0.1 : 0.1;
      setScale((prev) => Math.min(Math.max(prev + delta, 0.25), 4));
    },
    [],
  );

  const handleResetZoom = useCallback(() => {
    setScale(1);
  }, []);

  const handlePrevPage = useCallback(() => {
    if (onPageChange && currentPage && currentPage > 0) {
      onPageChange(currentPage - 1);
    }
  }, [onPageChange, currentPage]);

  const handleNextPage = useCallback(() => {
    if (onPageChange && currentPage !== undefined && totalPages && currentPage < totalPages - 1) {
      onPageChange(currentPage + 1);
    }
  }, [onPageChange, currentPage, totalPages]);

  useEffect(() => {
    setScale(1);
    setDimensions(null);
  }, [image]);

  // React attaches `wheel` as a passive listener at the root, so
  // e.preventDefault() inside an onWheel prop is a no-op — a native
  // non-passive listener is the only way to stop the container scrolling
  // underneath while zooming.
  useEffect(() => {
    const el = containerRef.current;
    // The audio branch renders early and never mounts this div.
    if (!el) return;
    el.addEventListener('wheel', handleWheel, { passive: false });
    return () => el.removeEventListener('wheel', handleWheel);
  }, [handleWheel]);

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
          <audio controls src={image} style={{ width: '100%', maxWidth: 480 }} />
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
            Page {currentPage! + 1} / {totalPages}
          </span>
        )}
        <span className="image-preview__zoom">{Math.round(scale * 100)}%</span>
        {isMultiPage && (
          <>
            <button type="button" className="btn-secondary" onClick={handlePrevPage} disabled={!currentPage}>
              Prev
            </button>
            <button type="button" className="btn-secondary" onClick={handleNextPage} disabled={currentPage !== undefined && currentPage >= (totalPages! - 1)}>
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

      <div
        ref={containerRef}
        className="image-preview__container"
      >
        <img
          src={image}
          alt="Uploaded document"
          className="image-preview__image"
          style={{ transform: `scale(${scale})` }}
          onLoad={handleLoad}
        />
      </div>
    </div>
  );
}

// Memoized: the `image` prop is a large data URI and App re-renders often
// during conversion; without this the preview re-renders on every update.
export default memo(ImagePreview);
