import {
  fetchWithRetry,
  NO_FETCH_RETRY,
  TRANSCRIPTION_RETRY,
  type RetryOptions,
} from './shared/fetch';
import {
  OPENROUTER_TRANSCRIPTION_CHUNK_SECONDS,
  paragraphFormatFlatTranscript,
  transcribeFfmpegChunks,
} from './shared/audio';
import { fetchOpenAICompatibleModelsRaw } from './openai-compatible';
import type { UsageInfo } from './shared/usage';

// Single call to OpenRouter's dedicated transcription endpoint, for models
// tagged output_modalities=transcription (e.g. openai/gpt-transcribe,
// whisper variants) that Chat Completions rejects outright. Same JSON shape
// as the input_audio content part used for chat, just posted directly
// without the messages/chat wrapper. Response has no segments/diarization
// data (unlike Mistral's own endpoint), so output is plain transcribed text.
async function postOpenRouterTranscription(
  apiKey: string,
  baseUrl: string,
  model: string,
  audioBase64: string,
  audioFormat: string,
  signal: AbortSignal,
  retry: RetryOptions = TRANSCRIPTION_RETRY,
  /** Settings audioCustomInstructions, sent as the endpoint's top-level
   *  `prompt` field (documented as "context to guide transcription"; omitted
   *  when blank so the body stays byte-identical to pre-feature requests). */
  customInstructions?: string,
): Promise<{ text: string; usage?: UsageInfo }> {
  const url = `${baseUrl.replace(/\/+$/, '')}/audio/transcriptions`;

  const instructions = customInstructions?.trim();

  const res = await fetchWithRetry(url, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${apiKey}`,
      'X-Title': 'Media Markdown Converter',
    },
    body: JSON.stringify({
      model,
      input_audio: { data: audioBase64, format: audioFormat },
      ...(instructions ? { prompt: instructions } : {}),
    }),
    signal,
  }, 'OpenRouter transcription API', retry);

  if (!res.ok) {
    const text = await res.text().catch(() => '');
    throw new Error(`OpenRouter transcription API error (${res.status}): ${text.slice(0, 500)}`);
  }

  const data = await res.json();
  // OpenRouter's STT usage shape: { input_tokens, output_tokens, total_tokens, cost, seconds }
  const rawUsage = data?.usage;
  const usage: UsageInfo | undefined = rawUsage
    ? {
        inputTokens: rawUsage.input_tokens,
        outputTokens: rawUsage.output_tokens,
        totalTokens: rawUsage.total_tokens,
        cost: rawUsage.cost,
      }
    : undefined;

  return { text: data?.text || '', usage };
}

export async function convertAudioWithOpenRouterTranscription(
  apiKey: string,
  baseUrl: string,
  model: string,
  audioBase64: string,
  audioFormat: string,
  onChunk: (text: string) => void,
  signal: AbortSignal,
  onUsage?: (usage: UsageInfo) => void,
  onProgress?: (current: number, total: number) => void,
  sourcePath?: string,
  /** Settings audioCustomInstructions — forwarded to every POST this makes,
   *  including each ffmpeg chunk upload. */
  customInstructions?: string,
): Promise<string> {
  // Splitting is done by ffmpeg over IPC in Electron's main process — it
  // streams the file rather than loading it whole, so this stays cheap
  // regardless of the recording's length or format (mp3/m4a/wav/ogg/etc all
  // go through the same path). Only available in the desktop app, not the
  // standalone Node CLI, which keeps the old single-request behavior there
  // (fine for short files; long ones still hit the 60s timeout above, same
  // as before this fix).
  if (typeof window === 'undefined' || typeof window.electronAPI === 'undefined') {
    const { text, usage } = await postOpenRouterTranscription(apiKey, baseUrl, model, audioBase64, audioFormat, signal, TRANSCRIPTION_RETRY, customInstructions);
    const formatted = paragraphFormatFlatTranscript(text);
    if (usage) onUsage?.(usage);
    onChunk(formatted);
    return formatted;
  }

  // When the file is already on disk (batch conversion), hand ffmpeg the path
  // instead of shipping the whole recording back across IPC as base64.
  return transcribeFfmpegChunks(
    () => (sourcePath
      ? window.electronAPI.splitAudioFile(sourcePath, OPENROUTER_TRANSCRIPTION_CHUNK_SECONDS)
      : window.electronAPI.splitAudio(audioBase64, OPENROUTER_TRANSCRIPTION_CHUNK_SECONDS)),
    // NO_FETCH_RETRY: the per-chunk wrap inside transcribeFfmpegChunks owns the
    // retry budget here (≤2 uploads per chunk, not 2×2).
    (chunkBase64) => postOpenRouterTranscription(apiKey, baseUrl, model, chunkBase64, 'mp3', signal, NO_FETCH_RETRY, customInstructions),
    onChunk,
    signal,
    onProgress,
    onUsage,
  );
}

export async function fetchOpenRouterTranscriptionModels(apiKey: string, baseUrl: string): Promise<string[]> {
  // OpenRouter's dedicated transcription models (openai/whisper-1,
  // openai/gpt-transcribe, mistralai/voxtral-mini-transcribe, etc.) are
  // filtered out of the default /models listing entirely — they only show
  // up when the request asks for them via ?output_modalities=transcription
  // (same filter as https://openrouter.ai/models?output_modalities=transcription).
  // General audio-input chat models (gpt-audio, voxtral-small, Gemini) stay
  // in the default listing and aren't what this dropdown is for.
  const models = await fetchOpenAICompatibleModelsRaw('openrouter', apiKey, baseUrl, 'output_modalities=transcription');
  return models.map((m) => m.id as string);
}

export async function fetchOpenRouterVisionModels(apiKey: string, baseUrl: string): Promise<string[]> {
  const models = await fetchOpenAICompatibleModelsRaw('openrouter', apiKey, baseUrl);
  return models
    .filter((m) => {
      const architecture = m.architecture as { input_modalities?: string[] } | undefined;
      return !!architecture?.input_modalities?.includes('image');
    })
    .map((m) => m.id as string);
}
