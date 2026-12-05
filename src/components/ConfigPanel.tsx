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
//   would drop typed-but-unsaved audio credentials;
// - the unsaved-changes guard (PLAN.md D3): the panel renders inside the
//   native-<dialog> Modal, whose backdrop no longer dismisses (that click
//   used to discard edits silently). Esc/Cancel on a dirty form instead
//   surface an inline "Keep editing / Discard changes" confirmation.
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
// The Updates section is a pure VIEW of the main-process updater
// (electron/ipc/updater.ts via the frozen ElectronAPI updater members): it
// persists nothing (handleSave's payload never sees any of its state) and
// owns no timers — every transition comes from the onUpdateStatus push or an
// explicit checkForUpdates()/updaterInfo() result. Seeding is .then()-style
// and pushes only setState from callbacks, so the documented
// set-state-in-effect warning count stays at its baseline.
import React, { useCallback, useEffect, useRef, useState } from 'react';
import type { AppConfig, UpdateStatusEvent, UpdaterInfo } from '../types';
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
import ProviderFields, { type ProviderFieldErrorKey } from './ProviderFields';
import Modal from './Modal';

type ConfigPanelProps = {
  config: AppConfig | null;
  /**
   * D11: true while App's effective config is the phantom default —
   * loadConfig found neither the env block nor a saved file (source
   * 'defaults'). The re-seed effect then opens the form on the FIRST
   * provider its own select offers instead of that phantom 'openai', which
   * the dropdown does not even list. A saved config with an explicit
   * provider (source 'file' or 'environment') never takes this path — a
   * chosen provider is never altered, not even a legacy one the UI stopped
   * offering.
   */
  unconfigured?: boolean;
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

/**
 * Renderer-side view of the update lifecycle for the Updates section.
 * 'downloading' merges the contract's 'available' and 'progress' pushes:
 * `version` is null only when the panel opened mid-download (a startup-check
 * 'progress' event arrived before any 'available'), and `percent` is null
 * between 'available' and the first 'progress'.
 */
type UpdateUiState =
  | { kind: 'idle' }
  | { kind: 'checking' }
  | { kind: 'up-to-date'; version: string }
  | { kind: 'downloading'; version: string | null; percent: number | null }
  | { kind: 'downloaded'; version: string }
  | { kind: 'error'; message: string };

/** Pure push-event → UI-state mapping (kept out of the component so the
 *  subscription callback is one setState). 'progress' preserves a version
 *  learned from an earlier 'available'; 'available' preserves a percent
 *  already seen out of order. */
function updateEventToUi(event: UpdateStatusEvent, prev: UpdateUiState): UpdateUiState {
  switch (event.phase) {
    case 'checking':
      return { kind: 'checking' };
    case 'available':
      return {
        kind: 'downloading',
        version: event.version,
        percent: prev.kind === 'downloading' ? prev.percent : null,
      };
    case 'progress':
      return {
        kind: 'downloading',
        version: prev.kind === 'downloading' ? prev.version : null,
        percent: event.percent,
      };
    case 'downloaded':
      return { kind: 'downloaded', version: event.version };
    case 'not-available':
      return { kind: 'up-to-date', version: event.currentVersion };
    case 'error':
      return { kind: 'error', message: event.message };
  }
}

export default function ConfigPanel({ config, unconfigured = false, onSave, onClose }: ConfigPanelProps) {
  // Select state only — field values/maps/fetch state live in the two hooks.
  const [provider, setProvider] = useState<AppConfig['provider']>('openai');
  const [audioProvider, setAudioProvider] = useState<AudioProviderChoice>(AUDIO_SAME);
  const [errors, setErrors] = useState<Partial<Record<ProviderFieldErrorKey, string>>>({});
  const [outputFolder, setOutputFolder] = useState('');
  // Lane C settings fields. All seeded from the loaded config by the single
  // re-seed effect and written back by handleSave; blank ones are OMITTED
  // there (mirroring the blank-audio-field rule), because absent is exactly
  // "today's behavior" for every one of them (see the contract notes in
  // src/types.ts).
  const [customInstructions, setCustomInstructions] = useState('');
  const [audioCustomInstructions, setAudioCustomInstructions] = useState('');
  const [outputMode, setOutputMode] = useState<'fixed' | 'source'>('fixed');
  // D7 UI-scheme choice. 'system' is the absent default and is OMITTED on
  // save (appearanceToPatch) — it never sits in config.json.
  const [appearance, setAppearance] = useState<Appearance>('system');
  const [watchFolder, setWatchFolder] = useState('');
  const [frontmatterEnabled, setFrontmatterEnabled] = useState(false);
  const [frontmatterSource, setFrontmatterSource] = useState(false);
  const [frontmatterModel, setFrontmatterModel] = useState(false);
  const [frontmatterDate, setFrontmatterDate] = useState(false);
  // Explicit outcome line for each side's Test connection button; null =
  // idle (or a superseded fetchModelsNow run — see ModelFetchOutcome).
  const [visionTestResult, setVisionTestResult] = useState<{ ok: boolean; text: string } | null>(null);
  const [audioTestResult, setAudioTestResult] = useState<{ ok: boolean; text: string } | null>(null);

  // ── Updates section state (never persisted; not part of handleSave) ────
  // updaterSupported is null until updaterInfo() resolves, so the Check
  // button is only enabled once we know the channel exists.
  const [updaterSupported, setUpdaterSupported] = useState<boolean | null>(null);
  const [currentVersion, setCurrentVersion] = useState('');
  const [updateUi, setUpdateUi] = useState<UpdateUiState>({ kind: 'idle' });
  // True between the Check click and checkForUpdates() settling (the
  // explicit result resolves AFTER the network check; pushes only cover the
  // phases, so the button needs its own in-flight flag).
  const [checkingInFlight, setCheckingInFlight] = useState(false);
  // installUpdate() rejection shown on the status line WITHOUT dropping the
  // downloaded state — the Restart button must stay clickable.
  const [installError, setInstallError] = useState<string | null>(null);

  // ── Unsaved-changes guard (PLAN.md D3) ─────────────────────────────────
  // The native dialog removed the click-outside dismissal that used to eat
  // edits nobody agreed to lose, but Esc and Cancel can still discard the
  // form. Every user mutation sets dirty; the single re-seed effect clears
  // it (a fresh config is a clean form). While dirty, Esc/Cancel surfaces
  // the inline confirmation below instead of closing — no window.confirm.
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
    if (config && !unconfigured) {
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
      // D11: nothing real to seed from — either the phantom first-run
      // default (loadConfig source 'defaults', which is NOT a user choice)
      // or no electronAPI at all. Seed the FIRST provider the select
      // actually offers so Settings never opens on a provider its own list
      // cannot name (the old phantom 'openai'); unlike the previous else
      // branch this also sets the provider select itself, which otherwise
      // sat on the stale 'openai' initial state.
      const firstOffered = PROVIDER_OPTIONS[0];
      seedDoc(seedVisionDefaults(firstOffered));
      seedAudio(seedAudioDefaults(firstOffered));
      setProvider(firstOffered);
      setAudioProvider(AUDIO_SAME);
    }
    setErrors({});
    setOutputFolder(config?.outputFolder || '');
    setCustomInstructions(config?.customInstructions ?? '');
    setAudioCustomInstructions(config?.audioCustomInstructions ?? '');
    setOutputMode(config?.outputMode === 'source' ? 'source' : 'fixed');
    setAppearance(config?.appearance ?? 'system');
    setWatchFolder(config?.watchFolder ?? '');
    setFrontmatterEnabled(config?.frontmatter?.enabled ?? false);
    setFrontmatterSource(config?.frontmatter?.source ?? false);
    setFrontmatterModel(config?.frontmatter?.model ?? false);
    setFrontmatterDate(config?.frontmatter?.date ?? false);
    // A (re-)seed invalidates every earlier connection-test line — it speaks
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
    setVisionTestResult(null);
    setAudioTestResult(null);
  };

  const handleAudioProviderChange = (e: React.ChangeEvent<HTMLSelectElement>) => {
    const next = e.target.value as AudioProviderChoice;
    setAudioProvider(next);
    setDirty(true);
    // '__same__' means audio runs on the document provider, so that's the
    // provider whose recalled values apply. Credentials fall back to blank
    // (= inherit), the model to the provider's audio default.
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
      frontmatter: frontmatterEnabled
        ? {
            enabled: true,
            source: frontmatterSource,
            model: frontmatterModel,
            date: frontmatterDate,
          }
        : undefined,
      // Settings only STORES the path — the auto-convert trigger is lane G.
      watchFolder: watchFolder || undefined,
    });
  };

  // Escape precedence, ONE decision tree behind both entry points Modal
  // offers: `onEscapeKeyDown` (primary) and `onCancel` (backstop):
  //   confirmation up → the safe answer: keep editing, dismiss the
  //     confirmation;
  //   dirty form      → preventDefault and raise the confirmation;
  //   pristine form   → touch nothing — the native dismissal runs
  //     (cancel → close → onClose), and the browser returns focus to the
  //     Settings button.
  // WHY keydown is primary: Chromium tracks a dismiss-pending per dialog —
  // once a `cancel` event has been prevented, the NEXT Escape arrives as a
  // NON-cancelable cancel, so preventDefault on the cancel event silently
  // stops working and the third Esc closes the dialog out from under the
  // confirmation (diagnosed in the D3 smoke run). Preventing the Escape
  // KEYDOWN instead suppresses the cancel step before a cancel event ever
  // dispatches, the counter never arms, and every guarded Esc stays
  // guardable. The cancel path remains for AT-driven cancels, which never
  // route through a keyboard event; a non-cancelable one there cannot be
  // held — accepted for that path. The old window-level keydown listener
  // stays gone: Modal owns the dialog-scoped listener.
  const handleEscape = useCallback((event: Event) => {
    if (confirmDiscard) {
      event.preventDefault();
      setConfirmDiscard(false);
    } else if (dirty) {
      event.preventDefault();
      setConfirmDiscard(true);
    }
  }, [confirmDiscard, dirty]);

  const handleCancelClick = () => {
    if (dirty) {
      setConfirmDiscard(true);
      return;
    }
    onClose();
  };

  // The explicit-discard path: the same terminal close the old overlay
  // click performed, now reachable only through the confirmation. onClose
  // unmounts the panel; Modal's teardown close() returns focus to the
  // Settings button.
  const handleDiscardClick = () => {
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

  // Seed the Updates section once per panel open (the component mounts only
  // while Settings is open). .then()-style on purpose: a synchronous setState
  // in this body would be a NEW react-hooks/set-state-in-effect site and the
  // lint floor is exactly the two documented warnings. A completed download
  // from the startup auto-check jumps straight to the downloaded state so the
  // Restart button is visible immediately. updaterInfo() never rejects by
  // contract; a defensive reject is treated as "no update channel".
  useEffect(() => {
    if (typeof window.electronAPI === 'undefined') return;
    let cancelled = false;
    window.electronAPI.updaterInfo().then(
      (info: UpdaterInfo) => {
        if (cancelled) return;
        setUpdaterSupported(info.supported);
        setCurrentVersion(info.currentVersion);
        if (info.downloadedVersion) {
          setUpdateUi({ kind: 'downloaded', version: info.downloadedVersion });
        }
      },
      () => {
        if (!cancelled) setUpdaterSupported(false);
      },
    );
    return () => {
      cancelled = true;
    };
  }, []);

  // Update-status pushes (startup auto-check AND manual checks; the panel
  // renders whatever arrives while it is open). Mount-only subscribe that
  // returns the unsubscribe — the established onOpenFiles/onFolderFiles
  // pattern — and the callback only setStates from the push, so this is not
  // a set-state-in-effect site.
  useEffect(() => {
    if (typeof window.electronAPI === 'undefined') return;
    return window.electronAPI.onUpdateStatus((event) => {
      setUpdateUi((prev) => updateEventToUi(event, prev));
    });
  }, []);

  const handleCheckUpdates = async () => {
    if (typeof window.electronAPI === 'undefined') return;
    setCheckingInFlight(true);
    setInstallError(null);
    // The 'checking' push normally covers this, but the line should not lag
    // the click when the round-trip is fast or the push is deduped.
    setUpdateUi({ kind: 'checking' });
    try {
      const result = await window.electronAPI.checkForUpdates();
      switch (result.status) {
        case 'unsupported':
          setUpdaterSupported(false);
          setCurrentVersion((prev) => prev || result.currentVersion);
          setUpdateUi({ kind: 'idle' });
          break;
        case 'up-to-date':
          setUpdateUi({ kind: 'up-to-date', version: result.currentVersion });
          break;
        case 'available':
          // Download already started in the main process; progress arrives
          // via onUpdateStatus until a 'downloaded'/'error' phase ends it.
          setUpdateUi({ kind: 'downloading', version: result.version, percent: null });
          break;
        case 'error':
          setUpdateUi({ kind: 'error', message: result.message });
          break;
      }
    } catch (err) {
      setUpdateUi({ kind: 'error', message: err instanceof Error ? err.message : String(err) });
    } finally {
      setCheckingInFlight(false);
    }
  };

  const handleInstallUpdate = async () => {
    if (typeof window.electronAPI === 'undefined') return;
    setInstallError(null);
    try {
      // On success the app restarts under us; nothing to render.
      await window.electronAPI.installUpdate();
    } catch (err) {
      setInstallError(err instanceof Error ? err.message : String(err));
    }
  };

  const isLocalProvider = provider === 'lmstudio' || provider === 'ollama';
  const audioSupports = providerSupportsAudio(effectiveAudioProvider);

  const handleBrowseFolder = async () => {
    if (typeof window.electronAPI === 'undefined') return;
    const folder = await window.electronAPI.openDirectoryDialog();
    if (folder) {
      setOutputFolder(folder);
      setDirty(true);
    }
  };

  const handleBrowseWatchFolder = async () => {
    if (typeof window.electronAPI === 'undefined') return;
    const folder = await window.electronAPI.openDirectoryDialog();
    if (folder) {
      setWatchFolder(folder);
      setDirty(true);
    }
  };

  // Test connection: runs the side's own fetchModelsNow — same fetch, same
  // token invalidation, and (audio side) the same live-form credential
  // inheritance as its Fetch Models button — then shows the outcome as an
  // explicit line instead of only filling the model dropdown. A null outcome
  // means the run was superseded mid-flight (provider switch or re-seed):
  // no result exists to show, so the line stays cleared rather than lying
  // about a fetch the user already moved past.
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

  // Single status line for the Updates section — same role (a live
  // role="status" outcome line under its button) and color roles as the
  // Test-connection result, via the .config-updates__status BEM family.
  const updatesStatusLine = (): React.ReactNode => {
    switch (updateUi.kind) {
      case 'idle':
        return null;
      case 'checking':
        return (
          <span className="config-updates__status config-updates__status--muted" role="status">
            Checking for updates…
          </span>
        );
      case 'up-to-date':
        return (
          <span className="config-updates__status config-updates__status--ok" role="status">
            You&apos;re running the latest version ({updateUi.version})
          </span>
        );
      case 'downloading':
        return (
          <span className="config-updates__status config-updates__status--muted" role="status">
            {updateUi.version
              ? `Update ${updateUi.version} available — downloading…`
              : 'Update available — downloading…'}
          </span>
        );
      case 'downloaded':
        return (
          <span className="config-updates__status config-updates__status--ok" role="status">
            Version {updateUi.version} downloaded
          </span>
        );
      case 'error':
        return (
          <span className="config-updates__status config-updates__status--err" role="status">
            {updateUi.message}
          </span>
        );
    }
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
            keyToggle={{ show: isLocalProvider, checked: docRecall.values.useApiKey, onChange: handleVisionUseApiKey }}
            modelList={docRecall.list}
            fetching={docRecall.fetching}
            fetchError={docRecall.error}
            onFetch={() => { void docRecall.fetchModelsNow(); }}
            testConnection={{ onTest: () => { void runConnectionTest('vision'); }, result: visionTestResult }}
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

          <div className="form-group">
            <label htmlFor="customInstructions">Custom instructions</label>
            <textarea
              id="customInstructions"
              className="config-textarea"
              rows={3}
              value={customInstructions}
              onChange={(e) => {
                setCustomInstructions(e.target.value);
                setDirty(true);
              }}
              placeholder="Optional extra guidance for the vision model"
            />
            <span className="form-hint">
              Appended to the prompt for notes and images. Blank sends the standard prompt unchanged.
            </span>
          </div>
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
            onFetch={() => { void audioRecall.fetchModelsNow(); }}
            testConnection={{ onTest: () => { void runConnectionTest('audio'); }, result: audioTestResult }}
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

          {audioSupports && (
            <div className="form-group">
              <label htmlFor="audioCustomInstructions">Custom instructions</label>
              <textarea
                id="audioCustomInstructions"
                className="config-textarea"
                rows={3}
                value={audioCustomInstructions}
                onChange={(e) => {
                  setAudioCustomInstructions(e.target.value);
                  setDirty(true);
                }}
                placeholder="Optional extra guidance for the transcription model"
              />
              <span className="form-hint">
                Transcription gets its own instructions — the document ones above are not reused. Blank sends the standard request unchanged.
              </span>
            </div>
          )}
        </section>

        <section className="config-section" aria-labelledby="config-section-output">
          <h3 className="config-section__title" id="config-section-output">Output</h3>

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
                    onClick={() => {
                      setOutputFolder('');
                      setDirty(true);
                    }}
                  >
                    Clear
                  </button>
                )}
              </div>
            </div>
          </div>

          <div className="form-group">
            <label htmlFor="outputMode">Output Mode</label>
            <span className="select-wrap">
              <select
                id="outputMode"
                value={outputMode}
                onChange={(e) => {
                  setOutputMode(e.target.value === 'source' ? 'source' : 'fixed');
                  setDirty(true);
                }}
              >
                <option value="fixed">Fixed output folder</option>
                <option value="source">Next to each source file</option>
              </select>
            </span>
            <span className="form-hint">
              {outputMode === 'source'
                ? 'Each .md is saved next to its source file. A set Output Folder above always wins; a source with no location on disk (a pasted image, say) needs a fixed output folder.'
                : 'Every .md goes to the Output Folder above.'}
            </span>
          </div>

          <div className="form-group">
            <label htmlFor="appearance">Appearance</label>
            <span className="select-wrap">
              <select
                id="appearance"
                value={appearance}
                onChange={(e) => {
                  const next = e.target.value;
                  setAppearance(next === 'light' || next === 'dark' ? next : 'system');
                  setDirty(true);
                }}
              >
                <option value="system">System</option>
                <option value="light">Light</option>
                <option value="dark">Dark</option>
              </select>
            </span>
            <span className="form-hint">
              {appearance === 'system'
                ? 'Follows your operating system’s light/dark setting.'
                : 'The chosen scheme applies when you save these settings.'}
            </span>
          </div>

          <div className="form-group">
            <label htmlFor="watchFolder">Watch Folder</label>
            <div className="output-folder-row">
              <input
                id="watchFolder"
                type="text"
                value={watchFolder}
                readOnly
                placeholder="No folder watched"
              />
              <div className="output-folder-actions">
                <button
                  type="button"
                  className="btn-browse"
                  onClick={handleBrowseWatchFolder}
                >
                  Browse
                </button>
                {watchFolder && (
                  <button
                    type="button"
                    className="btn-clear"
                    onClick={() => {
                      setWatchFolder('');
                      setDirty(true);
                    }}
                  >
                    Clear
                  </button>
                )}
              </div>
            </div>
            <span className="form-hint">
              New files added to this folder are converted automatically.
            </span>
          </div>
        </section>

        <section className="config-section" aria-labelledby="config-section-frontmatter">
          <h3 className="config-section__title" id="config-section-frontmatter">Frontmatter</h3>

          <div className="form-group">
            <label className="config-checkbox">
              <input
                type="checkbox"
                  checked={frontmatterEnabled}
                  onChange={(e) => {
                    setFrontmatterEnabled(e.target.checked);
                    setDirty(true);
                  }}
              />
              Add YAML frontmatter to saved files
            </label>
            <div className="config-checkbox-group">
              <label className="config-checkbox">
                <input
                  type="checkbox"
                  checked={frontmatterSource}
                  disabled={!frontmatterEnabled}
                  onChange={(e) => {
                    setFrontmatterSource(e.target.checked);
                    setDirty(true);
                  }}
                />
                Source filename
              </label>
              <label className="config-checkbox">
                <input
                  type="checkbox"
                  checked={frontmatterModel}
                  disabled={!frontmatterEnabled}
                  onChange={(e) => {
                    setFrontmatterModel(e.target.checked);
                    setDirty(true);
                  }}
                />
                Model used
              </label>
              <label className="config-checkbox">
                <input
                  type="checkbox"
                  checked={frontmatterDate}
                  disabled={!frontmatterEnabled}
                  onChange={(e) => {
                    setFrontmatterDate(e.target.checked);
                    setDirty(true);
                  }}
                />
                Conversion date
              </label>
            </div>
            <span className="form-hint">
              A metadata block at the top of each saved .md, holding the checked fields.
            </span>
          </div>
        </section>

        <section className="config-section" aria-labelledby="config-section-updates">
          <h3 className="config-section__title" id="config-section-updates">Updates</h3>

          {/* Pure view of the main-process updater — nothing here is saved.
              The button reuses .btn-test (same secondary style and :disabled
              treatment as Test connection); Restart reuses .btn-fetch (the
              panel's accent-primary button). */}
          <div className="config-updates">
            {currentVersion && (
              <span className="config-updates__version">Version {currentVersion}</span>
            )}
            <button
              type="button"
              className="btn-test"
              onClick={handleCheckUpdates}
              disabled={
                updaterSupported !== true
                || checkingInFlight
                || updateUi.kind === 'checking'
                || updateUi.kind === 'downloading'
              }
              title="Check for a newer release; a found update downloads in the background"
            >
              Check for updates
            </button>
            {updaterSupported === false && (
              <span className="form-hint">
                Update checks are unavailable in a development build.
              </span>
            )}
            {updatesStatusLine()}
            {installError && (
              <span className="config-updates__status config-updates__status--err" role="status">
                {installError}
              </span>
            )}
            {updateUi.kind === 'downloading' && updateUi.percent !== null && (
              <div
                className="config-updates__progress"
                role="progressbar"
                aria-valuemin={0}
                aria-valuemax={100}
                aria-valuenow={Math.round(Math.min(100, Math.max(0, updateUi.percent)))}
              >
                {/* Inline SIZE only (percent is data); all color lives in the
                    .config-updates__progress-fill class. */}
                <div
                  className="config-updates__progress-fill"
                  style={{ width: `${Math.min(100, Math.max(0, updateUi.percent))}%` }}
                />
              </div>
            )}
            {updateUi.kind === 'downloaded' && (
              <button
                type="button"
                className="btn-fetch"
                onClick={handleInstallUpdate}
                title="Restart the app to install the downloaded update"
              >
                Restart to install
              </button>
            )}
          </div>
        </section>

        <div className="config-actions">
          {confirmDiscard ? (
            // Unsaved edits: Esc/Cancel asks HERE, inside the dialog —
            // never window.confirm. "Keep editing" is the safe default and
            // receives focus; a second Esc means the same thing.
            <div className="config-discard" role="alert">
              <span className="config-discard__text">You have unsaved changes.</span>
              <button
                type="button"
                ref={keepEditingRef}
                className="btn-cancel"
                onClick={() => setConfirmDiscard(false)}
              >
                Keep editing
              </button>
              <button type="button" className="btn-danger" onClick={handleDiscardClick}>
                Discard changes
              </button>
            </div>
          ) : (
            <>
              <button type="button" ref={cancelButtonRef} className="btn-cancel" onClick={handleCancelClick}>
                Cancel
              </button>
              <button type="button" className="btn-save" onClick={handleSave}>
                Save
              </button>
            </>
          )}
        </div>
    </Modal>
  );
}
