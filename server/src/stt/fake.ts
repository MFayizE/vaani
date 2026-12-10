import type { Assistant, SummaryResult } from '../ai.js';
import { splitSegment, wavDurationMs } from '../segments.js';
import type { FileInput, FileResult, SttHandlers, SttProvider, SttSession } from './types.js';

/**
 * Deterministic engines for end-to-end tests and keyless demos (FAKE_ENGINES=true).
 * Nothing here listens to the audio: it emits a scripted transcript at the pace audio arrives,
 * so the real browser pipeline (mic, AudioWorklet, WebSocket, storage, export) can be tested end to end.
 */
export const FAKE_SCRIPT = [
  'Good morning team.',
  'Aaj ka agenda simple hai.',
  'First, we review the Q3 vendor contracts.',
  'Sabko slides kal tak bhejni hain.',
];

const BYTES_PER_SECOND = 32_000;

export class FakeProvider implements SttProvider {
  readonly name = 'fake';

  async start(_options: unknown, handlers: SttHandlers): Promise<SttSession> {
    let bytes = 0;
    let next = 0; // index of the sentence being "spoken"
    let closed = false;
    const finalize = () => {
      if (next >= FAKE_SCRIPT.length) return;
      handlers.onFinal(FAKE_SCRIPT[next]);
      next += 1;
    };
    return {
      sendAudio(pcm) {
        if (closed) return;
        const before = bytes;
        bytes += pcm.length;
        // A partial every half second of audio, a final every 1.5 s.
        if (Math.floor(bytes / (BYTES_PER_SECOND / 2)) > Math.floor(before / (BYTES_PER_SECOND / 2)) && next < FAKE_SCRIPT.length) {
          const words = FAKE_SCRIPT[next].split(' ');
          const shown = Math.min(words.length, 1 + (Math.floor(bytes / (BYTES_PER_SECOND / 2)) % 3));
          handlers.onPartial(words.slice(0, shown).join(' '));
        }
        if (Math.floor(bytes / (BYTES_PER_SECOND * 1.5)) > Math.floor(before / (BYTES_PER_SECOND * 1.5))) finalize();
      },
      async finish() {
        // The utterance in progress is finalized when the speaker stops.
        if (bytes > 0 && next < FAKE_SCRIPT.length && next === 0) finalize();
      },
      close() {
        closed = true;
      },
    };
  }

  async transcribeFile(input: FileInput): Promise<FileResult> {
    const durationMs = wavDurationMs(input.data) ?? input.durationHintMs ?? 6000;
    const text = FAKE_SCRIPT.join(' ');
    return { text, segments: splitSegment({ startMs: 0, endMs: durationMs, text }), durationMs };
  }
}

export class FakeAssistant implements Assistant {
  readonly model = 'fake-assistant';

  async summarize(_text: string, _languageName: string): Promise<SummaryResult> {
    return {
      title: 'Team agenda',
      summary: 'The team goes over the agenda: a review of the Q3 vendor contracts, and everyone sends their slides by tomorrow.',
      actionItems: ['Review the Q3 vendor contracts', 'Send slides by tomorrow'],
    };
  }

  async translate(texts: string[], languageName: string): Promise<string[]> {
    return texts.map((t) => `[${languageName}] ${t}`);
  }
}
