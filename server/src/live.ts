import type { IncomingMessage } from 'node:http';
import { z } from 'zod';
import { WebSocket, type RawData } from 'ws';
import { resolveLanguages } from './languages.js';
import { splitSegment } from './segments.js';
import type { Segment, TranscriptionRepository } from './repository.js';
import type { ProviderRegistry } from './stt/registry.js';
import type { SegmentTiming, SttSession } from './stt/types.js';

/**
 * One WebSocket per recording.
 *
 * client -> server
 *   {"type":"start","provider"?: "gemini"|"whisper"|"indic","languageCodes"?: ["hi-IN","en-IN"]}
 *     languageCodes are registry codes (src/languages.ts); empty means auto-detect
 *   binary frames: 16 kHz mono PCM16 little-endian
 *   {"type":"stop","save"?: true}
 *
 * server -> client
 *   {"type":"ready","provider"}
 *   {"type":"partial","text"}      speculative text of the utterance in progress
 *   {"type":"final","text"}        finalized utterance, append to transcript
 *   {"type":"saved","transcription"} | {"type":"empty"}   the recording is over
 *   {"type":"error","message","fatal"?}   fatal=true: the engine is gone, the server is ending the recording
 *   {"type":"notice","message"}    informational, e.g. the session length cap was reached
 *
 * Edge cases handled here:
 *   - engine dies mid-recording: the client is told, and the text so far is saved
 *   - client disconnects mid-recording (tab closed, network drop): the text so far is saved
 *   - client disconnects while the engine is still connecting: the engine session is closed, not leaked
 *   - engine never answers: start times out
 *   - frames with an odd byte count: the stray byte is carried into the next frame
 *   - session length cap (Gemini allows 10 minutes): stopped and saved automatically
 */
const controlSchema = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('start'),
    provider: z.string().max(32).optional(),
    languageCodes: z.array(z.string().max(16)).max(5).default([]),
  }),
  z.object({ type: z.literal('stop'), save: z.boolean().default(true) }),
]);

const BYTES_PER_SECOND = 16_000 * 2;

export interface LiveOptions {
  maxSessionMs: number;
  startTimeoutMs: number;
  /** Close a connection that never starts a recording (idle sockets hold server resources). */
  idleMs: number;
  /** Stop and save a recording when no audio arrives for this long (frozen or backgrounded tab). */
  audioGapMs: number;
  /** Server ping interval; connections that miss a pong are dropped (and their recording saved). */
  heartbeatMs: number;
}

/** Control messages are tiny JSON; anything bigger is not a legitimate client. */
const MAX_CONTROL_BYTES = 4096;

export interface LiveDeps {
  repo: TranscriptionRepository;
  registry: ProviderRegistry;
  options?: Partial<LiveOptions>;
}

type State = 'idle' | 'starting' | 'recording' | 'stopping' | 'done';

