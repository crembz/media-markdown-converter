// Pure Settings-form logic (D14): category list/labels, the error → category
// routing a failed Save follows, and the validation rules extracted verbatim
// from ConfigPanel.validate(). Node environment — no DOM, no React.
import { describe, expect, it } from 'vitest';
import {
  AUDIO_CAPABLE_OPTIONS,
  PROVIDER_OPTIONS,
  SETTINGS_CATEGORIES,
  SETTINGS_CATEGORY_LABELS,
  categoryForErrorKey,
  categoryForErrors,
  firstErrorTarget,
  validateSettingsForm,
  type SettingsFormErrors,
  type SettingsValidationInput,
} from './settingsForm';
import { supportsAudio } from '../services/providerDefaults';

const okVision = { model: 'gpt-4o', apiKey: 'k', baseUrl: 'https://x', useApiKey: true };
const okAudio = { model: 'whisper', apiKey: 'k', baseUrl: '', useApiKey: undefined };

function input(over: Partial<SettingsValidationInput> = {}): SettingsValidationInput {
  return {
    provider: 'openai-compatible',
    audioProvider: '__same__',
    effectiveAudioProvider: 'openai-compatible',
    vision: okVision,
    audio: okAudio,
    ...over,
  };
}

describe('provider option tables (moved out of ConfigPanel by D14)', () => {
  it('lists local providers first, then the sorted remotes', () => {
    expect([...PROVIDER_OPTIONS]).toEqual(['lmstudio', 'ollama', 'mistral', 'openai-compatible', 'openrouter']);
  });

  it('offers no anthropic/gemini/openai (openai-compatible/openrouter carry them)', () => {
    for (const hidden of ['anthropic', 'gemini', 'openai']) {
      expect(PROVIDER_OPTIONS).not.toContain(hidden);
    }
  });

  it('derives the audio list from the offered providers (never names an unoffered one)', () => {
    expect([...AUDIO_CAPABLE_OPTIONS]).toEqual(
      PROVIDER_OPTIONS.filter(supportsAudio),
    );
    expect(AUDIO_CAPABLE_OPTIONS).toContain('openai-compatible');
    expect(AUDIO_CAPABLE_OPTIONS).not.toContain('lmstudio');
  });
});

describe('SETTINGS_CATEGORIES / labels', () => {
  it('lists the five rail categories in display order', () => {
    expect([...SETTINGS_CATEGORIES]).toEqual(['documents', 'audio', 'output', 'frontmatter', 'updates']);
  });

  it('labels every category (no rail button renders empty)', () => {
    for (const category of SETTINGS_CATEGORIES) {
      expect(SETTINGS_CATEGORY_LABELS[category]).toBeTruthy();
    }
  });
});

describe('categoryForErrorKey', () => {
  it('routes every vision error key to documents', () => {
    for (const key of ['provider', 'apiKey', 'model', 'baseUrl'] as const) {
      expect(categoryForErrorKey(key)).toBe('documents');
    }
  });

  it('routes every audio error key to audio', () => {
    for (const key of ['audioApiKey', 'audioModel', 'audioBaseUrl'] as const) {
      expect(categoryForErrorKey(key)).toBe('audio');
    }
  });
});

describe('firstErrorTarget / categoryForErrors', () => {
  it('returns null for an empty error map', () => {
    expect(firstErrorTarget({})).toBeNull();
    expect(categoryForErrors({})).toBeNull();
  });

  it('ignores keys cleared to the empty string', () => {
    // clearError() blanks a message to '' rather than deleting the key.
    const errors: SettingsFormErrors = { model: '', audioModel: 'Audio model is required when a separate audio provider is set' };
    expect(firstErrorTarget(errors)).toEqual({ category: 'audio', fieldId: 'audioModel' });
  });

  it('prefers the first error in form order, documents before audio', () => {
    expect(
      firstErrorTarget({ audioBaseUrl: 'x', baseUrl: 'Base URL is required', model: 'Model is required' }),
    ).toEqual({ category: 'documents', fieldId: 'Model' });
  });

  it('routes within audio in field order (apiKey before model before baseUrl)', () => {
    expect(firstErrorTarget({ audioBaseUrl: 'x', audioModel: 'm', audioApiKey: 'API key is required' })).toEqual({
      category: 'audio',
      fieldId: 'audioApiKey',
    });
  });

  it('fieldId is the focusable DOM id (vision keys are capitalized, audio keys stay as-is)', () => {
    // ProviderFields builds ids as idPrefix + capitalized field: the vision
    // side uses idPrefix '' ('model' → 'Model', the legacy id), the audio
    // side's lowercase prefix already spells its own id ('audio' + 'ApiKey').
    expect(firstErrorTarget({ audioApiKey: 'API key is required' })?.fieldId).toBe('audioApiKey');
    expect(firstErrorTarget({ provider: 'Provider is required' })?.fieldId).toBe('Provider');
    expect(firstErrorTarget({ model: 'Model is required' })?.fieldId).toBe('Model');
    expect(firstErrorTarget({ baseUrl: 'Base URL is required' })?.fieldId).toBe('BaseUrl');
  });
});

