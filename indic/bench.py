"""Benchmark: load time, memory and real-time factor on WAV clips.   python bench.py clip.wav:hi other.wav:ta"""

import resource
import sys
import time
import wave

import numpy as np

t0 = time.time()
from engine import IndicConformer  # noqa: E402

model = IndicConformer()
print(f"load {time.time() - t0:.1f}s, rss {resource.getrusage(resource.RUSAGE_SELF).ru_maxrss / 1024:.0f} MB")

for spec in sys.argv[1:]:
    path, lang = spec.rsplit(":", 1)
    with wave.open(path) as w:
        assert w.getframerate() == 16000 and w.getnchannels() == 1, "16 kHz mono expected"
        audio = np.frombuffer(w.readframes(w.getnframes()), dtype="<i2").astype(np.float32) / 32768.0
    for run in range(2):  # the first run includes warm-up
        t = time.time()
        text, words = model.transcribe(audio, lang)
        took = time.time() - t
    dur = audio.size / 16000
    print(f"[{lang}] {dur:.1f}s audio, {took:.2f}s decode, RTF {took / dur:.2f}")
    print(f"   {text}")
    print(f"   words: {[(w.text, round(w.start, 2), round(w.end, 2)) for w in words[:4]]}")
print(f"peak rss {resource.getrusage(resource.RUSAGE_SELF).ru_maxrss / 1024:.0f} MB")
