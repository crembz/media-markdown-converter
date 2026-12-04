// CLI-side long-audio splitting (PLAN-FEATURES lane K). The Electron app
// splits through the main process (electron/ipc/audio.ts) via
// window.electronAPI — which does not exist under plain Node, so the CLI has
// always died on long recordings at the provider's request timeout. This
// module spawns the same bundled ffmpeg-static binary directly and produces
// the same sequential MP3 segments the renderer's chunked-transcription path
// feeds to the per-chunk POST loop.
//
// The binary resolution + spawn argument builder are pure exports so unit
// tests cover them without launching ffmpeg (spawning in CI would couple the
// suite to the bundled binary's presence).
import { spawn } from 'child_process';
import { constants as fsConstants, promises as fs } from 'fs';
import { join, sep } from 'path';
// Static import on purpose: under the CLI's CommonJS output the dynamic
// `(await import('ffmpeg-static')).default` idiom used in the Electron build
// would skip esModuleInterop's default-wrapping (ffmpeg-static assigns
// module.exports directly), yielding undefined. The interop'd static import
// resolves the string path in both tsc-CJS and vitest/esbuild.
import ffmpegStaticPath from 'ffmpeg-static';

/**
 * Rewrite an `app.asar/...` path to `app.asar.unpacked/...` so spawn() can
 * exec the binary (the kernel can't traverse the asar archive file as a
 * directory). Mirrors resolveFfmpegBinary in electron/ipc/audio.ts — a no-op
 * for unpackaged/dev paths, which contain no `app.asar` segment.
 */
export function resolveFfmpegBinary(rawPath: string): string {
  return rawPath.replace(`app.asar${sep}`, `app.asar.unpacked${sep}`);
}

/**
 * ffmpeg argv for a fixed-duration MP3 segment split: the segment muxer
 * writes chunk_0000.mp3, chunk_0001.mp3, … matching electron/ipc/audio.ts
 * flag-for-flag (libmp3lame + 128k to keep each upload small,
 * reset_timestamps so every segment starts at 0, -y to overwrite).
 */
export function buildSegmentArgs(inputPath: string, chunkSeconds: number, outputPattern: string): string[] {
  return [
    '-i', inputPath,
    '-f', 'segment',
    '-segment_time', String(chunkSeconds),
    '-c:a', 'libmp3lame',
    '-b:a', '128k',
    '-reset_timestamps', '1',
    '-y',
    outputPattern,
  ];
}

/**
 * Split `inputPath` into ≤ chunkSeconds-long MP3 segments written into
 * `outDir` (created if missing) and return their paths in playback order.
 * The caller owns the directory and is responsible for removing it.
 */
export async function splitAudioToMp3Segments(
  inputPath: string,
  chunkSeconds: number,
  outDir: string,
): Promise<string[]> {
  if (!ffmpegStaticPath) {
    throw new Error('ffmpeg binary not available (ffmpeg-static failed to resolve a path for this platform)');
  }
  const ffmpegPath = resolveFfmpegBinary(ffmpegStaticPath);
  // Surface a missing/unexecutable binary as itself rather than as a bare
  // spawn errno, which reads as a mystery once the asar indirection is in play.
  try {
    await fs.access(ffmpegPath, fsConstants.X_OK);
  } catch {
    throw new Error(`ffmpeg binary is missing or not executable at ${ffmpegPath}`);
  }

  await fs.mkdir(outDir, { recursive: true });
  const outputPattern = join(outDir, 'chunk_%04d.mp3');

  await new Promise<void>((resolve, reject) => {
    const proc = spawn(ffmpegPath, buildSegmentArgs(inputPath, chunkSeconds, outputPattern));
    let stderr = '';
    proc.stderr?.on('data', (chunk) => { stderr += chunk.toString(); });
    proc.on('error', reject);
    proc.on('close', (code) => {
      if (code === 0) resolve();
      else reject(new Error(`ffmpeg exited with code ${code}: ${stderr.slice(-1000)}`));
    });
  });

  const entries = await fs.readdir(outDir);
  const files = entries.filter((f) => f.endsWith('.mp3')).sort().map((f) => join(outDir, f));
  if (files.length === 0) {
    throw new Error('ffmpeg produced no output audio segments');
  }
  return files;
}
