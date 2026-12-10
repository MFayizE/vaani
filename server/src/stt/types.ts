/**
 * Speech-to-text provider abstraction.
 *
 * Audio contract for every provider: raw 16-bit little-endian PCM, mono, 16 kHz.
 * The browser converts mic audio to this format before sending it.
 */
export interface SttHandlers {
  /** Speculative text for the utterance in progress. Replaces the previous partial. */
  onPartial(text: string): void;
  /**
   * Finalized text for one utterance. Append to the transcript.
   * timing: where the utterance sits in the audio stream, when the engine knows it (Whisper does,
   * Gemini Live does not); without it the session estimates from the audio received so far.
   */
  onFinal(text: string, timing?: SegmentTiming): void;
  /**
   * fatal = the engine connection is gone (bad key, quota, network, crash), so no more text will arrive.
   * Non-fatal errors (one failed chunk) leave the session running.
   */
  onError(err: Error, fatal?: boolean): void;
}

export interface SegmentTiming {
  startMs: number;
  endMs: number;
}

export interface SttStartOptions {
  /** BCP-47 hints, e.g. ["hi-IN", "en-IN"]. Empty means auto-detect (code-mixing allowed). */
  languageCodes: string[];
}

export interface SttSession {
  sendAudio(pcm16: Buffer): void;
  /** Tells the provider the user stopped talking; resolves once remaining text is flushed. */
  finish(): Promise<void>;
  /** Hard close without waiting. Safe to call more than once. */
  close(): void;
}

export interface FileInput {
  data: Buffer;
  mimeType: string;
  fileName: string;
  /** Engine-specific codes (already resolved from the registry); empty = auto-detect. */
  languageCodes: string[];
  /** Label who is speaking, where the engine supports it. */
  speakers: boolean;
  /** Audio length if known (WAV header or the browser's measurement); helps place approximate timings. */
  durationHintMs?: number | null;
}

export interface FileResult {
  text: string;
  segments: { startMs: number; endMs: number; text: string; speaker?: string | null }[];
  durationMs: number | null;
}

export interface SttProvider {
  readonly name: string;
  start(options: SttStartOptions, handlers: SttHandlers): Promise<SttSession>;
  /** Transcribes a whole audio file. Engines without it are live-only. */
  transcribeFile?(input: FileInput): Promise<FileResult>;
}
