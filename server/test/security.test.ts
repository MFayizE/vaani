import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import pg from 'pg';
import WebSocket from 'ws';
import type { Server } from 'node:http';
import { buildServer } from '../src/app.js';
import { TranscriptionRepository } from '../src/repository.js';
import { sniffAudio } from '../src/routes/upload.js';
import { basicAuthOk, crossSite, hostAllowed, RateLimiter, type SecurityOptions } from '../src/security.js';
import { ProviderRegistry } from '../src/stt/registry.js';
import type { LiveOptions } from '../src/live.js';
import type { FileInput, FileResult } from '../src/stt/types.js';
import { MockProvider, resetDb, setupDb, startTestServer, TEST_DB_URL } from './helpers.js';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const wav = Buffer.concat([Buffer.from('RIFF'), Buffer.alloc(4), Buffer.from('WAVEfmt '), Buffer.alloc(64)]);

class FileMock extends MockProvider {
  async transcribeFile(_input: FileInput): Promise<FileResult> {
    return { text: 'hello there', segments: [], durationMs: 1000 };
  }
}

let pool: pg.Pool;
const servers: { close: () => Promise<void> }[] = [];

beforeAll(async () => {
  pool = await setupDb();
});
afterEach(async () => {
  await Promise.all(servers.splice(0).map((s) => s.close()));
  await resetDb(pool);
});
afterAll(() => pool.end());

async function serve(security: Partial<SecurityOptions> = {}, live?: Partial<LiveOptions>, providers = [new FileMock()]) {
  const started = await startTestServer(pool, providers, live, undefined, undefined, security);
  servers.push(started);
  return started;
}

/** Opens a WebSocket and resolves with what happened: open, a rejected handshake, or the first message. */
function wsAttempt(url: string, options: WebSocket.ClientOptions = {}): Promise<{ status?: number; ws?: WebSocket; messages: { type: string; [k: string]: unknown }[] }> {
  return new Promise((resolve) => {
    const ws = new WebSocket(url, options);
    const messages: { type: string; [k: string]: unknown }[] = [];
    ws.on('message', (d) => messages.push(JSON.parse(d.toString())));
    ws.once('open', () => resolve({ ws, messages }));
    ws.once('unexpected-response', (_req, res) => resolve({ status: res.statusCode, messages }));
    ws.once('error', () => resolve({ status: -1, messages }));
  });
}

