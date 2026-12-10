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

export interface TimedWord {
  /** Byte offsets of the word in the UTF-8 encoded transcript (as Gemini reports them). */
  startIndex: number;
  endIndex: number;
  startMs: number;
  endMs: number;
  speaker?: string | null;
}

const ENDS_SENTENCE = /[.!?।॥۔؟]["')\]]*$/u;

/**
 * Groups word timings into subtitle-sized segments. A segment ends at sentence punctuation, a pause
 * longer than maxGapMs, a change of speaker, or once it reaches maxSegmentMs. Segment text is sliced
 * from the transcript by byte offsets, so spacing and punctuation stay exactly as transcribed.
 */
export function wordsToSegments(text: string, words: TimedWord[], maxGapMs = 1000, maxSegmentMs = 12_000): Segment[] {
  const bytes = Buffer.from(text, 'utf8');
  const segments: Segment[] = [];
  let group: TimedWord[] = [];

  const flush = () => {
    if (!group.length) return;
    const first = group[0];
    const last = group[group.length - 1];
    const slice = bytes.subarray(first.startIndex, last.endIndex).toString('utf8').trim();
    if (slice) segments.push({ startMs: first.startMs, endMs: Math.max(first.startMs, last.endMs), text: slice, speaker: first.speaker ?? null });
    group = [];
  };

  for (const word of words) {
    const prev = group[group.length - 1];
    if (prev) {
      const gap = word.startMs - prev.endMs;
      const tooLong = word.endMs - group[0].startMs > maxSegmentMs;
      const newSpeaker = (word.speaker ?? null) !== (prev.speaker ?? null);
      if (gap > maxGapMs || tooLong || newSpeaker) flush();
    }
    group.push(word);
    const wordText = bytes.subarray(word.startIndex, word.endIndex).toString('utf8');
    if (ENDS_SENTENCE.test(wordText.trim())) flush();
  }
  flush();
  return segments;
}

/** Letters and digits only, lowercased: for comparing two transcripts of the same audio. */
function normalized(text: string): string {
  return text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');
}

/**
 * Chooses between a complete plain transcript and a timestamped one that may be truncated.
 *   - timed text covers >= 95% of the plain text: keep the word-timed segments and their text
 *   - otherwise: keep the plain text, and spread its sentences over the audio by length. The duration is the
 *     larger of the hint (WAV header or browser probe) and the last timed word, else ~0.4 s per word.
 */
export function reconcileTimed(
  plainText: string,
  timedText: string,
  timedSegments: Segment[],
  durationHintMs: number | null,
): { text: string; segments: Segment[]; durationMs: number | null } {
  const plain = plainText.trim();
  const timedEnd = timedSegments.length ? Math.max(...timedSegments.map((s) => s.endMs)) : 0;
  const durationMs = Math.max(durationHintMs ?? 0, timedEnd) || null;

  const plainLen = normalized(plain).length;
  if (timedSegments.length && (plainLen === 0 || normalized(timedText).length >= plainLen * 0.95)) {
    return { text: timedText.trim() || plain, segments: timedSegments, durationMs };
  }
  if (!plain) return { text: '', segments: [], durationMs };
  const words = plain.split(/\s+/).length;
  const span = durationMs ?? words * 400;
  return { text: plain, segments: splitSegment({ startMs: 0, endMs: span, text: plain }), durationMs };
}

/** Duration of a PCM WAV file from its header, or null for anything else. */
export function wavDurationMs(data: Buffer): number | null {
  if (data.length < 44 || data.toString('ascii', 0, 4) !== 'RIFF' || data.toString('ascii', 8, 12) !== 'WAVE') return null;
  let offset = 12;
  let byteRate = 0;
  while (offset + 8 <= data.length) {
    const id = data.toString('ascii', offset, offset + 4);
    const size = data.readUInt32LE(offset + 4);
    if (id === 'fmt ' && offset + 16 <= data.length) byteRate = data.readUInt32LE(offset + 16);
    if (id === 'data') {
      const bytes = Math.min(size, data.length - offset - 8);
      return byteRate ? Math.round((bytes / byteRate) * 1000) : null;
    }
    offset += 8 + size + (size % 2);
  }
  return null;
}

/** "1.400s" -> 1400 */
export function parseOffset(value: string | undefined): number {
  const n = Number.parseFloat((value ?? '').replace(/s$/, ''));
  return Number.isFinite(n) ? Math.round(n * 1000) : 0;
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
