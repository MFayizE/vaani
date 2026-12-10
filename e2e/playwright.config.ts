import { defineConfig, devices } from '@playwright/test';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PORT = Number(process.env.E2E_PORT ?? 8090);
const E2E_DB = process.env.E2E_DATABASE_URL ?? 'postgres://vaani:vaani@localhost:5434/vaani_e2e';

/** Chrome's fake microphone (a test tone) drives the real capture pipeline; the fake engine supplies text. */
const fakeMic = ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream'];

export default defineConfig({
  testDir: './tests',
  fullyParallel: false,
  workers: 1,
  retries: process.env.CI ? 1 : 0,
  reporter: process.env.CI ? [['github'], ['list']] : 'list',
  timeout: 30_000,
  expect: { timeout: 8_000 },
  use: {
    baseURL: `http://localhost:${PORT}`,
    permissions: ['microphone', 'clipboard-read', 'clipboard-write'],
    launchOptions: { args: fakeMic },
    trace: 'retain-on-failure',
  },
  projects: [
    { name: 'desktop', use: { ...devices['Desktop Chrome'], viewport: { width: 1366, height: 860 } }, testIgnore: /(mobile|screenshots)\.spec/ },
    { name: 'mobile', use: { ...devices['Pixel 7'] }, testMatch: /mobile\.spec/ },
    // Not part of the normal run: `npm run screenshots` regenerates the README images.
    { name: 'screenshots', use: { ...devices['Desktop Chrome'] }, testMatch: /screenshots\.spec/ },
  ],
  webServer: {
    // The server serves the built UI (web/dist) itself; build it first with `npm run build` in web/.
    command: `node --import tsx ${JSON.stringify(path.join(root, 'e2e', 'prepare-db.ts'))} && node --import tsx src/index.ts`,
    cwd: path.join(root, 'server'),
    url: `http://localhost:${PORT}/api/health`,
    reuseExistingServer: false,
    timeout: 60_000,
    env: {
      PORT: String(PORT),
      DATABASE_URL: E2E_DB,
      DATABASE_SSL: 'false',
      FAKE_ENGINES: 'true',
      // Empty values keep a developer's real keys and engines (server/.env) out of the test run.
      GEMINI_API_KEY: '',
      WHISPER_URL: '',
      INDIC_URL: '',
      WEB_DIST: path.join(root, 'web', 'dist'),
    },
  },
});
