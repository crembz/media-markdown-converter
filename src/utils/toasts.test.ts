import { describe, expect, it } from 'vitest';
import {
  MAX_VISIBLE_TOASTS,
  TOAST_AUTO_DISMISS_MS,
  dismissToast,
  expireToast,
  pushToast,
  type ToastEntry,
} from './toasts';

function entry(id: number): ToastEntry {
  return { id, tone: 'status', text: `toast ${id}` };
}

describe('pushToast', () => {
  it('puts the newest entry on top (index 0)', () => {
    const next = pushToast([entry(1), entry(2)], entry(3));
    expect(next.map((t) => t.id)).toEqual([3, 1, 2]);
  });

  it('never mutates the input array', () => {
    const input = [entry(1)];
    const next = pushToast(input, entry(2));
    expect(input).toHaveLength(1);
    expect(next).not.toBe(input);
  });

  it('caps at MAX_VISIBLE_TOASTS, dropping the OLDEST entries', () => {
    expect(MAX_VISIBLE_TOASTS).toBe(4);
    let list: ToastEntry[] = [];
    for (const id of [1, 2, 3, 4, 5, 6]) {
      list = pushToast(list, entry(id));
    }
    expect(list.map((t) => t.id)).toEqual([6, 5, 4, 3]);
  });

  it('honours a custom max', () => {
    // Input is newest-on-top (1 newest of the three); pushing 4 and capping
    // at 2 keeps the two newest — 4 and 1 — and drops the older tail.
    const list = pushToast([entry(1), entry(2), entry(3)], entry(4), 2);
    expect(list.map((t) => t.id)).toEqual([4, 1]);
  });

  it('keeps every entry by identity', () => {
    const a = entry(1);
    const b = entry(2);
    const list = pushToast([a], b);
    expect(list[0]).toBe(b);
    expect(list[1]).toBe(a);
  });
});

describe('dismissToast', () => {
  it('removes the entry with the given id and keeps the order', () => {
    const list = [entry(1), entry(2), entry(3)];
    expect(dismissToast(list, 2).map((t) => t.id)).toEqual([1, 3]);
  });

  it('returns the SAME array reference for an unknown id (setState bails)', () => {
    const list = [entry(1)];
    expect(dismissToast(list, 99)).toBe(list);
  });

  it('returns the SAME array reference for an empty list', () => {
    const list: ToastEntry[] = [];
    expect(dismissToast(list, 1)).toBe(list);
  });
});

describe('expireToast', () => {
  it('removes the entry its timer fired for', () => {
    const list = [entry(1), entry(2)];
    expect(expireToast(list, 1).map((t) => t.id)).toEqual([2]);
  });

  it('is a no-op (same reference) after a manual dismiss', () => {
    const dismissed = dismissToast([entry(1), entry(2)], 1);
    expect(expireToast(dismissed, 1)).toBe(dismissed);
  });

  it('is a no-op (same reference) after the max-cap evicted the entry', () => {
    let list: ToastEntry[] = [];
    for (const id of [1, 2, 3, 4, 5]) {
      list = pushToast(list, entry(id));
    }
    // id 1 was the oldest and got dropped by the cap; its timer still fires.
    expect(expireToast(list, 1)).toBe(list);
    expect(list.map((t) => t.id)).toEqual([5, 4, 3, 2]);
  });
});

describe('constants', () => {
  it('pins the auto-dismiss delay the styles.toasts.css --toast-lifetime mirrors', () => {
    expect(TOAST_AUTO_DISMISS_MS).toBe(6000);
  });
});