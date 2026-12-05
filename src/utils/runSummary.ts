/**
 * Run-level and panel summary wording (PLAN.md D10) — one home for the text
 * and the data shape the feedback surfaces share: the completion toast, the
 * watch-run desktop notification, the status bar's persistent "last auto-run"
 * line, and (since D12) the live panel's run telemetry — the elapsed clock
 * and the ffmpeg split line. Pure: no React, no IPC; runSummary.test.ts pins
 * the strings.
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
 * machine's local timezone. NOT a fork of formatClock below, which formats
 * DURATIONS (always pads seconds; shows hours only past one — fed wall-clock
 * seconds it would render "14:32:00"); the two coexist on purpose.
 */
export function formatWallClock(timestamp: number): string {
  const date = new Date(timestamp);
  const hours = String(date.getHours()).padStart(2, '0');
  const minutes = String(date.getMinutes()).padStart(2, '0');
  return `${hours}:${minutes}`;
}

/**
 * Audio-seconds → clock text: '04:12', or '3:36:00' past an hour (long
 * recordings push both the split counter and the elapsed timer over 60m).
 * Shared by the live panel's split line and its elapsed clock so the two
 * never drift in format — the app's ONE duration-clock formatter (the
 * last-auto-run line's wall-clock stamp is a DIFFERENT format: HH:MM, no
 * seconds; see formatWallClock). Lived in StatusBar until D12 moved both
 * consumers into the live output panel; the panel imports it from here.
 */
export function formatClock(totalSeconds: number): string {
  const s = Math.max(0, Math.floor(totalSeconds));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = String(s % 60).padStart(2, '0');
  const mm = String(m).padStart(2, '0');
  return h > 0 ? `${h}:${mm}:${sec}` : `${mm}:${sec}`;
}

/**
 * A determinate progress bar's width for "unit `current` of `total`" (1-based
 * units — pages of a document, chunks of a long recording). Clamped to 0–100
 * and 0 for anything that is NOT a real multi-unit total: the {0, 0} audio
 * start and a single-page document report no meaningful fraction, and a bar
 * pinned at 0% or 100% before the first token is exactly the misreading D12
 * removed from the live panel. Callers render the INDETERMINATE line for 0.
 */
export function progressPercent(current: number, total: number): number {
  if (!Number.isFinite(current) || !Number.isFinite(total) || total <= 1) return 0;
  const percent = Math.round((Math.max(0, current) / total) * 100);
  return Math.min(100, Math.max(0, percent));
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