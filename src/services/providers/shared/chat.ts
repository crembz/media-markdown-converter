import type OpenAI from 'openai';
import { runZeroDeltaRetry } from './fetch';
import { mergeUsage, type UsageInfo } from './usage';

// One streaming chat-completions call. The image and audio paths differ only
// in their system prompt and the shape of the single user content part, so
// they share this rather than keeping two copies of the stream loop.
export async function streamOpenAIChat(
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

  return runZeroDeltaRetry(onChunk, signal, async (emit) => {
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
    // Held until the attempt succeeds: a zero-delta retry must not report a
    // second (partial) total into App's accumulating handleUsage.
    let attemptUsage: UsageInfo | undefined;

    for await (const part of stream) {
      const delta = part.choices[0]?.delta?.content;
      if (delta) {
        fullText += delta;
        emit(delta);
      }
      if (part.usage) {
        attemptUsage = mergeUsage(attemptUsage, {
          inputTokens: part.usage.prompt_tokens,
          outputTokens: part.usage.completion_tokens,
          totalTokens: part.usage.total_tokens,
        });
      }
    }

    if (attemptUsage) onUsage?.(attemptUsage);
    return fullText;
  });
}
