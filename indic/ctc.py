"""Greedy CTC decoding into words with timings. Pure Python, so it can be tested without the model."""

from __future__ import annotations

from dataclasses import dataclass

WORD_START = "▁"  # SentencePiece marks the first piece of each word with "▁"


@dataclass
class Word:
    text: str
    start: float
    end: float


def ctc_words(path: list[int], vocab: list[str], blank: int, frame_s: float) -> list[Word]:
    """path: the argmax token per encoder frame. Merges repeats, drops blanks and joins pieces into words."""
    tokens: list[tuple[str, int, int]] = []
    current, start = None, 0
    for f, tok in enumerate([*path, blank]):
        if tok != current:
            if current is not None and current != blank:
                tokens.append((vocab[current], start, f))
            current, start = tok, f

    words: list[Word] = []
    for piece, f0, f1 in tokens:
        text = piece.replace(WORD_START, "")
        if piece.startswith(WORD_START) or not words:
            words.append(Word(text, f0 * frame_s, f1 * frame_s))
        else:
            words[-1].text += text
            words[-1].end = f1 * frame_s
    return [w for w in words if w.text]
