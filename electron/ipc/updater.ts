// User-facing updater IPC — the startup auto-updater relocated from
// electron/main.ts behind explicit invoke channels so Settings can offer a
// Check-for-updates surface, per the electron/ipc/ pattern: registerUpdaterIpc
// (deps) runs from main's whenReady block before createWindow, and window
// access goes through the getMainWindow getter (never cached — macOS activate
// re-creates the window).
//
// Channel names are the wire protocol with electron/preload.ts:
//   updater-info     invoke          → UpdaterInfo        (never rejects)
//   updater-check    invoke          → UpdateCheckResult  (settles with the network check;
//                                                          concurrent calls share one in-flight promise)
//   updater-install  invoke          → void               (quitAndInstall; rejects unless
//                                                          something was downloaded)
//   update-status    send (us)       → UpdateStatusEvent  (pushed for BOTH startup and manual checks)
//
// Lazy on purpose: electron-updater is only loadable in a packaged app, and it
// reads `app-update.yml` from the packaged resources at import/first-check
// time. Dev and unpacked runs have no such file, so main's isDev/isPackaged
// gate stays in main.ts and skips this module entirely there; the import is
// wrapped in try/catch regardless — a broken update channel must never take
// startup or an IPC call down with it.
//
// Requirement this exposes: a GitHub release must ship electron-builder's
// channel files (`latest.yml`/`latest-mac.yml`/`latest-linux.yml`) alongside
// its installers or GitHubProvider.getLatestVersion 404s with
// ERR_UPDATER_CHANNEL_FILE_NOT_FOUND (the `package`/`release` jobs in
// `.github/workflows/build.yml` publish them as of 66e5bb4; releases before
// that shipped installers only). A check against such a release must fail
// quietly — see the one-line 'error' handler below.
import { app, dialog, ipcMain, type BrowserWindow, type MessageBoxOptions } from 'electron';
import type { UpdateCheckResult, UpdateStatusEvent, UpdaterInfo } from '../../src/types';

/** The singleton `electron-updater` exports; typed off the module so nothing
 *  here forces the package to be loaded (it is a value import only inside
 *  getAutoUpdater's dynamic import). */
type AutoUpdater = (typeof import('electron-updater'))['autoUpdater'];

export interface UpdaterIpcDeps {
  // A getter, never a cached reference (macOS activate re-creates the window).
  getMainWindow: () => BrowserWindow | null;
}

// Same notion as main.ts's isDev, duplicated rather than imported: an
// ipc→main import would be a bundle cycle (same reason lane G passes the
// open-file queue as a thunk).
const isDev = process.env.NODE_ENV === 'development';

// Set from registerUpdaterIpc; the fallback covers startupUpdateCheck being
// somehow reached before registration (it pushes nothing, breaks nothing).
let getMainWindow: () => BrowserWindow | null = () => null;

// Resolved at most once by getAutoUpdater. `importFailed` latches a failed
// import so a broken channel is never retried and reports supported:false.
let updater: AutoUpdater | null = null;
let importFailed = false;
let eventsWired = false;

/** Set once an update download completes (also drives updater-install). */
let downloadedVersion: string | null = null;
// One network check in flight at a time, shared by the startup pass and the
// manual Settings check so a double-click cannot fire two fetches.
let checkInFlight: Promise<UpdateCheckResult> | null = null;
// Bumped on every 'error' emission; performCheck snapshots it before awaiting
// so it can tell "this check errored" apart "from a previous check's error".
let errorSeq = 0;
let lastErrorMessage = 'unknown error';

/** electron-updater errors carry a machine code (ERR_UPDATER_*) and a long
 *  stacky message — the repo rule is ONE line, code first. */
function oneLineError(error: unknown): string {
  const err = error as { code?: string; message?: string } | null | undefined;
  return err?.code || err?.message || 'unknown error';
}

function pushStatus(event: UpdateStatusEvent): void {
  const target = getMainWindow();
  // send() to a missing/destroyed window either races teardown or throws.
  if (!target || target.isDestroyed()) return;
  target.webContents.send('update-status', event);
}

/** A packaged, non-dev build whose electron-updater actually loaded; dev and
 *  unpackaged runs have no `app-update.yml`, hence no channel at all. */
function isUpdaterSupported(): boolean {
  return app.isPackaged && !isDev && !importFailed;
}

async function getAutoUpdater(): Promise<AutoUpdater | null> {
  if (updater) return updater;
  if (importFailed) return null;
  try {
    const { autoUpdater } = await import('electron-updater');
    // electron-updater's default logger IS the global console, and it
    // registers its own 'error' listener that prints the FULL error stack.
    // Silence it; the single-line handler below replaces that dump.
    autoUpdater.logger = null;
    if (!eventsWired) {
      eventsWired = true;
      wireEvents(autoUpdater);
    }
    updater = autoUpdater;
    return updater;
  } catch (error) {
    importFailed = true;
    console.warn('Auto-update unavailable; continuing without it:', error);
    return null;
  }
}

