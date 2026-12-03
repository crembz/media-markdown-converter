import type Anthropic from '@anthropic-ai/sdk';
import { OCR_SYSTEM_PROMPT, withCustomInstructions } from '../../utils/prompt';
import { fetchOrThrow, runZeroDeltaRetry } from './shared/fetch';
import { extractBase64, extractMediaType } from './shared/audio';
import type { UsageInfo } from './shared/usage';

export async function convertWithAnthropic(
  client: Anthropic,
  model: string,
  imageBase64: string,
  onChunk: (text: string) => void,
  signal: AbortSignal,
  onUsage?: (usage: UsageInfo) => void,
  /** Settings customInstructions — appended to the OCR system prompt, or
   *  left untouched when blank/absent (see withCustomInstructions). */
  customInstructions?: string,
): Promise<string> {
  const mediaType = extractMediaType(imageBase64);
  const base64Data = extractBase64(imageBase64);

  return runZeroDeltaRetry(onChunk, signal, async (emit) => {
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
        system: withCustomInstructions(OCR_SYSTEM_PROMPT, customInstructions),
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
          emit(text);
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
  });
}

export async function fetchAnthropicModels(apiKey: string): Promise<string[]> {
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
