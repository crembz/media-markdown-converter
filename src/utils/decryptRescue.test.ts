import { describe, expect, it } from 'vitest';
import { rescueDecrypt } from './decryptRescue';

// The rescue decision behind electron/main.ts load-config (PLAN.md R1): a
// safeStorage decrypt failure must blank only the offending credential and
// name it, never take the whole config down with it.

describe('rescueDecrypt', () => {
  it('passes the decrypted value through untouched on success', () => {
    const failed: string[] = [];
    const result = rescueDecrypt('API key', () => 'sk-secret', () => '', failed);
    expect(result.value).toBe('sk-secret');
    expect(result.failed).toBe(false);
    expect(failed).toEqual([]);
  });

  it('blanks the field and records the label when the thunk throws', () => {
    const failed: string[] = [];
    const result = rescueDecrypt(
      'API key',
      () => {
        throw new Error('Stored API key is encrypted, but OS-level decryption is unavailable.');
      },
      () => '',
      failed,
    );
    expect(result.value).toBe('');
    expect(result.failed).toBe(true);
    expect(failed).toEqual(['API key']);
  });

  it('accumulates labels across fields, in failure order, keeping successes', () => {
    const failed: string[] = [];
    const boom = (): string => {
      throw new Error('keychain reset');
    };
    const boomMap = (): Record<string, string> => {
      throw new Error('keychain reset');
    };
    const apiKey = rescueDecrypt('API key', boom, () => '', failed);
    const apiKeys = rescueDecrypt(
      'stored API keys',
      () => ({ openai: 'sk-a' }),
      () => ({}),
      failed,
    );
    const audioApiKey = rescueDecrypt('audio API key', boom, () => '', failed);
    const audioApiKeys = rescueDecrypt('stored audio API keys', boomMap, () => ({}), failed);

    expect(apiKey.value).toBe('');
    expect(apiKeys.value).toEqual({ openai: 'sk-a' });
    expect(audioApiKey.value).toBe('');
    expect(audioApiKeys.value).toEqual({});
    expect(failed).toEqual(['API key', 'audio API key', 'stored audio API keys']);
  });

  it('passes empty/absent decrypted values through without failing', () => {
    // decryptValue/decryptMap early-return on falsy values, so a config
    // with blank credentials must never trip the rescue or show the notice.
    const failed: string[] = [];
    const empty = rescueDecrypt('API key', () => '', () => 'SHOULD NOT BE USED', failed);
    const absent = rescueDecrypt(
      'stored API keys',
      (): Record<string, string> | undefined => undefined,
      () => ({}),
      failed,
    );
    expect(empty.value).toBe('');
    expect(empty.failed).toBe(false);
    expect(absent.value).toBeUndefined();
    expect(absent.failed).toBe(false);
    expect(failed).toEqual([]);
  });

  it('hands out a fresh blank per failure so map fields never alias', () => {
    const failed: string[] = [];
    const boom = (): Record<string, string> => {
      throw new Error('no OS crypto');
    };
    const blankMap = (): Record<string, string> => ({});
    const vision = rescueDecrypt('stored API keys', boom, blankMap, failed);
    const audio = rescueDecrypt('stored audio API keys', boom, blankMap, failed);

    expect(vision.value).toEqual({});
    expect(vision.value).not.toBe(audio.value);
    vision.value.openai = 'sk-new';
    expect(audio.value).toEqual({});
  });
});
