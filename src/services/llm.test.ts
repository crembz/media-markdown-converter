import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AppConfig } from '../types';
import { getDefaultConfig } from './providerDefaults';
import { AUDIO_TRANSCRIPTION_SYSTEM_PROMPT, OCR_SYSTEM_PROMPT } from '../utils/prompt';
import {
  buildTranscriptionUrl,
  chunkSecondsForContext,
  chunkTextDelta,
  convertAudioToMarkdown,
  convertImageToMarkdown,
  fetchWithRetry,
  formatMistralTranscript,
  formatTimestamp,
  getInputAudioFormat,
  mergeUsage,
  needsAudioTranscode,
  paragraphFormatFlatTranscript,
  parseContextOverflow,
  type UsageInfo,
} from './llm';

describe('mergeUsage', () => {
  it('returns the other side when one is missing', () => {
    expect(mergeUsage(undefined, { inputTokens: 5 })).toEqual({ inputTokens: 5 });
    expect(mergeUsage({ inputTokens: 5 }, undefined)).toEqual({ inputTokens: 5 });
    expect(mergeUsage(undefined, undefined)).toBeUndefined();
  });

  it('sums token counts across pages', () => {
    const merged = mergeUsage(
      { inputTokens: 10, outputTokens: 3, totalTokens: 13 },
      { inputTokens: 4, outputTokens: 1, totalTokens: 5 },
    );
    expect(merged).toMatchObject({ inputTokens: 14, outputTokens: 4, totalTokens: 18 });
  });

  it('leaves cost undefined when neither side reported one', () => {
    expect(mergeUsage({ inputTokens: 1 }, { inputTokens: 2 })?.cost).toBeUndefined();
  });

  it('keeps a cost reported by only one side', () => {
    expect(mergeUsage({ cost: 0.25 }, { inputTokens: 2 })?.cost).toBe(0.25);
  });
});

describe('getInputAudioFormat', () => {
  it('maps the mpeg subtype to mp3', () => {
    expect(getInputAudioFormat('audio/mpeg')).toBe('mp3');
  });

  it('maps the mp4 subtype to m4a', () => {
    expect(getInputAudioFormat('audio/mp4')).toBe('m4a');
  });

  it('passes other subtypes through rather than blocking them client-side', () => {
    expect(getInputAudioFormat('audio/flac')).toBe('flac');
    expect(getInputAudioFormat('audio/ogg')).toBe('ogg');
  });
});

describe('needsAudioTranscode', () => {
  it('passes through the formats llama.cpp-family servers decode natively', () => {
    expect(needsAudioTranscode('audio/mpeg')).toBe(false);
    expect(needsAudioTranscode('audio/wav')).toBe(false);
    expect(needsAudioTranscode('audio/flac')).toBe(false);
  });

  it('flags the formats they reject with a 400 without ffmpeg on the server', () => {
    expect(needsAudioTranscode('audio/mp4')).toBe(true);
    expect(needsAudioTranscode('audio/aac')).toBe(true);
    expect(needsAudioTranscode('audio/ogg')).toBe(true);
    expect(needsAudioTranscode('audio/webm')).toBe(true);
  });
});

describe('parseContextOverflow', () => {
  // Verbatim body from llama.cpp b1294 serving Qwen3-ASR with -c 4096.
  const LLAMA_CPP_BODY = '{"error":{"code":400,"message":"request (6250 tokens) exceeds the available context size (4096 tokens), try increasing it","type":"exceed_context_size_error","n_prompt_tokens":6250,"n_ctx":4096}}';

  it('recognizes the llama.cpp overflow 400 and extracts n_ctx', () => {
    expect(parseContextOverflow(LLAMA_CPP_BODY)).toEqual({ nCtx: 4096 });
  });

  it('still matches on the message alone when type/n_ctx fields are absent', () => {
    expect(parseContextOverflow('{"error":{"message":"request exceeds the available context size"}}')).toEqual({ nCtx: undefined });
  });

  it('ignores unrelated 400 bodies and non-JSON error pages', () => {
    expect(parseContextOverflow('{"error":{"code":400,"message":"Failed to load image or audio file","type":"invalid_request_error"}}')).toBeNull();
    expect(parseContextOverflow('<html>502 Bad Gateway</html>')).toBeNull();
    expect(parseContextOverflow('')).toBeNull();
  });
});

describe('chunkSecondsForContext', () => {
  it('sizes chunks at 60% of the reported context over the measured 12.5 audio tokens/s', () => {
    expect(chunkSecondsForContext(4096)).toBe(196);
    expect(chunkSecondsForContext(8192)).toBe(300); // 393s, capped by the upload budget
  });

  it('defaults to the OpenRouter chunk length when the server reports nothing', () => {
    expect(chunkSecondsForContext(undefined)).toBe(300);
    expect(chunkSecondsForContext(0)).toBe(300);
  });

  it('never goes below a floor even for absurdly small contexts', () => {
    expect(chunkSecondsForContext(128)).toBe(30);
  });
});

describe('formatTimestamp', () => {
  it('renders zero-padded hh:mm:ss', () => {
    expect(formatTimestamp(0)).toBe('00:00:00');
    expect(formatTimestamp(61)).toBe('00:01:01');
    expect(formatTimestamp(3661)).toBe('01:01:01');
  });

  it('clamps negatives to zero rather than emitting a negative clock', () => {
    expect(formatTimestamp(-5)).toBe('00:00:00');
  });
});

describe('chunkTextDelta', () => {
  it('does not prefix a space on the first chunk', () => {
    expect(chunkTextDelta('', 'hello')).toBe('hello');
  });

  it('separates consecutive chunks, which carry no boundary punctuation', () => {
    expect(chunkTextDelta('hello', 'world')).toBe(' world');
  });

  it('stays empty when the chunk is empty, so no stray space is added', () => {
    expect(chunkTextDelta('hello', '')).toBe('');
  });
});

describe('paragraphFormatFlatTranscript', () => {
  it('groups sentences into paragraphs of four', () => {
    const text = 'One. Two. Three. Four. Five. Six.';
    const out = paragraphFormatFlatTranscript(text);
    expect(out.split('\n\n')).toEqual(['One. Two. Three. Four.', 'Five. Six.']);
  });

  it('returns a single paragraph when there is less than one group', () => {
    expect(paragraphFormatFlatTranscript('Just one sentence.')).toBe('Just one sentence.');
  });

  it('handles text with no terminal punctuation', () => {
    expect(paragraphFormatFlatTranscript('no punctuation here')).toBe('no punctuation here');
  });

  it('is empty for empty or whitespace-only input', () => {
    expect(paragraphFormatFlatTranscript('')).toBe('');
    expect(paragraphFormatFlatTranscript('   \n ')).toBe('');
  });

  it('never drops text', () => {
    const text = 'A. B! C? D. E. F. G.';
    const out = paragraphFormatFlatTranscript(text);
    expect(out.replace(/\n+/g, ' ')).toBe(text);
  });
});

