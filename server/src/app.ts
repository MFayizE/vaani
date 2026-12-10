import express, { type NextFunction, type Request, type Response } from 'express';
import { createServer, type Server } from 'node:http';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { WebSocketServer } from 'ws';
import { ZodError } from 'zod';
import type { Assistant } from './ai.js';
import { ENGINE_CAPS, LANGUAGES, engineLabel, isEngineId } from './languages.js';
import { handleLiveConnection, type LiveOptions } from './live.js';
import type { TranscriptionRepository } from './repository.js';
import { aiRouter } from './routes/ai.js';
import { transcriptionsRouter } from './routes/transcriptions.js';
import { ACCEPTED_EXTENSIONS, uploadRouter } from './routes/upload.js';
import {
  DEFAULT_RATE_LIMITS,
  LOCAL_HOSTS,
  RateLimiter,
  basicAuthOk,
  clientIp,
  crossSite,
  hostAllowed,
  limit,
  requestGuard,
  securityHeaders,
  type SecurityOptions,
} from './security.js';
import type { ProviderRegistry } from './stt/registry.js';

const openApiPath = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../openapi.json');

export interface AppDeps {
  repo: TranscriptionRepository;
  registry: ProviderRegistry;
  webDist?: string;
  maxUploadMb?: number;
  assistant?: Assistant;
  live?: Partial<LiveOptions>;
  security?: Partial<SecurityOptions>;
}

