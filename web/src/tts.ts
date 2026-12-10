/**
 * Text-to-speech with the browser's built-in Web Speech API: free, no key, works offline on most OSes.
 * The voice follows the transcript's language when known, otherwise the script of the text.
 * Which Indian-language voices exist depends on the OS and browser.
 */
export function canSpeak(): boolean {
  return typeof window !== 'undefined' && 'speechSynthesis' in window;
}

/** First Unicode block that appears in the text, mapped to a BCP-47 language. */
const SCRIPTS: [RegExp, string][] = [
  [/[ऀ-ॿ]/, 'hi-IN'], // Devanagari
  [/[ঀ-৿]/, 'bn-IN'], // Bengali-Assamese
  [/[਀-੿]/, 'pa-IN'], // Gurmukhi
  [/[઀-૿]/, 'gu-IN'], // Gujarati
  [/[଀-୿]/, 'or-IN'], // Odia
  [/[஀-௿]/, 'ta-IN'], // Tamil
  [/[ఀ-౿]/, 'te-IN'], // Telugu
  [/[ಀ-೿]/, 'kn-IN'], // Kannada
  [/[ഀ-ൿ]/, 'ml-IN'], // Malayalam
  [/[؀-ۿ]/, 'ur-IN'], // Arabic script (Urdu, Sindhi, Kashmiri)
];

export function guessLanguage(text: string): string {
  return SCRIPTS.find(([re]) => re.test(text))?.[1] ?? 'en-IN';
}

/** language: a stored code list such as "ta-IN" or "hi-IN,en-IN"; "auto" or null falls back to the script. */
export function speak(text: string, language?: string | null, onEnd?: () => void): void {
  if (!canSpeak()) return;
  window.speechSynthesis.cancel();
  const first = language && language !== 'auto' ? language.split(',')[0] : '';
  const lang = first || guessLanguage(text);
  const utterance = new SpeechSynthesisUtterance(text);
  utterance.lang = lang;
  const voices = window.speechSynthesis.getVoices();
  const voice = voices.find((v) => v.lang === lang) ?? voices.find((v) => v.lang.startsWith(lang.split('-')[0]));
  if (voice) utterance.voice = voice;
  utterance.onend = () => onEnd?.();
  utterance.onerror = () => onEnd?.();
  window.speechSynthesis.speak(utterance);
}

export function stopSpeaking(): void {
  if (canSpeak()) window.speechSynthesis.cancel();
}
