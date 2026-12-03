import { describe, expect, it } from 'vitest';
import type { AppConfig } from '../types';
import {
  AUDIO_RULES,
  AUDIO_SAME,
  VISION_RULES,
  audioSavePatch,
  effectiveAudioProviderKey,
  resolveRecall,
  seedAudioDefaults,
  seedAudioFromConfig,
  seedVisionDefaults,
  seedVisionFromConfig,
  visionSavePatch,
  type RecallMaps,
  type RecallValues,
} from './providerRecall';

/** A minimal config with everything required; overrides layered per test. */
function configWith(overrides: Partial<AppConfig> = {}): AppConfig {
  return {
    provider: 'openai',
    model: 'gpt-4o',
    apiKey: 'sk-doc',
    baseUrl: 'https://api.openai.com',
    useApiKey: true,
    availableModels: [],
    ...overrides,
  };
}

function maps(overrides: Partial<RecallMaps> = {}): RecallMaps {
  return { models: {}, keys: {}, urls: {}, ...overrides };
}

function values<U extends boolean | undefined = boolean>(overrides: Partial<RecallValues<U>> = {}): RecallValues<U> {
  return { model: 'm', apiKey: 'k', baseUrl: 'u', useApiKey: true, ...overrides } as RecallValues<U>;
}

describe('effectiveAudioProviderKey', () => {
  it("collapses the '__same__' sentinel onto the document provider", () => {
    expect(effectiveAudioProviderKey(AUDIO_SAME, 'openai')).toBe('openai');
    expect(effectiveAudioProviderKey(AUDIO_SAME, 'lmstudio')).toBe('lmstudio');
  });

  it('keeps an explicit audio provider as its own map key', () => {
    expect(effectiveAudioProviderKey('openai-compatible', 'openai')).toBe('openai-compatible');
  });

  it("maps '__same__' to an audio-incapable document provider without erroring (escape hatch)", () => {
    // lmstudio cannot transcribe, but the effective key is still what the
    // resolver would pick — the "does not support audio" gate is a separate
    // concern and validate() deliberately does not reject this combination.
    expect(effectiveAudioProviderKey(AUDIO_SAME, 'lmstudio')).toBe('lmstudio');
    expect(effectiveAudioProviderKey('lmstudio', 'openai')).toBe('lmstudio');
  });
});

describe('resolveRecall — vision rules', () => {
  it('model always falls back to the provider default when nothing is remembered', () => {
    const out = resolveRecall('openai', maps(), VISION_RULES, values({ model: 'leftover' }));
    expect(out.model).toBe('gpt-4o');
  });

  it('model prefers the remembered value over the default', () => {
    const out = resolveRecall(
      'openai',
      maps({ models: { openai: 'gpt-4o-mini' } }),
      VISION_RULES,
      values(),
    );
    expect(out.model).toBe('gpt-4o-mini');
  });

  it("a remembered empty model falls through to the default ('||', not '??')", () => {
    const out = resolveRecall('openai', maps({ models: { openai: '' } }), VISION_RULES, values());
    expect(out.model).toBe('gpt-4o');
  });

  it('apiKey recalls per provider, or blanks when none was ever entered', () => {
    const recalled = resolveRecall(
      'openai',
      maps({ keys: { openai: 'sk-old' } }),
      VISION_RULES,
      values({ apiKey: 'sk-typed' }),
    );
    expect(recalled.apiKey).toBe('sk-old');
    const blanked = resolveRecall('mistral', maps({ keys: { openai: 'sk-old' } }), VISION_RULES, values());
    expect(blanked.apiKey).toBe('');
  });

  it('baseUrl keeps the provider default when nothing was remembered (only-if-remembered)', () => {
    const out = resolveRecall('mistral', maps(), VISION_RULES, values({ baseUrl: 'https://typed' }));
    expect(out.baseUrl).toBe('https://api.mistral.ai/v1');
  });

  it('baseUrl prefers the remembered value over the default', () => {
    const out = resolveRecall(
      'lmstudio',
      maps({ urls: { lmstudio: 'http://box:1234/v1' } }),
      VISION_RULES,
      values(),
    );
    expect(out.baseUrl).toBe('http://box:1234/v1');
  });

  it('a remembered empty baseUrl falls through to the default (truthy check, not presence)', () => {
    const out = resolveRecall(
      'lmstudio',
      maps({ urls: { lmstudio: '' } }),
      VISION_RULES,
      values(),
    );
    expect(out.baseUrl).toBe('http://localhost:1234/v1');
  });

  it('useApiKey comes from the provider default, never from recall or the live value', () => {
    const toKeyless = resolveRecall(
      'lmstudio',
      maps({ keys: { lmstudio: 'sk-remembered' } }),
      VISION_RULES,
      values({ useApiKey: true }),
    );
    expect(toKeyless.useApiKey).toBe(false);
    const toKeyed = resolveRecall('openai', maps(), VISION_RULES, values<boolean | undefined>({ useApiKey: false }));
    expect(toKeyed.useApiKey).toBe(true);
  });
});

