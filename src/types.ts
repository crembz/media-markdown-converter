// Single source of truth for the shapes shared across the three processes.
//
// AppConfig and the electronAPI surface each used to be redeclared in five
// places (here, src/services/config.ts, electron/main.ts, electron/preload.ts,
// and twice inline in src/electron.d.ts), kept in sync by hand. They are
// type-only declarations, so `import type` from the main and preload bundles
// erases completely — nothing from src/ is pulled into those builds at
// runtime.
import type { FileKind } from './utils/fileKind';
import type { Appearance } from './utils/theme';

// Re-exported so the wire contract stays visible in this file: the theme
// resolver types live in src/utils/theme.ts (a dependency-free leaf the main
// process value-imports), and ElectronAPI.setTheme below speaks them.
export type { Appearance };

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

  // Settings-only contract fields (no VITE_* env vars, exactly like
  // outputFolder): every one is optional and ABSENT means today's behavior,
  // so an existing config.json is valid with zero migration. They ride the
  // wholesale spreads in electron/ipc/config.ts, and the renderer's save
  // payload carries the loaded config first (ConfigPanel handleSave), so a
  // field this app does not expose UI for yet still survives a Save.

  /**
   * Extra steering text for the vision/OCR prompt, appended to the system
   * prompt as a trailing `## Additional instructions` section
   * (src/utils/prompt.ts). Absent or blank = today's prompt verbatim; never
   * sent to unlimited-ocr models, whose contract forbids extra prompt text.
   */
  customInstructions?: string;
  /**
   * Audio-side twin of `customInstructions` — transcription gets its own
   * instructions and deliberately does NOT inherit the vision ones (they are
   * two different models; there is no `||` fallback here or in the resolvers).
   */
  audioCustomInstructions?: string;
  /**
   * Where a converted `.md` lands. Absent or `'fixed'` = write into
   * `outputFolder` (today's behavior); `'source'` writes next to each source
   * file, which is also what an unset `outputFolder` already does.
   */
  outputMode?: 'fixed' | 'source';
  /**
   * Opt-in YAML frontmatter, composed at write time in the renderer
   * (`buildFrontmatter`, src/utils/markdown.ts) — never inside llm.ts, so the
   * abort-salvage write gets it too. `enabled` is the master switch and the
   * three field flags choose `source` / `model` / `date`; absent = no
   * frontmatter (today's behavior).
   */
  frontmatter?: {
    enabled?: boolean;
    source?: boolean;
    model?: boolean;
    date?: boolean;
  };
  /**
   * Folder watched for new files (scanner workflows) — the auto-convert
   * trigger lives in the electron/G IPC lane; Settings only stores the path.
   * Absent or blank = no watch folder; blank is OMITTED on save (never ''),
   * and the UI row mirrors `outputFolder`'s read-only + Browse pattern.
   */
  watchFolder?: string;
  /**
   * UI colour scheme (PLAN.md D7). Absent = 'system' (follow the OS);
   * ConfigPanel persists only an explicit 'light'/'dark' (appearanceToPatch
   * in src/utils/theme.ts owns that rule), so 'system' never sits on disk.
   * The renderer resolves it against matchMedia and paints via the
   * `data-theme` attribute on <html>; the same value is pushed to main
   * (ElectronAPI.setTheme) so the window backgroundColor and native widgets
   * follow. No VITE_* env var — Settings-only, like the fields above.
   */
  appearance?: Appearance;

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

/**
 * One line of `<userData>/conversion-history.jsonl` — the append-only
 * history log (lane G). Written once per job that reaches an outcome:
 * converted (including abort-salvage partials, flagged `partial`) and
 * failed; skipped jobs wrote nothing and are not logged. The main process
 * validates and normalises every entry (`sanitizeHistoryEntry`,
 * src/utils/pathGuards.ts) — renderer-side fields beyond these are
 * dropped, free-text fields length-capped, and `output` must be a safe
 * absolute path.
 */
