"""Self-hosted speech-to-text sidecar built on faster-whisper (open source, runs on CPU).

WebSocket /ws protocol:
  client -> {"type":"start","language":"hi"|null}, binary 16 kHz PCM16 frames, {"type":"end"}
  server -> {"type":"partial","text"} | {"type":"final","text","language"} | {"type":"done"} | {"type":"error","message"}
"""

from __future__ import annotations

import asyncio
import io
import json
import logging
import os
from contextlib import asynccontextmanager

import numpy as np
from fastapi import FastAPI, File, Form, HTTPException, UploadFile, WebSocket, WebSocketDisconnect
from faster_whisper import WhisperModel

from segmenter import SAMPLE_RATE, Job, Segmenter

log = logging.getLogger("whisper")
logging.basicConfig(level=logging.INFO)

MODEL_NAME = os.getenv("WHISPER_MODEL", "base")
COMPUTE_TYPE = os.getenv("WHISPER_COMPUTE_TYPE", "int8")
DEVICE = os.getenv("WHISPER_DEVICE", "cpu")
# Style hint for the decoder. Empty means the built-in default; "none" disables it.
DEFAULT_PROMPT = "Hello, aap kaise ho? Main theek hoon. Let's start the meeting."
_prompt = os.getenv("WHISPER_INITIAL_PROMPT", "").strip()
INITIAL_PROMPT = None if _prompt.lower() == "none" else (_prompt or DEFAULT_PROMPT)
# The Hinglish prompt only helps Hindi and auto-detected speech; for other languages it pushes Whisper
# toward Latin script (romanized Tamil instead of Tamil script), so it is skipped there.
PROMPT_LANGUAGES = {None, "hi", "en"}
# Longer utterances are force-finalized so CPU work per re-transcription stays bounded.
MAX_UTTERANCE_S = float(os.getenv("WHISPER_MAX_UTTERANCE_S", "12"))

model: WhisperModel | None = None


@asynccontextmanager
async def lifespan(_: FastAPI):
    global model
    log.info("Loading faster-whisper model %s (%s, %s)", MODEL_NAME, DEVICE, COMPUTE_TYPE)
    model = await asyncio.to_thread(WhisperModel, MODEL_NAME, device=DEVICE, compute_type=COMPUTE_TYPE, num_workers=2)
    log.info("Model ready")
    yield


app = FastAPI(title="Whisper STT sidecar", lifespan=lifespan)


MAX_UPLOAD_BYTES = int(os.getenv("WHISPER_MAX_UPLOAD_MB", "25")) * 1024 * 1024


@app.post("/transcribe")
async def transcribe_file(file: UploadFile = File(...), language: str | None = Form(None)) -> dict:
    """Whole-file transcription. faster-whisper decodes mp3, m4a, ogg, webm and wav through PyAV."""
    data = await file.read(MAX_UPLOAD_BYTES + 1)
    if len(data) > MAX_UPLOAD_BYTES:
        raise HTTPException(413, "File too large")
    lang = language or None

    def run() -> tuple[list[dict], object]:
        assert model is not None
        segments, info = model.transcribe(
            io.BytesIO(data),
            language=lang,
            task="transcribe",
            beam_size=5,
            vad_filter=True,
            condition_on_previous_text=False,
            initial_prompt=INITIAL_PROMPT if lang in PROMPT_LANGUAGES else None,
        )
        # The generator does the work; materialize it inside the worker thread.
        return [{"start": round(s.start, 3), "end": round(s.end, 3), "text": s.text.strip()} for s in segments], info

    try:
        segs, info = await asyncio.to_thread(run)
    except Exception as exc:  # noqa: BLE001 - decoding errors are the caller's input problem
        log.exception("file transcription failed")
        raise HTTPException(422, f"Could not decode or transcribe the audio: {exc}") from exc
    segs = [s for s in segs if s["text"]]
    return {
        "text": " ".join(s["text"] for s in segs).strip(),
        "segments": segs,
        "language": info.language,
        "duration": round(info.duration, 3),
    }


@app.get("/health")
def health() -> dict:
    return {"ok": model is not None, "model": MODEL_NAME}


def transcribe(audio: np.ndarray, language: str | None, final: bool) -> tuple[str, str]:
    assert model is not None
    segments, info = model.transcribe(
        audio,
        language=language,
        task="transcribe",
        beam_size=3 if final else 1,
        vad_filter=True,
        condition_on_previous_text=False,
        initial_prompt=INITIAL_PROMPT if language in PROMPT_LANGUAGES else None,
    )
    text = " ".join(s.text.strip() for s in segments).strip()
    return text, info.language


@app.websocket("/ws")
async def ws_transcribe(ws: WebSocket) -> None:
    await ws.accept()
    segmenter = Segmenter(max_utterance_s=MAX_UTTERANCE_S)
    language: str | None = None
    lock = asyncio.Lock()  # one model call at a time per connection, in order
    pending: set[asyncio.Task] = set()
    connected = True

    async def send(msg: dict) -> None:
        # The client may have gone away while the model was busy; that is not an error.
        nonlocal connected
        if not connected:
            return
        try:
            await ws.send_json(msg)
        except (WebSocketDisconnect, RuntimeError):
            connected = False

    async def run(job: Job) -> None:
        async with lock:
            if not connected:
                return
            try:
                text, lang = await asyncio.to_thread(transcribe, job.audio, language, job.kind == "final")
            except Exception as exc:  # noqa: BLE001
                log.exception("transcription failed")
                await send({"type": "error", "message": f"Whisper failed: {exc}"})
                return
            if text:
                msg = {"type": job.kind, "text": text}
                if job.kind == "final":
                    msg["language"] = lang
                    msg["start"] = round(job.start / SAMPLE_RATE, 3)
                    msg["end"] = round(job.end / SAMPLE_RATE, 3)
                await send(msg)

    def schedule(job: Job) -> None:
        # Partials are best effort: skip one while any job is queued or running, finals always run.
        if job.kind == "partial" and pending:
            return
        task = asyncio.create_task(run(job))
        pending.add(task)
        task.add_done_callback(pending.discard)

    try:
        while True:
            message = await ws.receive()
            if message["type"] == "websocket.disconnect":
                break
            if message.get("bytes") is not None:
                for job in segmenter.feed(message["bytes"]):
                    schedule(job)
                continue
            data = json.loads(message.get("text") or "{}")
            if data.get("type") == "start":
                language = data.get("language") or None
            elif data.get("type") == "end":
                job = segmenter.flush()
                if job:
                    schedule(job)
                if pending:
                    await asyncio.gather(*pending, return_exceptions=True)
                await send({"type": "done"})
    except (WebSocketDisconnect, RuntimeError):
        pass
    finally:
        connected = False
        for task in pending:
            task.cancel()


if __name__ == "__main__":
    import uvicorn

    uvicorn.run(app, host="0.0.0.0", port=int(os.getenv("PORT", "8001")))
