// Settings form, split into two labelled sections: "Documents (vision)" and
// "Audio (transcription)".
//
// WHY two providers: transcription can run on a different provider (and with
// different credentials) than vision OCR — the common case is one hosted
// vision model for paper notes plus a local Whisper server for recordings.
// Before the split there was one provider with an "Audio Model" field hanging
// off it, so the audio side had no way to point at another server.
//
// The audio provider select opens on the '__same__' sentinel, which means
// "config.audioProvider is absent" — resolveAudioSettings then lets audio
// inherit the document settings wholesale, so configs saved before this split
// loaded, render, and save exactly as they behaved before it existed.
//
// The inheritance rules themselves live in resolveAudioSettings
// (services/providerDefaults) and are never re-implemented here. The one
// exception is the effectiveAudio* values below, which mirror the same rules
// over the *live form values* for the audio model fetch — the resolver reads
// the saved config, which lags whatever the user is mid-way through typing.
//
// Blank audio credential fields mean "inherit", and saving omits them so an
// empty string never reaches disk — that is what makes the resolver's
// ||-inheritance unambiguous (see infra handoff §2).
import React, { useState, useEffect, useCallback, useRef } from 'react';
import { AppConfig, getDefaultConfig } from '../services/config';
import { supportsAudio as providerSupportsAudio } from '../services/providerDefaults';
import { fetchAvailableModels, fetchAudioCapableModels, fetchVisionCapableModels } from '../services/llm';

type ConfigPanelProps = {
  config: AppConfig | null;
  onSave: (config: AppConfig) => void;
  onClose: () => void;
};

const LOCAL_PROVIDERS: AppConfig['provider'][] = ['lmstudio', 'ollama'];

// anthropic, gemini and openai are deliberately not offered here. This is a
// UI restriction only — llm.ts, PROVIDER_DEFAULTS and the CLI still support
// them fully, so `--provider anthropic`, the VITE_LLM_* env vars, and any
// config already saved with one of them keep working. Reach them through
// openai-compatible / openrouter, or add them back to this list.
const REMOTE_PROVIDERS: AppConfig['provider'][] = ['mistral', 'openai-compatible', 'openrouter'];

const PROVIDER_OPTIONS: AppConfig['provider'][] = [
  ...LOCAL_PROVIDERS,
  ...REMOTE_PROVIDERS.filter((p) => !LOCAL_PROVIDERS.includes(p)).sort(),
];

/**
 * Offered providers that can also transcribe audio. Derived from the list
 * above rather than hardcoded, so it can never name a provider the dropdown
 * no longer offers — it doubles as the audio provider select's option list
 * and as the wording of the "switch provider" hint. openai-compatible is in
 * it now that llm.ts routes its audio to /audio/transcriptions.
 */
const AUDIO_CAPABLE_OPTIONS = PROVIDER_OPTIONS.filter(providerSupportsAudio);

/** Select value meaning "no separate audio provider — inherit the document one". */
const AUDIO_SAME = '__same__';

type AudioProviderChoice = AppConfig['provider'] | typeof AUDIO_SAME;

// Imported rather than redeclared: llm.ts rejects audio for anything outside
// this list, so a local copy here could silently disagree with it.

function sortModels(models: string[]): string[] {
  return [...models].sort((a, b) => a.localeCompare(b, undefined, { sensitivity: 'base' }));
}

