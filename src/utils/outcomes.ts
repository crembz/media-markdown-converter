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
  /** Absolute path of the `.md` this job wrote — set on the success write
   *  AND the abort-salvage write alike (D12: drives "Show in folder" and
   *  marks a row as opening its output on click). Absent = nothing was
   *  written (pending/running/skipped/failed). */
  outputPath?: string;
  /**
   * The final markdown text — frontmatter included, byte-for-byte what was
   * written — so clicking a converted row shows it without touching disk
   * (D12). Stored on success AND abort-salvage alike, capped through
   * `storeFinalText`: over the cap it stays undefined while `outputPath`
   * survives, and the row-click view says so.
   */
  finalText?: string;
}

/**
 * D12 memory guard: `finalText` keeps EVERY converted document's text alive
 * in renderer RAM for as long as the batch view is up (the outcome list is
 * only cleared when new input loads). A typical batch is a handful of OCR'd
 * notes — small. The outlier is a long-audio run: a 3-hour transcription is
 * comfortably past a megabyte of text PER FILE, and nothing else in the app
 * has any use for holding it. So texts above this cap are not stored; the
 * row still clicks (its `outputPath` works for "Show in folder") and the
 * panel shows `FINAL_TEXT_OVERFLOW_NOTICE` instead of the text.
 */
export const MAX_FINAL_TEXT_BYTES = 256 * 1024;

/** What the live panel shows when a clicked row's output exceeded the cap. */
export const FINAL_TEXT_OVERFLOW_NOTICE =
  'Output too large to preview — use "Show in folder" to open the file.';

/**
 * The `finalText` value to store for a written document: the text itself
 * within the cap, undefined above it. UTF-8 BYTES, not characters — the cap
 * is about RAM held per batch, and multi-byte documents are the ones that
 * get big.
 */
export function storeFinalText(text: string): string | undefined {
  return new TextEncoder().encode(text).length > MAX_FINAL_TEXT_BYTES ? undefined : text;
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
