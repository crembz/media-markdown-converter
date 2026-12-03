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
  writeFile(path: string, content: string): Promise<void>;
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
