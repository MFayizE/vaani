import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import type pg from 'pg';
import type { Server } from 'node:http';
import { audioMimeType, titleFromFileName } from '../src/routes/upload.js';
import type { FileInput, FileResult, SttProvider } from '../src/stt/types.js';
import { MockProvider, resetDb, setupDb, startTestServer } from './helpers.js';

/** File-capable fake engine; records what it was asked to do. */
class FileProvider extends MockProvider {
  calls: FileInput[] = [];
  constructor(
    readonly name: string,
    private readonly result: FileResult | Error = {
      text: 'First sentence. Second sentence.',
      segments: [
        { startMs: 0, endMs: 1500, text: 'First sentence.' },
        { startMs: 1500, endMs: 3200, text: 'Second sentence.', speaker: 'spk_2' },
      ],
      durationMs: 3200,
    },
  ) {
    super();
  }
  async transcribeFile(input: FileInput): Promise<FileResult> {
    this.calls.push(input);
    if (this.result instanceof Error) throw this.result;
    return this.result;
  }
}

const audio = Buffer.from('RIFF....WAVEfmt fake audio bytes');

let pool: pg.Pool;
let server: Server;
let close: (() => Promise<void>) | null = null;

beforeAll(async () => {
  pool = await setupDb();
});
afterAll(() => pool.end());
beforeEach(() => resetDb(pool));
afterEach(async () => {
  await close?.();
  close = null;
});

async function serve(providers: SttProvider[], maxUploadMb?: number) {
  const started = await startTestServer(pool, providers, undefined, maxUploadMb);
  server = started.server;
  close = started.close;
}

const post = () => request(server).post('/api/transcriptions/upload');

describe('POST /api/transcriptions/upload', () => {
  it('transcribes a file and saves it with segments, a title from the file name and the language', async () => {
    const engine = new FileProvider('gemini');
    await serve([engine]);
    const res = await post().field('provider', 'gemini').field('languageCodes', 'sd-IN').field('speakers', 'true').attach('file', audio, 'Vendor call_Dec.m4a');
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({ title: 'Vendor call Dec', text: 'First sentence. Second sentence.', provider: 'gemini', language: 'sd-IN', durationMs: 3200 });
    // Registry code mapped to the engine's own code; m4a sent with a proper audio MIME type.
    expect(engine.calls[0]).toMatchObject({ mimeType: 'audio/m4a', fileName: 'Vendor call_Dec.m4a', languageCodes: ['sd-Arab-IN'], speakers: true });
    const detail = await request(server).get(`/api/transcriptions/${res.body.id}`);
    expect(detail.body.segments).toEqual([
      { startMs: 0, endMs: 1500, text: 'First sentence.', speaker: null },
      { startMs: 1500, endMs: 3200, text: 'Second sentence.', speaker: 'spk_2' },
    ]);
  });

  it('keeps non-Latin file names and falls back to the text for generic ones', async () => {
    await serve([new FileProvider('gemini')]);
    expect((await post().attach('file', audio, 'मीटिंग नोट्स.mp3')).body.title).toBe('मीटिंग नोट्स');
    expect((await post().attach('file', audio, 'Recording 12.wav')).body.title).toBe('First sentence. Second sentence.');
  });

  it('requires a file and an audio type', async () => {
    await serve([new FileProvider('gemini')]);
    expect((await post().field('provider', 'gemini')).status).toBe(400);
    const res = await post().attach('file', Buffer.from('hello'), 'notes.txt');
    expect(res.status).toBe(415);
    expect(res.body.error).toContain('.mp3');
  });

  it('rejects files over the limit with 413', async () => {
    await serve([new FileProvider('gemini')], 1);
    const res = await post().attach('file', Buffer.alloc(1024 * 1024 + 10), 'big.wav');
    expect(res.status).toBe(413);
    expect(res.body.error).toBe('File too large (limit 1 MB)');
  });

  it('rejects live-only engines and unsupported languages', async () => {
    await serve([new MockProvider(), new FileProvider('gemini')]);
    expect((await post().field('provider', 'mock').attach('file', audio, 'a.wav')).body.error).toBe(
      'mock supports live recording only. Pick another engine for files.',
    );
    expect((await post().field('provider', 'gemini').field('languageCodes', 'ta-IN').attach('file', audio, 'a.wav')).body.error).toBe(
      'Gemini Live does not support Tamil. Pick another engine or language.',
    );
  });

  it('reports engine failures as 502 and empty results as 422, saving nothing', async () => {
    await serve([new FileProvider('broken', new Error('quota exceeded')), new FileProvider('silent', { text: '  ', segments: [], durationMs: 1000 })]);
    const failed = await post().field('provider', 'broken').attach('file', audio, 'a.wav');
    expect(failed.status).toBe(502);
    expect(failed.body.error).toBe('quota exceeded');
    expect((await post().field('provider', 'silent').attach('file', audio, 'a.wav')).status).toBe(422);
    expect((await pool.query('SELECT count(*)::int AS n FROM transcriptions')).rows[0].n).toBe(0);
  });

  it('advertises upload limits and which engines take files in /api/config', async () => {
    await serve([new FileProvider('gemini')], 7);
    const cfg = await request(server).get('/api/config');
    expect(cfg.body.upload).toMatchObject({ maxMb: 7 });
    expect(cfg.body.upload.extensions).toContain('.m4a');
    expect(cfg.body.engines.gemini).toMatchObject({ files: true, speakers: true });
  });
});

describe('upload helpers', () => {
  it('maps file names to audio MIME types', () => {
    expect(audioMimeType('a.M4A', 'video/mp4')).toBe('audio/m4a');
    expect(audioMimeType('a.mp3', 'application/octet-stream')).toBe('audio/mp3');
    expect(audioMimeType('voice', 'audio/x-custom')).toBe('audio/x-custom');
    expect(audioMimeType('slides.pdf', 'application/pdf')).toBeNull();
  });

  it('derives titles from file names', () => {
    expect(titleFromFileName('Q3_review  final.wav')).toBe('Q3 review final');
    expect(titleFromFileName('audio-001.mp3')).toBe('');
    expect(titleFromFileName('New Recording 3.m4a')).toBe('');
  });
});