describe('resolveRecall — audio rules', () => {
  it('model falls back to the provider audioModel default, or empty string', () => {
    const defaulted = resolveRecall('openai', maps(), AUDIO_RULES, values());
    expect(defaulted.model).toBe('gpt-4o-audio-preview');
    // openai-compatible has no audioModel default (and never a vision guess).
    const none = resolveRecall('openai-compatible', maps(), AUDIO_RULES, values({ model: 'whisper' }));
    expect(none.model).toBe('');
  });

  it('credentials fall back to BLANK (= inherit), never to the document value or a default', () => {
    const out = resolveRecall('openai', maps(), AUDIO_RULES, values({ apiKey: 'typed', baseUrl: 'typed' }));
    expect(out.apiKey).toBe('');
    expect(out.baseUrl).toBe('');
  });

  it('credentials prefer the remembered audio value under the effective provider key', () => {
    const out = resolveRecall(
      'mistral',
      maps({ keys: { mistral: 'audio-key' }, urls: { mistral: 'https://audio.example' } }),
      AUDIO_RULES,
      values(),
    );
    expect(out.apiKey).toBe('audio-key');
    expect(out.baseUrl).toBe('https://audio.example');
  });

  it('useApiKey is a pass-through: provider switches leave it untouched (incl. undefined)', () => {
    const inherit = resolveRecall('openai', maps(), AUDIO_RULES, values<boolean | undefined>({ useApiKey: undefined }));
    expect(inherit.useApiKey).toBeUndefined();
    const set = resolveRecall('mistral', maps(), AUDIO_RULES, values({ useApiKey: false }));
    expect(set.useApiKey).toBe(false);
  });
});

describe('seedVisionFromConfig — legacy flat-field seeding', () => {
  it('seeds flat model/apiKey/baseUrl into the maps under config.provider', () => {
    const seed = seedVisionFromConfig(
      configWith({ provider: 'openrouter', model: 'vision-m', apiKey: 'sk-flat', baseUrl: 'https://flat' }),
    );
    expect(seed.maps.models).toEqual({ openrouter: 'vision-m' });
    expect(seed.maps.keys).toEqual({ openrouter: 'sk-flat' });
    expect(seed.maps.urls).toEqual({ openrouter: 'https://flat' });
    expect(seed.values).toEqual({
      model: 'vision-m',
      apiKey: 'sk-flat',
      baseUrl: 'https://flat',
      useApiKey: true,
    });
  });

  it('an existing map entry wins over the flat field, for the maps AND the visible field', () => {
    const seed = seedVisionFromConfig(
      configWith({
        model: 'flat-model',
        apiKey: 'flat-key',
        modelsByProvider: { openai: 'mapped-model' },
        apiKeys: { openai: 'mapped-key' },
      }),
    );
    expect(seed.maps.models.openai).toBe('mapped-model');
    expect(seed.maps.keys.openai).toBe('mapped-key');
    expect(seed.values.model).toBe('mapped-model');
    expect(seed.values.apiKey).toBe('mapped-key');
  });

  it('seeding under config.provider only — other providers keep their own entries', () => {
    const seed = seedVisionFromConfig(
      configWith({ provider: 'mistral', model: 'm2', modelsByProvider: { openai: 'gpt-4o' } }),
    );
    expect(seed.maps.models).toEqual({ openai: 'gpt-4o', mistral: 'm2' });
    expect(seed.values.model).toBe('m2');
  });

  it('a blank flat field does not seed over nothing (no empty-string entries)', () => {
    const seed = seedVisionFromConfig(configWith({ apiKey: '', baseUrl: '' }));
    expect(seed.maps.keys).toEqual({});
    expect(seed.maps.urls).toEqual({});
    expect(seed.values.apiKey).toBe('');
  });

  it('hydrates the sorted availableModels list', () => {
    const seed = seedVisionFromConfig(configWith({ availableModels: ['b-model', 'A-model'] }));
    expect(seed.list).toEqual(['A-model', 'b-model']);
  });
});

