// Thin facade over src/services/providers/ (PLAN.md C2 split). Owns the two
// public entry points (their validation guards and provider dispatch —
// including the unlimited-ocr prompt contract, whose parseGroundedOcr stays
// applied exactly once on final text here), the three model-listing switches,
// and the re-export block at the bottom that keeps every historical import
// from './llm' working unchanged (App/cli/ConfigPanel/StatusBar/tests).
import Anthropic from '@anthropic-ai/sdk';
import { AppConfig } from '../types';
import { OCR_SYSTEM_PROMPT, AUDIO_TRANSCRIPTION_SYSTEM_PROMPT, withCustomInstructions } from '../utils/prompt';
import { isUnlimitedOcrModel, parseGroundedOcr } from '../utils/unlimited-ocr';
import { resolveAudioSettings, resolveVisionSettings, supportsAudio } from './providerDefaults';
import type { UsageInfo } from './providers/shared/usage';
import { fetchOrThrow } from './providers/shared/fetch';
import { createOpenAIClient } from './providers/shared/openai-client';
import { streamOpenAIChat } from './providers/shared/chat';
import { extractBase64, extractMediaType } from './providers/shared/audio';
import { convertWithAnthropic, fetchAnthropicModels } from './providers/anthropic';
import { streamGemini, fetchGeminiModels } from './providers/gemini';
import { convertWithMistralOcr, convertAudioWithMistral } from './providers/mistral';
import { convertAudioWithOpenAIChat } from './providers/openai';
import { convertAudioWithOpenAICompatible, fetchOpenAICompatibleModelsRaw } from './providers/openai-compatible';
import { fetchOpenRouterTranscriptionModels, fetchOpenRouterVisionModels } from './providers/openrouter';

export async function convertImageToMarkdown(
  config: AppConfig,
  imageBase64: string,
  onChunk: (text: string) => void,
  signal: AbortSignal,
  onUsage?: (usage: UsageInfo) => void,
): Promise<string> {
  const resolved = resolveVisionSettings(config);

  if (resolved.useApiKey && !resolved.apiKey) {
    throw new Error('API key is not configured. Please set your LLM API key in the config panel.');
  }

  if (!resolved.model) {
    throw new Error('Model is not configured. Please select a model in the config panel.');
  }

  if (!imageBase64.startsWith('data:image')) {
    throw new Error('Invalid image format. Expected a data URI (data:image/...;base64,...).');
  }

  signal.throwIfAborted();

  // Settings custom instructions ride every vision branch EXCEPT the
  // unlimited-ocr contract paths below, which forbid extra prompt text
  // (src/utils/unlimited-ocr.ts). withCustomInstructions returns the base
  // prompt verbatim when the field is absent/blank, so requests are
  // byte-identical to pre-feature behavior by default.
  const ocrPrompt = withCustomInstructions(OCR_SYSTEM_PROMPT, config.customInstructions);

  if (resolved.provider === 'anthropic') {
    const client = new Anthropic({
      apiKey: resolved.apiKey,
      dangerouslyAllowBrowser: true,
      // Same deliberate transport budget as createOpenAIClient above.
      maxRetries: 2,
    });

    return convertWithAnthropic(client, resolved.model, imageBase64, onChunk, signal, onUsage, config.customInstructions);
  }

  if (resolved.provider === 'gemini') {
    if (!resolved.apiKey) {
      throw new Error('Gemini API key is not configured. Please set your LLM API key in the config panel.');
    }
    const unlimited = isUnlimitedOcrModel(resolved.model);
    const text = await streamGemini(
      resolved.apiKey,
      resolved.model,
      unlimited
        ? [
            // No system prompt: unlimited-ocr is trained on the bare task
            // prompt and collapses when given instructions (see
            // src/utils/unlimited-ocr.ts).
            { text: 'OCR:' },
            { inline_data: { mime_type: extractMediaType(imageBase64), data: extractBase64(imageBase64) } },
          ]
        : [
            // The OCR instructions used to be omitted entirely on this path —
            // every other provider sends them, so Gemini was transcribing with no
            // formatting or output rules at all. This endpoint has no system
            // message, so the prompt rides as the first text part.
            { text: ocrPrompt },
            { inline_data: { mime_type: extractMediaType(imageBase64), data: extractBase64(imageBase64) } },
          ],
      onChunk,
      signal,
      onUsage,
    );
    return unlimited ? parseGroundedOcr(text) : text;
  }

  if (resolved.provider === 'mistral' && resolved.model.toLowerCase().includes('ocr')) {
    if (!resolved.apiKey) {
      throw new Error('Mistral API key is not configured. Please set your LLM API key in the config panel.');
    }
    return convertWithMistralOcr(resolved.apiKey, resolved.baseUrl || 'https://api.mistral.ai/v1', resolved.model, imageBase64, onChunk, signal, config.customInstructions);
  }

  // unlimited-ocr is a narrow OCR model trained on the bare "OCR:" task
  // prompt with no system message — the generic OCR system prompt makes it
  // collapse — and its grounded response has to be converted back to plain
  // text (see src/utils/unlimited-ocr.ts).
  const unlimited = isUnlimitedOcrModel(resolved.model);
  const text = await streamOpenAIChat(
    createOpenAIClient(resolved),
    resolved.model,
    unlimited ? null : ocrPrompt,
    unlimited
      ? [
          { type: 'image_url', image_url: { url: imageBase64 } },
          { type: 'text', text: 'OCR:' },
        ]
      : [{ type: 'image_url', image_url: { url: imageBase64 } }],
    onChunk,
    signal,
    onUsage,
  );
  return unlimited ? parseGroundedOcr(text) : text;
}

