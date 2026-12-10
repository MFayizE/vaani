import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import type pg from 'pg';
import type { Server } from 'node:http';
import { GeminiAssistant, type Assistant, type SummaryResult } from '../src/ai.js';
import { TranscriptionRepository } from '../src/repository.js';
import { resetDb, setupDb, startTestServer } from './helpers.js';

/** Deterministic stand-in for Gemini: records calls, "translates" by tagging with the language. */
class FakeAssistant implements Assistant {
  readonly model = 'fake-model';
  summaries: { text: string; language: string }[] = [];
  translations: { texts: string[]; language: string }[] = [];
  fail: Error | null = null;
  async summarize(text: string, language: string): Promise<SummaryResult> {
    if (this.fail) throw this.fail;
    this.summaries.push({ text, language });
    return { title: 'Q3 vendor review', summary: 'The team plans the Q3 vendor review.', actionItems: ['Send slides', ' '] };
  }
  async translate(texts: string[], language: string): Promise<string[]> {
    if (this.fail) throw this.fail;
    this.translations.push({ texts, language });
    return texts.map((t) => `[${language}] ${t}`);
  }
}

let pool: pg.Pool;
let server: Server;
let close: (() => Promise<void>) | null = null;
let assistant: FakeAssistant;

beforeAll(async () => {
  pool = await setupDb();
});
afterAll(() => pool.end());
beforeEach(async () => {
  await resetDb(pool);
  assistant = new FakeAssistant();
  const started = await startTestServer(pool, [], undefined, undefined, assistant);
  server = started.server;
  close = started.close;
});
afterEach(async () => {
  await close?.();
});

const seed = (title?: string) =>
  new TranscriptionRepository(pool).create({
    title,
    text: 'Good morning team. Aaj ka agenda simple hai.',
    provider: 'gemini',
    durationMs: 4000,
    segments: [
      { startMs: 0, endMs: 1500, text: 'Good morning team.' },
      { startMs: 1500, endMs: 4000, text: 'Aaj ka agenda simple hai.' },
    ],
  });

describe('summary', () => {
  it('stores summary and action items and replaces an automatic title', async () => {
    const { id } = await seed();
    const res = await request(server).post(`/api/transcriptions/${id}/summary`).send({});
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({
      title: 'Q3 vendor review',
      summary: 'The team plans the Q3 vendor review.',
      actionItems: ['Send slides'],
      summaryLanguage: 'en-IN',
    });
    expect(assistant.summaries[0]).toEqual({ text: 'Good morning team. Aaj ka agenda simple hai.', language: 'English (India)' });
  });

  it('keeps a title the person chose, and writes in the requested language', async () => {
    const { id } = await seed('My own title');
    const res = await request(server).post(`/api/transcriptions/${id}/summary`).send({ language: 'hi-IN' });
    expect(res.body.title).toBe('My own title');
    expect(assistant.summaries[0].language).toBe('Hindi');
  });

  it('lets AI retitle again after the title is cleared', async () => {
    const { id } = await seed('My own title');
    await request(server).patch(`/api/transcriptions/${id}`).send({ title: '' });
    expect((await request(server).post(`/api/transcriptions/${id}/summary`).send({})).body.title).toBe('Q3 vendor review');
  });

  it('validates input and reports failures', async () => {
    const { id } = await seed();
    expect((await request(server).post(`/api/transcriptions/${id}/summary`).send({ language: 'xx' })).status).toBe(400);
    expect((await request(server).post('/api/transcriptions/999/summary').send({})).status).toBe(404);
    assistant.fail = new Error('Gemini is rate limiting requests. Wait a minute and try again.');
    const failed = await request(server).post(`/api/transcriptions/${id}/summary`).send({});
    expect(failed.status).toBe(502);
    expect(failed.body.error).toContain('rate limiting');
  });
});

