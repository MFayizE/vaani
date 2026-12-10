import { GoogleGenAI, Modality, type LiveServerMessage, type Session } from '@google/genai';
import { LANGUAGES } from '../languages.js';
import { parseOffset, reconcileTimed, wordsToSegments, type TimedWord } from '../segments.js';
import type { FileInput, FileResult, SttHandlers, SttProvider, SttSession, SttStartOptions } from './types.js';

interface InteractionResponse {
  error?: { message?: string };
  steps?: {
    content?: {
      text?: string;
      annotations?: { type?: string; start_index?: number; end_index?: number; start_offset?: string; end_offset?: string; speaker?: string }[];
    }[];
  }[];
}

type ContentPart = NonNullable<NonNullable<InteractionResponse['steps']>[number]['content']>[number];

/**
 * Language codes sent for "Auto-detect" file transcriptions. With no codes, the file model stopped after the
 * first language on mixed recordings (98 s of English, Hindi, Hinglish, Tamil and Bengali came back as one
 * English sentence); with every supported code it transcribed all of it, and single-language clips were
 * unchanged.
 */
export const GEMINI_AUTO_CODES: string[] = LANGUAGES.map((l) => l.engines.gemini).filter((c): c is string => !!c);

function textParts(body: InteractionResponse): ContentPart[] {
  return (body.steps ?? []).flatMap((s) => s.content ?? []).filter((c) => typeof c.text === 'string');
}

function textOf(body: InteractionResponse): string {
  return textParts(body)
    .map((p) => p.text!.trim())
    .join(' ')
    .trim();
}

/** Word offsets index into one part's own text, so timings are only usable when there is exactly one part. */
function singlePart(body: InteractionResponse): ContentPart | null {
  const parts = textParts(body);
  return parts.length === 1 ? parts[0] : null;
}

/**
 * Gemini Live API, transcription-only model (gemini-3.5-transcribe-live).
 * Streams PCM over a WebSocket held by the server, so the API key never reaches the browser.
 * Interim hypotheses arrive as serverContent.interimInputTranscription,
 * finalized segments (VERBATIM mode, appended) as serverContent.inputTranscription.
 */
export class GeminiLiveProvider implements SttProvider {
  readonly name = 'gemini';
  private readonly ai: GoogleGenAI;

  constructor(
    private readonly apiKey: string,
    private readonly model: string,
    private readonly finalizeTimeoutMs = 4000,
    private readonly fileModel = 'gemini-3.5-transcribe',
  ) {
    this.ai = new GoogleGenAI({ apiKey, httpOptions: { apiVersion: 'v1beta' } });
  }

  /**
   * Whole-file transcription with the batch model through the Interactions API.
   *
   * Two requests run in parallel: plain verbatim (the transcript of record) and verbatim with word
   * timestamps (and speaker labels when asked). Testing showed the timestamped mode can silently drop
   * sentences on code-mixed speech (48 of 173 characters on a Hinglish clip), while plain mode is complete.
   * reconcileTimed() keeps the word timings when they cover the plain text and otherwise falls back to the
   * full text spread over the audio's duration.
   *
   * Inline audio is limited to 20 MB per request including base64 overhead, so larger files go through the
   * Files API first and are deleted afterwards.
   */
  async transcribeFile(input: FileInput): Promise<FileResult> {
    const INLINE_LIMIT = 14 * 1024 * 1024;
    let uploaded: { name?: string; uri?: string } | null = null;
    try {
      let audio: Record<string, unknown>;
      if (input.data.length <= INLINE_LIMIT) {
        audio = { type: 'audio', data: input.data.toString('base64'), mime_type: input.mimeType };
      } else {
        uploaded = await this.ai.files.upload({
          file: new Blob([new Uint8Array(input.data)], { type: input.mimeType }),
          config: { mimeType: input.mimeType, displayName: input.fileName },
        });
        audio = { type: 'audio', uri: uploaded.uri, mime_type: input.mimeType };
      }

      const codes = input.languageCodes.length ? input.languageCodes : GEMINI_AUTO_CODES;
      // Either request alone still gives a usable result; only both failing is an error.
      const [plainRes, timedRes] = await Promise.allSettled([
        this.interact(audio, codes, { type: 'verbatim' }),
        this.interact(audio, codes, {
          type: 'verbatim',
          timestamp_granularities: ['word'],
          ...(input.speakers ? { diarization_mode: 'speaker' } : {}),
        }),
      ]);
      if (plainRes.status === 'rejected' && timedRes.status === 'rejected') throw plainRes.reason;
      const timed = timedRes.status === 'fulfilled' ? timedRes.value : null;
      const timedPart = timed ? singlePart(timed) : null;
      const plainText = plainRes.status === 'fulfilled' ? textOf(plainRes.value) : (timedPart?.text ?? '');
      const words: TimedWord[] = (timedPart?.annotations ?? [])
        .filter((a) => a.type === 'word_info' && a.start_index != null && a.end_index != null)
        .map((a) => ({
          startIndex: a.start_index!,
          endIndex: a.end_index!,
          startMs: parseOffset(a.start_offset),
          endMs: parseOffset(a.end_offset),
          speaker: a.speaker ?? null,
        }));
      const timedSegments = words.length ? wordsToSegments(timedPart!.text!, words) : [];
      return reconcileTimed(plainText, timedPart?.text ?? '', timedSegments, input.durationHintMs ?? null);
    } finally {
      if (uploaded?.name) await this.ai.files.delete({ name: uploaded.name }).catch(() => {});
    }
  }

