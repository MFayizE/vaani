import { describe, expect, it } from 'vitest';
import { splitSegment, splitSentences } from '../src/segments.js';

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
