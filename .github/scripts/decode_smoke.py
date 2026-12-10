"""Decode check for a sidecar image, run in CI against the image as built.

Encodes a one-second tone in the formats people upload, then decodes each one the way the service does:
faster-whisper's own decoder for whisper, decode_file() for indic. Unit tests run on the CI runner's
Python, so they cannot catch an image that installs a library version the service code no longer works
with (faster-whisper 1.2.1 on PyAV 19 failed every file upload this way).

    docker run --rm -v "$PWD/.github/scripts:/smoke:ro" <image> python -B /smoke/decode_smoke.py whisper|indic
"""

from __future__ import annotations

import io
import math
import struct
import sys
import wave

sys.path.insert(0, "/app")  # the service's modules, as the image's WORKDIR holds them

import av  # noqa: E402
import numpy as np  # noqa: E402

TARGET_RATE = 16000
# (label, container format, encoder). WebM/Opus is what browsers record; the rest are common uploads.
FORMATS = [
    ("mp3", "mp3", "libmp3lame"),
    ("webm/opus", "webm", "libopus"),
    ("ogg/opus", "ogg", "libopus"),
    ("m4a/aac", "ipod", "aac"),
    ("flac", "flac", "flac"),
]


def tone_wav(seconds: float = 1.0, rate: int = 44100) -> bytes:
    samples = (int(12000 * math.sin(2 * math.pi * 440 * i / rate)) for i in range(int(seconds * rate)))
    buf = io.BytesIO()
    with wave.open(buf, "wb") as w:
        w.setnchannels(1)
        w.setsampwidth(2)
        w.setframerate(rate)
        w.writeframes(b"".join(struct.pack("<h", s) for s in samples))
    return buf.getvalue()


def transcode(wav: bytes, fmt: str, codec: str) -> bytes:
    out = io.BytesIO()
    with av.open(io.BytesIO(wav)) as src, av.open(out, "w", format=fmt) as dst:
        stream = dst.add_stream(codec, rate=48000 if codec == "libopus" else 44100)
        stream.layout = "mono"
        for frame in src.decode(audio=0):
            for packet in stream.encode(frame):
                dst.mux(packet)
        for packet in stream.encode(None):
            dst.mux(packet)
    return out.getvalue()


def decoder(service: str):
    if service == "whisper":
        import app  # noqa: F401  (fails if the service's own imports are broken)
        from faster_whisper.audio import decode_audio

        return lambda data: decode_audio(io.BytesIO(data), sampling_rate=TARGET_RATE)
    if service == "indic":
        from app import decode_file

        return decode_file
    raise SystemExit(f"unknown service {service!r}; expected whisper or indic")


def main() -> int:
    service = sys.argv[1] if len(sys.argv) > 1 else ""
    decode = decoder(service)
    print(f"{service}: Python {sys.version.split()[0]}, PyAV {av.__version__}, numpy {np.__version__}")

    wav = tone_wav()
    files = [("wav", wav)]
    for label, fmt, codec in FORMATS:
        try:
            files.append((label, transcode(wav, fmt, codec)))
        except Exception as err:  # an encoder missing from this PyAV build is not the service's problem
            print(f"  {label:<10} skipped, cannot encode here: {err}")

    failed = 0
    for label, data in files:
        try:
            audio = np.asarray(decode(data), dtype=np.float32)
            seconds = audio.size / TARGET_RATE
            rms = float(np.sqrt(np.mean(audio**2))) if audio.size else 0.0
            ok = 0.9 <= seconds <= 1.2 and rms > 0.05
            print(f"  {label:<10} {'ok  ' if ok else 'BAD '} {seconds:.2f} s, rms {rms:.2f}")
        except Exception as err:
            ok = False
            print(f"  {label:<10} FAIL {type(err).__name__}: {err}")
        failed += not ok
    return 1 if failed else 0


if __name__ == "__main__":
    sys.exit(main())
