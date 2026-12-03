import OpenAI from 'openai';
import Anthropic from '@anthropic-ai/sdk';
import { AppConfig } from '../types';
import { OCR_SYSTEM_PROMPT, AUDIO_TRANSCRIPTION_SYSTEM_PROMPT } from '../utils/prompt';
import { isUnlimitedOcrModel, parseGroundedOcr } from '../utils/unlimited-ocr';
import {
  ResolvedProvider,
  resolveAudioSettings,
  resolveVisionSettings,
  supportsAudio,
} from './providerDefaults';

// Best-effort token/cost accounting, reported via the optional onUsage
// callback alongside onChunk. Only populated for providers/paths whose
// response shape for usage is well-documented and reliably present
// (OpenAI chat completions with stream_options.include_usage, Anthropic's
// streaming usage events, Gemini's usageMetadata, OpenRouter's transcription
// endpoint's own usage field) — providers without a confidently-known usage
// shape (Mistral) simply never call onUsage rather than risk showing
// fabricated numbers.
export interface UsageInfo {
  inputTokens?: number;
  outputTokens?: number;
  totalTokens?: number;
  cost?: number;
}

export function mergeUsage(a: UsageInfo | undefined, b: UsageInfo | undefined): UsageInfo | undefined {
  if (!a) return b;
  if (!b) return a;
  return {
    inputTokens: (a.inputTokens ?? 0) + (b.inputTokens ?? 0),
    outputTokens: (a.outputTokens ?? 0) + (b.outputTokens ?? 0),
    totalTokens: (a.totalTokens ?? 0) + (b.totalTokens ?? 0),
    cost: a.cost !== undefined || b.cost !== undefined ? (a.cost ?? 0) + (b.cost ?? 0) : undefined,
  };
}

function extractMediaType(dataUri: string): string {
  const match = dataUri.match(/^data:([^;]+);/);
  return match ? match[1] : 'image/png';
}

function extractBase64(dataUri: string): string {
  const commaIndex = dataUri.indexOf(',');
  return commaIndex !== -1 ? dataUri.slice(commaIndex + 1) : dataUri;
}

// Multipart upload body for the dedicated transcription endpoints. Both of
// them previously hand-rolled the same char-by-char decode loop.
function audioFormData(base64: string, mimeType: string, model: string): FormData {
  const bytes = Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));
  const form = new FormData();
  form.append('file', new Blob([bytes], { type: mimeType }), `audio.${mimeType.split('/').pop() || 'mp3'}`);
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

// A plain fetch() rejection (bad host, DNS failure, blocked by CORS/CSP,
// offline) surfaces to the caller as a bare "TypeError: Failed to fetch"
// with no indication of which request failed or why — useless once it
// reaches the UI. Wrap it with the URL so a misconfigured base URL is
// obvious instead of a dead end.
async function fetchOrThrow(url: string, init: RequestInit, label: string): Promise<Response> {
  try {
    return await fetch(url, init);
  } catch (err) {
    if (err && typeof err === 'object' && 'name' in err && err.name === 'AbortError') throw err;
    const cause = err instanceof Error ? err.message : String(err);
    throw new Error(
      `Network request to ${label} failed (${url}): ${cause}. Check the base URL and network connection.`,
      { cause: err },
    );
  }
}

// One streaming chat-completions call. The image and audio paths differ only
// in their system prompt and the shape of the single user content part, so
// they share this rather than keeping two copies of the stream loop.
async function streamOpenAIChat(
  client: OpenAI,
  model: string,
  systemPrompt: string | null,
  content: OpenAI.Chat.Completions.ChatCompletionContentPart[],
  onChunk: (text: string) => void,
  signal: AbortSignal,
  onUsage?: (usage: UsageInfo) => void,
): Promise<string> {
  // A null system prompt omits the system message entirely rather than
  // sending an empty one: the unlimited-ocr model is trained on a bare task
  // prompt and collapses when given a system message (see
  // src/utils/unlimited-ocr.ts).
  const messages: OpenAI.Chat.Completions.ChatCompletionMessageParam[] = [];
  if (systemPrompt !== null) {
    messages.push({ role: 'system', content: systemPrompt });
  }
  messages.push({ role: 'user', content });

  const stream = await client.chat.completions.create(
    {
      model,
      stream: true,
      // The final SSE chunk (empty choices[]) carries usage totals only
      // when this is explicitly requested.
      stream_options: { include_usage: true },
      messages,
    },
    { signal },
  );

  let fullText = '';

  for await (const part of stream) {
    const delta = part.choices[0]?.delta?.content;
    if (delta) {
      fullText += delta;
      onChunk(delta);
    }
    if (part.usage) {
      onUsage?.({
        inputTokens: part.usage.prompt_tokens,
        outputTokens: part.usage.completion_tokens,
        totalTokens: part.usage.total_tokens,
      });
    }
  }

  return fullText;
}

