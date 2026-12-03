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
