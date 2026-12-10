import { describe, expect, it } from 'vitest';
import { parseOffset, reconcileTimed, splitSegment, splitSentences, wavDurationMs, wordsToSegments, type TimedWord } from '../src/segments.js';

/** Builds word timings for a text the way Gemini reports them: UTF-8 byte offsets plus times. */
function words(text: string, times: [number, number, string?][]): TimedWord[] {
  const bytes = Buffer.from(text, 'utf8');
  const out: TimedWord[] = [];
  let cursor = 0;
  for (const [i, token] of text.split(' ').entries()) {
    const start = bytes.indexOf(Buffer.from(token, 'utf8'), cursor);
    const end = start + Buffer.byteLength(token, 'utf8');
    cursor = end;
    out.push({ startIndex: start, endIndex: end, startMs: times[i][0], endMs: times[i][1], speaker: times[i][2] ?? null });
  }
  return out;
}

describe('wordsToSegments', () => {
  it('ends segments at sentence punctuation and slices text by byte offsets (Tamil)', () => {
    const text = 'வணக்கம். நாளை கூட்டம் இருக்கிறது.';
    const segs = wordsToSegments(text, words(text, [[0, 400], [1000, 1400], [1400, 1800], [1800, 2300]]));
    expect(segs).toEqual([
      { startMs: 0, endMs: 400, text: 'வணக்கம்.', speaker: null },
      { startMs: 1000, endMs: 2300, text: 'நாளை கூட்டம் இருக்கிறது.', speaker: null },
    ]);
  });

  it('breaks on long pauses, speaker changes and the length cap', () => {
    const text = 'a b c d e';
    const segs = wordsToSegments(
      text,
      words(text, [
        [0, 100, 'spk_1'],
        [200, 300, 'spk_1'],
        [2000, 2100, 'spk_1'], // 1.7 s pause
        [2200, 2300, 'spk_2'], // new speaker
        [2400, 20_000, 'spk_2'], // past the 12 s cap? only counted from segment start
      ]),
    );
    expect(segs.map((s) => [s.text, s.speaker])).toEqual([
      ['a b', 'spk_1'],
      ['c', 'spk_1'],
      ['d', 'spk_2'],
      ['e', 'spk_2'],
    ]);
  });

  it('returns nothing for no words', () => {
    expect(wordsToSegments('', [])).toEqual([]);
  });
});

describe('reconcileTimed', () => {
  const plain = 'Good morning team. Aaj ka agenda simple hai. Sabko slides kal tak bhejni hai.';
  const timedSegments = [
    { startMs: 0, endMs: 1400, text: 'Good morning team.', speaker: null },
    { startMs: 1400, endMs: 3200, text: 'Aaj ka agenda simple hai.', speaker: null },
    { startMs: 3200, endMs: 5600, text: 'Sabko slides kal tak bhejni hai.', speaker: null },
  ];

  it('keeps word timings when the timed transcript is complete', () => {
    const r = reconcileTimed(plain, plain, timedSegments, 6000);
    expect(r).toEqual({ text: plain, segments: timedSegments, durationMs: 6000 });
  });

  it('falls back to the full plain text spread over the duration when the timed one is truncated', () => {
    // What Gemini actually returned with word timestamps on a Hinglish clip: most sentences missing.
    const r = reconcileTimed(plain, 'Good morning team. सबको स्लाइड्स कल तक भेजनी है।', timedSegments.slice(0, 1), 12_000);
    expect(r.text).toBe(plain);
    expect(r.segments.map((s) => s.text)).toEqual(['Good morning team.', 'Aaj ka agenda simple hai.', 'Sabko slides kal tak bhejni hai.']);
    expect(r.segments[0].startMs).toBe(0);
    expect(r.segments.at(-1)!.endMs).toBe(12_000);
  });

  it('estimates the span when no duration is known', () => {
    const r = reconcileTimed('one two three four five', '', [], null);
    expect(r.segments).toEqual([{ startMs: 0, endMs: 2000, text: 'one two three four five' }]);
    expect(r.durationMs).toBeNull();
  });

  it('returns nothing for silence', () => {
    expect(reconcileTimed('  ', '', [], 3000)).toEqual({ text: '', segments: [], durationMs: 3000 });
  });
});

