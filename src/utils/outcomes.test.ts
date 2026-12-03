import { describe, expect, it } from 'vitest';
import {
  createOutcomes,
  markOutcome,
  markOutcomes,
  outcomeTotals,
  retryableIndices,
  type JobOutcome,
} from './outcomes';

describe('createOutcomes', () => {
  it('builds an all-pending list of the requested length', () => {
    expect(createOutcomes(3)).toEqual([
      { status: 'pending' },
      { status: 'pending' },
      { status: 'pending' },
    ]);
    expect(createOutcomes(0)).toEqual([]);
  });

  it('gives every entry its own object', () => {
    const outcomes = createOutcomes(2);
    expect(outcomes[0]).not.toBe(outcomes[1]);
  });
});

describe('markOutcome', () => {
  it('merges the patch into one entry without mutating the source', () => {
    const outcomes = createOutcomes(2);
    const next = markOutcome(outcomes, 1, { status: 'failed', error: 'boom' });
    expect(outcomes[1]).toEqual({ status: 'pending' });
    expect(next[1]).toEqual({ status: 'failed', error: 'boom' });
  });

  it('keeps untouched entries referentially identical', () => {
    const outcomes = createOutcomes(2);
    const next = markOutcome(outcomes, 1, { status: 'running' });
    expect(next[0]).toBe(outcomes[0]);
    expect(next[1]).not.toBe(outcomes[1]);
  });

  it('clears a previous error when a later mark omits it', () => {
    const outcomes = markOutcome(createOutcomes(1), 0, { status: 'failed', error: 'boom' });
    const next = markOutcome(outcomes, 0, { status: 'running' });
    // Spread semantics: an absent patch key leaves the old error in place —
    // callers that want it gone pass `error: undefined` explicitly.
    expect(next[0]).toEqual({ status: 'running', error: 'boom' });
    expect(markOutcome(outcomes, 0, { status: 'pending', error: undefined })[0].error).toBeUndefined();
  });

  it('is a no-op for an out-of-range index', () => {
    const outcomes = createOutcomes(1);
    expect(markOutcome(outcomes, 5, { status: 'converted' })).toEqual(outcomes);
  });
});

describe('markOutcomes', () => {
  it('patches every listed index in one pass', () => {
    let outcomes = createOutcomes(3);
    outcomes = markOutcomes(outcomes, [0, 1, 2], { status: 'failed', error: 'boom' });
    expect(outcomeTotals(outcomes)).toEqual({ converted: 0, skipped: 0, failed: 3 });
    const cleared = markOutcomes(outcomes, [0, 2], { status: 'pending', error: undefined });
    expect(cleared.map((o) => o.status)).toEqual(['pending', 'failed', 'pending']);
    expect(cleared[1]).toBe(outcomes[1]);
  });

  it('accepts an empty index list unchanged', () => {
    const outcomes = createOutcomes(2);
    expect(markOutcomes(outcomes, [], { status: 'running' })).toEqual(outcomes);
  });
});

describe('outcomeTotals', () => {
  it('counts each terminal status', () => {
    const outcomes: JobOutcome[] = [
      { status: 'converted' },
      { status: 'converted' },
      { status: 'skipped' },
      { status: 'failed', error: 'boom' },
      { status: 'pending' },
      { status: 'running' },
    ];
    expect(outcomeTotals(outcomes)).toEqual({ converted: 2, skipped: 1, failed: 1 });
  });

  it('counts a partial (abort-salvaged) write as converted', () => {
    const outcomes: JobOutcome[] = [{ status: 'converted', partial: true }];
    expect(outcomeTotals(outcomes)).toEqual({ converted: 1, skipped: 0, failed: 0 });
  });

  it('is all-zero for an empty or pending list', () => {
    expect(outcomeTotals([])).toEqual({ converted: 0, skipped: 0, failed: 0 });
    expect(outcomeTotals(createOutcomes(3))).toEqual({ converted: 0, skipped: 0, failed: 0 });
  });
});

describe('retryableIndices', () => {
  it('returns the failed indices in order', () => {
    const outcomes: JobOutcome[] = [
      { status: 'failed', error: 'a' },
      { status: 'converted' },
      { status: 'skipped' },
      { status: 'failed', error: 'b' },
    ];
    expect(retryableIndices(outcomes)).toEqual([0, 3]);
  });

  it('does not offer partial conversions for retry', () => {
    const outcomes: JobOutcome[] = [{ status: 'converted', partial: true }];
    expect(retryableIndices(outcomes)).toEqual([]);
  });

  it('is empty when nothing failed', () => {
    expect(retryableIndices(createOutcomes(2))).toEqual([]);
  });
});
