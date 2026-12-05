/**
 * Run-level summary wording (PLAN.md D10) — one home for the text and the
 * data shape the three feedback surfaces share: the completion toast, the
 * watch-run desktop notification, and the status bar's persistent
 * "last auto-run" line. Pure: no React, no IPC; runSummary.test.ts pins the
 * strings.
 */
import type { OutcomeTotals } from './outcomes';

/**
 * "3 converted, 1 skipped, 2 failed" — the NON-ZERO parts of a finished
 * run's totals, joined with ", " (the same reading order and wording the
 * status bar's summary line uses). Null when nothing at all was counted (an
 * empty run, or one where every job fell back to pending), so callers can
 * decide whether a fallback message is worth showing.
 */
export function runTotalsText(totals: OutcomeTotals): string | null {
  const parts: string[] = [];
  if (totals.converted > 0) parts.push(`${totals.converted} converted`);
  if (totals.skipped > 0) parts.push(`${totals.skipped} skipped`);
  if (totals.failed > 0) parts.push(`${totals.failed} failed`);
  return parts.length > 0 ? parts.join(', ') : null;
}

/**
 * The fixed two-count watch-run format: "2 converted, 1 failed". Zero
 * failed is included ON PURPOSE — an unattended run only reads as clean
 * when the failure count is visible next to the success count.
 */
export function watchRunText(converted: number, failed: number): string {
  return `${converted} converted, ${failed} failed`;
}

/**
 * 24-hour wall-clock stamp for the last-auto-run line: "14:32" in the
 * machine's local timezone. NOT a fork of StatusBar's formatClock, which
 * formats DURATIONS (always pads seconds; shows hours only past one — fed
 * wall-clock seconds it would render "14:32:00"); the two coexist on
 * purpose, and formatClock stays exported for the elapsed/split lines.
 */
export function formatWallClock(timestamp: number): string {
  const date = new Date(timestamp);
  const hours = String(date.getHours()).padStart(2, '0');
  const minutes = String(date.getMinutes()).padStart(2, '0');
  return `${hours}:${minutes}`;
}

/**
 * The StatusBar's persistent last-auto-run line's data: when the last watch
 * (auto) run completed and its two-count report. App owns it — set on
 * watch-run completion, session-persistent (loading new input never clears
 * it; it is history, not run state). `at` is stamped once and rendered as a
 * fixed time, never as a live clock.
 */
export interface WatchRunSummary {
  /** Epoch milliseconds of the run's completion. */
  at: number;
  converted: number;
  failed: number;
}