import { afterEach, describe, expect, it, vi } from 'vitest';
import { GEMINI_AUTO_CODES, GeminiLiveProvider } from '../src/stt/gemini.js';
import type { FileInput } from '../src/stt/types.js';

const input: FileInput = { data: Buffer.from('audio'), mimeType: 'audio/wav', fileName: 'a.wav', languageCodes: [], speakers: false, durationHintMs: 6000 };

/** Builds an Interactions API body with word timings for each space-separated token. */
function timedBody(text: string, times: [number, number][]) {
  const bytes = Buffer.from(text, 'utf8');
  let cursor = 0;
  const annotations = text.split(' ').map((token, i) => {
    const start = bytes.indexOf(Buffer.from(token, 'utf8'), cursor);
    cursor = start + Buffer.byteLength(token, 'utf8');
    return { type: 'word_info', start_index: start, end_index: cursor, start_offset: `${times[i][0] / 1000}s`, end_offset: `${times[i][1] / 1000}s` };
  });
  return { steps: [{ content: [{ text, annotations }] }] };
}

const plainBody = (text: string) => ({ steps: [{ content: [{ text }] }] });
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

/** Routes the two parallel requests by whether they ask for timestamps. */
function stubGemini(plain: Response, timed: Response) {
  vi.stubGlobal(
    'fetch',
    vi.fn(async (_url: string, init: RequestInit) => {
      const mode = JSON.parse(String(init.body)).generation_config.transcription_config.mode;
      return mode.timestamp_granularities ? timed.clone() : plain.clone();
    }),
  );
}

afterEach(() => vi.unstubAllGlobals());

describe('GeminiLiveProvider.transcribeFile', () => {
  const provider = new GeminiLiveProvider('test-key', 'live-model');

  it('uses word timings when the timed transcript is complete', async () => {
    const text = 'Hello team. See you.';
    stubGemini(json(200, plainBody(text)), json(200, timedBody(text, [[0, 300], [300, 700], [1500, 1800], [1800, 2100]])));
    const r = await provider.transcribeFile(input);
    expect(r.text).toBe(text);
    expect(r.segments.map((s) => [s.startMs, s.endMs, s.text])).toEqual([
      [0, 700, 'Hello team.'],
      [1500, 2100, 'See you.'],
    ]);
  });

  it('keeps the full plain text when the timed transcript is truncated', async () => {
    stubGemini(json(200, plainBody('One sentence. Two sentence. Three sentence.')), json(200, timedBody('One sentence.', [[0, 400], [400, 900]])));
    const r = await provider.transcribeFile(input);
    expect(r.text).toBe('One sentence. Two sentence. Three sentence.');
    expect(r.segments).toHaveLength(3);
    expect(r.segments.at(-1)!.endMs).toBe(6000);
  });

  it('falls back to the timed result when the plain request is rate limited', async () => {
    const text = 'Only timed.';
    stubGemini(json(429, { error: { message: 'Rate limit' } }), json(200, timedBody(text, [[0, 300], [300, 800]])));
    const r = await provider.transcribeFile(input);
    expect(r.text).toBe(text);
    expect(r.segments).toEqual([{ startMs: 0, endMs: 800, text, speaker: null }]);
  });

  it('explains rate limiting in plain words when both requests fail', async () => {
    stubGemini(json(429, {}), json(429, {}));
    await expect(provider.transcribeFile(input)).rejects.toThrow('Gemini is rate limiting requests');
  });

  it('passes language codes and speaker labelling to the API', async () => {
    const spy = vi.fn(async () => json(200, plainBody('x')));
    vi.stubGlobal('fetch', spy);
    await provider.transcribeFile({ ...input, languageCodes: ['hi-IN'], speakers: true });
    const bodies = spy.mock.calls.map((c) => JSON.parse(String((c as unknown as [string, RequestInit])[1].body)));
    expect(bodies.map((b) => b.generation_config.transcription_config.language_codes)).toEqual([['hi-IN'], ['hi-IN']]);
    expect(bodies.find((b) => b.generation_config.transcription_config.mode.timestamp_granularities).generation_config.transcription_config.mode.diarization_mode).toBe('speaker');
    expect(bodies[0].input[0].content[0]).toMatchObject({ type: 'audio', mime_type: 'audio/wav', data: Buffer.from('audio').toString('base64') });
  });

  it('sends every supported language for auto-detect, so mixed recordings are not cut short', async () => {
    const spy = vi.fn(async () => json(200, plainBody('x')));
    vi.stubGlobal('fetch', spy);
    await provider.transcribeFile({ ...input, languageCodes: [] });
    const codes = JSON.parse(String((spy.mock.calls[0] as unknown as [string, RequestInit])[1].body)).generation_config.transcription_config.language_codes;
    expect(codes).toEqual(GEMINI_AUTO_CODES);
    expect(codes).toEqual(expect.arrayContaining(['en-IN', 'hi-IN', 'bn-IN', 'te-IN']));
  });
});
