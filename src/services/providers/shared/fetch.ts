// Raw-fetch plumbing for every provider module: the single-shot fetch primitive
// (fetchOrThrow), the retry layer below it (fetchWithRetry / runZeroDeltaRetry),
// and the shared retry budget constants. Moved verbatim out of llm.ts in the C2
// split; the policy table below is the authoritative map of which layer covers what.

// A plain fetch() rejection (bad host, DNS failure, blocked by CORS/CSP,
// offline) surfaces to the caller as a bare "TypeError: Failed to fetch"
// with no indication of which request failed or why — useless once it
// reaches the UI. Wrap it with the URL so a misconfigured base URL is
// obvious instead of a dead end.
// The no-retry primitive: exactly one fetch, network rejections wrapped with the
// URL, AbortError rethrown verbatim, non-2xx returned UNCONSUMED for the caller's
// own status handling. Retry lives only in fetchWithRetry below it.
export async function fetchOrThrow(url: string, init: RequestInit, label: string): Promise<Response> {
  try {
    return await fetch(url, init);
  } catch (err) {
    if (isAbortError(err)) throw err;
    const cause = err instanceof Error ? err.message : String(err);
    throw new Error(
      `Network request to ${label} failed (${url}): ${cause}. Check the base URL and network connection.`,
      { cause: err },
    );
  }
}

// ─── Retry layer (PLAN.md Wave 1) ────────────────────────────────────────────
//
// Policy table — which layer covers what, and its attempt budget. Every layer
// targets ≤3 attempts per logical request; aborts are never retried anywhere.
//
//   Layer                                   Covers                                   Budget
//   ──────────────────────────────────────────────────────────────────────────────────────────
//   OpenAI/Anthropic SDK transport          pre-stream 429/5xx/connection errors,    3 HTTP
//     (maxRetries: 2 set on both ctors)     honoring retry-after / retry-after-ms    attempts
//   runZeroDeltaRetry (streamOpenAIChat,    a whole attempt that emitted NOTHING:    2 attempts,
//     convertWithAnthropic, streamGemini)   mid-stream death, post-SDK-exhaustion    zero delay
//   fetchWithRetry (every raw fetch site)   network rejection + HTTP 408/409/429/    3 default,
//                                           500/502/503/504, Retry-After honored     2 uploads
//   transcribeFfmpegChunks postChunk wrap   same classes, classified from the        2 per chunk
//                                           poster's thrown error (never the loop)
//
// Budgets deliberately do NOT stack onto each other for the same failure: the SDK
// transport and fetchWithRetry chew through ordinary transients first, so the
// zero-delta wrapper in practice only reconnects dead streams. Accepted worst-case
// overlap: a Gemini connect failure spends both inner (3) and outer (2) budgets —
// the outer retry re-runs the whole attempt including the connect fetch, which is
// what makes a single code path cover connect and mid-stream deaths alike.
//
// AbortError passes through UNWRAPPED end to end: App detects abort by the exact
// abort message, and fetchOrThrow rethrows it verbatim, so nothing here may touch
// it either. Backoff sleeps race the AbortSignal and reject with the signal's own
// reason so the thrown error is byte-identical to what fetch() would have thrown.
export interface RetryOptions {
  /** Total attempts including the first. Default 3. */
  attempts?: number;
  retryStatuses?: readonly number[];
  baseDelayMs?: number;
  maxDelayMs?: number;
  /** Injectable for tests; the default races the AbortSignal. */
  sleep?: (ms: number, signal?: AbortSignal | null) => Promise<void>;
  /** Jitter source, injectable for deterministic tests. */
  random?: () => number;
}

export const RETRYABLE_HTTP_STATUSES: readonly number[] = [408, 409, 429, 500, 502, 503, 504];
const RETRY_ATTEMPTS_DEFAULT = 3;
export const RETRY_BASE_DELAY_MS = 500;
const RETRY_MAX_DELAY_MS = 60_000;
// Transcription POSTs re-upload the whole recording on every attempt (and the
// OpenRouter endpoint burns its 60s upstream timeout per blind retry), so upload
// sites get a smaller budget than small JSON calls.
export const TRANSCRIPTION_RETRY: RetryOptions = { attempts: 2 };
// Chunk posters handed to transcribeFfmpegChunks skip the fetch-level retry: the
// per-chunk wrap inside the loop owns that budget, keeping each chunk at ≤2 uploads
// instead of letting inner and outer retry multiply.
export const NO_FETCH_RETRY: RetryOptions = { attempts: 1 };

