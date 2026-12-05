import { describe, expect, it } from 'vitest';
import { defaultModeForView, modeOnCompleteEdge } from './livePanelMode';

describe('defaultModeForView', () => {
  it('a finished view opens on Preview, a streaming one on Raw', () => {
    expect(defaultModeForView(true)).toBe('preview');
    expect(defaultModeForView(false)).toBe('raw');
  });
});

describe('modeOnCompleteEdge', () => {
  it('the completion edge switches Raw to Preview (decision 5)', () => {
    expect(modeOnCompleteEdge(false, true, 'raw')).toBe('preview');
  });

  it('an already-Preview panel has nothing to switch to', () => {
    expect(modeOnCompleteEdge(false, true, 'preview')).toBeNull();
  });

  it('settled states never switch — this is what makes a flip back to Raw stick', () => {
    // Still streaming: a user flip to Raw mid-run is left alone…
    expect(modeOnCompleteEdge(false, false, 'raw')).toBeNull();
    // …and so is the flip back AFTER the switch fired (complete, settled).
    expect(modeOnCompleteEdge(true, true, 'raw')).toBeNull();
    expect(modeOnCompleteEdge(true, true, 'preview')).toBeNull();
  });

  it('a new run re-adopting the same mount returns to the streaming Raw', () => {
    expect(modeOnCompleteEdge(true, false, 'preview')).toBe('raw');
    expect(modeOnCompleteEdge(true, false, 'raw')).toBeNull();
  });
});
