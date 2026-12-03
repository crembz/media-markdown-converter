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

export interface PricePerMTok {
  /** USD per 1M prompt/input tokens */
  input: number;
  /** USD per 1M completion/output tokens */
  output: number;
}

// Rough list prices in USD per 1M tokens, keyed by model-family PREFIX —
// model ids start with their family (e.g. "gpt-4o-2024-08-06" starts with
// "gpt-4o"). These are convenience estimates for the StatusBar cost line,
// not billing: they ignore caching, batch discounts, long-context tiers and
// OpenRouter's small fee, and they go stale as providers reprice. Add or fix
// an entry rather than hand-editing the estimate elsewhere.
export const PRICES_USD_PER_MTOK: Record<string, PricePerMTok> = {
  // OpenAI
  'gpt-5-nano': { input: 0.05, output: 0.4 },
  'gpt-5-mini': { input: 0.25, output: 2 },
  'gpt-5': { input: 1.25, output: 10 },
  'gpt-4.1-nano': { input: 0.1, output: 0.4 },
  'gpt-4.1-mini': { input: 0.4, output: 1.6 },
  'gpt-4.1': { input: 2, output: 8 },
  'gpt-4o-transcribe': { input: 0.6, output: 10 },
  'gpt-4o-mini-transcribe': { input: 0.6, output: 10 },
  'gpt-4o-mini': { input: 0.15, output: 0.6 },
  'gpt-4o': { input: 2.5, output: 10 },
  'gpt-4-turbo': { input: 10, output: 30 },
  'gpt-4': { input: 30, output: 60 },
  'o1-pro': { input: 150, output: 600 },
  'o1-mini': { input: 1.1, output: 4.4 },
  'o1': { input: 15, output: 60 },
  'o3-pro': { input: 20, output: 80 },
  'o3-mini': { input: 1.1, output: 4.4 },
  'o3': { input: 10, output: 40 },
  'o4-mini': { input: 1.1, output: 4.4 },
  // Anthropic (ids like "claude-sonnet-4-5-20250929" / "claude-3-5-sonnet-20241022")
  'claude-opus-4-1': { input: 15, output: 75 },
  'claude-opus-4': { input: 15, output: 75 },
  'claude-sonnet-4-5': { input: 3, output: 15 },
  'claude-sonnet-4': { input: 3, output: 15 },
  'claude-haiku-4-5': { input: 1, output: 5 },
  'claude-3-7-sonnet': { input: 3, output: 15 },
  'claude-3-5-sonnet': { input: 3, output: 15 },
  'claude-3-5-haiku': { input: 0.8, output: 4 },
  'claude-3-opus': { input: 15, output: 75 },
  'claude-3-sonnet': { input: 3, output: 15 },
  'claude-3-haiku': { input: 0.25, output: 1.25 },
  // Google Gemini
  'gemini-2.5-pro': { input: 1.25, output: 10 },
  'gemini-2.5-flash-lite': { input: 0.1, output: 0.4 },
  'gemini-2.5-flash': { input: 0.3, output: 2.5 },
  'gemini-2.0-flash-lite': { input: 0.075, output: 0.3 },
  'gemini-2.0-flash': { input: 0.1, output: 0.4 },
  'gemini-1.5-pro': { input: 1.25, output: 5 },
  'gemini-1.5-flash': { input: 0.075, output: 0.3 },
  // Mistral
  'mistral-large': { input: 2, output: 6 },
  'mistral-medium': { input: 2.5, output: 2 },
  'mistral-small': { input: 0.1, output: 0.3 },
  'open-mistral': { input: 0.1, output: 0.3 },
  'pixtral-large': { input: 2, output: 6 },
  'pixtral': { input: 0.15, output: 0.15 },
  'voxtral-mini': { input: 0.023, output: 10 },
};

// Longest matching family prefix wins, so the more specific mini/nano/
// dated-suffix entries above ("gpt-4o-mini" over "gpt-4o", "o3-mini" over
// "o3") are what actually get used. OpenRouter ids are vendor-namespaced
// ("openai/gpt-4o") — the leading "vendor/" is stripped before matching so
// the same families price there too (openrouter.ai adds a small fee on top;
// the estimate deliberately ignores it). Dots and dashes are folded on BOTH
// sides, because OpenRouter spells the Anthropic families with a dot
// ("anthropic/claude-3.5-haiku-20241025") where the API itself uses dashes.
// Exported for tests: a wrong row is fine, a row the matcher can never reach
// is dead weight.
function normalizeModelId(id: string): string {
  const lower = id.toLowerCase();
  const bare = lower.includes('/') ? lower.slice(lower.lastIndexOf('/') + 1) : lower;
  return bare.replace(/[./]+/g, '-');
}

export function findPrice(model: string): PricePerMTok | null {
  const needle = normalizeModelId(model);
  let best: PricePerMTok | null = null;
  let bestLen = 0;
  for (const [prefix, price] of Object.entries(PRICES_USD_PER_MTOK)) {
    const key = normalizeModelId(prefix);
    if (key.length > bestLen && needle.startsWith(key)) {
      best = price;
      bestLen = key.length;
    }
  }
  return best;
}

// Converts accumulated token counts into an approximate USD cost for the
// model that produced them. Returns null when the model matches no known
// family (a local GGUF, a brand-new release) so callers can omit the cost
// line rather than show a fabricated zero. OpenRouter's endpoint-reported
// actual `cost` stays authoritative — callers should prefer usage.cost and
// fall back to this estimate.
export function estimateCost(usage: UsageInfo, model: string): { usd: number } | null {
  const price = findPrice(model);
  if (!price) return null;
  const usd = ((usage.inputTokens ?? 0) * price.input + (usage.outputTokens ?? 0) * price.output) / 1_000_000;
  return { usd };
}