async function convertWithAnthropic(
  client: Anthropic,
  model: string,
  imageBase64: string,
  onChunk: (text: string) => void,
  signal: AbortSignal,
  onUsage?: (usage: UsageInfo) => void,
): Promise<string> {
  const mediaType = extractMediaType(imageBase64);
  const base64Data = extractBase64(imageBase64);

  const stream = await client.messages.stream(
    {
      model,
      // A ceiling, not a reservation — unused headroom costs nothing, and
      // hitting it truncates the transcription silently (the response just
      // stops, with stop_reason "max_tokens", and the partial page gets
      // written to disk as if complete). 4096 was not enough for a dense
      // page, and on models where thinking is on by default it is shared
      // between reasoning and the transcription itself. 32000 clears every
      // current Claude model's per-model cap while leaving ample room.
      max_tokens: 32000,
      system: OCR_SYSTEM_PROMPT,
      messages: [
        {
          role: 'user',
          content: [
            {
              type: 'image',
              source: {
                type: 'base64',
                media_type: mediaType as 'image/png' | 'image/jpeg' | 'image/gif' | 'image/webp',
                data: base64Data,
              },
            },
          ],
        },
      ],
    },
    { signal },
  );

  let fullText = '';
  let inputTokens: number | undefined;
  let outputTokens: number | undefined;

  for await (const chunk of stream) {
    if (chunk.type === 'content_block_delta' && chunk.delta.type === 'text_delta') {
      const text = chunk.delta.text;
      if (text) {
        fullText += text;
        onChunk(text);
      }
    } else if (chunk.type === 'message_start') {
      inputTokens = chunk.message.usage.input_tokens;
    } else if (chunk.type === 'message_delta') {
      // Cumulative output token count so far — the last message_delta
      // before message_stop carries the final total.
      outputTokens = chunk.usage.output_tokens ?? outputTokens;
    }
  }

  if (inputTokens !== undefined || outputTokens !== undefined) {
    onUsage?.({
      inputTokens,
      outputTokens,
      totalTokens: inputTokens !== undefined && outputTokens !== undefined ? inputTokens + outputTokens : undefined,
    });
  }

  return fullText;
}

