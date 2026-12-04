import { app, BrowserWindow, dialog, screen, session, shell, type MessageBoxOptions } from 'electron';
import { extname, isAbsolute, join } from 'path';
import { fileURLToPath } from 'url';
import { readFileSync, writeFileSync } from 'fs';
// Leaf module under src/ (same value-import precedent as the MIME tables the
// IPC layer pulls in), so the OS-argument filter and the IPC read-guard can
// never drift apart on which extensions the app actually opens.
import { READABLE_EXTENSIONS } from '../src/utils/pathGuards';
import { registerAudioIpc } from './ipc/audio';
import { registerConfigIpc } from './ipc/config';
import { registerFileIpc } from './ipc/files';
import { registerSystemIpc } from './ipc/system';
import { registerWindowIpc } from './ipc/window';

const isDev = process.env.NODE_ENV === 'development';

const userDataPath = app.getPath('userData');
const configPath = join(userDataPath, 'config.json');
const windowStatePath = join(userDataPath, 'window-state.json');
// Append-only conversion history (lane G): one JSONL line per converted or
// failed job, written by electron/ipc/system.ts.
const historyPath = join(userDataPath, 'conversion-history.jsonl');

const DEFAULT_WINDOW_WIDTH = 1200;
const DEFAULT_WINDOW_HEIGHT = 800;
// A saved window smaller than this is corrupt data, not a real resize.
const MIN_RESTORE_WIDTH = 200;
const MIN_RESTORE_HEIGHT = 150;
// A restored window has to overlap some display by at least this much on both
// axes, or its title bar is unreachable (monitor unplugged since last run).
const MIN_VISIBLE_ON_DISPLAY = 64;
const WINDOW_STATE_SAVE_DEBOUNCE_MS = 500;

let mainWindow: BrowserWindow | null = null;

// ---------------------------------------------------------------------------
// OS-opened files (TODO.md "OS integration")
//
// Paths the OS handed us: the initial argv, a second instance's argv, or a
// macOS `open-file` event. Lane G owns electron/ipc/** + preload.ts and drains
// this queue through drainPendingOpenFiles() for its `takeInitialFiles`
// handler; nothing else here may clear it, or the pull path races the push.
// ---------------------------------------------------------------------------
const pendingOpenFiles: string[] = [];
// webContents.send() before the page has a listener is silently dropped, so a
// notification is only worth making once did-finish-load has fired.
let pageHasLoaded = false;

/**
 * Returns every OS-opened path queued so far, oldest first, and clears the
 * queue. This is the only drain — lane G's IPC layer (electron/ipc/**,
 * electron/preload.ts) owns the renderer-side pull that calls it.
 */
export function drainPendingOpenFiles(): string[] {
  return pendingOpenFiles.splice(0, pendingOpenFiles.length);
}

function isSupportedOpenPath(candidate: string): boolean {
  if (!isAbsolute(candidate)) return false;
  const ext = extname(candidate).toLowerCase();
  return ext !== '' && READABLE_EXTENSIONS.includes(ext);
}

/**
 * The document arguments in an argv array, in order. Chromium/Electron switches
 * (`--flag`) and the app's own path are dropped, as is anything the app can't
 * open. Linux desktop entries are generated with `Exec=... %U`, so a
 * file-manager open can arrive as a `file://` URL rather than a bare path —
 * that is normalised here so the AppImage/deb path needs no special case.
 */
function openFilesFromArgv(argv: string[]): string[] {
  const paths: string[] = [];
  for (const arg of argv) {
    if (arg.startsWith('-')) continue;
    let candidate = arg;
    if (candidate.startsWith('file://')) {
      try {
        candidate = fileURLToPath(candidate);
      } catch {
        continue;
      }
    }
    if (isSupportedOpenPath(candidate)) paths.push(candidate);
  }
  return paths;
}

function queueOpenFiles(paths: string[]): void {
  const fresh = paths.filter((p) => !pendingOpenFiles.includes(p));
  if (fresh.length === 0) return;
  pendingOpenFiles.push(...fresh);
  notifyRendererOpenFiles();
}

/**
 * Push the queued paths to the renderer on the `open-files` channel. This is a
 * peek, not a drain: the queue keeps its contents so a renderer that loads
 * later (or reloads) can still pull them. App-side de-duplication by path
 * covers the overlap with the drain.
 */
function notifyRendererOpenFiles(): void {
  const target = mainWindow;
  if (!pageHasLoaded || pendingOpenFiles.length === 0) return;
  if (!target || target.isDestroyed()) return;
  target.webContents.send('open-files', [...pendingOpenFiles]);
}

// ---------------------------------------------------------------------------
// Window state persistence (TODO.md "Window state persistence")
// ---------------------------------------------------------------------------
interface WindowBounds {
  x: number;
  y: number;
  width: number;
  height: number;
}

