import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import type pg from 'pg';
import type { Server } from 'node:http';
import { setupDb, startTestServer } from './helpers.js';

let pool: pg.Pool;
let server: Server;
let close: () => Promise<void>;

beforeAll(async () => {
  pool = await setupDb();
  ({ server, close } = await startTestServer(pool));
});
afterAll(async () => {
  await close();
  await pool.end();
});

describe('OpenAPI description', () => {
  it('is served as JSON', async () => {
    const res = await request(server).get('/api/openapi.json');
    expect(res.status).toBe(200);
    expect(res.body.openapi).toBe('3.1.0');
  });

  it('documents only routes that exist (none answers with the API 404)', async () => {
    const spec = (await request(server).get('/api/openapi.json')).body as { paths: Record<string, Record<string, unknown>> };
    for (const [route, ops] of Object.entries(spec.paths)) {
      const url = route.replace('{id}', '999999').replace('{language}', 'ta-IN');
      for (const method of Object.keys(ops).filter((m) => ['get', 'post', 'put', 'patch', 'delete'].includes(m))) {
        const res = await (request(server) as unknown as Record<string, (u: string) => request.Test>)[method](url);
        // A real route may say 400/404/415/503 for this fake input, but never the catch-all "Not found" for unknown paths.
        expect(res.body?.error, `${method.toUpperCase()} ${route}`).not.toBe('Not found');
      }
    }
  });
});