export interface ConversionHistoryEntry {
  /** ISO timestamp captured when the job reached its outcome (a
   *  non-string is replaced with the handler's clock). */
  ts: string;
  /** Source filename as shown in the batch list. */
  filename: string;
  /** Which pipeline the job ran through — audio jobs may run on a
   *  different provider/model than vision ones. */
  kind: FileKind;
  /** The model actually used for this job (per the same resolvers the
   *  conversion itself uses), for audit trails under split providers. */
  model?: string;
  /** Absolute path of the `.md` that was written; absent when nothing
   *  was written (a failed job). */
  output?: string;
  /** Abort-salvage write: partial streamed text, flagged with the
   *  `interruptedNotice()` marker. */
  partial?: boolean;
  /** Failure reason for a failed job (capped in length by the handler). */
  error?: string;
}

/** An entry in a multi-file batch, converted from disk by path. */
export interface BatchFile {
  filePath: string;
  filename: string;
  fileType: MediaFileType;
}

// ── Updater (electron/ipc/updater.ts ↔ preload ↔ Settings) ─────────────────
// Snapshot for updaterInfo(). `supported` is false in dev/unpackaged runs,
// where electron-updater has no `app-update.yml` and therefore no update
// channel at all — the Settings UI disables the check button on it.
export interface UpdaterInfo {
  supported: boolean;
  /** app.getVersion() — the running build's version from package.json. */
  currentVersion: string;
  /** Set once an update download has completed, before it is installed. */
  downloadedVersion: string | null;
}

/** Terminal result of one explicit checkForUpdates() (Settings button). */
export type UpdateCheckResult =
  | { status: 'unsupported'; currentVersion: string }
  | { status: 'up-to-date'; currentVersion: string }
  /** An update was found and its silent download has started (progress
   *  arrives via onUpdateStatus until a downloaded phase ends it). */
  | { status: 'available'; version: string }
  | { status: 'error'; message: string };

/** Push payload of the `update-status` channel (main → renderer). Emitted
 *  for BOTH startup and manual checks; the Settings panel renders it. */
