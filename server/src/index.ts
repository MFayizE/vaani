import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { GeminiAssistant } from './ai.js';
import { FakeAssistant } from './stt/fake.js';
import { buildServer } from './app.js';
import { config } from './config.js';
import { createPool, migrate } from './db.js';
import { TranscriptionRepository } from './repository.js';
import { providersFromConfig } from './stt/registry.js';

const here = path.dirname(fileURLToPath(import.meta.url));

async function main() {
  const pool = createPool();
  const applied = await migrate(pool);
  if (applied.length) console.log(`Applied migrations: ${applied.join(', ')}`);

  const registry = providersFromConfig(config);
  if (config.fakeEngines) console.warn('FAKE_ENGINES=true: a scripted fake engine is enabled. Use only for tests and demos.');
  if (config.basicAuth && !config.basicAuth.includes(':')) throw new Error('BASIC_AUTH must look like user:password');
  if (config.allowedHosts.includes('*')) console.warn('ALLOWED_HOSTS=*: any Host header is accepted (no DNS rebinding protection).');
  if (!registry.names().length) {
    console.warn('No STT provider configured. Set GEMINI_API_KEY and/or WHISPER_URL. CRUD still works.');
  }

  const server = buildServer({
    repo: new TranscriptionRepository(pool),
    registry,
    webDist: config.webDist || path.resolve(here, '../../web/dist'),
    live: { maxSessionMs: config.maxSessionMs, startTimeoutMs: config.startTimeoutMs },
    maxUploadMb: config.maxUploadMb,
    security: {
      allowedHosts: config.allowedHosts,
      allowedOrigins: config.allowedOrigins,
      basicAuth: config.basicAuth,
      trustProxy: config.trustProxy,
      rateLimits: config.rateLimits,
    },
    assistant: config.geminiApiKey
      ? new GeminiAssistant(config.geminiApiKey, config.aiModel)
      : config.fakeEngines
        ? new FakeAssistant()
        : undefined,
  });

  server.listen(config.port, () => {
    console.log(`Listening on http://localhost:${config.port} (providers: ${registry.names().join(', ') || 'none'})`);
  });

  const shutdown = () => {
    server.close(() => void pool.end().then(() => process.exit(0)));
    setTimeout(() => process.exit(0), 5000).unref();
  };
  process.on('SIGTERM', shutdown);
  process.on('SIGINT', shutdown);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
