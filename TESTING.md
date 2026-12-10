# Testing

Three rounds, all on Windows 11 (8-core CPU, Docker Desktop), Node 22, Postgres 16: the core live pipeline
(26 Nov 2026), the language, upload, export and AI features (10 Dec 2026), and security hardening with
cross-browser and edge-case testing (10 Dec 2026). "Live" means the real server
talking to the real engines with real speech, not mocks.

## How to reproduce

```bash
docker compose up -d db whisper
cd server && npm test                                        # real Postgres
cd ../web && npm run build                                   # the e2e servers serve web/dist
cd ../e2e && npx playwright install chromium firefox webkit
npx playwright test --project=desktop --project=firefox --project=webkit --project=mobile --project=security
cd ../whisper && python -m pytest -q test_segmenter.py       # 7 tests
cd ../indic && python -m pytest -q test_ctc.py               # 4 tests

# Live: make speech clips with Gemini TTS, stream them through the app at real-time pace
cd ../server
npx tsx scripts/tts-sample.ts hindi.wav "नमस्ते, मेरा नाम राहुल है। मुझे कल तक रिपोर्ट चाहिए।"
npm run stream-wav -- hindi.wav --provider gemini
npm run stream-wav -- hindi.wav --provider whisper --tail 0          # stop mid-speech
npm run stream-wav -- hindi.wav --provider gemini --abort-after 3000 # drop the connection
```

## Automated tests (all passing)

