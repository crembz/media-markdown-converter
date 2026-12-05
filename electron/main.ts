import { app, BrowserWindow, ipcMain, Menu, nativeTheme, screen, session, shell } from 'electron';
import { extname, isAbsolute, join } from 'path';
import { fileURLToPath } from 'url';
import { readFileSync, writeFileSync } from 'fs';
// Leaf module under src/ (same value-import precedent as the MIME tables the
// IPC layer pulls in), so the OS-argument filter and the IPC read-guard can
// never drift apart on which extensions the app actually opens.
import { READABLE_EXTENSIONS } from '../src/utils/pathGuards';
// Leaf module under src/ (same value-import precedent): the window background
// must match the renderer's --bg token per scheme so neither scheme ever
// opens on a foreign colour. theme.test.ts pins the constants to the
// stylesheet's light-dark() pair; resolveScheme is the SAME pure resolver the
// renderer uses (src/App.tsx), so main and renderer cannot disagree. The
// titleBarOverlay* constants (PLAN.md D8) ride the same module for the same
// reason — the OS-drawn caption buttons must match --chrome/--text.
import {
  backgroundForScheme,
  resolveScheme,
  titleBarOverlayForScheme,
  type Appearance,
} from '../src/utils/theme';
import { registerAudioIpc } from './ipc/audio';
import { registerConfigIpc } from './ipc/config';
import { registerFileIpc } from './ipc/files';
import { registerSystemIpc } from './ipc/system';
import { registerUpdaterIpc, startupUpdateCheck } from './ipc/updater';
import { registerWindowIpc } from './ipc/window';

const isDev = process.env.NODE_ENV === 'development';
// macOS drives native chrome (frame, traffic lights, default menu with Edit
// roles for copy/paste); Windows/Linux hide the native title bar and let the
// OS draw the caption buttons over it (titleBarOverlay, PLAN.md D8), and run
// with no application menu.
const isMac = process.platform === 'darwin';

const userDataPath = app.getPath('userData');
const configPath = join(userDataPath, 'config.json');
const windowStatePath = join(userDataPath, 'window-state.json');
// Append-only conversion history (lane G): one JSONL line per converted or
// failed job, written by electron/ipc/system.ts.
const historyPath = join(userDataPath, 'conversion-history.jsonl');

const DEFAULT_WINDOW_WIDTH = 1200;
const DEFAULT_WINDOW_HEIGHT = 800;
// Hard floor for a resized window (PLAN.md D4): below this the two-pane
// layout stops being usable rather than merely tight. A smaller saved
// geometry still restores (see MIN_RESTORE_* — those guard against corrupt
// data, not tight sizes); Electron clamps it up at construction, and the
// resize listener then persists the clamped bounds.
const MIN_WINDOW_WIDTH = 720;
const MIN_WINDOW_HEIGHT = 480;
// A saved window smaller than this is corrupt data, not a real resize.
const MIN_RESTORE_WIDTH = 200;
const MIN_RESTORE_HEIGHT = 150;
// A restored window has to overlap some display by at least this much on both
// axes, or its title bar is unreachable (monitor unplugged since last run).
const MIN_VISIBLE_ON_DISPLAY = 64;
const WINDOW_STATE_SAVE_DEBOUNCE_MS = 500;

let mainWindow: BrowserWindow | null = null;

// ---------------------------------------------------------------------------
// Theme (PLAN.md D7)
//
// The renderer owns the choice (config.appearance) and paints itself via the
// data-theme attribute; this side only needs the SAME value for the window
// backgroundColor and nativeTheme (native widgets, and the prefers-color-scheme
// the renderer's matchMedia sees). Chosen mechanism: a 'set-theme' send from
// the renderer (preload's setTheme) PLUS a guarded plaintext read at startup —
// same precedent as watchFolderConfigured below — because the FIRST paint
// happens before any renderer code runs and must already match the saved
// choice. nativeTheme.themeSource alone can't paint backgroundColor, so the
// renderer push is needed regardless; the startup read only removes the
// launch flash for explicit light/dark users.
// ---------------------------------------------------------------------------
let storedAppearance: Appearance = 'system';