// Shared by the image and audio paths. Takes an already-resolved provider
// rather than AppConfig: audio may live on a different server than vision, and
// only these three fields decide how the client is built. Plain 'openai'
// deliberately never gets baseURL overridden: config.baseUrl for openai
// defaults to "https://api.openai.com" (no /v1), which is a display value only
// — overriding with it breaks every request, since the SDK's own default
// ("https://api.openai.com/v1") is what's actually correct.
function createOpenAIClient(resolved: ResolvedProvider): OpenAI {
  const opts: ConstructorParameters<typeof OpenAI>[0] = {
    apiKey: resolved.apiKey || 'not-needed',
    dangerouslyAllowBrowser: true,
  };

  const usesCustomBaseUrl =
    resolved.provider === 'openai-compatible' ||
    resolved.provider === 'lmstudio' ||
    resolved.provider === 'ollama' ||
    resolved.provider === 'mistral' ||
    resolved.provider === 'openrouter';

  if (usesCustomBaseUrl && resolved.baseUrl) {
    opts.baseURL = resolved.provider === 'ollama' && !resolved.baseUrl.endsWith('/v1')
      ? `${resolved.baseUrl.replace(/\/+$/, '')}/v1`
      : resolved.baseUrl;
  }

  if (resolved.provider === 'openrouter') {
    opts.defaultHeaders = { 'X-Title': 'Media Markdown Converter' };
  }

  return new OpenAI(opts);
}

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

  if (resolved.provider === 'anthropic') {
    const client = new Anthropic({
      apiKey: resolved.apiKey,
      dangerouslyAllowBrowser: true,
    });

    return convertWithAnthropic(client, resolved.model, imageBase64, onChunk, signal, onUsage);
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
            // formatting or output rules at all.
            { text: OCR_SYSTEM_PROMPT },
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
    return convertWithMistralOcr(resolved.apiKey, resolved.baseUrl || 'https://api.mistral.ai/v1', resolved.model, imageBase64, onChunk, signal);
  }

  // unlimited-ocr is a narrow OCR model trained on the bare "OCR:" task
  // prompt with no system message — the generic OCR system prompt makes it
  // collapse — and its grounded response has to be converted back to plain
  // text (see src/utils/unlimited-ocr.ts).
  const unlimited = isUnlimitedOcrModel(resolved.model);
  const text = await streamOpenAIChat(
    createOpenAIClient(resolved),
    resolved.model,
    unlimited ? null : OCR_SYSTEM_PROMPT,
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

function geminiUsage(usageMetadata: { promptTokenCount?: number; candidatesTokenCount?: number; totalTokenCount?: number } | undefined): UsageInfo | undefined {
  if (!usageMetadata) return undefined;
  return {
    inputTokens: usageMetadata.promptTokenCount,
    outputTokens: usageMetadata.candidatesTokenCount,
    totalTokens: usageMetadata.totalTokenCount,
  };
}

interface GeminiPart {
  text?: string;
  inline_data?: { mime_type: string; data: string };
}

// Shared by the image and audio paths, which previously kept two ~80-line
// copies of this stream loop that differed only in their `parts` array.
async function streamGemini(
  apiKey: string,
  model: string,
  parts: GeminiPart[],
  onChunk: (text: string) => void,
  signal: AbortSignal,
  onUsage?: (usage: UsageInfo) => void,
): Promise<string> {
  const fullModelName = model.startsWith('models/') ? model : `models/${model}`;

  // alt=sse asks for line-oriented SSE framing. Without it the endpoint
  // streams a pretty-printed JSON *array*, whose objects span many lines —
  // the old line-by-line JSON.parse could not decode that and silently
  // dropped whatever it failed to parse.
  const url = `https://generativelanguage.googleapis.com/v1beta/${fullModelName}:streamGenerateContent?alt=sse`;

  const res = await fetchOrThrow(url, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-goog-api-key': apiKey,
    },
    body: JSON.stringify({ contents: [{ parts }] }),
    signal,
  }, 'Gemini API');

  if (!res.ok) {
    const text = await res.text().catch(() => '');
    throw new Error(`Gemini API error (${res.status}): ${text.slice(0, 500)}`);
  }

  const reader = res.body?.getReader();
  if (!reader) {
    const data = await res.json();
    const usage = geminiUsage(data?.usageMetadata);
    if (usage) onUsage?.(usage);
    return data?.candidates?.[0]?.content?.parts?.[0]?.text || '';
  }

  const decoder = new TextDecoder();
  let fullText = '';
  let buffer = '';
  let usage: UsageInfo | undefined;

  const consume = (line: string) => {
    const trimmed = line.trim();
    if (!trimmed) return;
    // Tolerate both framings: SSE "data: {...}" and a bare JSON object.
    const payload = trimmed.startsWith('data:') ? trimmed.slice(5).trim() : trimmed;
    if (!payload || payload === '[DONE]') return;

    let parsed: {
      candidates?: { content?: { parts?: { text?: string }[] } }[];
      usageMetadata?: Parameters<typeof geminiUsage>[0];
    };
    try {
      parsed = JSON.parse(payload);
    } catch {
      return;
    }

    for (const part of parsed?.candidates?.[0]?.content?.parts ?? []) {
      if (part?.text) {
        fullText += part.text;
        onChunk(part.text);
      }
    }
    // Gemini reports cumulative totals-so-far on each chunk, so the last one
    // seen by the time the stream ends is the final total.
    usage = geminiUsage(parsed?.usageMetadata) ?? usage;
  };

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;

      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split('\n');
      buffer = lines.pop() || '';
      for (const line of lines) consume(line);
    }
    // Flush whatever the stream ended on without a trailing newline.
    consume(buffer);
  } finally {
    reader.releaseLock();
  }

  if (usage) onUsage?.(usage);
  return fullText;
}

