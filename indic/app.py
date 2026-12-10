"""IndicConformer sidecar: speech recognition for all 22 scheduled languages of India, self-hosted.

Same protocol as the Whisper sidecar, so the Node server uses one provider class for both:

WebSocket /ws (live):
  client -> {"type":"start","language":"mai"}, binary 16 kHz PCM16 frames, {"type":"end"}
  server -> {"type":"partial","text"} | {"type":"final","text","language","start","end"} | {"type":"done"}
            | {"type":"error","message"}
POST /transcribe (files): multipart "file" + "language" -> {"text","segments":[{"start","end","text"}],"duration"}

The model is not streaming, so live works like the Whisper sidecar: the shared pause segmenter re-transcribes
the current utterance for partials and finalizes it on a pause. A language is required (no auto-detect).
"""

from __future__ import annotations

import asyncio
import io
import json
import logging
import os
from contextlib import asynccontextmanager

import av
import numpy as np
from fastapi import FastAPI, File, Form, HTTPException, UploadFile, WebSocket, WebSocketDisconnect

from engine import LANGUAGES, SAMPLE_RATE, IndicConformer
from segmenter import Job, Segmenter

log = logging.getLogger("indic")
logging.basicConfig(level=logging.INFO)

MAX_UPLOAD_BYTES = int(os.getenv("INDIC_MAX_UPLOAD_MB", "25")) * 1024 * 1024
MAX_UTTERANCE_S = float(os.getenv("INDIC_MAX_UTTERANCE_S", "15"))

model: IndicConformer | None = None
# One inference at a time: the model already uses every core, so parallel calls only slow each other down.
infer_lock = asyncio.Lock()


@asynccontextmanager
async def lifespan(_: FastAPI):
    global model
    log.info("Loading IndicConformer (first start downloads about 2.5 GB)")
    model = await asyncio.to_thread(IndicConformer)
    log.info("Model ready")
    yield


app = FastAPI(title="IndicConformer sidecar", lifespan=lifespan)


@app.get("/health")
def health() -> dict:
    return {"ok": model is not None, "model": "ai4bharat/indic-conformer-600m-multilingual", "languages": LANGUAGES}


async def recognize(audio: np.ndarray, language: str):
    assert model is not None
    async with infer_lock:
        return await asyncio.to_thread(model.transcribe, audio, language)


def decode_file(data: bytes) -> np.ndarray:
    """Any container/codec PyAV can read -> float32 mono 16 kHz."""
    with av.open(io.BytesIO(data)) as container:
        stream = container.streams.audio[0]
        resampler = av.AudioResampler(format="flt", layout="mono", rate=SAMPLE_RATE)
        chunks = []
        for frame in container.decode(stream):
            for out in resampler.resample(frame):
                chunks.append(out.to_ndarray().reshape(-1))
        for out in resampler.resample(None):
            chunks.append(out.to_ndarray().reshape(-1))
    return np.concatenate(chunks).astype(np.float32) if chunks else np.zeros(0, dtype=np.float32)


@app.post("/transcribe")
async def transcribe_file(file: UploadFile = File(...), language: str | None = Form(None)) -> dict:
    if not language or language not in LANGUAGES:
        raise HTTPException(400, "IndicConformer needs one of its language codes: " + ", ".join(LANGUAGES))
    data = await file.read(MAX_UPLOAD_BYTES + 1)
    if len(data) > MAX_UPLOAD_BYTES:
        raise HTTPException(413, "File too large")
    try:
        audio = await asyncio.to_thread(decode_file, data)
    except Exception as exc:  # noqa: BLE001 - bad input
        raise HTTPException(422, f"Could not decode the audio: {exc}") from exc

    # Cut the file at pauses (the same segmenter as live) so each piece stays short for the encoder.
    seg = Segmenter(partial_every_s=1e9, max_utterance_s=MAX_UTTERANCE_S)
    frame = int(0.1 * SAMPLE_RATE)
    pcm = (np.clip(audio, -1, 1) * 32767).astype("<i2").tobytes()
    jobs: list[Job] = []
    for i in range(0, len(pcm), frame * 2):
        jobs += [j for j in seg.feed(pcm[i : i + frame * 2]) if j.kind == "final"]
    last = seg.flush()
    if last:
        jobs.append(last)

    segments = []
    for job in jobs:
        text, _ = await recognize(job.audio, language)
        if text:
            segments.append({"start": round(job.start / SAMPLE_RATE, 3), "end": round(job.end / SAMPLE_RATE, 3), "text": text})
    return {
        "text": " ".join(s["text"] for s in segments),
        "segments": segments,
        "language": language,
        "duration": round(audio.size / SAMPLE_RATE, 3),
    }


@app.websocket("/ws")
async def ws_transcribe(ws: WebSocket) -> None:
    await ws.accept()
    segmenter = Segmenter(max_utterance_s=MAX_UTTERANCE_S)
    language: str | None = None
    pending: set[asyncio.Task] = set()
    connected = True

    async def send(msg: dict) -> None:
        nonlocal connected
        if not connected:
            return
        try:
            await ws.send_json(msg)
        except (WebSocketDisconnect, RuntimeError):
            connected = False

    async def run(job: Job) -> None:
        if not connected or language is None:
            return
        try:
            text, _ = await recognize(job.audio, language)
        except Exception as exc:  # noqa: BLE001
            log.exception("recognition failed")
            await send({"type": "error", "message": f"IndicConformer failed: {exc}"})
            return
        if text:
            msg = {"type": job.kind, "text": text}
            if job.kind == "final":
                msg.update(language=language, start=round(job.start / SAMPLE_RATE, 3), end=round(job.end / SAMPLE_RATE, 3))
            await send(msg)

    def schedule(job: Job) -> None:
        # Partials are best effort: skip one while any job is queued or running; finals always run, in order.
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
                language = data.get("language")
                if language not in LANGUAGES:
                    await send({"type": "error", "message": "IndicConformer needs one language: " + ", ".join(LANGUAGES)})
                    language = None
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

    uvicorn.run(app, host="0.0.0.0", port=int(os.getenv("PORT", "8002")))