describe('guard helpers', () => {
  it('matches hosts with ports, IPv6 and subdomain patterns', () => {
    expect(hostAllowed('localhost:8080', ['localhost'])).toBe(true);
    expect(hostAllowed('[::1]:8080', ['[::1]'])).toBe(true);
    expect(hostAllowed('evil.localhost.attacker.com', ['localhost'])).toBe(false);
    expect(hostAllowed('app.example.com', ['.example.com'])).toBe(true);
    expect(hostAllowed('example.com', ['.example.com'])).toBe(true);
    expect(hostAllowed('example.com.evil.net', ['.example.com'])).toBe(false);
    expect(hostAllowed(undefined, ['localhost'])).toBe(false);
    expect(hostAllowed('anything', ['*'])).toBe(true);
  });

  it('tells same-site from cross-site requests', () => {
    expect(crossSite({ host: 'localhost:8080', origin: 'http://localhost:8080' }, [])).toBe(false);
    expect(crossSite({ host: 'localhost:8080', origin: 'https://evil.example' }, [])).toBe(true);
    expect(crossSite({ host: 'localhost:8080', origin: 'https://app.example' }, ['https://app.example'])).toBe(false);
    expect(crossSite({ host: 'localhost:8080', origin: 'null' }, [])).toBe(true);
    expect(crossSite({ host: 'localhost:8080', 'sec-fetch-site': 'cross-site' }, [])).toBe(true);
    expect(crossSite({ host: 'localhost:8080' }, [])).toBe(false); // curl, scripts
  });

  it('checks Basic credentials exactly', () => {
    const header = (s: string) => `Basic ${Buffer.from(s).toString('base64')}`;
    expect(basicAuthOk(header('me:secret'), 'me:secret')).toBe(true);
    expect(basicAuthOk(header('me:secreT'), 'me:secret')).toBe(false);
    expect(basicAuthOk(header('me:secret2'), 'me:secret')).toBe(false);
    expect(basicAuthOk(header('me:secre'), 'me:secret')).toBe(false);
    expect(basicAuthOk(undefined, 'me:secret')).toBe(false);
    expect(basicAuthOk('Bearer x', 'me:secret')).toBe(false);
    expect(basicAuthOk(undefined, '')).toBe(true);
  });

  it('rate limits per key within a window', () => {
    const limiter = new RateLimiter(2, 1000);
    expect(limiter.take('a', 0)).toBe(0);
    expect(limiter.take('a', 10)).toBe(0);
    expect(limiter.take('a', 20)).toBe(1);
    expect(limiter.take('b', 20)).toBe(0);
    expect(limiter.take('a', 1001)).toBe(0);
  });

  it('recognizes audio by content, not by name', () => {
    const tagged = (s: string, pad = 16) => Buffer.concat([Buffer.from(s, 'latin1'), Buffer.alloc(pad)]);
    expect(sniffAudio(wav)).toBe('wav');
    expect(sniffAudio(tagged('ID3\x04'))).toBe('mp3');
    expect(sniffAudio(Buffer.from([0xff, 0xfb, 0x90, 0x00, ...Buffer.alloc(12)]))).toBe('mp3');
    expect(sniffAudio(Buffer.from([0xff, 0xf1, 0x50, 0x80, ...Buffer.alloc(12)]))).toBe('aac');
    expect(sniffAudio(tagged('fLaC'))).toBe('flac');
    expect(sniffAudio(tagged('OggS'))).toBe('ogg');
    expect(sniffAudio(tagged('\x00\x00\x00\x20ftypM4A '))).toBe('mp4');
    expect(sniffAudio(Buffer.from([0x1a, 0x45, 0xdf, 0xa3, ...Buffer.alloc(12)]))).toBe('webm');
    expect(sniffAudio(tagged('FORM\x00\x00\x00\x00AIFF'))).toBe('aiff');
    expect(sniffAudio(tagged('%PDF-1.7'))).toBeNull();
    expect(sniffAudio(tagged('MZ\x90\x00'))).toBeNull();
    expect(sniffAudio(tagged('<html><script>'))).toBeNull();
    expect(sniffAudio(Buffer.from('RIFF'))).toBeNull();
  });
});