export function buildServer({ repo, registry, webDist, live, maxUploadMb = 25, assistant, security }: AppDeps): Server {
  const sec: SecurityOptions = {
    allowedHosts: LOCAL_HOSTS,
    allowedOrigins: [],
    basicAuth: '',
    trustProxy: false,
    rateLimits: DEFAULT_RATE_LIMITS,
    ...security,
  };
  const limits = sec.rateLimits;
  const limiters = {
    uploads: limits ? new RateLimiter(limits.uploads) : null,
    ai: limits ? new RateLimiter(limits.ai) : null,
    writes: limits ? new RateLimiter(limits.writes) : null,
    live: limits ? new RateLimiter(limits.liveSessions) : null,
  };

  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', sec.trustProxy);
  app.use(securityHeaders(sec.trustProxy));
  app.use(requestGuard(sec));
  app.use('/api', (req, res, next) => {
    // Transcripts are private data: never let a browser or proxy cache API responses.
    res.setHeader('Cache-Control', 'no-store');
    if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method)) return limit(limiters.writes, sec.trustProxy, 'changes')(req, res, next);
    next();
  });
  app.use(express.json({ limit: '256kb' }));

  // Liveness plus a database check, so orchestrators can tell a broken instance from a healthy one.
  app.get('/api/health', async (_req, res) => {
    const database = await repo.ping(2000);
    res.status(database ? 200 : 503).json({ ok: database, database: database ? 'up' : 'unreachable' });
  });

  app.get('/api/config', (_req, res) => {
    const providers = registry.names();
    res.json({
      providers,
      defaultProvider: registry.defaultName(),
      engines: Object.fromEntries([
        ...providers
          .filter(isEngineId)
          .map((p) => [p, { label: engineLabel(p), ...ENGINE_CAPS[p], files: !!registry.get(p)?.transcribeFile, speakers: p === 'gemini' }]),
        // Test/demo engine (FAKE_ENGINES=true): accepts every language.
        ...(providers.includes('fake') ? [['fake', { label: 'Demo engine', autoDetect: true, multiLanguage: true, files: true, speakers: false }]] : []),
      ]),
      upload: { maxMb: maxUploadMb, extensions: ACCEPTED_EXTENSIONS },
      ai: { enabled: !!assistant, model: assistant?.model ?? null },
      languages: LANGUAGES.map(({ code, name, native, engines }) => ({
        code,
        name,
        native,
        engines: [...Object.keys(engines).filter((e) => providers.includes(e)), ...(providers.includes('fake') ? ['fake'] : [])],
      })),
    });
  });

  // Machine-readable API description (OpenAPI 3.1).
  app.get('/api/openapi.json', (_req, res) => {
    res.sendFile(openApiPath);
  });

  app.post('/api/transcriptions/upload', limit(limiters.uploads, sec.trustProxy, 'uploads'));
  app.post(['/api/transcriptions/:id/summary', '/api/transcriptions/:id/translations'], limit(limiters.ai, sec.trustProxy, 'AI requests'));
  app.use('/api/transcriptions', uploadRouter(repo, registry, maxUploadMb));
  app.use('/api/transcriptions', aiRouter(repo, assistant));
  app.use('/api/transcriptions', transcriptionsRouter(repo));

  app.use('/api', (_req, res) => {
    res.status(404).json({ error: 'Not found' });
  });

  // Serve the built React app from the same origin, so one free web service hosts everything.
  if (webDist && existsSync(webDist)) {
    app.use(express.static(webDist));
    app.get('/{*splat}', (_req, res) => res.sendFile(path.join(webDist, 'index.html')));
  }

  app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    if (err instanceof ZodError) {
      res.status(400).json({ error: 'Validation failed', issues: err.issues.map((i) => ({ path: i.path.join('.'), message: i.message })) });
      return;
    }
    if (err instanceof SyntaxError && 'body' in err) {
      res.status(400).json({ error: 'Malformed JSON body' });
      return;
    }
    // body-parser errors carry a 4xx status (413 too large, 415 bad charset, ...).
    const status = (err as { status?: number })?.status;
    if (typeof status === 'number' && status >= 400 && status < 500) {
      res.status(status).json({ error: status === 413 ? 'Request body too large (limit 256 KB)' : 'Bad request' });
      return;
    }
    console.error(err);
    res.status(500).json({ error: 'Internal server error' });
  });

  const server = createServer(app);
  const wss = new WebSocketServer({
    server,
    path: '/ws/transcribe',
    maxPayload: 1024 * 1024,
    // The same checks as HTTP, applied before the handshake completes: a hostile page in the user's browser
    // must not be able to open the live socket (cross-site WebSocket hijacking).
    verifyClient: ({ req }, done) => {
      if (!hostAllowed(req.headers.host, sec.allowedHosts)) return done(false, 421, 'Host not allowed');
      if (crossSite(req.headers, sec.allowedOrigins)) return done(false, 403, 'Cross-site WebSocket not allowed');
      if (sec.basicAuth && !basicAuthOk(req.headers.authorization, sec.basicAuth)) {
        return done(false, 401, 'Sign in required', { 'WWW-Authenticate': 'Basic realm="Vaani", charset="UTF-8"' });
      }
      done(true);
    },
  });

  // Live sessions per IP: started per minute, and open at the same time. Over the limit, the socket is accepted
  // just long enough to say why, so the page can show a useful message.
  const openPerIp = new Map<string, number>();
  wss.on('connection', (ws, req) => {
    // Protocol errors (oversized or malformed frames) must not crash the process: ws emits them on the socket,
    // and an 'error' event without a listener throws. The library closes the socket itself.
    ws.on('error', (err) => console.warn(`WebSocket error from ${clientIp(req, sec.trustProxy)}: ${err.message}`));
    const ip = clientIp(req, sec.trustProxy);
    const tooMany = limits && (openPerIp.get(ip) ?? 0) >= limits.concurrentLive;
    const wait = tooMany ? 0 : (limiters.live?.take(ip) ?? 0);
    if (tooMany || wait) {
      ws.send(
        JSON.stringify({
          type: 'error',
          message: tooMany ? 'Too many recordings open at once. Stop another recording first.' : `Too many recordings. Try again in ${wait} s.`,
        }),
      );
      ws.close(1008, 'rate limited');
      return;
    }
    openPerIp.set(ip, (openPerIp.get(ip) ?? 0) + 1);
    ws.once('close', () => {
      const n = (openPerIp.get(ip) ?? 1) - 1;
      if (n > 0) openPerIp.set(ip, n);
      else openPerIp.delete(ip);
    });
    handleLiveConnection(ws, req, { repo, registry, options: live });
  });

  // Heartbeat: drop connections whose client vanished without closing (sleeping laptop, dead network), so
  // their recording is saved and their slot freed. A pong refreshes "alive".
  const alive = new WeakSet<object>();
  wss.on('connection', (ws) => {
    alive.add(ws);
    ws.on('pong', () => alive.add(ws));
  });
  const heartbeat = setInterval(() => {
    for (const ws of wss.clients) {
      if (!alive.has(ws)) {
        ws.terminate();
        continue;
      }
      alive.delete(ws);
      ws.ping();
    }
  }, live?.heartbeatMs ?? 30_000);
  heartbeat.unref();

  server.on('close', () => {
    clearInterval(heartbeat);
    wss.close();
  });
  return server;
}