describe('wavDurationMs', () => {
  it('reads PCM WAV headers and ignores other formats', () => {
    const data = Buffer.alloc(32000);
    const h = Buffer.alloc(44);
    h.write('RIFF', 0);
    h.writeUInt32LE(36 + data.length, 4);
    h.write('WAVE', 8);
    h.write('fmt ', 12);
    h.writeUInt32LE(16, 16);
    h.writeUInt16LE(1, 20);
    h.writeUInt16LE(1, 22);
    h.writeUInt32LE(16000, 24);
    h.writeUInt32LE(32000, 28);
    h.writeUInt16LE(2, 32);
    h.writeUInt16LE(16, 34);
    h.write('data', 36);
    h.writeUInt32LE(data.length, 40);
    expect(wavDurationMs(Buffer.concat([h, data]))).toBe(1000);
    expect(wavDurationMs(Buffer.from('ID3 mp3 bytes here, not a wav file at all......'))).toBeNull();
  });
});

describe('parseOffset', () => {
  it('reads Gemini duration strings', () => {
    expect(parseOffset('1.400s')).toBe(1400);
    expect(parseOffset('0s')).toBe(0);
    expect(parseOffset(undefined)).toBe(0);
  });
});

describe('splitSentences', () => {
  it('splits on Latin, Devanagari and Urdu sentence ends', () => {
    expect(splitSentences('Good morning team. Aaj ka agenda simple hai! Ready?')).toEqual([
      'Good morning team.',
      'Aaj ka agenda simple hai!',
      'Ready?',
    ]);
    expect(splitSentences('नमस्ते। मेरा नाम राहुल है। ठीक है॥ हाँ')).toEqual(['नमस्ते।', 'मेरा नाम राहुल है।', 'ठीक है॥', 'हाँ']);
    expect(splitSentences('سلام۔ آپ کیسے ہیں؟ ٹھیک')).toEqual(['سلام۔', 'آپ کیسے ہیں؟', 'ٹھیک']);
  });

  it('keeps decimals, times and abbreviations inside a word', () => {
    expect(splitSentences('Meeting at 10.30 for Q3.5 review, e.g.today.')).toEqual(['Meeting at 10.30 for Q3.5 review, e.g.today.']);
  });
});

describe('splitSegment', () => {
  it('shares the span in proportion to sentence length', () => {
    const parts = splitSegment({ startMs: 1000, endMs: 4000, text: 'aaaa bbbb. cc.' });
    // weights 9 ("aaaabbbb.") and 3 ("cc.") of 12 over 3000 ms
    expect(parts).toEqual([
      { startMs: 1000, endMs: 3250, text: 'aaaa bbbb.' },
      { startMs: 3250, endMs: 4000, text: 'cc.' },
    ]);
  });

  it('leaves a single sentence unchanged and keeps other fields', () => {
    expect(splitSegment({ startMs: 0, endMs: 500, text: ' one ', speaker: 'spk_1' })).toEqual([
      { startMs: 0, endMs: 500, text: 'one', speaker: 'spk_1' },
    ]);
  });

  it('is contiguous and ends exactly at the original end', () => {
    const parts = splitSegment({ startMs: 100, endMs: 9999, text: 'A. B. C. D. E. F. G.' });
    expect(parts).toHaveLength(7);
    expect(parts[0].startMs).toBe(100);
    expect(parts.at(-1)!.endMs).toBe(9999);
    for (let i = 1; i < parts.length; i++) expect(parts[i].startMs).toBe(parts[i - 1].endMs);
  });
});