export function handleLiveConnection(ws: WebSocket, _req: IncomingMessage, { repo, registry, options }: LiveDeps): void {
  const maxSessionMs = options?.maxSessionMs ?? 9.5 * 60 * 1000;
  const startTimeoutMs = options?.startTimeoutMs ?? 10_000;
  const idleMs = options?.idleMs ?? 30_000;
  const audioGapMs = options?.audioGapMs ?? 30_000;

  let state: State = 'idle';
  let session: SttSession | null = null;
  let providerName = '';
  let languageCodes: string[] = [];
  let bytes = 0;
  let carry: Buffer | null = null;
  let maxTimer: NodeJS.Timeout | undefined;
  let gapTimer: NodeJS.Timeout | undefined;
  const idleTimer = setTimeout(() => {
    if (state === 'idle') {
      fail('No recording was started, so the connection was closed.');
      ws.close(1008, 'idle');
    }
  }, idleMs);
  /** Restarted on every audio frame; fires only when the client goes quiet mid-recording. */
  const armGapTimer = () => {
    clearTimeout(gapTimer);
    gapTimer = setTimeout(() => {
      if (state !== 'recording') return;
      send({ type: 'notice', message: `No audio arrived for ${Math.round(audioGapMs / 1000)} seconds, so the recording was stopped.` });
      void stop(true);
    }, audioGapMs);
  };
  const finals: string[] = [];
  const segments: Segment[] = [];
  const audioMs = () => Math.round((bytes / BYTES_PER_SECOND) * 1000);
  /**
   * Engines that know where an utterance sits (Whisper) give its timing. Otherwise (Gemini Live) it runs
   * from the end of the previous segment to the audio received when the final arrived: slightly late by the
   * engine's latency, but monotonic and good enough for subtitles.
   */
  const addSegment = (text: string, timing?: SegmentTiming) => {
    const clean = text.trim();
    if (!clean) return;
    const previousEnd = segments.at(-1)?.endMs ?? 0;
    const startMs = Math.max(previousEnd, Math.min(timing?.startMs ?? previousEnd, audioMs()));
    const endMs = Math.max(startMs, Math.min(timing?.endMs ?? audioMs(), audioMs()));
    // A whole turn can arrive as one final; split it into sentences so subtitles stay short.
    segments.push(...splitSegment({ startMs, endMs, text: clean }));
  };
  // Latest interim text not yet covered by a final. Used if the engine never finalizes it
  // (slow engine timed out, engine died), so the user does not lose what they saw on screen.
  let lastPartial = '';

  const send = (msg: object) => {
    if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(msg));
  };
  const fail = (message: string, fatal = false) => send(fatal ? { type: 'error', message, fatal } : { type: 'error', message });
  const messageOf = (err: unknown) => (err instanceof Error ? err.message : String(err));

  async function start(provider: string | undefined, codes: string[]) {
    if (state !== 'idle') return fail(state === 'done' ? 'This recording has ended; open a new connection' : 'Recording already started');
    const stt = registry.get(provider);
    if (!stt) {
      return fail(provider ? `Unknown or unconfigured provider "${provider}"` : 'No speech-to-text provider configured');
    }
    const resolved = resolveLanguages(stt.name, codes);
    if (!resolved.ok) return fail(resolved.message);
    clearTimeout(idleTimer);
    state = 'starting';
    let timer: NodeJS.Timeout | undefined;
    let abandoned = false;
    try {
      const opened = stt.start(
        { languageCodes: resolved.engineCodes },
        {
          onPartial: (text) => {
            if (state === 'done') return;
            lastPartial = text.trim();
            send({ type: 'partial', text });
          },
          onFinal: (text, timing) => {
            if (state === 'done') return;
            lastPartial = '';
            finals.push(text.trim());
            addSegment(text, timing);
            send({ type: 'final', text, startMs: segments.at(-1)?.startMs, endMs: segments.at(-1)?.endMs });
          },
          onError: (err, fatal) => {
            // While connecting, a failure surfaces as the start() rejection; reporting it here too would duplicate it.
            if (state === 'starting' || state === 'done') return;
            fail(err.message, fatal);
            // Nothing more will arrive from a dead engine: end the recording and keep what we have.
            if (fatal && state === 'recording') void stop(true);
          },
        },
      );
      const timeout = new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error(`Speech engine "${stt.name}" did not respond within ${startTimeoutMs / 1000} s`)), startTimeoutMs);
      });
      // If the timeout wins, close the engine session whenever it does open.
      opened.then(
        (s) => abandoned && s.close(),
        () => {},
      );
      const s = await Promise.race([opened, timeout]);

      if (ws.readyState !== WebSocket.OPEN) {
        // Client left while we were connecting; do not leak the engine session.
        s.close();
        state = 'done';
        return;
      }
      session = s;
      providerName = stt.name;
      languageCodes = codes;
      state = 'recording';
      armGapTimer();
      maxTimer = setTimeout(() => {
        const limit =
          maxSessionMs >= 60_000 ? `${Math.round((maxSessionMs / 60_000) * 10) / 10} minutes` : `${Math.round(maxSessionMs / 1000)} seconds`;
        send({ type: 'notice', message: `Recordings are limited to ${limit}, so this one was stopped.` });
        void stop(true);
      }, maxSessionMs);
      send({ type: 'ready', provider: stt.name });
    } catch (err) {
      abandoned = true;
      state = 'idle';
      fail(messageOf(err));
    } finally {
      clearTimeout(timer);
    }
  }

  async function save(): Promise<void> {
    if (lastPartial) {
      // Unfinalized tail: keep it rather than drop it, and show it to the client as final.
      finals.push(lastPartial);
      addSegment(lastPartial);
      send({ type: 'final', text: lastPartial });
      lastPartial = '';
    }
    const text = finals.filter(Boolean).join(' ').replace(/\s+/g, ' ').trim();
    if (!text) {
      send({ type: 'empty' });
      return;
    }
    try {
      const transcription = await repo.create({
        text,
        language: languageCodes.length ? languageCodes.join(',') : 'auto',
        provider: providerName,
        durationMs: audioMs(),
        segments,
      });
      send({ type: 'saved', transcription });
    } catch (err) {
      fail(`Could not save the transcription: ${messageOf(err)}`, true);
    }
  }

  async function stop(shouldSave: boolean) {
    if (state === 'idle' || state === 'starting') return fail('Not recording');
    if (state !== 'recording' || !session) return;
    state = 'stopping';
    clearTimeout(maxTimer);
    clearTimeout(gapTimer);
    const s = session;
    try {
      await s.finish();
    } catch (err) {
      fail(messageOf(err));
    }
    s.close();
    session = null;
    state = 'done';
    if (shouldSave) await save();
    else send({ type: 'empty' });
  }

  ws.on('message', (data: RawData, isBinary: boolean) => {
    if (isBinary) {
      if (state !== 'recording' || !session) return;
      let buf = Array.isArray(data) ? Buffer.concat(data) : Buffer.from(data as ArrayBuffer);
      if (carry) {
        buf = Buffer.concat([carry, buf]);
        carry = null;
      }
      // PCM16 samples are 2 bytes; keep a stray byte for the next frame.
      if (buf.length % 2) {
        carry = buf.subarray(buf.length - 1);
        buf = buf.subarray(0, buf.length - 1);
      }
      if (!buf.length) return;
      bytes += buf.length;
      armGapTimer();
      session.sendAudio(buf);
      return;
    }
    const raw = Array.isArray(data) ? Buffer.concat(data) : Buffer.from(data as ArrayBuffer);
    if (raw.length > MAX_CONTROL_BYTES) return fail('Control message too large');
    let msg: z.infer<typeof controlSchema>;
    try {
      msg = controlSchema.parse(JSON.parse(raw.toString('utf8')));
    } catch {
      return fail('Invalid control message');
    }
    if (msg.type === 'start') void start(msg.provider, msg.languageCodes);
    else void stop(msg.save);
  });

  ws.on('close', () => {
    clearTimeout(maxTimer);
    clearTimeout(gapTimer);
    clearTimeout(idleTimer);
    if (state === 'recording' && session) {
      // Tab closed or network dropped mid-recording: keep what was already transcribed.
      const s = session;
      session = null;
      state = 'done';
      s.close();
      if (finals.some(Boolean) || lastPartial) void save().catch(() => {});
    }
  });
}