describe('seedAudioFromConfig — effective key + inherit-preserving fields', () => {
  it('seeds under config.audioProvider when set', () => {
    const seed = seedAudioFromConfig(
      configWith({
        audioProvider: 'openai-compatible',
        audioModel: 'whisper-1',
        audioApiKey: 'audio-key',
        audioBaseUrl: 'https://audio.example',
      }),
    );
    expect(seed.maps.models).toEqual({ 'openai-compatible': 'whisper-1' });
    // The flat DOCUMENT key seeds the map (today's mount-effect behavior);
    // the explicit audioApiKey surfaces in the field, not the map.
    expect(seed.maps.keys).toEqual({ 'openai-compatible': 'sk-doc' });
    expect(seed.maps.urls).toEqual({ 'openai-compatible': 'https://api.openai.com' });
    expect(seed.values).toEqual({
      model: 'whisper-1',
      apiKey: 'audio-key',
      baseUrl: 'https://audio.example',
      useApiKey: undefined,
    });
  });

  it('seeds a PRE-SPLIT config (no audioProvider) under the DOCUMENT provider', () => {
    const seed = seedAudioFromConfig(configWith({ audioModel: 'legacy-audio' }));
    expect(seed.maps.models).toEqual({ openai: 'legacy-audio' });
    expect(seed.values.model).toBe('legacy-audio');
  });

  it('falls back to the effective provider audioModel default when no audioModel was saved', () => {
    const docSide = seedAudioFromConfig(configWith({ audioModel: undefined }));
    expect(docSide.maps.models).toEqual({ openai: 'gpt-4o-audio-preview' });
    expect(docSide.values.model).toBe('gpt-4o-audio-preview');
    // An EXPLICIT provider without an audioModel default gets no vision guess.
    const explicit = seedAudioFromConfig(
      configWith({ audioProvider: 'openai-compatible', audioModel: undefined }),
    );
    expect(explicit.maps.models).toEqual({});
    expect(explicit.values.model).toBe('');
  });

  it('the seeded flat document key stays MAP-ONLY: the field shows blank = inherit', () => {
    const seed = seedAudioFromConfig(configWith({ apiKey: 'sk-doc', audioApiKey: undefined }));
    // Map seeded so switching away and back still recalls it...
    expect(seed.maps.keys).toEqual({ openai: 'sk-doc' });
    // ...but pre-filling the field would snapshot the inheritance into an
    // override, so the field stays blank.
    expect(seed.values.apiKey).toBe('');
  });

  it('an explicitly saved audioApiKey surfaces in the field (and beats a map entry)', () => {
    const seed = seedAudioFromConfig(
      configWith({
        apiKey: 'sk-doc',
        audioApiKey: 'audio-explicit',
        audioApiKeys: { openai: 'audio-mapped' },
      }),
    );
    // The map is NOT re-seeded (entry exists) — and the field reads the
    // explicit flat audioApiKey, not the seeded map.
    expect(seed.maps.keys).toEqual({ openai: 'audio-mapped' });
    expect(seed.values.apiKey).toBe('audio-explicit');
  });

  it('the seeded flat document URL stays map-only; explicit audioBaseUrl surfaces', () => {
    const inherit = seedAudioFromConfig(configWith({ baseUrl: 'https://doc', audioBaseUrl: undefined }));
    expect(inherit.maps.urls).toEqual({ openai: 'https://doc' });
    expect(inherit.values.baseUrl).toBe('');
    const explicit = seedAudioFromConfig(
      configWith({ audioBaseUrl: 'https://audio', audioBaseUrls: { openai: 'https://mapped' } }),
    );
    expect(explicit.values.baseUrl).toBe('https://audio');
  });

  it('audioUseApiKey passes through (undefined stays undefined so inheritance fires)', () => {
    expect(seedAudioFromConfig(configWith()).values.useApiKey).toBeUndefined();
    const set = seedAudioFromConfig(configWith({ audioUseApiKey: false }));
    expect(set.values.useApiKey).toBe(false);
  });
});

