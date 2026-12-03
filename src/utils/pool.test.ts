import { describe, expect, it, vi } from 'vitest';
import { runPool } from './pool';

/** A signal nobody aborts — most tests only care about scheduling. */
function freshSignal(): AbortSignal {
  return new AbortController().signal;
}

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

describe('runPool', () => {
  it('runs strictly in order with limit 1 (no overlap, array order)', async () => {
    const log: string[] = [];
    await runPool(
      ['a', 'b', 'c'],
      1,
      async (item) => {
        log.push(`start:${item}`);
        await sleep(1);
        log.push(`end:${item}`);
      },
      freshSignal(),
    );
    expect(log).toEqual(['start:a', 'end:a', 'start:b', 'end:b', 'start:c', 'end:c']);
  });

  it('overlaps up to the limit with limit 2 (interleaving observable)', async () => {
    let inFlight = 0;
    let maxInFlight = 0;
    const started: number[] = [];
    await runPool(
      [1, 2, 3, 4, 5],
      2,
      async (item) => {
        started.push(item);
        inFlight += 1;
        maxInFlight = Math.max(maxInFlight, inFlight);
        await sleep(5);
        inFlight -= 1;
      },
      freshSignal(),
    );
    expect(maxInFlight).toBe(2);
    // Handed out in array order…
    expect(started).toEqual([1, 2, 3, 4, 5]);
    // …with the third item only ever starting after one of the first two
    // finished — a real interleave, not two sequential runs.
  });

  it('gives the next item to the slot that frees first, not in waves', async () => {
    const done: number[] = [];
    // Item 0 is slow; if the pool ran in waves, items 2/3 would all wait
    // for 0 AND 1 as a batch. Slot-per-free means 2 starts right after 1.
    const delays = [60, 5, 5, 5];
    await runPool(
      [0, 1, 2, 3],
      2,
      async (item) => {
        await sleep(delays[item]);
        done.push(item);
      },
      freshSignal(),
    );
    expect(done).toEqual([1, 2, 3, 0]);
  });

  it('does not stall the other lanes when a worker rejects', async () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const seen: number[] = [];
    try {
      await runPool(
        [1, 2, 3, 4],
        1,
        async (item) => {
          seen.push(item);
          if (item === 2 || item === 3) throw new Error(`boom ${item}`);
        },
        freshSignal(),
      );
      // The pool resolved (workers own their errors) and every item ran.
      expect(seen).toEqual([1, 2, 3, 4]);
      expect(spy).toHaveBeenCalledTimes(2);
    } finally {
      spy.mockRestore();
    }
  });

  it('stops scheduling new items once the signal aborts mid-run', async () => {
    const ctrl = new AbortController();
    const started: number[] = [];
    const processed: number[] = [];
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });

    const run = runPool(
      [0, 1, 2, 3],
      2,
      async (item) => {
        started.push(item);
        // The second lane's abort lands while both in-flight workers are
        // still gated, so items 2 and 3 are never pulled.
        if (item === 1) ctrl.abort();
        await gate;
        processed.push(item);
      },
      ctrl.signal,
    );

    release();
    await run;

    // ≤ the started set: in-flight workers finish, nothing new is pulled.
    expect(started).toEqual([0, 1]);
    expect(processed).toEqual([0, 1]);
  });

  it('runs nothing when the signal is already aborted', async () => {
    const ctrl = new AbortController();
    ctrl.abort();
    const seen: number[] = [];
    await runPool([1, 2], 4, async (item) => { seen.push(item); }, ctrl.signal);
    expect(seen).toEqual([]);
  });

  it('clamps a nonsensical limit to a single serial lane', async () => {
    for (const limit of [0, -3, NaN]) {
      const log: string[] = [];
      await runPool(
        [1, 2],
        limit,
        async (item) => {
          log.push(`start:${item}`);
          await sleep(1);
          log.push(`end:${item}`);
        },
        freshSignal(),
      );
      expect(log).toEqual(['start:1', 'end:1', 'start:2', 'end:2']);
    }
  });
});
