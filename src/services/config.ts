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
        // Settings-only contract fields (see the doc comments in src/types.ts):
        // there is no VITE_* env var for any of them, so — unlike outputFolder
        // above, which has an env-free but string-typed default — they are
        // handed back exactly as stored and the env branch omits them entirely.
        // Absent stays undefined rather than ''/'fixed'/false: readers treat
        // undefined as "today's behavior", and blanking here would turn
        // "unset" into an explicit value the Settings UI could not clear.
        customInstructions: fileConfig.customInstructions,
        audioCustomInstructions: fileConfig.audioCustomInstructions,
        outputMode: fileConfig.outputMode,
        frontmatter: fileConfig.frontmatter,
        // Lane G found this one missing: Settings stores watchFolder, the
        // IPC round-trip preserves it, but the whitelist here dropped it —
        // the field evaporated on every load and the watch trigger could
        // never see it. Same absent-stays-undefined rule as the block above.
        watchFolder: fileConfig.watchFolder,
        // D7 appearance choice — Settings-only, no VITE_* var, so it rides
        // the same absent-stays-undefined passthrough (absent = 'system').
        appearance: fileConfig.appearance,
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
        // Transient main → renderer decrypt-failure signal (see the doc
        // comment in src/types.ts): passed through untouched so ConfigPanel
        // can name the fields to re-enter while the rest of this config
        // survives intact. Undefined stays undefined; the env branch never
        // decrypts anything, so there the field simply never appears. Never
        // persisted — save-config strips it server-side, and the ConfigPanel
        // save payload is freshly assembled and never carries it.
        credentialsDecryptFailed: fileConfig.credentialsDecryptFailed,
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
