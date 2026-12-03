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
// The field UI is one presentational component (ProviderFields) rendered
// twice, and all per-side state — values, recall maps, model-fetch list and
// token — lives in useProviderRecall instances. The recall-then-default
// arithmetic (model always falls back to the provider default; vision URL
// only-if-remembered; audio credentials recall-or-blank = inherit; useApiKey
// never recalled) lives in services/providerRecall with a vitest suite, and
// ConfigPanel no longer spells it out by hand. What stays here:
//
// - the provider/audioProvider select state, including the '__same__' choice;
// - the single config-seeding effect (re-seeds both sides whenever App hands
//   down a new config, keeping the set-state-in-effect warning count at its
//   documented baseline);
// - handleProviderChange's cross-coupling: while audio is on '__same__' it
//   follows the document provider via an explicit audioRecall.followProvider()
//   call — an EXPLICIT audio provider must never be clobbered by a document
//   provider switch (the syncDefaults bug the pre-extraction comment logged);
// - validate() and the save payload assembly;
// - the audioSupports gate as a JSX conditional — the audio hook must stay
//   mounted when hidden, or a brief excursion to an audio-incapable provider
//   would drop typed-but-unsaved audio credentials.
//
// The inheritance rules themselves live in resolveAudioSettings
// (services/providerDefaults) and are never re-implemented here. The one
// exception is the fetchCredentials getter below, which mirrors the same
// rules over the *live form values* for the audio model fetch — the resolver
// reads the saved config, which lags whatever the user is mid-way through
// typing.
//
// Blank audio credential fields mean "inherit", and saving omits them (the
// audio hook's toPatch owns that rule) so an empty string never reaches disk
// — that is what makes the resolver's ||-inheritance unambiguous.
import React, { useCallback, useEffect, useState } from 'react';
import type { AppConfig } from '../types';
import { supportsAudio as providerSupportsAudio } from '../services/providerDefaults';
import { fetchAvailableModels, fetchAudioCapableModels, fetchVisionCapableModels } from '../services/llm';
import {
  AUDIO_INITIAL,
  AUDIO_RULES,
  AUDIO_SAME,
  VISION_INITIAL,
  VISION_RULES,
  effectiveAudioProviderKey,
  seedAudioDefaults,
  seedAudioFromConfig,
  seedVisionDefaults,
  seedVisionFromConfig,
} from '../services/providerRecall';
import { useProviderRecall } from '../hooks/useProviderRecall';
import ProviderFields, { type ProviderFieldErrorKey } from './ProviderFields';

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
 * and as the wording of the "switch provider" hint. openai-compatible is
 * in it now that llm.ts routes its audio to /audio/transcriptions.
 */
const AUDIO_CAPABLE_OPTIONS = PROVIDER_OPTIONS.filter(providerSupportsAudio);

// Imported rather than redeclared: llm.ts rejects audio for anything outside
// this list, so a local copy here could silently disagree with it.
type AudioProviderChoice = AppConfig['provider'] | typeof AUDIO_SAME;

