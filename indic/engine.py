"""IndicConformer-600M-Multi (AI4Bharat, MIT): speech recognition for all 22 scheduled languages of India.

A small, self-written loader instead of the model repo's `trust_remote_code` Python, so no downloaded code runs:
it loads the TorchScript preprocessor, the ONNX encoder and the CTC decoder, and decodes greedily with the
per-language vocabulary mask. CTC is the model's fast decoding path and also gives word timings
(one encoder frame = 80 ms). The approach follows the reference implementation in the model repository.
"""

from __future__ import annotations

import json
import os
import numpy as np
import onnxruntime as ort
import torch
from huggingface_hub import snapshot_download

from ctc import Word, ctc_words

REPO = "ai4bharat/indic-conformer-600m-multilingual"
# Pinned to the revision whose files were reviewed; override with INDIC_REVISION.
REVISION = os.getenv("INDIC_REVISION", "2a77d305038dfc502fd9464e7d028b90381976cb")
BLANK_ID = 256
FRAME_S = 0.08
SAMPLE_RATE = 16_000

LANGUAGES = [
    "as", "bn", "brx", "doi", "gu", "hi", "kn", "kok", "ks", "mai", "ml",
    "mni", "mr", "ne", "or", "pa", "sa", "sat", "sd", "ta", "te", "ur",
]


class IndicConformer:
    def __init__(self) -> None:
        # Only what the CTC path needs: skips the RNNT decoder heads and all Python files.
        path = snapshot_download(
            REPO,
            revision=REVISION,
            ignore_patterns=["assets/joint_*", "assets/rnnt_decoder*", "*.py", "*.md"],
        )
        assets = os.path.join(path, "assets")
        torch.set_num_threads(max(1, os.cpu_count() or 1))
        self.preprocessor = torch.jit.load(os.path.join(assets, "preprocessor.ts"), map_location="cpu")
        opts = ort.SessionOptions()
        opts.intra_op_num_threads = max(1, os.cpu_count() or 1)
        providers = ["CPUExecutionProvider"]
        self.encoder = ort.InferenceSession(os.path.join(assets, "encoder.onnx"), opts, providers=providers)
        self.ctc = ort.InferenceSession(os.path.join(assets, "ctc_decoder.onnx"), opts, providers=providers)
        with open(os.path.join(assets, "vocab.json"), encoding="utf-8") as f:
            self.vocab: dict[str, list[str]] = json.load(f)
        with open(os.path.join(assets, "language_masks.json"), encoding="utf-8") as f:
            self.masks: dict[str, list[int]] = json.load(f)

    def transcribe(self, audio: np.ndarray, language: str) -> tuple[str, list[Word]]:
        """audio: float32 mono in [-1, 1] at 16 kHz. Returns the text and word timings in seconds."""
        if language not in self.masks:
            raise ValueError(f"Unsupported language: {language}")
        if audio.size < SAMPLE_RATE // 10:
            return "", []
        wav = torch.from_numpy(np.ascontiguousarray(audio, dtype=np.float32)).unsqueeze(0)
        with torch.inference_mode():
            signal, length = self.preprocessor(input_signal=wav, length=torch.tensor([wav.shape[-1]]))
        outputs, lengths = self.encoder.run(
            ["outputs", "encoded_lengths"], {"audio_signal": signal.numpy(), "length": length.numpy()}
        )
        logits = self.ctc.run(["logprobs"], {"encoder_output": outputs})[0]
        logprobs = torch.from_numpy(logits[:, :, self.masks[language]]).log_softmax(dim=-1)
        frames = int(lengths[0])
        path = logprobs[0, :frames].argmax(dim=-1).tolist()
        words = ctc_words(path, self.vocab[language], BLANK_ID, FRAME_S)
        return " ".join(w.text for w in words), words