interface MistralTranscriptSegment {
  text?: string;
  start?: number;
  end?: number;
  speaker_id?: string | number;
}

export function formatTimestamp(seconds: number): string {
  const total = Math.max(0, Math.round(seconds));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  return [h, m, s].map(n => String(n).padStart(2, '0')).join(':');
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

// A silence gap longer than this restarts a block even if the same speaker
// resumes, so one person's long monologue doesn't collapse into a single
// unbroken paragraph.
const SPEAKER_BLOCK_GAP_SECONDS = 30;

interface TranscriptBlock {
  speakerId: string | number | undefined;
  start: number | undefined;
  texts: string[];
  lastEnd: number | undefined;
}

function formatTranscriptBlock(block: TranscriptBlock, speakerLabel: string | null): string {
  const timestamp = block.start !== undefined ? formatTimestamp(block.start) : undefined;
  const headerParts = [speakerLabel, timestamp].filter((p): p is string => !!p);
  const header = headerParts.length > 0 ? `**${headerParts.join(' · ')}**` : '';
  const body = block.texts.join(' ');
  return header ? `${header}\n\n${body}` : body;
}

export function formatMistralTranscript(data: { text?: string; segments?: MistralTranscriptSegment[] }): string {
  const segments = data.segments;
  if (!segments || segments.length === 0) {
    return data.text || '';
  }

  const speakerOrder: Array<string | number> = [];
  const blocks: string[] = [];
  let current: TranscriptBlock | null = null;

  const flush = () => {
    if (!current || current.texts.length === 0) return;
    let speakerLabel: string | null = null;
    if (current.speakerId !== undefined) {
      let idx = speakerOrder.indexOf(current.speakerId);
      if (idx === -1) {
        speakerOrder.push(current.speakerId);
        idx = speakerOrder.length - 1;
      }
      speakerLabel = `Speaker ${idx + 1}`;
    }
    blocks.push(formatTranscriptBlock(current, speakerLabel));
  };

  for (const seg of segments) {
    const text = seg.text?.trim();
    if (!text) continue;

    const speakerId = seg.speaker_id ?? undefined;
    const gap = current?.lastEnd !== undefined && seg.start !== undefined
      ? seg.start - current.lastEnd
      : 0;
    const sameSpeaker = current !== null && current.speakerId === speakerId;
    const withinGap = gap <= SPEAKER_BLOCK_GAP_SECONDS;

    if (current && sameSpeaker && withinGap) {
      current.texts.push(text);
      current.lastEnd = seg.end ?? current.lastEnd;
    } else {
      flush();
      current = { speakerId, start: seg.start, texts: [text], lastEnd: seg.end };
    }
  }
  flush();

  return blocks.join('\n\n') || data.text || '';
}

// Mistral's chat completions endpoint doesn't accept audio for OCR-style
// prompting like OpenAI/Gemini do — Voxtral audio input is only served via
// this dedicated transcription endpoint, which returns structured segments
// (with real speaker diarization and timestamps, not a prompted estimate)
// rather than streamed text, so the response is reassembled into markdown
// here instead of via AUDIO_TRANSCRIPTION_SYSTEM_PROMPT.
async function convertAudioWithMistral(
  apiKey: string,
  baseUrl: string,
  model: string,
  audioBase64: string,
  mimeType: string,
  onChunk: (text: string) => void,
  signal: AbortSignal,
): Promise<string> {
  const url = `${baseUrl.replace(/\/+$/, '')}/audio/transcriptions`;

  const form = audioFormData(audioBase64, mimeType, model);
  form.append('diarize', 'true');
  form.append('timestamp_granularities', 'segment');

  const res = await fetchOrThrow(url, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${apiKey}`,
    },
    body: form,
    signal,
  }, 'Mistral transcription API');

  if (!res.ok) {
    const text = await res.text().catch(() => '');
    throw new Error(`Mistral transcription API error (${res.status}): ${text.slice(0, 500)}`);
  }

  const data = await res.json();
  const fullText = formatMistralTranscript(data);

  onChunk(fullText);
  return fullText;
}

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
): Promise<{ text: string; usage?: UsageInfo }> {
  const url = `${baseUrl.replace(/\/+$/, '')}/audio/transcriptions`;

  const res = await fetchOrThrow(url, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${apiKey}`,
      'X-Title': 'Media Markdown Converter',
    },
    body: JSON.stringify({
      model,
      input_audio: { data: audioBase64, format: audioFormat },
    }),
    signal,
  }, 'OpenRouter transcription API');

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
const OPENROUTER_TRANSCRIPTION_CHUNK_SECONDS = 300;

