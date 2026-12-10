import { describe, expect, it } from 'vitest';
import { LANGUAGES, findLanguage, resolveLanguages } from '../src/languages.js';

describe('language registry', () => {
  it('covers English and all 22 scheduled languages of India, each with a unique code', () => {
    expect(LANGUAGES).toHaveLength(23);
    expect(new Set(LANGUAGES.map((l) => l.code)).size).toBe(23);
  });

  it('gives every Indian language at least one engine, and IndicConformer covers all 22', () => {
    const indian = LANGUAGES.filter((l) => l.code !== 'en-IN');
    expect(indian.every((l) => Object.keys(l.engines).length > 0)).toBe(true);
    expect(indian.every((l) => l.engines.indic)).toBe(true);
  });

  it('knows which engines support Tamil', () => {
    expect(Object.keys(findLanguage('ta-IN')!.engines).sort()).toEqual(['indic', 'whisper']);
  });
});

describe('resolveLanguages', () => {
  it('passes empty codes through as auto-detect for engines that can detect', () => {
    expect(resolveLanguages('gemini', [])).toEqual({ ok: true, engineCodes: [] });
    expect(resolveLanguages('whisper', [])).toEqual({ ok: true, engineCodes: [] });
  });

  it('requires a language for IndicConformer', () => {
    expect(resolveLanguages('indic', [])).toEqual({ ok: false, message: 'IndicConformer cannot detect the language. Pick one.' });
  });

  it('maps registry codes to engine codes', () => {
    expect(resolveLanguages('gemini', ['hi-IN', 'en-IN'])).toEqual({ ok: true, engineCodes: ['hi-IN', 'en-IN'] });
    expect(resolveLanguages('gemini', ['sd-IN'])).toEqual({ ok: true, engineCodes: ['sd-Arab-IN'] });
    expect(resolveLanguages('whisper', ['ta-IN'])).toEqual({ ok: true, engineCodes: ['ta'] });
    expect(resolveLanguages('indic', ['mni-IN'])).toEqual({ ok: true, engineCodes: ['mni'] });
  });

  it('explains when an engine does not support a language', () => {
    expect(resolveLanguages('gemini', ['ta-IN'])).toEqual({
      ok: false,
      message: 'Gemini Live does not support Tamil. Pick another engine or language.',
    });
    expect(resolveLanguages('indic', ['en-IN'])).toMatchObject({ ok: false });
  });

  it('handles a mix on single-language engines', () => {
    // Whisper copes with code-mixing better on auto-detect; others use the first language.
    expect(resolveLanguages('whisper', ['hi-IN', 'en-IN'])).toEqual({ ok: true, engineCodes: [] });
    expect(resolveLanguages('indic', ['hi-IN', 'mr-IN'])).toEqual({ ok: true, engineCodes: ['hi'] });
  });

  it('rejects unknown codes and leaves unknown engines (test doubles) alone', () => {
    expect(resolveLanguages('gemini', ['xx-YY'])).toEqual({ ok: false, message: 'Unknown language code: xx-YY' });
    expect(resolveLanguages('mock', ['anything'])).toEqual({ ok: true, engineCodes: ['anything'] });
  });
});
