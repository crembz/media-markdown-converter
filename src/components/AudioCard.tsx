import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { formatClock } from '../utils/runSummary';
import {
  SLIDER_MAX,
  dataUriByteSize,
  formatBytes,
  secondsToSlider,
  sliderToSeconds,
} from '../utils/audioMeta';
import '../styles.imagepreview.css';

interface AudioCardProps {
  /** The recording as a data URI (page 0 of the preview's PageSource). */
  src: string;
  filename?: string;
}

/**
 * Styled replacement for the bare native `<audio controls>` (PLAN.md D15):
 * filename, duration and size readouts above custom play/seek controls.
 * The native media element stays in the DOM (display:none) as the single
 * playback engine — every state below comes from its events, so there is no
 * second clock to drift. Duration arrives via `loadedmetadata`; size is
 * derived from the base64 data URI itself (App threads no File.size, BatchFile
 * has no size field, and no new IPC was allowed — see utils/audioMeta.ts).
 *
 * Used ONLY by ImagePreview's audio branch, which remounts or swaps `src`
 * when the file/page changes; the `emptied` handler below resets the card
 * when the swap happens in place.
 */
export default function AudioCard({ src, filename }: AudioCardProps) {
  const audioRef = useRef<HTMLAudioElement>(null);
  const [isPlaying, setIsPlaying] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  // null until loadedmetadata — the native element reports NaN before that
  // (and forever for streams), which is exactly the "unknown" the UI needs.
  const [duration, setDuration] = useState<number | null>(null);

  // Pure derivation from `src`, so a swap in place updates it with no extra
  // state to keep in sync. Memoized because the payload scan runs on a
  // potentially multi-megabyte string and playback re-renders ~4×/second.
  const sizeBytes = useMemo(() => dataUriByteSize(src), [src]);

  // Mount-once wiring: all setState happens inside the event callbacks (never
  // synchronously in the effect body), so React 18 StrictMode's dev
  // double-mount (mount → cleanup → remount) is a no-op — the element
  // survives the remount and the listeners are re-attached symmetrically.
  useEffect(() => {
    const el = audioRef.current;
    if (!el) return;
    const onTimeUpdate = () => setCurrentTime(el.currentTime);
    const onLoadedMetadata = () =>
      setDuration(Number.isFinite(el.duration) ? el.duration : null);
    const onPlay = () => setIsPlaying(true);
    const onPause = () => setIsPlaying(false);
    // Swapping `src` in place (file/page change without a remount) fires
    // emptied and pauses the element natively; this is the card's reset.
    const onEmptied = () => {
      setCurrentTime(0);
      setDuration(null);
      setIsPlaying(false);
    };
    el.addEventListener('timeupdate', onTimeUpdate);
    el.addEventListener('loadedmetadata', onLoadedMetadata);
    el.addEventListener('play', onPlay);
    el.addEventListener('pause', onPause);
    el.addEventListener('emptied', onEmptied);
    return () => {
      el.removeEventListener('timeupdate', onTimeUpdate);
      el.removeEventListener('loadedmetadata', onLoadedMetadata);
      el.removeEventListener('play', onPlay);
      el.removeEventListener('pause', onPause);
      el.removeEventListener('emptied', onEmptied);
      // Playback must not outlive the card (page switch, file replace).
      el.pause();
    };
  }, []);

  const togglePlay = useCallback(() => {
    const a = audioRef.current;
    if (!a) return;
    if (a.paused) {
      // A rejection is the autoplay policy refusing outside a user gesture —
      // and this click IS the gesture; nothing left to report, swallow it.
      a.play().catch(() => {});
    } else {
      a.pause();
    }
  }, []);

  const handleSeek = (e: React.ChangeEvent<HTMLInputElement>) => {
    const a = audioRef.current;
    if (!a || duration === null) return;
    a.currentTime = sliderToSeconds(Number(e.target.value), duration);
    // Reflect the seek immediately; the element would echo it back via
    // timeupdate, but that fires only ~4×/s and the thumb would snap back.
    setCurrentTime(a.currentTime);
  };

  // Spacebar toggles playback ONLY while the card itself holds focus:
  // focus on the play button gets native Space activation, focus on the
  // slider must keep Space inert (its arrows are the seek affordance).
  const handleKeyDown = (e: React.KeyboardEvent<HTMLElement>) => {
    if (e.target !== e.currentTarget) return;
    if (e.key === ' ') {
      e.preventDefault();
      togglePlay();
    }
  };

  const meta = [
    duration ? formatClock(duration) : null,
    sizeBytes !== null ? formatBytes(sizeBytes) : null,
  ]
    .filter(Boolean)
    .join(' · ');

  return (
    <section
      className="audio-card"
      tabIndex={0}
      role="region"
      aria-label="Audio preview"
      onKeyDown={handleKeyDown}
    >
      <h2 className="audio-card__filename">{filename ?? 'Audio recording'}</h2>
      {meta && <p className="audio-card__meta">{meta}</p>}

      <div className="audio-card__controls">
        <button
          type="button"
          className="audio-card__play-btn"
          onClick={togglePlay}
          aria-label={isPlaying ? 'Pause' : 'Play'}
          title={isPlaying ? 'Pause' : 'Play'}
        >
          {isPlaying ? (
            <svg width="12" height="12" viewBox="0 0 12 12" aria-hidden="true">
              <line x1="4.4" y1="2.8" x2="4.4" y2="9.2" stroke="currentColor" strokeWidth="1.5" />
              <line x1="7.6" y1="2.8" x2="7.6" y2="9.2" stroke="currentColor" strokeWidth="1.5" />
            </svg>
          ) : (
            <svg width="12" height="12" viewBox="0 0 12 12" aria-hidden="true">
              <path
                d="M4 2.6 L9.4 6 L4 9.4 Z"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.5"
                strokeLinejoin="round"
              />
            </svg>
          )}
        </button>
        <span className="audio-card__time" aria-hidden="true">
          {formatClock(currentTime)}
        </span>
        <input
          type="range"
          className="audio-card__slider"
          min={0}
          max={SLIDER_MAX}
          step={1}
          value={secondsToSlider(currentTime, duration)}
          disabled={duration === null}
          aria-label="Seek"
          onChange={handleSeek}
        />
        <span className="audio-card__time" aria-hidden="true">
          {duration !== null ? formatClock(duration) : '–:––'}
        </span>
      </div>

      {/* No `controls` (D15: the custom row above is the UI). The element
          stays for playback — events fire on a display:none media element —
          and its hiding is what makes ui-shots wait on '.audio-card'. */}
      <audio ref={audioRef} className="audio-card__element" src={src} preload="metadata" />
    </section>
  );
}