describe('seed defaults (config === null branch)', () => {
  it('vision shows the provider defaults with blank key and empty maps', () => {
    const seed = seedVisionDefaults('openai');
    expect(seed.maps).toEqual({ models: {}, keys: {}, urls: {} });
    expect(seed.values).toEqual({
      model: 'gpt-4o',
      apiKey: '',
      baseUrl: 'https://api.openai.com',
      useApiKey: true,
    });
    expect(seed.list).toEqual([]);
  });

  it("audio gets only the audio model default — blank credentials, useApiKey undefined", () => {
    const seed = seedAudioDefaults('openai');
    expect(seed.values).toEqual({
      model: 'gpt-4o-audio-preview',
      apiKey: '',
      baseUrl: '',
      useApiKey: undefined,
    });
  });

  it('a provider without an audioModel default seeds an empty audio model', () => {
    expect(seedAudioDefaults('lmstudio').values.model).toBe('');
  });
});

describe('visionSavePatch', () => {
  const patch = () =>
    visionSavePatch(values({ model: 'gpt-4o-mini', apiKey: 'sk-x', baseUrl: 'https://x' }), maps({ keys: { mistral: 'other' } }), 'openai', ['a']);

  it('always writes its three maps with the current values filed under the provider', () => {
    const p = patch();
    expect(p.apiKeys).toEqual({ mistral: 'other', openai: 'sk-x' });
    expect(p.baseUrls).toEqual({ openai: 'https://x' });
    expect(p.modelsByProvider).toEqual({ openai: 'gpt-4o-mini' });
  });

  it('saves raw (untrimmed) strings and the fetch list', () => {
    const p = visionSavePatch(values({ model: ' padded ', apiKey: ' ' }), maps(), 'openai', ['m1']);
    expect(p.model).toBe(' padded ');
    expect(p.apiKey).toBe(' ');
    expect(p.availableModels).toEqual(['m1']);
  });
});

