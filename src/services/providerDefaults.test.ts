import { describe, expect, it } from 'vitest';
import type { AppConfig, LLMProvider } from '../types';
import {
  PROVIDER_DEFAULTS,
  concurrencyFor,
  resolveAudioSettings,
  resolveVisionSettings,
  supportsAudio,
} from './providerDefaults';

/** A minimal, fully-vision config; audio overrides are layered in per test. */
function configWith(overrides: Partial<AppConfig> = {}): AppConfig {
  return {
    provider: 'openai',
    model: 'gpt-4o',
    apiKey: 'vision-key',
    baseUrl: 'https://api.openai.com',
    useApiKey: true,
    availableModels: [],
    ...overrides,
  };
}

describe('supportsAudio', () => {
  it('accepts openai-compatible, whose servers can serve /audio/transcriptions', () => {
    expect(supportsAudio('openai-compatible')).toBe(true);
  });

  it('accepts the hosted providers with transcription APIs', () => {
    for (const provider of ['openai', 'gemini', 'mistral', 'openrouter']) {
      expect(supportsAudio(provider)).toBe(true);
    }
  });

  it('rejects providers without an audio client path', () => {
    // lmstudio/ollama users select openai-compatible as the audio provider to
    // hit the same server; anthropic has no transcription API at all.
    expect(supportsAudio('lmstudio')).toBe(false);
    expect(supportsAudio('ollama')).toBe(false);
    expect(supportsAudio('anthropic')).toBe(false);
  });
});

describe('resolveVisionSettings', () => {
  it('passes the main fields through untouched', () => {
    const config = configWith({ audioProvider: 'lmstudio', audioModel: 'whisper-1' });
    expect(resolveVisionSettings(config)).toEqual({
      provider: 'openai',
      model: 'gpt-4o',
      apiKey: 'vision-key',
      baseUrl: 'https://api.openai.com',
      useApiKey: true,
    });
  });

  it('ignores audio overrides entirely — they never leak into vision', () => {
    const config = configWith({ audioApiKey: 'audio-key', audioBaseUrl: 'http://localhost:1234/v1' });
    const vision = resolveVisionSettings(config);
    expect(vision.apiKey).toBe('vision-key');
    expect(vision.baseUrl).toBe('https://api.openai.com');
  });
});

describe('resolveAudioSettings without an explicit audioProvider', () => {
  it('inherits provider, credentials, and useApiKey from the vision side', () => {
    const audio = resolveAudioSettings(configWith());
    expect(audio).toEqual({
      provider: 'openai',
      model: 'gpt-4o',
      apiKey: 'vision-key',
      baseUrl: 'https://api.openai.com',
      useApiKey: true,
    });
  });

  it('falls back to the vision model when audioModel is unset or empty', () => {
    expect(resolveAudioSettings(configWith()).model).toBe('gpt-4o');
    expect(resolveAudioSettings(configWith({ audioModel: '' })).model).toBe('gpt-4o');
  });

  it('prefers an explicit audioModel on the same provider', () => {
    expect(resolveAudioSettings(configWith({ audioModel: 'gpt-4o-audio-preview' })).model).toBe(
      'gpt-4o-audio-preview',
    );
  });

  it('prefers explicit audio credentials over the vision ones', () => {
    const audio = resolveAudioSettings(
      configWith({ audioApiKey: 'audio-key', audioBaseUrl: 'http://localhost:1234/v1' }),
    );
    expect(audio.apiKey).toBe('audio-key');
    expect(audio.baseUrl).toBe('http://localhost:1234/v1');
  });

  it('treats blank audio credentials as inherit, not override', () => {
    // ConfigPanel omits blank audio fields when saving, so '' can only come
    // from a hand-edited config — inheriting keeps that harmless.
    const audio = resolveAudioSettings(configWith({ audioApiKey: '', audioBaseUrl: '' }));
    expect(audio.apiKey).toBe('vision-key');
    expect(audio.baseUrl).toBe('https://api.openai.com');
  });

  it('lets audioUseApiKey flip keyless-ness independently of vision', () => {
    // Vision needs a key, a local audio server on the same config does not.
    const audio = resolveAudioSettings(configWith({ audioUseApiKey: false }));
    expect(audio.useApiKey).toBe(false);
    // And the reverse: explicit true overrides a keyless vision provider.
    expect(
      resolveAudioSettings(configWith({ useApiKey: false, audioUseApiKey: true })).useApiKey,
    ).toBe(true);
  });

  it('inherits useApiKey when audioUseApiKey is absent', () => {
    expect(resolveAudioSettings(configWith({ useApiKey: false })).useApiKey).toBe(false);
  });
});

