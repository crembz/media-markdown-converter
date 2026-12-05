// The renderer's config entry point has two branches: the env branch (a
// complete VITE_LLM_* block, see .env.example) and the file branch, which reads
// config.json through window.electronAPI.loadConfig(). The Settings-only
// contract fields — customInstructions, audioCustomInstructions, outputMode,
// frontmatter — deliberately have NO env var, so the file branch is the only
// path that can deliver them. Drop one there and the setting silently stops
// working after a restart even though config.json still holds it, which is
// exactly the failure this suite pins.
//
// vitest runs in a node environment (vitest.config.ts), so `window` is stubbed
// per test with vi.stubGlobal — the same shape llm.test.ts uses — and
// vi.stubEnv drives the env branch (it writes process.env AND import.meta.env).
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AppConfig } from '../types';
import { loadConfig } from './config';

/**
 * A stored config.json for the tests: `provider` is the only field loadConfig
 * requires before it takes the file branch, everything else is optional so each
 * case can carry precisely the fields it is about.
 */
type StoredFixture = Partial<AppConfig> & Pick<AppConfig, 'provider'>;

/** Stub the IPC-backed file read; returns the spy so a test can assert on it. */
function stubFileConfig(stored: StoredFixture | null) {
  const loadConfigIpc = vi.fn(async () => stored as AppConfig | null);
  vi.stubGlobal('window', { electronAPI: { loadConfig: loadConfigIpc } });
  return loadConfigIpc;
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe('loadConfig — file branch passthrough of the Settings-only fields', () => {
  it('passes customInstructions, audioCustomInstructions, outputMode and frontmatter through', async () => {
    stubFileConfig({
      provider: 'openai',
      model: 'gpt-4o',
      customInstructions: 'Render tables as markdown tables.',
      audioCustomInstructions: 'The interviewer is called Mara.',
      outputMode: 'source',
      frontmatter: { enabled: true, source: true, model: false, date: true },
      watchFolder: '/scans/incoming',
      appearance: 'light',
    });

    const { config } = await loadConfig();

    expect(config?.customInstructions).toBe('Render tables as markdown tables.');
    expect(config?.audioCustomInstructions).toBe('The interviewer is called Mara.');
    expect(config?.outputMode).toBe('source');
    expect(config?.frontmatter).toEqual({ enabled: true, source: true, model: false, date: true });
    // Lane G regression: watchFolder was missing from the whitelist for a
    // whole wave — Settings saved it, IPC kept it, loadConfig dropped it.
    expect(config?.watchFolder).toBe('/scans/incoming');
    // D7: appearance rides the same whitelist — dropped here it would reset
    // to 'system' on every load and the Settings select would lie.
    expect(config?.appearance).toBe('light');
  });

  it('leaves all four undefined when an older config.json has none (zero migration)', async () => {
    stubFileConfig({ provider: 'openai', model: 'gpt-4o' });

    const { config } = await loadConfig();

    // Not '', not 'fixed', not { enabled: false }: every reader treats
    // undefined as "today's behavior", so normalising here would turn "unset"
    // into an explicit choice the Settings UI could never clear again.
    expect(config?.customInstructions).toBeUndefined();
    expect(config?.audioCustomInstructions).toBeUndefined();
    expect(config?.outputMode).toBeUndefined();
    expect(config?.frontmatter).toBeUndefined();
    expect(config?.watchFolder).toBeUndefined();
    // D7: absent stays absent — it must NOT normalise to 'system' here, or
    // the first Save would persist a value the form never showed as chosen.
    expect(config?.appearance).toBeUndefined();
  });

  it('hands a partial frontmatter object back untouched — no field defaults injected', async () => {
    stubFileConfig({ provider: 'openai', frontmatter: { enabled: true } });

    const { config } = await loadConfig();

    expect(config?.frontmatter).toEqual({ enabled: true });
  });

  it('passes an explicitly blank instruction string through verbatim', async () => {
    // Blanking/omission is the Settings form's rule (its toPatch omits blanks so
    // inheritance stays unambiguous); loadConfig is a straight passthrough, so
    // a hand-edited config.json value is never rewritten on the way in.
    stubFileConfig({ provider: 'openai', customInstructions: '' });

    const { config } = await loadConfig();

    expect(config?.customInstructions).toBe('');
  });

  it('does not disturb the pre-existing file-branch fields', async () => {
    stubFileConfig({ provider: 'openai', outputMode: 'source' });

    const { config } = await loadConfig();

    expect(config?.provider).toBe('openai');
    expect(config?.outputFolder).toBe('');
    expect(config?.apiKeys).toEqual({});
    expect(config?.credentialsDecryptFailed).toBeUndefined();
  });
});

describe('loadConfig — env branch omits the Settings-only fields', () => {
  it('returns none of them, even when the stored file carries them', async () => {
    vi.stubEnv('VITE_LLM_PROVIDER', 'openai');
    vi.stubEnv('VITE_LLM_MODEL', 'gpt-4o');
    vi.stubEnv('VITE_LLM_API_KEY', 'env-key');
    const loadConfigIpc = stubFileConfig({
      provider: 'openai',
      customInstructions: 'ignored',
      audioCustomInstructions: 'ignored',
      outputMode: 'source',
      frontmatter: { enabled: true },
      watchFolder: '/ignored',
      appearance: 'dark',
    });

    const { config } = await loadConfig();

    expect(loadConfigIpc).not.toHaveBeenCalled();
    // Omitted outright, not present-and-undefined: the env object is the same
    // shape it had before these fields existed.
    expect(Object.keys(config ?? {})).not.toContain('customInstructions');
    expect(Object.keys(config ?? {})).not.toContain('audioCustomInstructions');
    expect(Object.keys(config ?? {})).not.toContain('outputMode');
    expect(Object.keys(config ?? {})).not.toContain('frontmatter');
    expect(Object.keys(config ?? {})).not.toContain('watchFolder');
    expect(Object.keys(config ?? {})).not.toContain('appearance');
  });
});

describe('loadConfig — no usable config', () => {
  it('provider defaults carry none of the four fields', async () => {
    stubFileConfig(null);

    const { config } = await loadConfig();

    expect(config?.provider).toBe('openai');
    expect(config?.customInstructions).toBeUndefined();
    expect(config?.audioCustomInstructions).toBeUndefined();
    expect(config?.outputMode).toBeUndefined();
    expect(config?.frontmatter).toBeUndefined();
    expect(config?.watchFolder).toBeUndefined();
    expect(config?.appearance).toBeUndefined();
  });

  it('returns null (not defaults) when there is no electronAPI at all', async () => {
    // The "no config to read" signal: App keeps config null and ConfigPanel
    // seeds the first offered provider itself, while a missing/corrupt FILE
    // (the stub above) falls through to getDefaultConfig here. Neither shape
    // carries any of the new fields.
    vi.stubGlobal('window', {});

    const { config } = await loadConfig();

    expect(config).toBeNull();
  });
});

// D11: provenance. The precedence rules above are pinned elsewhere; this
// suite pins the ADDITIVE `source` field they resolve to, because the whole
// first-run setup state keys off distinguishing 'defaults' from 'file'/'environment'.
describe('loadConfig — source reporting', () => {
  it('reports the defaults fallback when the file read yields nothing', async () => {
    stubFileConfig(null);

    const { source } = await loadConfig();

    // Defaults is still a usable object (the app must run once configured
    // fields exist) — it just was never chosen by anyone.
    expect(source).toBe('defaults');
  });

  it('reports defaults (with a null config) when there is no electronAPI at all', async () => {
    vi.stubGlobal('window', {});

    const { config, source } = await loadConfig();

    expect(config).toBeNull();
    expect(source).toBe('defaults');
  });

  it('reports environment when the env block wins with no saved file', async () => {
    vi.stubEnv('VITE_LLM_PROVIDER', 'openai-compatible');
    vi.stubEnv('VITE_LLM_MODEL', 'env-model');
    vi.stubEnv('VITE_LLM_API_KEY', 'env-key');
    stubFileConfig(null);

    const { config, source } = await loadConfig();

    expect(source).toBe('environment');
    expect(config?.provider).toBe('openai-compatible');
    expect(config?.model).toBe('env-model');
  });

  it('reports file for a saved config.json with no env block', async () => {
    stubFileConfig({ provider: 'lmstudio', model: 'qwen' });

    const { config, source } = await loadConfig();

    expect(source).toBe('file');
    expect(config?.provider).toBe('lmstudio');
  });

  it('reports environment — not file — when a complete env block overrides a saved config per field', async () => {
    // The full main block short-circuits before the file is ever read, so
    // every field is the env one and the provenance is the env block.
    vi.stubEnv('VITE_LLM_PROVIDER', 'openai');
    vi.stubEnv('VITE_LLM_MODEL', 'env-model');
    vi.stubEnv('VITE_LLM_API_KEY', 'env-key');
    const loadConfigIpc = stubFileConfig({ provider: 'lmstudio', model: 'file-model' });

    const { config, source } = await loadConfig();

    expect(loadConfigIpc).not.toHaveBeenCalled();
    expect(source).toBe('environment');
    expect(config?.provider).toBe('openai');
    expect(config?.model).toBe('env-model');
  });

  it('keeps reporting file when only audio env vars override a saved config per field', async () => {
    // Audio env vars merge INTO the file branch (env still wins the field),
    // but the main block is absent — the configuration is the saved file's.
    vi.stubEnv('VITE_AUDIO_MODEL', 'env-whisper');
    stubFileConfig({ provider: 'lmstudio', model: 'qwen', audioModel: 'file-whisper' });

    const { config, source } = await loadConfig();

    expect(source).toBe('file');
    expect(config?.audioModel).toBe('env-whisper');
  });
});
