import { fetchOrThrow, fetchWithRetry, runZeroDeltaRetry } from './shared/fetch';
import type { UsageInfo } from './shared/usage';

function geminiUsage(usageMetadata: { promptTokenCount?: number; candidatesTokenCount?: number; totalTokenCount?: number } | undefined): UsageInfo | undefined {
  if (!usageMetadata) return undefined;
  return {
    inputTokens: usageMetadata.promptTokenCount,
    outputTokens: usageMetadata.candidatesTokenCount,
    totalTokens: usageMetadata.totalTokenCount,
  };
}

export interface GeminiPart {
  text?: string;
  inline_data?: { mime_type: string; data: string };
}

// Shared by the image and audio paths, which previously kept two ~80-line
// copies of this stream loop that differed only in their `parts` array.
export async function streamGemini(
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

  // The zero-delta wrapper covers both failure shapes this endpoint has: a
  // dead connect (fetchWithRetry already chewed 429/5xx + Retry-After inside
  // each of the whole-attempt retries) and a stream that dies mid-body,
  // which no transport-layer retry can see.
  return runZeroDeltaRetry(onChunk, signal, async (emit) => {
    const res = await fetchWithRetry(url, {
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
          emit(part.text);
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
  });
}

export async function fetchGeminiModels(apiKey: string): Promise<string[]> {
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