  private async interact(audio: Record<string, unknown>, languageCodes: string[], mode: Record<string, unknown>): Promise<InteractionResponse> {
    const res = await fetch('https://generativelanguage.googleapis.com/v1beta/interactions', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-goog-api-key': this.apiKey },
      body: JSON.stringify({
        model: this.fileModel,
        input: [{ type: 'user_input', content: [audio] }],
        generation_config: { transcription_config: { language_codes: languageCodes, mode } },
      }),
    });
    const body = (await res.json().catch(() => ({}))) as InteractionResponse;
    if (res.status === 429) {
      throw new Error('Gemini is rate limiting requests (the free tier allows a few file transcriptions per minute). Wait a minute and try again.');
    }
    if (!res.ok) throw new Error(`Gemini transcription failed (${res.status}): ${body.error?.message ?? 'unknown error'}`);
    return body;
  }

  async start(options: SttStartOptions, handlers: SttHandlers): Promise<SttSession> {
    let closed = false;
    let turnDone: (() => void) | null = null;
    // True while the model has shown interim text that has not been finalized yet.
    let pending = false;

    const session: Session = await this.ai.live.connect({
      model: this.model,
      config: {
        responseModalities: [Modality.TEXT],
        inputAudioTranscription: { languageCodes: options.languageCodes },
      },
      callbacks: {
        onmessage: (message: LiveServerMessage) => {
          const content = message.serverContent;
          if (!content) return;
          const interim = content.interimInputTranscription?.text;
          if (interim) {
            pending = true;
            handlers.onPartial(interim);
          }
          const final = content.inputTranscription?.text;
          if (final) {
            pending = false;
            handlers.onFinal(final);
            turnDone?.();
          }
          if (content.turnComplete || content.generationComplete) turnDone?.();
        },
        onerror: (e: ErrorEvent) => {
          if (!closed) handlers.onError(new Error(`Gemini Live error: ${e.message ?? 'unknown'}`), true);
        },
        onclose: (e: CloseEvent) => {
          turnDone?.();
          // 1000 is a normal close. Anything else (bad key, quota, 10 min limit) is worth surfacing.
          if (!closed && e.code !== 1000) {
            handlers.onError(new Error(`Gemini Live closed (${e.code}): ${e.reason || 'no reason given'}`), true);
          }
          closed = true;
        },
      },
    });

    return {
      sendAudio(pcm16) {
        if (closed) return;
        session.sendRealtimeInput({ audio: { data: pcm16.toString('base64'), mimeType: 'audio/pcm;rate=16000' } });
      },
      finish: async () => {
        if (closed) return;
        // audioStreamEnd finalizes the turn right away instead of waiting for server-side silence detection.
        const flushed = new Promise<void>((resolve) => {
          turnDone = resolve;
        });
        session.sendRealtimeInput({ audioStreamEnd: true });
        // The transcribe model does not always send turnComplete. If every interim hypothesis is
        // already finalized, a short grace period is enough; otherwise wait for the next final.
        await Promise.race([flushed, delay(pending ? this.finalizeTimeoutMs : 400)]);
      },
      close() {
        if (closed) return;
        closed = true;
        session.close();
      },
    };
  }
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