/**
 * The saved appearance choice, read straight from config.json (guarded
 * plaintext read — same shape as watchFolderConfigured: unreadable/corrupt/
 * unknown value all mean 'system', today's behaviour). Only the appearance
 * key is looked at; nothing about the file's other contents is logged.
 */
function readStoredAppearance(): Appearance {
  try {
    const parsed = JSON.parse(readFileSync(configPath, 'utf-8')) as { appearance?: unknown };
    if (parsed?.appearance === 'light' || parsed?.appearance === 'dark') return parsed.appearance;
  } catch {
    // No config yet, or unreadable — 'system' is the correct default.
  }
  return 'system';
}

/** Point nativeTheme + the window background at the current choice. Idempotent;
 *  safe before the window exists (the backgroundColor then lands at creation). */
function applyTheme(): void {
  nativeTheme.themeSource = storedAppearance;
  // resolveScheme ignores systemDark for explicit choices, so the only scheme
  // this reads is the OS one — and nativeTheme.shouldUseDarkColors IS the OS
  // reading while themeSource is 'system' (the value set one line above).
  const scheme = resolveScheme(storedAppearance, nativeTheme.shouldUseDarkColors);
  mainWindow?.setBackgroundColor(backgroundForScheme(scheme));
  // PLAN.md D8: the OS-drawn caption buttons do NOT follow nativeTheme on
  // Windows (electron/electron#45958), so every theme signal — the startup
  // seed, the nativeTheme 'updated' flip and the renderer's 'set-theme' push
  // — re-asserts the overlay colours here. No-op on macOS and under headless
  // ozone (no overlay was requested — calling setTitleBarOverlay there hits
  // the same null-delegate crash as the constructor), and safe before the
  // window exists (the constructor options carry the same values).
  if (titleBarOverlayEnabled()) mainWindow?.setTitleBarOverlay(titleBarOverlayForScheme(scheme));
}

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

// Last known un-maximized bounds. Windows/Linux windows with a hidden title
// bar report maximized (or off-by-one) bounds from getBounds(), so while the
// window is maximized the file keeps these instead of re-reading the window.
let normalBounds: WindowBounds | null = null;
let windowStateTimer: ReturnType<typeof setTimeout> | null = null;

/**
 * PLAN.md D8 spike finding (measured on Electron 45.6.0, Linux): the
 * window-controls overlay SIGSEGVs at window creation under headless ozone —
 * a jump through a null function pointer, there being no window surface for
 * the caption-button view to attach to. Headless ozone is exactly how the
 * e2e smoke suite, the ui:shots harness and CI run the app, so the overlay is
 * skipped in that configuration ONLY: the renderer feature-detects
 * navigator.windowControlsOverlay, sees visible:false (measured: the API
 * object exists under headless Electron 45 but never becomes visible), and
 * draws its custom caption cluster (the documented fallback). Real
 * Windows/Linux desktops — including Linux with X11/Wayland, whose WCO
 * support landed around Electron 30 and matured in 43/44 — keep the
 * OS-drawn buttons.
 */
function linuxHeadlessOzone(): boolean {
  return process.platform === 'linux' && process.argv.includes('--ozone-platform=headless');
}

