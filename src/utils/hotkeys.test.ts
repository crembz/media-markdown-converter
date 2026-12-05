import { describe, expect, it } from 'vitest';
import { resolveHotkey, type HotkeyContext, type HotkeyKeyEvent } from './hotkeys';

/**
 * D6 pure-module tests. Every gate in the context starts OPEN and every
 * suppression starts OFF, so each case narrows exactly one dimension — a
 * 'none' result here can only have come from the rule under test.
 */

function openCtx(overrides: Partial<HotkeyContext> = {}): HotkeyContext {
  return {
    isMac: false,
    dialogOpen: false,
    targetEditable: false,
    targetIsBatchRow: false,
    previewShowing: true,
    hasSelection: true,
    canConvert: true,
    canOpenFilePicker: true,
    ...overrides,
  };
}

/** A keypress with no modifiers unless stated. */
function press(key: string, mods: Partial<Omit<HotkeyKeyEvent, 'key'>> = {}): HotkeyKeyEvent {
  return { key, ctrlKey: false, metaKey: false, altKey: false, shiftKey: false, ...mods };
}

const ctrl = { ctrlKey: true };
const meta = { metaKey: true };
const shift = { shiftKey: true };
const alt = { altKey: true };

describe('resolveHotkey — convert chord', () => {
  it('fires on Ctrl+Enter (Windows/Linux)', () => {
    expect(resolveHotkey(openCtx(), press('Enter', ctrl))).toBe('convert');
  });

  it('fires on ⌘Enter (macOS)', () => {
    expect(resolveHotkey(openCtx({ isMac: true }), press('Enter', meta))).toBe('convert');
  });

  it('ignores plain Enter on both platforms', () => {
    expect(resolveHotkey(openCtx(), press('Enter'))).toBe('none');
    expect(resolveHotkey(openCtx({ isMac: true }), press('Enter'))).toBe('none');
  });

  it('ignores the wrong platform modifier (Ctrl+Enter on macOS, ⌘Enter elsewhere)', () => {
    expect(resolveHotkey(openCtx({ isMac: true }), press('Enter', ctrl))).toBe('none');
    expect(resolveHotkey(openCtx({ isMac: false }), press('Enter', meta))).toBe('none');
  });

  it('ignores the chord with Alt or Shift held (a different chord)', () => {
    expect(resolveHotkey(openCtx(), press('Enter', { ...ctrl, ...alt }))).toBe('none');
    expect(resolveHotkey(openCtx(), press('Enter', { ...ctrl, ...shift }))).toBe('none');
    expect(resolveHotkey(openCtx({ isMac: true }), press('Enter', { ...meta, ...alt }))).toBe('none');
  });

  it('respects the canConvert gate (config + files + writable target)', () => {
    expect(resolveHotkey(openCtx({ canConvert: false }), press('Enter', ctrl))).toBe('none');
  });
});

describe('resolveHotkey — Settings chord', () => {
  it('fires on Ctrl+, (Windows/Linux) and ⌘, (macOS)', () => {
    expect(resolveHotkey(openCtx(), press(',', ctrl))).toBe('openSettings');
    expect(resolveHotkey(openCtx({ isMac: true }), press(',', meta))).toBe('openSettings');
  });

  it('ignores a bare comma (typing) and Shift+, (<)', () => {
    expect(resolveHotkey(openCtx(), press(','))).toBe('none');
    expect(resolveHotkey(openCtx(), press(',', { ...ctrl, ...shift }))).toBe('none');
  });

  it('is always available — no gate narrows it', () => {
    const narrowed = openCtx({ canConvert: false, canOpenFilePicker: false, hasSelection: false });
    expect(resolveHotkey(narrowed, press(',', ctrl))).toBe('openSettings');
  });
});

describe('resolveHotkey — file-picker chord', () => {
  it('fires on Ctrl+O (Windows/Linux) and ⌘O (macOS)', () => {
    expect(resolveHotkey(openCtx(), press('o', ctrl))).toBe('openFilePicker');
    expect(resolveHotkey(openCtx({ isMac: true }), press('o', meta))).toBe('openFilePicker');
  });

  it('accepts Caps-Lock-style uppercase O with the chord', () => {
    expect(resolveHotkey(openCtx(), press('O', ctrl))).toBe('openFilePicker');
  });

  it('ignores a bare o and Shift+Ctrl+O (a different chord)', () => {
    expect(resolveHotkey(openCtx(), press('o'))).toBe('none');
    expect(resolveHotkey(openCtx(), press('o', { ...ctrl, ...shift }))).toBe('none');
    expect(resolveHotkey(openCtx(), press('o', { ...ctrl, ...alt }))).toBe('none');
  });

  it('does not fire while other Ctrl chords are pressed (wrong modifier)', () => {
    // Ctrl+O on macOS is the OTHER platform's modifier — not ⌘O.
    expect(resolveHotkey(openCtx({ isMac: true }), press('o', ctrl))).toBe('none');
    // ⌘O on Windows/Linux likewise.
    expect(resolveHotkey(openCtx({ isMac: false }), press('o', meta))).toBe('none');
  });

  it('respects the canOpenFilePicker gate (uploader unmounted)', () => {
    expect(resolveHotkey(openCtx({ canOpenFilePicker: false }), press('o', ctrl))).toBe('none');
  });
});

