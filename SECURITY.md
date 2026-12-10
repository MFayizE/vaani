# Security

## Reporting a vulnerability

Please report security problems privately through GitHub's
[private vulnerability reporting](https://github.com/MFayizE/vaani/security/advisories/new) rather than in a public
issue. Include steps to reproduce. You should get a reply within a week.

## Threat model

Vaani has no user accounts. It is built to run in two ways, and its defaults protect both:

1. **On your own computer.** The risk is other websites you visit while Vaani runs on `localhost`.
2. **On a server for a small group.** The risk is strangers on the network and abuse of paid or limited APIs.

Transcripts are private data. Audio is never stored; text, timings, summaries and translations are stored in
PostgreSQL. With the Gemini engine or AI features, audio and text are sent to Google; with Whisper or
IndicConformer, they stay on your machine.

## What is protected, and how

| Risk | Protection |
| --- | --- |
| A website you visit reads your transcripts through DNS rebinding | Host allowlist: only `localhost` by default (`ALLOWED_HOSTS` to add your domain); other hosts get `421` |
| A website you visit writes or uploads to Vaani (CSRF) | State-changing requests from another origin (or flagged `Sec-Fetch-Site: cross-site`) get `403` |
| A website you visit opens the live socket (cross-site WebSocket hijacking) | The WebSocket handshake runs the same Host and Origin checks |
| Strangers on a shared server | Optional HTTP Basic sign-in (`BASIC_AUTH=user:password`, constant-time check), also on the WebSocket. Use it behind HTTPS |
| Script injection (XSS) | React escapes all text; strict Content-Security-Policy (`script-src 'self'`, no inline script, `object-src 'none'`, `base-uri 'none'`) |
| Clickjacking | `frame-ancestors 'none'` and `X-Frame-Options: DENY` |
| Other leaks | `X-Content-Type-Options: nosniff`, `Referrer-Policy: no-referrer`, `Cache-Control: no-store` on the API, microphone allowed for this origin only, HSTS behind HTTPS |
| Quota and CPU abuse | Per-IP limits: uploads, AI requests, writes and live sessions per minute, and open recordings at once; `429` with `Retry-After` |
| Oversized or hostile input | JSON body 256 KB, uploads `MAX_UPLOAD_MB`, WebSocket frames 1 MB and control messages 4 KB, text 50,000 characters, NUL bytes stripped, uploads checked by content (magic bytes) not just name |
| Held-open connections | Sockets that never start recording close after 30 s; recordings with no audio for 30 s stop and save; a heartbeat drops dead connections |
| A malformed WebSocket frame crashing the server | Socket errors are handled; the process keeps running |
| SQL injection | Parameterized queries only; search escapes `%` and `_` |
| Prompt injection through a transcript | The AI is told the transcript is data, and its output is shown as plain text |
| Secrets | API keys stay on the server; `.env` files are git-ignored; the Hugging Face token is only read from the environment |
| Containers | The app and both sidecars run as unprivileged users; the database and sidecars are published on `127.0.0.1` only |
| Untrusted model code | The IndicConformer sidecar loads the model files with its own code and never runs the model repository's Python; the model revision is pinned |

## Deploying beyond your own machine

1. Put Vaani behind HTTPS (a reverse proxy such as Caddy or nginx) and set `TRUST_PROXY=true`.
2. Set `ALLOWED_HOSTS` to your domain and `BASIC_AUTH` to a long, unique `user:password`.
3. Set a strong `POSTGRES_PASSWORD` and keep the database off the public network.
4. Keep the sidecars private; only the app needs to reach them.
5. Review the rate limits (`RATE_LIMIT_*`, `MAX_LIVE_PER_IP`) for your users.

## Checks

The server test suite covers each protection above (`server/test/security.test.ts`), and the end-to-end suite runs
the app in Chrome, Firefox and WebKit under its Content-Security-Policy with accessibility checks, plus a second
server with sign-in and tight limits. CI runs CodeQL and Dependabot watches dependencies.