describe('formatMistralTranscript', () => {
  it('falls back to the flat text when there are no segments', () => {
    expect(formatMistralTranscript({ text: 'flat' })).toBe('flat');
    expect(formatMistralTranscript({ text: 'flat', segments: [] })).toBe('flat');
  });

  it('merges consecutive segments from the same speaker into one block', () => {
    const out = formatMistralTranscript({
      segments: [
        { text: 'Hello there.', start: 0, end: 2, speaker_id: 'a' },
        { text: 'How are you?', start: 2, end: 4, speaker_id: 'a' },
      ],
    });
    expect(out).toBe('**Speaker 1 · 00:00:00**\n\nHello there. How are you?');
  });

  it('starts a new block when the speaker changes, numbering by first appearance', () => {
    const out = formatMistralTranscript({
      segments: [
        { text: 'First.', start: 0, end: 1, speaker_id: 'a' },
        { text: 'Second.', start: 1, end: 2, speaker_id: 'b' },
        { text: 'Third.', start: 2, end: 3, speaker_id: 'a' },
      ],
    });
    expect(out).toContain('**Speaker 1 · 00:00:00**');
    expect(out).toContain('**Speaker 2 · 00:00:01**');
    // Speaker a keeps its number when it comes back.
    expect(out.split('\n\n')).toContain('**Speaker 1 · 00:00:02**');
  });

  it('breaks a block on a long silence even for the same speaker', () => {
    const out = formatMistralTranscript({
      segments: [
        { text: 'Before the pause.', start: 0, end: 5, speaker_id: 'a' },
        { text: 'After the pause.', start: 300, end: 305, speaker_id: 'a' },
      ],
    });
    expect(out.match(/\*\*Speaker 1/g)).toHaveLength(2);
    expect(out).toContain('**Speaker 1 · 00:05:00**');
  });

  it('omits speaker labels entirely when diarization is absent', () => {
    const out = formatMistralTranscript({
      segments: [{ text: 'No speaker id.', start: 0, end: 1 }],
    });
    expect(out).toBe('**00:00:00**\n\nNo speaker id.');
  });

  it('skips blank segments', () => {
    const out = formatMistralTranscript({
      segments: [
        { text: '   ', start: 0, end: 1, speaker_id: 'a' },
        { text: 'Real content.', start: 1, end: 2, speaker_id: 'a' },
      ],
    });
    expect(out).toBe('**Speaker 1 · 00:00:01**\n\nReal content.');
  });
});

describe('buildTranscriptionUrl', () => {
  it('appends the endpoint directly to a base URL that already carries /v1', () => {
    expect(buildTranscriptionUrl('http://localhost:1234/v1')).toBe('http://localhost:1234/v1/audio/transcriptions');
  });

  it('inserts /v1 for a host that does not', () => {
    expect(buildTranscriptionUrl('http://localhost:1234')).toBe('http://localhost:1234/v1/audio/transcriptions');
  });

  it('ignores trailing slashes rather than emitting //audio', () => {
    expect(buildTranscriptionUrl('http://localhost:1234/v1/')).toBe('http://localhost:1234/v1/audio/transcriptions');
    expect(buildTranscriptionUrl('http://localhost:1234/')).toBe('http://localhost:1234/v1/audio/transcriptions');
    expect(buildTranscriptionUrl('http://localhost:1234///')).toBe('http://localhost:1234/v1/audio/transcriptions');
  });
});

