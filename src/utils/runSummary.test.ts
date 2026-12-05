import { describe, expect, it } from 'vitest';
import { formatWallClock, runTotalsText, watchRunText } from './runSummary';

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
    // formatClock (StatusBar) would render this as "14:32:00"; the two
    // formatters coexist on purpose (see runSummary.ts).
    expect(formatWallClock(new Date(2026, 11, 5, 14, 32, 0).getTime())).toBe('14:32');
  });
});