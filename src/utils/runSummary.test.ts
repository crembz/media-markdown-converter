import { describe, expect, it } from 'vitest';
import { formatClock, formatWallClock, runTotalsText, watchRunText } from './runSummary';

describe('runTotalsText', () => {
  it('joins the non-zero parts in converted/skipped/failed order', () => {
    expect(runTotalsText({ converted: 3, skipped: 1, failed: 2 })).toBe('3 converted, 1 skipped, 2 failed');
  });

  it('omits zero parts', () => {
    expect(runTotalsText({ converted: 2, skipped: 0, failed: 0 })).toBe('2 converted');
    expect(runTotalsText({ converted: 0, skipped: 0, failed: 4 })).toBe('4 failed');
    expect(runTotalsText({ converted: 0, skipped: 5, failed: 0 })).toBe('5 skipped');
  });

  it('returns null when nothing was counted', () => {
    expect(runTotalsText({ converted: 0, skipped: 0, failed: 0 })).toBeNull();
  });
});

describe('watchRunText', () => {
  it('uses the fixed two-count format, zero failed included on purpose', () => {
    expect(watchRunText(3, 0)).toBe('3 converted, 0 failed');
    expect(watchRunText(2, 1)).toBe('2 converted, 1 failed');
    expect(watchRunText(0, 0)).toBe('0 converted, 0 failed');
  });
});

describe('formatWallClock', () => {
  // Local-timezone construction (new Date(y, m, d, h, min)) so the assertion
  // holds in whatever zone vitest runs — formatWallClock reads getHours/
  // getMinutes, the same local fields.
  it('renders a zero-padded 24-hour HH:MM stamp', () => {
    expect(formatWallClock(new Date(2026, 11, 5, 14, 32, 45).getTime())).toBe('14:32');
    expect(formatWallClock(new Date(2026, 0, 1, 9, 5).getTime())).toBe('09:05');
    expect(formatWallClock(new Date(2026, 5, 15, 0, 0).getTime())).toBe('00:00');
    expect(formatWallClock(new Date(2026, 5, 15, 23, 59).getTime())).toBe('23:59');
  });

  it('drops seconds — the stamp is a time of day, not a duration', () => {
    // formatClock (same module, below) would render this as "14:32:00"; the
    // two formatters coexist on purpose (see runSummary.ts).
    expect(formatWallClock(new Date(2026, 11, 5, 14, 32, 0).getTime())).toBe('14:32');
  });
});

describe('formatClock', () => {
  // D12: lived in StatusBar until the elapsed clock and the split line moved
  // into the live output panel; pinned now that it is in-module.
  it('pads sub-hour durations mm:ss', () => {
    expect(formatClock(0)).toBe('00:00');
    expect(formatClock(42)).toBe('00:42');
    expect(formatClock(252)).toBe('04:12');
    expect(formatClock(3599)).toBe('59:59');
  });

  it('switches to h:mm:ss past an hour', () => {
    expect(formatClock(3600)).toBe('1:00:00');
    expect(formatClock(12967)).toBe('3:36:07');
  });

  it('floors and clamps negatives to zero', () => {
    expect(formatClock(42.9)).toBe('00:42');
    expect(formatClock(-5)).toBe('00:00');
  });
});