// OS-integration / watch-folder / conversion-history IPC (lane G). Split in
// here per the electron/ipc/ pattern: registerSystemIpc(deps) runs from
// main's whenReady block before createWindow, window access goes through the
// getMainWindow getter, and the open-file queue reaches us as a drain thunk
// (same deps-seam shape lane E documented — importing it from main.ts would
// create an ipc→main bundle cycle).
//
// Channel names are the wire protocol with electron/preload.ts:
//   take-initial-files  invoke          → string[]  (DRAIN of the open-file queue)
//   open-files          send (main.ts)  → string[]  (PEEK; forwarded by preload)
//   watch-folder        invoke path     → void      (start/replace the watch session)
//   unwatch-folder      invoke          → void      (close the session)
//   folder-files        send (us)       → string[]  (de-bounced new files)
//   append-history      invoke entry    → void      (JSONL append to userData)
//   notify              invoke title+body → void    (D10 desktop Notification;
//                                                    resolves silently when
//                                                    the platform has none)
import { ipcMain, Notification } from 'electron';
import { promises as fs, watch, type FSWatcher } from 'fs';
import { join } from 'path';
import type { BrowserWindow } from 'electron';
// Leaf-module value imports (established precedent): the watch event filter,
// the history-entry validator and the path guards are unit-tested by vitest
// because they live under src/, not in this electron-only bundle.
import {
  assertSafePath,
  isWatchableNewFile,
  sanitizeHistoryEntry,
} from '../../src/utils/pathGuards';

export interface SystemIpcDeps {
  // A getter, never a cached reference (macOS activate re-creates the window).
  getMainWindow: () => BrowserWindow | null;
  /**
   * electron/main.ts's open-file queue (lane E): returns every queued
   * absolute path oldest-first and CLEARS the queue. This handler is the
   * queue's only consumer — nothing else may drain it.
   */
  drainPendingOpenFiles: () => string[];
  /** <userData>/conversion-history.jsonl — the append-only history log. */
  historyPath: string;
}

// Scanners write a file in one burst of create/change events; one shared
// timer per session collapses each burst into a single 'folder-files' push.
const WATCH_DEBOUNCE_MS = 750;

export function registerSystemIpc(deps: SystemIpcDeps): void {
  const { getMainWindow, drainPendingOpenFiles, historyPath } = deps;

  // Pull counterpart of main.ts's push. The push is a peek that keeps the
  // queue, so both surfaces can deliver the same path after a cold start;
  // the renderer's merge de-duplicates by path (App.tsx, lane G).
  ipcMain.handle('take-initial-files', (): string[] => drainPendingOpenFiles());

  // ── Watch folder ─────────────────────────────────────────────────────────
  // One watch session at a time: a new watch-folder call replaces the old
  // watcher. State is per-session; unwatch/re-watch resets the seen-paths
  // memo so a fresh session starts from a clean slate.
  let watcher: FSWatcher | null = null;
  let watchedDir: string | null = null;
  let debounceTimer: ReturnType<typeof setTimeout> | null = null;
  const pendingNames = new Set<string>();
  // realpath'd files already reported this session: fs.watch fires
  // 'change' repeatedly for a file being written, and a re-saved file is
  // not "new" again.
  const seenPaths = new Set<string>();

  function closeWatchSession(): void {
    if (debounceTimer) {
      clearTimeout(debounceTimer);
      debounceTimer = null;
    }
    pendingNames.clear();
    if (watcher) {
      watcher.close();
      watcher = null;
    }
    watchedDir = null;
    seenPaths.clear();
  }

  async function flushWatchEvents(): Promise<void> {
    debounceTimer = null;
    const dir = watchedDir;
    const names = [...pendingNames];
    pendingNames.clear();
    if (!dir || names.length === 0) return;

    const fresh: string[] = [];
    for (const name of names) {
      if (!isWatchableNewFile(name)) continue;
      try {
        const candidate = join(dir, name);
        const stats = await fs.stat(candidate);
        if (!stats.isFile()) continue;
        const real = await fs.realpath(candidate);
        if (seenPaths.has(real)) continue;
        seenPaths.add(real);
        fresh.push(real);
      } catch {
        // Vanished between the event and the stat (scanner moved it on) —
        // not an error, it just never becomes a batch entry.
      }
    }
    if (fresh.length === 0) return;

    const target = getMainWindow();
    // Paths are already marked seen; if the window is gone the app is on
    // its way out, and dropping the push is the right outcome there.
    if (!target || target.isDestroyed()) return;
    console.log(`watch-folder: ${fresh.length} new file(s) detected, sending folder-files`);
    target.webContents.send('folder-files', fresh);
  }

  ipcMain.handle('watch-folder', async (_event, folderPath: string): Promise<void> => {
    const dir = assertSafePath(folderPath, 'watch-folder');
    try {
      const stats = await fs.stat(dir);
      if (!stats.isDirectory()) {
        throw new Error('watch-folder: path is not a directory');
      }
    } catch (error) {
      if ((error as Error).message.startsWith('watch-folder:')) throw error;
      throw new Error(`watch-folder: cannot read directory: ${(error as Error).message}`, { cause: error });
    }
    // Resolve through a symlinked path once, so watch events, stats and the
    // forwarded paths all speak the same canonical location.
    const real = await fs.realpath(dir).catch(() => dir);

    closeWatchSession();
    watchedDir = real;
    console.log(`watch-folder: watching ${real}`);
    watcher = watch(real, { persistent: false }, (_eventType, filename) => {
      // Buffering the name (not the stat) defers existence checks to the
      // flush — an event for a file already moved on must not become a
      // phantom batch entry.
      if (typeof filename !== 'string') return;
      pendingNames.add(filename);
      if (debounceTimer) clearTimeout(debounceTimer);
      debounceTimer = setTimeout(() => {
        void flushWatchEvents().catch((error: unknown) => {
          console.warn('watch-folder: failed to process events:', error);
        });
      }, WATCH_DEBOUNCE_MS);
    });
    // A watched folder can be unmounted/removed at runtime; the watcher
    // dying should never take the app down with it.
    watcher.on('error', (error: unknown) => {
      console.warn('watch-folder: watcher failed, session closed:', error);
      closeWatchSession();
    });
  });

  ipcMain.handle('unwatch-folder', (): void => {
    closeWatchSession();
  });

  // ── Conversion history ───────────────────────────────────────────────────
  ipcMain.handle('append-history', async (_event, entry: unknown): Promise<void> => {
    // sanitizeHistoryEntry throws on garbage the renderer could not have
    // produced (missing filename/kind, unsafe output path) — App calls this
    // best-effort with .catch(), so a rejection logs, never fails a job.
    const line = `${JSON.stringify(sanitizeHistoryEntry(entry))}\n`;
    try {
      await fs.appendFile(historyPath, line, 'utf-8');
    } catch (error) {
      throw new Error(`append-history: failed to write history log: ${(error as Error).message}`, { cause: error });
    }
  });

  // ── Desktop notification (PLAN.md D10) ───────────────────────────────────
  // The unattended watch-run surface: only the main process can raise an OS
  // notification. show() is the whole contract — the invoke resolves once
  // the Notification was displayed, or immediately when the platform has no
  // notification support (the renderer must never depend on the difference,
  // and there is deliberately no permission flow). No window is involved:
  // the notification is user-facing OS chrome, not app UI.
  ipcMain.handle('notify', (_event, title: string, body: string): void => {
    if (!Notification.isSupported()) return;
    new Notification({ title, body }).show();
  });
}
