// Settings dialog (D14): a wide native <dialog> with a CATEGORY RAIL —
// Documents / Audio / Output / Frontmatter / Updates — a scrolling body, and
// a sticky Cancel/Save footer (SettingsFooter). Each category is its own
// presentational component (SettingsDocuments, SettingsAudio, SettingsOutput,
// SettingsFrontmatter, SettingsUpdates) on the ProviderFields pattern: props
// in, callbacks out. What stays here is the orchestration:
//
// - the provider/audioProvider select state (the '__same__' sentinel means
//   "inherit" — resolveAudioSettings in services/providerDefaults owns that
//   contract; only the fetchCredentials getter below mirrors it, over LIVE
//   form values, because the saved config lags what the user is typing);
// - the single config-seeding effect: re-seeds both recall sides, every
//   plain field, and resets the rail to Documents whenever App hands down a
//   new config. This is the panel's ONLY set-state-in-effect site — the
//   repo's one documented lint warning — so nothing seeds via a second
//   effect (that floor is what pre-D14 ConfigPanel proved and D14 holds);
// - handleProviderChange's cross-coupling: audio on '__same__' follows the
//   document provider via an explicit followProvider() call; an EXPLICIT
//   audio provider must never be clobbered (the syncDefaults bug class);
// - validate() + the save payload (starts from the LOADED config so fields
//   the form has no control for survive; pure rules and the failed-Save rail
//   routing live in utils/settingsForm, unit-tested);
// - the unsaved-changes guard (PLAN.md D3): Esc/Cancel on a dirty form
//   surfaces the inline confirmation in the sticky footer — no
//   window.confirm; Modal's prop docs carry the Chromium dismiss-pending
//   reason this handler acts on KEYDOWN.
//
// THE RAIL HIDES, IT NEVER UNMOUNTS: all five sections render on every pass
// and only the wrapper's `hidden` attribute follows the selection —
// conditional rendering is what would drop typed-but-unsaved credentials
// (the pre-D14 audio-hook rule, now extended to every tab switch) and
// ProviderFields' per-instance reveal state.
import React, { useCallback, useEffect, useRef, useState } from 'react';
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
import { appearanceToPatch, type Appearance } from '../utils/theme';
import {
  AUDIO_CAPABLE_OPTIONS,
  PROVIDER_OPTIONS,
  SETTINGS_CATEGORIES,
  SETTINGS_CATEGORY_LABELS,
  firstErrorTarget,
  validateSettingsForm,
  type SettingsCategory,
  type SettingsFormErrors,
} from '../utils/settingsForm';
import { type ProviderFieldErrorKey } from './ProviderFields';
import Modal from './Modal';
import SettingsDocuments from './SettingsDocuments';
import SettingsAudio from './SettingsAudio';
import SettingsOutput from './SettingsOutput';
import SettingsFrontmatter, { type FrontmatterField } from './SettingsFrontmatter';
import SettingsUpdates from './SettingsUpdates';
import SettingsFooter from './SettingsFooter';
import '../styles.settings.css';

type ConfigPanelProps = {
  config: AppConfig | null;
  /**
   * D11: true while App's effective config is the phantom default (loadConfig
   * found neither the env block nor a saved file — source 'defaults'). The
   * re-seed effect then opens the form on the FIRST provider its own select
   * offers instead of that phantom 'openai'. A saved config with an explicit
   * provider (source 'file'/'environment') never takes this path — a chosen
   * provider is never altered, not even a legacy one the UI stopped offering.
   */
  unconfigured?: boolean;
  onSave: (config: AppConfig) => void;
  onClose: () => void;
};

// Imported rather than redeclared: llm.ts rejects audio for anything outside
// this list, so a local copy here could silently disagree with it.
type AudioProviderChoice = AppConfig['provider'] | typeof AUDIO_SAME;

