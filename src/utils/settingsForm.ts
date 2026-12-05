// Pure Settings-form logic for the D14 category-rail restructure: the rail's
// category list, the validation-error → category routing that decides which
// panel a failed Save reveals, and the form's validation rules themselves.
//
// Everything here is dependency-light (types + the '__same__' constant) so
// vitest covers it in the node environment — the same pure-leaf precedent as
// out-target.ts / livePanelMode.ts. ConfigPanel keeps calling these; no
// component re-implements the rules.
import type { AppConfig, LLMProvider } from '../types';
import type { ProviderFieldErrorKey } from '../components/ProviderFields';
import { supportsAudio as providerSupportsAudio } from '../services/providerDefaults';
import { AUDIO_SAME } from '../services/providerRecall';

/* ── The selects' option tables (moved out of ConfigPanel by D14) ───────── */

const LOCAL_PROVIDERS: AppConfig['provider'][] = ['lmstudio', 'ollama'];

// anthropic, gemini and openai are deliberately not offered here. This is a
// UI restriction only — llm.ts, PROVIDER_DEFAULTS and the CLI still support
// them fully, so `--provider anthropic`, the VITE_LLM_* env vars, and any
// config already saved with one of them keep working. Reach them through
// openai-compatible / openrouter, or add them back to this list.
const REMOTE_PROVIDERS: AppConfig['provider'][] = ['mistral', 'openai-compatible', 'openrouter'];

/** The document-provider select: locals first, then sorted remotes. */
export const PROVIDER_OPTIONS: AppConfig['provider'][] = [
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
export const AUDIO_CAPABLE_OPTIONS: AppConfig['provider'][] = PROVIDER_OPTIONS.filter(providerSupportsAudio);

/** Rail order, top to bottom (horizontal strip order on narrow screens). */
export const SETTINGS_CATEGORIES = ['documents', 'audio', 'output', 'frontmatter', 'updates'] as const;

export type SettingsCategory = (typeof SETTINGS_CATEGORIES)[number];

/** Rail button labels. D16 owns microcopy; these are the D14 names. */
export const SETTINGS_CATEGORY_LABELS: Record<SettingsCategory, string> = {
  documents: 'Documents',
  audio: 'Audio',
  output: 'Output',
  frontmatter: 'Frontmatter',
  updates: 'Updates',
};

/** ConfigPanel's shared error map (same shape it already used). */
export type SettingsFormErrors = Partial<Record<ProviderFieldErrorKey, string>>;

/**
 * Which category owns each validation error, in the order the fields appear
 * in the form — documents first (provider, API key, model, base URL), then
 * the audio trio. Output/Frontmatter/Updates have no validated fields today;
 * a new error key without an entry here routes nowhere, so adding a rule to
 * one of those categories means adding its key here (pinned by the test).
 */
const ERROR_FIELD_ORDER: ReadonlyArray<{ key: ProviderFieldErrorKey; category: SettingsCategory }> = [
  { key: 'provider', category: 'documents' },
  { key: 'apiKey', category: 'documents' },
  { key: 'model', category: 'documents' },
  { key: 'baseUrl', category: 'documents' },
  { key: 'audioApiKey', category: 'audio' },
  { key: 'audioModel', category: 'audio' },
  { key: 'audioBaseUrl', category: 'audio' },
];

/** Category a single error key belongs to (rail routing target). */
export function categoryForErrorKey(key: ProviderFieldErrorKey): SettingsCategory {
  return ERROR_FIELD_ORDER.find((entry) => entry.key === key)?.category ?? 'documents';
}

/**
 * Where a failed Save should take the user: the first error in form order,
 * as its category plus the DOM id to focus. ProviderFields builds ids as
 * idPrefix + capitalized field, so the vision keys map to their capitalized
 * legacy ids ('model' → 'Model') while the audio prefix is already lowercase
 * ('audioApiKey' → 'audioApiKey', idPrefix 'audio'). Falsy values are
 * skipped: clearError() blanks a key to '' rather than deleting it.
 */
export function firstErrorTarget(
  errors: SettingsFormErrors,
): { category: SettingsCategory; fieldId: string } | null {
  for (const { key, category } of ERROR_FIELD_ORDER) {
    if (errors[key]) {
      return { category, fieldId: category === 'documents' ? capitalize(key) : key };
    }
  }
  return null;
}

function capitalize(value: string): string {
  return value.charAt(0).toUpperCase() + value.slice(1);
}

/** Category-only view of firstErrorTarget (the rail switch on failed Save). */
export function categoryForErrors(errors: SettingsFormErrors): SettingsCategory | null {
  return firstErrorTarget(errors)?.category ?? null;
}

/** Live-form inputs validation reads (never the saved config — the form is
 *  ahead of disk mid-edit, mirroring the fetchCredentials getter's reasoning). */
export type SettingsValidationInput = {
  provider: LLMProvider | '';
  /** Raw select value on the audio side: a real provider or '__same__'. */
  audioProvider: LLMProvider | typeof AUDIO_SAME;
  /** '__same__' collapsed onto the document provider (never '__same__'). */
  effectiveAudioProvider: LLMProvider;
  vision: { model: string; apiKey: string; baseUrl: string; useApiKey: boolean };
  audio: { model: string; apiKey: string; baseUrl: string; useApiKey: boolean | undefined };
};

/**
 * The Save gate, byte-faithful to the pre-D14 ConfigPanel.validate(): audio
 * rules apply ONLY under an EXPLICIT audio provider (on '__same__' the
 * document rules already cover key/URL and an empty audio model legitimately
 * falls back to the document model), credentials/URL inherit when blank so
 * they are only unresolvable when BOTH sides are empty, and '__same__' with
 * an audio-incapable document provider is deliberately NOT an error (audio
 * conversion throws at runtime with its own message; vision-only users must
 * stay able to save).
 */
export function validateSettingsForm(input: SettingsValidationInput): SettingsFormErrors {
  const { provider, audioProvider, effectiveAudioProvider, vision, audio } = input;
  const next: SettingsFormErrors = {};

  if (!provider) next.provider = 'Provider is required';
  if (!vision.model.trim()) next.model = 'Model is required';
  if (vision.useApiKey && !vision.apiKey.trim()) next.apiKey = 'API key is required';
  if (
    (provider === 'openai-compatible' || provider === 'lmstudio' || provider === 'ollama') &&
    !vision.baseUrl.trim()
  ) {
    next.baseUrl = 'Base URL is required';
  }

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

  return next;
}