describe('audioSavePatch — blank means OMITTED, never empty string', () => {
  function audioPatch(overrides: Partial<RecallValues<boolean | undefined>> = {}, list: string[] = []) {
    return audioSavePatch(
      values(overrides) as RecallValues<boolean | undefined>,
      maps(),
      'openai-compatible',
      list,
    );
  }

  it('trims and omits blank model/key/url (undefined, and absent after JSON round-trip)', () => {
    const p = audioPatch({ model: '  ', apiKey: ' ', baseUrl: '' });
    expect(p.audioModel).toBeUndefined();
    expect(p.audioApiKey).toBeUndefined();
    expect(p.audioBaseUrl).toBeUndefined();
    const roundTripped = JSON.parse(JSON.stringify(p)) as Record<string, unknown>;
    expect('audioModel' in roundTripped).toBe(false);
    expect('audioApiKey' in roundTripped).toBe(false);
    expect('audioBaseUrl' in roundTripped).toBe(false);
  });

  it('a non-blank credential is saved trimmed (a real override)', () => {
    const p = audioPatch({ model: ' whisper-1 ', apiKey: ' sk-a ' });
    expect(p.audioModel).toBe('whisper-1');
    expect(p.audioApiKey).toBe('sk-a');
  });

  it('maps are keyed by the EFFECTIVE provider, never the sentinel', () => {
    const p = audioSavePatch(
      values({ model: 'm', apiKey: 'k', baseUrl: 'u' }) as RecallValues<boolean | undefined>,
      maps({ keys: { mistral: 'keep' } }),
      'openai',
      [],
    );
    expect(p.audioApiKeys).toEqual({ mistral: 'keep', openai: 'k' });
    expect(p.audioBaseUrls).toEqual({ openai: 'u' });
    expect(p.audioModelsByProvider).toEqual({ openai: 'm' });
    expect('__same__' in (p.audioApiKeys || {})).toBe(false);
  });

  it('drops the fetched audio list when the effective provider cannot transcribe', () => {
    const supported = audioSavePatch(values() as RecallValues<boolean | undefined>, maps(), 'openai', ['whisper']);
    expect(supported.audioModels).toEqual(['whisper']);
    const unsupported = audioSavePatch(values() as RecallValues<boolean | undefined>, maps(), 'lmstudio', ['whisper']);
    expect(unsupported.audioModels).toEqual([]);
  });

  it('audioUseApiKey passes through untouched, undefined included', () => {
    expect(audioPatch({ useApiKey: undefined }).audioUseApiKey).toBeUndefined();
    expect(audioPatch({ useApiKey: false }).audioUseApiKey).toBe(false);
  });
});

describe('save round-trip (config -> seed -> patch)', () => {
  it('re-emits a pre-split config with audio overrides ABSENT, never empty strings', () => {
    const saved = configWith();
    const vSeed = seedVisionFromConfig(saved);
    const aSeed = seedAudioFromConfig(saved);
    const patch = {
      ...visionSavePatch(vSeed.values, vSeed.maps, saved.provider, vSeed.list),
      audioProvider: undefined,
      ...audioSavePatch(aSeed.values, aSeed.maps, 'openai', aSeed.list),
      outputFolder: saved.outputFolder || undefined,
    };
    const onDisk = JSON.parse(JSON.stringify(patch)) as Record<string, unknown>;
    expect(onDisk.provider).toBe('openai');
    expect(onDisk.model).toBe('gpt-4o');
    expect('audioProvider' in onDisk).toBe(false);
    expect('audioApiKey' in onDisk).toBe(false);
    expect('audioBaseUrl' in onDisk).toBe(false);
    expect('audioUseApiKey' in onDisk).toBe(false);
    // Pre-split behaviour: the mount effect put the effective provider's
    // audioModel default into the field, so a plain save persists it —
    // matching the pre-extraction handleSave byte-for-byte in shape.
    expect(onDisk.audioModel).toBe('gpt-4o-audio-preview');
    expect(onDisk.apiKeys).toEqual({ openai: 'sk-doc' });
  });

  it('re-seeding the emitted payload reproduces an identical save (idempotent)', () => {
    const saved = configWith({ audioProvider: 'mistral', audioApiKey: 'audio-key' });
    const first = audioSavePatch(
      seedAudioFromConfig(saved).values,
      seedAudioFromConfig(saved).maps,
      'mistral',
      ['whisper'],
    );
    const stored = JSON.parse(JSON.stringify({ ...saved, ...first })) as AppConfig;
    const secondSeed = seedAudioFromConfig(stored);
    const second = audioSavePatch(secondSeed.values, secondSeed.maps, 'mistral', secondSeed.list);
    expect(JSON.parse(JSON.stringify(second))).toEqual(JSON.parse(JSON.stringify(first)));
    // the explicit audio key survives the round trip as a real override
    expect(second.audioApiKey).toBe('audio-key');
  });
});
