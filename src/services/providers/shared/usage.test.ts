import { describe, expect, it } from 'vitest';
import { PRICES_USD_PER_MTOK, estimateCost, findPrice } from './usage';

// estimateCost is the StatusBar's convenience figure: it must be arithmetic-
// exact against the table (so a wrong list price is a one-line fix, never a
// silently scaled number) and must return NULL — never 0 — for a model the
// table doesn't know, so the UI omits the line instead of claiming a local
// GGUF run was free. Endpoint-reported usage.cost (OpenRouter) stays
// authoritative at the call site.
describe('estimateCost', () => {
  const usd = (inputTokens: number, outputTokens: number, model: string) =>
    estimateCost({ inputTokens, outputTokens }, model)?.usd;

  it('scales each side by its own per-1M price', () => {
    // gpt-4o-mini: $0.15 in / $0.60 out per 1M.
    expect(usd(1_000_000, 1_000_000, 'gpt-4o-mini')).toBeCloseTo(0.15 + 0.6, 10);
    expect(usd(1_000, 2_000, 'gpt-4o-mini')).toBeCloseTo(0.00015 + 0.0012, 10);
  });

  it('prefers the LONGEST matching family prefix, not the first listed one', () => {
    // Both "gpt-4o" and "gpt-4o-mini" match; the mini row must win.
    expect(usd(1_000_000, 0, 'gpt-4o-mini-2024-07-18')).toBeCloseTo(0.15, 10);
    expect(usd(1_000_000, 0, 'gpt-4o')).toBeCloseTo(2.5, 10);
    expect(usd(1_000_000, 0, 'o3-mini')).toBeCloseTo(1.1, 10);
    expect(usd(1_000_000, 0, 'o3')).toBeCloseTo(10, 10);
    expect(usd(1_000_000, 0, 'gpt-5-nano')).toBeCloseTo(0.05, 10);
  });

  it('matches dated Anthropic ids by their family prefix', () => {
    expect(usd(1_000_000, 1_000_000, 'claude-sonnet-4-5-20250929')).toBeCloseTo(3 + 15, 10);
    expect(usd(1_000_000, 1_000_000, 'claude-3-5-haiku-20241025')).toBeCloseTo(0.8 + 4, 10);
  });

  it('matches case-insensitively', () => {
    expect(usd(1_000_000, 0, 'GPT-4O-Mini')).toBeCloseTo(0.15, 10);
  });

  it('prices OpenRouter vendor-namespaced ids by stripping the leading vendor', () => {
    expect(usd(1_000_000, 0, 'openai/gpt-4o')).toBeCloseTo(2.5, 10);
    expect(usd(1_000_000, 0, 'google/gemini-2.0-flash-001')).toBeCloseTo(0.1, 10);
    // OpenRouter spells Anthropic families with a dot ("claude-3.5-haiku")
    // where the API uses dashes — both must price the same row.
    expect(usd(1_000_000, 0, 'anthropic/claude-3.5-haiku-20241025')).toBeCloseTo(0.8, 10);
  });

  it('returns null for an unknown model rather than a fabricated zero', () => {
    expect(estimateCost({ inputTokens: 5_000, outputTokens: 900 }, 'ggml-large-v3')).toBeNull();
    expect(estimateCost({ inputTokens: 1 }, 'llama-3.3-70b-instruct')).toBeNull();
    expect(estimateCost({ inputTokens: 1 }, 'mistral-nemo-instruct')).toBeNull();
    expect(estimateCost({}, '')).toBeNull();
  });

  it('treats a missing token count as zero tokens on that side', () => {
    expect(estimateCost({ inputTokens: 1_000_000 }, 'gpt-4o')?.usd).toBeCloseTo(2.5, 10);
    expect(estimateCost({ outputTokens: 1_000_000 }, 'gpt-4o')?.usd).toBeCloseTo(10, 10);
    expect(estimateCost({}, 'gpt-4o')).toEqual({ usd: 0 });
  });

  it('ignores usage.cost — the estimate is table-driven, not echoed', () => {
    expect(estimateCost({ inputTokens: 1_000_000, cost: 99 }, 'gpt-4o')?.usd).toBeCloseTo(2.5, 10);
  });

  it('returns the same object shape callers branch on (null OR { usd })', () => {
    const known = estimateCost({ inputTokens: 10 }, 'gpt-4o');
    expect(known).not.toBeNull();
    expect(Object.keys(known!)).toEqual(['usd']);
  });
});

// The table itself is the product's pricing knowledge: catch a typo (a
// negative, a zero, an inverted pair) before it reaches the UI.
describe('PRICES_USD_PER_MTOK', () => {
  it('is keyed by lowercase family prefix and priced positively on both sides', () => {
    const keys = Object.keys(PRICES_USD_PER_MTOK);
    expect(keys.length).toBeGreaterThan(20);
    for (const [key, price] of Object.entries(PRICES_USD_PER_MTOK)) {
      expect(key).toBe(key.toLowerCase());
      expect(key.startsWith('/')).toBe(false);
      expect(price.input).toBeGreaterThan(0);
      expect(price.output).toBeGreaterThan(0);
    }
  });

  it('never has one row shadowed by an identical-length prefix (longest-prefix matching is total)', () => {
    const keys = Object.keys(PRICES_USD_PER_MTOK);
    expect(new Set(keys).size).toBe(keys.length);
  });

  it('resolves every row to itself through the matcher', () => {
    for (const key of Object.keys(PRICES_USD_PER_MTOK)) {
      expect(findPrice(key)).toEqual(PRICES_USD_PER_MTOK[key]);
    }
  });
});
