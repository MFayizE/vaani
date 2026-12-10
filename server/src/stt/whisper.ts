import WebSocket from 'ws';
import { splitSegment } from '../segments.js';
import type { FileInput, FileResult, SttHandlers, SttProvider, SttSession, SttStartOptions } from './types.js';

/**
 * Self-hosted open-source STT: the faster-whisper sidecar in /whisper.
 *
 * Protocol (sidecar side is whisper/app.py):
 *   client -> {"type":"start","language":"hi"|null}, then binary PCM frames, then {"type":"end"}
 *   server -> {"type":"partial","text"} | {"type":"final","text","language","start","end"} | {"type":"done"} | {"type":"error","message"}
 *   start/end are seconds from the beginning of the stream
 */
export class WhisperProvider implements SttProvider {
  constructor(
    private readonly url: string,
    private readonly finalizeTimeoutMs = 45_000,
    /** Engine id. The IndicConformer sidecar speaks the same protocol and reuses this class as "indic". */
    readonly name: string = 'whisper',
    private readonly label = 'Whisper',
  ) {}

  /** ws://host:8001/ws -> http://host:8001/transcribe (same sidecar). */
  private fileUrl(): string {
    const url = new URL(this.url);
    url.protocol = url.protocol === 'wss:' ? 'https:' : 'http:';
    url.pathname = url.pathname.replace(/\/ws\/?$/, '') + '/transcribe';
    return url.toString();
  }

  async transcribeFile(input: FileInput): Promise<FileResult> {
    const form = new FormData();
    form.append('file', new Blob([new Uint8Array(input.data)], { type: input.mimeType }), input.fileName);
    // Whisper takes one ISO 639-1 code; several hints means auto-detect.
    if (input.languageCodes.length === 1) form.append('language', input.languageCodes[0].split('-')[0]);
    let res: Response;
    try {
      res = await fetch(this.fileUrl(), { method: 'POST', body: form });
    } catch (err) {
      console.error(`${this.label} file request failed: ${(err as Error).message}`);
      throw new Error(`Cannot reach the ${this.label} service. Check that it is running, or pick another engine.`);
    }
    const body = (await res.json().catch(() => ({}))) as {
      detail?: string;
      text?: string;
      duration?: number;
      segments?: { start: number; end: number; text: string }[];
    };
    if (!res.ok) throw new Error(body.detail ?? `${this.label} transcription failed (${res.status})`);
    const durationMs = body.duration != null ? Math.round(body.duration * 1000) : null;
    // Whisper pads its last segment past the end of the audio; keep timings inside the recording.
    const clamp = (ms: number) => (durationMs != null ? Math.min(ms, durationMs) : ms);
    const segments = (body.segments ?? []).flatMap((s) =>
      splitSegment({ startMs: clamp(Math.round(s.start * 1000)), endMs: clamp(Math.round(s.end * 1000)), text: s.text }),
    );
    return { text: body.text ?? '', segments, durationMs };
  }

  async start(options: SttStartOptions, handlers: SttHandlers): Promise<SttSession> {
    const ws = new WebSocket(this.url);
    await new Promise<void>((resolve, reject) => {
      ws.once('open', () => resolve());
      ws.once('error', (err: Error & { code?: string }) => {
        // Keep the internal URL in the server log, not in the message shown to users.
        console.error(`${this.label} connect to ${this.url} failed: ${err.code ?? err.message ?? 'unknown error'}`);
        reject(new Error(`Cannot reach the ${this.label} service. Check that it is running, or pick another engine.`));
      });
    });

    let done: (() => void) | null = null;
    let closed = false;

    ws.on('message', (data, isBinary) => {
      if (isBinary) return;
      let msg: { type: string; text?: string; message?: string; start?: number; end?: number };
      try {
        msg = JSON.parse(data.toString());
      } catch {
        return;
      }
      if (msg.type === 'partial' && msg.text) handlers.onPartial(msg.text);
      else if (msg.type === 'final' && msg.text) {
        const timed = typeof msg.start === 'number' && typeof msg.end === 'number';
        handlers.onFinal(msg.text, timed ? { startMs: Math.round(msg.start! * 1000), endMs: Math.round(msg.end! * 1000) } : undefined);
      }
      else if (msg.type === 'error') handlers.onError(new Error(msg.message ?? 'whisper error'));
      else if (msg.type === 'done') done?.();
    });
    let closing = false;
    ws.on('close', () => {
      if (!closed && !closing) handlers.onError(new Error(`${this.label} service disconnected`), true);
      closed = true;
      done?.();
    });
    ws.on('error', (err) => {
      if (!closed && !closing) handlers.onError(new Error(`${this.label} service error: ${err.message}`), true);
    });

    // Whisper takes ISO 639-1 codes ("hi"), so "hi-IN" becomes "hi". Several hints means auto-detect.
    const language = options.languageCodes.length === 1 ? options.languageCodes[0].split('-')[0] : null;
    ws.send(JSON.stringify({ type: 'start', language }));

    return {
      sendAudio(pcm16) {
        if (!closed && ws.readyState === WebSocket.OPEN) ws.send(pcm16);
      },
      finish: async () => {
        if (closed) return;
        const flushed = new Promise<void>((resolve) => {
          done = resolve;
        });
        ws.send(JSON.stringify({ type: 'end' }));
        await Promise.race([flushed, new Promise((r) => setTimeout(r, this.finalizeTimeoutMs))]);
      },
      close() {
        if (closed) return;
        closing = true;
        closed = true;
        ws.close();
      },
    };
  }
}