interface WindowState extends Partial<WindowBounds> {
  width: number;
  height: number;
  maximized: boolean;
}

// Last known un-maximized bounds. Frameless windows on Windows/Linux report
// maximized (or off-by-one) bounds from getBounds(), so while the window is
// maximized the file keeps these instead of re-reading the window.
let normalBounds: WindowBounds | null = null;
let windowStateTimer: ReturnType<typeof setTimeout> | null = null;

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

/** Corrupt JSON, a wrong shape or a nonsense size all come back as null. */
function loadWindowState(): WindowState | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(windowStatePath, 'utf-8')) as unknown;
  } catch {
    return null;
  }
  if (typeof parsed !== 'object' || parsed === null) return null;
  const raw = parsed as Partial<WindowState>;
  if (!isFiniteNumber(raw.width) || !isFiniteNumber(raw.height)) return null;
  if (raw.width < MIN_RESTORE_WIDTH || raw.height < MIN_RESTORE_HEIGHT) return null;
  const state: WindowState = {
    width: Math.round(raw.width),
    height: Math.round(raw.height),
    maximized: raw.maximized === true,
  };
  if (isFiniteNumber(raw.x) && isFiniteNumber(raw.y)) {
    state.x = Math.round(raw.x);
    state.y = Math.round(raw.y);
  }
  return state;
}

function isOnAnyDisplay(bounds: WindowBounds): boolean {
  return screen.getAllDisplays().some((display) => {
    const d = display.bounds;
    const overlapX = Math.min(bounds.x + bounds.width, d.x + d.width) - Math.max(bounds.x, d.x);
    const overlapY = Math.min(bounds.y + bounds.height, d.y + d.height) - Math.max(bounds.y, d.y);
    return overlapX >= MIN_VISIBLE_ON_DISPLAY && overlapY >= MIN_VISIBLE_ON_DISPLAY;
  });
}

/**
 * Geometry for the BrowserWindow constructor, plus whether to maximize once it
 * is on screen. Anything that can't be trusted (no file, bad JSON, a window
 * that lands off every connected display) falls back to the plain default.
 */
function resolveWindowGeometry(): { bounds: WindowBounds; maximized: boolean } {
  const fallback = {
    bounds: { width: DEFAULT_WINDOW_WIDTH, height: DEFAULT_WINDOW_HEIGHT } as WindowBounds,
    maximized: false,
  };
  const saved = loadWindowState();
  if (!saved) return fallback;
  // No saved position: keep the size and let the window manager place it.
  if (saved.x === undefined || saved.y === undefined) {
    return { bounds: { x: 0, y: 0, width: saved.width, height: saved.height }, maximized: saved.maximized };
  }
  const bounds: WindowBounds = { x: saved.x, y: saved.y, width: saved.width, height: saved.height };
  if (!isOnAnyDisplay(bounds)) return fallback;
  return { bounds, maximized: saved.maximized };
}

function writeWindowState(): void {
  const target = mainWindow;
  if (!target || target.isDestroyed()) return;
  try {
    const maximized = target.isMaximized();
    if (!maximized) {
      const b = target.getBounds();
      normalBounds = { x: b.x, y: b.y, width: b.width, height: b.height };
    }
    const bounds = normalBounds ?? target.getNormalBounds();
    const state: WindowState = {
      x: bounds.x,
      y: bounds.y,
      width: bounds.width,
      height: bounds.height,
      maximized,
    };
    writeFileSync(windowStatePath, JSON.stringify(state));
  } catch (error) {
    // Losing window geometry is never worth a crash dialog.
    console.warn('Failed to write window state:', error);
  }
}

function scheduleWindowStateSave(): void {
  if (windowStateTimer) clearTimeout(windowStateTimer);
  windowStateTimer = setTimeout(() => {
    windowStateTimer = null;
    writeWindowState();
  }, WINDOW_STATE_SAVE_DEBOUNCE_MS);
}

function flushWindowStateSave(): void {
  if (windowStateTimer) {
    clearTimeout(windowStateTimer);
    windowStateTimer = null;
  }
  writeWindowState();
}

function focusMainWindow(): void {
  const target = mainWindow;
  if (!target || target.isDestroyed()) return;
  if (target.isMinimized()) target.restore();
  target.show();
  target.focus();
}

