import { fetchWithRetry, TRANSCRIPTION_RETRY } from './shared/fetch';
import { audioFormData } from './shared/audio';

export interface MistralTranscriptSegment {
  text?: string;
  start?: number;
  end?: number;
  speaker_id?: string | number;
}

export function formatTimestamp(seconds: number): string {
  const total = Math.max(0, Math.round(seconds));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  return [h, m, s].map(n => String(n).padStart(2, '0')).join(':');
}

// A silence gap longer than this restarts a block even if the same speaker
// resumes, so one person's long monologue doesn't collapse into a single
// unbroken paragraph.
const SPEAKER_BLOCK_GAP_SECONDS = 30;

interface TranscriptBlock {
  speakerId: string | number | undefined;
  start: number | undefined;
  texts: string[];
  lastEnd: number | undefined;
}

function formatTranscriptBlock(block: TranscriptBlock, speakerLabel: string | null): string {
  const timestamp = block.start !== undefined ? formatTimestamp(block.start) : undefined;
  const headerParts = [speakerLabel, timestamp].filter((p): p is string => !!p);
  const header = headerParts.length > 0 ? `**${headerParts.join(' · ')}**` : '';
  const body = block.texts.join(' ');
  return header ? `${header}\n\n${body}` : body;
}

export function formatMistralTranscript(data: { text?: string; segments?: MistralTranscriptSegment[] }): string {
  const segments = data.segments;
  if (!segments || segments.length === 0) {
    return data.text || '';
  }

  const speakerOrder: Array<string | number> = [];
  const blocks: string[] = [];
  let current: TranscriptBlock | null = null;

  const flush = () => {
    if (!current || current.texts.length === 0) return;
    let speakerLabel: string | null = null;
    if (current.speakerId !== undefined) {
      let idx = speakerOrder.indexOf(current.speakerId);
      if (idx === -1) {
        speakerOrder.push(current.speakerId);
        idx = speakerOrder.length - 1;
      }
      speakerLabel = `Speaker ${idx + 1}`;
    }
    blocks.push(formatTranscriptBlock(current, speakerLabel));
  };

  for (const seg of segments) {
    const text = seg.text?.trim();
    if (!text) continue;

    const speakerId = seg.speaker_id ?? undefined;
    const gap = current?.lastEnd !== undefined && seg.start !== undefined
      ? seg.start - current.lastEnd
      : 0;
    const sameSpeaker = current !== null && current.speakerId === speakerId;
    const withinGap = gap <= SPEAKER_BLOCK_GAP_SECONDS;

    if (current && sameSpeaker && withinGap) {
      current.texts.push(text);
      current.lastEnd = seg.end ?? current.lastEnd;
    } else {
      flush();
      current = { speakerId, start: seg.start, texts: [text], lastEnd: seg.end };
    }
  }
  flush();

  return blocks.join('\n\n') || data.text || '';
}

// Mistral's chat completions endpoint doesn't accept audio for OCR-style
// prompting like OpenAI/Gemini do — Voxtral audio input is only served via
// this dedicated transcription endpoint, which returns structured segments
// (with real speaker diarization and timestamps, not a prompted estimate)
// rather than streamed text, so the response is reassembled into markdown
// here instead of via AUDIO_TRANSCRIPTION_SYSTEM_PROMPT.
export async function convertAudioWithMistral(
  apiKey: string,
  baseUrl: string,
  model: string,
  audioBase64: string,
  mimeType: string,
  onChunk: (text: string) => void,
  signal: AbortSignal,
): Promise<string> {
  const url = `${baseUrl.replace(/\/+$/, '')}/audio/transcriptions`;

  const form = await audioFormData(audioBase64, mimeType, model);
  form.append('diarize', 'true');
  form.append('timestamp_granularities', 'segment');

  const res = await fetchWithRetry(url, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${apiKey}`,
    },
    body: form,
    signal,
  }, 'Mistral transcription API', TRANSCRIPTION_RETRY);

  if (!res.ok) {
    const text = await res.text().catch(() => '');
    throw new Error(`Mistral transcription API error (${res.status}): ${text.slice(0, 500)}`);
  }

  const data = await res.json();
  const fullText = formatMistralTranscript(data);

  onChunk(fullText);
  return fullText;
}

export async function convertWithMistralOcr(
  apiKey: string,
  baseUrl: string,
  model: string,
  imageBase64: string,
  onChunk: (text: string) => void,
  signal: AbortSignal,
  /** Settings customInstructions. This endpoint takes no system prompt, so
   *  the instructions go into its dedicated `prompt` field — and only when
   *  non-blank, keeping the unset-config request byte-identical. */
  customInstructions?: string,
): Promise<string> {
  const url = `${baseUrl.replace(/\/+$/, '')}/ocr`;

  const instructions = customInstructions?.trim();
  const res = await fetchWithRetry(url, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${apiKey}`,
    },
    body: JSON.stringify({
      model,
      document: { type: 'image_url', image_url: imageBase64 },
      ...(instructions ? { prompt: instructions } : {}),
    }),
    signal,
  }, 'Mistral OCR API');

  if (!res.ok) {
    const text = await res.text().catch(() => '');
    throw new Error(`Mistral OCR API error (${res.status}): ${text.slice(0, 500)}`);
  }

  const data = await res.json();
  const fullText = (data.pages as { markdown: string }[] | undefined)
    ?.map(p => p.markdown)
    .join('\n\n---\n\n') || '';

  onChunk(fullText);
  return fullText;
}
