// Pure "recall-then-default" arithmetic for the Settings form, extracted from
// ConfigPanel so the asymmetric fallback rules have one home and a vitest
// safety net (PLAN.md C1 step 1). Nothing here touches React, the DOM, or the
// fetch layer — useProviderRecall wires these functions onto per-side state.
//
// The rules encoded below (each one reproduced exactly from the pre-extraction
// ConfigPanel handlers/mount effect):
//
// - The model ALWAYS falls back to the provider's default when nothing was
//   remembered for that provider (`||`, so a remembered '' also falls through).
// - The base URL is asymmetric: the vision side keeps whatever the provider
//   defaults wrote when nothing was remembered (the old syncDefaults-then-
//   `if (baseUrls[next])` ordering), while the audio side falls back to blank,
//   because a blank audio credential means "inherit the document one".
// - API keys recall-or-empty on vision, recall-or-blank(=inherit) on audio —
//   the same computation with different meanings, so one `|| ''` covers both.
// - useApiKey is NEVER recalled: the vision side re-reads the provider default
//   on every provider switch; the audio side has no control for it at all
//   (audioUseApiKey is config/env pass-through), so a provider switch leaves
//   it exactly as it was.
// - Recall maps are keyed by the EFFECTIVE provider. For audio that is
//   `audioProvider ?? provider` — never the '__same__' sentinel (keying by it
//   is the bug class the 78eaeed audio-provider split introduced and fixed).
// - Blank audio fields are OMITTED from the save payload, never saved as '':
//   resolveAudioSettings' ||-inheritance treats '' and absent alike, so a
//   stored '' would snapshot the inheritance into an override and later
//   document-side key/URL edits would stop reaching audio.
import type { AppConfig, LLMProvider } from '../types';
import { getDefaultConfig, supportsAudio } from './providerDefaults';

/** Select value meaning "no separate audio provider — inherit the document one". */
export const AUDIO_SAME = '__same__';

/** The three per-provider recall maps a side owns (keyed by effective provider). */
export interface RecallMaps {
  models: Record<string, string>;
  keys: Record<string, string>;
  urls: Record<string, string>;
}

/** The four live form values a side edits. */
export interface RecallValues<U extends boolean | undefined = boolean | undefined> {
  model: string;
  apiKey: string;
  baseUrl: string;
  /**
   * Vision: always a boolean (provider default or checkbox). Audio: the
   * config/env pass-through value — undefined means "inherit the document
   * one"; recall and provider switches must not touch it.
   */
  useApiKey: U;
}

export type RecallSide = 'vision' | 'audio';

/** What a fresh mount (or a config change) re-seeds a side with. */
export interface RecallSeed<U extends boolean | undefined = boolean | undefined> {
  maps: RecallMaps;
  values: RecallValues<U>;
  list: string[];
}

export interface RecallRules {
  side: RecallSide;
  /** Which provider default fills the model gap. */
  modelField: 'model' | 'audioModel';
  /**
   * 'default': an unremembered URL keeps the provider default (vision —
   * today's syncDefaults-then-recall outcome). 'blank': an unremembered URL
   * falls back to '' = inherit (audio).
   */
  urlFallback: 'default' | 'blank';
  /**
   * 'defaults': re-read getDefaultConfig(provider).useApiKey on every recall
   * (vision). 'keep': leave the live value alone (audio pass-through).
   */
  useApiKeyPolicy: 'defaults' | 'keep';
}

export const VISION_RULES: RecallRules = {
  side: 'vision',
  modelField: 'model',
  urlFallback: 'default',
  useApiKeyPolicy: 'defaults',
};

export const AUDIO_RULES: RecallRules = {
  side: 'audio',
  modelField: 'audioModel',
  urlFallback: 'blank',
  useApiKeyPolicy: 'keep',
};

export const EMPTY_MAPS: RecallMaps = { models: {}, keys: {}, urls: {} };

/** Initial hook values, matching the pre-extraction useState defaults. */
export const VISION_INITIAL: RecallValues<boolean> = {
  model: '',
  apiKey: '',
  baseUrl: '',
  useApiKey: true,
};

