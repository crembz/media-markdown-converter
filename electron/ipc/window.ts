// Window-control IPC: the custom title-bar buttons on Windows/Linux call
// these. Split out of electron/main.ts (PLAN.md C3) as a pure move — handler
// names, argument shapes and thrown message texts are unchanged.
import { ipcMain } from 'electron';
import type { BrowserWindow } from 'electron';

export interface WindowIpcDeps {
  // A getter, never a cached reference: createWindow() replaces the window
  // when the app is re-activated on macOS.
  getMainWindow: () => BrowserWindow | null;
}

export function registerWindowIpc(deps: WindowIpcDeps): void {
  const { getMainWindow } = deps;

  ipcMain.handle('window-minimize', (): void => {
    getMainWindow()?.minimize();
  });

  ipcMain.handle('window-maximize', (): void => {
    if (getMainWindow()?.isMaximized()) {
      getMainWindow()?.unmaximize();
    } else {
      getMainWindow()?.maximize();
    }
  });

  ipcMain.handle('window-close', (): void => {
    getMainWindow()?.close();
  });

  ipcMain.handle('window-is-maximized', (): boolean => {
    return getMainWindow()?.isMaximized() ?? false;
  });
}
