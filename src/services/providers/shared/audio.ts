// Audio-payload helpers, transcription endpoint math, and the ffmpeg chunk loop
// shared by every provider with a dedicated transcription path. Every
// window.electronAPI reference stays inside a function body (guarded by its
// caller) so the Node CLI can import this module in the CJS build.
import {
  abortableSleep,
  isAbortError,
  RETRYABLE_HTTP_STATUSES,
  RETRY_BASE_DELAY_MS,
  TRANSCRIPTION_RETRY,
} from './fetch';
import { mergeUsage, type UsageInfo } from './usage';

export function extractMediaType(dataUri: string): string {
  const match = dataUri.match(/^data:([^;]+);/);
  return match ? match[1] : 'image/png';
}

export function extractBase64(dataUri: string): string {
  const commaIndex = dataUri.indexOf(',');
  return commaIndex !== -1 ? dataUri.slice(commaIndex + 1) : dataUri;
}

// Captured at module load so the decode below always uses the native fetch,
// even in tests that stub globalThis.fetch purely to observe provider
// traffic — a data-URL decode is an internal detail, not an API call, and
// must not show up as a phantom transcription POST in those stubs. A plain
// reference read (no call) keeps this safe for the Node CJS CLI import;
// `.call(globalThis, …)` at the call site avoids the renderer's
// "Illegal invocation" on an unbound window.fetch.
const nativeFetch = globalThis.fetch;

// Multipart upload body for the dedicated transcription endpoints. Both of
// them previously hand-rolled the same char-by-char decode loop — measured on
// a 201 MB / 3h36m recording that froze the renderer main thread for ~22 s
// and ballooned ~2.2 GB of heap (atob string + per-char array + blob copies).
// Fetching the base64 as a data: URL instead makes V8/undici decode it
// natively (no JS loop; ~4x faster and flat-memory on the same payload,
// byte-for-byte and blob-type identical), and works in both Chromium and the
// Node 18+ fetch the CLI uses. If that fetch ever fails (bad base64, a CSP
// without `data:` in connect-src, an ancient Node without fetch) the old
// atob loop still backs it up, so this can only improve behavior, never
// regress it.
export async function audioFormData(base64: string, mimeType: string, model: string): Promise<FormData> {
  let file: Blob;
  try {
    file = await (await nativeFetch.call(globalThis, `data:${mimeType};base64,${base64}`)).blob();
  } catch {
    file = new Blob([Uint8Array.from(atob(base64), (c) => c.charCodeAt(0))], { type: mimeType });
  }
  const form = new FormData();
  form.append('file', file, `audio.${mimeType.split('/').pop() || 'mp3'}`);
  form.append('model', model);
  return form;
}

// The input_audio content part's format field wants a plain container name
// (e.g. "mp3", "wav", "m4a") rather than a MIME subtype. Most subtypes
// already match (audio/wav -> wav), but audio/mpeg is the standard MIME
// subtype for .mp3 and doesn't — map known mismatches, otherwise pass the
// subtype straight through so any format the endpoint actually accepts
// (m4a, flac, ogg, webm, etc.) still gets sent rather than blocked
// client-side.
const AUDIO_FORMAT_SUBTYPE_ALIASES: Record<string, string> = {
  mpeg: 'mp3',
  mp4: 'm4a',
};

export function getInputAudioFormat(mimeType: string): string {
  const subtype = mimeType.split('/').pop()?.toLowerCase() || 'mp3';
  return AUDIO_FORMAT_SUBTYPE_ALIASES[subtype] || subtype;
}

// Dedicated transcription endpoints (OpenRouter's /audio/transcriptions,
// OpenAI's own whisper-1/gpt-4o-transcribe endpoint) return one unbroken
// block of plain text with no paragraph structure at all — unlike the
// prompted OpenAI/Gemini chat-completions path, which is explicitly
// instructed to format its own output (see AUDIO_TRANSCRIPTION_SYSTEM_PROMPT),
// or Mistral's endpoint, which returns real segment timestamps to group by.
// Break it into readable paragraphs client-side by grouping a handful of
// sentences at a time, rather than shipping one giant line. This is a plain
// regex heuristic, not real sentence-boundary detection — it'll occasionally
// misfire on abbreviations ("Dr.", "U.S.") and start a paragraph slightly
// early, but that's a minor readability quirk, not a correctness problem
// (no text is ever dropped or altered).
const SENTENCES_PER_PARAGRAPH = 4;