export const AUDIO_INITIAL: RecallValues<boolean | undefined> = {
  model: '',
  apiKey: '',
  baseUrl: '',
  useApiKey: undefined,
};

export function sortModels(models: string[]): string[] {
  return [...models].sort((a, b) => a.localeCompare(b, undefined, { sensitivity: 'base' }));
}

/**
 * Collapse the '__same__' sentinel to the provider the audio side actually
 * transcribes against. A non-audio-capable document provider is NOT folded
 * away here — the effective key is whatever resolveAudioSettings would pick;
 * whether audio then works is ConfigPanel's gate (validate deliberately does
 * not error on that combination).
 */
export function effectiveAudioProviderKey(selected: string, docProvider: LLMProvider): LLMProvider {
  return selected === AUDIO_SAME ? docProvider : (selected as LLMProvider);
}

/**
 * The single "what to write when the provider changes" computation: token
 * bump and list/error/manual resets ride alongside it in useProviderRecall
 * so a future field cannot be added on one side only.
 */
export function resolveRecall<U extends boolean | undefined>(
  provider: string,
  maps: RecallMaps,
  rules: RecallRules,
  current: RecallValues<U>,
): RecallValues<U> {
  const defaults = getDefaultConfig(provider);
  return {
    // Always falls back to the provider default ('' when it has none, e.g.
    // an openai-compatible server's audioModel).
    model: maps.models[provider] || defaults[rules.modelField] || '',
    apiKey: maps.keys[provider] || '',
    baseUrl:
      rules.urlFallback === 'default'
        ? // Truthy check, like today's `if (baseUrls[next])`: a remembered
          // '' does NOT override the default the syncDefaults step wrote.
          maps.urls[provider] || defaults.baseUrl
        : maps.urls[provider] || '',
    // Cast is safe because VISION_RULES pairs 'defaults' with U=boolean.
    useApiKey: rules.useApiKeyPolicy === 'defaults' ? (defaults.useApiKey as U) : current.useApiKey,
  };
}

/** Legacy flat-field seeding: fill `map[key]` only when the map lacks it. */
function seedMap(
  map: Record<string, string> | undefined,
  key: string,
  legacyValue: string | undefined,
): Record<string, string> {
  const seeded = { ...(map || {}) };
  if (legacyValue && !seeded[key]) {
    seeded[key] = legacyValue;
  }
  return seeded;
}

/**
 * Seed the vision side from a saved config — the mount effect's config branch
 * verbatim: legacy flat model/keys/urls are seeded into the per-provider maps
 * under config.provider (only where the map lacks an entry), and every field
 * then shows the map value, falling back to the flat field.
 */
export function seedVisionFromConfig(config: AppConfig): RecallSeed<boolean> {
  const models = seedMap(config.modelsByProvider, config.provider, config.model);
  const keys = seedMap(config.apiKeys, config.provider, config.apiKey);
  const urls = seedMap(config.baseUrls, config.provider, config.baseUrl);
  return {
    maps: { models, keys, urls },
    values: {
      model: models[config.provider] ?? config.model,
      apiKey: keys[config.provider] ?? config.apiKey ?? '',
      baseUrl: urls[config.provider] ?? config.baseUrl ?? '',
      useApiKey: config.useApiKey,
    },
    list: sortModels(config.availableModels || []),
  };
}

/**
 * Seed the audio side from a saved config. Maps are keyed by the EFFECTIVE
 * audio provider (`audioProvider ?? provider`), so a pre-split config seeds
 * and recalls under the document provider it actually transcribes with.
 *
 * The key/URL FIELDS show only explicitly saved audio values — the seeded
 * flat document key/URL stays map-only. Pre-filling a field with it would
 * snapshot the inheritance into an override, so a later document key/URL
 * change would no longer reach audio; blank correctly reads as "use the
 * document one". The seeded MODEL, by contrast, does surface in the field —
 * an empty audio model is meaningless on its own server.
 */
