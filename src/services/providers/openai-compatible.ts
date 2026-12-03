import {
  fetchOrThrow,
  fetchWithRetry,
  NO_FETCH_RETRY,
  TRANSCRIPTION_RETRY,
  type RetryOptions,
} from './shared/fetch';
import {
  audioFormData,
  buildTranscriptionUrl,
  chunkSecondsForContext,
  extractBase64,
  needsAudioTranscode,
  paragraphFormatFlatTranscript,
  parseContextOverflow,
  transcribeFfmpegChunks,
  TRANSCODE_WHOLE_FILE_SECONDS,
  TranscriptionContextOverflowError,
} from './shared/audio';
import type { ResolvedProvider } from '../providerDefaults';
import type { UsageInfo } from './shared/usage';

// Generic OpenAI-compatible servers (vLLM, whisper.cpp, faster-whisper,
// llama.cpp's server, ...) serve audio through the dedicated
// /audio/transcriptions endpoint and nothing else. This goes straight there
// instead of trying chat completions first the way the openai/openrouter paths
// do: those rely on recognizing a rejection string to fall back, and generic
// servers word that rejection every which way ("not a chat model", "unknown
// task", "404 Not Found", an HTML error page), so the heuristic would just
// misfire. Multipart upload, exactly like OpenAI's own endpoint, so anything
// that speaks that API works with no per-server adapters.
export async function convertAudioWithOpenAICompatible(
  resolved: ResolvedProvider,
  audioBase64: string,
  mimeType: string,
  onChunk: (text: string) => void,
  signal: AbortSignal,
  onUsage?: (usage: UsageInfo) => void,
  onProgress?: (current: number, total: number) => void,
  sourcePath?: string,
  /** Settings audioCustomInstructions — sent as the OpenAI-standard
   *  multipart `prompt` field (see requestOpenAICompatibleTranscription). */
  customInstructions?: string,
): Promise<string> {
  const hasElectron = typeof window !== 'undefined' && typeof window.electronAPI !== 'undefined';

  const uploadSingle = async (): Promise<string> => {
    let base64 = audioBase64;
    let uploadMime = mimeType;
    // Re-encode formats the backend can't open before uploading (see above).
    // Reuses the chunking IPC with a segment length no recording reaches, so
    // ffmpeg emits exactly one whole-file MP3. Not available in the Node CLI
    // (no Electron IPC), which keeps the old single-shot behavior there.
    if (needsAudioTranscode(mimeType) && hasElectron) {
      const { dir, files } = sourcePath
        ? await window.electronAPI.splitAudioFile(sourcePath, TRANSCODE_WHOLE_FILE_SECONDS)
        : await window.electronAPI.splitAudio(audioBase64, TRANSCODE_WHOLE_FILE_SECONDS);
      try {
        base64 = extractBase64(await window.electronAPI.readFileAsBase64(files[0]));
        uploadMime = 'audio/mpeg';
      } finally {
        void window.electronAPI.cleanupTempDir(dir).catch(() => {});
      }
    }
    const { text, usage } = await requestOpenAICompatibleTranscription(resolved, base64, uploadMime, signal, TRANSCRIPTION_RETRY, customInstructions);
    const formatted = paragraphFormatFlatTranscript(text);
    if (usage) onUsage?.(usage);
    onChunk(formatted);
    return formatted;
  };

  try {
    return await uploadSingle();
  } catch (err) {
    // Context overflow on a whole recording: retry it split into chunks sized
    // from the n_ctx the error reported. A chunk that still overflows (a model
    // hungrier than the measured 12.5 tokens/s) rethrows the server's own
    // "try increasing it" message, which is the most actionable thing there
    // is; the CLI rethrows too — it has no ffmpeg IPC, and its error already
    // names the token counts.
    if (!(err instanceof TranscriptionContextOverflowError) || !hasElectron) throw err;
    const chunkSeconds = chunkSecondsForContext(err.nCtx);
    return transcribeFfmpegChunks(
      () => (sourcePath
        ? window.electronAPI.splitAudioFile(sourcePath, chunkSeconds)
        : window.electronAPI.splitAudio(audioBase64, chunkSeconds)),
      // NO_FETCH_RETRY: the per-chunk wrap inside transcribeFfmpegChunks owns
      // the retry budget here (≤2 uploads per chunk, not 2×2).
      (chunkBase64) => requestOpenAICompatibleTranscription(resolved, chunkBase64, 'audio/mpeg', signal, NO_FETCH_RETRY, customInstructions),
      onChunk,
      signal,
      onProgress,
      onUsage,
    );
  }
}