describe('resolveHotkey — Delete (selected batch row only)', () => {
  it('fires only on a batch row with a selection', () => {
    expect(resolveHotkey(openCtx({ targetIsBatchRow: true }), press('Delete'))).toBe('deleteSelected');
  });

  it('never fires off a row — even with a selection (not global)', () => {
    expect(resolveHotkey(openCtx({ targetIsBatchRow: false }), press('Delete'))).toBe('none');
  });

  it('never fires without a selection (empty or mid-run batch)', () => {
    expect(resolveHotkey(openCtx({ targetIsBatchRow: true, hasSelection: false }), press('Delete'))).toBe('none');
  });

  it('ignores modified Delete (Ctrl/⌘/Alt/Shift+Delete are other commands)', () => {
    const onRow = openCtx({ targetIsBatchRow: true });
    expect(resolveHotkey(onRow, press('Delete', ctrl))).toBe('none');
    expect(resolveHotkey(onRow, press('Delete', meta))).toBe('none');
    expect(resolveHotkey(onRow, press('Delete', alt))).toBe('none');
    expect(resolveHotkey(onRow, press('Delete', shift))).toBe('none');
  });

  it('ignores Backspace (the key name is part of the rule)', () => {
    expect(resolveHotkey(openCtx({ targetIsBatchRow: true }), press('Backspace'))).toBe('none');
  });
});

describe('resolveHotkey — dialog and editable suppression', () => {
  it('suppresses every action while a <dialog> is open', () => {
    const dialog = openCtx({ dialogOpen: true, targetIsBatchRow: true });
    expect(resolveHotkey(dialog, press('Enter', ctrl))).toBe('none');
    expect(resolveHotkey(dialog, press(',', ctrl))).toBe('none');
    expect(resolveHotkey(dialog, press('o', ctrl))).toBe('none');
    expect(resolveHotkey(dialog, press('Delete'))).toBe('none');
    expect(resolveHotkey(dialog, press('+', shift))).toBe('none');
    expect(resolveHotkey(dialog, press('-'))).toBe('none');
    expect(resolveHotkey(dialog, press('0'))).toBe('none');
  });

  it('suppresses every action while the target is editable', () => {
    const typing = openCtx({ targetEditable: true, targetIsBatchRow: true });
    expect(resolveHotkey(typing, press('Enter', ctrl))).toBe('none');
    expect(resolveHotkey(typing, press(',', ctrl))).toBe('none');
    expect(resolveHotkey(typing, press('o', ctrl))).toBe('none');
    expect(resolveHotkey(typing, press('Delete'))).toBe('none');
    expect(resolveHotkey(typing, press('+', shift))).toBe('none');
    expect(resolveHotkey(typing, press('0'))).toBe('none');
  });

  it('does not suppress Delete on a batch row — rows are buttons, not editable', () => {
    // The D6 rule: the editable gate passes for rows (they are never
    // editable), so Delete-in-list still fires.
    const onRow = openCtx({ targetIsBatchRow: true, targetEditable: false });
    expect(resolveHotkey(onRow, press('Delete'))).toBe('deleteSelected');
  });
});

describe('resolveHotkey — zoom keys (+ / − / 0)', () => {
  it('maps the bare keys while a preview is showing', () => {
    expect(resolveHotkey(openCtx(), press('+', shift))).toBe('zoomIn');
    expect(resolveHotkey(openCtx(), press('+'))).toBe('zoomIn');
    expect(resolveHotkey(openCtx(), press('-'))).toBe('zoomOut');
    expect(resolveHotkey(openCtx(), press('_'))).toBe('zoomOut');
    expect(resolveHotkey(openCtx(), press('0'))).toBe('zoomReset');
  });

  it('requires a showing preview', () => {
    const noPreview = openCtx({ previewShowing: false });
    expect(resolveHotkey(noPreview, press('+', shift))).toBe('none');
    expect(resolveHotkey(noPreview, press('-'))).toBe('none');
    expect(resolveHotkey(noPreview, press('0'))).toBe('none');
  });

  it('ignores Ctrl/⌘/Alt+zoom (browser/OS zoom chords are not ours)', () => {
    expect(resolveHotkey(openCtx(), press('+', { ...ctrl, ...shift }))).toBe('none');
    expect(resolveHotkey(openCtx(), press('0', meta))).toBe('none');
    expect(resolveHotkey(openCtx(), press('-', alt))).toBe('none');
  });
});

describe('resolveHotkey — keys that are never bound', () => {
  it('leaves Left/Right arrows to the D2 component-local handlers', () => {
    const ctx = openCtx({ targetIsBatchRow: true, previewShowing: true });
    expect(resolveHotkey(ctx, press('ArrowLeft'))).toBe('none');
    expect(resolveHotkey(ctx, press('ArrowRight'))).toBe('none');
    expect(resolveHotkey(ctx, press('ArrowUp'))).toBe('none');
    expect(resolveHotkey(ctx, press('ArrowDown'))).toBe('none');
  });

  it('ignores Escape, Tab and plain letters', () => {
    const ctx = openCtx({ targetIsBatchRow: true });
    expect(resolveHotkey(ctx, press('Escape'))).toBe('none');
    expect(resolveHotkey(ctx, press('Tab'))).toBe('none');
    expect(resolveHotkey(ctx, press('a'))).toBe('none');
  });

  it('returns none for an unmapped key even with every gate open', () => {
    expect(resolveHotkey(openCtx(), press('F5'))).toBe('none');
  });
});