export default function ConfigPanel({ config, onSave, onClose }: ConfigPanelProps) {
  // Select state only — field values/maps/fetch state live in the two hooks.
  const [provider, setProvider] = useState<AppConfig['provider']>('openai');
  const [audioProvider, setAudioProvider] = useState<AudioProviderChoice>(AUDIO_SAME);
  const [errors, setErrors] = useState<Partial<Record<ProviderFieldErrorKey, string>>>({});
  const [outputFolder, setOutputFolder] = useState('');

  // The provider the audio side effectively transcribes against: '__same__'
  // collapses onto the document provider. Every audio recall map write and
  // the save payload are keyed by THAT, never by the raw sentinel.
  const effectiveAudioProvider = effectiveAudioProviderKey(audioProvider, provider);

  const docRecall = useProviderRecall<boolean>({
    effectiveProvider: () => provider,
    rules: VISION_RULES,
    initial: VISION_INITIAL,
    // Vision-only now the audio list has its own button and provider;
    // OpenRouter's catalog needs the vision-modality filter.
    fetchModels: (prov, key, url) =>
      prov === 'openrouter'
        ? fetchVisionCapableModels(prov, key, url)
        : fetchAvailableModels(prov, key, url),
  });

  const audioRecall = useProviderRecall({
    effectiveProvider: () => effectiveAudioProviderKey(audioProvider, provider),
    rules: AUDIO_RULES,
    initial: AUDIO_INITIAL,
    fetchModels: fetchAudioCapableModels,
    // Mirror of resolveAudioSettings' credential inheritance over the LIVE
    // form values: blank audio credentials fall back to the document inputs.
    // The saved-config resolver can't be used here because the user is
    // mid-edit and the form is ahead of config on disk.
    fetchCredentials: (): { apiKey: string; baseUrl: string } => ({
      apiKey: audioRecall.values.apiKey.trim() || docRecall.values.apiKey,
      baseUrl: audioRecall.values.baseUrl.trim() || docRecall.values.baseUrl,
    }),
  });

  // Stable across renders (useCallback in the hook) — the seeding effect
  // depends on them and must not re-run when unrelated state changes.
  const { seed: seedDoc } = docRecall;
  const { seed: seedAudio } = audioRecall;

  useEffect(() => {
    if (config) {
      // Legacy flat model/apiKey/baseUrl are seeded into the per-provider
      // maps under the config's provider (only where the map lacks an
      // entry), so switching away and back still recalls them — and the
      // audio maps are keyed by the EFFECTIVE audio provider, so a pre-split
      // config seeds under the document provider it transcribes with. The
      // audio key/URL FIELDS stay blank unless an explicit audio value was
      // saved: pre-filling the flat document value would snapshot the
      // inheritance into an override. All in seedFromConfig (unit-tested).
      seedDoc(seedVisionFromConfig(config));
      seedAudio(seedAudioFromConfig(config));
      setProvider(config.provider);
      setAudioProvider(config.audioProvider ?? AUDIO_SAME);
    } else {
      seedDoc(seedVisionDefaults('openai'));
      seedAudio(seedAudioDefaults('openai'));
      setAudioProvider(AUDIO_SAME);
    }
    setErrors({});
    setOutputFolder(config?.outputFolder || '');
  }, [config, seedDoc, seedAudio]);

  const handleProviderChange = (e: React.ChangeEvent<HTMLSelectElement>) => {
    const next = e.target.value as AppConfig['provider'];
    setProvider(next);
    // Token bump + defaults-then-recall + list/error/manual resets in one
    // call (the defaults-then-recall order lives in resolveRecall).
    docRecall.recallFor(next);
    // On '__same__' the audio provider follows the document one, so the
    // audio fields re-run the same recall-then-default dance. A blank audio
    // credential means "inherit", so falling back to blank (rather than a
    // remembered value) is always safe. An EXPLICIT audioProvider is a
    // different server: switching the document provider must not touch it.
    if (audioProvider === AUDIO_SAME) {
      audioRecall.followProvider(next);
    }
    setErrors({});
  };

  const handleAudioProviderChange = (e: React.ChangeEvent<HTMLSelectElement>) => {
    const next = e.target.value as AudioProviderChoice;
    setAudioProvider(next);
    // '__same__' means audio runs on the document provider, so that's the
    // provider whose recalled values apply. Credentials fall back to blank
    // (= inherit), the model to the provider's audio default.
    audioRecall.recallFor(effectiveAudioProviderKey(next, provider));
    setErrors({});
  };

  const clearError = (key: ProviderFieldErrorKey) => {
    setErrors((prev) => (prev[key] ? { ...prev, [key]: '' } : prev));
  };

  const handleVisionField = (field: 'apiKey' | 'model' | 'baseUrl', value: string) => {
    if (field === 'apiKey') {
      docRecall.setApiKey(value);
    } else if (field === 'baseUrl') {
      docRecall.setBaseUrl(value);
    } else {
      docRecall.commitModel(value);
    }
    clearError(field);
  };

  const handleVisionModelSelect = (value: string) => {
    docRecall.setManual(false);
    docRecall.commitModel(value);
    clearError('model');
  };

  const handleAudioField = (field: 'apiKey' | 'model' | 'baseUrl', value: string) => {
    if (field === 'apiKey') {
      audioRecall.setApiKey(value);
    } else if (field === 'baseUrl') {
      audioRecall.setBaseUrl(value);
    } else {
      audioRecall.commitModel(value);
    }
    clearError(field === 'apiKey' ? 'audioApiKey' : field === 'baseUrl' ? 'audioBaseUrl' : 'audioModel');
  };

  const handleAudioModelSelect = (value: string) => {
    audioRecall.setManual(false);
    audioRecall.commitModel(value);
    clearError('audioModel');
  };

  const validate = (): boolean => {
    const next: Partial<Record<ProviderFieldErrorKey, string>> = {};
    const vision = docRecall.values;
    const audio = audioRecall.values;

    if (!provider) next.provider = 'Provider is required';
    if (!vision.model.trim()) next.model = 'Model is required';
    if (vision.useApiKey && !vision.apiKey.trim()) next.apiKey = 'API key is required';
    if ((provider === 'openai-compatible' || provider === 'lmstudio' || provider === 'ollama') && !vision.baseUrl.trim()) {
      next.baseUrl = 'Base URL is required';
    }

    // Audio rules — only for an EXPLICIT audio provider. On '__same__' the
    // document rules above already cover the key/URL, and an empty audio
    // model is legitimate there (it falls back to the document model).
    if (audioProvider !== AUDIO_SAME) {
      // No fallback to the document model when audio is on its own server —
      // a vision model id almost certainly doesn't exist there.
      if (!audio.model.trim()) next.audioModel = 'Audio model is required when a separate audio provider is set';
      // A blank audio URL inherits the document one, so it's only unresolvable
      // when both sides are blank.
      if (effectiveAudioProvider === 'openai-compatible' && !audio.baseUrl.trim() && !vision.baseUrl.trim()) {
        next.audioBaseUrl = 'Base URL is required';
      }
      // Credentials inherit the same way; demand one only when audio
      // effectively needs a key and neither side provides one.
      const audioNeedsKey = audio.useApiKey ?? vision.useApiKey;
      if (audioNeedsKey && !audio.apiKey.trim() && !vision.apiKey.trim()) {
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
    // Every blank audio field is OMITTED rather than saved as '' (the audio
    // patch owns that rule): resolveAudioSettings' ||-inheritance treats ''
    // and absent alike, so persisting '' would snapshot the inheritance into
    // an override and a later document-side change would no longer reach
    // audio. audioUseApiKey is config file/env only — read and handed back.
    //
    // The payload starts from the LOADED config, not from an empty object:
    // AppConfig fields this form has no control for (outputMode, frontmatter,
    // the custom-instruction fields, and anything added later) would otherwise
    // evaporate from config.json on every Save, because the patches below only
    // spell out what the two provider sections own. Every explicit field still
    // comes after the spread, so nothing this form edits changed behavior.
    // credentialsDecryptFailed is the single field deliberately stripped back
    // out — a transient main → renderer signal, never config state (see
    // src/types.ts); save-config also drops it before writing.
    const carried: Partial<AppConfig> = config ? { ...config } : {};
    delete carried.credentialsDecryptFailed;
    onSave({
      ...carried,
      ...docRecall.toPatch(),
      audioProvider: audioProvider !== AUDIO_SAME ? audioProvider : undefined,
      ...audioRecall.toPatch(),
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
  const audioSupports = providerSupportsAudio(effectiveAudioProvider);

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

        {/* Transient signal from the main process (PLAN.md R1): these saved
            credentials could not be decrypted, so load blanked only them and
            kept the rest of the config. Not dismissible — it disappears on
            its own once Save re-encrypts fresh values (the saved-config
            state we receive never carries the field after a save). */}
        {config?.credentialsDecryptFailed && config.credentialsDecryptFailed.length > 0 && (
          <div className="config-panel__decrypt-notice" role="alert">
            <p className="config-panel__decrypt-notice-text">
              Your saved {config.credentialsDecryptFailed.join(', ')} could not be decrypted (the OS keychain may have reset). Re-enter them and Save to restore.
            </p>
          </div>
        )}

        <section className="config-section" aria-labelledby="config-section-vision">
          <h3 className="config-section__title" id="config-section-vision">Documents (vision)</h3>

          <ProviderFields
            idPrefix=""
            provider={provider}
            providerOptions={PROVIDER_OPTIONS}
            onProviderChange={handleProviderChange}
            values={docRecall.values}
            onFieldChange={handleVisionField}
            onModelSelect={handleVisionModelSelect}
            onManualToggle={docRecall.setManual}
            manual={docRecall.manual}
            placeholders={{
              apiKey: 'sk-...',
              model: 'Enter model name',
              baseUrl: 'https://api.openai.com',
            }}
            revealKeyLabels={{ show: 'Show API key', hide: 'Hide API key' }}
            requiredUrlProviders={['openai-compatible', 'lmstudio', 'ollama']}
            keyToggle={{ show: isLocalProvider, checked: docRecall.values.useApiKey, onChange: docRecall.setUseApiKey }}
            modelList={docRecall.list}
            fetching={docRecall.fetching}
            fetchError={docRecall.error}
            onFetch={docRecall.fetchModelsNow}
            fetchButtonTitle="Fetch available models from the configured endpoint"
            modelHint={
              provider === 'openrouter'
                ? 'Showing vision-capable models from OpenRouter\'s catalog. Pick "Other..." to enter any model manually.'
                : 'Showing all models from this endpoint. Pick "Other..." to enter any model manually.'
            }
            errors={{
              provider: errors.provider,
              apiKey: errors.apiKey,
              model: errors.model,
              baseUrl: errors.baseUrl,
            }}
          />
        </section>

        <section className="config-section" aria-labelledby="config-section-audio">
          <h3 className="config-section__title" id="config-section-audio">Audio (transcription)</h3>

          {/* The unsupported gate hides the fields but NEVER the audio hook
              state (it lives in ConfigPanel, not this component) — a brief
              excursion to an audio-incapable provider must not drop typed
              credentials. */}
          <ProviderFields
            idPrefix="audio"
            provider={audioProvider}
            providerOptions={AUDIO_CAPABLE_OPTIONS}
            sameOption={{ value: AUDIO_SAME, label: 'Same as document provider' }}
            onProviderChange={handleAudioProviderChange}
            values={audioRecall.values}
            onFieldChange={handleAudioField}
            onModelSelect={handleAudioModelSelect}
            onManualToggle={audioRecall.setManual}
            manual={audioRecall.manual}
            modelLabel="Audio Model"
            placeholders={{
              apiKey: 'Leave blank to use the document API key',
              model: 'Model used for audio transcription',
              baseUrl: 'Leave blank to use the document base URL',
            }}
            revealKeyLabels={{ show: 'Show audio API key', hide: 'Hide audio API key' }}
            requiredUrlProviders={['openai-compatible']}
            modelList={audioRecall.list}
            fetching={audioRecall.fetching}
            fetchError={audioRecall.error}
            onFetch={audioRecall.fetchModelsNow}
            fetchButtonTitle="Fetch audio-capable models from the audio endpoint"
            modelHint={
              effectiveAudioProvider === 'openai-compatible'
                ? 'Generic OpenAI-compatible servers expose no modality metadata, so this model list is unfiltered. Pick "Other..." to enter any model manually; transcription calls the OpenAI-style /audio/transcriptions endpoint.'
                : 'Showing audio-capable models from this endpoint. Pick "Other..." to enter any model manually.'
            }
            errors={{
              apiKey: errors.audioApiKey,
              model: errors.audioModel,
              baseUrl: errors.audioBaseUrl,
            }}
            supported={audioSupports}
            unsupportedHint={`${effectiveAudioProvider} does not support audio transcription. Set an audio provider that supports transcription (${AUDIO_CAPABLE_OPTIONS.join(' or ')}) or switch the document provider.`}
          />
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