export default function ConfigPanel({ config, onSave, onClose }: ConfigPanelProps) {
  const [provider, setProvider] = useState<AppConfig['provider']>('openai');
  const [model, setModel] = useState('');
  const [modelsByProvider, setModelsByProvider] = useState<Record<string, string>>({});
  const [apiKey, setApiKey] = useState('');
  const [apiKeys, setApiKeys] = useState<Record<string, string>>({});
  const [baseUrl, setBaseUrl] = useState('');
  const [baseUrls, setBaseUrls] = useState<Record<string, string>>({});
  const [useApiKey, setUseApiKey] = useState(true);
  const [showApiKey, setShowApiKey] = useState(false);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [availableModels, setAvailableModels] = useState<string[]>([]);
  const [fetchingModels, setFetchingModels] = useState(false);
  const [fetchError, setFetchError] = useState<string | null>(null);
  const [showManualModel, setShowManualModel] = useState(false);

  // Audio section — mirrors the vision controls, driven by its own provider.
  const [audioProvider, setAudioProvider] = useState<AudioProviderChoice>(AUDIO_SAME);
  const [audioModel, setAudioModel] = useState('');
  const [audioModelsByProvider, setAudioModelsByProvider] = useState<Record<string, string>>({});
  const [audioModels, setAudioModels] = useState<string[]>([]);
  const [audioApiKey, setAudioApiKey] = useState('');
  const [audioApiKeys, setAudioApiKeys] = useState<Record<string, string>>({});
  const [audioBaseUrl, setAudioBaseUrl] = useState('');
  const [audioBaseUrls, setAudioBaseUrls] = useState<Record<string, string>>({});
  // Passed through untouched on save: none of the offered audio providers is
  // a local one, so this form never edits it — config file/env only.
  const [audioUseApiKey, setAudioUseApiKey] = useState<boolean | undefined>(undefined);
  const [showAudioApiKey, setShowAudioApiKey] = useState(false);
  const [fetchingAudioModels, setFetchingAudioModels] = useState(false);
  const [audioFetchError, setAudioFetchError] = useState<string | null>(null);
  const [showManualAudioModel, setShowManualAudioModel] = useState(false);

  const [outputFolder, setOutputFolder] = useState('');
  // Identifies the newest model fetch. A slow response for a provider the user
  // has since switched away from used to overwrite the new provider's lists.
  const fetchTokenRef = useRef(0);
  // Same invalidation pattern for the audio list, kept separate so a vision
  // fetch in flight isn't cancelled by an audio fetch (and vice versa).
  const audioFetchTokenRef = useRef(0);
  // Document-side defaults only. Audio defaults are applied by the callers
  // now that the audio provider may be a different one — this used to stomp
  // audioModel even when audio ran on its own provider.
  const syncDefaults = useCallback(
    (prov: AppConfig['provider']) => {
      const defaults = getDefaultConfig(prov);
      setModel(defaults.model);
      setBaseUrl(defaults.baseUrl);
      setUseApiKey(defaults.useApiKey);
    },
    [],
  );

  useEffect(() => {
    if (config) {
      setProvider(config.provider);
      // Backward compat: configs saved before per-provider model maps
      // existed only have the legacy flat model/audioModel fields — seed
      // the maps with them under the current provider so switching away
      // and back still recalls them, same pattern as apiKeys/baseUrls below.
      const models = { ...(config.modelsByProvider || {}) };
      if (config.model && !models[config.provider]) {
        models[config.provider] = config.model;
      }
      setModelsByProvider(models);
      setModel(models[config.provider] ?? config.model);

      // The audio maps are keyed by the EFFECTIVE audio provider, so a
      // pre-split config (no audioProvider) seeds and recalls under the
      // document provider it actually transcribes with.
      const audioProviderKey = config.audioProvider ?? config.provider;
      setAudioProvider(config.audioProvider ?? AUDIO_SAME);

      const legacyAudioModel = config.audioModel || getDefaultConfig(audioProviderKey).audioModel;
      const audioModelsMap = { ...(config.audioModelsByProvider || {}) };
      if (legacyAudioModel && !audioModelsMap[audioProviderKey]) {
        audioModelsMap[audioProviderKey] = legacyAudioModel;
      }
      setAudioModelsByProvider(audioModelsMap);
      setAudioModel(audioModelsMap[audioProviderKey] ?? legacyAudioModel ?? '');
      // Backward compat: configs saved before per-provider keys existed only
      // have the legacy flat apiKey field — seed the map with it under the
      // current provider so switching away and back still recalls it.
      const keys = { ...(config.apiKeys || {}) };
      if (config.apiKey && !keys[config.provider]) {
        keys[config.provider] = config.apiKey;
      }
      setApiKeys(keys);
      setApiKey(keys[config.provider] ?? config.apiKey ?? '');
      // Same backward-compat seeding for the per-provider URL map.
      const urls = { ...(config.baseUrls || {}) };
      if (config.baseUrl && !urls[config.provider]) {
        urls[config.provider] = config.baseUrl;
      }
      setBaseUrls(urls);
      setBaseUrl(urls[config.provider] ?? config.baseUrl ?? '');

      // Audio credential maps get the same flat-field seeding under the
      // audio provider. The FIELDS, though, only surface explicitly saved
      // audio values — the flat-field entry seeded above stays map-only.
      // Pre-filling a field with it would snapshot the inheritance into an
      // override, so a later document key/URL change would no longer reach
      // audio; blank correctly reads as "use the document one".
      const audioKeys = { ...(config.audioApiKeys || {}) };
      if (config.apiKey && !audioKeys[audioProviderKey]) {
        audioKeys[audioProviderKey] = config.apiKey;
      }
      setAudioApiKeys(audioKeys);
      setAudioApiKey(config.audioApiKey ?? (config.audioApiKeys || {})[audioProviderKey] ?? '');

      const audioUrls = { ...(config.audioBaseUrls || {}) };
      if (config.baseUrl && !audioUrls[audioProviderKey]) {
        audioUrls[audioProviderKey] = config.baseUrl;
      }
      setAudioBaseUrls(audioUrls);
      setAudioBaseUrl(config.audioBaseUrl ?? (config.audioBaseUrls || {})[audioProviderKey] ?? '');

      setUseApiKey(config.useApiKey);
      setAudioUseApiKey(config.audioUseApiKey);
    } else {
      syncDefaults('openai');
      setAudioProvider(AUDIO_SAME);
      setAudioModel(getDefaultConfig('openai').audioModel || '');
      setAudioApiKeys({});
      setAudioApiKey('');
      setAudioBaseUrls({});
      setAudioBaseUrl('');
      setAudioUseApiKey(undefined);
    }
    setErrors({});
    setAvailableModels(sortModels(config?.availableModels || []));
    setAudioModels(sortModels(config?.audioModels || []));
    setFetchError(null);
    setAudioFetchError(null);
    setOutputFolder(config?.outputFolder || '');
  }, [config, syncDefaults]);

  // Any in-flight fetch resolving after unmount must not set state.
  useEffect(() => () => {
    fetchTokenRef.current += 1;
    audioFetchTokenRef.current += 1;
  }, []);

  const handleProviderChange = (e: React.ChangeEvent<HTMLSelectElement>) => {
    const next = e.target.value as AppConfig['provider'];
    // Invalidates any in-flight model fetch for the previous provider.
    fetchTokenRef.current += 1;
    setFetchingModels(false);
    setProvider(next);
    syncDefaults(next);
    // Recall this provider's previously-selected model, or suggest the
    // provider's default if it's never been configured before — same
    // recall-then-fall-back-to-default technique as baseUrl below.
    setModel(modelsByProvider[next] || getDefaultConfig(next).model);
    // Recall this provider's previously-saved key, or blank the field if
    // none was ever entered — API keys are per-provider, not shared state
    // that should carry over when switching.
    setApiKey(apiKeys[next] || '');
    // Same for the base URL: if the user already customized it for this
    // provider, keep that instead of overwriting with the provider default
    // that syncDefaults just set.
    if (baseUrls[next]) {
      setBaseUrl(baseUrls[next]);
    }
    setAvailableModels([]);
    setFetchError(null);
    setShowManualModel(false);
    // On '__same__' the audio provider follows the document one, so the
    // audio fields re-run the same recall-then-default dance. A blank audio
    // credential means "inherit", so falling back to blank (rather than a
    // remembered value) is always safe. An EXPLICIT audioProvider is a
    // different server: switching the document provider must not touch it.
    if (audioProvider === AUDIO_SAME) {
      audioFetchTokenRef.current += 1;
      setFetchingAudioModels(false);
      setAudioModel(audioModelsByProvider[next] || getDefaultConfig(next).audioModel || '');
      setAudioApiKey(audioApiKeys[next] || '');
      setAudioBaseUrl(audioBaseUrls[next] || '');
      setAudioModels([]);
      setAudioFetchError(null);
      setShowManualAudioModel(false);
    }
    setErrors({});
  };

  const handleAudioProviderChange = (e: React.ChangeEvent<HTMLSelectElement>) => {
    const next = e.target.value as AudioProviderChoice;
    // Invalidates any in-flight audio fetch for the previous provider.
    audioFetchTokenRef.current += 1;
    setFetchingAudioModels(false);
    setAudioProvider(next);
    // '__same__' means audio runs on the document provider, so that's the
    // provider whose recalled values apply. Credentials fall back to blank
    // (= inherit), the model to the provider's audio default.
    const key = next === AUDIO_SAME ? provider : next;
    setAudioModel(audioModelsByProvider[key] || getDefaultConfig(key).audioModel || '');
    setAudioApiKey(audioApiKeys[key] || '');
    setAudioBaseUrl(audioBaseUrls[key] || '');
    setAudioModels([]);
    setAudioFetchError(null);
    setShowManualAudioModel(false);
    setErrors({});
  };

  const handleFetchModels = async () => {
    const token = (fetchTokenRef.current += 1);
    const requestedProvider = provider;

    setFetchingModels(true);
    setFetchError(null);
    try {
      // Vision-only now the audio list has its own button and provider.
      const models = requestedProvider === 'openrouter'
        ? await fetchVisionCapableModels(requestedProvider, apiKey, baseUrl)
        : await fetchAvailableModels(requestedProvider, apiKey, baseUrl);
      if (token !== fetchTokenRef.current) return;
      setAvailableModels(sortModels(models));
      setFetchingModels(false);
    } catch (e) {
      if (token !== fetchTokenRef.current) return;
      setFetchError(e instanceof Error ? e.message : 'Failed to fetch models');
      setFetchingModels(false);
    }
  };

  // Mirror of resolveAudioSettings' credential inheritance over the LIVE form
  // values: blank audio credentials fall back to the document inputs. The
  // saved-config resolver can't be used here because the user is mid-edit and
  // the form is ahead of config on disk.
  const effectiveAudioProvider: AppConfig['provider'] = audioProvider === AUDIO_SAME ? provider : audioProvider;
  const effectiveAudioApiKey = audioApiKey.trim() || apiKey;
  const effectiveAudioBaseUrl = audioBaseUrl.trim() || baseUrl;
  const audioSupports = providerSupportsAudio(effectiveAudioProvider);

  const handleFetchAudioModels = async () => {
    const token = (audioFetchTokenRef.current += 1);
    const requestedProvider = effectiveAudioProvider;

    setFetchingAudioModels(true);
    setAudioFetchError(null);
    try {
      const models = await fetchAudioCapableModels(requestedProvider, effectiveAudioApiKey, effectiveAudioBaseUrl);
      if (token !== audioFetchTokenRef.current) return;
      setAudioModels(sortModels(models));
      setFetchingAudioModels(false);
    } catch (e) {
      if (token !== audioFetchTokenRef.current) return;
      setAudioFetchError(e instanceof Error ? e.message : 'Failed to fetch models');
      setFetchingAudioModels(false);
    }
  };

  const handleModelSelect = (e: React.ChangeEvent<HTMLSelectElement>) => {
    if (e.target.value === '__other__') {
      setShowManualModel(true);
    } else {
      setShowManualModel(false);
      const value = e.target.value;
      setModel(value);
      setModelsByProvider(prev => ({ ...prev, [provider]: value }));
      if (errors.model) setErrors(prev => ({ ...prev, model: '' }));
    }
  };

  const handleManualModelChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const value = e.target.value;
    setModel(value);
    setModelsByProvider(prev => ({ ...prev, [provider]: value }));
    if (errors.model) setErrors(prev => ({ ...prev, model: '' }));
  };

  const handleAudioModelSelect = (e: React.ChangeEvent<HTMLSelectElement>) => {
    if (e.target.value === '__other__') {
      setShowManualAudioModel(true);
    } else {
      setShowManualAudioModel(false);
      const value = e.target.value;
      setAudioModel(value);
      // Recalled under the audio provider — with two providers in play the
      // old `[provider]` key would have filed it under the wrong server.
      setAudioModelsByProvider(prev => ({ ...prev, [effectiveAudioProvider]: value }));
      if (errors.audioModel) setErrors(prev => ({ ...prev, audioModel: '' }));
    }
  };

  const handleManualAudioModelChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const value = e.target.value;
    setAudioModel(value);
    setAudioModelsByProvider(prev => ({ ...prev, [effectiveAudioProvider]: value }));
    if (errors.audioModel) setErrors(prev => ({ ...prev, audioModel: '' }));
  };

  const validate = (): boolean => {
    const next: Record<string, string> = {};

    if (!provider) next.provider = 'Provider is required';
    if (!model.trim()) next.model = 'Model is required';
    if (useApiKey && !apiKey.trim()) next.apiKey = 'API key is required';
    if ((provider === 'openai-compatible' || provider === 'lmstudio' || provider === 'ollama') && !baseUrl.trim()) {
      next.baseUrl = 'Base URL is required';
    }

    // Audio rules — only for an EXPLICIT audio provider. On '__same__' the
    // document rules above already cover the key/URL, and an empty audio
    // model is legitimate there (it falls back to the document model).
    if (audioProvider !== AUDIO_SAME) {
      // No fallback to the document model when audio is on its own server —
      // a vision model id almost certainly doesn't exist there.
      if (!audioModel.trim()) next.audioModel = 'Audio model is required when a separate audio provider is set';
      // A blank audio URL inherits the document one, so it's only unresolvable
      // when both sides are blank.
      if (effectiveAudioProvider === 'openai-compatible' && !audioBaseUrl.trim() && !baseUrl.trim()) {
        next.audioBaseUrl = 'Base URL is required';
      }
      // Credentials inherit the same way; demand one only when audio
      // effectively needs a key and neither side provides one.
      const audioNeedsKey = audioUseApiKey ?? useApiKey;
      if (audioNeedsKey && !audioApiKey.trim() && !apiKey.trim()) {
        next.audioApiKey = 'API key is required';
      }
    }
    // '__same__' with an audio-incapable document provider is NOT a save
    // error: audio conversion throws at runtime with its own message, and
    // vision-only users must stay able to save.

    setErrors(next);
    return Object.keys(next).length === 0;
  };

  const handleSave = () => {
    if (!validate()) return;
    onSave({
      provider,
      model,
      apiKey,
      apiKeys: { ...apiKeys, [provider]: apiKey },
      baseUrl,
      baseUrls: { ...baseUrls, [provider]: baseUrl },
      useApiKey,
      availableModels,
      modelsByProvider: { ...modelsByProvider, [provider]: model },
      // Every blank audio field is OMITTED rather than saved as '':
      // resolveAudioSettings' ||-inheritance treats '' and absent alike, so
      // persisting '' would snapshot the inheritance into an override and a
      // later document-side change would no longer reach audio.
      audioProvider: audioProvider !== AUDIO_SAME ? audioProvider : undefined,
      audioModel: audioModel.trim() || undefined,
      audioApiKey: audioApiKey.trim() || undefined,
      audioBaseUrl: audioBaseUrl.trim() || undefined,
      // Config file/env only — this form reads it and hands it straight back.
      audioUseApiKey,
      audioApiKeys: { ...audioApiKeys, [effectiveAudioProvider]: audioApiKey },
      audioBaseUrls: { ...audioBaseUrls, [effectiveAudioProvider]: audioBaseUrl },
      audioModels: audioSupports ? audioModels : [],
      audioModelsByProvider: { ...audioModelsByProvider, [effectiveAudioProvider]: audioModel },
      outputFolder: outputFolder || undefined,
    });
  };

  const handleClose = useCallback(() => {
    setErrors({});
    onClose();
  }, [onClose]);

  // Esc closes the panel, same as the overlay click and Cancel. The component
  // is mounted only while the panel is open, so no open-state guard is needed.
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') handleClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [handleClose]);

  const isLocalProvider = provider === 'lmstudio' || provider === 'ollama';

  const handleBrowseFolder = async () => {
    if (typeof window.electronAPI === 'undefined') return;
    const folder = await window.electronAPI.openDirectoryDialog();
    if (folder) {
      setOutputFolder(folder);
    }
  };

  return (
    <div className="config-overlay" onClick={handleClose}>
      <div className="config-panel" onClick={(e) => e.stopPropagation()}>
        <h2>LLM Configuration</h2>

        <section className="config-section" aria-labelledby="config-section-vision">
          <h3 className="config-section__title" id="config-section-vision">Documents (vision)</h3>

          <div className="form-group">
            <label htmlFor="provider">Provider</label>
            <select
              id="provider"
              value={provider}
              onChange={handleProviderChange}
              aria-invalid={!!errors.provider}
            >
              {/* A config saved with a provider that is no longer offered still
                  needs an option of its own — without one the select renders
                  blank and misrepresents what the app will actually use. It
                  stays selectable so switching away from it isn't a one-way
                  door, but it isn't in the list for anyone else. */}
              {!PROVIDER_OPTIONS.includes(provider) && (
                <option value={provider}>{provider} (current)</option>
              )}
              {PROVIDER_OPTIONS.map((opt) => (
                <option key={opt} value={opt}>
                  {opt}
                </option>
              ))}
            </select>
            {errors.provider && <span className="error">{errors.provider}</span>}
          </div>

          <div className="form-group">
            <label htmlFor="apiKey">API Key</label>
            {isLocalProvider && (
              <label className="use-apikey-toggle">
                <input
                  type="checkbox"
                  checked={useApiKey}
                  onChange={(e) => setUseApiKey(e.target.checked)}
                />
                Use API Key
              </label>
            )}
            <div className="password-input">
              <input
                id="apiKey"
                type={showApiKey ? 'text' : 'password'}
                value={apiKey}
                onChange={(e) => {
                  const value = e.target.value;
                  setApiKey(value);
                  setApiKeys(prev => ({ ...prev, [provider]: value }));
                  if (errors.apiKey) setErrors(prev => ({ ...prev, apiKey: '' }));
                }}
                placeholder="sk-..."
                disabled={isLocalProvider && !useApiKey}
                aria-invalid={!!errors.apiKey}
              />
              <button
                type="button"
                className="toggle-visibility"
                onClick={() => setShowApiKey(v => !v)}
                aria-label={showApiKey ? 'Hide API key' : 'Show API key'}
              >
                {showApiKey ? 'Hide' : 'Show'}
              </button>
            </div>
            {errors.apiKey && <span className="error">{errors.apiKey}</span>}
          </div>

          <div className="form-group">
            <label htmlFor="model">Model</label>
            <div className="model-row">
              {availableModels.length > 0 && !showManualModel ? (
                <select
                  id="model"
                  value={model || ''}
                  onChange={handleModelSelect}
                  aria-invalid={!!errors.model}
                >
                  <option value="" disabled>
                    Select a model
                  </option>
                  {/* A configured model that isn't in the fetched list still
                      needs an option of its own, or the select renders blank and
                      React warns about a value with no matching option — which
                      is what the old '__custom__' sentinel did. */}
                  {model && !availableModels.includes(model) && (
                    <option value={model}>{model} (current)</option>
                  )}
                  {availableModels.map((m) => (
                    <option key={m} value={m}>
                      {m}
                    </option>
                  ))}
                  <option value="__other__">Other...</option>
                </select>
              ) : (
                <input
                  id="model"
                  type="text"
                  value={model}
                  onChange={handleManualModelChange}
                  placeholder="Enter model name"
                  aria-invalid={!!errors.model}
                />
              )}
              <button
                type="button"
                className="btn-fetch"
                onClick={handleFetchModels}
                disabled={fetchingModels}
                title="Fetch available models from the configured endpoint"
              >
                {fetchingModels ? 'Fetching...' : 'Fetch Models'}
              </button>
            </div>
            {fetchError && (
              <div className="fetch-error">
                <span className="error">{fetchError}</span>
                <button type="button" className="btn-retry" onClick={handleFetchModels}>
                  Retry
                </button>
              </div>
            )}
            {errors.model && <span className="error">{errors.model}</span>}
            <span className="form-hint">
              {provider === 'openrouter'
                ? 'Showing vision-capable models from OpenRouter\'s catalog. Pick "Other..." to enter any model manually.'
                : 'Showing all models from this endpoint. Pick "Other..." to enter any model manually.'}
            </span>
          </div>

          <div className="form-group">
            <label htmlFor="baseUrl">
              Base URL
              {provider === 'openai-compatible' && (
                <span className="required-badge">Required</span>
              )}
              {provider === 'lmstudio' && (
                <span className="required-badge">Required</span>
              )}
              {provider === 'ollama' && (
                <span className="required-badge">Required</span>
              )}
            </label>
            <input
              id="baseUrl"
              type="url"
              value={baseUrl}
              onChange={(e) => {
                const value = e.target.value;
                setBaseUrl(value);
                setBaseUrls(prev => ({ ...prev, [provider]: value }));
                if (errors.baseUrl) setErrors(prev => ({ ...prev, baseUrl: '' }));
              }}
              placeholder="https://api.openai.com"
              aria-invalid={!!errors.baseUrl}
            />
            {errors.baseUrl && <span className="error">{errors.baseUrl}</span>}
          </div>
        </section>

        <section className="config-section" aria-labelledby="config-section-audio">
          <h3 className="config-section__title" id="config-section-audio">Audio (transcription)</h3>

          <div className="form-group">
            <label htmlFor="audioProvider">Provider</label>
            <select id="audioProvider" value={audioProvider} onChange={handleAudioProviderChange}>
              <option value={AUDIO_SAME}>Same as document provider</option>
              {/* Same "(current)" trick as the document select: a config saved
                  with an audio provider this list doesn't offer still needs an
                  option, or the select renders blank. */}
              {audioProvider !== AUDIO_SAME && !AUDIO_CAPABLE_OPTIONS.includes(audioProvider) && (
                <option value={audioProvider}>{audioProvider} (current)</option>
              )}
              {AUDIO_CAPABLE_OPTIONS.map((opt) => (
                <option key={opt} value={opt}>
                  {opt}
                </option>
              ))}
            </select>
          </div>

          {audioSupports ? (
            <>
              <div className="form-group">
                <label htmlFor="audioApiKey">API Key</label>
                {/* No useApiKey toggle here: none of the offered audio
                    providers is a local one, and audioUseApiKey is
                    config-file/env-only (passed through on save). */}
                <div className="password-input">
                  <input
                    id="audioApiKey"
                    type={showAudioApiKey ? 'text' : 'password'}
                    value={audioApiKey}
                    onChange={(e) => {
                      const value = e.target.value;
                      setAudioApiKey(value);
                      // Recalled per EFFECTIVE audio provider — under
                      // '__same__' that's the document provider, and the typed
                      // value is still what would transcribe there.
                      setAudioApiKeys(prev => ({ ...prev, [effectiveAudioProvider]: value }));
                      if (errors.audioApiKey) setErrors(prev => ({ ...prev, audioApiKey: '' }));
                    }}
                    placeholder="Leave blank to use the document API key"
                    aria-invalid={!!errors.audioApiKey}
                  />
                  <button
                    type="button"
                    className="toggle-visibility"
                    onClick={() => setShowAudioApiKey(v => !v)}
                    aria-label={showAudioApiKey ? 'Hide audio API key' : 'Show audio API key'}
                  >
                    {showAudioApiKey ? 'Hide' : 'Show'}
                  </button>
                </div>
                {errors.audioApiKey && <span className="error">{errors.audioApiKey}</span>}
              </div>

              <div className="form-group">
                <label htmlFor="audioModel">Audio Model</label>
                <div className="model-row">
                  {audioModels.length > 0 && !showManualAudioModel ? (
                    <select
                      id="audioModel"
                      value={audioModel || ''}
                      onChange={handleAudioModelSelect}
                      aria-invalid={!!errors.audioModel}
                    >
                      <option value="" disabled>
                        Select a model
                      </option>
                      {/* "(current)" option, same reason as the model selects
                          above. */}
                      {audioModel && !audioModels.includes(audioModel) && (
                        <option value={audioModel}>{audioModel} (current)</option>
                      )}
                      {audioModels.map((m) => (
                        <option key={m} value={m}>
                          {m}
                        </option>
                      ))}
                      <option value="__other__">Other...</option>
                    </select>
                  ) : (
                    <input
                      id="audioModel"
                      type="text"
                      value={audioModel}
                      onChange={handleManualAudioModelChange}
                      placeholder="Model used for audio transcription"
                      aria-invalid={!!errors.audioModel}
                    />
                  )}
                  <button
                    type="button"
                    className="btn-fetch"
                    onClick={handleFetchAudioModels}
                    disabled={fetchingAudioModels}
                    title="Fetch audio-capable models from the audio endpoint"
                  >
                    {fetchingAudioModels ? 'Fetching...' : 'Fetch Models'}
                  </button>
                </div>
                {audioFetchError && (
                  <div className="fetch-error">
                    <span className="error">{audioFetchError}</span>
                    <button type="button" className="btn-retry" onClick={handleFetchAudioModels}>
                      Retry
                    </button>
                  </div>
                )}
                {errors.audioModel && <span className="error">{errors.audioModel}</span>}
                <span className="form-hint">
                  {effectiveAudioProvider === 'openai-compatible'
                    ? 'Generic OpenAI-compatible servers expose no modality metadata, so this model list is unfiltered. Pick "Other..." to enter any model manually; transcription calls the OpenAI-style /audio/transcriptions endpoint.'
                    : 'Showing audio-capable models from this endpoint. Pick "Other..." to enter any model manually.'}
                </span>
              </div>

              <div className="form-group">
                <label htmlFor="audioBaseUrl">
                  Base URL
                  {effectiveAudioProvider === 'openai-compatible' && (
                    <span className="required-badge">Required</span>
                  )}
                </label>
                <input
                  id="audioBaseUrl"
                  type="url"
                  value={audioBaseUrl}
                  onChange={(e) => {
                    const value = e.target.value;
                    setAudioBaseUrl(value);
                    setAudioBaseUrls(prev => ({ ...prev, [effectiveAudioProvider]: value }));
                    if (errors.audioBaseUrl) setErrors(prev => ({ ...prev, audioBaseUrl: '' }));
                  }}
                  placeholder="Leave blank to use the document base URL"
                  aria-invalid={!!errors.audioBaseUrl}
                />
                {errors.audioBaseUrl && <span className="error">{errors.audioBaseUrl}</span>}
              </div>
            </>
          ) : (
            <span className="form-hint">
              {effectiveAudioProvider} does not support audio transcription. Set an audio
              provider that supports transcription ({AUDIO_CAPABLE_OPTIONS.join(' or ')})
              or switch the document provider.
            </span>
          )}
        </section>

        <div className="form-group">
          <label htmlFor="outputFolder">Output Folder</label>
          <div className="output-folder-row">
            <input
              id="outputFolder"
              type="text"
              value={outputFolder}
              readOnly
              placeholder="No folder set"
            />
            <div className="output-folder-actions">
              <button
                type="button"
                className="btn-browse"
                onClick={handleBrowseFolder}
              >
                Browse
              </button>
              {outputFolder && (
                <button
                  type="button"
                  className="btn-clear"
                  onClick={() => setOutputFolder('')}
                >
                  Clear
                </button>
              )}
            </div>
          </div>
        </div>

        <div className="config-actions">
          <button type="button" className="btn-cancel" onClick={handleClose}>
            Cancel
          </button>
          <button type="button" className="btn-save" onClick={handleSave}>
            Save
          </button>
        </div>
      </div>

    </div>
  );
}