export default function ConfigPanel({ config, unconfigured = false, onSave, onClose }: ConfigPanelProps) {
  // Select state only — field values/maps/fetch state live in the two hooks.
  const [provider, setProvider] = useState<AppConfig['provider']>('openai');
  const [audioProvider, setAudioProvider] = useState<AudioProviderChoice>(AUDIO_SAME);
  const [errors, setErrors] = useState<SettingsFormErrors>({});
  // The active rail category. Panel-local, re-seeded to 'documents' by the
  // ONE config effect below (never a second effect — see the header note);
  // a failed Save routes it to the offending category (firstErrorTarget).
  const [category, setCategory] = useState<SettingsCategory>('documents');
  const [outputFolder, setOutputFolder] = useState('');
  // Lane C settings fields. All seeded from the loaded config by the single
  // re-seed effect and written back by handleSave; blank ones are OMITTED
  // there.
  const [customInstructions, setCustomInstructions] = useState('');
  const [audioCustomInstructions, setAudioCustomInstructions] = useState('');
  const [outputMode, setOutputMode] = useState<'fixed' | 'source'>('fixed');
  // D7 UI-scheme choice. 'system' is the absent default and is OMITTED on
  // save (appearanceToPatch) — it never sits in config.json.
  const [appearance, setAppearance] = useState<Appearance>('system');
  const [watchFolder, setWatchFolder] = useState('');
  // One object state for the Frontmatter group (SettingsFrontmatter owns the
  // shape; the save payload rebuilds the AppConfig key from it).
  const [frontmatter, setFrontmatter] = useState({ enabled: false, source: false, model: false, date: false });
  // Explicit outcome line for each side's Connect action (the D14 merge of
  // the old "Fetch Models" + "Test connection" — one fetchModelsNow per
  // side); null = idle (or a superseded run — see ModelFetchOutcome).
  const [visionTestResult, setVisionTestResult] = useState<{ ok: boolean; text: string } | null>(null);
  const [audioTestResult, setAudioTestResult] = useState<{ ok: boolean; text: string } | null>(null);

  // ── Unsaved-changes guard (PLAN.md D3) ─────────────────────────────────
  // Esc and Cancel can discard the form, so every user mutation sets dirty
  // and the re-seed effect clears it (a fresh config is a clean form). While
  // dirty, Esc/Cancel surfaces the inline confirmation in the footer instead
  // of closing. Rail clicks do NOT set dirty: switching categories touches
  // no field value.
  const [dirty, setDirty] = useState(false);
  const [confirmDiscard, setConfirmDiscard] = useState(false);
  // Focus follows the confirmation: each transition unmounts the button
  // that held focus, which would otherwise drop it to <body> inside the
  // open dialog. wasConfirmingRef keeps the mount pass from stealing focus
  // away from showModal()'s own placement into the form.
  const keepEditingRef = useRef<HTMLButtonElement>(null);
  const cancelButtonRef = useRef<HTMLButtonElement>(null);
  const wasConfirmingRef = useRef(false);

  // The provider the audio side effectively transcribes against: '__same__'
  // collapses onto the document provider. Every audio recall map write and
  // the save payload are keyed by THAT, never by the raw sentinel.
  const effectiveAudioProvider = effectiveAudioProviderKey(audioProvider, provider);

  const docRecall = useProviderRecall<boolean>({
    effectiveProvider: () => provider,
    rules: VISION_RULES,
    initial: VISION_INITIAL,
    // Vision-only now the audio list has its own Connect button and
    // provider; OpenRouter's catalog needs the vision-modality filter.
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
    if (config && !unconfigured) {
      // seedFromConfig (unit-tested) owns the details: legacy flat fields land
      // in the per-provider maps only where the map lacks an entry, the audio
      // maps key by the EFFECTIVE provider, and the audio key/URL FIELDS stay
      // blank unless EXPLICITLY saved — pre-filling the document value would
      // snapshot the inheritance into an override.
      seedDoc(seedVisionFromConfig(config));
      seedAudio(seedAudioFromConfig(config));
      setProvider(config.provider);
      setAudioProvider(config.audioProvider ?? AUDIO_SAME);
    } else {
      // D11: nothing real to seed from (phantom source-'defaults' config, or
      // no electronAPI). Open on the FIRST provider the select offers — the
      // phantom 'openai' is not a user choice and isn't even listed; a saved
      // explicit provider never lands here and is never altered.
      const firstOffered = PROVIDER_OPTIONS[0];
      seedDoc(seedVisionDefaults(firstOffered));
      seedAudio(seedAudioDefaults(firstOffered));
      setProvider(firstOffered);
      setAudioProvider(AUDIO_SAME);
    }
    // D14: Settings always OPENS on Documents — the rail is panel-local
    // presentation, so it resets in this effect's baseline block (adding a
    // second seeding effect would break the documented lint floor).
    setCategory('documents');
    setErrors({});
    setOutputFolder(config?.outputFolder || '');
    setCustomInstructions(config?.customInstructions ?? '');
    setAudioCustomInstructions(config?.audioCustomInstructions ?? '');
    setOutputMode(config?.outputMode === 'source' ? 'source' : 'fixed');
    setAppearance(config?.appearance ?? 'system');
    setWatchFolder(config?.watchFolder ?? '');
    setFrontmatter({
      enabled: config?.frontmatter?.enabled ?? false,
      source: config?.frontmatter?.source ?? false,
      model: config?.frontmatter?.model ?? false,
      date: config?.frontmatter?.date ?? false,
    });
    // A (re-)seed invalidates every earlier Connect outcome — it speaks
    // for credentials that may no longer be on screen.
    setVisionTestResult(null);
    setAudioTestResult(null);
    // The seeded values ARE the baseline: a freshly seeded form has nothing
    // unsaved, and no discard confirmation should be showing. Same effect
    // as every other reset above — no new set-state-in-effect site.
    setDirty(false);
    setConfirmDiscard(false);
  }, [config, unconfigured, seedDoc, seedAudio]);

  const handleProviderChange = (e: React.ChangeEvent<HTMLSelectElement>) => {
    const next = e.target.value as AppConfig['provider'];
    setProvider(next);
    setDirty(true);
    // Token bump + defaults-then-recall + list/error/manual resets in one
    // call (the ordering lives in resolveRecall, unit-tested).
    docRecall.recallFor(next);
    // '__same__' means audio follows the document provider through the same
    // recall; an EXPLICIT audioProvider is a different server and must not be
    // touched (the guard's own home is useProviderRecall.followProvider's doc).
    if (audioProvider === AUDIO_SAME) {
      audioRecall.followProvider(next);
    }
    setErrors({});
    setVisionTestResult(null);
    setAudioTestResult(null);
  };

  const handleAudioProviderChange = (e: React.ChangeEvent<HTMLSelectElement>) => {
    const next = e.target.value as AudioProviderChoice;
    setAudioProvider(next);
    setDirty(true);
    // '__same__' collapses to the document provider — that's the key whose
    // recalled values apply (credentials → blank = inherit, model → the
    // provider's audio default; all in the rules module).
    audioRecall.recallFor(effectiveAudioProviderKey(next, provider));
    setErrors({});
    setVisionTestResult(null);
    setAudioTestResult(null);
  };

  const clearError = (key: ProviderFieldErrorKey) => {
    setErrors((prev) => (prev[key] ? { ...prev, [key]: '' } : prev));
  };

  const handleVisionField = (field: 'apiKey' | 'model' | 'baseUrl', value: string) => {
    setDirty(true);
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
    setDirty(true);
    docRecall.setManual(false);
    docRecall.commitModel(value);
    clearError('model');
  };

  // The vision-only "use an API key" toggle changes the save payload, so it
  // counts as an edit; the "Other..." manual toggle does NOT (neither the
  // toggle nor a model-list fetch reaches toPatch() — only typed/selected
  // values do), and neither is wrapped.
  const handleVisionUseApiKey = (value: boolean) => {
    setDirty(true);
    docRecall.setUseApiKey(value);
  };

  const handleAudioField = (field: 'apiKey' | 'model' | 'baseUrl', value: string) => {
    setDirty(true);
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
    setDirty(true);
    audioRecall.setManual(false);
    audioRecall.commitModel(value);
    clearError('audioModel');
  };

  const isLocalProvider = provider === 'lmstudio' || provider === 'ollama';
  const audioSupports = providerSupportsAudio(effectiveAudioProvider);

  const handleSave = () => {
    // The rules are pure and unit-tested (utils/settingsForm); the wiring
    // is here. '__same__' with an audio-incapable document provider is NOT
    // a save error: audio conversion throws at runtime with its own
    // message, and vision-only users must stay able to save.
    const next = validateSettingsForm({
      provider,
      audioProvider,
      effectiveAudioProvider,
      vision: docRecall.values,
      audio: audioRecall.values,
    });
    setErrors(next);
    const target = firstErrorTarget(next);
    if (target) {
      // Reveal the offending category and focus its first bad field. The
      // section is already mounted (only `hidden` flips), so the rAF just
      // waits out the hidden→visible commit; focusing scrolls the field
      // into the body's scroll area, and aria-invalid + aria-describedby
      // (ProviderFields) make assistive tech read the message.
      setCategory(target.category);
      requestAnimationFrame(() => {
        const el = document.getElementById(target.fieldId);
        el?.focus();
        el?.scrollIntoView({ block: 'center' });
      });
      return;
    }
    // Blank audio fields are OMITTED, never '' — the audio patch owns that
    // rule (persisting '' would snapshot the ||-inheritance into an override;
    // see the types.ts absent-vs-empty contract). audioUseApiKey is config/
    // env only — read and handed back.
    //
    // The payload starts from the LOADED config so fields this form has no
    // control for (and anything added later) survive every Save; the patches
    // and explicit fields below only touch what the sections own. The one
    // reverse case: credentialsDecryptFailed is a transient main → renderer
    // signal, deliberately stripped back out (save-config also drops it).
    // None of SettingsUpdates' state can appear here — it owns its own view
    // state and handleSave never reads it.
    const carried: Partial<AppConfig> = config ? { ...config } : {};
    delete carried.credentialsDecryptFailed;
    onSave({
      ...carried,
      ...docRecall.toPatch(),
      audioProvider: audioProvider !== AUDIO_SAME ? audioProvider : undefined,
      ...audioRecall.toPatch(),
      outputFolder: outputFolder || undefined,
      // Lane C fields. Blank textareas are OMITTED (never ''), mirroring the
      // blank-audio rule above: absent means byte-identical requests (lane P
      // landed that contract), and a persisted '' could later grow meaning.
      customInstructions: customInstructions.trim() || undefined,
      audioCustomInstructions: audioCustomInstructions.trim() || undefined,
      // 'fixed' is what absence already means (types.ts), so only 'source'
      // needs to reach disk.
      outputMode: outputMode === 'source' ? 'source' : undefined,
      // D7: 'system' is what absence already means, so only an explicit
      // choice reaches disk (appearanceToPatch, unit-pinned in theme.test).
      ...appearanceToPatch(appearance),
      // Whole key omitted while disabled (absent = no frontmatter at all).
      frontmatter: frontmatter.enabled
        ? { enabled: true, source: frontmatter.source, model: frontmatter.model, date: frontmatter.date }
        : undefined,
      // Settings only STORES the path — the auto-convert trigger is lane G.
      watchFolder: watchFolder || undefined,
    });
  };

  // Escape precedence, ONE decision tree behind both Modal entry points
  // (onEscapeKeyDown primary, onCancel the AT backstop):
  //   confirmation up → the safe answer: keep editing, dismiss it;
  //   dirty form      → preventDefault and raise the confirmation;
  //   pristine form   → touch nothing — the native dismissal runs and the
  //     browser returns focus to the Settings button.
  // The KEYDOWN path exists because Chromium's per-dialog dismiss-pending
  // makes the SECOND cancel event non-cancelable — preventing at `cancel`
  // alone goes deaf on the third Esc (measured in the D3 smoke run; the
  // full picture lives in Modal.tsx's prop docs and AGENTS.md D3).
  const handleEscape = useCallback((event: Event) => {
    if (confirmDiscard) {
      event.preventDefault();
      setConfirmDiscard(false);
    } else if (dirty) {
      event.preventDefault();
      setConfirmDiscard(true);
    }
  }, [confirmDiscard, dirty]);

  // The explicit-Discard button is a plain onClose: onClose unmounts the
  // panel and Modal's teardown close() returns focus to the Settings button.
  const handleCancelClick = () => {
    if (dirty) {
      setConfirmDiscard(true);
      return;
    }
    onClose();
  };

  // Focus follows the confirmation in and back out (see the refs above).
  // focus() is not a setState, so this adds no set-state-in-effect site.
  useEffect(() => {
    if (confirmDiscard) {
      keepEditingRef.current?.focus();
    } else if (wasConfirmingRef.current) {
      cancelButtonRef.current?.focus();
    }
    wasConfirmingRef.current = confirmDiscard;
  }, [confirmDiscard]);

  // One dialog, two callers: the setter chooses which field a picked folder
  // lands in (both set dirty, both no-op without electronAPI).
  const browseIntoFolder = (setFolder: (path: string) => void) => async () => {
    if (typeof window.electronAPI === 'undefined') return;
    const folder = await window.electronAPI.openDirectoryDialog();
    if (folder) {
      setFolder(folder);
      setDirty(true);
    }
  };

  const handleFrontmatterChange = (field: FrontmatterField, checked: boolean) => {
    setDirty(true);
    setFrontmatter((prev) => ({ ...prev, [field]: checked }));
  };

  // Connect (D14: the merge of "Fetch Models" and "Test connection" — both
  // always ran the SAME fetchModelsNow, so one button per side owns the list
  // refresh AND the explicit outcome line). A null outcome means the run was
  // superseded mid-flight (provider switch or re-seed) — no result exists to
  // show, so the line stays cleared rather than lying about a fetch the user
  // already moved past.
  const runConnectionTest = async (side: 'vision' | 'audio') => {
    const recall = side === 'vision' ? docRecall : audioRecall;
    const setResult = side === 'vision' ? setVisionTestResult : setAudioTestResult;
    setResult(null);
    const outcome = await recall.fetchModelsNow();
    if (!outcome) return;
    setResult(outcome.ok
      ? { ok: true, text: `Connected — ${outcome.models.length} models available` }
      : { ok: false, text: outcome.error });
  };

  return (
    <Modal
      labelledBy="config-heading"
      className="modal-dialog--settings"
      onClose={onClose}
      onCancel={handleEscape}
      onEscapeKeyDown={handleEscape}
    >
        <h2 id="config-heading" className="modal-dialog__heading">LLM Configuration</h2>

        {/* Transient signal from the main process (PLAN.md R1): these saved
            credentials could not be decrypted, so load blanked only them and
            kept the rest of the config. Not dismissible — it disappears on
            its own once Save re-encrypts fresh values (the saved-config
            state we receive never carries the field after a save). It sits
            ABOVE the rail so it stays visible from any category — the keys
            needing re-entry live in two different categories. */}
        {config?.credentialsDecryptFailed && config.credentialsDecryptFailed.length > 0 && (
          <div className="config-panel__decrypt-notice" role="alert">
            <p className="config-panel__decrypt-notice-text">
              Your saved {config.credentialsDecryptFailed.join(', ')} could not be decrypted (the OS keychain may have reset). Re-enter them and Save to restore.
            </p>
          </div>
        )}

        <div className="settings-layout">
          <nav className="settings-rail" aria-label="Settings categories">
            {SETTINGS_CATEGORIES.map((cat) => (
              <button
                key={cat}
                type="button"
                className="settings-rail__item"
                aria-current={category === cat ? 'true' : undefined}
                onClick={() => setCategory(cat)}
              >
                {SETTINGS_CATEGORY_LABELS[cat]}
              </button>
            ))}
          </nav>

          {/* Every section stays mounted; only `hidden` follows the rail.
              See the header note — unmounting would drop unsaved edits and
              ProviderFields' local state, and the audio hook rule that
              predated this rail says typed credentials must survive every
              excursion. */}
          <div className="settings-body">
            <div className="settings-panel" hidden={category !== 'documents'}>
              <SettingsDocuments
                provider={provider}
                providerOptions={PROVIDER_OPTIONS}
                onProviderChange={handleProviderChange}
                recall={docRecall}
                onFieldChange={handleVisionField}
                onModelSelect={handleVisionModelSelect}
                isLocalProvider={isLocalProvider}
                onUseApiKeyChange={handleVisionUseApiKey}
                onConnect={() => { void runConnectionTest('vision'); }}
                connectResult={visionTestResult}
                errors={errors}
                customInstructions={customInstructions}
                onCustomInstructionsChange={(value) => {
                  setCustomInstructions(value);
                  setDirty(true);
                }}
              />
            </div>

            <div className="settings-panel" hidden={category !== 'audio'}>
              <SettingsAudio
                audioProvider={audioProvider}
                providerOptions={AUDIO_CAPABLE_OPTIONS}
                sameOption={{ value: AUDIO_SAME, label: 'Same as document provider' }}
                onProviderChange={handleAudioProviderChange}
                recall={audioRecall}
                onFieldChange={handleAudioField}
                onModelSelect={handleAudioModelSelect}
                effectiveProvider={effectiveAudioProvider}
                supported={audioSupports}
                onConnect={() => { void runConnectionTest('audio'); }}
                connectResult={audioTestResult}
                errors={errors}
                customInstructions={audioCustomInstructions}
                onCustomInstructionsChange={(value) => {
                  setAudioCustomInstructions(value);
                  setDirty(true);
                }}
              />
            </div>

            <div className="settings-panel" hidden={category !== 'output'}>
              <SettingsOutput
                outputFolder={outputFolder}
                onBrowseOutput={() => { void browseIntoFolder(setOutputFolder)(); }}
                onClearOutput={() => {
                  setOutputFolder('');
                  setDirty(true);
                }}
                outputMode={outputMode}
                onOutputModeChange={(value) => {
                  setOutputMode(value);
                  setDirty(true);
                }}
                appearance={appearance}
                onAppearanceChange={(value) => {
                  setAppearance(value === 'light' || value === 'dark' ? value : 'system');
                  setDirty(true);
                }}
                watchFolder={watchFolder}
                onBrowseWatch={() => { void browseIntoFolder(setWatchFolder)(); }}
                onClearWatch={() => {
                  setWatchFolder('');
                  setDirty(true);
                }}
              />
            </div>

            <div className="settings-panel" hidden={category !== 'frontmatter'}>
              <SettingsFrontmatter frontmatter={frontmatter} onChange={handleFrontmatterChange} />
            </div>

            <div className="settings-panel" hidden={category !== 'updates'}>
              {/* Pure view of the main-process updater — owns its state,
                  its subscribe, and persists NOTHING: handleSave's payload
                  never sees any of it. */}
              <SettingsUpdates />
            </div>
          </div>
        </div>

        {/* Sticky Cancel/Save row (SettingsFooter); the discard confirmation
            shares its slot — same decision surface, same focus choreography
            (the refs live here for exactly that reason). */}
        <SettingsFooter
          confirmDiscard={confirmDiscard}
          keepEditingRef={keepEditingRef}
          cancelButtonRef={cancelButtonRef}
          onKeepEditing={() => setConfirmDiscard(false)}
          onDiscard={onClose}
          onCancel={handleCancelClick}
          onSave={handleSave}
        />
    </Modal>
  );
}
