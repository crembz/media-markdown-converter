// File-system IPC: media reads, markdown writes, existence checks, the
// output-directory dialog and "open folder" — the handlers that touch
// renderer-supplied paths. Split out of electron/main.ts (PLAN.md C3) as a
// pure move — handler names, argument shapes and thrown message texts are
// unchanged.
import { dialog, ipcMain, shell } from 'electron';
import type { BrowserWindow } from 'electron';
import { promises as fs } from 'fs';
// Value import — fileKind.ts is a dependency-free leaf module, so this pulls
// only the MIME tables into the main bundle, not the renderer's graph.
import { mimeTypeForPath } from '../../src/utils/fileKind';
// Same leaf-module precedent: pathGuards.ts lives under src/ so its logic is
// unit-testable by vitest without importing electron.
import {
  READABLE_EXTENSIONS,
  assertExtension,
  assertSafePath,
} from '../../src/utils/pathGuards';

export interface FileIpcDeps {
  // A getter, never a cached reference: createWindow() replaces the window
  // when the app is re-activated on macOS.
  getMainWindow: () => BrowserWindow | null;
}

export function registerFileIpc(deps: FileIpcDeps): void {
  const { getMainWindow } = deps;

  ipcMain.handle('read-file-as-base64', async (_event, filePath: string): Promise<string> => {
    filePath = assertExtension(filePath, READABLE_EXTENSIONS, 'read-file-as-base64');
    try {
      const buffer = await fs.readFile(filePath);
      return `data:${mimeTypeForPath(filePath)};base64,` + buffer.toString('base64');
    } catch (error) {
      throw new Error(`Failed to read file: ${(error as Error).message}`, { cause: error });
    }
  });

  // Raw bytes for callers that only need the data, not a data URI — skips the
  // base64 encode here and the decode on the renderer side (~33% less to copy
  // across the IPC boundary). Uint8Array survives structured cloning intact.
  ipcMain.handle('read-file-bytes', async (_event, filePath: string): Promise<Uint8Array> => {
    filePath = assertExtension(filePath, READABLE_EXTENSIONS, 'read-file-bytes');
    try {
      const buffer = await fs.readFile(filePath);
      return new Uint8Array(buffer.buffer, buffer.byteOffset, buffer.byteLength);
    } catch (error) {
      throw new Error(`Failed to read file: ${(error as Error).message}`, { cause: error });
    }
  });

  ipcMain.handle('write-file', async (_event, filePath: string, content: string, opts?: { exclusive?: boolean }): Promise<void> => {
    // The app only ever writes converted markdown.
    filePath = assertExtension(filePath, ['.md'], 'write-file');
    // IPC args are runtime data, not compiler-checked: honour `exclusive` only
    // when it is an actual boolean, ignore anything else the renderer sent.
    const exclusive = typeof opts?.exclusive === 'boolean' && opts.exclusive;
    try {
      // 'wx' is O_EXCL: an exclusive write fails with EEXIST instead of
      // clobbering a file that appeared after the renderer's conflict check.
      await fs.writeFile(filePath, content, { encoding: 'utf-8', flag: exclusive ? 'wx' : 'w' });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'EEXIST') {
        throw new Error(`write-file: target already exists: ${filePath} (not overwritten)`, { cause: error });
      }
      throw new Error(`Failed to write file: ${(error as Error).message}`, { cause: error });
    }
  });

  ipcMain.handle('open-directory-dialog', async (): Promise<string | null> => {
    try {
      const result = await dialog.showOpenDialog(getMainWindow()!, {
        properties: ['openDirectory'],
      });
      return result.canceled ? null : result.filePaths[0] || null;
    } catch (error) {
      throw new Error(`Directory dialog error: ${(error as Error).message}`, { cause: error });
    }
  });

  ipcMain.handle('open-folder', async (_event, folderPath: string): Promise<void> => {
    try {
      // shell.openPath returns '' on success, or the platform error string.
      const result = await shell.openPath(folderPath);
      if (result) throw new Error(result);
    } catch (error) {
      throw new Error(`Failed to open folder: ${(error as Error).message}`, { cause: error });
    }
  });

  // D12: reveal a converted file in the OS file manager (PLAN.md "Show in
  // folder" in the live output panel). Resolves silently when nothing exists
  // at the path — the panel button must never error on a stale path; only an
  // unsafe path or a failed reveal rejects.
  ipcMain.handle('show-in-folder', async (_event, filePath: string): Promise<void> => {
    filePath = assertSafePath(filePath, 'show-in-folder');
    try {
      await fs.access(filePath);
    } catch {
      return; // ENOENT and friends: nothing to reveal, resolve quietly.
    }
    // showItemInFolder is fire-and-forget: it returns void, so there is no
    // platform error to observe. If it throws synchronously, the invoke
    // rejects and the caller surfaces the message.
    shell.showItemInFolder(filePath);
  });

  ipcMain.handle('file-exists', async (_event, filePath: string): Promise<boolean> => {
    // Was the only renderer-path handler without this guard; the renderer
    // always builds absolute paths, so this cannot regress in practice.
    filePath = assertSafePath(filePath, 'file-exists');
    try {
      await fs.access(filePath);
      return true;
    } catch {
      return false;
    }
  });
}
