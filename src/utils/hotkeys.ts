/**
 * D6 — pure keyboard-shortcut arbitration (PLAN.md D6).
 *
 * Dependency-free leaf module: no window, no document, no React, no
 * electronAPI — the App's ONE window-level keydown listener computes the
 * DOM facts (is a `<dialog>` open? is the event target editable? is the
 * target inside a batch row?) and passes them in as booleans plus a reduced
 * event shape; this module decides which action (if any) the keypress fires.
 * Unit-testable without a DOM (vitest imports it directly).
 *
 * Chords — the modifier is ⌘ on macOS and Ctrl everywhere else (the caller
 * passes `isMac`, derived from `electronAPI.platform`):
 *   Ctrl/⌘+Enter → convert          (gated on `canConvert`, the mirror of the
 *                                    Convert button's enable condition)
 *   Ctrl/⌘+,     → open Settings    (always available)
 *   Ctrl/⌘+O     → open file picker (gated on `canOpenFilePicker` — the
 *                                    uploader's input while it is mounted,
 *                                    App's own browse dialog after D13 takes
 *                                    over in the batch/preview views)
 *   Delete       → remove the selected batch row — ONLY while the keypress
 *                  landed on a batch row (`targetIsBatchRow`); rows are
 *                  buttons, never editable, so the editable gate above
 *                  already passes for them
 *   + / − / 0    → zoom the single-file preview in / out / reset — only
 *                  while a preview is showing, and with no Ctrl/⌘/Alt
 *                  (Shift alone is allowed: '+' arrives WITH Shift on most
 *                  layouts, and Shift+'-' reports '_' which also maps to
 *                  zoom-out)
 *
 * Chord matching is strict: the platform modifier must be held and NO other
 * modifier may be (Alt, Shift, or the other platform's modifier turn the
 * press into a different chord — Ctrl+O must not fire while other Ctrl
 * chords are pressed, and ⌘O must not fire on Ctrl+O). Plain Enter never
 * converts.
 *
 * Left/Right arrows are deliberately NOT bound here at all: they belong to
 * the BatchFileList rows and the ImagePreview container (D2's scoped
 * handlers) and must keep working untouched.
 */

export type HotkeyAction =
  | 'none'
  | 'convert'
  | 'openSettings'
  | 'openFilePicker'
  | 'deleteSelected'
  | 'zoomIn'
  | 'zoomOut'
  | 'zoomReset';

/**
 * The subset of a KeyboardEvent this module reasons about. alt/shift are
 * optional because a caller may reduce the event further; absent reads as
 * false.
 */
export interface HotkeyKeyEvent {
  key: string;
  ctrlKey: boolean;
  metaKey: boolean;
  altKey?: boolean;
  shiftKey?: boolean;
}

/**
 * The DOM/app facts the listener site supplies. Everything here is a
 * boolean decided OUTSIDE this module — that is what keeps it pure.
 */
export interface HotkeyContext {
  /** macOS gets ⌘ chords, everything else gets Ctrl chords. */
  isMac: boolean;
  /** A `<dialog>` is open — every shortcut is suppressed; the modal owns
   *  the keyboard (checked via `dialog[open]` at the listener site). */
  dialogOpen: boolean;
  /** The event target is an input/textarea/select/contenteditable — typing
   *  into it must never trigger an app shortcut. */
  targetEditable: boolean;
  /** The event target is (or is inside) a batch row button. Delete fires
   *  only there — never globally. */
  targetIsBatchRow: boolean;
  /** A single-file preview is rendered — the only place the zoom keys
   *  apply. */
  previewShowing: boolean;
  /** A batch row is selected and removable (false while a run is in
   *  flight — deleting mid-run would shift indices under it). */
  hasSelection: boolean;
  /** The Convert button would be enabled (config exists + a file is loaded
   *  + a writable output target + not done/processing). */
  canConvert: boolean;
  /** The file picker can be opened: either the uploader's dropzone input is
   *  mounted, or a batch/preview view is up and App's own browse dialog is the
   *  picker (D13). */
  canOpenFilePicker: boolean;
}

/**
 * Decides the action for one keypress, or 'none'. Pure: same inputs always
 * produce the same output, no side effects.
 */
export function resolveHotkey(ctx: HotkeyContext, event: HotkeyKeyEvent): HotkeyAction {
  // Global suppressions: an open modal dialog owns the keyboard, and an
  // editable target owns its keystrokes.
  if (ctx.dialogOpen || ctx.targetEditable) return 'none';

  const hasCtrl = event.ctrlKey === true;
  const hasMeta = event.metaKey === true;
  const hasAlt = event.altKey === true;
  const hasShift = event.shiftKey === true;
  // The platform's modifier and the other platform's modifier. Holding the
  // wrong one (Ctrl+O on macOS, ⌘O on Windows/Linux) is a different chord.
  const hasOwnModifier = ctx.isMac ? hasMeta : hasCtrl;
  const hasOtherModifier = ctx.isMac ? hasCtrl : hasMeta;
  // A clean platform chord: the modifier held, and nothing else.
  const chord = hasOwnModifier && !hasOtherModifier && !hasAlt && !hasShift;
  // No modifiers at all (Shift allowed — see the '+' note above).
  const bareZoom = !hasCtrl && !hasMeta && !hasAlt;
  // Delete takes no modifiers whatsoever: Ctrl/⌘/Alt/Shift+Delete are other
  // commands (delete-word, cut, …), not "remove the selected row".
  const plainDelete = !hasCtrl && !hasMeta && !hasAlt && !hasShift;

  const { key } = event;

  if (key === 'Enter' && chord) {
    // Plain Enter never converts — the chord's modifier is required.
    return ctx.canConvert ? 'convert' : 'none';
  }
  if (key === ',' && chord) {
    return 'openSettings';
  }
  if ((key === 'o' || key === 'O') && chord) {
    // Caps Lock reports 'O'; Shift+'o' is blocked by `chord` (a different
    // chord), so 'O' here means the unshifted key with Caps Lock on.
    return ctx.canOpenFilePicker ? 'openFilePicker' : 'none';
  }
  if (key === 'Delete' && plainDelete) {
    // The "only in the list" rule: a row is the only target Delete acts
    // on, and only when there is a selected row to remove.
    return ctx.targetIsBatchRow && ctx.hasSelection ? 'deleteSelected' : 'none';
  }
  if (bareZoom) {
    if (key === '+') return ctx.previewShowing ? 'zoomIn' : 'none';
    if (key === '-' || key === '_') return ctx.previewShowing ? 'zoomOut' : 'none';
    if (key === '0') return ctx.previewShowing ? 'zoomReset' : 'none';
  }
  return 'none';
}