/** Whether this window should ask for the OS-drawn caption buttons (D8). */
function titleBarOverlayEnabled(): boolean {
  return !isMac && !linuxHeadlessOzone();
}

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
  const { bounds, maximized } = resolveWindowGeometry();

  mainWindow = new BrowserWindow({
    x: bounds.x || undefined,
    y: bounds.y || undefined,
    width: bounds.width,
    height: bounds.height,
    minWidth: MIN_WINDOW_WIDTH,
    minHeight: MIN_WINDOW_HEIGHT,
    // Paint the window with the resolved scheme's base surface before the
    // renderer's first paint; Electron's #FFFFFF default flashes at launch
    // behind either scheme (D7 — see the Theme block above).
    backgroundColor: backgroundForScheme(resolveScheme(storedAppearance, nativeTheme.shouldUseDarkColors)),
    // macOS: keep the native frame but hide the title bar so the app content
    // extends under it, using the native traffic-light controls.
    // Windows/Linux (PLAN.md D8): native frame with a hidden title bar and
    // the OS-drawn window-controls overlay, coloured to match the app title
    // bar (skipped under headless ozone — see linuxHeadlessOzone). The
    // renderer feature-detects navigator.windowControlsOverlay and keeps its
    // custom caption cluster ONLY as the fallback for hosts without the
    // overlay; the minimise/maximise/close IPC and the maximized tracking
    // stay until the hand checks on real desktops retire them. Overlay
    // colours are re-applied by applyTheme() on every theme signal
    // (electron/electron#45958).
    frame: true,
    titleBarStyle: isMac ? 'hiddenInset' : 'hidden',
    titleBarOverlay: titleBarOverlayEnabled()
      ? titleBarOverlayForScheme(resolveScheme(storedAppearance, nativeTheme.shouldUseDarkColors))
      : undefined,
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
 * The updater's guts live in electron/ipc/updater.ts (lazy electron-updater
 * import, one-line error logging, restart dialog, `update-status` pushes);
 * this function is only the startup gate, and the gate stays here because
 * configPath/watchFolderConfigured are main's. The isDev/isPackaged guard
 * mirrors the module's own `supported` notion and skips it entirely in runs
 * with no `app-update.yml` — see the doc comment at the top of updater.ts for
 * the full laziness/CI-channel rationale.
 */
async function setupAutoUpdater(): Promise<void> {
  if (isDev || !app.isPackaged) return;
  if (watchFolderConfigured()) {
    console.log('Watch folder configured — skipping updater startup check (unattended mode)');
    return;
  }
  await startupUpdateCheck();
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

  // Packaged builds otherwise get Electron's default menu (File/Edit/View/
  // Window, including Reload and Toggle Dev Tools) — wrong for a converter
  // app, and its accelerators stay live even on our frameless window. macOS
  // keeps the default menu: its Edit roles are what provide copy/paste and
  // the app-menu conventions.
  if (!isMac) {
    Menu.setApplicationMenu(null);
  }

  // Defense-in-depth: converted output is rendered as markdown/HTML in the
  // renderer, and LLM API keys live in that same renderer's JS (required by
  // the SDKs' dangerouslyAllowBrowser mode). A strict script-src blocks an
  // injected <script>/inline-handler from running even if some future XSS
  // vector appears. connect-src stays open since users can point providers
  // at arbitrary local/remote base URLs (LM Studio, Ollama, self-hosted),
  // and must also allow data: — audioFormData decodes big base64 uploads via
  // a native data-URL fetch (see src/services/providers/shared/audio.ts).
  if (!isDev) {
    session.defaultSession.webRequest.onHeadersReceived((details, callback) => {
      callback({
        responseHeaders: {
          ...details.responseHeaders,
          'Content-Security-Policy': [
            "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; media-src 'self' data: blob:; font-src 'self' data:; connect-src 'self' data: https: http: ws: wss:;",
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
  // Updater surface (Settings "check for updates"): the startup check below
  // and the manual one share the module's in-flight promise, so this must be
  // registered before setupAutoUpdater runs.
  registerUpdaterIpc({ getMainWindow: () => mainWindow });

  // D7 theme wiring (see the Theme block above): seed the choice BEFORE the
  // first window so launch paints the saved scheme, then track runtime
  // changes from two directions — the renderer's 'set-theme' push (Settings
  // save) and nativeTheme's own 'updated' event (OS theme flip while in
  // 'system'). applyTheme is idempotent, so their overlap is harmless. The
  // handler stays here rather than in electron/ipc/* because it owns the
  // module-level storedAppearance state and the mainWindow this file creates;
  // the ipc/* modules get window access through the getMainWindow seam.
  storedAppearance = readStoredAppearance();
  applyTheme();
  nativeTheme.on('updated', applyTheme);
  ipcMain.on('set-theme', (_event, appearance: unknown) => {
    if (appearance !== 'system' && appearance !== 'light' && appearance !== 'dark') return;
    storedAppearance = appearance;
    applyTheme();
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
