import type { AppConfig, LLMProvider } from '../types';

// Per-provider defaults, shared by the Electron app and the CLI. This lives in
// its own module rather than in services/config.ts because that file uses
// `import.meta.env`, which doesn't compile under the CLI's CommonJS target —
// the CLI previously carried a hand-maintained copy of this table instead.

// Providers that expose an audio-transcription path. openai-compatible is
// here because any OpenAI-style server can serve /audio/transcriptions (LM
// Studio, llama.cpp server, etc.); the user points audioBaseUrl at it. lmstudio
// and ollama stay out — their own client paths don't call the audio endpoint,
// so configure them as openai-compatible for audio instead. anthropic has no
// transcription API at all.
export const AUDIO_CAPABLE_PROVIDERS: LLMProvider[] = [
  'openai',
  'openai-compatible',
  'gemini',
  'mistral',
  'openrouter',
];

const AUDIO_CAPABLE_PROVIDER_SET = new Set<string>(AUDIO_CAPABLE_PROVIDERS);

export function supportsAudio(provider: string): boolean {
  return AUDIO_CAPABLE_PROVIDER_SET.has(provider);
}

export const PROVIDER_DEFAULTS: Record<string, Omit<AppConfig, 'apiKey'>> = {
  openai: {
    provider: 'openai',
    model: 'gpt-4o',
    audioModel: 'gpt-4o-audio-preview',
    baseUrl: 'https://api.openai.com',
    useApiKey: true,
    availableModels: [],
  },
  anthropic: {
    provider: 'anthropic',
    model: 'claude-opus-5',
    baseUrl: 'https://api.anthropic.com',
    useApiKey: true,
    availableModels: [],
  },
  'openai-compatible': {
    provider: 'openai-compatible',
    model: '',
    baseUrl: '',
    useApiKey: true,
    availableModels: [],
  },
  lmstudio: {
    provider: 'lmstudio',
    model: '',
    baseUrl: 'http://localhost:1234/v1',
    useApiKey: false,
    availableModels: [],
  },
  gemini: {
    provider: 'gemini',
    model: 'gemini-2.5-flash',
    audioModel: 'gemini-2.5-flash',
    baseUrl: 'https://generativelanguage.googleapis.com',
    useApiKey: true,
    availableModels: [],
  },
  ollama: {
    provider: 'ollama',
    model: '',
    baseUrl: 'http://localhost:11434',
    useApiKey: false,
    availableModels: [],
  },
  mistral: {
    provider: 'mistral',
    model: 'pixtral-large-latest',
    audioModel: 'voxtral-mini-latest',
    baseUrl: 'https://api.mistral.ai/v1',
    useApiKey: true,
    availableModels: [],
  },
  openrouter: {
    provider: 'openrouter',
    model: '',
    baseUrl: 'https://openrouter.ai/api/v1',
    useApiKey: true,
    availableModels: [],
  },
};

// Providers whose API can absorb several files of a batch in flight. Local
// servers are deliberately absent: one model sits resident in VRAM, so a
// second concurrent request just queues behind the first (or offloads/OOMs)
// while a hosted endpoint handles three comfortably.
const HOSTED_PROVIDERS = new Set<string>([
  'openai',
  'anthropic',
  'gemini',
  'mistral',
  'openrouter',
]);

/** How many batch files may convert at once against a hosted API. */
const HOSTED_CONCURRENCY = 3;

/**
 * How many files of a batch may convert concurrently against this provider:
 * 3 for hosted APIs, 1 for the single-GPU self-hosted servers (lmstudio,
 * ollama, openai-compatible) so those batches stay strictly serial. Callers
 * that mix pipelines (a batch with audio jobs on a different provider) take
 * the min across the providers involved — see handleConvert in App.tsx.
 *
 * A deliberate constant, not a setting: no Settings UI yet (PLAN P1,
 * decision point #1 — prove the pool + tests first, add the knob later).
 * Keep every provider in PROVIDER_DEFAULTS deliberately classified;
 * providerDefaults.test.ts asserts the table is fully covered.
 */
export function concurrencyFor(provider: LLMProvider): number {
  return HOSTED_PROVIDERS.has(provider) ? HOSTED_CONCURRENCY : 1;
}

export function getDefaultConfig(provider: string): AppConfig {
  const defaults = PROVIDER_DEFAULTS[provider];
  if (!defaults) {
    return {
      provider: 'openai-compatible',
      model: '',
      apiKey: '',
      baseUrl: '',
      useApiKey: true,
      availableModels: [],
    };
  }
  return { ...defaults, apiKey: '', outputFolder: '' };
}

/**
 * The concrete provider settings one pipeline (vision or audio) should use.
 * Everything a caller needs to pick a client, a model, and credentials —
 * already inherited, so no call site re-implements the fallback rules.
 */
export interface ResolvedProvider {
  provider: LLMProvider;
  model: string;
  apiKey: string;
  baseUrl: string;
  useApiKey: boolean;
}

/**
 * Vision/document settings are a straight passthrough — the audio overrides on
 * AppConfig never touch them. Exists so callers go through the same "resolve"
 * vocabulary as the audio side instead of hand-picking fields.
 */
export function resolveVisionSettings(config: AppConfig): ResolvedProvider {
  return {
    provider: config.provider,
    model: config.model,
    apiKey: config.apiKey,
    baseUrl: config.baseUrl,
    useApiKey: config.useApiKey,
  };
}

/**
 * The single home of the audio-vs-vision inheritance rules. Before the audio
 * provider could differ from the vision one, callers used config.audioModel ||
 * config.model and nothing else; these helpers keep llm.ts, ConfigPanel,
 * App.tsx, and the CLI from each re-deriving (and drifting on) that logic.
 */
export function resolveAudioSettings(config: AppConfig): ResolvedProvider {
  const provider = config.audioProvider ?? config.provider;

  // Model fallback depends on whether audio is on its own server:
  // - audioProvider set: the vision model id almost certainly does not exist
  //   there, so an unset audioModel resolves to '' — never to config.model.
  // - audioProvider unset: audio runs on the same provider as vision, so
  //   fall back to config.model (pre-split behavior).
  const model = config.audioProvider !== undefined
    ? config.audioModel ?? ''
    : config.audioModel || config.model;

  // Empty string means "inherit" for credentials: ConfigPanel omits blank
  // audio fields when saving, so an explicitly-empty audio key/URL never
  // reaches disk and `||` can't be confused with a deliberate override.
  const apiKey = config.audioApiKey || config.apiKey;
  const baseUrl = config.audioBaseUrl || config.baseUrl;

  // `??`, not `||`: a user on a keyless audio server (LM Studio) must be able
  // to set audioUseApiKey: false while the vision provider still requires one.
  const useApiKey = config.audioUseApiKey ?? config.useApiKey;

  return { provider, model, apiKey, baseUrl, useApiKey };
}
