/**
 * Per-file conversion outcomes (PLAN R2).
 *
 * Replaces the three anonymous counters (`filesConverted`/`filesSkipped`/
 * `filesFailed`) plus the single "last error" string with one entry per job,
 * so the batch list can badge each row and a failed subset can be retried.
 * Pure module: no React, no IPC — everything App needs to track per file,
 * plus the derivations, is testable under plain vitest.
 */

export type JobStatus = 'pending' | 'running' | 'converted' | 'skipped' | 'failed';

export interface JobOutcome {
  status: JobStatus;
  /** Failure message; shown as the failed row's tooltip. */
  error?: string;
  /** Set when the abort-salvage path wrote partial text: still counts as
   *  converted (the counters' semantics from before R2), but the row says
   *  so instead of claiming a complete conversion. */
  partial?: boolean;
}

/** What a mark call may change; spread over the existing entry. */
export type OutcomePatch = Partial<JobOutcome>;

export interface OutcomeTotals {
  converted: number;
  skipped: number;
  failed: number;
}

/** A fresh all-pending list of `count` entries (one per job slot). */
export function createOutcomes(count: number): JobOutcome[] {
  return Array.from({ length: count }, (): JobOutcome => ({ status: 'pending' }));
}

/**
 * Returns a new array with entry `index` merged with `patch`; untouched
 * entries keep their object identity so consumers can rely on cheap
 * equality. Out-of-range indices are a no-op (a batch entry that never
 * became a job has no slot to mark).
 */
export function markOutcome(
  outcomes: readonly JobOutcome[],
  index: number,
  patch: OutcomePatch,
): JobOutcome[] {
  return outcomes.map((outcome, i) => (i === index ? { ...outcome, ...patch } : outcome));
}

/** Same merge applied to several indices in one immutable pass (retry re-queue). */
export function markOutcomes(
  outcomes: readonly JobOutcome[],
  indices: readonly number[],
  patch: OutcomePatch,
): JobOutcome[] {
  const targets = new Set(indices);
  return outcomes.map((outcome, i) => (targets.has(i) ? { ...outcome, ...patch } : outcome));
}

/** StatusBar totals; a partial write counts as converted, as before R2. */
export function outcomeTotals(outcomes: readonly JobOutcome[]): OutcomeTotals {
  let converted = 0;
  let skipped = 0;
  let failed = 0;
  for (const outcome of outcomes) {
    if (outcome.status === 'converted') converted += 1;
    else if (outcome.status === 'skipped') skipped += 1;
    else if (outcome.status === 'failed') failed += 1;
  }
  return { converted, skipped, failed };
}

/** Job indices to re-run for "Retry failed only" (partials are converted, not retried). */
export function retryableIndices(outcomes: readonly JobOutcome[]): number[] {
  const indices: number[] = [];
  outcomes.forEach((outcome, i) => {
    if (outcome.status === 'failed') indices.push(i);
  });
  return indices;
}
