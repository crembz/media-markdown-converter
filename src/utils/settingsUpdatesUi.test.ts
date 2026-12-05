// The Updates section's push-event → UI-state mapper (D14 moved it verbatim
// from ConfigPanel into SettingsUpdates; these pin the two carry-over rules
// it was written for — version survives out-of-order progress, percent
// survives out-of-order available). The import is fine in the node
// environment: React is imported but nothing renders.
import { describe, expect, it } from 'vitest';
import { updateEventToUi, type UpdateUiState } from '../components/SettingsUpdates';

describe('updateEventToUi', () => {
  it('maps each lifecycle phase to its state', () => {
    const idle: UpdateUiState = { kind: 'idle' };
    expect(updateEventToUi({ phase: 'checking' }, idle)).toEqual({ kind: 'checking' });
    expect(updateEventToUi({ phase: 'available', version: '1.1.0' }, idle))
      .toEqual({ kind: 'downloading', version: '1.1.0', percent: null });
    expect(updateEventToUi({ phase: 'downloaded', version: '1.1.0' }, idle))
      .toEqual({ kind: 'downloaded', version: '1.1.0' });
    expect(updateEventToUi({ phase: 'not-available', currentVersion: '1.0.0' }, idle))
      .toEqual({ kind: 'up-to-date', version: '1.0.0' });
    expect(updateEventToUi({ phase: 'error', message: 'boom' }, idle))
      .toEqual({ kind: 'error', message: 'boom' });
  });

  it('progress preserves a version learned from an earlier available', () => {
    expect(
      updateEventToUi(
        { phase: 'progress', percent: 40, transferred: 4, total: 10 },
        { kind: 'downloading', version: '1.1.0', percent: 20 },
      ),
    ).toEqual({ kind: 'downloading', version: '1.1.0', percent: 40 });
  });

  it('progress WITHOUT a prior download state carries no version', () => {
    expect(updateEventToUi({ phase: 'progress', percent: 10, transferred: 1, total: 10 }, { kind: 'idle' }))
      .toEqual({ kind: 'downloading', version: null, percent: 10 });
  });

  it('available preserves a percent already seen out of order', () => {
    expect(
      updateEventToUi(
        { phase: 'available', version: '1.1.0' },
        { kind: 'downloading', version: null, percent: 55 },
      ),
    ).toEqual({ kind: 'downloading', version: '1.1.0', percent: 55 });
  });

  it('checking resets the merge (a new check is a new lifecycle)', () => {
    expect(updateEventToUi({ phase: 'checking' }, { kind: 'downloading', version: '1.0.9', percent: 90 }))
      .toEqual({ kind: 'checking' });
  });
});
