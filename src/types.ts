// Single source of truth for the shapes shared across the three processes.
//
// AppConfig and the electronAPI surface each used to be redeclared in five
// places (here, src/services/config.ts, electron/main.ts, electron/preload.ts,
// and twice inline in src/electron.d.ts), kept in sync by hand. They are
// type-only declarations, so `import type` from the main and preload bundles
// erases completely — nothing from src/ is pulled into those builds at
// runtime.

export type LLMProvider =
  | 'openai'
  | 'anthropic'
  | 'openai-compatible'
  | 'lmstudio'
  | 'gemini'
  | 'ollama'
  | 'mistral'
  | 'openrouter';

export interface AppConfig {
  provider: LLMProvider;
  model: string;
  audioModel?: string;
  apiKey: string;
  apiKeys?: Record<string, string>;
  baseUrl: string;
  baseUrls?: Record<string, string>;
  useApiKey: boolean;
  availableModels: string[];
  audioModels?: string[];
  modelsByProvider?: Record<string, string>;
  audioModelsByProvider?: Record<string, string>;
  outputFolder?: string;

  // Audio-side overrides. Every field is optional so config.json files saved
  // before audio could use a different provider than vision remain valid with
  // zero migration: when audioProvider is absent, audio inherits the vision
  // settings wholesale (today's behavior). The fallback rules live in
  // resolveAudioSettings (src/services/providerDefaults.ts) — the single
  // place they are defined, so the renderer, the CLI, and the main process
  // can never disagree about them.
  /** When absent, audio inherits `provider`. */
  audioProvider?: LLMProvider;
  /** Blank/absent → inherits `apiKey`. */
  audioApiKey?: string;
  /** Blank/absent → inherits `baseUrl`. */
  audioBaseUrl?: string;
  /** Absent → inherits `useApiKey`. */
  audioUseApiKey?: boolean;
  /** Per-audio-provider API key recall map (mirrors `apiKeys`). */
  audioApiKeys?: Record<string, string>;
  /** Per-audio-provider base URL recall map (mirrors `baseUrls`). */
  audioBaseUrls?: Record<string, string>;

  /**
   * Transient main-process → renderer signal, NOT config state: labels of
   * saved credentials that failed to decrypt on load (keychain reset,
   * config.json copied from another user/machine, OS crypto unavailable).
   * The main process blanks only those fields and keeps the rest of the
   * config (rescueDecrypt, src/utils/decryptRescue.ts); ConfigPanel names
   * them so the user knows exactly what to re-enter. Never persisted:
   * save-config strips it before writing, because the renderer's
   * payload rides a wholesale `{...config}` spread into config.json and a
   * stale label list must not survive into the file (and back onto the next
   * load).
   */
  credentialsDecryptFailed?: string[];
}

export type MediaFileType = 'image' | 'pdf' | 'audio';

/** An entry in a multi-file batch, converted from disk by path. */
export interface BatchFile {
  filePath: string;
  filename: string;
  fileType: MediaFileType;
}

// The contract electron/preload.ts implements and the renderer consumes via
// window.electronAPI. Deliberately free of Electron's own types so the CLI
// build — which type-checks the renderer's declarations but never imports
// electron — can compile it.
export interface ElectronAPI {
  platform: NodeJS.Platform;
  loadConfig(): Promise<AppConfig | null>;
  saveConfig(config: AppConfig): Promise<void>;
  readFileAsBase64(path: string): Promise<string>;
  /** Raw bytes — cheaper than readFileAsBase64 when no data URI is needed. */
  readFileBytes(path: string): Promise<Uint8Array>;
  /**
   * Write text to `path` (the main process restricts this to `.md`).
   * `opts.exclusive: true` fails with EEXIST instead of overwriting when the
   * target already exists — the no-clobber mode used for every write except
   * an explicit overwrite strategy, closing the window in which a file can
   * appear in the output folder after the renderer's conflict check.
   */
  writeFile(path: string, content: string, opts?: { exclusive?: boolean }): Promise<void>;
  /**
   * Absolute path of a File from a drop or file picker, or '' when it has no
   * path on disk. Replaces the non-standard File.path property, which Electron
   * removed in v32.
   */
  getPathForFile(file: File): string;
  minimizeWindow(): Promise<void>;
  maximizeWindow(): Promise<void>;
  closeWindow(): Promise<void>;
  isMaximized(): Promise<boolean>;
  onWindowStateChanged(callback: (data: { maximized: boolean }) => void): () => void;
  openFolder(path: string): Promise<void>;
  openDirectoryDialog(): Promise<string | null>;
  fileExists(path: string): Promise<boolean>;
  splitAudio(audioBase64: string, chunkSeconds: number): Promise<{ dir: string; files: string[] }>;
  /** Preferred over splitAudio when the file is already on disk — avoids
   *  sending the whole recording across IPC as base64. */
  splitAudioFile(filePath: string, chunkSeconds: number): Promise<{ dir: string; files: string[] }>;
  cleanupTempDir(dirPath: string): Promise<void>;
}
