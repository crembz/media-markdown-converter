import { describe, expect, it } from 'vitest';
import {
  CONTENT_MIN_WIDTH,
  LIVE_PANEL_DEFAULT_WIDTH,
  LIVE_PANEL_MIN_WIDTH,
  LIVE_PANEL_WIDTH_KEY,
  PANEL_HANDLE_WIDTH,
  PANEL_RESIZE_STEP,
  clampPanelWidth,
  maxPanelWidth,
  nudgePanelWidth,
  readStoredPanelWidth,
  writeStoredPanelWidth,
  type WidthStorage,
} from './splitWidth';

// A wide-enough container for the "unconstrained" cases: min content + min
// panel + handle + generous slack.
const WIDE = CONTENT_MIN_WIDTH + LIVE_PANEL_MIN_WIDTH + PANEL_HANDLE_WIDTH + 200;

describe('maxPanelWidth', () => {
  it('leaves the content and handle minimums out of the available width', () => {
    expect(maxPanelWidth(WIDE)).toBe(WIDE - CONTENT_MIN_WIDTH - PANEL_HANDLE_WIDTH);
  });

  it('never drops below the panel minimum — a too-narrow row squeezes the flexible content instead', () => {
    // 600px container: 600 - 480 - 16 = 104 < 320, so the floor wins.
    expect(maxPanelWidth(600)).toBe(LIVE_PANEL_MIN_WIDTH);
    expect(maxPanelWidth(0)).toBe(LIVE_PANEL_MIN_WIDTH);
  });
});

describe('clampPanelWidth', () => {
  it('passes a width that already fits', () => {
    expect(clampPanelWidth(500, WIDE)).toBe(500);
  });

  it('floors at the panel minimum', () => {
    expect(clampPanelWidth(10, WIDE)).toBe(LIVE_PANEL_MIN_WIDTH);
    expect(clampPanelWidth(-500, WIDE)).toBe(LIVE_PANEL_MIN_WIDTH);
  });

  it('caps at what is left after the content minimum', () => {
    expect(clampPanelWidth(100_000, 1000)).toBe(1000 - CONTENT_MIN_WIDTH - PANEL_HANDLE_WIDTH);
    expect(clampPanelWidth(100_000, 1000)).toBe(maxPanelWidth(1000));
  });

  it('keeps the panel minimum when even that does not fit', () => {
    expect(clampPanelWidth(900, 600)).toBe(LIVE_PANEL_MIN_WIDTH);
  });

  it('resolves a non-finite preference to the clamped default, never NaN', () => {
    const clamped = clampPanelWidth(Number.NaN, WIDE);
    expect(clamped).toBe(LIVE_PANEL_DEFAULT_WIDTH);
    expect(clampPanelWidth(Number.POSITIVE_INFINITY, 1000)).toBe(maxPanelWidth(1000));
    expect(Number.isFinite(clamped)).toBe(true);
  });
});

describe('nudgePanelWidth', () => {
  it('ArrowLeft widens the right-hand panel, ArrowRight narrows it', () => {
    expect(nudgePanelWidth(500, 'ArrowLeft', WIDE)).toBe(500 + PANEL_RESIZE_STEP);
    expect(nudgePanelWidth(500, 'ArrowRight', WIDE)).toBe(500 - PANEL_RESIZE_STEP);
  });

  it('Home resets to the default width', () => {
    expect(nudgePanelWidth(800, 'Home', WIDE)).toBe(LIVE_PANEL_DEFAULT_WIDTH);
  });

  it('unrelated keys just re-clamp the current width', () => {
    expect(nudgePanelWidth(500, 'Enter', WIDE)).toBe(500);
    expect(nudgePanelWidth(10, 'Enter', WIDE)).toBe(LIVE_PANEL_MIN_WIDTH);
  });

  it('respects both bounds while nudging', () => {
    expect(nudgePanelWidth(LIVE_PANEL_MIN_WIDTH, 'ArrowRight', WIDE)).toBe(LIVE_PANEL_MIN_WIDTH);
    const max = maxPanelWidth(1000);
    expect(nudgePanelWidth(max, 'ArrowLeft', 1000)).toBe(max);
  });
});

function fakeStorage(initial: Record<string, string> = {}): WidthStorage & { data: Record<string, string> } {
  const data = { ...initial };
  return {
    data,
    getItem: (key) => data[key] ?? null,
    setItem: (key, value) => {
      data[key] = value;
    },
  };
}

describe('readStoredPanelWidth', () => {
  it('reads the one frozen key', () => {
    expect(LIVE_PANEL_WIDTH_KEY).toBe('mmc.livePanelWidth');
    expect(readStoredPanelWidth(fakeStorage({ [LIVE_PANEL_WIDTH_KEY]: '500' }))).toBe(500);
  });

  it('returns null for missing, junk, sub-minimum or negative entries', () => {
    expect(readStoredPanelWidth(fakeStorage())).toBeNull();
    expect(readStoredPanelWidth(fakeStorage({ [LIVE_PANEL_WIDTH_KEY]: 'wide' }))).toBeNull();
    expect(readStoredPanelWidth(fakeStorage({ [LIVE_PANEL_WIDTH_KEY]: '' }))).toBeNull();
    expect(readStoredPanelWidth(fakeStorage({ [LIVE_PANEL_WIDTH_KEY]: '100' }))).toBeNull();
    expect(readStoredPanelWidth(fakeStorage({ [LIVE_PANEL_WIDTH_KEY]: '-420' }))).toBeNull();
    expect(readStoredPanelWidth(null)).toBeNull();
  });

  it('survives a throwing storage', () => {
    expect(readStoredPanelWidth({ getItem: () => { throw new Error('blocked'); }, setItem: () => {} })).toBeNull();
  });

  it('does NOT clamp the upper end — a width from a wider window stays intact for the caller', () => {
    expect(readStoredPanelWidth(fakeStorage({ [LIVE_PANEL_WIDTH_KEY]: '99999' }))).toBe(99999);
  });
});

describe('writeStoredPanelWidth', () => {
  it('round-trips through the reader', () => {
    const storage = fakeStorage();
    writeStoredPanelWidth(storage, 640);
    expect(storage.data[LIVE_PANEL_WIDTH_KEY]).toBe('640');
    expect(readStoredPanelWidth(storage)).toBe(640);
  });

  it('is a silent no-op on a throwing or absent storage', () => {
    expect(() => writeStoredPanelWidth({ getItem: () => null, setItem: () => { throw new Error('quota'); } }, 500))
      .not.toThrow();
    expect(() => writeStoredPanelWidth(null, 500)).not.toThrow();
  });
});