export function seedAudioFromConfig(config: AppConfig): RecallSeed<boolean | undefined> {
  const providerKey = effectiveAudioProviderKey(
    config.audioProvider ?? AUDIO_SAME,
    config.provider,
  );
  const legacyModel = config.audioModel || getDefaultConfig(providerKey).audioModel;
  const models = seedMap(config.audioModelsByProvider, providerKey, legacyModel);
  const keys = seedMap(config.audioApiKeys, providerKey, config.apiKey);
  const urls = seedMap(config.audioBaseUrls, providerKey, config.baseUrl);
  return {
    maps: { models, keys, urls },
    values: {
      model: models[providerKey] ?? legacyModel ?? '',
      apiKey: config.audioApiKey ?? (config.audioApiKeys || {})[providerKey] ?? '',
      baseUrl: config.audioBaseUrl ?? (config.audioBaseUrls || {})[providerKey] ?? '',
      useApiKey: config.audioUseApiKey,
    },
    list: sortModels(config.audioModels || []),
  };
}

/**
 * Seed from provider defaults — the mount effect's config===null branch.
 * Vision shows the defaults (today's syncDefaults); audio gets blank
 * credentials (never a default that would read as an override) and only the
 * audio model default.
 */
export function seedVisionDefaults(provider: LLMProvider): RecallSeed<boolean> {
  const defaults = getDefaultConfig(provider);
  return {
    maps: { models: {}, keys: {}, urls: {} },
    values: {
      model: defaults.model,
      apiKey: '',
      baseUrl: defaults.baseUrl,
      useApiKey: defaults.useApiKey,
    },
    list: [],
  };
}

export function seedAudioDefaults(provider: LLMProvider): RecallSeed<boolean | undefined> {
  return {
    maps: { models: {}, keys: {}, urls: {} },
    values: {
      model: getDefaultConfig(provider).audioModel || '',
      apiKey: '',
      baseUrl: '',
      useApiKey: undefined,
    },
    list: [],
  };
}

export type VisionPatch = Pick<
  AppConfig,
  | 'provider'
  | 'model'
  | 'apiKey'
  | 'apiKeys'
  | 'baseUrl'
  | 'baseUrls'
  | 'useApiKey'
  | 'availableModels'
  | 'modelsByProvider'
>;

export type AudioPatch = Pick<
  AppConfig,
  | 'audioModel'
  | 'audioApiKey'
  | 'audioBaseUrl'
  | 'audioUseApiKey'
  | 'audioApiKeys'
  | 'audioBaseUrls'
  | 'audioModels'
  | 'audioModelsByProvider'
>;

/**
 * Vision save shape: raw strings (no trim) and ALWAYS its three maps, with
 * the current field values written under the current provider.
 */
export function visionSavePatch(
  values: RecallValues<boolean>,
  maps: RecallMaps,
  provider: LLMProvider,
  list: string[],
): VisionPatch {
  return {
    provider,
    model: values.model,
    apiKey: values.apiKey,
    apiKeys: { ...maps.keys, [provider]: values.apiKey },
    baseUrl: values.baseUrl,
    baseUrls: { ...maps.urls, [provider]: values.baseUrl },
    useApiKey: values.useApiKey,
    availableModels: list,
    modelsByProvider: { ...maps.models, [provider]: values.model },
  };
}

/**
 * Audio save shape. Every blank audio field is OMITTED (undefined, never '')
 * so resolveAudioSettings' ||-inheritance stays unambiguous — the maps still
 * keep the raw current value under the EFFECTIVE provider (never '__same__')
 * so switching providers still recalls it. `audioModels` is dropped when the
 * effective provider cannot transcribe, and audioUseApiKey passes through
 * untouched (this form never edits it).
 */
export function audioSavePatch(
  values: RecallValues<boolean | undefined>,
  maps: RecallMaps,
  effectiveProvider: LLMProvider,
  list: string[],
): AudioPatch {
  return {
    audioModel: values.model.trim() || undefined,
    audioApiKey: values.apiKey.trim() || undefined,
    audioBaseUrl: values.baseUrl.trim() || undefined,
    // Config file/env only — read here and handed straight back.
    audioUseApiKey: values.useApiKey,
    audioApiKeys: { ...maps.keys, [effectiveProvider]: values.apiKey },
    audioBaseUrls: { ...maps.urls, [effectiveProvider]: values.baseUrl },
    audioModels: supportsAudio(effectiveProvider) ? list : [],
    audioModelsByProvider: { ...maps.models, [effectiveProvider]: values.model },
  };
}
