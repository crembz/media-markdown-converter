/**
 * Pure helpers behind the audio card's custom controls (PLAN.md D15): the
 * seek-slider mapping, and deriving a human duration/size readout from what
 * the card actually has — a base64 data URI. App threads no File.size and
 * BatchFile has no size field (and no new IPC was allowed), so the byte size
 * is measured off the data URI payload itself. Pure: no React, no DOM;
 * audioMeta.test.ts pins the numbers.
 */

/**
 * The seek slider's internal resolution: one thousandth of the duration per
 * step, so the thumb has fine control on a 3-second clip and a 3-hour
 * recording alike. The card renders value/labels in real seconds; this scale
 * exists only so `step={1}` is enough precision for seeking.
 */
export const SLIDER_MAX = 1000;

/**
 * Playback time → slider position on the 0..SLIDER_MAX scale, clamped at both
 * ends. Anything that is not a real positive duration (null while metadata
 * is still loading, 0, NaN, Infinity — Infinity is what a live stream reports)
 * maps to 0, matching the slider's disabled state.
 */
export function secondsToSlider(time: number, duration: number | null): number {
  if (duration === null || !Number.isFinite(duration) || duration <= 0) return 0;
  if (!Number.isFinite(time)) return 0;
  return Math.min(SLIDER_MAX, Math.max(0, Math.round((time / duration) * SLIDER_MAX)));
}

/**
 * Slider position → playback time in seconds, clamped to 0..duration. A bad
 * duration or a non-finite slider value yields 0 (a currentTime assignment
 * of 0 is harmless where the mapping is meaningless anyway).
 */
export function sliderToSeconds(value: number, duration: number): number {
  if (!Number.isFinite(duration) || duration <= 0) return 0;
  if (!Number.isFinite(value)) return 0;
  return Math.min(duration, Math.max(0, (value / SLIDER_MAX) * duration));
}

/**
 * Exact byte length of a base64 data URI's decoded payload —
 * `(len / 4) * 3 - padding`, which is exact because every 4 base64 characters
 * carry 3 bytes and the `=` tail counts them back out. Percent-encoded data
 * URIs (no `;base64` header) return null: decoding them here would mean a
 * decode pass the card does not otherwise do, and a null size is simply
 * omitted from the readout. FileReader output (what the uploader produces)
 * is always padded-multiple-of-4 base64, so the arithmetic is exact for
 * every input the app feeds it; NaN results are guarded to null.
 */
export function dataUriByteSize(dataUri: string): number | null {
  const comma = dataUri.indexOf(',');
  if (comma < 0) return null;
  if (!dataUri.slice(0, comma).endsWith(';base64')) return null;
  const payload = dataUri.slice(comma + 1);
  // Valid base64 pads with at most 2 '='; count from the end, stop at 2 so a
  // malformed tail of '=' cannot subtract more than base64 ever reserves.
  let padding = 0;
  while (padding < 2 && payload.charAt(payload.length - 1 - padding) === '=') {
    padding += 1;
  }
  const bytes = (payload.length / 4) * 3 - padding;
  return Number.isFinite(bytes) ? bytes : null;
}

const BYTE_UNITS = ['B', 'KB', 'MB', 'GB'] as const;

/**
 * Byte count → human text on 1024 steps: '820 B', '1 KB', '1.5 KB',
 * '3.2 MB', '1 GB'. Plain bytes are always integers; other units show one
 * decimal below 10 and an integer from 10 up (a 10.4 MB number gains nothing
 * from the decimal, and trailing '.0' is trimmed). GB is the top unit —
 * recordings that reach terabytes keep counting in GB ('1024 GB') rather
 * than inventing a unit the app never shows. Negative, zero and non-finite
 * inputs all read '0 B'.
 */
export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  let value = bytes;
  let unit = 0;
  while (unit < BYTE_UNITS.length - 1 && value >= 1024) {
    value /= 1024;
    unit += 1;
  }
  const label = BYTE_UNITS[unit];
  if (label === 'B' || value >= 10) {
    return `${Math.round(value)} ${label}`;
  }
  const rounded = Math.round(value * 10) / 10;
  return `${Number.isInteger(rounded) ? String(rounded) : rounded.toFixed(1)} ${label}`;
}
