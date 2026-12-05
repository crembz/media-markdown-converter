import { contextBridge, ipcRenderer, webUtils } from 'electron';
import type {
  AppConfig,
  Appearance,
  ConversionHistoryEntry,
  ElectronAPI,
  UpdateCheckResult,
  UpdateStatusEvent,
  UpdaterInfo,
} from '../src/types';

// Both shapes are declared once in src/types.ts; re-exported here so anything
// importing them from the preload entry point still resolves.
export type { AppConfig as Config, ElectronAPI };

const electronAPI: ElectronAPI = {
  platform: process.platform,

  loadConfig: async (): Promise<AppConfig | null> => {
    return ipcRenderer.invoke('load-config');
  },

  saveConfig: async (config: AppConfig): Promise<void> => {
    return ipcRenderer.invoke('save-config', config);
  },

  getPathForFile: (file: File): string => {
    return webUtils.getPathForFile(file);
  },

  readFileAsBase64: async (filePath: string): Promise<string> => {
    return ipcRenderer.invoke('read-file-as-base64', filePath);
  },

  readFileBytes: async (filePath: string): Promise<Uint8Array> => {
    return ipcRenderer.invoke('read-file-bytes', filePath);
  },

  writeFile: async (filePath: string, content: string, opts?: { exclusive?: boolean }): Promise<void> => {
    return ipcRenderer.invoke('write-file', filePath, content, opts);
  },

  minimizeWindow: async (): Promise<void> => {
    return ipcRenderer.invoke('window-minimize');
  },

  maximizeWindow: async (): Promise<void> => {
    return ipcRenderer.invoke('window-maximize');
  },

  closeWindow: async (): Promise<void> => {
    return ipcRenderer.invoke('window-close');
  },

  isMaximized: async (): Promise<boolean> => {
    return ipcRenderer.invoke('window-is-maximized');
  },

  onWindowStateChanged: (callback: (data: { maximized: boolean }) => void): () => void => {
    const listener = (_event: Electron.IpcRendererEvent, data: { maximized: boolean }) => {
      callback(data);
    };
    ipcRenderer.on('window-state-changed', listener);
    return () => {
      ipcRenderer.removeListener('window-state-changed', listener);
    };
  },

  // D7: fire-and-forget appearance choice — the `set-theme` send channel has
  // no reply. Main sets nativeTheme.themeSource and re-paints the window
  // backgroundColor (electron/main.ts owns the handler: it needs the
  // window-creation-time appearance state that lives there).
  setTheme: (appearance: Appearance): void => {
    ipcRenderer.send('set-theme', appearance);
  },

  openFolder: async (path: string): Promise<void> => {
    return ipcRenderer.invoke('open-folder', path);
  },

  // D12: reveal a converted file in the OS file manager (electron/ipc/files.ts
  // owns the handler). Resolves silently when nothing exists at the path.
  showInFolder: async (path: string): Promise<void> => {
    return ipcRenderer.invoke('show-in-folder', path);
  },

  openDirectoryDialog: async (): Promise<string | null> => {
    return ipcRenderer.invoke('open-directory-dialog');
  },

  fileExists: async (path: string): Promise<boolean> => {
    return ipcRenderer.invoke('file-exists', path);
  },

  splitAudio: async (audioBase64: string, chunkSeconds: number): Promise<{ dir: string; files: string[] }> => {
    return ipcRenderer.invoke('split-audio', audioBase64, chunkSeconds);
  },

  splitAudioFile: async (filePath: string, chunkSeconds: number): Promise<{ dir: string; files: string[] }> => {
    return ipcRenderer.invoke('split-audio-file', filePath, chunkSeconds);
  },

  cleanupTempDir: async (dirPath: string): Promise<void> => {
    return ipcRenderer.invoke('cleanup-temp-dir', dirPath);
  },

  getAudioDuration: async (filePath: string): Promise<number | null> => {
    return ipcRenderer.invoke('get-audio-duration', filePath);
  },

  // Progress push from the split handlers in electron/ipc/audio.ts; wraps the
  // callback like every other listener here so the raw IpcRendererEvent never
  // crosses the bridge.
  onSplitProgress: (callback: (progress: { outSeconds: number }) => void): (() => void) => {
    const listener = (_event: Electron.IpcRendererEvent, progress: { outSeconds: number }) => {
      callback(progress);
    };
    ipcRenderer.on('split-audio-progress', listener);
    return () => {
      ipcRenderer.removeListener('split-audio-progress', listener);
    };
  },

  // Lane G: OS-opened files, watch folder, conversion history. Listener
  // subscriptions wrap the callback exactly like onWindowStateChanged so
  // the raw IpcRendererEvent never crosses the bridge, and are registered
  // at preload time (before the page runs) so the post-load open-files
  // push can't race them.
  takeInitialFiles: async (): Promise<string[]> => {
    return ipcRenderer.invoke('take-initial-files');
  },

  onOpenFiles: (callback: (paths: string[]) => void): (() => void) => {
    const listener = (_event: Electron.IpcRendererEvent, paths: string[]) => {
      callback(paths);
    };
    ipcRenderer.on('open-files', listener);
    return () => {
      ipcRenderer.removeListener('open-files', listener);
    };
  },

  watchFolder: async (path: string): Promise<void> => {
    return ipcRenderer.invoke('watch-folder', path);
  },

  unwatchFolder: async (): Promise<void> => {
    return ipcRenderer.invoke('unwatch-folder');
  },

  onFolderFiles: (callback: (paths: string[]) => void): (() => void) => {
    const listener = (_event: Electron.IpcRendererEvent, paths: string[]) => {
      callback(paths);
    };
    ipcRenderer.on('folder-files', listener);
    return () => {
      ipcRenderer.removeListener('folder-files', listener);
    };
  },

  appendHistory: async (entry: ConversionHistoryEntry): Promise<void> => {
    return ipcRenderer.invoke('append-history', entry);
  },

  // D10: desktop notification for unattended watch runs — the main process
  // (electron/ipc/system.ts) owns the Notification; resolves silently when
  // the platform has no notification support.
  notify: async (title: string, body: string): Promise<void> => {
    return ipcRenderer.invoke('notify', title, body);
  },

  // Updater surface (electron/ipc/updater.ts). Channel names are the frozen
  // wire protocol; onUpdateStatus wraps the listener exactly like
  // onWindowStateChanged so the raw IpcRendererEvent never crosses the
  // bridge — startup checks push before Settings mounts, so subscriptions
  // register at preload time like the other pushes.
  updaterInfo: async (): Promise<UpdaterInfo> => {
    return ipcRenderer.invoke('updater-info');
  },

  checkForUpdates: async (): Promise<UpdateCheckResult> => {
    return ipcRenderer.invoke('updater-check');
  },

  installUpdate: async (): Promise<void> => {
    return ipcRenderer.invoke('updater-install');
  },

  onUpdateStatus: (callback: (event: UpdateStatusEvent) => void): (() => void) => {
    const listener = (_event: Electron.IpcRendererEvent, event: UpdateStatusEvent) => {
      callback(event);
    };
    ipcRenderer.on('update-status', listener);
    return () => {
      ipcRenderer.removeListener('update-status', listener);
    };
  },
};

contextBridge.exposeInMainWorld('electronAPI', electronAPI);

// Global type declared in src/electron.d.ts to avoid duplicate declaration