export function isAbortError(err: unknown): boolean {
  return !!err && typeof err === 'object' && 'name' in err && (err as { name?: unknown }).name === 'AbortError';
}

// Retry-After: delta-seconds OR HTTP-date; null when absent/unparseable (then
// exponential backoff applies instead). Clamped to [0, 60s]: servers send absurd
// values, and waiting out a bogus one inside a live conversion is worse than the
// one retry it cost us.
function parseRetryAfterMs(value: string | null, nowMs: number): number | null {
  const trimmed = value?.trim();
  if (!trimmed) return null;
  const seconds = Number(trimmed);
  if (Number.isFinite(seconds)) {
    return Math.min(Math.max(seconds * 1000, 0), RETRY_MAX_DELAY_MS);
  }
  const at = Date.parse(trimmed);
  if (Number.isNaN(at)) return null;
  return Math.min(Math.max(at - nowMs, 0), RETRY_MAX_DELAY_MS);
}

export function abortableSleep(ms: number, signal?: AbortSignal | null): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(signal.reason);
      return;
    }
    const finish = () => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    };
    const timer = setTimeout(finish, ms);
    // Reject with the signal's own reason so the caller rethrows exactly the
    // object a mid-flight fetch() abort would have produced.
    const onAbort = () => {
      clearTimeout(timer);
      reject(signal?.reason);
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

export async function fetchWithRetry(
  url: string,
  init: RequestInit,
  label: string,
  opts: RetryOptions = {},
): Promise<Response> {
  const attempts = Math.max(1, opts.attempts ?? RETRY_ATTEMPTS_DEFAULT);
  const retryStatuses = opts.retryStatuses ?? RETRYABLE_HTTP_STATUSES;
  const sleep = opts.sleep ?? abortableSleep;
  const random = opts.random ?? Math.random;
  const base = opts.baseDelayMs ?? RETRY_BASE_DELAY_MS;
  const cap = opts.maxDelayMs ?? RETRY_MAX_DELAY_MS;
  const signal = init.signal;

  for (let attempt = 1; ; attempt++) {
    let res: Response | undefined;
    let failure: unknown;
    try {
      res = await fetchOrThrow(url, init, label);
    } catch (err) {
      if (isAbortError(err)) throw err;
      failure = err;
    }

    if (res && !retryStatuses.includes(res.status)) return res;
    if (attempt >= attempts) {
      // Budget spent: hand back exactly what a no-retry call would have produced —
      // the wrapped network error, or the last response with its body UNCONSUMED
      // (callers own status handling; the transcription 400 body must reach
      // parseContextOverflow intact).
      if (failure !== undefined) throw failure;
      return res!;
    }

    // Release the rejected response's connection; nobody will read its body now.
    if (res) void res.body?.cancel().catch(() => {});

    const retryAfterMs = res ? parseRetryAfterMs(res.headers.get('retry-after'), Date.now()) : null;
    const backoff = random() * Math.min(cap, base * 2 ** (attempt - 1));
    try {
      await sleep(retryAfterMs ?? backoff, signal);
    } catch (sleepErr) {
      // Rejected mid-backoff means the request was aborted (or the injected sleep
      // failed); surface the abort reason verbatim.
      signal?.throwIfAborted();
      throw sleepErr;
    }
  }
}

// Whole-attempt retry for the streaming paths. Fires ONLY when the failed attempt
// emitted nothing: App coalesces every delta into one shared live-preview buffer
// (App.tsx handleStreamChunk), so retrying after the first delta would append the
// re-attempt's text on top of the dead attempt's partial. Once any delta is out,
// the file fails exactly as it did before retry existed.
//
// No backoff sleep here on purpose: with zero deltas emitted, the transport layer
// underneath (SDK maxRetries, or fetchWithRetry for the Gemini connect) has
// already been through its own backoff — an extra sleep would just add latency to
// the reconnect.
export async function runZeroDeltaRetry(
  onChunk: (text: string) => void,
  signal: AbortSignal,
  attempt: (emit: (text: string) => void) => Promise<string>,
  opts: { attempts?: number } = {},
): Promise<string> {
  const attempts = Math.max(1, opts.attempts ?? 2);
  for (let n = 1; ; n++) {
    let emitted = false;
    let streamed = '';
    const emit = (text: string) => {
      emitted = true;
      streamed += text;
      onChunk(text);
    };
    try {
      return await attempt(emit);
    } catch (err) {
      // Gate on accumulated text AND onChunk firing — the belt to the suspenders.
      if (n >= attempts || emitted || streamed !== '' || isAbortError(err) || signal.aborted) throw err;
    }
  }
}
