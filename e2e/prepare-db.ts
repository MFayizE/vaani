import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * Creates the e2e database if needed and empties it, so every run starts clean. Runs before the server
 * starts (Playwright starts its web server before global setup). Uses the server's own pg driver; tables
 * come from the server's migrations on boot.
 */
const E2E_DB = process.env.DATABASE_URL ?? 'postgres://vaani:vaani@localhost:5434/vaani_e2e';

async function prepare(): Promise<void> {
  const require = createRequire(path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../server/package.json'));
  const pg = require('pg') as typeof import('pg');

  const url = new URL(E2E_DB);
  const dbName = url.pathname.slice(1);
  const adminUrl = new URL(E2E_DB);
  adminUrl.pathname = '/postgres';
  const admin = new pg.Client({ connectionString: adminUrl.toString() });
  await admin.connect();
  try {
    const exists = await admin.query('SELECT 1 FROM pg_database WHERE datname = $1', [dbName]);
    if (!exists.rowCount) await admin.query(`CREATE DATABASE "${dbName}"`);
  } finally {
    await admin.end();
  }

  const db = new pg.Client({ connectionString: E2E_DB });
  await db.connect();
  try {
    const tables = await db.query(`SELECT to_regclass('transcriptions') AS t`);
    if (tables.rows[0].t) await db.query('TRUNCATE transcriptions RESTART IDENTITY CASCADE');
  } finally {
    await db.end();
  }
}

await prepare();
