// Config IPC: the on-disk config shape, the safeStorage crypto helpers, and
// the load-config / save-config handlers. Split out of electron/main.ts
// (PLAN.md C3) as a pure move — handler names, argument shapes and thrown
// message texts are unchanged.
import { ipcMain, safeStorage } from 'electron';
import { promises as fs } from 'fs';
// Declared once in src/types.ts, shared with the renderer and preload.
import type { AppConfig as Config } from '../../src/types';
// Leaf module under src/ so its logic is unit-testable by vitest without
// importing electron (same value-import precedent as fileKind.ts).
import { rescueDecrypt } from '../../src/utils/decryptRescue';

// On-disk shape: apiKey (and every value in apiKeys, the per-provider key
// map), plus the audio-override counterparts audioApiKey and audioApiKeys,
// are replaced with their safeStorage-encrypted form (base64) whenever
// OS-level encryption is available, so no key sits in userData/config.json
// as plaintext.
interface StoredConfig extends Omit<Config, 'apiKey' | 'apiKeys' | 'audioApiKey' | 'audioApiKeys'> {
  apiKey: string;
  apiKeyEncrypted?: boolean;
  apiKeys?: Record<string, string>;
  apiKeysEncrypted?: boolean;
  audioApiKey?: string;
  audioApiKeyEncrypted?: boolean;
  audioApiKeys?: Record<string, string>;
  audioApiKeysEncrypted?: boolean;
}

// One safeStorage scheme, four fields (vision key + per-provider map, and the
// audio-override counterparts). The paired overloads keep a declared-string
// field typed as string: StoredConfig.apiKey is declared non-optional but can
// be absent at runtime in a hand-edited config.json, so the implementations
// accept string | undefined.
function encryptValue(value: string, encryptionAvailable: boolean): string;
function encryptValue(value: string | undefined, encryptionAvailable: boolean): string | undefined;
function encryptValue(value: string | undefined, encryptionAvailable: boolean): string | undefined {
  return value && encryptionAvailable
    ? safeStorage.encryptString(value).toString('base64')
    : value;
}

function encryptMap(value: Record<string, string> | undefined, encryptionAvailable: boolean): Record<string, string> | undefined {
  if (!value || !encryptionAvailable) return value;
  return Object.fromEntries(
    Object.entries(value).map(([provider, value]) => [
      provider,
      value ? safeStorage.encryptString(value).toString('base64') : value,
    ]),
  );
}

function decryptValue(encrypted: boolean | undefined, value: string, label: string): string;
function decryptValue(encrypted: boolean | undefined, value: string | undefined, label: string): string | undefined;
function decryptValue(encrypted: boolean | undefined, value: string | undefined, label: string): string | undefined {
  if (!encrypted || !value) return value;
  if (!safeStorage.isEncryptionAvailable()) {
    throw new Error(`Stored ${label} is encrypted, but OS-level decryption is unavailable on this system.`);
  }
  return safeStorage.decryptString(Buffer.from(value, 'base64'));
}

function decryptMap(encrypted: boolean | undefined, value: Record<string, string> | undefined, label: string): Record<string, string> | undefined {
  if (!encrypted || !value) return value;
  if (!safeStorage.isEncryptionAvailable()) {
    throw new Error(`Stored ${label} are encrypted, but OS-level decryption is unavailable on this system.`);
  }
  return Object.fromEntries(
    Object.entries(value).map(([provider, value]) => [
      provider,
      value ? safeStorage.decryptString(Buffer.from(value, 'base64')) : value,
    ]),
  );
}

export function registerConfigIpc(deps: { configPath: string }): void {
  const { configPath } = deps;

  ipcMain.handle('load-config', async (): Promise<Config | null> => {
    try {
      const data = await fs.readFile(configPath, 'utf-8');
      const stored = JSON.parse(data) as StoredConfig;

      // Per-field decrypt rescue (PLAN.md R1). A keychain reset, a config.json
      // copied from another user/machine, or OS crypto going away used to make
      // ONE undecryptable credential throw out of this handler, where the
      // renderer's loadConfig() catch-all swapped the user's entire config for
      // provider defaults — output folder, model lists and saved URLs all gone.
      // Each credential now decrypts through rescueDecrypt: on failure only
      // that field is blanked ('' / {}) and its label recorded, and the label
      // list rides out on credentialsDecryptFailed so Settings can name exactly
      // what needs re-entry. Corrupt JSON / a missing file still resolve to
      // null below — those genuinely are "no usable config".
      const decryptFailures: string[] = [];
      const apiKey = rescueDecrypt(
        'API key',
        () => decryptValue(stored.apiKeyEncrypted, stored.apiKey, 'API key'),
        () => '',
        decryptFailures,
      ).value;
      const apiKeys = rescueDecrypt(
        'stored API keys',
        () => decryptMap(stored.apiKeysEncrypted, stored.apiKeys, 'API keys'),
        () => ({}),
        decryptFailures,
      ).value;

      // Audio-override credentials follow the exact same encryption scheme as
      // the vision ones above; they are separate fields, so they carry their
      // own flags — and their own rescue.
      const audioApiKey = rescueDecrypt(
        'audio API key',
        () => decryptValue(stored.audioApiKeyEncrypted, stored.audioApiKey, 'audio API key'),
        () => '',
        decryptFailures,
      ).value;
      const audioApiKeys = rescueDecrypt(
        'stored audio API keys',
        () => decryptMap(stored.audioApiKeysEncrypted, stored.audioApiKeys, 'audio API keys'),
        () => ({}),
        decryptFailures,
      ).value;

      const config: Config = { ...stored, apiKey, apiKeys, audioApiKey, audioApiKeys };
      // Only ride the field when something actually failed, so a healthy load
      // keeps the exact response shape it had before.
      if (decryptFailures.length > 0) {
        config.credentialsDecryptFailed = decryptFailures;
      }
      return config;
    } catch (error) {
      if (error instanceof SyntaxError) return null;
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
      throw error;
    }
  });

  ipcMain.handle('save-config', async (_event, config: Config): Promise<void> => {
    try {
      // Checked once, so the fields and their *Encrypted flags all agree on one
      // answer about whether OS-level encryption exists.
      const encryptionAvailable = safeStorage.isEncryptionAvailable();

      // credentialsDecryptFailed is a transient load-time signal from this
      // process to the renderer (documented in src/types.ts). The renderer
      // never sets it, but every other field below rides a wholesale
      // `{...config}` spread into config.json — so drop it here, or a stale
      // label list would persist in the file and resurrect the Settings
      // notice on the next launch even after a healthy re-save.
      const persistable: Config = { ...config };
      delete persistable.credentialsDecryptFailed;

      const toStore: StoredConfig = {
        ...persistable,
        apiKey: encryptValue(config.apiKey, encryptionAvailable),
        apiKeyEncrypted: !!(config.apiKey && encryptionAvailable),
        apiKeys: encryptMap(config.apiKeys, encryptionAvailable),
        apiKeysEncrypted: !!(config.apiKeys && encryptionAvailable),
        audioApiKey: encryptValue(config.audioApiKey, encryptionAvailable),
        audioApiKeyEncrypted: !!(config.audioApiKey && encryptionAvailable),
        audioApiKeys: encryptMap(config.audioApiKeys, encryptionAvailable),
        audioApiKeysEncrypted: !!(config.audioApiKeys && encryptionAvailable),
      };

      await fs.writeFile(configPath, JSON.stringify(toStore, null, 2), 'utf-8');
    } catch (error) {
      throw new Error(`Failed to save config: ${(error as Error).message}`, { cause: error });
    }
  });
}