describe('HTTP protections', () => {
  it('sends security headers and a strict CSP, and never caches the API', async () => {
    const { server } = await serve();
    const res = await request(server).get('/api/config');
    expect(res.headers['content-security-policy']).toContain("default-src 'self'");
    expect(res.headers['content-security-policy']).toContain("frame-ancestors 'none'");
    expect(res.headers['content-security-policy']).toMatch(/connect-src 'self' ws:\/\/127\.0\.0\.1:\d+/);
    expect(res.headers['content-security-policy']).not.toContain("script-src 'self' 'unsafe-inline'");
    expect(res.headers['x-content-type-options']).toBe('nosniff');
    expect(res.headers['x-frame-options']).toBe('DENY');
    expect(res.headers['referrer-policy']).toBe('no-referrer');
    expect(res.headers['permissions-policy']).toContain('microphone=(self)');
    expect(res.headers['cache-control']).toBe('no-store');
    expect(res.headers['x-powered-by']).toBeUndefined();
    expect(res.headers['strict-transport-security']).toBeUndefined();
  });

  it('adds HSTS and a wss: CSP behind a trusted HTTPS proxy', async () => {
    const { server } = await serve({ trustProxy: true });
    const res = await request(server).get('/api/config').set('X-Forwarded-Proto', 'https');
    expect(res.headers['strict-transport-security']).toContain('max-age=');
    expect(res.headers['content-security-policy']).toMatch(/connect-src 'self' wss:\/\//);
  });

  it('rejects unknown Host headers (DNS rebinding) unless allowed', async () => {
    const { server } = await serve();
    const res = await request(server).get('/api/transcriptions').set('Host', 'attacker.example');
    expect(res.status).toBe(421);
    expect(res.text).toContain('ALLOWED_HOSTS');
    const allowed = await serve({ allowedHosts: ['vaani.example.com'] });
    expect((await request(allowed.server).get('/api/config').set('Host', 'vaani.example.com')).status).toBe(200);
  });

  it('blocks cross-site writes (CSRF) but not same-site, scripted or allowed-origin ones', async () => {
    const { server } = await serve({ allowedOrigins: ['https://app.example'] });
    const post = () => request(server).post('/api/transcriptions').send({ text: 'x' });
    expect((await post().set('Origin', 'https://evil.example')).status).toBe(403);
    expect((await post().set('Sec-Fetch-Site', 'cross-site')).status).toBe(403);
    expect((await post().set('Origin', 'null')).status).toBe(403);
    const upload = await request(server).post('/api/transcriptions/upload').set('Origin', 'https://evil.example').attach('file', wav, 'a.wav');
    expect(upload.status).toBe(403);
    const sameHost = (await request(server).get('/api/health')).request.url.replace(/\/api\/health$/, '');
    expect((await post().set('Origin', sameHost)).status).toBe(201);
    expect((await post()).status).toBe(201);
    expect((await post().set('Origin', 'https://app.example')).status).toBe(201);
    expect((await request(server).get('/api/transcriptions').set('Origin', 'https://evil.example')).status).toBe(200);
  });

  it('requires Basic sign-in when configured, except for the health check', async () => {
    const { server } = await serve({ basicAuth: 'me:s3cret' });
    const denied = await request(server).get('/api/transcriptions');
    expect(denied.status).toBe(401);
    expect(denied.headers['www-authenticate']).toContain('Basic');
    expect((await request(server).get('/').auth('me', 'wrong')).status).toBe(401);
    expect((await request(server).get('/api/transcriptions').auth('me', 's3cret')).status).toBe(200);
    expect((await request(server).get('/api/health')).status).toBe(200);
  });

  it('rate limits uploads, AI requests and writes per IP with Retry-After', async () => {
    const { server } = await serve({ rateLimits: { uploads: 2, ai: 1, writes: 50, liveSessions: 10, concurrentLive: 3 } });
    for (let i = 0; i < 2; i++) expect((await request(server).post('/api/transcriptions/upload').attach('file', wav, 'a.wav')).status).toBe(201);
    const limited = await request(server).post('/api/transcriptions/upload').attach('file', wav, 'a.wav');
    expect(limited.status).toBe(429);
    expect(Number(limited.headers['retry-after'])).toBeGreaterThan(0);
    expect(limited.body.error).toMatch(/Too many uploads/);

    const { id } = (await request(server).post('/api/transcriptions').send({ text: 'x' })).body;
    expect((await request(server).post(`/api/transcriptions/${id}/summary`).send({})).status).toBe(503); // no assistant, but counted
    expect((await request(server).post(`/api/transcriptions/${id}/summary`).send({})).status).toBe(429);

    const writes = await serve({ rateLimits: { uploads: 9, ai: 9, writes: 2, liveSessions: 9, concurrentLive: 3 } });
    expect((await request(writes.server).post('/api/transcriptions').send({ text: 'a' })).status).toBe(201);
    expect((await request(writes.server).post('/api/transcriptions').send({ text: 'b' })).status).toBe(201);
    expect((await request(writes.server).post('/api/transcriptions').send({ text: 'c' })).status).toBe(429);
    expect((await request(writes.server).get('/api/transcriptions')).status).toBe(200); // reads are not limited
  });

  it('refuses uploads whose content is not audio, whatever the name', async () => {
    const { server } = await serve();
    const res = await request(server).post('/api/transcriptions/upload').attach('file', Buffer.from('%PDF-1.7 not audio at all'), 'invoice.wav');
    expect(res.status).toBe(415);
    expect(res.body.error).toContain('does not look like audio');
  });

  it('reports the database in the health check', async () => {
    const { server } = await serve();
    expect((await request(server).get('/api/health')).body).toEqual({ ok: true, database: 'up' });
    const dead = new pg.Pool({ connectionString: TEST_DB_URL.replace(/:\d+\//, ':1/'), connectionTimeoutMillis: 500 });
    const broken = buildServer({ repo: new TranscriptionRepository(dead), registry: new ProviderRegistry([]), security: { rateLimits: false } });
    const res = await request(broken).get('/api/health');
    expect(res.status).toBe(503);
    expect(res.body).toEqual({ ok: false, database: 'unreachable' });
    await dead.end();
  });
});

describe('WebSocket protections', () => {
  it('rejects cross-site and foreign-host handshakes (WebSocket hijacking, DNS rebinding)', async () => {
    const { wsUrl } = await serve();
    expect((await wsAttempt(wsUrl, { origin: 'https://evil.example' })).status).toBe(403);
    expect((await wsAttempt(wsUrl, { headers: { host: 'attacker.example' } })).status).toBe(421);
    const ok = await wsAttempt(wsUrl, { origin: wsUrl.replace(/^ws:/, 'http:').replace(/\/ws\/transcribe$/, '') });
    expect(ok.ws).toBeDefined();
    ok.ws!.close();
  });

  it('requires Basic sign-in on the socket when configured', async () => {
    const { wsUrl } = await serve({ basicAuth: 'me:s3cret' });
    expect((await wsAttempt(wsUrl)).status).toBe(401);
    const ok = await wsAttempt(wsUrl, { headers: { authorization: `Basic ${Buffer.from('me:s3cret').toString('base64')}` } });
    expect(ok.ws).toBeDefined();
    ok.ws!.close();
  });

  it('limits concurrent recordings and new sessions per IP, with a message', async () => {
    const { wsUrl } = await serve({ rateLimits: { uploads: 9, ai: 9, writes: 99, liveSessions: 9, concurrentLive: 1 } });
    const first = await wsAttempt(wsUrl);
    const second = await wsAttempt(wsUrl);
    await sleep(100);
    expect(second.messages[0]?.message).toBe('Too many recordings open at once. Stop another recording first.');
    first.ws!.close();
    await sleep(100);
    const third = await wsAttempt(wsUrl);
    await sleep(50);
    expect(third.messages).toEqual([]);
    third.ws!.close();

    const perMinute = await serve({ rateLimits: { uploads: 9, ai: 9, writes: 99, liveSessions: 1, concurrentLive: 5 } });
    (await wsAttempt(perMinute.wsUrl)).ws!.close();
    const blocked = await wsAttempt(perMinute.wsUrl);
    await sleep(100);
    expect(blocked.messages[0]?.message).toMatch(/Too many recordings. Try again in \d+ s/);
  });

  it('closes sockets that never start, and stops recordings that go silent', async () => {
    const { wsUrl } = await serve({}, { idleMs: 150, audioGapMs: 200 }, [new MockProvider(['kept text'])]);
    const idle = await wsAttempt(wsUrl);
    const closed = new Promise<number>((r) => idle.ws!.once('close', (code) => r(code)));
    expect(await closed).toBe(1008);
    expect(idle.messages[0]?.message).toBe('No recording was started, so the connection was closed.');

    const quiet = await wsAttempt(wsUrl);
    quiet.ws!.send(JSON.stringify({ type: 'start' }));
    quiet.ws!.send(Buffer.alloc(3200));
    await sleep(600);
    expect(quiet.messages.map((m) => m.type)).toEqual(expect.arrayContaining(['ready', 'notice', 'saved']));
    expect(quiet.messages.find((m) => m.type === 'notice')?.message).toContain('No audio arrived');
    quiet.ws!.close();
  });

  it('rejects oversized control messages and oversized frames', async () => {
    const { wsUrl } = await serve();
    const a = await wsAttempt(wsUrl);
    a.ws!.send(JSON.stringify({ type: 'start', padding: 'x'.repeat(5000) }));
    await sleep(100);
    expect(a.messages[0]?.message).toBe('Control message too large');
    const closed = new Promise<number>((r) => a.ws!.once('close', (code) => r(code)));
    a.ws!.send(Buffer.alloc(1024 * 1024 + 1));
    expect(await closed).toBe(1009); // "message too big"
  });
});
