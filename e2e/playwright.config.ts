import { defineConfig, devices } from '@playwright/test';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
// 8090 is avoided on purpose: other local apps often hold it on 127.0.0.1, which Firefox would reach instead.
const PORT = Number(process.env.E2E_PORT ?? 18090);
/** A second server with sign-in and tight rate limits, for the security specs. */
export const SECURE_PORT = PORT + 1;
const DB = process.env.E2E_DATABASE_URL ?? 'postgres://vaani:vaani@localhost:5434/vaani_e2e';
const SECURE_DB = DB.replace(/\/([^/]+)$/, '/$1_secure');
export const SECURE_USER = { username: 'tester', password: 'e2e-secret' };

const server = (port: number, db: string, extra: Record<string, string>) => ({
  // The server serves the built UI (web/dist) itself; build it first with `npm run build` in web/.
  command: `node --import tsx ${JSON.stringify(path.join(root, 'e2e', 'prepare-db.ts'))} && node --import tsx src/index.ts`,
  cwd: path.join(root, 'server'),
  url: `http://localhost:${port}/api/health`,
  reuseExistingServer: false,
  timeout: 60_000,
  env: {
    PORT: String(port),
    DATABASE_URL: db,
    DATABASE_SSL: 'false',
    FAKE_ENGINES: 'true',
    // Empty values keep a developer's real keys and engines (server/.env) out of the test run.
    GEMINI_API_KEY: '',
    WHISPER_URL: '',
    INDIC_URL: '',
    BASIC_AUTH: '',
    WEB_DIST: path.join(root, 'web', 'dist'),
    ...extra,
  },
});

/** Chrome's fake microphone (a test tone) drives the real capture pipeline; the fake engine supplies text. */
const chromiumMic = {
  permissions: ['microphone', 'clipboard-read', 'clipboard-write'],
  launchOptions: { args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream'] },
};
/** Firefox's equivalent: a generated audio stream and no permission prompt. */
const firefoxMic = {
  launchOptions: { firefoxUserPrefs: { 'media.navigator.streams.fake': true, 'media.navigator.permission.disabled': true } },
};

const ALL_BROWSERS = /(record|upload|history|ai|pwa|a11y|csp|edge)\.spec/;
/**
 * Playwright's Firefox build intermittently crashes its content process while axe runs (about one scan in ten, also
 * with axe's legacy mode, never with the app alone), so the axe scans run in Chromium and WebKit only. axe reads the
 * DOM and computed styles, which the engines share; Firefox still runs every functional, CSP and edge test.
 */
const FIREFOX = /(record|upload|history|ai|pwa|csp|edge)\.spec/;
/** WebKit has no fake microphone in Playwright, so it runs everything that does not record. */
const NO_MIC = /(upload|history|ai|pwa|a11y|csp)\.spec/;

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
    trace: 'retain-on-failure',
  },
  projects: [
    { name: 'desktop', use: { ...devices['Desktop Chrome'], viewport: { width: 1366, height: 860 }, ...chromiumMic }, testMatch: ALL_BROWSERS },
    { name: 'firefox', use: { ...devices['Desktop Firefox'], viewport: { width: 1366, height: 860 }, ...firefoxMic }, testMatch: FIREFOX },
    { name: 'webkit', use: { ...devices['Desktop Safari'], viewport: { width: 1366, height: 860 } }, testMatch: NO_MIC },
    { name: 'mobile', use: { ...devices['Pixel 7'], ...chromiumMic }, testMatch: /mobile\.spec/ },
    { name: 'security', use: { ...devices['Desktop Chrome'], ...chromiumMic, baseURL: `http://localhost:${SECURE_PORT}` }, testMatch: /secure\.spec/ },
    // Not part of the normal run: `npm run screenshots` regenerates the README images.
    { name: 'screenshots', use: { ...devices['Desktop Chrome'], ...chromiumMic }, testMatch: /screenshots\.spec/ },
  ],
  webServer: [
    server(PORT, DB, { RATE_LIMITS: 'false' }),
    server(SECURE_PORT, SECURE_DB, {
      BASIC_AUTH: `${SECURE_USER.username}:${SECURE_USER.password}`,
      RATE_LIMIT_UPLOADS: '2',
      MAX_LIVE_PER_IP: '1',
    }),
  ],
});
