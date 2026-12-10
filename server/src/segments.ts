import type { Segment } from './repository.js';

/**
 * Sentence boundaries for the scripts Vaani handles: Latin . ! ?, Devanagari danda । and double danda ॥,
 * Urdu full stop ۔ and Arabic question mark ؟. A boundary needs whitespace (or the end) after it, so
 * "10.30", "Q3.5" and "e.g." inside a word stay intact.
 */
const SENTENCE_END = /(?<=[.!?।॥۔؟])\s+/u;

export function splitSentences(text: string): string[] {
  return text
    .split(SENTENCE_END)
    .map((s) => s.trim())
    .filter(Boolean);
}

/**
 * Splits one timed utterance into sentence-level segments, sharing its time span in proportion to each
 * sentence's length (spaces ignored). Engines often finalize a whole turn at once (Gemini Live), which
 * would make one long subtitle; this keeps cues short. The split times are estimates.
 */
export function splitSegment(seg: Segment): Segment[] {
  const sentences = splitSentences(seg.text);
  if (sentences.length <= 1) return [{ ...seg, text: seg.text.trim() }];
  const weights = sentences.map((s) => Math.max(1, s.replace(/\s+/g, '').length));
  const total = weights.reduce((a, b) => a + b, 0);
  const span = Math.max(0, seg.endMs - seg.startMs);
  let cursor = seg.startMs;
  let used = 0;
  return sentences.map((text, i) => {
    used += weights[i];
    const end = i === sentences.length - 1 ? seg.endMs : seg.startMs + Math.round((span * used) / total);
    const out = { ...seg, text, startMs: cursor, endMs: end };
    cursor = end;
    return out;
  });
}
