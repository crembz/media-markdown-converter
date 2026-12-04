import { Command } from 'commander';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { convertImageToMarkdown, convertAudioToMarkdown, estimateCost, mergeUsage } from './services/llm';
import type { UsageInfo } from './services/llm';
import { renderPdfPages } from './pdf-node';
import { isAudioFile, isImageFile, isPdfFile, getFileKind, getAudioMimeType, mimeTypeForPath } from './utils/fileKind';
import { PROVIDER_DEFAULTS, resolveAudioSettings } from './services/providerDefaults';
import { PAGE_SEPARATOR, buildFrontmatter } from './utils/markdown';
import { runPool } from './utils/pool';
import { splitAudioToMp3Segments } from './utils/ffmpegCli';
import type { AppConfig } from './types';

// The on-disk .media-markdown-converter.json shape — everything optional, so
// it stays distinct from AppConfig (the resolved config the LLM layer takes).
interface ConfigFile {
  provider?: string;
  model?: string;
  audioProvider?: string;
  audioModel?: string;
  audioApiKey?: string;
  audioBaseUrl?: string;
  audioUseApiKey?: boolean;
  apiKey?: string;
  baseUrl?: string;
  useApiKey?: boolean;
  availableModels?: string[];
  outputFolder?: string;
  customInstructions?: string;
  audioCustomInstructions?: string;
}

async function loadConfigFile(): Promise<ConfigFile | null> {
  const configPath = path.join(process.cwd(), '.media-markdown-converter.json');
  try {
    const data = await fs.promises.readFile(configPath, 'utf-8');
    return JSON.parse(data) as ConfigFile;
  } catch {
    return null;
  }
}

async function loadPages(filePath: string): Promise<string[]> {
  if (isImageFile(filePath)) {
    const buffer = await fs.promises.readFile(filePath);
    const base64 = buffer.toString('base64');
    return [`data:${mimeTypeForPath(filePath)};base64,${base64}`];
  } else if (isPdfFile(filePath)) {
    return renderPdfPages(filePath);
  } else if (isAudioFile(filePath)) {
    const buffer = await fs.promises.readFile(filePath);
    const base64 = buffer.toString('base64');
    return [`data:${getAudioMimeType(filePath)};base64,${base64}`];
  } else {
    throw new Error(`Unsupported file type: ${filePath}`);
  }
}

/** Parse/validate a `--flag <n>` count option (concurrency, chunk-seconds). */
function parseCount(raw: string | undefined, flagName: string): number | undefined {
  if (raw === undefined) return undefined;
  const n = Number(raw);
  if (!Number.isInteger(n) || n < 1) {
    console.error(`Error: ${flagName} must be an integer >= 1 (got "${raw}").`);
    process.exit(1);
  }
  return n;
}

const FRONTMATTER_FIELDS = ['source', 'model', 'date'] as const;
type FrontmatterField = (typeof FRONTMATTER_FIELDS)[number];

/**
 * Parse `--frontmatter`: absent = null (off — output byte-identical to before);
 * bare = all fields; `--frontmatter source,date` selects a subset. Unknown
 * names are a hard error; the returned order is canonical, mirroring
 * buildFrontmatter's fixed key order. An omitted optional value arrives as
 * ''/true from commander and counts as bare.
 */
function parseFrontmatterFields(raw: string | boolean | undefined): FrontmatterField[] | null {
  if (raw === undefined) return null;
  // Anything commander hands back that is not a string (bare flag = true) or
  // the empty-string marker is the bare form: all fields.
  if (typeof raw !== 'string' || raw === '') return [...FRONTMATTER_FIELDS];
  const wanted = raw.split(',').map((part) => part.trim().toLowerCase()).filter((part) => part.length > 0);
  for (const name of wanted) {
    if (!(FRONTMATTER_FIELDS as readonly string[]).includes(name)) {
      console.error(`Error: --frontmatter got unknown field "${name}" (choose from: ${FRONTMATTER_FIELDS.join(', ')}).`);
      process.exit(1);
    }
  }
  return FRONTMATTER_FIELDS.filter((field) => wanted.includes(field));
}