// Whisper-style transcripts don't carry chunk-boundary punctuation, so
// stitching consecutive chunks needs a separating space — computed once and
// used for both the accumulated return value and the onChunk delta so the
// live-streamed preview matches the final text exactly instead of gluing
// chunk boundaries together with no space.
export function chunkTextDelta(fullTextSoFar: string, chunkText: string): string {
  return fullTextSoFar && chunkText ? ` ${chunkText}` : chunkText;
}

// ffmpeg-split transcription loop shared by the OpenRouter endpoint path and
// the OpenAI-compatible context-overflow retry below. `split` runs the actual
// ffmpeg segmenting over IPC; `postChunk` sends one mp3 chunk and returns its
// raw transcript. Deltas go through chunkTextDelta so the live-streamed
// preview matches the returned text exactly, and the fully assembled text is
// paragraph-formatted once at the end (not per chunk) so a paragraph break
// never ends up sitting awkwardly at a boundary that split mid-sentence.
async function transcribeFfmpegChunks(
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
      const { text: chunkText, usage: chunkUsage } = await postChunk(chunkBase64);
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

async function convertAudioWithOpenRouterTranscription(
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
): Promise<string> {
  // Splitting is done by ffmpeg over IPC in Electron's main process — it
  // streams the file rather than loading it whole, so this stays cheap
  // regardless of the recording's length or format (mp3/m4a/wav/ogg/etc all
  // go through the same path). Only available in the desktop app, not the
  // standalone Node CLI, which keeps the old single-request behavior there
  // (fine for short files; long ones still hit the 60s timeout above, same
  // as before this fix).
  if (typeof window === 'undefined' || typeof window.electronAPI === 'undefined') {
    const { text, usage } = await postOpenRouterTranscription(apiKey, baseUrl, model, audioBase64, audioFormat, signal);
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
    (chunkBase64) => postOpenRouterTranscription(apiKey, baseUrl, model, chunkBase64, 'mp3', signal),
    onChunk,
    signal,
    onProgress,
    onUsage,
  );
}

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
): Promise<string> {
  const url = 'https://api.openai.com/v1/audio/transcriptions';

  const form = audioFormData(audioBase64, mimeType, model);

  const res = await fetchOrThrow(url, {
    method: 'POST',
    headers: { Authorization: `Bearer ${apiKey}` },
    body: form,
    signal,
  }, 'OpenAI transcription API');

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

// Transcription endpoint for an arbitrary OpenAI-compatible base URL, using
// the same "/v1 already present?" logic as fetchOpenAICompatibleModelsRaw's
// modelsPath — those two have to agree, or the model dropdown and the actual
// transcription request would be pointed at different servers.
export function buildTranscriptionUrl(baseUrl: string): string {
  const trimmed = baseUrl.replace(/\/+$/, '');
  return `${trimmed}${trimmed.endsWith('/v1') ? '/audio/transcriptions' : '/v1/audio/transcriptions'}`;
}

// Generic OpenAI-compatible servers (vLLM, whisper.cpp, faster-whisper,
// llama.cpp's server, ...) serve audio through the dedicated
// /audio/transcriptions endpoint and nothing else. This goes straight there
// instead of trying chat completions first the way the openai/openrouter paths
// do: those rely on recognizing a rejection string to fall back, and generic
// servers word that rejection every which way ("not a chat model", "unknown
// task", "404 Not Found", an HTML error page), so the heuristic would just
// misfire. Multipart upload, exactly like OpenAI's own endpoint, so anything
// that speaks that API works with no per-server adapters.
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

// Thrown in place of the generic transcription error when the body is the
// server's "request exceeds the available context size" 400, carrying the
// reported n_ctx so the caller can size a chunked retry around it.
class TranscriptionContextOverflowError extends Error {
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

async function convertAudioWithOpenAICompatible(
  resolved: ResolvedProvider,
  audioBase64: string,
  mimeType: string,
  onChunk: (text: string) => void,
  signal: AbortSignal,
  onUsage?: (usage: UsageInfo) => void,
  onProgress?: (current: number, total: number) => void,
  sourcePath?: string,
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
    const { text, usage } = await requestOpenAICompatibleTranscription(resolved, base64, uploadMime, signal);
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
      (chunkBase64) => requestOpenAICompatibleTranscription(resolved, chunkBase64, 'audio/mpeg', signal),
      onChunk,
      signal,
      onProgress,
      onUsage,
    );
  }
}

