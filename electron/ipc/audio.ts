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

// Resolve + validate the bundled ffmpeg binary for the probes below, or null
// when unavailable (unsupported platform build of ffmpeg-static, or the
// unpacked copy is missing in a packaged install). splitAudioFile keeps its
// own inline resolution because it must THROW a specific message there —
// a split with no ffmpeg is a hard failure, a duration probe is not.
async function resolveFfmpegPathOrNull(): Promise<string | null> {
  const resolved = (await import('ffmpeg-static')).default;
  if (!resolved) return null;
  const ffmpegPath = resolveFfmpegBinary(resolved);
  try {
    await fs.access(ffmpegPath, fsConstants.X_OK);
  } catch {
    return null;
  }
  return ffmpegPath;
}

// Extract the duration in fractional seconds from ffmpeg's metadata output,
// e.g. "Duration: 03:36:07.12, start: 0.000000, bitrate: 123 kb/s". An
// unknown duration prints "Duration: N/A", which deliberately does not match
// (the caller then reports "unknown" rather than guessing 0).
function parseFfmpegDuration(stderr: string): number | null {
  const m = /Duration:\s*(\d+):(\d{1,2}):(\d{1,2}(?:\.\d+)?)/.exec(stderr);
  if (!m) return null;
  const seconds = Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3]);
  return Number.isFinite(seconds) ? seconds : null;
}

// Probe a file's duration by running `ffmpeg -hide_banner -i <path>` with NO
// output argument: ffmpeg prints the metadata block to stderr and then exits
// with code 1 almost immediately — that nonzero exit is the *expected*
// outcome here, not a failure. Consequently this promise only ever resolves
// (never rejects): spawn error, unparseable/absent metadata, and a probe
// still running after 15s (corrupt container, stalled network mount) all
// resolve null so callers can silently fall back to "unknown duration".
function probeAudioDuration(ffmpegPath: string, filePath: string): Promise<number | null> {
  return import('child_process').then(({ spawn }) => new Promise<number | null>((resolve) => {
    let proc: ReturnType<typeof spawn>;
    try {
      proc = spawn(ffmpegPath, ['-hide_banner', '-i', filePath]);
    } catch {
      resolve(null);
      return;
    }
    let stderr = '';
    let settled = false;
    const finish = (value: number | null) => {
      if (settled) return;
      settled = true;
      resolve(value);
    };
    const timer = setTimeout(() => {
      proc.kill('SIGKILL');
      // Metadata usually prints before any stall, so salvage a partial read.
      finish(parseFfmpegDuration(stderr));
    }, 15_000);
    proc.stderr?.on('data', (chunk) => { stderr += chunk.toString(); });
    // Drain stdout so ffmpeg can never block on a full pipe we never read.
    proc.stdout?.resume();
    proc.on('error', () => { clearTimeout(timer); finish(null); });
    proc.on('close', () => { clearTimeout(timer); finish(parseFfmpegDuration(stderr)); });
  }));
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
// `onProgress` (optional) receives fractional audio-seconds encoded, throttled
// to ~1/s plus a guaranteed final tick — the long-audio hang fix: the renderer
// can tell "still encoding" from "hung" on multi-hour recordings.
async function splitAudioFile(sourcePath: string, chunkSeconds: number, deleteSource: boolean, onProgress?: (outSeconds: number) => void): Promise<{ dir: string; files: string[] }> {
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
        // Machine-readable encoding progress on STDOUT (one key=value block
        // per update). -progress writes to its own stream precisely so
        // stdout stays clean for it and stderr keeps carrying the log/error
        // text we still accumulate below for the failure message — the two
        // must never be conflated.
        '-progress', 'pipe:1',
        '-y',
        outputPattern,
      ]);
      let stderr = '';
      proc.stderr?.on('data', (chunk) => { stderr += chunk.toString(); });

      // 'out_time_us' AND 'out_time_ms' are both MICROseconds despite the
      // names — the *_ms key is an ffmpeg misnomer, not a milliseconds unit,
      // so parse them identically.
      const outTimeLine = /out_time_(?:us|ms)=(\d+)/;
      let stdoutBuf = '';
      let lastSentAt = 0;                  // wall clock of last emit; 0 = none yet
      let lastSentOut: number | null = null;
      let latestOut: number | null = null; // newest parsed value, for the final tick
      const emit = (outSeconds: number, force: boolean) => {
        if (!onProgress) return;
        const now = Date.now();
        // Throttle to ~1/s, but the very first update always goes through so
        // the bar starts moving immediately on a long file.
        if (!force && lastSentAt !== 0 && now - lastSentAt < 1000) return;
        lastSentAt = now;
        lastSentOut = outSeconds;
        onProgress(outSeconds);
      };
      proc.stdout?.on('data', (chunk) => {
        stdoutBuf += chunk.toString();
        let nl: number;
        while ((nl = stdoutBuf.indexOf('\n')) >= 0) {
          const line = stdoutBuf.slice(0, nl);
          stdoutBuf = stdoutBuf.slice(nl + 1);
          const m = outTimeLine.exec(line);
          if (!m) continue;
          latestOut = Number(m[1]) / 1_000_000;
          emit(latestOut, lastSentOut === null);
        }
      });
      proc.on('error', reject);
      proc.on('close', (code) => {
        // Final tick: the tail update was likely throttled away, and callers
        // want the bar to land on the true end. Skip a duplicate of what we
        // just sent. (Runs before the reject path too — progress during a
        // failed split is still useful to whoever is watching.)
        if (latestOut !== null && latestOut !== lastSentOut) onProgress?.(latestOut);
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

// Progress push for the split handlers below (channel 'split-audio-progress',
// payload { outSeconds }): added with the long-audio hang fix, while the
// existing channel names and return shapes stay byte-frozen. Sent to
// event.sender — not every window — so a push follows the window that
// started THIS split.
function makeProgressSender(event: Electron.IpcMainInvokeEvent): (outSeconds: number) => void {
  return (outSeconds: number) => {
    try {
      event.sender.send('split-audio-progress', { outSeconds });
    } catch {
      // Sender window closed mid-split; progress is fire-and-forget.
    }
  };
}

export function registerAudioIpc(): void {
  ipcMain.handle('split-audio-file', async (event, filePath: string, chunkSeconds: number) => {
    return splitAudioFile(assertSafePath(filePath, 'split-audio-file'), chunkSeconds, false, makeProgressSender(event));
  });

  ipcMain.handle('split-audio', async (event, audioBase64: string, chunkSeconds: number) => {
    const os = await import('os');
    const stagingDir = await fs.mkdtemp(join(os.tmpdir(), 'mmc-audio-in-'));
    const inputPath = join(stagingDir, 'input');
    try {
      await fs.writeFile(inputPath, Buffer.from(audioBase64, 'base64'));
      return await splitAudioFile(inputPath, chunkSeconds, true, makeProgressSender(event));
    } finally {
      await fs.rm(stagingDir, { recursive: true, force: true }).catch(() => {});
    }
  });

  // Duration probe for the chunking planner: how long IS this recording,
  // before we commit to splitting it. Never rejects — see probeAudioDuration.
  ipcMain.handle('get-audio-duration', async (_event, filePath: string): Promise<number | null> => {
    const safePath = assertSafePath(filePath, 'get-audio-duration');
    const ffmpegPath = await resolveFfmpegPathOrNull();
    if (!ffmpegPath) return null;
    return probeAudioDuration(ffmpegPath, safePath);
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
