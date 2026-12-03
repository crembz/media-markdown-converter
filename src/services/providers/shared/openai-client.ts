import OpenAI from 'openai';
import type { ResolvedProvider } from '../../providerDefaults';

// Shared by the image and audio paths. Takes an already-resolved provider
// rather than AppConfig: audio may live on a different server than vision, and
// only these three fields decide how the client is built. Plain 'openai'
// deliberately never gets baseURL overridden: config.baseUrl for openai
// defaults to "https://api.openai.com" (no /v1), which is a display value only
// — overriding with it breaks every request, since the SDK's own default
// ("https://api.openai.com/v1") is what's actually correct.
export function createOpenAIClient(resolved: ResolvedProvider): OpenAI {
  const opts: ConstructorParameters<typeof OpenAI>[0] = {
    apiKey: resolved.apiKey || 'not-needed',
    dangerouslyAllowBrowser: true,
    // Deliberate budget (was the unconfigured SDK default): the SDK retries
    // pre-stream 429/5xx/connection errors itself, honoring retry-after /
    // retry-after-ms, so 1 + 2 = 3 HTTP attempts per logical request. The
    // runZeroDeltaRetry wrapper on streamOpenAIChat is the only extra layer
    // on top and only fires when the SDK's own budget produced zero deltas.
    maxRetries: 2,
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