// A segment length past any recording length: ffmpeg's segment muxer then
// emits a single chunk covering the whole file.
const TRANSCODE_WHOLE_FILE_SECONDS = 86_400_000;

// One multipart POST to the server's transcription endpoint. Returns the raw
// transcript (the single-shot and chunked callers above each decide their own
// streaming/formatting shape) and normalizes the reported usage.
async function requestOpenAICompatibleTranscription(
  resolved: ResolvedProvider,
  audioBase64: string,
  mimeType: string,
  signal: AbortSignal,
): Promise<{ text: string; usage?: UsageInfo }> {
  const url = buildTranscriptionUrl(resolved.baseUrl);

  const form = audioFormData(audioBase64, mimeType, resolved.model);

  // A keyless local server (the usual case for whisper.cpp / vLLM) has no key
  // to send; an empty "Bearer " header is rejected by some gateways, so omit
  // it outright, same as the models listing does.
  const headers: Record<string, string> = {};
  if (resolved.apiKey) {
    headers.Authorization = `Bearer ${resolved.apiKey}`;
  }

  const res = await fetchOrThrow(url, {
    method: 'POST',
    headers,
    body: form,
    signal,
  }, 'OpenAI-compatible transcription API');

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

  if (resolved.provider === 'gemini') {
    if (!resolved.apiKey) {
      throw new Error('Gemini API key is not configured. Please set your LLM API key in the config panel.');
    }
    return streamGemini(
      resolved.apiKey,
      resolved.model,
      [
        { text: AUDIO_TRANSCRIPTION_SYSTEM_PROMPT },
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
    return convertAudioWithMistral(resolved.apiKey, resolved.baseUrl || 'https://api.mistral.ai/v1', resolved.model, rawBase64, mimeType, onChunk, signal);
  }

  // openai-compatible — dedicated transcription endpoint, no chat attempt
  // (see convertAudioWithOpenAICompatible for why).
  if (resolved.provider === 'openai-compatible') {
    return convertAudioWithOpenAICompatible(resolved, rawBase64, mimeType, onChunk, signal, onUsage, onProgress, sourcePath);
  }

  // openai / openrouter — both use the OpenAI-compatible chat completions API
  const client = createOpenAIClient(resolved);
  const audioFormat = getInputAudioFormat(mimeType);

  try {
    return await streamOpenAIChat(
      client,
      resolved.model,
      AUDIO_TRANSCRIPTION_SYSTEM_PROMPT,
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
      );
    }

    return convertAudioWithOpenAITranscription(resolved.apiKey, resolved.model, rawBase64, mimeType, onChunk, signal, onUsage);
  }
}

async function convertWithMistralOcr(
  apiKey: string,
  baseUrl: string,
  model: string,
  imageBase64: string,
  onChunk: (text: string) => void,
  signal: AbortSignal,
): Promise<string> {
  const url = `${baseUrl.replace(/\/+$/, '')}/ocr`;

  const res = await fetchOrThrow(url, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${apiKey}`,
    },
    body: JSON.stringify({
      model,
      document: { type: 'image_url', image_url: imageBase64 },
    }),
    signal,
  }, 'Mistral OCR API');

  if (!res.ok) {
    const text = await res.text().catch(() => '');
    throw new Error(`Mistral OCR API error (${res.status}): ${text.slice(0, 500)}`);
  }

  const data = await res.json();
  const fullText = (data.pages as { markdown: string }[] | undefined)
    ?.map(p => p.markdown)
    .join('\n\n---\n\n') || '';

  onChunk(fullText);
  return fullText;
}

// Raw model list from an OpenAI-compatible /models endpoint, kept
// unnarrowed so callers can inspect provider-specific fields (e.g.
// OpenRouter's architecture.input_modalities/output_modalities) beyond just
// the id that fetchAvailableModels narrows down to.
async function fetchOpenAICompatibleModelsRaw(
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
    case 'anthropic': {
      // The models endpoint is /v1/models (not /v1/messages/models), and it
      // returns { data: [{ id, display_name, ... }] } — models are keyed by
      // `id`, which is what the Messages API wants back as `model`. `limit`
      // defaults to 20, so ask for the full list in one request.
      //
      // This runs in the renderer, so the request is cross-origin: Anthropic
      // rejects browser-originated calls unless they opt in with the same
      // header the SDK sets under dangerouslyAllowBrowser.
      const res = await fetchOrThrow('https://api.anthropic.com/v1/models?limit=1000', {
        headers: {
          'x-api-key': apiKey,
          'anthropic-version': '2023-06-01',
          'anthropic-dangerous-direct-browser-access': 'true',
          'Content-Type': 'application/json',
        },
      }, 'Anthropic models API');
      if (!res.ok) {
        const text = await res.text().catch(() => '');
        throw new Error(`Failed to fetch models from Anthropic (${res.status}): ${text.slice(0, 500)}`);
      }
      const data = await res.json();
      return (data.data as { id: string }[] | undefined)?.map(m => m.id) || [];
    }
    case 'gemini': {
      const res = await fetchOrThrow(
        'https://generativelanguage.googleapis.com/v1beta/models?pageSize=1000',
        { headers: { 'x-goog-api-key': apiKey, 'Content-Type': 'application/json' } },
        'Gemini models API',
      );
      if (!res.ok) {
        const text = await res.text().catch(() => '');
        throw new Error(`Failed to fetch models from Gemini (${res.status}): ${text.slice(0, 500)}`);
      }
      const data = await res.json();
      return (data.models as { name: string; supportedGenerationMethods: string[] }[] | undefined)
        ?.filter(m =>
          m.name.startsWith('models/') &&
          m.supportedGenerationMethods?.includes('generateContent')
        )
        .map(m => m.name.replace('models/', '')) || [];
    }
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
    // OpenRouter's dedicated transcription models (openai/whisper-1,
    // openai/gpt-transcribe, mistralai/voxtral-mini-transcribe, etc.) are
    // filtered out of the default /models listing entirely — they only show
    // up when the request asks for them via ?output_modalities=transcription
    // (same filter as https://openrouter.ai/models?output_modalities=transcription).
    // General audio-input chat models (gpt-audio, voxtral-small, Gemini) stay
    // in the default listing and aren't what this dropdown is for.
    case 'openrouter': {
      const models = await fetchOpenAICompatibleModelsRaw(provider, apiKey, baseUrl, 'output_modalities=transcription');
      return models.map((m) => m.id as string);
    }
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
    case 'openrouter': {
      const models = await fetchOpenAICompatibleModelsRaw(provider, apiKey, baseUrl);
      return models
        .filter((m) => {
          const architecture = m.architecture as { input_modalities?: string[] } | undefined;
          return !!architecture?.input_modalities?.includes('image');
        })
        .map((m) => m.id as string);
    }
    default:
      return [];
  }
}