function createWindow(): void {
  const isMac = process.platform === 'darwin';
  const { bounds, maximized } = resolveWindowGeometry();

  mainWindow = new BrowserWindow({
    x: bounds.x || undefined,
    y: bounds.y || undefined,
    width: bounds.width,
    height: bounds.height,
    // macOS: keep the native frame but hide the title bar so the app content
    // extends under it, using the native traffic-light controls.
    // Windows/Linux: fully frameless, with a custom title bar drawn in the renderer.
    frame: isMac,
    titleBarStyle: isMac ? 'hiddenInset' : undefined,
    trafficLightPosition: isMac ? { x: 16, y: 14 } : undefined,
    webPreferences: {
      preload: join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });

  // Capture the pre-maximize geometry before anything can maximize the window,
  // so a session that starts and ends maximized still writes usable bounds.
  const created = mainWindow.getBounds();
  normalBounds = { x: created.x, y: created.y, width: created.width, height: created.height };

  // Files queued before the window existed (argv, macOS open-file at launch)
  // go out as soon as the renderer has actually loaded.
  mainWindow.webContents.once('did-finish-load', () => {
    pageHasLoaded = true;
    notifyRendererOpenFiles();
  });

  mainWindow.on('maximize', () => {
    mainWindow?.webContents.send('window-state-changed', { maximized: true });
    scheduleWindowStateSave();
  });

  mainWindow.on('unmaximize', () => {
    mainWindow?.webContents.send('window-state-changed', { maximized: false });
    scheduleWindowStateSave();
  });

  // move/resize also fire while restoring from minimize or during maximize on
  // Windows, hence the maximized guard inside writeWindowState().
  mainWindow.on('move', scheduleWindowStateSave);
  mainWindow.on('resize', scheduleWindowStateSave);

  mainWindow.on('close', flushWindowStateSave);

  // Converted markdown (user content, possibly containing links) is rendered
  // in-app. Never let it navigate this window or spawn a new Electron window —
  // send external links to the OS browser instead.
  const devServerOrigin = 'http://localhost:5173';
  mainWindow.webContents.on('will-navigate', (event, url) => {
    if (isDev && url.startsWith(devServerOrigin)) return;
    event.preventDefault();
    if (url.startsWith('http:') || url.startsWith('https:')) {
      shell.openExternal(url);
    }
  });

  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith('http:') || url.startsWith('https:')) {
      shell.openExternal(url);
    }
    return { action: 'deny' };
  });

  if (isDev) {
    mainWindow.loadURL(devServerOrigin);
    mainWindow.webContents.openDevTools();
  } else {
    mainWindow.loadFile(join(__dirname, '..', 'dist', 'index.html'));
  }

  // Maximizing before the window is on screen leaves a frameless window on
  // Windows/Linux with stale restore bounds, so this stays after the load call
  // and reads the flag rather than the window.
  if (maximized) {
    mainWindow.maximize();
  }
}

// ---------------------------------------------------------------------------
// Auto-update (TODO.md "OS integration")
// ---------------------------------------------------------------------------
/**
 * Lane G gating: a configured watch folder means unattended scanner mode —
 * the "update ready, restart now?" dialog must not pop over a silent
 * auto-run. Read straight from config.json here because the config IPC's
 * load is renderer-driven (and decrypts keys); watchFolder is plaintext,
 * only its existence matters, and nothing may be logged about the file's
 * other contents. Anything unreadable/corrupt counts as "no watch folder",
 * i.e. today's updater behavior.
 */
function watchFolderConfigured(): boolean {
  try {
    const parsed = JSON.parse(readFileSync(configPath, 'utf-8')) as { watchFolder?: unknown };
    return typeof parsed?.watchFolder === 'string' && parsed.watchFolder.trim() !== '';
  } catch {
    return false;
  }
}

/**
 * Lazy on purpose: electron-updater is only loadable in a packaged app, and it
 * reads `app-update.yml` from the packaged resources at import/first-check
 * time. Dev and unpacked runs have no such file, so the whole thing is skipped
 * there and wrapped in try/catch regardless — a broken update channel must
 * never take startup down with it.
 *
 * Requirement this exposes: for the Linux check to ever succeed, the CI
 * release must upload electron-builder's `latest-linux.yml` channel file
 * alongside the installer artifacts (the `package` job in
 * `.github/workflows/build.yml` currently uploads only dmg/zip/exe/AppImage/
 * deb, so GitHubProvider.getLatestVersion 404s with
 * ERR_UPDATER_CHANNEL_FILE_NOT_FOUND on every launch). Until it does, this
 * path must fail quietly — see the error handling below.
 */
