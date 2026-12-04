import { AUDIO_TRANSCRIPTION_SYSTEM_PROMPT, withCustomInstructions } from '../../utils/prompt';
import type { ResolvedProvider } from '../providerDefaults';
import { fetchWithRetry, TRANSCRIPTION_RETRY } from './shared/fetch';
import { audioFormData, getInputAudioFormat, paragraphFormatFlatTranscript } from './shared/audio';
import { createOpenAIClient } from './shared/openai-client';
import { streamOpenAIChat } from './shared/chat';
import type { UsageInfo } from './shared/usage';
import { convertAudioWithOpenRouterTranscription } from './openrouter';

// OpenAI's own dedicated /v1/audio/transcriptions endpoint (multipart file
// upload, not the JSON input_audio shape) — same fallback trigger as the
// OpenRouter version above, for whisper-1/gpt-4o(-mini)-transcribe.
async function convertAudioWithOpenAITranscription(
  apiKey: string,
  model: string,
  audioBase64: string,
  mimeType: string,
  onChunk: (text: string) => void,
  signal: AbortSignal,
  onUsage?: (usage: UsageInfo) => void,
  /** Settings audioCustomInstructions — see requestOpenAICompatibleTranscription
   *  for why the field is omitted rather than sent empty. */
  customInstructions?: string,
): Promise<string> {
  const url = 'https://api.openai.com/v1/audio/transcriptions';

  const form = await audioFormData(audioBase64, mimeType, model);

  const instructions = customInstructions?.trim();
  if (instructions) {
    form.append('prompt', instructions);
  }

  const res = await fetchWithRetry(url, {
    method: 'POST',
    headers: { Authorization: `Bearer ${apiKey}` },
    body: form,
    signal,
  }, 'OpenAI transcription API', TRANSCRIPTION_RETRY);

  if (!res.ok) {
    const text = await res.text().catch(() => '');
    throw new Error(`OpenAI transcription API error (${res.status}): ${text.slice(0, 500)}`);
  }

  const data = await res.json();
  const fullText = paragraphFormatFlatTranscript(data?.text || '');

  // Only the newer gpt-4o(-mini)-transcribe models return this; whisper-1
  // doesn't, so this is expected to silently no-op for that model.
  const rawUsage = data?.usage;
  if (rawUsage?.input_tokens !== undefined || rawUsage?.output_tokens !== undefined) {
    onUsage?.({
      inputTokens: rawUsage.input_tokens,
      outputTokens: rawUsage.output_tokens,
      totalTokens: rawUsage.total_tokens,
    });
  }

  onChunk(fullText);
  return fullText;
}

// Chat-first audio path shared by the openai and openrouter dispatch branches,
// moved verbatim from convertAudioToMarkdown: try the input_audio chat content
// part, and when a dedicated transcription model rejects Chat Completions, fall
// back to the provider's /audio/transcriptions endpoint.
export async function convertAudioWithOpenAIChat(
  resolved: ResolvedProvider,
  rawBase64: string,
  mimeType: string,
  onChunk: (text: string) => void,
  signal: AbortSignal,
  onUsage?: (usage: UsageInfo) => void,
  onProgress?: (current: number, total: number) => void,
  sourcePath?: string,
  /** Settings audioCustomInstructions — appended to the transcription system
   *  prompt on the chat-first attempt and forwarded to the dedicated
   *  transcription-endpoint fallbacks, which accept the OpenAI-standard
   *  `prompt` field (omitted there when blank, so an unset config sends the
   *  same bytes as before this feature). */
  customInstructions?: string,
): Promise<string> {
  const client = createOpenAIClient(resolved);
  const audioFormat = getInputAudioFormat(mimeType);

  try {
    return await streamOpenAIChat(
      client,
      resolved.model,
      withCustomInstructions(AUDIO_TRANSCRIPTION_SYSTEM_PROMPT, customInstructions),
      [{
        type: 'input_audio',
        // The SDK narrows format to 'wav' | 'mp3', but the endpoint accepts
        // more (m4a, flac, ogg, webm…) and getInputAudioFormat deliberately
        // passes any subtype through — see its comment. Cast just this field
        // so the rest of the message still type-checks.
        input_audio: { data: rawBase64, format: audioFormat as 'wav' | 'mp3' },
      }],
      onChunk,
      signal,
      onUsage,
    );
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    // Some models (e.g. openai/gpt-transcribe, whisper-1) are dedicated
    // transcription models and reject Chat Completions outright, telling us
    // exactly which endpoint to use instead. Retry there automatically
    // rather than trying to pre-filter which models are chat-compatible —
    // the server already knows better than any client-side guess.
    const needsTranscriptionEndpoint = /transcription model|audio\/transcriptions endpoint/i.test(message);
    if (!needsTranscriptionEndpoint) throw err;

    if (resolved.provider === 'openrouter') {
      return convertAudioWithOpenRouterTranscription(
        resolved.apiKey,
        resolved.baseUrl || 'https://openrouter.ai/api/v1',
        resolved.model,
        rawBase64,
        audioFormat,
        onChunk,
        signal,
        onUsage,
        onProgress,
        sourcePath,
        customInstructions,
      );
    }

    return convertAudioWithOpenAITranscription(
      resolved.apiKey, resolved.model, rawBase64, mimeType, onChunk, signal, onUsage, customInstructions,
    );
  }
}