describe('translations', () => {
  it('translates segment by segment and exports translated subtitles with the original timings', async () => {
    const { id } = await seed();
    const res = await request(server).post(`/api/transcriptions/${id}/translations`).send({ language: 'ta-IN' });
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({
      language: 'ta-IN',
      text: '[Tamil] Good morning team. [Tamil] Aaj ka agenda simple hai.',
      segments: ['[Tamil] Good morning team.', '[Tamil] Aaj ka agenda simple hai.'],
    });
    const srt = await request(server).get(`/api/transcriptions/${id}/export?format=srt&lang=ta-IN`);
    expect(srt.text).toContain('00:00:01,500 --> 00:00:04,000\n[Tamil] Aaj ka agenda simple hai.');
    expect(srt.headers['content-disposition']).toContain('-ta-IN.srt"');
    const detail = await request(server).get(`/api/transcriptions/${id}`);
    expect(detail.body.translations.map((t: { language: string }) => t.language)).toEqual(['ta-IN']);
  });

  it('translates the whole text when there are no segments', async () => {
    const created = await new TranscriptionRepository(pool).create({ text: 'Typed note.' });
    const res = await request(server).post(`/api/transcriptions/${created.id}/translations`).send({ language: 'hi-IN' });
    expect(res.body).toMatchObject({ text: '[Hindi] Typed note.', segments: [] });
    expect(assistant.translations[0].texts).toEqual(['Typed note.']);
  });

  it('replaces an existing translation, deletes it, and 404s a missing one in export', async () => {
    const { id } = await seed();
    await request(server).post(`/api/transcriptions/${id}/translations`).send({ language: 'ta-IN' });
    await request(server).post(`/api/transcriptions/${id}/translations`).send({ language: 'ta-IN' });
    expect((await request(server).get(`/api/transcriptions/${id}`)).body.translations).toHaveLength(1);
    expect((await request(server).delete(`/api/transcriptions/${id}/translations/ta-IN`)).status).toBe(204);
    expect((await request(server).delete(`/api/transcriptions/${id}/translations/ta-IN`)).status).toBe(404);
    expect((await request(server).get(`/api/transcriptions/${id}/export?format=txt&lang=ta-IN`)).status).toBe(404);
  });

  it('requires a known language', async () => {
    const { id } = await seed();
    expect((await request(server).post(`/api/transcriptions/${id}/translations`).send({})).status).toBe(400);
    expect((await request(server).post(`/api/transcriptions/${id}/translations`).send({ language: 'fr-FR' })).status).toBe(400);
  });
});

describe('derived data', () => {
  it('includes the summary in Markdown exports', async () => {
    const { id } = await seed();
    await request(server).post(`/api/transcriptions/${id}/summary`).send({});
    const md = await request(server).get(`/api/transcriptions/${id}/export?format=md`);
    expect(md.text).toContain('## Summary\n\nThe team plans the Q3 vendor review.');
    expect(md.text).toContain('- [ ] Send slides');
  });

  it('clears summary and translations when the text is edited', async () => {
    const { id } = await seed();
    await request(server).post(`/api/transcriptions/${id}/summary`).send({});
    await request(server).post(`/api/transcriptions/${id}/translations`).send({ language: 'ta-IN' });
    const edited = await request(server).patch(`/api/transcriptions/${id}`).send({ text: 'Rewritten.' });
    expect(edited.body).toMatchObject({ text: 'Rewritten.', summary: null, actionItems: null });
    const detail = await request(server).get(`/api/transcriptions/${id}`);
    expect(detail.body.translations).toEqual([]);
    expect(detail.body.segments).toEqual([]);
  });

  it('advertises AI availability in /api/config', async () => {
    expect((await request(server).get('/api/config')).body.ai).toEqual({ enabled: true, model: 'fake-model' });
  });
});

describe('without an assistant', () => {
  it('answers 503 with what to configure', async () => {
    const started = await startTestServer(pool);
    const { id } = await seed();
    const res = await request(started.server).post(`/api/transcriptions/${id}/summary`).send({});
    expect(res.status).toBe(503);
    expect(res.body.error).toContain('GEMINI_API_KEY');
    expect((await request(started.server).get('/api/config')).body.ai).toEqual({ enabled: false, model: null });
    await started.close();
  });
});

describe('GeminiAssistant', () => {
  it('rejects a translation that does not line up with the input', async () => {
    const real = new GeminiAssistant('test-key');
    (real as unknown as { generate: () => Promise<unknown> }).generate = async () => ['only one'];
    await expect(real.translate(['a', 'b'], 'Tamil')).rejects.toThrow('misaligned');
  });

  it('batches long translations and keeps the order', async () => {
    const real = new GeminiAssistant('test-key');
    const batches: number[] = [];
    (real as unknown as { generate: (i: string, c: string) => Promise<unknown> }).generate = async (_i, content) => {
      const items = JSON.parse(content) as string[];
      batches.push(items.length);
      return items.map((s) => s.toUpperCase());
    };
    const input = Array.from({ length: 130 }, (_, i) => `s${i}`);
    const out = await real.translate(input, 'Tamil');
    expect(batches).toEqual([60, 60, 10]);
    expect(out[0]).toBe('S0');
    expect(out[129]).toBe('S129');
  });
});