describe('resolveAudioSettings with an explicit audioProvider', () => {
  it('uses the audio provider rather than the vision one', () => {
    const audio = resolveAudioSettings(configWith({ audioProvider: 'openai-compatible' }));
    expect(audio.provider).toBe('openai-compatible');
  });

  it('does not fall back to the vision model when audioModel is unset or empty', () => {
    // A vision model id is meaningless on a different server; better an empty
    // model the caller can complain about than a silently wrong request.
    const base = { audioProvider: 'lmstudio' } as const;
    expect(resolveAudioSettings(configWith({ ...base })).model).toBe('');
    expect(resolveAudioSettings(configWith({ ...base, audioModel: '' })).model).toBe('');
  });

  it('still prefers an explicit audioModel', () => {
    const audio = resolveAudioSettings(
      configWith({ audioProvider: 'openai-compatible', audioModel: 'whisper-1' }),
    );
    expect(audio.model).toBe('whisper-1');
  });

  it('inherits vision credentials when the audio ones are blank or absent', () => {
    // Same-server setups (e.g. provider openai, audioProvider openai-compatible
    // against api.openai.com) should not need to repeat the key.
    const audio = resolveAudioSettings(
      configWith({ audioProvider: 'openai-compatible', audioApiKey: '', audioBaseUrl: '' }),
    );
    expect(audio.apiKey).toBe('vision-key');
    expect(audio.baseUrl).toBe('https://api.openai.com');
  });

  it('combines every override into a fully independent audio target', () => {
    const audio = resolveAudioSettings({
      ...configWith(),
      audioProvider: 'openai-compatible',
      audioModel: 'whisper-1',
      audioApiKey: 'audio-key',
      audioBaseUrl: 'http://localhost:1234/v1',
      audioUseApiKey: false,
    });
    expect(audio).toEqual({
      provider: 'openai-compatible',
      model: 'whisper-1',
      apiKey: 'audio-key',
      baseUrl: 'http://localhost:1234/v1',
      useApiKey: false,
    });
  });
});

describe('concurrencyFor', () => {
  it('allows 3 in-flight files against every hosted provider', () => {
    for (const provider of ['openai', 'anthropic', 'gemini', 'mistral', 'openrouter'] as const) {
      expect(concurrencyFor(provider)).toBe(3);
    }
  });

  it('keeps single-GPU self-hosted servers serial', () => {
    // One model resident in VRAM: concurrent files only queue behind each
    // other (or offload/OOM), so batch concurrency buys nothing there.
    for (const provider of ['lmstudio', 'ollama', 'openai-compatible'] as const) {
      expect(concurrencyFor(provider)).toBe(1);
    }
  });

  it('classifies every provider in the defaults table', () => {
    // A provider added to PROVIDER_DEFAULTS without being classified here
    // would silently default to serial (or worse, hosted fan-out); the only
    // legal values are the two the plan defines.
    const providers = Object.keys(PROVIDER_DEFAULTS) as LLMProvider[];
    expect(providers.length).toBeGreaterThanOrEqual(8);
    for (const provider of providers) {
      expect([1, 3]).toContain(concurrencyFor(provider));
    }
  });
});