async function setupAutoUpdater(): Promise<void> {
  if (isDev || !app.isPackaged) return;
  if (watchFolderConfigured()) {
    console.log('Watch folder configured — skipping updater startup check (unattended mode)');
    return;
  }
  try {
    const { autoUpdater } = await import('electron-updater');
    // electron-updater's default logger IS the global console, and it
    // registers its own 'error' listener that prints the FULL error stack.
    // Silence it; the single-line handler below replaces that dump.
    autoUpdater.logger = null;
    // A failed check must be ONE line, not a stack into the user's stderr:
    // electron-updater emits 'error' (and rejects checkForUpdates()) when the
    // channel file is missing or unreachable.
    autoUpdater.on('error', (error: unknown) => {
      const err = error as { code?: string; message?: string };
      console.warn(
        `autoUpdater: update check failed (${err?.code || err?.message || 'unknown error'}) — the GitHub release may not publish the linux channel file (latest-linux.yml)`,
      );
    });
    // autoDownload and autoInstallOnAppQuit stay on (the defaults): the
    // download is silent, the user only gets asked about the restart.
    autoUpdater.on('update-downloaded', (info) => {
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
        const parent = mainWindow && !mainWindow.isDestroyed() ? mainWindow : undefined;
        const result = parent
          ? await dialog.showMessageBox(parent, options)
          : await dialog.showMessageBox(options);
        if (result.response === 0) {
          autoUpdater.quitAndInstall();
        }
      })().catch((error: unknown) => {
        console.warn('Failed to prompt for update install:', error);
      });
    });
    // checkForUpdates() returns a promise; when the check fails it emits
    // 'error' AND rejects. The 'error' listener above owns reporting; the
    // awaited catch here is a belt-and-braces guard so a rejected check is
    // never unhandled (Electron surfaces those as stderr stacks, and third-
    // party process 'unhandledRejection' handlers would fire on it).
    await autoUpdater.checkForUpdates().catch(() => {});
  } catch (error) {
    console.warn('Auto-update unavailable; continuing without it:', error);
  }
}

// Files passed on the command line: Windows/Linux file associations,
// `media-markdown-converter ./scan.png`, and the AppImage/deb `Exec=... %U`
// desktop entries. Collected before the window exists; delivered once the
// renderer has loaded.
queueOpenFiles(openFilesFromArgv(process.argv));

// Double-clicking a file (or relaunching) while the app is already running has
// to surface in the existing window instead of starting a second process.
const ownsSingleInstanceLock = app.requestSingleInstanceLock();
if (!ownsSingleInstanceLock) {
  app.quit();
} else {
  app.on('second-instance', (_event, argv) => {
    focusMainWindow();
    queueOpenFiles(openFilesFromArgv(argv));
  });
}

// macOS hands launch-time documents through this event instead of argv, and it
// can fire before the app is ready — hence top-level registration.
app.on('open-file', (event, filePath) => {
  event.preventDefault();
  queueOpenFiles([filePath]);
  focusMainWindow();
});

app.whenReady().then(() => {
  // A non-primary instance is already on its way out; don't build a window it
  // would only have to tear down.
  if (!ownsSingleInstanceLock) return;

  // Defense-in-depth: converted output is rendered as markdown/HTML in the
  // renderer, and LLM API keys live in that same renderer's JS (required by
  // the SDKs' dangerouslyAllowBrowser mode). A strict script-src blocks an
  // injected <script>/inline-handler from running even if some future XSS
  // vector appears. connect-src stays open since users can point providers
  // at arbitrary local/remote base URLs (LM Studio, Ollama, self-hosted).
  if (!isDev) {
    session.defaultSession.webRequest.onHeadersReceived((details, callback) => {
      callback({
        responseHeaders: {
          ...details.responseHeaders,
          'Content-Security-Policy': [
            "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; media-src 'self' data: blob:; font-src 'self' data:; connect-src 'self' https: http: ws: wss:;",
          ],
        },
      });
    });
  }

  // IPC registration (PLAN.md C3): the handlers now live in electron/ipc/*
  // and were moved out of this file unchanged — the handler name strings
  // there are the wire protocol with electron/preload.ts. Registration order
  // is irrelevant today (all names are distinct), but keep this block before
  // createWindow() so no renderer can exist before its handlers are wired.
  // getMainWindow is a getter, never a cached window: createWindow()
  // reassigns mainWindow when macOS activate re-creates it, so the modules
  // must read it on every call.
  registerConfigIpc({ configPath });
  registerFileIpc({ getMainWindow: () => mainWindow });
  registerWindowIpc({ getMainWindow: () => mainWindow });
  registerAudioIpc();
  // Lane G: open-with delivery (drain of the queue above), the watch-folder
  // session and the history log. The queue crosses as a thunk — the same
  // deps-seam shape as getMainWindow — so this module never gains an
  // ipc→main import cycle.
  registerSystemIpc({
    getMainWindow: () => mainWindow,
    drainPendingOpenFiles,
    historyPath,
  });

  createWindow();

  void setupAutoUpdater();
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    app.quit();
  }
});

app.on('activate', () => {
  if (BrowserWindow.getAllWindows().length === 0) {
    createWindow();
  }
});