function wireEvents(autoUpdater: AutoUpdater): void {
  // Event names are electron-updater's own (the check event is singular
  // 'checking-for-update').
  autoUpdater.on('checking-for-update', () => {
    pushStatus({ phase: 'checking' });
  });
  autoUpdater.on('update-available', (info) => {
    pushStatus({ phase: 'available', version: info.version });
  });
  autoUpdater.on('download-progress', (info) => {
    pushStatus({
      phase: 'progress',
      percent: Math.round(info.percent * 10) / 10,
      transferred: info.transferred,
      total: info.total,
    });
  });
  autoUpdater.on('update-downloaded', (info) => {
    downloadedVersion = info.version;
    pushStatus({ phase: 'downloaded', version: info.version });
    // autoDownload and autoInstallOnAppQuit stay on (the defaults): the
    // download is silent, the user only gets asked about the restart.
    void (async () => {
      const options: MessageBoxOptions = {
        type: 'info',
        title: 'Update ready',
        message: `Version ${info.version} has been downloaded.`,
        detail: 'Restart now to install it, or it will be installed the next time the app quits.',
        buttons: ['Restart now', 'Later'],
        defaultId: 0,
        cancelId: 1,
        noLink: true,
      };
      const parent = getMainWindow();
      const result = parent && !parent.isDestroyed()
        ? await dialog.showMessageBox(parent, options)
        : await dialog.showMessageBox(options);
      if (result.response === 0) {
        autoUpdater.quitAndInstall();
      }
    })().catch((error: unknown) => {
      console.warn('Failed to prompt for update install:', error);
    });
  });
  autoUpdater.on('update-not-available', () => {
    // app.getVersion(), not info.version: the payload means "the version you
    // are running", which is exactly what the Settings UI shows.
    pushStatus({ phase: 'not-available', currentVersion: app.getVersion() });
  });
  autoUpdater.on('error', (error) => {
    lastErrorMessage = oneLineError(error);
    errorSeq += 1;
    pushStatus({ phase: 'error', message: lastErrorMessage });
    // A failed check must be ONE line, not a stack into the user's stderr:
    // electron-updater emits 'error' (and rejects checkForUpdates()) when the
    // channel file is missing or unreachable.
    console.warn(
      `autoUpdater: update check failed (${lastErrorMessage}) — the GitHub release may not publish the linux channel file (latest-linux.yml)`,
    );
  });
}

async function performCheck(): Promise<UpdateCheckResult> {
  const currentVersion = app.getVersion();
  const autoUpdater = await getAutoUpdater();
  if (!autoUpdater) return { status: 'unsupported', currentVersion };
  // A finished download outranks any re-check: re-asking the server would
  // just re-discover what is already sitting in the cache.
  if (downloadedVersion) return { status: 'available', version: downloadedVersion };
  // Push immediately so the Settings UI shows 'checking' without waiting for
  // electron-updater's own event (the wired one may double-push; two
  // 'checking' phases are idempotent for any listener).
  pushStatus({ phase: 'checking' });
  const errorSeqBefore = errorSeq;
  // Never let the rejection escape (belt-and-braces, as the old inline code
  // did with .catch(() => {})): an unhandled rejection means stderr stacks
  // and third-party 'unhandledRejection' handlers firing. We still want the
  // value, hence then/catch instead of a swallow.
  const outcome = await autoUpdater.checkForUpdates().then(
    (result) => ({ ok: true as const, result }),
    (error: unknown) => ({ ok: false as const, error }),
  );
  if (!outcome.ok || errorSeq !== errorSeqBefore) {
    // Threw, or an 'error' fired during THIS check (e.g. download failure
    // after 'available', which resolves the check but fails the download).
    return {
      status: 'error',
      message: outcome.ok ? lastErrorMessage : oneLineError(outcome.error),
    };
  }
  // electron-updater decides availability itself; a null result or an equal
  // version counts as up-to-date. On 'available', autoDownload (still the
  // default true) has already started the silent download.
  const version = outcome.result?.updateInfo?.version;
  if (version && version !== currentVersion) return { status: 'available', version };
  return { status: 'up-to-date', currentVersion };
}

function sharedCheck(): Promise<UpdateCheckResult> {
  if (!checkInFlight) {
    // performCheck turns every failure into a result value and never
    // rejects, so the finally always runs and a later check can start fresh.
    checkInFlight = performCheck().finally(() => {
      checkInFlight = null;
    });
  }
  return checkInFlight;
}

/**
 * What main.ts's setupAutoUpdater awaits after its gates: the plain startup
 * check, now routed through the same shared promise the Settings button uses
 * so both paths emit 'update-status' and share one network call.
 */
export async function startupUpdateCheck(): Promise<void> {
  try {
    await sharedCheck();
  } catch (error) {
    console.warn('Auto-update: startup check failed:', error);
  }
}

export function registerUpdaterIpc(deps: UpdaterIpcDeps): void {
  getMainWindow = deps.getMainWindow;

  // Synchronous snapshot; cannot reject.
  ipcMain.handle('updater-info', (): UpdaterInfo => ({
    supported: isUpdaterSupported(),
    currentVersion: app.getVersion(),
    downloadedVersion,
  }));

  ipcMain.handle('updater-check', async (): Promise<UpdateCheckResult> => {
    // Gate here too, not just via getAutoUpdater: in an unpackaged run
    // checkForUpdates() itself throws "not packed", and the whole point of
    // the gate is to never load electron-updater there.
    if (!isUpdaterSupported()) {
      return { status: 'unsupported', currentVersion: app.getVersion() };
    }
    return sharedCheck();
  });

  ipcMain.handle('updater-install', (): void => {
    // downloadedVersion is only ever set by the 'update-downloaded' handler,
    // which can only fire through the loaded singleton.
    if (!downloadedVersion || !updater) {
      throw new Error('No update has been downloaded.');
    }
    // Not awaited in spirit: quitAndInstall closes the windows and quits the
    // app; the invoke resolves or the process exits, either way the renderer
    // is going away.
    updater.quitAndInstall();
  });
}
