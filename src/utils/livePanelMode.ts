/**
 * LiveOutputPanel view-mode rules (PLAN.md D12, decision point 5: "Auto-switch
 * Raw → Preview on completion. Copy keeps always copying raw text.").
 *
 * Pure so the switch semantics are testable without a DOM; the panel owns the
 * state, this module owns the transitions.
 */

/** Header view toggle states: raw stream text vs rendered markdown. */
export type ViewMode = 'raw' | 'preview';

/**
 * Mode a freshly-mounted (or freshly-switched-to) view opens in: a finished
 * document is meant to be READ, so anything already complete — a row-clicked
 * output, a collapse back onto a finished run — starts on Preview; a run
 * still streaming starts on Raw.
 */
export function defaultModeForView(isComplete: boolean): ViewMode {
  return isComplete ? 'preview' : 'raw';
}

/**
 * View-mode transition on a completion EDGE (the previous render's
 * isComplete vs the current one) — the auto-switch fires on the transition,
 * never on the settled state, which is what makes it once-per-run and why a
 * manual flip back to Raw after the switch sticks.
 *
 * - raw→complete: switch Raw to Preview (decision 5). If the user had
 *   already chosen Preview there is nothing to do — null.
 * - complete→raw (a new run adopted the same panel mount): back to the
 *   streaming default, so each run starts Raw and earns the switch again.
 * - any other input: null = leave the user's choice alone.
 */
export function modeOnCompleteEdge(
  previousComplete: boolean,
  isComplete: boolean,
  mode: ViewMode,
): ViewMode | null {
  if (previousComplete === isComplete) return null;
  if (isComplete) return mode === 'raw' ? 'preview' : null;
  return mode === 'preview' ? 'raw' : null;
}