| Suite | Count | Covers |
| --- | --- | --- |
| `server/test/transcriptions.api.test.ts` | 28 | CRUD, validation, pagination, search (case-insensitive, Devanagari, literal `%` and `_`), id bounds, 413, 50,000-char limit, NUL characters, cleared title regenerated, markup stored as text, segments returned and exported, segments dropped when text is edited |
| `server/test/live.ws.test.ts` | 25 | Streaming flow, language validation before connecting, engine-specific codes, segment timing (engine-given and estimated, clamped and monotonic), empty result, `save=false`, bad control messages, stop before start, double start, odd-length PCM frames, engine dying mid-recording, client disconnect, start timeout, session cap, interim text kept, concurrent sessions |
| `server/test/ai.test.ts` | 14 | Summary, action items, AI title only for automatic titles, summary language, translation aligned to segments, translated SRT export and file name, derived data cleared on edit, 503 without a key, misaligned and batched translations |
| `server/test/segments.test.ts` | 14 | Sentence splitting in Latin, Devanagari and Urdu scripts, proportional timing, grouping word timings by punctuation, pause, speaker and length, reconciling truncated timestamped transcripts, WAV duration |
| `server/test/export.test.ts` | 13 | SRT, WebVTT, Markdown, JSON and text output, untimed fallback, UTF-8 and ASCII file names |
| `server/test/upload.test.ts` | 9 | Upload with segments and speakers, file-name titles in any script, type and size limits, live-only engines, unsupported languages, engine errors (502) and silence (422) |
| `server/test/languages.test.ts` | 9 | 23 languages, every Indian language has an engine path, code mapping, auto-detect rules, mixed-language rules |
| `server/test/security.test.ts` | 18 | Host allowlist (421), cross-site writes and WebSockets (403), Basic sign-in on HTTP and WebSocket with health left open, rate limits with `Retry-After`, security headers and CSP, HSTS and `wss:` behind a proxy, uploads checked by content (415), health 503 when the database is down, idle sockets, audio gaps, oversized control messages and frames |
| `server/test/gemini-file.test.ts` | 6 | Gemini file path with `fetch` mocked: complete timings, truncated timings, one request rate limited, both failing, request shape, every language sent for auto-detect |
| `server/test/unit.test.ts` | 6 | Default titles, provider registry, IndicConformer registered through the shared sidecar provider |
| `server/test/openapi.test.ts` | 2 | The OpenAPI file is served and every documented route exists |
| `e2e/tests/*.spec.ts` (Playwright) | 58 | Chrome and Firefox with fake microphones, WebKit (everything but recording), a phone, and a second server with sign-in and tight limits: recording with live text, Space shortcut, blocked mic, SRT download, file upload, file validation, history create, search, edit and delete, markup safety, AI summary and translation tabs, phone navigation and 44 px targets, manifest and icons, skip link, axe WCAG 2.1 AA scans in light and dark (Chrome and WebKit; Playwright's Firefox build crashes under axe about one scan in ten), zero CSP violations, framing blocked, offline start and recovery, audio that cannot start, 49,000-character text and unbroken words, right-to-left layout, keyboard-only use, unknown ids and routes, sign-in prompt and refusal, recording over the signed-in WebSocket, upload rate limit message, second live recording refused |
| `indic/test_ctc.py` | 4 | CTC decoding: repeats, blanks, word pieces, word timings |
| `whisper/test_segmenter.py` | 7 | Silence, partial and final timing, forced finalization, flush, short blips, odd byte counts, stream positions |

## Live engine results

Clips were generated with Gemini TTS (`gemini-3.8-flash-tts`), resampled to 16 kHz, and streamed in real time
(100 ms chunks, then 1 s of silence, then stop). "Saved" is measured from the start of streaming.

**Gemini Live (`gemini-3.5-transcribe-live`), auto language detection**

| Clip (length) | First text | Saved | Result |
| --- | --- | --- | --- |
| Hinglish (5.3 s) | 1.1 s | 7.8 s | `Kal ki meeting 10:00 baje hai. Please join on time. Vendor ka invoice bhi approve karna hai.` (exact) |
| Hindi, Devanagari (4.5 s) | 1.5 s | 6.8 s | `नमस्ते, मेरा नाम राहुल है। मुझे कल तक रिपोर्ट चाहिए।` (exact) |
| English with numbers (7.0 s) | 1.1 s | 9.3 s | `Please raise purchase order number 4521 for 25 laptops, delivery by the 15th of December.` (exact) |
| Mixed meeting, 7 sentences (14.9 s) | 0.9 s | 18.0 s | Exact, all seven sentences, Hinglish kept as spoken |
| Hinglish with `hi-IN,en-IN` hint | 1.7 s | 8.3 s | Same as auto |

Observed: interim text for Hinglish sometimes appears in Devanagari, and the final text then comes back romanized.
That is model behavior; the saved text is the final.

**Whisper sidecar (faster-whisper, CPU int8)**

| Setting | Hindi | Hinglish | English | 15 s mixed |
| --- | --- | --- | --- | --- |
| `base` + default prompt (shipped default) | English meaning (`Namaste. My name is Rahul. I want a report tomorrow.`) | English meaning | Exact | English meaning, complete |
| `base`, no prompt | Urdu script | Urdu script + English | Exact | English |
| `base` + Devanagari prompt | Devanagari, many word errors | Garbled | Exact | Mostly lost (decoder looped, 62 s) |
| `small` + default prompt | Mostly correct Devanagari | Lost: slower than real time | Exact but 15.8 s | Mostly lost |

Conclusion: on CPU, `base` is the only setting that keeps up with live speech. Gemini is the engine for faithful
Hindi and Hinglish; Whisper is the self-hosted option that is exact on English.

## Live failure and edge cases

| Scenario | How | Result |
| --- | --- | --- |
| Invalid Gemini API key | Server started with a fake key | One clear error: `API key not valid`; nothing saved |
| Session length cap | `MAX_SESSION_MS=4000`, 15 s clip | Notice shown, text up to the cap saved |
| Client drops mid-sentence | `--abort-after 6000` | Text heard so far saved (`Good morning team, aaj ka agenda simple hai. First, hum Q3 ke vendor...`) |
| Stop mid-sentence, no pause | `--tail 0` | Full sentence saved, about 1 s after stop |
| Silence only | 3 s of low noise | `empty`, nothing saved |
| Three Gemini sessions at once | Hindi, English, Hinglish in parallel | All three exact, saved independently |
| Whisper container killed mid-recording | `docker kill` at 8 s | `Whisper service disconnected` (fatal), text so far saved, Gemini unaffected |
| Start while Whisper is down | Container stopped | `Cannot reach the Whisper service...`; internal URL kept in server logs only |

## UI tests (browser, real server)

| Scenario | Result |
| --- | --- |
| Full recording (fake mic playing a speech clip), Gemini, phone size, dark theme | Live text, save, playback and copy all work |
| Mic permission denied / no mic | Specific message with the fix; socket closed; button re-enabled |
| Server unreachable when pressing Start | "Cannot reach the server"; the mic is released even though permission resolved after the failure |
| Server killed mid-recording | Recording ends, mic and socket released, transcript stays on screen |
| Mic unplugged mid-recording | Recording ends cleanly and the reason is shown |
| Switch to History and back while recording | Recording continues |
| Session cap reached | Neutral notice, then save or "no speech" |
| Markup in title and text | Rendered as text; no element injected, no script run |
| Search for `%`, no-results search | Literal match; empty state with "Clear search" |
| Delete the only row on the last page | Moves back to the previous page |
| Edit or delete a row already deleted in another tab | Delete treated as done; edit shows "no longer exists" and refreshes |
| Whitespace-only edit, Escape key | Save disabled; Escape cancels |
| Layout at 375, 768, 1280, 1440 px, light and dark | No horizontal scroll, no console errors |

## Indian languages, uploads and AI (10 Dec 2026)

Clips were made with Gemini TTS (`scripts/tts-sample.ts`, now through the Interactions API).

**Language routing**

| Test | Result |
| --- | --- |
| Tamil, live, Whisper `base` with the Hinglish prompt | Romanized ("Vannakam. Nolai...") instead of Tamil script. Fixed: the prompt now applies only to Hindi and auto-detect |
| Tamil, live, Whisper after the fix | Tamil script, one letter off (`மனிக்கு` for `மணிக்கு`) |
| Tamil, live, Gemini | Rejected before connecting: Tamil is not in Gemini Live's documented list |
| Sindhi, live, Gemini (`sd-Arab-IN`) | Exact, in Arabic script |
| Picker | Choosing Tamil switches to Whisper and disables Gemini with "(no Tamil)"; seven languages show "(no engine configured)" until IndicConformer is added |

**File uploads**

| File | Engine | Result |
| --- | --- | --- |
| Tamil WAV | Gemini | Exact, including `மணிக்கு`, with word timings. Tamil is not in Google's documented list, so the registry still does not offer it |
| Hinglish MP3 (encoded with PyAV) | Whisper | Decoded fine; English rendering of the Hindi, last sentence garbled (known `base` limit) |
| Hinglish WAV | Gemini, timestamped mode alone | **Only 48 of 173 characters**, middle sentences dropped and script switched. Plain mode returned all of it |
| Same file | Gemini, as shipped (plain + timestamped in parallel) | Full text, five sentence segments spread over the real 11.7 s |
| Two voices joined (20 s), speakers on | Gemini | Before the fix: cut after 9 s. After: full text, eight segments; speaker labels lost on this fallback path |
| Several uploads within a minute | Gemini | `429`: the free tier allows 3 file transcriptions per minute. Now one failed request falls back to the other, and two failures give a plain-language message |

**AI (Gemini 3.5 Flash-Lite)**

| Test | Result |
| --- | --- |
| Summary of the two-voice transcript | Correct summary, both action items found (purchase order, slides), title generated |
| Tamil translation | Eight sentences, each kept on its original timestamp; Tamil SRT download with `-ta-IN` in the file name |
| Markdown export | Includes summary and action items |

**UI**

| Test | Result |
| --- | --- |
| Export menu in History rows on a phone | Opened 105 px off screen. Fixed: opens toward the side with room |
| Transcript page on tablet | The Record page's phone rules leaked in (summary forced into two columns). Fixed by scoping them |
| Download file names | "...hai..vtt" with stray dots. Fixed: letters, digits and dashes only, real title in `filename*` |
| Upload page | Drag and drop, size and type checks, duration read in the browser, progress, cancel, redirect to the transcript |

## IndicConformer (10 Dec 2026)

AI4Bharat IndicConformer-600M-Multi, pinned to revision `2a77d30`. Before anything ran, the model repository's Python
loader was read; Vaani does not execute it and loads the ONNX files with its own code (`indic/engine.py`).

**CPU benchmark** (8 cores in Docker, CTC decoding, second run after warm-up):

| Clip | Audio | Decode | Speed | Result |
| --- | --- | --- | --- | --- |
| Hindi | 4.1 s | 1.38 s | 3x real time | Exact (no punctuation) |
| Tamil | 3.6 s | 0.69 s | 5x | One word joined (`கூட்டம்ிருக்கிறது`) |
| Marathi | 3.5 s | 0.55 s | 6x | Exact |
| Bengali | 3.1 s | 0.97 s | 3x | Exact |
| Maithili (no other engine) | 2.9 s | 0.65 s | 4.5x | Exact |
| Sindhi | 2.2 s | 0.41 s | 5x | Devanagari script |
| Hinglish meeting | 11.7 s | 2.53 s | 4.6x | Complete; English words in Devanagari |

Memory about 3 GB; first start downloads about 2.5 GB (2.5 minutes here), later starts load in about 25 s.

**Through the app**

| Test | Result |
| --- | --- |
| `/api/config` | All 23 languages have an engine; Maithili, Santali and the other five list only IndicConformer |
| Live, Maithili | Partial at 3.1 s, saved; one syllable dropped (`काल्` for `काल्हि`) |
| Live, Marathi and Tamil | Partials from 1.5 s; Marathi exact |
| Upload, Maithili WAV | Exact, title from the file name |
| Upload without a language | Rejected: "IndicConformer cannot detect the language. Pick one." |
| Picker | Santali selects IndicConformer and marks the others "(no Santali)"; with Auto-detect, IndicConformer shows "(needs a language)" |

## Security and edge cases (10 Dec 2026)

Audit first, then fixes, then checks against the real server, the Docker images and three browsers. `npm audit` found
no vulnerable npm packages; `pip-audit` flagged only `pip` and `setuptools` in the Python base image, now upgraded at
build time.

| Check | Result |
| --- | --- |
| Request with `Host: evil.example` (DNS rebinding) | 421, on the dev server and in the Docker image |
| `POST` with `Origin: https://evil.example` (CSRF), cross-site WebSocket | 403 |
| Response headers | CSP without inline script, `frame-ancestors 'none'`, `X-Frame-Options: DENY`, `nosniff`, `no-referrer`, microphone for this origin only, COOP/CORP same-origin; `Cache-Control: no-store` on the API |
| App page under its CSP in Chrome, Firefox and WebKit | No violations reported on any page |
| App framed by another page | Blocked in all three browsers |
| `BASIC_AUTH` set | 401 with a sign-in prompt; wrong password refused; health stays open; live recording works over the signed-in WebSocket |
| Third upload in a minute with a limit of 2 | "Too many uploads. Try again in N s." in the UI |
| Second live recording from the same IP with a limit of 1 | "Too many recordings open at once. Stop another recording first." |
| 2 MB WebSocket frame | Socket closed with 1009; server keeps running (it crashed before the fix) |
| Text file renamed to `.wav` | 415, "This file does not look like audio" |
| Database unreachable (server test with a dead connection pool) | `/api/health` answers 503 `database: unreachable` |
| Docker images | App runs as `node`, sidecars as `app` (uid 10001); database and sidecars published on 127.0.0.1 only; all three health checks report healthy |
| Live uploads, Hindi clip, hardened containers | Whisper, IndicConformer and Gemini all 201 with the right text |
| Live streaming, Hindi clip | Whisper, IndicConformer and Gemini all save the full sentence |
| 18 MB WAV (48 kHz stereo, 98 s), Gemini Files API | 201 in 12 s, 15 timed segments across the full 98 s |
| Axe, every page and two open states, light and dark, Chrome and WebKit | No serious or critical problems after the contrast fix |

Gemini on stitched clips: a 98 s file made of seven clips in five languages and several voices, with half-second gaps,
exposed a model limit. With no language codes the file model returned only the first English sentence (31 output
tokens). Sending every supported language fixed the 16 kHz version (1,289 characters, 37 segments), so "Auto-detect"
now does that. The same audio at 48 kHz, a 40 s cut of it, and Gemini Live still sometimes stop after the first
language switch, and the timestamped request kept only the English sentences. Natural code-mixed speech (the Hinglish
clips) was complete every time. Picking the spoken languages, or using IndicConformer or Whisper, avoids it.

### Bugs found by this round and fixed

1. A WebSocket frame over 1 MB crashed the whole server (an unhandled socket `error` event). One request could take
   the app down.
2. No security headers, no Host check, and no cross-site checks: any website open in the same browser could read and
   change a local instance's transcripts (DNS rebinding, CSRF, cross-site WebSocket).
3. No rate limits or idle timeouts: one client could open sockets that never start, or hold a recording open with no
   audio.
4. Any file with an audio extension was sent to the engines; content is now checked.
5. The health check said "ok" with the database down.
6. The sidecars ran as root, and the database (with its default password) and both sidecars listened on every
   network interface.
7. Small grey text on the sidebar had 4.3:1 contrast, under the WCAG AA minimum of 4.5:1.
8. Gemini uploads on "Auto-detect" stopped after the first language on mixed recordings (see above).
9. When the browser could not start audio, recording sat on "Connecting" forever with no message. Firefox without a
   sound output device never finishes starting its audio engine (found on CI's headless Linux runner). Vaani now
   gives up after 5 s and says to check the sound device. CI runs PulseAudio so Firefox can record there.
10. A dependency update would have broken Whisper file uploads. Dependabot proposed Python 3.13 for the Whisper image;
    pip then installs PyAV 19, which removed an argument faster-whisper 1.2.1 (the latest) still passes, so every
    upload failed with `open() got an unexpected keyword argument 'metadata_errors'`. All of CI passed, because it
    never built the images. PyAV is now pinned to 18 for Whisper, and a CI job builds the three images and checks
    that each one decodes the common upload formats, runs as a non-root user, and starts.

## Bugs found by the first round and fixed

1. Search treated `%` and `_` as wildcards (`%` matched every row).
2. Oversized request bodies returned 500 instead of 413.
3. Text containing a NUL character returned 500.
4. Clearing a title saved an empty heading.
5. When the browser failed to reach the server while the mic prompt was open, the mic stayed on.
6. A dead engine left the UI stuck on "Listening".
7. Closing the tab mid-recording lost everything already transcribed.
8. A client leaving while the engine was connecting leaked the engine session.
9. No timeout if the engine never accepted the session, and none if the server never confirmed a save.
10. Odd-length audio frames could misalign PCM samples.
11. Gemini saves waited a fixed 4 s because the transcribe model does not always send `turnComplete`.
12. Whisper could return nothing when it fell behind real time, because the server stopped waiting after 15 s and dropped the interim text. Now the last interim text is kept and the wait is 45 s.
13. The Whisper sidecar crashed when the client left during transcription.
14. `docker-compose.yml` did not pass `WHISPER_INITIAL_PROMPT` to the sidecar.
15. A failed Gemini connect was reported twice.
16. History action errors were labeled "Could not load history", and a stale-edit message was cleared by the reload.

## Not tested

- A human speaking into a real microphone (all audio was synthetic speech played through a fake mic or streamed).
- Real phones (Safari on iOS, Chrome on Android); only browser emulation at phone sizes.
- A hosted deployment of Vaani (TLS, proxy timeouts).
- A full 9.5-minute session at real-time pace (the cap was tested at 4 s).
- Real Safari: WebKit ran in Playwright's Windows build, which cannot decode audio, so the file length shown before
  an upload was not checked there.
- A deployment behind a real reverse proxy with HTTPS (`TRUST_PROXY`, HSTS and `wss:` were tested with forwarded
  headers only).
- Whisper or IndicConformer on a GPU.
- IndicConformer on Bodo, Dogri, Kashmiri, Konkani, Manipuri and Santali speech (no test audio for them).
