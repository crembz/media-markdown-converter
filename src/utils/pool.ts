/**
 * A minimal fixed-lane worker pool (PLAN P1 batch concurrency). Pure module:
 * no React, no IPC — the pool only *schedules*; every policy decision stays
 * with the worker.
 *
 * Semantics:
 * - Up to `limit` workers run at once, and a worker pulls the next item the
 *   moment its slot frees (not in waves). Items are handed out in array
 *   order, so `limit = 1` is exactly a sequential `for…of` over `items` —
 *   the local-provider path must behave identically to the old loop.
 * - Worker errors are the worker's own responsibility (App's worker catches
 *   everything and records a failed outcome). A rejecting worker is logged
 *   and never stalls the other lanes or the returned promise — the pool
 *   neither retries nor reclassifies, it just keeps scheduling.
 * - Aborting `signal` stops NEW items from starting; workers already in
 *   flight keep going and are responsible for observing the same signal
 *   (App's per-file abort-salvage relies on them finishing, not being cut
 *   off mid-write).
 */
export async function runPool<T>(
  items: readonly T[],
  limit: number,
  worker: (item: T, index: number, signal: AbortSignal) => Promise<void>,
  signal: AbortSignal,
): Promise<void> {
  // Clamp to a whole number of lanes ≥ 1; a nonsensical limit must not
  // silently run nothing (NaN) or spawn a thousand lanes (Infinity).
  const lanes = Math.min(Math.max(1, Math.floor(limit) || 1), items.length);
  let next = 0;

  async function lane(): Promise<void> {
    for (;;) {
      // Checked before pulling: abort never claims an item it won't run.
      if (signal.aborted) return;
      const index = next++;
      if (index >= items.length) return;
      try {
        await worker(items[index], index, signal);
      } catch (err) {
        console.error(`runPool: worker for item ${index} rejected`, err);
      }
    }
  }

  // Lane starts are synchronous, so with limit ≥ 2 the first `limit` items
  // are claimed in order before anything else can run.
  const running: Array<Promise<void>> = [];
  for (let i = 0; i < lanes; i++) running.push(lane());
  await Promise.all(running);
}