export async function convertAudioToMarkdown(
  config: AppConfig,
  audioBase64: string,
  mimeType: string,
  onChunk: (text: string) => void,
  signal: AbortSignal,
  onUsage?: (usage: UsageInfo) => void,
  onProgress?: (current: number, total: number) => void,
  /** Path to the source file when it lives on disk; enables the cheaper
   *  path-based ffmpeg split for long OpenRouter transcriptions. */
  sourcePath?: string,
): Promise<string> {
  // Audio may be configured against a different provider than vision (e.g. a
  // local whisper.cpp server behind Claude), so nothing below may read
  // config.provider/model/apiKey/baseUrl/useApiKey directly — the resolver is
  // the only place the inheritance rules live.
  const resolved = resolveAudioSettings(config);

  if (resolved.useApiKey && !resolved.apiKey) {
    throw new Error('API key is not configured. Please set your LLM API key in the config panel.');
  }

  if (!resolved.model) {
    throw new Error('Audio model is not configured. Please select an audio model in the config panel.');
  }

  if (!supportsAudio(resolved.provider)) {
    throw new Error(`${resolved.provider} does not support audio transcription. Switch to OpenAI, Gemini, Mistral, OpenRouter, or an OpenAI-compatible endpoint.`);
  }

  signal.throwIfAborted();

  const rawBase64 = audioBase64.indexOf(',') !== -1 ? audioBase64.slice(audioBase64.indexOf(',') + 1) : audioBase64;

  // The audio twin of the vision instructions above, built from
  // config.audioCustomInstructions ONLY — there is no audio→vision
  // cross-inheritance for instructions (unlike credentials/model, see
  // providerDefaults): vision instructions describing a page layout must not
  // leak into a transcript. Blank/absent keeps every request byte-identical.
  const audioPrompt = withCustomInstructions(AUDIO_TRANSCRIPTION_SYSTEM_PROMPT, config.audioCustomInstructions);

  if (resolved.provider === 'gemini') {
    if (!resolved.apiKey) {
      throw new Error('Gemini API key is not configured. Please set your LLM API key in the config panel.');
    }
    return streamGemini(
      resolved.apiKey,
      resolved.model,
      [
        // No system message on this endpoint, so the instructions ride the
        // prompt part (same as the vision path).
        { text: audioPrompt },
        { inline_data: { mime_type: mimeType, data: rawBase64 } },
      ],
      onChunk,
      signal,
      onUsage,
    );
  }

  if (resolved.provider === 'mistral') {
    if (!resolved.apiKey) {
      throw new Error('Mistral API key is not configured. Please set your LLM API key in the config panel.');
    }
    // No instructions here on purpose: unlike OpenAI's /audio/transcriptions,
    // Mistral's transcription endpoint takes no prompt/context field at all
    // (its body is file/model/diarize/timestamp_granularities), so there is
    // nowhere honest to put them.
    return convertAudioWithMistral(resolved.apiKey, resolved.baseUrl || 'https://api.mistral.ai/v1', resolved.model, rawBase64, mimeType, onChunk, signal);
  }

  // openai-compatible — dedicated transcription endpoint, no chat attempt
  // (see convertAudioWithOpenAICompatible for why).
  if (resolved.provider === 'openai-compatible') {
    return convertAudioWithOpenAICompatible(resolved, rawBase64, mimeType, onChunk, signal, onUsage, onProgress, sourcePath, config.audioCustomInstructions);
  }

  // openai / openrouter — both use the OpenAI-compatible chat completions API
  // The chat-first attempt + transcription-endpoint fallback lives in providers/openai.ts.
  return convertAudioWithOpenAIChat(resolved, rawBase64, mimeType, onChunk, signal, onUsage, onProgress, sourcePath, config.audioCustomInstructions);
}

// Name-based fallback for providers whose /models endpoint doesn't expose
// modality metadata — OpenAI and Mistral only return { id, object, owned_by }
// so audio capability has to be inferred from well-known model naming.
const AUDIO_MODEL_NAME_PATTERNS: Record<string, RegExp> = {
  openai: /audio|whisper|transcribe/i,
  mistral: /voxtral/i,
};

