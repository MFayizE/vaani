/**
 * Language registry: one source of truth for the API, the engines and the UI (served via /api/config).
 *
 * Codes are BCP-47. Each engine lists the code it uses for a language, or omits the language when it
 * cannot transcribe it. Engine support comes from each engine's documentation:
 *   gemini  - Gemini Live transcription supported-languages table (gemini-3.5-transcribe-live)
 *   whisper - Whisper's tokenizer language list
 *   indic   - AI4Bharat IndicConformer-600M-Multi (all 22 scheduled languages of India)
 */
export type EngineId = 'gemini' | 'whisper' | 'indic';

export interface Language {
  code: string;
  name: string;
  /** The language's own name, in its own script. */
  native: string;
  /** Engine-specific codes; a missing engine means "not supported". */
  engines: Partial<Record<EngineId, string>>;
}

export interface EngineCaps {
  /** Can detect the language itself when none is given. */
  autoDetect: boolean;
  /** Accepts several language hints at once (code-mixed speech, e.g. Hindi + English). */
  multiLanguage: boolean;
}

export const ENGINE_CAPS: Record<EngineId, EngineCaps> = {
  gemini: { autoDetect: true, multiLanguage: true },
  whisper: { autoDetect: true, multiLanguage: false },
  indic: { autoDetect: false, multiLanguage: false },
};

const l = (code: string, name: string, native: string, engines: Language['engines']): Language => ({ code, name, native, engines });

/** English first, then the 22 scheduled languages of India in alphabetical order. */
export const LANGUAGES: Language[] = [
  l('en-IN', 'English (India)', 'English', { gemini: 'en-IN', whisper: 'en' }),
  l('as-IN', 'Assamese', 'অসমীয়া', { gemini: 'as-IN', whisper: 'as', indic: 'as' }),
  l('bn-IN', 'Bengali', 'বাংলা', { gemini: 'bn-IN', whisper: 'bn', indic: 'bn' }),
  l('brx-IN', 'Bodo', 'बड़ो', { indic: 'brx' }),
  l('doi-IN', 'Dogri', 'डोगरी', { indic: 'doi' }),
  l('gu-IN', 'Gujarati', 'ગુજરાતી', { gemini: 'gu-IN', whisper: 'gu', indic: 'gu' }),
  l('hi-IN', 'Hindi', 'हिन्दी', { gemini: 'hi-IN', whisper: 'hi', indic: 'hi' }),
  l('kn-IN', 'Kannada', 'ಕನ್ನಡ', { gemini: 'kn-IN', whisper: 'kn', indic: 'kn' }),
  l('ks-IN', 'Kashmiri', 'کٲشُر', { indic: 'ks' }),
  l('kok-IN', 'Konkani', 'कोंकणी', { indic: 'kok' }),
  l('mai-IN', 'Maithili', 'मैथिली', { indic: 'mai' }),
  l('ml-IN', 'Malayalam', 'മലയാളം', { gemini: 'ml-IN', whisper: 'ml', indic: 'ml' }),
  l('mni-IN', 'Manipuri', 'মৈতৈলোন্', { indic: 'mni' }),
  l('mr-IN', 'Marathi', 'मराठी', { gemini: 'mr-IN', whisper: 'mr', indic: 'mr' }),
  l('ne-NP', 'Nepali', 'नेपाली', { gemini: 'ne-NP', whisper: 'ne', indic: 'ne' }),
  l('or-IN', 'Odia', 'ଓଡ଼ିଆ', { gemini: 'or-IN', indic: 'or' }),
  l('pa-IN', 'Punjabi', 'ਪੰਜਾਬੀ', { gemini: 'pa-IN', whisper: 'pa', indic: 'pa' }),
  l('sa-IN', 'Sanskrit', 'संस्कृतम्', { whisper: 'sa', indic: 'sa' }),
  l('sat-IN', 'Santali', 'ᱥᱟᱱᱛᱟᱲᱤ', { indic: 'sat' }),
  l('sd-IN', 'Sindhi', 'سنڌي', { gemini: 'sd-Arab-IN', whisper: 'sd', indic: 'sd' }),
  l('ta-IN', 'Tamil', 'தமிழ்', { whisper: 'ta', indic: 'ta' }),
  l('te-IN', 'Telugu', 'తెలుగు', { gemini: 'te-IN', whisper: 'te', indic: 'te' }),
  l('ur-IN', 'Urdu', 'اردو', { whisper: 'ur', indic: 'ur' }),
];

const BY_CODE = new Map(LANGUAGES.map((lang) => [lang.code, lang]));

export function findLanguage(code: string): Language | undefined {
  return BY_CODE.get(code);
}

export function isEngineId(name: string): name is EngineId {
  return name in ENGINE_CAPS;
}

export type Resolution = { ok: true; engineCodes: string[] } | { ok: false; message: string };

/**
 * Turns the user's language choice (registry codes; empty = auto-detect) into the codes an engine
 * understands, or explains why that engine cannot handle the choice.
 *   - unknown engines (test doubles) get the codes unchanged
 *   - engines without auto-detect need a language
 *   - single-language engines given a mix: Whisper falls back to auto-detect (it copes with mixing
 *     better that way), others use the first language
 */
export function resolveLanguages(engine: string, codes: string[]): Resolution {
  if (!isEngineId(engine)) return { ok: true, engineCodes: codes };
  const caps = ENGINE_CAPS[engine];

  const unknown = codes.filter((c) => !BY_CODE.has(c));
  if (unknown.length) return { ok: false, message: `Unknown language code: ${unknown.join(', ')}` };

  if (!codes.length) {
    return caps.autoDetect
      ? { ok: true, engineCodes: [] }
      : { ok: false, message: `${engineLabel(engine)} cannot detect the language. Pick one.` };
  }

  const unsupported = codes.map((c) => BY_CODE.get(c)!).filter((lang) => !lang.engines[engine]);
  if (unsupported.length) {
    return {
      ok: false,
      message: `${engineLabel(engine)} does not support ${unsupported.map((lang) => lang.name).join(' and ')}. Pick another engine or language.`,
    };
  }

  const mapped = codes.map((c) => BY_CODE.get(c)!.engines[engine]!);
  if (mapped.length > 1 && !caps.multiLanguage) {
    return engine === 'whisper' ? { ok: true, engineCodes: [] } : { ok: true, engineCodes: [mapped[0]] };
  }
  return { ok: true, engineCodes: mapped };
}

export function engineLabel(engine: string): string {
  return { gemini: 'Gemini Live', whisper: 'Whisper', indic: 'IndicConformer' }[engine] ?? engine;
}
