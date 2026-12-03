import type { AppConfig, LLMProvider } from '../types';
import { getDefaultConfig } from './providerDefaults';

// Re-exported so the many `from './services/config'` imports keep working;
// the definition itself lives in src/types.ts, shared with the main and
// preload processes.
export type { AppConfig, LLMProvider };
// Provider defaults live in ./providerDefaults so the CLI can share them
// (this module uses import.meta.env, which the CLI's CommonJS build rejects).
export { getDefaultConfig };

export async function loadConfig(): Promise<AppConfig | null> {
  const envProvider = import.meta.env.VITE_LLM_PROVIDER;
  const envModel = import.meta.env.VITE_LLM_MODEL;
  const envApiKey = import.meta.env.VITE_LLM_API_KEY;
  const envBaseUrl = import.meta.env.VITE_LLM_BASE_URL;

  // Audio env vars are independent overrides: they can be set without the
  // main VITE_LLM_* block (e.g. transcribe-only setups pointing at a local
  // whisper server). Caveat: with no saved config.json *and* no main env
  // block, we fall through to the provider defaults below and the audio env
  // vars are not consulted — env-only setups must define the main block.
  const envAudioProvider = import.meta.env.VITE_AUDIO_PROVIDER;
  const envAudioModel = import.meta.env.VITE_AUDIO_MODEL;
  const envAudioApiKey = import.meta.env.VITE_AUDIO_API_KEY;
  const envAudioBaseUrl = import.meta.env.VITE_AUDIO_BASE_URL;

  const hasEnvConfig = envProvider && envModel && envApiKey;

  if (hasEnvConfig) {
    return {
      provider: envProvider as AppConfig['provider'],
      model: envModel,
      apiKey: envApiKey,
      baseUrl: envBaseUrl || '',
      useApiKey: true,
      availableModels: [],
      outputFolder: '',
      // Each audio var falls back to its VITE_LLM_* twin, which mirrors what
      // resolveAudioSettings does at read time. audioUseApiKey is deliberately
      // left undefined here: `true` above is what the resolver inherits.
      audioProvider: (envAudioProvider || envProvider) as AppConfig['provider'],
      audioModel: envAudioModel || envModel,
      audioApiKey: envAudioApiKey || envApiKey,
      audioBaseUrl: envAudioBaseUrl || envBaseUrl || '',
    };
  }

  try {
    if (typeof window === 'undefined' || typeof window.electronAPI === 'undefined') return null;
    const fileConfig = await window.electronAPI.loadConfig();

    if (fileConfig && fileConfig.provider) {
      const defaults = getDefaultConfig(fileConfig.provider);

      return {
        provider: fileConfig.provider as AppConfig['provider'],
        model: fileConfig.model || defaults.model,
        // defaults.audioModel belongs to the MAIN provider — a vision
        // provider's audio default is meaningless on a different audio server,
        // so it only applies when no audio provider override exists; the
        // resolver then yields an unset audio model instead of a foreign one.
        audioModel: envAudioModel || fileConfig.audioModel || ((envAudioProvider || fileConfig.audioProvider) ? undefined : defaults.audioModel),
        apiKey: fileConfig.apiKey || envApiKey || '',
        apiKeys: fileConfig.apiKeys || {},
        baseUrl: fileConfig.baseUrl || defaults.baseUrl || envBaseUrl || '',
        baseUrls: fileConfig.baseUrls || {},
        useApiKey: fileConfig.useApiKey ?? defaults.useApiKey,
        availableModels: fileConfig.availableModels || [],
        audioModels: fileConfig.audioModels || [],
        modelsByProvider: fileConfig.modelsByProvider || {},
        audioModelsByProvider: fileConfig.audioModelsByProvider || {},
        outputFolder: fileConfig.outputFolder || '',
        // Audio env vars are merged into the file branch (see the caveat
        // above). Unlike apiKey above, the audio env var wins over the file —
        // env is the documented override, and there is no stored encryption
        // step to route around here.
        audioProvider: (envAudioProvider || fileConfig.audioProvider) as AppConfig['provider'] | undefined,
        audioApiKey: envAudioApiKey || fileConfig.audioApiKey,
        audioBaseUrl: envAudioBaseUrl || fileConfig.audioBaseUrl,
        // Passed through as-is (undefined stays undefined so the resolver
        // inherits useApiKey); audioUseApiKey has no env var and no provider
        // default — it is purely a per-user choice.
        audioUseApiKey: fileConfig.audioUseApiKey,
        audioApiKeys: fileConfig.audioApiKeys || {},
        audioBaseUrls: fileConfig.audioBaseUrls || {},
      };
    }
  } catch {
    // File-based config unavailable
  }

  return getDefaultConfig('openai');
}

export async function saveConfig(config: AppConfig): Promise<void> {
  if (typeof window === 'undefined' || typeof window.electronAPI === 'undefined') return;
  await window.electronAPI.saveConfig(config);
}

export function isConfigured(config: AppConfig | null): boolean {
  if (!config) return false;

  if (!config.useApiKey) {
    return !!(config.provider && config.model);
  }

  return !!(config.provider && config.model && config.apiKey);
}