export type UpdateStatusEvent =
  | { phase: 'checking' }
  | { phase: 'available'; version: string }
  | { phase: 'progress'; percent: number; transferred: number; total: number }
  | { phase: 'downloaded'; version: string }
  | { phase: 'not-available'; currentVersion: string }
  | { phase: 'error'; message: string };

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
  /**
   * Push the user's appearance choice (D7) to the main process: it sets
   * `nativeTheme.themeSource` and re-paints the window backgroundColor for
   * the resolved scheme. Fire-and-forget (`set-theme` send channel, no
   * reply) — the renderer is the source of truth for the choice and applies
   * its own half (data-theme on <html>) without waiting.
   */
  setTheme(appearance: Appearance): void;
  openFolder(path: string): Promise<void>;
  /**
   * Reveal the file at `path` in the OS file manager (PLAN.md D12 "Show in
   * folder" in the live output panel). Wire name: `'show-in-folder'` (frozen
   * with this member). Guarded like every other renderer-path handler
   * (`assertSafePath`); resolves with no visible effect when nothing exists
   * at the path (deliberate — the panel button must never error on a stale
   * path). Rejects only when the path is unsafe or the reveal itself fails;
   * callers surface the message.
   */
  showInFolder(path: string): Promise<void>;
  openDirectoryDialog(): Promise<string | null>;
  fileExists(path: string): Promise<boolean>;
  splitAudio(audioBase64: string, chunkSeconds: number): Promise<{ dir: string; files: string[] }>;
  /** Preferred over splitAudio when the file is already on disk — avoids
   *  sending the whole recording across IPC as base64. */
  splitAudioFile(filePath: string, chunkSeconds: number): Promise<{ dir: string; files: string[] }>;
  cleanupTempDir(dirPath: string): Promise<void>;
  /** Duration of the recording at `filePath` in fractional seconds, probed by
   *  running the bundled ffmpeg against its metadata. Resolves null (never
   *  rejects) when unknown: unreadable file, no ffmpeg binary, or a probe
   *  still running after 15s. */
  getAudioDuration(filePath: string): Promise<number | null>;
  /** Subscribe to `split-audio-progress` pushes emitted while a split runs
   *  (both split channels share it): `{ outSeconds }` is audio-seconds
   *  encoded so far, throttled to ~1/s plus a final tick. Returns the
   *  unsubscribe. */
  onSplitProgress(callback: (progress: { outSeconds: number }) => void): () => void;

  // ── OS integration / watch folder / history (lane G) ────────────────────
  // Channel names below are the wire protocol with electron/ipc/system.ts —
  // byte-frozen like the rest of this surface.

  /**
   * Drain the main process's OS-opened-file queue (launch argv, a second
   * instance's argv, macOS `open-file`). Returns absolute, extension-
   * filtered paths oldest-first and CLEARS the queue — the only drain.
   * The `onOpenFiles` push is a PEEK at the same queue, so the mount pull
   * and an early push can carry the same paths; callers de-duplicate by
   * path.
   */
  takeInitialFiles(): Promise<string[]>;
  /**
   * Subscribe to the `open-files` push: files queued after the page loaded
   * (second instance / runtime open-file) plus one re-peek after every
   * page load while the queue is non-empty. Payload is a peek — same
   * de-dup caveat as `takeInitialFiles`. Returns the unsubscribe.
   */
  onOpenFiles(callback: (paths: string[]) => void): () => void;
  /**
   * Start watching `path` for new files (replacing any previous watch):
   * the main process de-bounces events ~750ms, filters with
   * `isWatchableNewFile` (supported extensions only — no dotfiles, no
   * `.md`, no scanner/part-download temp files), stats + realpaths, and
   * pushes only paths not already reported in this watch session on the
   * `onFolderFiles` channel. Rejects if the folder can't be read.
   */
  watchFolder(path: string): Promise<void>;
  /** Stop the current watch session (Settings owns `config.watchFolder` —
   *  the in-app Stop control pauses the watcher without touching config). */
  unwatchFolder(): Promise<void>;
  /**
   * Subscribe to batches of newly-appeared watch-folder paths (absolute,
   * realpath'd, extension-filtered, de-duplicated per watch session).
   * Returns the unsubscribe.
   */
  onFolderFiles(callback: (paths: string[]) => void): () => void;
  /**
   * Append one JSONL record to `<userData>/conversion-history.jsonl` —
   * one line per converted (incl. partial salvage) or failed job, skips
   * excluded. Best-effort by contract: callers must `.catch()` it; a
   * history failure must never fail the job it describes.
   */
  appendHistory(entry: ConversionHistoryEntry): Promise<void>;
  /**
   * Show a desktop notification (PLAN.md D10) — the unattended watch-run
   * feedback surface. The main process (electron/ipc/system.ts) constructs
   * an Electron `Notification` and calls `show()`; the invoke resolves
   * once displayed, or immediately when the platform has no notification
   * support — the renderer never distinguishes, and there is no permission
   * flow. Wire name: 'notify' (frozen with this member). Best-effort by
   * contract like appendHistory: callers must `.catch()` it; a failed
   * notification never fails the run it reports.
   */
  notify(title: string, body: string): Promise<void>;

  // ── Updater ──────────────────────────────────────────────────────────────
  // Channel names with electron/ipc/updater.ts are the wire protocol,
  // byte-frozen like the rest of this surface:
  //   updater-info    invoke          → UpdaterInfo
  //   updater-check   invoke          → UpdateCheckResult (explicit check;
  //                                     resolves only after the network
  //                                     check settles)
  //   updater-install invoke          → void (quitAndInstall; only valid
  //                                     after a 'downloaded' phase)
  //   update-status   send (main)     → UpdateStatusEvent (forwarded)

  /** Snapshot of the update channel for the Settings UI (never rejects). */
  updaterInfo(): Promise<UpdaterInfo>;
  /** User-initiated check from Settings; concurrent calls return the same
   *  in-flight promise. On 'available' the silent download has started. */
  checkForUpdates(): Promise<UpdateCheckResult>;
  /** Install the downloaded update (restarts the app). Rejects if nothing
   *  was downloaded — callers surface the message. */
  installUpdate(): Promise<void>;
  /** Subscribe to `update-status` pushes (startup AND manual checks).
   *  Returns the unsubscribe. */
  onUpdateStatus(callback: (event: UpdateStatusEvent) => void): () => void;
}