/** Frontmatter block for one converted file, or '' when the feature is off. */
function fileFrontmatter(fields: FrontmatterField[] | null, sourcePath: string, model: string): string {
  if (!fields || fields.length === 0) return '';
  return buildFrontmatter({
    source: fields.includes('source') ? sourcePath : undefined,
    model: fields.includes('model') ? model : undefined,
    date: fields.includes('date') ? new Date().toISOString() : undefined,
  });
}

function formatTokens(usage: UsageInfo): string {
  return `input=${usage.inputTokens ?? 0}, output=${usage.outputTokens ?? 0}, total=${usage.totalTokens ?? 0}`;
}

export async function main() {
  const program = new Command();
  program
    .name('media-markdown-converter')
    .description('Convert paper notes (images/PDFs) and audio recordings to markdown using LLM vision/audio models')
    .requiredOption('-f, --files <paths...>', 'Input image/PDF files')
    .requiredOption('-o, --output <dir>', 'Output directory for markdown files')
    .option('-p, --provider <name>', 'LLM provider (openai, anthropic, lmstudio, gemini, ollama, mistral, openrouter)')
    .option('-m, --model <name>', 'Model name')
    .option('--audioProvider <name>', 'Provider for audio transcription (openai, gemini, mistral, openrouter, openai-compatible). Defaults to --provider')
    .option('--audioModel <name>', 'Model name for audio transcription (openai, gemini, mistral, openrouter, openai-compatible only)')
    .option('--audioApiKey <key>', 'API key for the audio provider. Defaults to --apiKey')
    .option('--audioBaseUrl <url>', 'API base URL for the audio provider. Defaults to --baseUrl')
    .option('-k, --apiKey <key>', 'API key')
    .option('-b, --baseUrl <url>', 'API base URL')
    .option('--stream', 'Stream output to stdout')
    .option('--dry-run', 'Validate config without converting')
    .option('--concurrency <n>', 'Number of files to convert in parallel (default: 1, strictly sequential)')
    .option('--print-usage', 'Accumulate token usage across the run and print totals afterwards, plus an estimated USD cost for models with a known price')
    .option('--chunk-seconds <n>', 'Split each audio file into segments of at most N seconds using the bundled ffmpeg-static binary and transcribe them one per request, joined with page separators; use for recordings long enough to hit server request/context limits')
    .option('--customInstructions <text>', 'Extra instructions appended to the vision/OCR prompt (config file key: customInstructions)')
    .option('--audioCustomInstructions <text>', 'Extra instructions for audio transcription only — does NOT inherit --customInstructions (config file key: audioCustomInstructions)')
    .option('--frontmatter [fields]', 'Prepend a YAML frontmatter block to each written .md; bare flag = source,model,date; a comma list selects a subset (e.g. --frontmatter source,model)')
    .parse();

  const opts = program.opts();

  const concurrency = parseCount(opts.concurrency, '--concurrency') ?? 1;
  const chunkSeconds = parseCount(opts.chunkSeconds, '--chunk-seconds');
  const frontmatterFields = parseFrontmatterFields(opts.frontmatter);

  for (const file of opts.files) {
    if (!fs.existsSync(file)) {
      console.error(`Error: File not found: ${file}`);
      process.exit(1);
    }

    if (!isImageFile(file) && !isPdfFile(file) && !isAudioFile(file)) {
      console.error(`Error: Unsupported file type: ${file}`);
      process.exit(1);
    }
  }

  const outputDir = path.resolve(opts.output);
  try {
    await fs.promises.mkdir(outputDir, { recursive: true });
  } catch (err: unknown) {
    console.error(`Error creating output directory: ${(err as Error).message}`);
    process.exit(1);
  }

  const configFile = await loadConfigFile();

  const provider = opts.provider || configFile?.provider || 'openai';
  const defaults = PROVIDER_DEFAULTS[provider] || PROVIDER_DEFAULTS['openai-compatible'];

  const configUseApiKey: boolean = opts.apiKey !== undefined
    ? true
    : (configFile?.useApiKey ?? defaults.useApiKey) ?? true;

  // Typed as the real AppConfig rather than a CLI-local look-alike, so the
  // calls below no longer need `as never` to reach the LLM layer.
  // The audioProvider/audioApiKey/audioBaseUrl/audioUseApiKey fields stay
  // `undefined` (not '') when neither a flag nor the config file supplies one,
  // so resolveAudioSettings' inheritance rules apply — the CLI must not encode
  // the fallbacks itself. Commander v15 keeps camelCase flags as-is, so
  // --audioProvider/--audioApiKey/--audioBaseUrl read back as opts.* verbatim.
  const audioProviderOverride = (opts.audioProvider || configFile?.audioProvider) as AppConfig['provider'] | undefined;

  const config: AppConfig = {
    provider: (opts.provider || configFile?.provider || defaults.provider) as AppConfig['provider'],
    model: opts.model || configFile?.model || defaults.model,
    audioProvider: audioProviderOverride,
    // The main provider's audio default is meaningless on a different audio
    // server (OpenAI's gpt-4o-audio-preview on a local whisper box), so only
    // fall back to it when no audio provider override exists anywhere — then
    // the resolver's `?? ''` yields an unset audio model instead.
    audioModel: opts.audioModel || configFile?.audioModel || (audioProviderOverride ? undefined : defaults.audioModel),
    audioApiKey: opts.audioApiKey || configFile?.audioApiKey,
    audioBaseUrl: opts.audioBaseUrl || configFile?.audioBaseUrl,
    // Mirrors configUseApiKey: passing any audio key implies the audio server
    // needs one; otherwise defer to the file (undefined = inherit useApiKey).
    audioUseApiKey: opts.audioApiKey !== undefined ? true : configFile?.audioUseApiKey,
    apiKey: opts.apiKey || configFile?.apiKey || '',
    baseUrl: opts.baseUrl || configFile?.baseUrl || defaults.baseUrl,
    useApiKey: configUseApiKey,
    availableModels: [],
    outputFolder: outputDir,
    // opts||file||undefined. Landing on `undefined` (never '') when absent is
    // load-bearing twice over: blank instructions already return the base prompt
    // verbatim in the LLM layer (src/utils/prompt.ts), and there is deliberately
    // no audio->vision inheritance here — vision instructions describing a page
    // layout must not leak into a transcript.
    customInstructions: opts.customInstructions || configFile?.customInstructions || undefined,
    audioCustomInstructions: opts.audioCustomInstructions || configFile?.audioCustomInstructions || undefined,
  };

  // Computed through the shared resolver — the CLI never touches the audio*
  // fields itself, so what this prints (and what gets priced and frontmattered)
  // is exactly what the LLM layer will use.
  const audioResolved = resolveAudioSettings(config);

  if (opts.dryRun) {
    console.log('Config validated successfully:');
    console.log(`  Provider: ${config.provider}`);
    console.log(`  Model: ${config.model}`);
    console.log(`  Base URL: ${config.baseUrl || '(default)'}`);
    if (config.useApiKey) {
      console.log(`  API Key: ${config.apiKey ? '*** (configured)' : '(not set - will be required at runtime)'}`);
    } else {
      console.log('  API Key: (not required for this provider)');
    }
    console.log(`  Output: ${outputDir}`);

    console.log('Audio:');
    console.log(`  Provider: ${audioResolved.provider}`);
    console.log(`  Model: ${audioResolved.model || '(not set)'}`);
    console.log(`  Base URL: ${audioResolved.baseUrl || '(inherits)'}`);
    if (audioResolved.useApiKey) {
      console.log(`  API Key: ${audioResolved.apiKey ? '*** (configured)' : '(not set - will be required at runtime)'}`);
    } else {
      console.log('  API Key: (not required for this provider)');
    }

    // Echo of the batch/parity options. Only printed when at least one of them
    // is involved, so a --dry-run without any new flag stays byte-identical.
    if (opts.concurrency !== undefined || opts.chunkSeconds !== undefined
      || opts.customInstructions !== undefined || opts.audioCustomInstructions !== undefined
      || opts.frontmatter !== undefined || opts.printUsage) {
      console.log('Batch options:');
      console.log(`  Custom instructions: ${config.customInstructions ? `length ${config.customInstructions.length}` : '(not set)'}`);
      console.log(`  Audio custom instructions: ${config.audioCustomInstructions ? `length ${config.audioCustomInstructions.length}` : '(not set)'}`);
      console.log(`  Concurrency: ${concurrency}`);
      console.log(`  Chunk seconds: ${chunkSeconds ?? '(off — each audio file sent as one request)'}`);
      console.log(`  Frontmatter: ${frontmatterFields === null ? '(off)' : frontmatterFields.length > 0 ? frontmatterFields.join(', ') : '(enabled, no fields selected)'}`);
      console.log(`  Print usage: ${opts.printUsage ? 'on' : 'off'}`);
    }
    return;
  }

  if (config.useApiKey && !config.apiKey) {
    console.error('Error: API key is required for this provider.');
    console.error('Set it with --apiKey or in .media-markdown-converter.json');
    process.exit(1);
  }

  let totalConverted = 0;
  let totalFailed = 0;

  // One controller for the whole run, so Ctrl-C actually cancels the in-flight
  // request. Previously every call got `new AbortController().signal`, which
  // nothing could ever abort, leaving SIGINT to kill the process mid-write.
  // runPool shares this same signal: aborting stops NEW items from starting
  // while in-flight workers finish, which is exactly the old loop's
  // `if (interrupted) break` semantics when the default concurrency of 1 is set.
  const abortController = new AbortController();
  let interrupted = false;
  const onInterrupt = () => {
    if (interrupted) process.exit(130);
    interrupted = true;
    console.error('\nInterrupted — finishing the current request. Press Ctrl-C again to force quit.');
    abortController.abort();
  };
  process.on('SIGINT', onInterrupt);
  process.on('SIGTERM', onInterrupt);

  const onChunk = (chunk: string) => {
    if (opts.stream) process.stdout.write(chunk);
  };

  // --print-usage accounting, split per kind: the audio model may be a
  // different, separately-priced model than the vision one, so the run's tokens
  // are never priced against a single model. Providers with no reliably-known
  // usage shape simply never call onUsage. Without the flag the callbacks stay
  // undefined — the written files and request bodies are byte-identical either
  // way (stream_options.include_usage is set unconditionally by
  // providers/shared/chat.ts), but a callback with no consumer would be a lie.
  let visionUsage: UsageInfo | undefined;
  let audioUsage: UsageInfo | undefined;
  const onVisionUsage = opts.printUsage
    ? (usage: UsageInfo) => { visionUsage = mergeUsage(visionUsage, usage); }
    : undefined;
  const onAudioUsage = opts.printUsage
    ? (usage: UsageInfo) => { audioUsage = mergeUsage(audioUsage, usage); }
    : undefined;

  await runPool(opts.files as string[], concurrency, async (filePath: string) => {
    const filename = path.basename(filePath);
    const baseName = path.basename(filePath, path.extname(filePath));
    const outputPath = path.join(outputDir, `${baseName}.md`);
    // With --concurrency > 1 the lanes interleave on stdout, so every per-file
    // line carries its file's name to survive the interleaving. At the default
    // of 1 the pool is exactly a sequential for...of and the console output is
    // byte-identical to the old loop. (--stream deltas stay unprefixed — they
    // are token fragments, not lines.)
    const log = (message: string) => console.log(concurrency > 1 ? `[${filename}] ${message}` : message);

    log(`Processing: ${filename}`);

    try {
      const pages = await loadPages(filePath);
      let fullResult = '';
      const isAudio = getFileKind(filePath) === 'audio';

      if (isAudio && chunkSeconds !== undefined) {
        // CLI-side long-audio chunking (lane K): the same bundled ffmpeg-static
        // + segment-args shape electron/ipc/audio.ts uses in the app (its
        // window.electronAPI split IPC does not exist under plain Node), one
        // transcription request per MP3 segment so long recordings stay under
        // the endpoint's request/context limits, transcripts joined with the
        // multi-page separator. The temp dir belongs to this file and is always
        // removed in the finally below.
        const chunkDir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'mmc-cli-chunks-'));
        try {
          const segments = await splitAudioToMp3Segments(filePath, chunkSeconds, chunkDir);
          for (let i = 0; i < segments.length; i++) {
            if (i > 0) fullResult += PAGE_SEPARATOR;
            log(`  chunk ${i + 1}/${segments.length}`);
            const segmentBuffer = await fs.promises.readFile(segments[i]);
            const segmentResult = await convertAudioToMarkdown(
              config,
              `data:audio/mpeg;base64,${segmentBuffer.toString('base64')}`,
              'audio/mpeg',
              onChunk,
              abortController.signal,
              onAudioUsage,
              // Internal chunking (a segment still over a small server's
              // context) reports through the same 'chunk i/n' line format.
              (current, total) => log(`  chunk ${current}/${total}`),
            );
            fullResult += segmentResult;
          }
        } finally {
          await fs.promises.rm(chunkDir, { recursive: true, force: true }).catch(() => {});
        }
      } else if (isAudio) {
        fullResult = await convertAudioToMarkdown(
          config,
          pages[0],
          getAudioMimeType(filePath),
          onChunk,
          abortController.signal,
          onAudioUsage,
        );
      } else {
        // One request per page, deliberately — a whole document in a single
        // request would blow a local model's context. Do not batch these.
        for (let i = 0; i < pages.length; i++) {
          if (pages.length > 1) {
            log(`  Page ${i + 1}/${pages.length}`);
          }

          const pageResult = await convertImageToMarkdown(
            config,
            pages[i],
            onChunk,
            abortController.signal,
            onVisionUsage,
          );

          fullResult += pageResult;

          if (i < pages.length - 1) {
            fullResult += '\n\n---\n\n';
          }
        }
      }

      // --stream is about echoing progress to stdout; it used to also silently
      // discard the output file, so a long transcription could scroll past and
      // be gone. Always write, whether or not it was streamed.
      if (opts.stream) console.log();
      // Frontmatter names the model that actually produced this file: the
      // resolved audio model for audio (falling back to the vision model when
      // no separate audio model is set), the vision model otherwise.
      const fileModel = isAudio ? (audioResolved.model || config.model) : config.model;
      await fs.promises.writeFile(outputPath, fileFrontmatter(frontmatterFields, path.resolve(filePath), fileModel) + fullResult, 'utf-8');
      log(`  Saved to: ${outputPath}`);

      totalConverted++;
    } catch (err: unknown) {
      const line = `  Error: ${(err as Error).message}`;
      console.error(concurrency > 1 ? `[${filename}] ${line}` : line);
      totalFailed++;
    }
  }, abortController.signal);

  // Via the emitter interface: Electron's typings augment `process` with a
  // narrower off() overload that only accepts its own 'loaded' event.
  const emitter = process as NodeJS.EventEmitter;
  emitter.off('SIGINT', onInterrupt);
  emitter.off('SIGTERM', onInterrupt);

  if (opts.printUsage) {
    console.log('\nUsage:');
    const combined = mergeUsage(visionUsage, audioUsage);
    if (!combined) {
      console.log('  (no token usage reported by the provider for this run)');
    } else {
      // Per-kind lines then one combined total. Providers with no reliably
      // known usage shape simply never call onUsage and contribute nothing.
      if (visionUsage) console.log(`  Vision (${config.model}): ${formatTokens(visionUsage)}`);
      if (audioUsage) console.log(`  Audio (${audioResolved.model || config.model}): ${formatTokens(audioUsage)}`);
      console.log(`  Total: ${formatTokens(combined)}`);
      if (combined.cost !== undefined) {
        console.log(`  Reported cost: $${combined.cost.toFixed(4)} (provider-reported)`);
      }
      // estimateCost returns null for models with no price-table entry (local
      // GGUFs, whisper.cpp, brand-new releases); those kinds are excluded from
      // the sum and the line says so rather than showing a fabricated total.
      let sumUsd = 0;
      let priced = 0;
      let unpriced = 0;
      for (const kind of [
        { usage: visionUsage, model: config.model },
        { usage: audioUsage, model: audioResolved.model || config.model },
      ]) {
        if (!kind.usage) continue;
        const estimate = estimateCost(kind.usage, kind.model);
        if (estimate) {
          sumUsd += estimate.usd;
          priced++;
        } else {
          unpriced++;
        }
      }
      if (priced > 0) {
        console.log(`  Estimated cost: $${sumUsd.toFixed(4)}${unpriced > 0 ? ` (excludes ${unpriced} kind(s) whose model has no price entry)` : ''}`);
      }
    }
  }

  console.log(`\nDone! ${totalConverted} converted, ${totalFailed} failed.`);
  if (interrupted) process.exitCode = 130;
  else if (totalFailed > 0) process.exitCode = 1;
}
