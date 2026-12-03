// Audio IPC: ffmpeg-based splitting of long recordings plus temp-dir
// cleanup. Split out of electron/main.ts (PLAN.md C3) as a pure move —
// handler names, argument shapes and thrown message texts are unchanged.
import { ipcMain } from 'electron';
import { constants as fsConstants, promises as fs } from 'fs';
import { join, sep } from 'path';
import { tmpdir } from 'os';
// Leaf module under src/ so its logic is unit-testable by vitest without
// importing electron (same value-import precedent as fileKind.ts).
import { assertCleanupTempTarget, assertSafePath } from '../../src/utils/pathGuards';

// ffmpeg-static resolves its binary as `path.join(__dirname, 'ffmpeg')` and
// does no asar rewriting of its own. In a packaged build __dirname is inside
// app.asar, so the path it hands back is
// resources/app.asar/node_modules/ffmpeg-static/ffmpeg. Electron's fs shim
// makes that path readable (electron-builder's asarUnpack leaves the real
// bytes in app.asar.unpacked and marks the asar entry unpacked), but spawn()
// goes to the kernel directly, which walks app.asar — a regular file — as a
// directory component and fails with ENOTDIR. Point spawn at the unpacked
// copy instead. Unpackaged runs contain no 'app.asar' segment, so this is a
// no-op in dev.
function resolveFfmpegBinary(rawPath: string): string {
  return rawPath.replace(`app.asar${sep}`, `app.asar.unpacked${sep}`);
}

// Splits a long audio recording into sequential MP3 chunks via ffmpeg,
// run here in the main process rather than decoding in the renderer.
// OpenRouter's dedicated transcription endpoint died on long single
// requests even when the upstream provider completed successfully server
// side (confirmed live: a long single-file request failed client-side with
// a bare network error, yet OpenRouter's own request log showed it routed
// and returned OK) — so this isn't purely the documented 60s processing
// timeout, but some other client/connection-duration limit on long-lived
// requests. Splitting into small, fast-uploading chunks sidesteps it either
// way. MP3 instead of WAV keeps each chunk's upload small (a 5-minute WAV
// chunk is ~50MB; the equivalent MP3 is a fraction of that), which reduces
// how long any single request's connection stays open. ffmpeg also
// processes audio as a stream rather than loading the whole file into
// memory (unlike the Web Audio API's decodeAudioData, used by an earlier,
// since-removed version of this splitting logic, which held the *entire*
// recording as raw Float32 PCM at once — a GB+ allocation for anything past
// ~20-30 minutes that was crashing the renderer outright).
//
// Two entry points share this: split-audio-file takes a path and hands it
// straight to ffmpeg, while split-audio takes base64 for callers that only
// hold the bytes (a single file dropped into the window). Prefer the path
// form — the base64 form sends the whole recording across IPC, after the
// renderer already read it from disk through this same process, so a long
// recording crossed the boundary twice at ~1.33x its size.
async function splitAudioFile(sourcePath: string, chunkSeconds: number, deleteSource: boolean): Promise<{ dir: string; files: string[] }> {
  const os = await import('os');
  const { spawn } = await import('child_process');
  const resolvedFfmpeg = (await import('ffmpeg-static')).default;
  if (!resolvedFfmpeg) {
    throw new Error('ffmpeg binary not available (ffmpeg-static failed to resolve a path for this platform)');
  }
  const ffmpegPath = resolveFfmpegBinary(resolvedFfmpeg);
  // Surface a missing/unexecutable binary as itself rather than as a bare
  // spawn errno, which reads as a mystery once the asar indirection is in play.
  try {
    await fs.access(ffmpegPath, fsConstants.X_OK);
  } catch {
    throw new Error(`ffmpeg binary is missing or not executable at ${ffmpegPath}`);
  }

  const tempDir = await fs.mkdtemp(join(os.tmpdir(), 'mmc-audio-'));

  try {
    const inputPath = sourcePath;

    const outputPattern = join(tempDir, 'chunk_%04d.mp3');
    await new Promise<void>((resolve, reject) => {
      const proc = spawn(ffmpegPath, [
        '-i', inputPath,
        '-f', 'segment',
        '-segment_time', String(chunkSeconds),
        '-c:a', 'libmp3lame',
        '-b:a', '128k',
        '-reset_timestamps', '1',
        '-y',
        outputPattern,
      ]);
      let stderr = '';
      proc.stderr?.on('data', (chunk) => { stderr += chunk.toString(); });
      proc.on('error', reject);
      proc.on('close', (code) => {
        if (code === 0) resolve();
        else reject(new Error(`ffmpeg exited with code ${code}: ${stderr.slice(-1000)}`));
      });
    });

    // Only ever removes a temp copy this process wrote; never the user's file.
    if (deleteSource) await fs.unlink(inputPath).catch(() => {});

    const entries = await fs.readdir(tempDir);
    const files = entries.filter((f) => f.endsWith('.mp3')).sort().map((f) => join(tempDir, f));
    if (files.length === 0) {
      throw new Error('ffmpeg produced no output audio segments');
    }
    return { dir: tempDir, files };
  } catch (error) {
    await fs.rm(tempDir, { recursive: true, force: true }).catch(() => {});
    throw error;
  }
}

export function registerAudioIpc(): void {
  ipcMain.handle('split-audio-file', async (_event, filePath: string, chunkSeconds: number) => {
    return splitAudioFile(assertSafePath(filePath, 'split-audio-file'), chunkSeconds, false);
  });

  ipcMain.handle('split-audio', async (_event, audioBase64: string, chunkSeconds: number) => {
    const os = await import('os');
    const stagingDir = await fs.mkdtemp(join(os.tmpdir(), 'mmc-audio-in-'));
    const inputPath = join(stagingDir, 'input');
    try {
      await fs.writeFile(inputPath, Buffer.from(audioBase64, 'base64'));
      return await splitAudioFile(inputPath, chunkSeconds, true);
    } finally {
      await fs.rm(stagingDir, { recursive: true, force: true }).catch(() => {});
    }
  });

  // Recursive delete, so this is the one handler where an unchecked path would
  // be genuinely destructive: it previously removed whatever the renderer named.
  // Confined to the temp directories this process creates (the check itself
  // lives in src/utils/pathGuards.ts so it can be unit-tested).
  ipcMain.handle('cleanup-temp-dir', async (_event, dirPath: string): Promise<void> => {
    const target = assertCleanupTempTarget(dirPath, tmpdir());

    await fs.rm(target, { recursive: true, force: true }).catch(() => {});
  });
}