describe('validateSettingsForm — documents rules', () => {
  it('passes a complete vision form with audio inherited', () => {
    expect(validateSettingsForm(input())).toEqual({});
  });

  it('demands provider, model, key and URL per the per-provider rules', () => {
    // A missing provider is its own error; the URL rule keys off the
    // provider VALUE, so the empty-select case has no baseUrl error.
    expect(validateSettingsForm(input({ provider: '' })).provider).toBe('Provider is required');

    const errors = validateSettingsForm(
      input({
        vision: { model: '  ', apiKey: '  ', baseUrl: '', useApiKey: true },
      }),
    );
    expect(errors.model).toBe('Model is required');
    expect(errors.apiKey).toBe('API key is required');
    expect(errors.baseUrl).toBe('Base URL is required');
  });

  it('skips the key rule when useApiKey is false (LM Studio style)', () => {
    expect(
      validateSettingsForm(input({ provider: 'lmstudio', vision: { ...okVision, apiKey: '', useApiKey: false } })),
    ).toEqual({});
  });

  it('requires the base URL only for openai-compatible, lmstudio and ollama', () => {
    for (const provider of ['lmstudio', 'ollama', 'openai-compatible'] as const) {
      expect(validateSettingsForm(input({ provider, effectiveAudioProvider: provider, vision: { ...okVision, baseUrl: '' } })).baseUrl)
        .toBe('Base URL is required');
    }
    for (const provider of ['mistral', 'openrouter'] as const) {
      expect(validateSettingsForm(input({ provider, effectiveAudioProvider: provider, vision: { ...okVision, baseUrl: '' } }))).toEqual({});
    }
  });

  it('does NOT apply audio rules while on the __same__ sentinel', () => {
    const errors = validateSettingsForm(
      input({ audio: { model: '', apiKey: '', baseUrl: '', useApiKey: undefined } }),
    );
    expect(errors).toEqual({});
  });
});

describe('validateSettingsForm — explicit audio provider rules', () => {
  const explicit = { audioProvider: 'openai-compatible' as const };

  it('requires the audio model when audio runs on its own server', () => {
    expect(validateSettingsForm(input({ ...explicit, audio: { ...okAudio, model: ' ' } })).audioModel)
      .toBe('Audio model is required when a separate audio provider is set');
  });

  it('audio base URL is unresolvable only when BOTH sides are blank', () => {
    expect(validateSettingsForm(input({ ...explicit, audio: { ...okAudio, baseUrl: '' } }))).toEqual({});
    expect(
      validateSettingsForm(input({ ...explicit, vision: { ...okVision, baseUrl: '  ' }, audio: { ...okAudio, baseUrl: '' } })).audioBaseUrl,
    ).toBe('Base URL is required');
  });

  it('audio credentials inherit: a key is demanded only when neither side has one', () => {
    expect(validateSettingsForm(input({ ...explicit, audio: { ...okAudio, apiKey: '' } }))).toEqual({});
    expect(
      validateSettingsForm(input({ ...explicit, vision: { ...okVision, apiKey: '  ' }, audio: { ...okAudio, apiKey: '' } })).audioApiKey,
    ).toBe('API key is required');
  });

  it('audioUseApiKey ?? useApiKey decides whether a key is needed at all', () => {
    expect(validateSettingsForm(input({ ...explicit, vision: { ...okVision, apiKey: '', useApiKey: false }, audio: { ...okAudio, apiKey: '' } })))
      .toEqual({});
    expect(
      validateSettingsForm(input({ ...explicit, vision: { ...okVision, apiKey: '', useApiKey: false }, audio: { ...okAudio, apiKey: ' ', useApiKey: true } })).audioApiKey,
    ).toBe('API key is required');
  });

  it('audio errors route to the audio rail category', () => {
    expect(categoryForErrors(validateSettingsForm(input({ ...explicit, audio: { ...okAudio, model: '' } })))).toBe('audio');
  });
});
