import { describe, expect, it, vi } from 'vitest';
import { existsSync } from 'fs';
import { sep } from 'path';
import { tmpdir } from 'os';
import { buildSegmentArgs, resolveFfmpegBinary } from './ffmpegCli';

describe('resolveFfmpegBinary', () => {
  it('rewrites an app.asar path to the unpacked copy', () => {
    const asar = `${sep}app${sep}resources${sep}app.asar${sep}node_modules${sep}ffmpeg-static${sep}ffmpeg`;
    const unpacked = `${sep}app${sep}resources${sep}app.asar.unpacked${sep}node_modules${sep}ffmpeg-static${sep}ffmpeg`;
    expect(resolveFfmpegBinary(asar)).toBe(unpacked);
  });

  it('is a no-op for unpackaged/dev paths', () => {
    const dev = `${sep}home${sep}user${sep}proj${sep}node_modules${sep}ffmpeg-static${sep}ffmpeg`;
    expect(resolveFfmpegBinary(dev)).toBe(dev);
  });

  it('does not double-rewrite an already-unpacked path', () => {
    // 'app.asar.unpacked' never matches the 'app.asar<sep>' needle (the
    // segment continues with '.unpacked', not a separator), so a path that
    // already went through the rewrite is returned untouched.
    const unpacked = `${sep}app${sep}resources${sep}app.asar.unpacked${sep}ffmpeg`;
    expect(resolveFfmpegBinary(unpacked)).toBe(unpacked);
  });

  it('rewrites only the first app.asar component', () => {
    const doubled = `${sep}app.asar${sep}x${sep}app.asar${sep}ffmpeg`;
    expect(resolveFfmpegBinary(doubled)).toBe(`${sep}app.asar.unpacked${sep}x${sep}app.asar${sep}ffmpeg`);
  });
});

describe('buildSegmentArgs', () => {
  it('builds the fixed ffmpeg segment-split argv (mirrors electron/ipc/audio.ts)', () => {
    expect(buildSegmentArgs('/tmp/in.webm', 300, '/tmp/out/chunk_%04d.mp3')).toEqual([
      '-i', '/tmp/in.webm',
      '-f', 'segment',
      '-segment_time', '300',
      '-c:a', 'libmp3lame',
      '-b:a', '128k',
      '-reset_timestamps', '1',
      '-y',
      '/tmp/out/chunk_%04d.mp3',
    ]);
  });

  it('stringifies the chunk length and keeps the output pattern last', () => {
    const args = buildSegmentArgs('a.mp3', 60, 'b%03d.mp3');
    expect(args).toContain('60');
    expect(args[args.length - 1]).toBe('b%03d.mp3');
  });
});

// splitAudioToMp3Segments' pre-spawn guards are covered against a freshly
// imported copy of the module with ffmpeg-static mocked to a chosen value, so
// the suite never launches the bundled binary (it must not depend on the
// binary's presence, and a real spawn in CI would couple tests to ffmpeg).
async function loadWithFfmpegPath(pathValue: string | null) {
  vi.resetModules();
  vi.doMock('ffmpeg-static', () => ({ default: pathValue }));
  return import('./ffmpegCli');
}

describe('splitAudioToMp3Segments', () => {
  it('rejects when ffmpeg-static resolves no path for the platform', async () => {
    const mod = await loadWithFfmpegPath(null);
    await expect(mod.splitAudioToMp3Segments('/tmp/in.webm', 300, '/tmp/out')).rejects.toThrow(
      /ffmpeg binary not available/,
    );
  });

  it('names the path when the resolved binary is missing or not executable', async () => {
    const mod = await loadWithFfmpegPath('/definitely/not/here/ffmpeg');
    await expect(mod.splitAudioToMp3Segments('/tmp/in.webm', 300, '/tmp/out')).rejects.toThrow(
      /ffmpeg binary is missing or not executable at \/definitely\/not\/here\/ffmpeg/,
    );
  });

  it('fails before touching the output directory', async () => {
    const mod = await loadWithFfmpegPath(null);
    const outDir = `${tmpdir()}${sep}mmc-test-unused-${process.pid}-${Date.now()}`;
    await expect(mod.splitAudioToMp3Segments('/tmp/in.webm', 300, outDir)).rejects.toThrow();
    expect(existsSync(outDir)).toBe(false);
  });
});