// The audio-provider path, end to end through convertAudioToMarkdown rather
// than the private helper, so the resolver routing and the credentials
// inheritance are covered along with the request itself.
describe('convertAudioToMarkdown (openai-compatible)', () => {
  interface FetchCall {
    url: string;
    init: RequestInit;
  }

  /** Base64 of "sample audio bytes" — audioFormData decodes it via a native data-URL fetch. */
  const AUDIO_BASE64 = btoa('sample audio bytes');

  function configWith(overrides: Partial<AppConfig>): AppConfig {
    return {
      ...getDefaultConfig('openai-compatible'),
      apiKey: 'vision-key',
      model: 'vision-chat-model',
      audioProvider: 'openai-compatible',
      audioModel: 'ggml-large-v3',
      audioBaseUrl: 'http://127.0.0.1:9999/v1',
      ...overrides,
    };
  }

  function stubTranscriptionFetch(body: unknown, status = 200, raw?: string): FetchCall[] {
    const calls: FetchCall[] = [];
    vi.stubGlobal('fetch', vi.fn(async (input: unknown, init?: RequestInit) => {
      calls.push({ url: String(input), init: init ?? {} });
      return new Response(raw ?? JSON.stringify(body), {
        status,
        headers: { 'Content-Type': 'application/json' },
      });
    }));
    return calls;
  }

  const transcribe = (
    config: AppConfig,
    onChunk: (text: string) => void = () => {},
    onUsage?: (usage: UsageInfo) => void,
  ) => convertAudioToMarkdown(config, AUDIO_BASE64, 'audio/mpeg', onChunk, new AbortController().signal, onUsage);

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('posts to the transcription endpoint for a base URL ending in /v1', async () => {
    const calls = stubTranscriptionFetch({ text: 'Hello.' });
    await transcribe(configWith({ audioBaseUrl: 'http://127.0.0.1:9999/v1' }));

    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe('http://127.0.0.1:9999/v1/audio/transcriptions');
  });

  it('adds /v1 itself for a bare host base URL', async () => {
    const calls = stubTranscriptionFetch({ text: 'Hello.' });
    await transcribe(configWith({ audioBaseUrl: 'http://127.0.0.1:9999' }));

    expect(calls[0].url).toBe('http://127.0.0.1:9999/v1/audio/transcriptions');
  });

  it('sends the audio as a multipart upload naming the resolved audio model', async () => {
    const calls = stubTranscriptionFetch({ text: 'Hello.' });
    await transcribe(configWith({ audioModel: 'ggml-large-v3' }));

    const form = calls[0].init.body as FormData;
    expect(form).toBeInstanceOf(FormData);
    expect(form.get('model')).toBe('ggml-large-v3');
    const file = form.get('file');
    expect(file).toBeInstanceOf(Blob);
    // audioFormData names the part after the MIME subtype, so an audio/mpeg
    // upload is "audio.mpeg" — the Blob's type carries the real media type
    // and servers that sniff extensions still decode mp3 from a .mpeg name.
    expect((file as File).name).toBe('audio.mpeg');
  });

  it('returns and streams one paragraph-formatted transcript', async () => {
    const calls = stubTranscriptionFetch({ text: 'One. Two. Three. Four. Five. Six.' });
    const onChunk = vi.fn();
    const result = await transcribe(configWith({}), onChunk);

    expect(result).toBe('One. Two. Three. Four.\n\nFive. Six.');
    expect(onChunk).toHaveBeenCalledTimes(1);
    expect(onChunk).toHaveBeenCalledWith(result);
    expect(calls).toHaveLength(1);
  });

  it('accepts a bare { text } response with no usage and never reports usage', async () => {
    stubTranscriptionFetch({ text: 'Done.' });
    const onUsage = vi.fn();

    await expect(transcribe(configWith({}), undefined, onUsage)).resolves.toBe('Done.');
    expect(onUsage).not.toHaveBeenCalled();
  });

  it('reports usage when the server happens to include it', async () => {
    stubTranscriptionFetch({ text: 'Done.', usage: { input_tokens: 7, output_tokens: 3, total_tokens: 10 } });
    const onUsage = vi.fn();

    await transcribe(configWith({}), undefined, onUsage);
    expect(onUsage).toHaveBeenCalledWith({ inputTokens: 7, outputTokens: 3, totalTokens: 10 });
  });

  it('authorizes with the audio API key when one is set', async () => {
    const calls = stubTranscriptionFetch({ text: 'Done.' });
    await transcribe(configWith({ audioApiKey: 'audio-key' }));

    const headers = new Headers(calls[0].init.headers);
    expect(headers.get('authorization')).toBe('Bearer audio-key');
  });

  it('falls back to the vision API key when the audio key is blank', async () => {
    const calls = stubTranscriptionFetch({ text: 'Done.' });
    await transcribe(configWith({ audioApiKey: '', apiKey: 'vision-key' }));

    const headers = new Headers(calls[0].init.headers);
    expect(headers.get('authorization')).toBe('Bearer vision-key');
  });

  it('sends no Authorization header for a keyless local server', async () => {
    const calls = stubTranscriptionFetch({ text: 'Done.' });
    await transcribe(configWith({ audioUseApiKey: false, audioApiKey: '', apiKey: '' }));

    const headers = new Headers(calls[0].init.headers);
    expect(headers.get('authorization')).toBeNull();
  });

  it('routes audio to its own provider while vision stays elsewhere', async () => {
    // The whole point of the split: Anthropic has no audio at all, so audio
    // must be resolved from the audio fields, never from config.provider.
    stubTranscriptionFetch({ text: 'Done.' });

    await expect(
      transcribe(configWith({
        provider: 'anthropic',
        model: 'claude-opus-5',
        apiKey: 'sk-ant-vision',
        baseUrl: 'https://api.anthropic.com',
      })),
    ).resolves.toBe('Done.');
  });

  it('re-encodes a format the server cannot decode (m4a) to mp3 before upload', async () => {
    // The server-side reality this guards: llama.cpp-family ASR servers only
    // decode wav/mp3/flac and answer a 400 for aac/ogg uploads. The app's
    // bundled ffmpeg (reached over the split-audio IPC) must run first.
    const calls = stubTranscriptionFetch({ text: 'Done.' });
    const cleanup = vi.fn(async () => {});
    const splitAudioFile = vi.fn(async (_filePath: string, _chunkSeconds: number) => ({ dir: '/tmp/mmc-audio-test', files: ['/tmp/mmc-audio-test/chunk_0000.mp3'] }));
    const splitAudio = vi.fn(async (_audioBase64: string, _chunkSeconds: number) => ({ dir: '/tmp/mmc-audio-test', files: ['/tmp/mmc-audio-test/chunk_0000.mp3'] }));
    vi.stubGlobal('window', {
      electronAPI: {
        splitAudioFile,
        splitAudio,
        readFileAsBase64: vi.fn(async () => `data:audio/mpeg;base64,${AUDIO_BASE64}`),
        cleanupTempDir: cleanup,
      },
    });

    const result = await convertAudioToMarkdown(
      configWith({}), AUDIO_BASE64, 'audio/mp4', () => {},
      new AbortController().signal, undefined, undefined, '/home/alex/voice.m4a',
    );

    expect(result).toBe('Done.');
    expect(splitAudioFile.mock.calls[0][0]).toBe('/home/alex/voice.m4a');
    expect(splitAudio.mock.calls).toHaveLength(0); // path form preferred
    const form = calls[0].init.body as FormData;
    expect((form.get('file') as File).type).toBe('audio/mpeg');
    expect(cleanup).toHaveBeenCalledWith('/tmp/mmc-audio-test');
  });

  it('uploads natively decodable audio straight without touching ffmpeg', async () => {
    const calls = stubTranscriptionFetch({ text: 'Done.' });
    const split = vi.fn();
    vi.stubGlobal('window', {
      electronAPI: { splitAudio: split, splitAudioFile: split, readFileAsBase64: vi.fn(), cleanupTempDir: vi.fn() },
    });

    await convertAudioToMarkdown(
      configWith({}), AUDIO_BASE64, 'audio/mpeg', () => {},
      new AbortController().signal, undefined, undefined, '/home/alex/song.mp3',
    );

    expect(split).not.toHaveBeenCalled();
    expect(calls).toHaveLength(1);
  });

  it('retries a context-overflowing upload split into chunks sized from the reported n_ctx', async () => {
    // First response is the verbatim llama.cpp overflow 400 (n_ctx 4096);
    // the retry must come back through the ffmpeg IPC at chunkSecondsForContext(4096).
    const calls: FetchCall[] = [];
    let chunkResponses = 0;
    vi.stubGlobal('fetch', vi.fn(async (input: unknown, init?: RequestInit) => {
      calls.push({ url: String(input), init: init ?? {} });
      if (calls.length === 1) {
        return new Response('{"error":{"code":400,"message":"request (6250 tokens) exceeds the available context size (4096 tokens), try increasing it","type":"exceed_context_size_error","n_prompt_tokens":6250,"n_ctx":4096}}', { status: 400 });
      }
      chunkResponses += 1;
      return new Response(JSON.stringify({ text: `Chunk ${chunkResponses}.` }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }));
    const splitAudioFile = vi.fn(async (_filePath: string, _chunkSeconds: number) => ({
      dir: '/tmp/mmc-audio-test',
      files: ['/tmp/mmc-audio-test/chunk_0000.mp3', '/tmp/mmc-audio-test/chunk_0001.mp3'],
    }));
    const cleanup = vi.fn(async () => {});
    vi.stubGlobal('window', {
      electronAPI: {
        splitAudioFile,
        splitAudio: vi.fn(),
        readFileAsBase64: vi.fn(async () => `data:audio/mpeg;base64,${AUDIO_BASE64}`),
        cleanupTempDir: cleanup,
      },
    });
    const onProgress = vi.fn();

    const result = await convertAudioToMarkdown(
      configWith({}), AUDIO_BASE64, 'audio/mpeg', () => {},
      new AbortController().signal, undefined, onProgress, '/home/alex/long.mp3',
    );

    expect(splitAudioFile).toHaveBeenCalledWith('/home/alex/long.mp3', 196);
    expect(calls).toHaveLength(3); // the rejected whole-file POST, then one per chunk
    const form = calls[1].init.body as FormData;
    expect((form.get('file') as File).type).toBe('audio/mpeg');
    expect(result).toContain('Chunk 1.');
    expect(result).toContain('Chunk 2.');
    expect(onProgress).toHaveBeenCalledWith(2, 2);
    expect(cleanup).toHaveBeenCalledWith('/tmp/mmc-audio-test');
  });

  // ─── proactive duration-probed chunking + 413 split trigger ───────────────

  // Fake ffmpeg audio IPC with an event log, so tests can assert the ORDER of
  // probe → split → upload: the whole point of proactive chunking is that no
  // upload goes on the wire before the split happens.
  function stubElectronAudio(options: { duration?: number | null; files?: string[] }) {
    const events: string[] = [];
    const files = options.files ?? [
      '/tmp/mmc-audio-test/chunk_0000.mp3',
      '/tmp/mmc-audio-test/chunk_0001.mp3',
    ];
    const split = async (kind: string, chunkSeconds: number) => {
      events.push(`${kind}:${chunkSeconds}`);
      return { dir: '/tmp/mmc-audio-test', files };
    };
    const splitAudioFile = vi.fn(async (_filePath: string, chunkSeconds: number) => split('splitAudioFile', chunkSeconds));
    const splitAudio = vi.fn(async (_audioBase64: string, chunkSeconds: number) => split('splitAudio', chunkSeconds));
    vi.stubGlobal('window', {
      electronAPI: {
        getAudioDuration: vi.fn(async (_filePath: string) => {
          events.push('probe');
          return options.duration ?? null;
        }),
        splitAudioFile,
        splitAudio,
        readFileAsBase64: vi.fn(async () => `data:audio/mpeg;base64,${AUDIO_BASE64}`),
        cleanupTempDir: vi.fn(async () => {}),
      },
    });
    return { events, splitAudioFile, splitAudio };
  }

  // Fetch stub that answers per call index and logs uploads into the SAME
  // event log as the IPC fake above, giving one merged timeline.
  function stubOrderedFetch(events: string[], respond: (callIndex: number) => Response) {
    const calls: FetchCall[] = [];
    vi.stubGlobal('fetch', vi.fn(async (input: unknown, init?: RequestInit) => {
      events.push('fetch');
      calls.push({ url: String(input), init: init ?? {} });
      return respond(calls.length - 1);
    }));
    return calls;
  }

  const transcript = (text: string) =>
    new Response(JSON.stringify({ text }), { status: 200, headers: { 'Content-Type': 'application/json' } });

  const transcribeLong = (
    config: AppConfig,
    onChunk: (text: string) => void = () => {},
    onProgress?: (current: number, total: number) => void,
  ) => convertAudioToMarkdown(
    config, AUDIO_BASE64, 'audio/mpeg', onChunk,
    new AbortController().signal, undefined, onProgress, '/home/alex/long.mp3',
  );

  it('probes the duration and chunks a long recording up front — the whole file is never uploaded', async () => {
    // The measured failure this guards: a 3h36m m4a sat through a ~112 s
    // whole-file transcode and a ~22 s renderer freeze before llama.cpp's
    // server rejected the ~112 MB upload with a dead-end 413. At 400 s of
    // audio there is no transcode and no whole-file POST at all.
    const { events, splitAudioFile } = stubElectronAudio({ duration: 400 });
    const calls = stubOrderedFetch(events, (i) => transcript(i === 0 ? 'One. Two.' : 'Three. Four. Five.'));
    const onProgress = vi.fn();

    const result = await transcribeLong(configWith({}), undefined, onProgress);

    expect(events).toEqual(['probe', 'splitAudioFile:300', 'fetch', 'fetch']);
    expect(splitAudioFile).toHaveBeenCalledWith('/home/alex/long.mp3', 300);
    expect(calls).toHaveLength(2);
    // Stitched with the chunkTextDelta space, then paragraph-formatted once.
    expect(result).toBe('One. Two. Three. Four.\n\nFive.');
    expect(onProgress.mock.calls).toEqual([[1, 2], [2, 2]]);
  });

  it('keeps the whole-file single upload when the probe cannot read a duration (null)', async () => {
    const { events, splitAudioFile, splitAudio } = stubElectronAudio({ duration: null });
    const calls = stubOrderedFetch(events, () => transcript('Done.'));

    const result = await transcribeLong(configWith({}));

    expect(events).toEqual(['probe', 'fetch']);
    expect(calls).toHaveLength(1);
    expect(splitAudioFile).not.toHaveBeenCalled();
    expect(splitAudio).not.toHaveBeenCalled();
    expect(result).toBe('Done.');
  });

  it('uploads a short recording (120 s) as a single POST without ever splitting', async () => {
    const { events, splitAudioFile, splitAudio } = stubElectronAudio({ duration: 120 });
    const calls = stubOrderedFetch(events, () => transcript('Done.'));

    const result = await transcribeLong(configWith({}));

    expect(events).toEqual(['probe', 'fetch']);
    expect(calls).toHaveLength(1);
    expect(splitAudioFile).not.toHaveBeenCalled();
    expect(splitAudio).not.toHaveBeenCalled();
    expect(result).toBe('Done.');
  });

  it('falls back to 300 s chunking when the whole-file upload dies with an empty-body 413', async () => {
    // llama.cpp's ~110 MB payload cap: 413, empty body. Neither retryable nor
    // a context overflow, so the split is the ONLY recovery — with a fake
    // electronAPI present (the duration probe said null, so the upload went
    // out first exactly like the old path).
    const { events, splitAudioFile } = stubElectronAudio({ duration: null });
    const calls = stubOrderedFetch(events, (i) =>
      i === 0 ? new Response('', { status: 413 }) : transcript(`Chunk ${i}.`));

    const result = await transcribeLong(configWith({}));

    expect(events).toEqual(['probe', 'fetch', 'splitAudioFile:300', 'fetch', 'fetch']);
    expect(splitAudioFile).toHaveBeenCalledWith('/home/alex/long.mp3', 300);
    expect(calls).toHaveLength(3); // the 413 is not retryable — one attempt, then split
    expect(result).toContain('Chunk 1.');
    expect(result).toContain('Chunk 2.');
  });

  it('replans a proactive chunk run once when chunk 1 overflows before any delta', async () => {
    // The blind 300 s split learned the server's real ceiling from the
    // overflow's n_ctx (4096) — chunk 1 streamed nothing, so re-splitting at
    // chunkSecondsForContext(4096)=196 re-emits no duplicate deltas.
    const { events, splitAudioFile } = stubElectronAudio({ duration: 400 });
    const calls = stubOrderedFetch(events, (i) =>
      i === 0
        ? new Response('{"error":{"code":400,"message":"request (6250 tokens) exceeds the available context size (4096 tokens), try increasing it","type":"exceed_context_size_error","n_prompt_tokens":6250,"n_ctx":4096}}', { status: 400 })
        : transcript(i === 1 ? 'First.' : 'Second.'));
    const onChunk = vi.fn();

    const result = await transcribeLong(configWith({}), onChunk);

    expect(events).toEqual(['probe', 'splitAudioFile:300', 'fetch', 'splitAudioFile:196', 'fetch', 'fetch']);
    expect(splitAudioFile.mock.calls.map((c) => c[1])).toEqual([300, 196]);
    expect(calls).toHaveLength(3); // the overflow 400 is never retried either
    // Only the successful run's deltas reach the live preview.
    expect(onChunk.mock.calls).toEqual([['First.'], [' Second.']]);
    expect(result).toBe('First. Second.');
  });

  it('rethrows a 413 verbatim when there is no electronAPI (CLI)', async () => {
    // No window stub at all: the CLI has no ffmpeg IPC to chunk with, so the
    // server's own message must arrive unchanged.
    const calls = stubOrderedFetch([], () => new Response('', { status: 413 }));

    await expect(transcribe(configWith({}))).rejects.toThrow(/^OpenAI-compatible transcription API error \(413\): $/);
    expect(calls).toHaveLength(1);
  });

  it('rethrows the overflow error unchanged when ffmpeg IPC is unavailable (CLI)', async () => {
    stubTranscriptionFetch(null, 400, '{"error":{"code":400,"message":"request (6250 tokens) exceeds the available context size (4096 tokens), try increasing it","type":"exceed_context_size_error","n_prompt_tokens":6250,"n_ctx":4096}}');

    await expect(transcribe(configWith({}))).rejects.toThrow(/exceeds the available context size/);
  });
});

// ─── Wave 1: retry with exponential backoff ──────────────────────────────
describe('fetchWithRetry', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  const ok = (body = 'ok') => new Response(body, { status: 200 });

  it('retries a 429 and waits exactly the Retry-After seconds', async () => {
    const delays: number[] = [];
    let calls = 0;
    vi.stubGlobal('fetch', vi.fn(async () => {
      calls += 1;
      return calls === 1
        ? new Response('busy', { status: 429, headers: { 'Retry-After': '2' } })
        : ok('recovered');
    }));

    const res = await fetchWithRetry('https://api.test/x', {}, 'test API', {
      sleep: async (ms: number) => { delays.push(ms); },
    });
    // Server-provided delay wins over the exponential ladder, unjittered.
    expect(delays).toEqual([2000]);
    expect(calls).toBe(2);
    expect(await res.text()).toBe('recovered');
  });

  it('parses an HTTP-date Retry-After', async () => {
    const delays: number[] = [];
    // toUTCString floors to whole seconds, so the parsed wait lands within a
    // second under the target.
    const header = new Date(Date.now() + 45_000).toUTCString();
    let calls = 0;
    vi.stubGlobal('fetch', vi.fn(async () => {
      calls += 1;
      return calls === 1
        ? new Response('', { status: 503, headers: { 'Retry-After': header } })
        : ok();
    }));

    await fetchWithRetry('https://api.test/x', {}, 'test API', {
      sleep: async (ms: number) => { delays.push(ms); },
    });
    expect(delays).toHaveLength(1);
    expect(delays[0]).toBeGreaterThan(43_000);
    expect(delays[0]).toBeLessThanOrEqual(45_000);
  });

  it('clamps an absurd Retry-After to 60s', async () => {
    const delays: number[] = [];
    let calls = 0;
    vi.stubGlobal('fetch', vi.fn(async () => {
      calls += 1;
      return calls === 1
        ? new Response('', { status: 503, headers: { 'Retry-After': '999999' } })
        : ok();
    }));

    await fetchWithRetry('https://api.test/x', {}, 'test API', {
      sleep: async (ms: number) => { delays.push(ms); },
    });
    expect(delays).toEqual([60_000]);
  });

  it('retries network rejections with jittered exponential backoff', async () => {
    const delays: number[] = [];
    let calls = 0;
    vi.stubGlobal('fetch', vi.fn(async () => {
      calls += 1;
      if (calls <= 2) throw new TypeError('Failed to fetch');
      return ok('recovered');
    }));

    const res = await fetchWithRetry('https://api.test/x', {}, 'test API', {
      sleep: async (ms: number) => { delays.push(ms); },
      // Pinned jitter → the delays are the raw exponential ladder (500ms base).
      random: () => 1,
    });

    expect(res.status).toBe(200);
    expect(await res.text()).toBe('recovered'); // returned UNCONSUMED
    expect(calls).toBe(3);
    expect(delays).toEqual([500, 1000]);
  });

  it('gives up after the attempt budget and hands the last response back unconsumed', async () => {
    let calls = 0;
    vi.stubGlobal('fetch', vi.fn(async () => {
      calls += 1;
      return new Response('boom', { status: 500 });
    }));

    const res = await fetchWithRetry('https://api.test/x', {}, 'test API', {
      sleep: async () => {},
      random: () => 1,
    });

    expect(calls).toBe(3); // default 3-attempt budget
    expect(res.status).toBe(500);
    expect(res.bodyUsed).toBe(false); // callers own the body / their own error shape
    expect(await res.text()).toBe('boom');
  });

  it('never retries AbortError and passes it through unwrapped', async () => {
    // App.tsx detects abort by the exact abort message, so the very same error
    // object must arrive at the caller untouched.
    const abortError = new Error('The operation was aborted');
    abortError.name = 'AbortError';
    let calls = 0;
    const sleep = vi.fn(async () => {});
    vi.stubGlobal('fetch', vi.fn(async () => {
      calls += 1;
      throw abortError;
    }));

    await expect(fetchWithRetry('https://api.test/x', {}, 'test API', { sleep })).rejects.toBe(abortError);
    expect(calls).toBe(1);
    expect(sleep).not.toHaveBeenCalled();
  });

  it('races the AbortSignal during a backoff sleep and fails immediately', async () => {
    // Real abortableSleep under fake timers: if the sleep did not race the
    // signal, the awaited rejection below would never settle.
    vi.useFakeTimers();
    try {
      const controller = new AbortController();
      let calls = 0;
      vi.stubGlobal('fetch', vi.fn(async () => {
        calls += 1;
        return new Response('again', { status: 502 });
      }));

      const pending = fetchWithRetry('https://api.test/x', { signal: controller.signal }, 'test API', { random: () => 1 });
      await vi.advanceTimersByTimeAsync(100); // inside the 500ms first backoff
      expect(calls).toBe(1);

      controller.abort();
      await expect(pending).rejects.toBe(controller.signal.reason); // abort reason verbatim
      expect(calls).toBe(1); // sleep rejected → second attempt never dispatched
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('zero-delta stream retry (streamGemini via convertImageToMarkdown)', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  const IMAGE = 'data:image/png;base64,aGk=';

  function geminiConfig(): AppConfig {
    return { ...getDefaultConfig('gemini'), apiKey: 'gemini-test-key' };
  }

  const sseBody = (...texts: string[]): string =>
    texts.map((t) => `data: ${JSON.stringify({ candidates: [{ content: { parts: [{ text: t }] } }] })}\n\n`).join('')
    + 'data: [DONE]\n\n';

  const sse = (body: string) =>
    new Response(body, { status: 200, headers: { 'Content-Type': 'text/event-stream' } });

  it('retries a stream that died before its first delta and emits no duplicate onChunk', async () => {
    let calls = 0;
    vi.stubGlobal('fetch', vi.fn(async () => {
      calls += 1;
      if (calls === 1) {
        // Connect 200, body dead before any event: zero deltas emitted.
        return new Response(new ReadableStream({
          start(c) { c.error(new Error('upstream reset')); },
        }));
      }
      return sse(sseBody('Hello.'));
    }));

    const onChunk = vi.fn();
    const result = await convertImageToMarkdown(geminiConfig(), IMAGE, onChunk, new AbortController().signal);

    expect(result).toBe('Hello.');
    expect(onChunk).toHaveBeenCalledTimes(1);
    expect(onChunk).toHaveBeenCalledWith('Hello.');
    expect(calls).toBe(2);
  });

  it('does not retry once a delta has been emitted', async () => {
    vi.stubGlobal('fetch', vi.fn(async () =>
      new Response(new ReadableStream({
        // error() from start() would drop the queued chunk; pull() fires only
        // once the reader has consumed it and asks for more.
        start(c) {
          c.enqueue(new TextEncoder().encode(sseBody('Partial')));
        },
        pull(c) {
          c.error(new Error('upstream reset'));
        },
      })),
    ));

    const onChunk = vi.fn();
    // App's live preview coalesces deltas into one shared buffer — a second
    // attempt would double-append, so the file just fails as before.
    await expect(
      convertImageToMarkdown(geminiConfig(), IMAGE, onChunk, new AbortController().signal),
    ).rejects.toThrow('upstream reset');
    expect(onChunk).toHaveBeenCalledTimes(1);
    expect(onChunk).toHaveBeenCalledWith('Partial');
  });
});

describe('retry wiring (audio transcription endpoints)', () => {
  const AUDIO_BASE64 = btoa('sample audio bytes');
  const LLAMA_OVERFLOW_BODY = '{"error":{"code":400,"message":"request (6250 tokens) exceeds the available context size (4096 tokens), try increasing it","type":"exceed_context_size_error","n_prompt_tokens":6250,"n_ctx":4096}}';

  interface FetchCall {
    url: string;
    init: RequestInit;
  }

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  function configWith(overrides: Partial<AppConfig>): AppConfig {
    return {
      ...getDefaultConfig('openai-compatible'),
      apiKey: 'vision-key',
      model: 'vision-chat-model',
      audioProvider: 'openai-compatible',
      audioModel: 'ggml-large-v3',
      audioBaseUrl: 'http://127.0.0.1:9999/v1',
      ...overrides,
    };
  }

  const transcribe = (config: AppConfig, onChunk: (text: string) => void = () => {}) =>
    convertAudioToMarkdown(config, AUDIO_BASE64, 'audio/mpeg', onChunk, new AbortController().signal);

  const trackFetch = (respond: () => Response): FetchCall[] => {
    const calls: FetchCall[] = [];
    vi.stubGlobal('fetch', vi.fn(async (input: unknown, init?: RequestInit) => {
      calls.push({ url: String(input), init: init ?? {} });
      return respond();
    }));
    return calls;
  };

  it('caps transcription POSTs at 2 attempts and keeps the API-error message shape unchanged', async () => {
    const calls = trackFetch(() => new Response('boom', { status: 500 }));

    // fetchWithRetry returns the final response UNCONSUMED, so the caller's
    // "API error (500)" message — which tests and error-matching code depend
    // on — keeps its exact pre-retry shape.
    await expect(transcribe(configWith({}))).rejects.toThrow(/^OpenAI-compatible transcription API error \(500\): boom$/);
    expect(calls).toHaveLength(2); // TRANSCRIPTION_RETRY, not the default 3
  });

  it('never retries the context-overflow 400 — its body reaches the classifier in one piece', async () => {
    const calls = trackFetch(() => new Response(LLAMA_OVERFLOW_BODY, { status: 400 }));

    // No window stub → CLI shape: the overflow just rethrows.
    const err = await transcribe(configWith({})).then(
      () => null,
      (e: unknown) => e as Error,
    );
    expect(err).not.toBeNull();
    expect((err as Error).name).toBe('TranscriptionContextOverflowError');
    expect(calls).toHaveLength(1); // 400s are not retryable — no upload burned
  });

  it('exhausts on a dead server with the wrapped network message unchanged', async () => {
    const calls = trackFetch(() => {
      throw new TypeError('Failed to fetch');
    });

    await expect(transcribe(configWith({}))).rejects.toThrow(
      /^Network request to OpenAI-compatible transcription API failed \(http:\/\/127\.0\.0\.1:9999\/v1\/audio\/transcriptions\)/,
    );
    expect(calls).toHaveLength(2);
  });
});

describe('per-chunk retry (OpenRouter ffmpeg chunks)', () => {
  const AUDIO_BASE64 = btoa('sample audio bytes');

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('retries only the failed chunk POST, once, inside the loop — deltas stay ordered', async () => {
    const chatReject = () =>
      new Response(JSON.stringify({ error: { message: 'This model is only available via the /v1/audio/transcriptions endpoint' } }), {
        status: 400,
        headers: { 'Content-Type': 'application/json' },
      });
    const transcript = (text: string) =>
      new Response(JSON.stringify({ text }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    const responders: Array<() => Response> = [
      // Chat-first attempts 1 and 2 (the zero-delta wrapper spends one retry on
      // the endpoint-rejection before the fallback regex takes over).
      chatReject, chatReject,
      // chunk 1: 500 → success on its one in-loop retry.
      () => new Response('nope', { status: 500 }),
      () => transcript('First.'),
      // chunk 2: succeeds first try.
      () => transcript('Second.'),
      // chunk 3: 429 → success on its retry.
      () => new Response('slow down', { status: 429 }),
      () => transcript('Third.'),
    ];
    let n = 0;
    vi.stubGlobal('fetch', vi.fn(async () => responders[n++]()));

    const splitAudioFile = vi.fn(async (_p: string, _s: number) => ({
      dir: '/tmp/mmc-audio-test',
      files: ['/tmp/c0.mp3', '/tmp/c1.mp3', '/tmp/c2.mp3'],
    }));
    const cleanup = vi.fn(async () => {});
    vi.stubGlobal('window', {
      electronAPI: {
        splitAudioFile,
        splitAudio: vi.fn(),
        readFileAsBase64: vi.fn(async () => `data:audio/mpeg;base64,${AUDIO_BASE64}`),
        cleanupTempDir: cleanup,
      },
    });

    const onChunk = vi.fn();
    const config: AppConfig = {
      ...getDefaultConfig('openai'),
      apiKey: 'vision-key',
      model: 'vision-chat-model',
      audioProvider: 'openrouter',
      audioModel: 'openai/gpt-transcribe',
      audioApiKey: 'or-key',
      audioBaseUrl: 'https://openrouter.ai/api/v1',
    };

    const result = await convertAudioToMarkdown(
      config, AUDIO_BASE64, 'audio/mpeg', onChunk,
      new AbortController().signal, undefined, undefined, '/home/alex/talk.mp3',
    );

    // The LOOP never retried despite two chunk POSTs failing: exactly one split
    // IPC, and each delta emitted once, in order, with the chunkTextDelta space.
    expect(splitAudioFile).toHaveBeenCalledTimes(1);
    expect(splitAudioFile).toHaveBeenCalledWith('/home/alex/talk.mp3', 300);
    expect(onChunk.mock.calls).toEqual([['First.'], [' Second.'], [' Third.']]);
    expect(result).toBe('First. Second. Third.');
    expect(n).toBe(7); // 2 chat + (500,retry) + ok + (429,retry)
    expect(cleanup).toHaveBeenCalledWith('/tmp/mmc-audio-test');
  });
});

// Every prompt site the two entry points own, checked from the OUTSIDE: the
// request bodies that actually leave. Settings customInstructions must append
// a section to the built-in prompt on every non-unlimited-ocr path (system
// message, Anthropic `system`, Gemini's first text part, Mistral OCR's
// `prompt` field, transcription endpoints' `prompt` field — including each
// ffmpeg chunk upload), and an unset field must leave the body byte-identical.
describe('custom instructions reach every prompt site', () => {
  const IMAGE = 'data:image/png;base64,aGk=';
  const AUDIO_BASE64 = btoa('sample audio bytes');
  const VISION = '  Prefer markdown tables.  ';
  const AUDIO = 'The speaker is Mara.';
  const SECTION = '## Additional instructions';
  const signal = () => new AbortController().signal;

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  const capture = (respond: (callIndex: number) => Response) => {
    const calls: Array<{ url: string; body: unknown }> = [];
    vi.stubGlobal('fetch', vi.fn(async (input: unknown, init?: RequestInit) => {
      calls.push({ url: String(input), body: init?.body });
      return respond(calls.length - 1);
    }));
    return calls;
  };

  const json = (body: unknown) =>
    new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } });

  const sse = (body: string) =>
    new Response(body, { status: 200, headers: { 'Content-Type': 'text/event-stream' } });

  const openaiChunk = (text: string) =>
    `data: ${JSON.stringify({ choices: [{ index: 0, delta: { content: text }, finish_reason: null }] })}\n\n`;
  const openaiSSE = () => sse(openaiChunk('Done.') + 'data: [DONE]\n\n');

  const geminiSSE = () =>
    sse(
      `data: ${JSON.stringify({ candidates: [{ content: { parts: [{ text: 'Done.' }] } }] })}\n\n`
      + 'data: [DONE]\n\n',
    );

  // Each SSE event is `event: <name>\ndata: <json>\n\n` — a blank line in the
  // wrong place terminates the event with empty data and the SDK's parser dies.
  const anthropicEvent = (name: string, data: unknown) =>
    `event: ${name}\ndata: ${JSON.stringify(data)}\n\n`;
  const anthropicSSE = () =>
    sse(
      anthropicEvent('message_start', {
        type: 'message_start',
        message: { id: '1', type: 'message', role: 'assistant', model: 'm', content: [], usage: { input_tokens: 3, output_tokens: 1 } },
      })
      + anthropicEvent('content_block_start', { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } })
      + anthropicEvent('content_block_delta', { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'Done.' } })
      + anthropicEvent('content_block_stop', { type: 'content_block_stop', index: 0 })
      + anthropicEvent('message_delta', { type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 2 } })
      + anthropicEvent('message_stop', { type: 'message_stop' }),
    );

  function vision(overrides: Partial<AppConfig>): AppConfig {
    return {
      ...getDefaultConfig('openai-compatible'),
      apiKey: 'vision-key',
      model: 'vision-chat-model',
      baseUrl: 'http://127.0.0.1:9999/v1',
      ...overrides,
    };
  }

  const scan = (config: AppConfig) =>
    convertImageToMarkdown(config, IMAGE, () => {}, signal());

  const transcribe = (config: AppConfig) =>
    convertAudioToMarkdown(config, AUDIO_BASE64, 'audio/mpeg', () => {}, signal());

  const chatMessages = (body: unknown) =>
    JSON.parse(String(body)) as { messages: Array<{ role: string; content: unknown }> };

  // ─── vision ───────────────────────────────────────────────────────────────

  it('appends the section to the system prompt on the OpenAI chat vision path', async () => {
    const calls = capture(() => openaiSSE());
    await scan(vision({ customInstructions: VISION }));

    expect(chatMessages(calls[0].body).messages[0]).toEqual({
      role: 'system',
      // Trimmed, appended — the base contract is never replaced.
      content: `${OCR_SYSTEM_PROMPT}\n\n${SECTION}\nPrefer markdown tables.`,
    });
  });

  it('sends the untouched base prompt when no instructions are saved', async () => {
    const calls = capture(() => openaiSSE());
    await scan(vision({}));

    expect(chatMessages(calls[0].body).messages[0].content).toBe(OCR_SYSTEM_PROMPT);
    expect(String(calls[0].body)).not.toContain(SECTION);
  });

  it('keeps blank instructions from reaching the wire at all', async () => {
    const calls = capture(() => openaiSSE());
    await scan(vision({ customInstructions: '   \n  ' }));

    expect(chatMessages(calls[0].body).messages[0].content).toBe(OCR_SYSTEM_PROMPT);
  });

  it('leaves the unlimited-ocr contract alone: no system message, bare "OCR:" task', async () => {
    const calls = capture(() => openaiSSE());
    await scan(vision({ model: 'unlimited-ocr-2.0', customInstructions: VISION }));

    const body = chatMessages(calls[0].body);
    expect(body.messages.map((m) => m.role)).toEqual(['user']);
    expect(String(calls[0].body)).not.toContain(SECTION);
    expect(JSON.stringify(body.messages[0].content)).toContain('OCR:');
  });

  it('appends the section to Anthropic\'s system field', async () => {
    const calls = capture(() => anthropicSSE());
    await scan(vision({ ...getDefaultConfig('anthropic'), apiKey: 'anthropic-key', model: 'claude-sonnet-4-5', customInstructions: VISION }));

    const body = JSON.parse(String(calls[0].body)) as { system: string };
    expect(body.system.startsWith(OCR_SYSTEM_PROMPT)).toBe(true);
    expect(body.system.endsWith(`${SECTION}\nPrefer markdown tables.`)).toBe(true);
  });

  it('sends the section as Gemini\'s first text part (no system message on that endpoint)', async () => {
    const calls = capture(() => geminiSSE());
    await scan(vision({ ...getDefaultConfig('gemini'), apiKey: 'gemini-key', customInstructions: VISION }));

    const parts = (JSON.parse(String(calls[0].body)) as { contents: Array<{ parts: Array<{ text?: string; inline_data?: unknown }> }> })
      .contents[0].parts;
    expect(parts[0].text).toBe(`${OCR_SYSTEM_PROMPT}\n\n${SECTION}\nPrefer markdown tables.`);
    expect(parts[1].inline_data ?? parts[1]).toBeTruthy();
  });

  it('sends the instructions as the Mistral OCR endpoint\'s prompt field, omitted when blank', async () => {
    const withPrompt = capture(() => json({ pages: [{ markdown: 'Done.' }] }));
    await scan(vision({ ...getDefaultConfig('mistral'), apiKey: 'mistral-key', model: 'mistral-ocr-latest', customInstructions: VISION }));
    expect(JSON.parse(String(withPrompt[0].body)).prompt).toBe('Prefer markdown tables.');

    const withoutPrompt = capture(() => json({ pages: [{ markdown: 'Done.' }] }));
    await scan(vision({ ...getDefaultConfig('mistral'), apiKey: 'mistral-key', model: 'mistral-ocr-latest', customInstructions: '' }));
    expect('prompt' in JSON.parse(String(withoutPrompt[0].body))).toBe(false);
  });

  // ─── audio ────────────────────────────────────────────────────────────────

  it('appends the audio section to the chat-first transcription system prompt', async () => {
    const calls = capture(() => openaiSSE());
    await transcribe(vision({ provider: 'openai', audioCustomInstructions: AUDIO }));

    expect(chatMessages(calls[0].body).messages[0]).toEqual({
      role: 'system',
      content: `${AUDIO_TRANSCRIPTION_SYSTEM_PROMPT}\n\n${SECTION}\n${AUDIO}`,
    });
  });

  it('never crosses the audio/vision instruction boundary', async () => {
    const calls = capture(() => openaiSSE());
    await transcribe(vision({ provider: 'openai', customInstructions: VISION }));

    expect(String(calls[0].body)).not.toContain(SECTION);

    const visionCalls = capture(() => openaiSSE());
    await scan(vision({ provider: 'openai', audioCustomInstructions: AUDIO }));
    expect(String(visionCalls[0].body)).not.toContain(SECTION);
  });

  it('sends the audio instructions as the multipart prompt field, once per upload', async () => {
    const calls = capture(() => json({ text: 'Done.' }));
    await transcribe(vision({ audioProvider: 'openai-compatible', audioModel: 'ggml-large-v3', audioBaseUrl: 'http://127.0.0.1:9999/v1', audioCustomInstructions: AUDIO }));

    expect((calls[0].body as FormData).get('prompt')).toBe(AUDIO);

    const blank = capture(() => json({ text: 'Done.' }));
    await transcribe(vision({ audioProvider: 'openai-compatible', audioModel: 'ggml-large-v3', audioBaseUrl: 'http://127.0.0.1:9999/v1' }));
    expect((blank[0].body as FormData).get('prompt')).toBeNull();
  });

  it('repeats the prompt field on every ffmpeg chunk upload (openai-compatible overflow retry)', async () => {
    const calls = capture((i) =>
      i === 0
        ? new Response('{"error":{"code":400,"message":"request (6250 tokens) exceeds the available context size (4096 tokens), try increasing it","type":"exceed_context_size_error","n_ctx":4096}}', { status: 400 })
        : json({ text: `Chunk ${i}.` }),
    );
    vi.stubGlobal('window', {
      electronAPI: {
        splitAudioFile: vi.fn(async () => ({ dir: '/tmp/mmc-prompt-test', files: ['/tmp/a.mp3', '/tmp/b.mp3'] })),
        splitAudio: vi.fn(),
        readFileAsBase64: vi.fn(async () => `data:audio/mpeg;base64,${AUDIO_BASE64}`),
        cleanupTempDir: vi.fn(async () => {}),
      },
    });

    await convertAudioToMarkdown(
      vision({ audioProvider: 'openai-compatible', audioModel: 'ggml-large-v3', audioBaseUrl: 'http://127.0.0.1:9999/v1', audioCustomInstructions: AUDIO }),
      AUDIO_BASE64, 'audio/mpeg', () => {}, signal(), undefined, undefined, '/home/alex/long.mp3',
    );

    expect(calls).toHaveLength(3); // whole file rejected, then one POST per chunk
    for (const chunk of calls.slice(1)) {
      expect((chunk.body as FormData).get('prompt')).toBe(AUDIO);
    }
  });

  it('reaches the chat-first fallback endpoints too (OpenAI multipart, OpenRouter JSON + chunks)', async () => {
    const chatReject = () =>
      new Response(JSON.stringify({ error: { message: 'This model is only available via the /v1/audio/transcriptions endpoint' } }), {
        status: 400,
        headers: { 'Content-Type': 'application/json' },
      });

    // openai → OpenAI's own multipart endpoint.
    const openaiCalls = capture((i) => (i < 2 ? chatReject() : json({ text: 'Done.' })));
    await transcribe(vision({ provider: 'openai', audioModel: 'gpt-4o-mini-transcribe', audioCustomInstructions: AUDIO }));
    const openaiForm = openaiCalls[openaiCalls.length - 1].body as FormData;
    expect(String(openaiCalls[openaiCalls.length - 1].url)).toContain('/audio/transcriptions');
    expect(openaiForm.get('prompt')).toBe(AUDIO);

    // openrouter → its JSON transcription endpoint.
    const orCalls = capture((i) => (i < 2 ? chatReject() : json({ text: 'Done.' })));
    await transcribe(vision({
      audioProvider: 'openrouter', audioApiKey: 'or-key', audioModel: 'openai/gpt-transcribe',
      audioBaseUrl: 'https://openrouter.ai/api/v1', audioCustomInstructions: AUDIO,
    }));
    expect(orCalls[orCalls.length - 1].url).toBe('https://openrouter.ai/api/v1/audio/transcriptions');
    expect(JSON.parse(String(orCalls[orCalls.length - 1].body)).prompt).toBe(AUDIO);
  });

  it('sends the prompt on each OpenRouter chunk upload as well', async () => {
    const chatReject = () =>
      new Response(JSON.stringify({ error: { message: 'This model is only available via the /v1/audio/transcriptions endpoint' } }), {
        status: 400,
        headers: { 'Content-Type': 'application/json' },
      });
    const calls = capture((i) => (i < 2 ? chatReject() : json({ text: `Chunk ${i - 1}.` })));
    vi.stubGlobal('window', {
      electronAPI: {
        splitAudioFile: vi.fn(async () => ({ dir: '/tmp/mmc-prompt-test', files: ['/tmp/a.mp3', '/tmp/b.mp3'] })),
        splitAudio: vi.fn(),
        readFileAsBase64: vi.fn(async () => `data:audio/mpeg;base64,${AUDIO_BASE64}`),
        cleanupTempDir: vi.fn(async () => {}),
      },
    });

    await convertAudioToMarkdown(
      vision({
        audioProvider: 'openrouter', audioApiKey: 'or-key', audioModel: 'openai/gpt-transcribe',
        audioBaseUrl: 'https://openrouter.ai/api/v1', audioCustomInstructions: AUDIO,
      }),
      AUDIO_BASE64, 'audio/mpeg', () => {}, signal(), undefined, undefined, '/home/alex/talk.mp3',
    );

    const chunkBodies = calls.slice(2).map((c) => JSON.parse(String(c.body)));
    expect(chunkBodies).toHaveLength(2);
    for (const body of chunkBodies) {
      expect(body.prompt).toBe(AUDIO);
      expect(body.input_audio.format).toBe('mp3');
    }
  });

  it('omits the prompt field on every endpoint when the audio field is blank', async () => {
    const calls = capture(() => json({ text: 'Done.' }));
    await transcribe(vision({ audioProvider: 'openai-compatible', audioModel: 'ggml-large-v3', audioBaseUrl: 'http://127.0.0.1:9999/v1', audioCustomInstructions: '  ' }));

    expect((calls[0].body as FormData).get('prompt')).toBeNull();
  });
});