// One multipart POST to the server's transcription endpoint. Returns the raw
// transcript (the single-shot and chunked callers above each decide their own
// streaming/formatting shape) and normalizes the reported usage.
async function requestOpenAICompatibleTranscription(
  resolved: ResolvedProvider,
  audioBase64: string,
  mimeType: string,
  signal: AbortSignal,
  retry: RetryOptions = TRANSCRIPTION_RETRY,
  /** Settings audioCustomInstructions. */
  customInstructions?: string,
): Promise<{ text: string; usage?: UsageInfo }> {
  const url = buildTranscriptionUrl(resolved.baseUrl);

  const form = audioFormData(audioBase64, mimeType, resolved.model);

  // The OpenAI transcription API's standard `prompt` field (context/instructions
  // for the ASR model). Omitted entirely when blank so servers see the exact
  // same multipart body as before this feature. Sent per POST, which is what
  // the ffmpeg-chunked path needs — its postChunk closes over this function,
  // so every chunk upload carries the instructions too.
  const instructions = customInstructions?.trim();
  if (instructions) {
    form.append('prompt', instructions);
  }

  // A keyless local server (the usual case for whisper.cpp / vLLM) has no key
  // to send; an empty "Bearer " header is rejected by some gateways, so omit
  // it outright, same as the models listing does.
  const headers: Record<string, string> = {};
  if (resolved.apiKey) {
    headers.Authorization = `Bearer ${resolved.apiKey}`;
  }

  // Retry sits HERE, at the POST itself — below uploadSingle, so a retry never
  // re-runs the ffmpeg transcode. 400s (context overflow among them) are not in
  // the retry set: the raw body must reach parseContextOverflow untouched on the
  // first response, and the chunked fallback in convertAudioWithOpenAICompatible
  // owns the recovery.
  const res = await fetchWithRetry(url, {
    method: 'POST',
    headers,
    body: form,
    signal,
  }, 'OpenAI-compatible transcription API', retry);

  if (!res.ok) {
    const text = await res.text().catch(() => '');
    const message = `OpenAI-compatible transcription API error (${res.status}): ${text.slice(0, 500)}`;
    const overflow = parseContextOverflow(text);
    if (overflow) throw new TranscriptionContextOverflowError(message, overflow.nCtx);
    throw new Error(message);
  }

  const data = await res.json();

  // Most servers return bare { text } and no usage at all; be lenient about
  // it rather than reporting fabricated totals.
  const rawUsage = data?.usage;
  if (rawUsage?.input_tokens !== undefined || rawUsage?.output_tokens !== undefined) {
    return {
      text: data?.text || '',
      usage: {
        inputTokens: rawUsage.input_tokens,
        outputTokens: rawUsage.output_tokens,
        totalTokens: rawUsage.total_tokens,
      },
    };
  }
  return { text: data?.text || '' };
}

// Raw model list from an OpenAI-compatible /models endpoint, kept
// unnarrowed so callers can inspect provider-specific fields (e.g.
// OpenRouter's architecture.input_modalities/output_modalities) beyond just
// the id that fetchAvailableModels narrows down to.
//
// Model-listing fetches (this helper plus the Anthropic/Gemini/Ollama calls in
// fetchAvailableModels) deliberately stay on bare fetchOrThrow: a failure here
// just renders ConfigPanel's own "Fetch Models" error state and the user is one
// click from retrying manually at zero upload cost — an automatic 3-attempt
// backoff would only make a dead local server feel like a hang.
export async function fetchOpenAICompatibleModelsRaw(
  provider: string,
  apiKey: string,
  baseUrl: string,
  queryString?: string,
): Promise<Record<string, unknown>[]> {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
  };
  if (apiKey) {
    headers.Authorization = `Bearer ${apiKey}`;
  }
  const modelsPath = baseUrl.endsWith('/v1') ? '/models' : '/v1/models';
  const url = `${baseUrl.replace(/\/+$/, '')}${modelsPath}${queryString ? `?${queryString}` : ''}`;
  const res = await fetchOrThrow(url, { headers }, `${provider} models API`);
  if (!res.ok) {
    const text = await res.text().catch(() => '');
    throw new Error(`Failed to fetch models from ${provider} (${res.status}): ${text.slice(0, 500)}`);
  }
  const data = await res.json();
  // OpenAI returns { data: [...] }, LM Studio may return a single object { id, object, created, owned_by }
  if (Array.isArray(data.data)) {
    return data.data;
  }
  if (data.id && typeof data.id === 'string') {
    return [data];
  }
  throw new Error(`Unexpected response format from ${provider}: ${JSON.stringify(data).slice(0, 500)}`);
}