export function paragraphFormatFlatTranscript(text: string): string {
  const trimmed = text.trim();
  if (!trimmed) return trimmed;

  const sentences = trimmed.match(/[^.!?]+[.!?]+(?:\s+|$)|[^.!?]+$/g) ?? [trimmed];
  const paragraphs: string[] = [];
  for (let i = 0; i < sentences.length; i += SENTENCES_PER_PARAGRAPH) {
    const paragraph = sentences.slice(i, i + SENTENCES_PER_PARAGRAPH).join('').trim();
    if (paragraph) paragraphs.push(paragraph);
  }
  return paragraphs.join('\n\n');
}

// Whisper-style transcripts don't carry chunk-boundary punctuation, so
// stitching consecutive chunks needs a separating space — computed once and
// used for both the accumulated return value and the onChunk delta so the
// live-streamed preview matches the final text exactly instead of gluing
// chunk boundaries together with no space.
export function chunkTextDelta(fullTextSoFar: string, chunkText: string): string {
  return fullTextSoFar && chunkText ? ` ${chunkText}` : chunkText;
}

// OpenRouter's /audio/transcriptions endpoint is synchronous (no partial
// results while the upstream provider works), and per OpenRouter's own docs
// (https://openrouter.ai/docs/guides/overview/multimodal/stt) "upstream
// providers time out after 60 seconds per request" — a long recording that
// takes the model longer than that to transcribe gets its connection killed
// outright (surfaces to fetch() as a bare network failure, nothing shows up
// in OpenRouter's own request logs since no response was ever generated).
// Their documented fix is to split longer recordings, so anything past this
// budget gets cut into 5-minute chunks short enough that even a slow model
// should comfortably finish each one inside the timeout, transcribed
// sequentially, and stitched back together.
export const OPENROUTER_TRANSCRIPTION_CHUNK_SECONDS = 300;

// Transcription endpoint for an arbitrary OpenAI-compatible base URL, using
// the same "/v1 already present?" logic as fetchOpenAICompatibleModelsRaw's
// modelsPath — those two have to agree, or the model dropdown and the actual
// transcription request would be pointed at different servers.
export function buildTranscriptionUrl(baseUrl: string): string {
  const trimmed = baseUrl.replace(/\/+$/, '');
  return `${trimmed}${trimmed.endsWith('/v1') ? '/audio/transcriptions' : '/v1/audio/transcriptions'}`;
}

// llama.cpp-family servers (llama-server, whisper.cpp, most local
// "OpenAI-compatible" ASR stacks) decode uploads with built-in decoders only
// — measured live against Qwen3-ASR on llama.cpp: wav/mp3/flac transcribe,
// while aac/m4a and ogg/opus are rejected with a generic 400 "Failed to load
// image or audio file". They fall back to ffmpeg for anything else, but
// container deployments routinely ship without it, so assume it's absent and
// normalize on our side: the app bundles ffmpeg-static anyway, and MP3 is the
// smallest format every known server decodes.
const SERVER_NATIVE_AUDIO_SUBTYPES = new Set(['mpeg', 'wav', 'flac', 'mp3']);

export function needsAudioTranscode(mimeType: string): boolean {
  const subtype = mimeType.split('/').pop()?.toLowerCase() || '';
  return !SERVER_NATIVE_AUDIO_SUBTYPES.has(subtype);
}

// llama.cpp-family servers whose ASR model is an LLM backbone (Qwen3-ASR,
// Kimi-Audio, ...) bill audio into the prompt at roughly this rate — measured
// at 12.5/s against a live Qwen3-ASR service — so a long upload blows the
// server's context window the way an over-long chat does, and the server says
// so in the 400 body, n_ctx included. Whisper-family servers have a fixed
// internal 30-second sliding window and never hit this, which is why the
// split below is reactive (retry-on-reject) rather than always-on: servers
// without a context ceiling keep paying no chunking cost, and the app never
// has to guess an n_ctx it can't see.
const AUDIO_TOKENS_PER_SECOND = 12.5;

export function chunkSecondsForContext(nCtx?: number): number {
  if (!nCtx || nCtx <= 0) return OPENROUTER_TRANSCRIPTION_CHUNK_SECONDS;
  // 60% of the reported context for audio; the transcript output and prompt
  // overhead need to fit in the rest.
  const seconds = Math.floor((nCtx * 0.6) / AUDIO_TOKENS_PER_SECOND);
  return Math.max(30, Math.min(OPENROUTER_TRANSCRIPTION_CHUNK_SECONDS, seconds));
}

// A segment length past any recording length: ffmpeg's segment muxer then
// emits a single chunk covering the whole file.
export const TRANSCODE_WHOLE_FILE_SECONDS = 86_400_000;

// Thrown in place of the generic transcription error when the body is the
// server's "request exceeds the available context size" 400, carrying the
// reported n_ctx so the caller can size a chunked retry around it.
export class TranscriptionContextOverflowError extends Error {
  readonly nCtx?: number;
  constructor(message: string, nCtx?: number) {
    super(message);
    this.name = 'TranscriptionContextOverflowError';
    this.nCtx = nCtx;
  }
}