// convertAudioWithMistral always posts to Mistral's dedicated
// /audio/transcriptions endpoint regardless of which voxtral variant is
// selected (no chat-completions fallback like OpenAI/OpenRouter have), and
// that endpoint 400s with "Invalid model" for anything except the
// transcription-flavored voxtral-mini models — voxtral-small-* is
// chat/vision-only, voxtral-mini-tts-* is text-to-speech (wrong direction),
// and voxtral-mini-*-realtime-* is a separate streaming API. Exclude those
// so the dropdown doesn't offer models that are guaranteed to fail.
const AUDIO_MODEL_NAME_EXCLUDE_PATTERNS: Partial<Record<string, RegExp>> = {
  mistral: /small|tts|realtime/i,
};

export async function fetchAvailableModels(
  provider: string,
  apiKey: string,
  baseUrl: string,
): Promise<string[]> {
  switch (provider) {
    case 'openai':
    case 'openai-compatible':
    case 'lmstudio':
    case 'mistral':
    case 'openrouter': {
      const models = await fetchOpenAICompatibleModelsRaw(provider, apiKey, baseUrl);
      return models.map((m) => m.id as string);
    }
    case 'anthropic':
      return fetchAnthropicModels(apiKey);
    case 'gemini':
      return fetchGeminiModels(apiKey);
    case 'ollama': {
      const res = await fetchOrThrow(`${baseUrl.replace(/\/+$/, '')}/api/tags`, {}, 'Ollama models API');
      if (!res.ok) {
        const text = await res.text().catch(() => '');
        throw new Error(`Failed to fetch models from Ollama (${res.status}): ${text.slice(0, 500)}`);
      }
      const data = await res.json();
      return (data.models as { name: string }[] | undefined)?.map(m => m.name) || [];
    }
    default:
      return [];
  }
}

// Subset of fetchAvailableModels' results that can actually be used as an
// audioModel — narrower than "every model this provider returns" since most
// providers mix text-only and audio-capable models in the same /models list.
export async function fetchAudioCapableModels(
  provider: string,
  apiKey: string,
  baseUrl: string,
): Promise<string[]> {
  switch (provider) {
    case 'openrouter':
      return fetchOpenRouterTranscriptionModels(apiKey, baseUrl);
    // OpenAI and Mistral don't expose modality metadata on /models, so fall
    // back to matching well-known audio model naming.
    case 'openai':
    case 'mistral': {
      const models = await fetchOpenAICompatibleModelsRaw(provider, apiKey, baseUrl);
      const pattern = AUDIO_MODEL_NAME_PATTERNS[provider];
      const excludePattern = AUDIO_MODEL_NAME_EXCLUDE_PATTERNS[provider];
      return models
        .map((m) => m.id as string)
        .filter((id) => pattern.test(id) && !excludePattern?.test(id));
    }
    // Generic OpenAI-compatible servers (vLLM, whisper.cpp, faster-whisper,
    // llama.cpp's server) expose a plain OpenAI-shaped /models list with no
    // modality metadata, and their real model names defeat the name-matching
    // fallback above — a whisper.cpp server reports the GGUF weights it
    // loaded, e.g. "ggml-large-v3", which matches none of those patterns yet
    // is exactly the model the user wants. Any filtering here would hide the
    // whole point of the provider, so offer the full list (the UI's "Other..."
    // entry stays for a server that doesn't implement /models at all).
    case 'openai-compatible':
      return fetchAvailableModels(provider, apiKey, baseUrl);
    // Every Gemini model returned by fetchAvailableModels already supports
    // generateContent, and Gemini's generative models are multimodal
    // (audio included), so the full list doubles as the audio-capable list.
    case 'gemini':
      return fetchAvailableModels(provider, apiKey, baseUrl);
    default:
      return [];
  }
}

// Subset of fetchAvailableModels' results that can actually take image
// input — OpenRouter's catalog is large (~400 models) and mixes text-only
// models in with vision-capable ones, unlike the smaller catalogs from
// OpenAI/Anthropic/Gemini where filtering isn't as valuable. Unlike the
// transcription-model filter above, vision-capable models aren't hidden
// from the default /models listing — they're already there with real
// architecture.input_modalities metadata, so no special query string is
// needed, just a client-side filter (confirmed live: 241 of 409 models on
// OpenRouter had "image" in input_modalities as of this check).
export async function fetchVisionCapableModels(
  provider: string,
  apiKey: string,
  baseUrl: string,
): Promise<string[]> {
  switch (provider) {
    case 'openrouter':
      return fetchOpenRouterVisionModels(apiKey, baseUrl);
    default:
      return [];
  }
}

// ─── Public surface ───────────────────────────────────────────────────────
// Everything ever importable from './llm' stays importable from here; the
// implementations moved into src/services/providers/.
export { mergeUsage, estimateCost, PRICES_USD_PER_MTOK, type PricePerMTok } from './providers/shared/usage';
export type { UsageInfo } from './providers/shared/usage';
export { fetchWithRetry, type RetryOptions } from './providers/shared/fetch';
export {
  buildTranscriptionUrl,
  chunkSecondsForContext,
  chunkTextDelta,
  getInputAudioFormat,
  needsAudioTranscode,
  paragraphFormatFlatTranscript,
  parseContextOverflow,
} from './providers/shared/audio';
export { formatMistralTranscript, formatTimestamp } from './providers/mistral';
