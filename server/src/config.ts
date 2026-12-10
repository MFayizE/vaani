import 'dotenv/config';

function num(value: string | undefined, fallback: number): number {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? n : fallback;
}

const list = (value: string | undefined): string[] =>
  (value ?? '')
    .split(',')
    .map((v) => v.trim())
    .filter(Boolean);

export const config = {
  port: num(process.env.PORT, 8080),
  databaseUrl: process.env.DATABASE_URL ?? 'postgres://vaani:vaani@localhost:5434/vaani',
  databaseSsl: process.env.DATABASE_SSL === 'true',
  geminiApiKey: process.env.GEMINI_API_KEY ?? '',
  geminiModel: process.env.GEMINI_MODEL ?? 'gemini-3.5-transcribe-live',
  /** Batch model for uploaded files. */
  geminiFileModel: process.env.GEMINI_FILE_MODEL ?? 'gemini-3.5-transcribe',
  /** Text model for summaries and translations. */
  aiModel: process.env.AI_MODEL ?? 'gemini-3.5-flash-lite',
  whisperUrl: process.env.WHISPER_URL ?? '',
  /** Self-hosted IndicConformer sidecar (all 22 Indian languages), e.g. ws://localhost:8002/ws. */
  indicUrl: process.env.INDIC_URL ?? '',
  /** Provider used when the client does not ask for one: "gemini" or "whisper". */
  defaultProvider: process.env.STT_PROVIDER ?? '',
  /** How long to wait for the provider to flush its last transcript after the user stops. */
  finalizeTimeoutMs: num(process.env.FINALIZE_TIMEOUT_MS, 4000),
  /** Whisper on CPU can lag behind real time, so give it longer to flush its backlog. */
  whisperFinalizeTimeoutMs: num(process.env.WHISPER_FINALIZE_TIMEOUT_MS, 45_000),
  /** Gemini live transcription sessions are capped at 10 minutes; stop and save a little before that. */
  maxSessionMs: num(process.env.MAX_SESSION_MS, 9.5 * 60 * 1000),
  /** Give up if the engine has not accepted the session within this time. */
  startTimeoutMs: num(process.env.START_TIMEOUT_MS, 10_000),
  /** Largest audio file accepted for upload, in MB. */
  maxUploadMb: num(process.env.MAX_UPLOAD_MB, 25),
  /** Folder with the built React app. Served as static files when present. */
  webDist: process.env.WEB_DIST ?? '',
  /**
   * Host names the server answers to (protects against DNS rebinding). Defaults to localhost only; add your
   * domain when deploying, e.g. ALLOWED_HOSTS=vaani.example.com. "*" disables the check.
   */
  allowedHosts: list(process.env.ALLOWED_HOSTS).length ? list(process.env.ALLOWED_HOSTS) : ['localhost', '127.0.0.1', '[::1]', '::1'],
  /** Other origins allowed to call the API and open the live socket, e.g. https://app.example.com. */
  allowedOrigins: list(process.env.ALLOWED_ORIGINS),
  /** "user:password" to require HTTP Basic sign-in (use behind HTTPS). Empty: no sign-in. */
  basicAuth: process.env.BASIC_AUTH ?? '',
  /** Set to true behind a reverse proxy so client IPs and HTTPS are read from X-Forwarded-* headers. */
  trustProxy: process.env.TRUST_PROXY === 'true',
  /** Per-IP limits per minute; RATE_LIMITS=false turns them off. */
  rateLimits:
    process.env.RATE_LIMITS === 'false'
      ? (false as const)
      : {
          uploads: num(process.env.RATE_LIMIT_UPLOADS, 10),
          ai: num(process.env.RATE_LIMIT_AI, 20),
          writes: num(process.env.RATE_LIMIT_WRITES, 120),
          liveSessions: num(process.env.RATE_LIMIT_LIVE, 20),
          concurrentLive: num(process.env.MAX_LIVE_PER_IP, 3),
        },
  /** Deterministic fake engine and AI for end-to-end tests and keyless demos. Never use in production. */
  fakeEngines: process.env.FAKE_ENGINES === 'true',
};

export type AppConfig = typeof config;