export function parseContextOverflow(body: string): { nCtx?: number } | null {
  try {
    const err = JSON.parse(body)?.error;
    if (!err) return null;
    const overflow = err.type === 'exceed_context_size_error'
      || (typeof err.message === 'string' && /exceeds the available context size/i.test(err.message));
    if (!overflow) return null;
    const nCtx = Number(err.n_ctx);
    return { nCtx: Number.isFinite(nCtx) && nCtx > 0 ? nCtx : undefined };
  } catch {
    return null;
  }
}

// ffmpeg-split transcription loop shared by the OpenRouter endpoint path and
// the OpenAI-compatible context-overflow retry below. `split` runs the actual
// ffmpeg segmenting over IPC; `postChunk` sends one mp3 chunk and returns its
// raw transcript. Deltas go through chunkTextDelta so the live-streamed
// preview matches the returned text exactly, and the fully assembled text is
// paragraph-formatted once at the end (not per chunk) so a paragraph break
// never ends up sitting awkwardly at a boundary that split mid-sentence.
export async function transcribeFfmpegChunks(
  split: () => Promise<{ dir: string; files: string[] }>,
  postChunk: (chunkBase64: string) => Promise<{ text: string; usage?: UsageInfo }>,
  onChunk: (text: string) => void,
  signal: AbortSignal,
  onProgress?: (current: number, total: number) => void,
  onUsage?: (usage: UsageInfo) => void,
): Promise<string> {
  const { dir, files } = await split();
  try {
    // A recording shorter than the chunk length still round-trips through
    // ffmpeg (segmenting naturally produces a single output file when the
    // source is already under the target length), so this loop handles
    // both cases uniformly without a separate short-file fast path.
    let fullText = '';
    let usageTotal: UsageInfo | undefined;
    for (let i = 0; i < files.length; i++) {
      signal.throwIfAborted();
      onProgress?.(i + 1, files.length);
      const chunkBase64 = extractBase64(await window.electronAPI.readFileAsBase64(files[i]));
      // Retry wraps THIS post, never the loop: a loop-level retry would re-run
      // the split IPC and re-emit every chunk's delta into the live preview.
      const { text: chunkText, usage: chunkUsage } = await retryChunkPost(() => postChunk(chunkBase64), signal);
      const delta = chunkTextDelta(fullText, chunkText);
      fullText += delta;
      usageTotal = mergeUsage(usageTotal, chunkUsage);
      onChunk(delta);
    }
    const formatted = paragraphFormatFlatTranscript(fullText);
    if (usageTotal) onUsage?.(usageTotal);
    return formatted;
  } finally {
    void window.electronAPI.cleanupTempDir(dir).catch(() => {});
  }
}

// One chunk's POST gets its own retry budget (2 — each attempt re-uploads a whole
// chunk). The poster has already run transport through fetchWithRetry with
// NO_FETCH_RETRY, so failures surface as thrown Errors carrying the status or the
// wrapped network message; classify from those (never rewrite them — callers and
// tests match on the exact text).
async function retryChunkPost<T>(post: () => Promise<T>, signal: AbortSignal): Promise<T> {
  const attempts = TRANSCRIPTION_RETRY.attempts ?? 2;
  for (let attempt = 1; ; attempt++) {
    try {
      return await post();
    } catch (err) {
      if (
        attempt >= attempts
        || signal.aborted
        || isAbortError(err)
        || !isRetryableTranscriptionPostError(err)
      ) throw err;
      const backoff = Math.random() * RETRY_BASE_DELAY_MS;
      try {
        await abortableSleep(backoff, signal);
      } catch (sleepErr) {
        signal.throwIfAborted();
        throw sleepErr;
      }
    }
  }
}

function isRetryableTranscriptionPostError(err: unknown): boolean {
  // Never the context-overflow 400: the whole-file case must reach
  // convertAudioWithOpenAICompatible's chunked fallback with its n_ctx intact in
  // one piece, and a chunk that STILL overflows should rethrow the server's own
  // "try increasing it" message immediately rather than burning uploads.
  if (err instanceof TranscriptionContextOverflowError) return false;
  if (!(err instanceof Error)) return false;
  // Wrapped bare-fetch failure from fetchOrThrow (DNS/offline/CORS).
  if (err.message.startsWith('Network request to ')) return true;
  const status = Number(err.message.match(/API error \((\d{3})\)/)?.[1]);
  return Number.isFinite(status) && RETRYABLE_HTTP_STATUSES.includes(status);
}
