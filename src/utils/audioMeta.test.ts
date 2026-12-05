import { describe, expect, it } from 'vitest';
import {
  SLIDER_MAX,
  dataUriByteSize,
  formatBytes,
  secondsToSlider,
  sliderToSeconds,
} from './audioMeta';

describe('secondsToSlider', () => {
  it('maps a real fraction onto the SLIDER_MAX scale and rounds', () => {
    expect(SLIDER_MAX).toBe(1000);
    expect(secondsToSlider(0, 100)).toBe(0);
    expect(secondsToSlider(50, 100)).toBe(500);
    expect(secondsToSlider(100, 100)).toBe(1000);
    expect(secondsToSlider(1, 3)).toBe(333); // 333.33 → rounds down
    expect(secondsToSlider(2, 3)).toBe(667); // 666.67 → rounds up
  });

  it('clamps below and above the track', () => {
    expect(secondsToSlider(-5, 100)).toBe(0);
    expect(secondsToSlider(150, 100)).toBe(SLIDER_MAX);
  });

  it('reports 0 for any duration that is not a real positive number', () => {
    expect(secondsToSlider(30, null)).toBe(0);
    expect(secondsToSlider(30, 0)).toBe(0);
    expect(secondsToSlider(30, -10)).toBe(0);
    expect(secondsToSlider(30, Number.NaN)).toBe(0);
    expect(secondsToSlider(30, Number.POSITIVE_INFINITY)).toBe(0); // live streams
  });

  it('reports 0 for a non-finite time', () => {
    expect(secondsToSlider(Number.NaN, 100)).toBe(0);
    expect(secondsToSlider(Number.POSITIVE_INFINITY, 100)).toBe(0);
  });
});

describe('sliderToSeconds', () => {
  it('maps a slider position onto real seconds', () => {
    expect(sliderToSeconds(0, 100)).toBe(0);
    expect(sliderToSeconds(500, 100)).toBe(50);
    expect(sliderToSeconds(1000, 90.5)).toBe(90.5);
    expect(sliderToSeconds(333, 3)).toBeCloseTo(0.999, 10);
  });

  it('clamps below and above the duration', () => {
    expect(sliderToSeconds(-50, 100)).toBe(0);
    expect(sliderToSeconds(2000, 100)).toBe(100);
  });

  it('reports 0 for a bad duration or a non-finite value', () => {
    expect(sliderToSeconds(500, 0)).toBe(0);
    expect(sliderToSeconds(500, -10)).toBe(0);
    expect(sliderToSeconds(500, Number.NaN)).toBe(0);
    expect(sliderToSeconds(500, Number.POSITIVE_INFINITY)).toBe(0);
    expect(sliderToSeconds(Number.NaN, 100)).toBe(0);
  });
});

describe('dataUriByteSize', () => {
  const wrap = (payload: string) => `data:audio/wav;base64,${payload}`;

  it('measures payloads with 0, 1 and 2 padding characters exactly', () => {
    // 'abc' → 'YWJj' (0 pad), 'ab' → 'YWI=' (1 pad), 'a' → 'YQ==' (2 pad)
    expect(dataUriByteSize(wrap('YWJj'))).toBe(3);
    expect(dataUriByteSize(wrap('YWI='))).toBe(2);
    expect(dataUriByteSize(wrap('YQ=='))).toBe(1);
    // Longer payload: 4 chars carry exactly 3 bytes each group.
    expect(dataUriByteSize(wrap('YWJjYWJjYWJj'))).toBe(9);
  });

  it('reports 0 for an empty payload', () => {
    expect(dataUriByteSize('data:audio/wav;base64,')).toBe(0);
  });

  it('returns null without a comma or without a base64 header', () => {
    expect(dataUriByteSize('not-a-data-uri')).toBeNull();
    expect(dataUriByteSize('')).toBeNull();
    expect(dataUriByteSize('data:audio/wav,YWJj')).toBeNull();
  });

  it('returns null for percent-encoded payloads (only base64 is measurable here)', () => {
    expect(dataUriByteSize('data:text/plain,hello%20world')).toBeNull();
  });

  it('splits on the FIRST comma only — later commas are payload', () => {
    // 'YQ=,=' is a 5-char payload with one trailing '=' → (5/4)*3 - 1 = 2.75.
    expect(dataUriByteSize('data:audio/wav;base64,YQ=,=')).toBe(2.75);
  });

  it('reports the raw formula for partial groups (FileReader output is always padded)', () => {
    // 8 payload chars with 1 trailing '=' → (8/4)*3 - 1 = 5.
    expect(dataUriByteSize('data:audio/wav;base64,YWJjYWQ=')).toBe(5);
  });
});

describe('formatBytes', () => {
  it('renders plain bytes as an integer', () => {
    expect(formatBytes(0)).toBe('0 B');
    expect(formatBytes(1)).toBe('1 B');
    expect(formatBytes(820)).toBe('820 B');
    expect(formatBytes(1023)).toBe('1023 B');
    expect(formatBytes(512.5)).toBe('513 B'); // rounds, half up
  });

  it('steps on 1024 and shows one decimal below 10, integers from 10 up', () => {
    expect(formatBytes(1024)).toBe('1 KB'); // no trailing '.0'
    expect(formatBytes(1536)).toBe('1.5 KB');
    expect(formatBytes(1024 * 10 - 1)).toBe('10 KB'); // 9.999 → rounds to 10
    expect(formatBytes(1024 * 12)).toBe('12 KB');
    expect(formatBytes(3.2 * 1024 * 1024)).toBe('3.2 MB');
    expect(formatBytes(1024 * 1024 * 1024)).toBe('1 GB');
    expect(formatBytes(1.5 * 1024 * 1024 * 1024)).toBe('1.5 GB');
  });

  it('caps at GB — a terabyte keeps counting in GB', () => {
    expect(formatBytes(1024 * 1024 * 1024 * 1024)).toBe('1024 GB');
  });

  it('renders zero, negatives and non-finite inputs as 0 B', () => {
    expect(formatBytes(-1)).toBe('0 B');
    expect(formatBytes(-1_000_000)).toBe('0 B');
    expect(formatBytes(Number.NaN)).toBe('0 B');
    expect(formatBytes(Number.POSITIVE_INFINITY)).toBe('0 B');
  });
});
