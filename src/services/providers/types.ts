// The seam between the llm.ts facade and the provider modules (PLAN.md C2).
//
// A provider module receives an ALREADY-RESOLVED provider (ResolvedProvider
// from providerDefaults.ts — the sole home of the audio/vision inheritance
// rules); it never sees AppConfig and never re-derives fallbacks. The entry
// point in the facade does resolve + validation, then dispatches.
//
// Contract every implementation follows: return the final text and fire the
// onChunk/onUsage callbacks exactly once per logical success (the invariant the
// retry layer leans on — retries live below the callback emission points).
import type { ResolvedProvider } from '../providerDefaults';
import type { UsageInfo } from './shared/usage';

/** Everything a provider conversion needs beyond its payload. */
export interface ConvertContext {
  resolved: ResolvedProvider;
  signal: AbortSignal;
  onChunk: (text: string) => void;
  onUsage?: (usage: UsageInfo) => void;
  onProgress?: (current: number, total: number) => void;
  /** Path to the source file when it lives on disk; enables the cheaper
   *  path-based ffmpeg split for long transcriptions. */
  sourcePath?: string;
}

/** A module that can transcribe an image data URI for the resolved provider. */
export interface VisionProvider {
  convertVision(ctx: ConvertContext, imageBase64: string): Promise<string>;
}

/** A module that can transcribe audio for the resolved provider. */
export interface AudioProvider {
  convertAudio(ctx: ConvertContext, audioBase64: string, mimeType: string): Promise<string>;
}
