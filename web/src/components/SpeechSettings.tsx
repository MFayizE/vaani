import { useEffect, useMemo, useState } from 'react';
import type { AppConfig, LanguageInfo } from '../api';

const STORAGE_KEY = 'vaani.speech-settings';

interface Stored {
  provider?: string;
  fileProvider?: string;
  language?: string;
  mixed?: boolean;
}

function load(): Stored {
  try {
    return JSON.parse(localStorage.getItem(STORAGE_KEY) ?? '{}') as Stored;
  } catch {
    return {};
  }
}

function save(value: Stored): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(value));
  } catch {
    // Private mode or storage disabled: settings just are not remembered.
  }
}

export interface SpeechSettings {
  provider: string;
  setProvider: (p: string) => void;
  /** "auto" or a language code from the registry. */
  language: string;
  setLanguage: (code: string) => void;
  mixed: boolean;
  setMixed: (on: boolean) => void;
  /** Whether "mixed with English" applies to the current engine and language. */
  canMix: boolean;
  /** Codes to send to the server: [] = auto-detect. */
  codes: string[];
  /** Why an engine cannot handle the current language, or null if it can. */
  engineProblem: (engine: string) => string | null;
  ready: boolean;
}

/**
 * Language + engine choice shared by live recording and file upload, remembered per browser.
 * In "file" mode, engines that only stream (no file support) are not offered.
 */
export function useSpeechSettings(config: AppConfig | null, mode: 'live' | 'file' = 'live'): SpeechSettings {
  const initial = useMemo(load, []);
  // Live and upload pages remember their own engine; the language choice is shared.
  const providerKey = mode === 'file' ? 'fileProvider' : 'provider';
  const [provider, setProviderState] = useState((initial as Record<string, string | undefined>)[providerKey] ?? '');
  const [language, setLanguageState] = useState(initial.language ?? 'auto');
  const [mixed, setMixed] = useState(initial.mixed ?? false);

  const languages = useMemo(() => new Map((config?.languages ?? []).map((l) => [l.code, l])), [config]);

  const engineProblem = (engine: string, lang = language): string | null => {
    const info = config?.engines[engine];
    if (!info) return null; // unknown engine (custom build): let the server decide
    if (mode === 'file' && !info.files) return 'live only';
    if (lang === 'auto') return info.autoDetect ? null : 'needs a language';
    const l = languages.get(lang);
    if (!l) return null;
    return l.engines.includes(engine) ? null : `no ${l.name.replace(/ \(India\)$/, '')}`;
  };

  // Keep the engine valid for the chosen language: fall back to the first engine that can handle it.
  useEffect(() => {
    if (!config?.providers.length) return;
    const valid = (p: string) => config.providers.includes(p) && !engineProblem(p);
    if (valid(provider)) return;
    const preferred = config.defaultProvider && valid(config.defaultProvider) ? config.defaultProvider : config.providers.find(valid);
    setProviderState(preferred ?? config.defaultProvider ?? config.providers[0]);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [config, language, provider]);

  // Drop a remembered language the server no longer lists.
  useEffect(() => {
    if (config && language !== 'auto' && !languages.has(language)) setLanguageState('auto');
  }, [config, language, languages]);

  useEffect(() => save({ ...load(), [providerKey]: provider, language, mixed }), [provider, language, mixed, providerKey]);

  const canMix = language !== 'auto' && language !== 'en-IN' && !!config?.engines[provider]?.multiLanguage;
  const codes = language === 'auto' ? [] : canMix && mixed ? [language, 'en-IN'] : [language];

  return {
    provider,
    setProvider: setProviderState,
    language,
    setLanguage: setLanguageState,
    mixed,
    setMixed,
    canMix,
    codes,
    engineProblem: (engine) => engineProblem(engine),
    ready: !!config?.providers.length,
  };
}

function languageLabel(l: LanguageInfo): string {
  return l.native && l.native !== l.name && l.native !== 'English' ? `${l.name} · ${l.native}` : l.name;
}

export function SpeechSettingsFields({ config, settings, disabled }: { config: AppConfig | null; settings: SpeechSettings; disabled: boolean }) {
  const languages = config?.languages ?? [];
  const indian = languages.filter((l) => l.code !== 'en-IN');
  const english = languages.filter((l) => l.code === 'en-IN');
  const usable = (l: LanguageInfo) => l.engines.length > 0;

  return (
    <>
      <label className="field">
        <span className="field-label">Language</span>
        <select value={settings.language} onChange={(e) => settings.setLanguage(e.target.value)} disabled={disabled || !config}>
          <option value="auto">Auto-detect</option>
          {english.map((l) => (
            <option key={l.code} value={l.code} disabled={!usable(l)}>
              {languageLabel(l)}
            </option>
          ))}
          <optgroup label="Indian languages">
            {indian.map((l) => (
              <option key={l.code} value={l.code} disabled={!usable(l)}>
                {languageLabel(l)}
                {usable(l) ? '' : ' (no engine configured)'}
              </option>
            ))}
          </optgroup>
        </select>
      </label>

      <label className="field">
        <span className="field-label">Engine</span>
        <select value={settings.provider} onChange={(e) => settings.setProvider(e.target.value)} disabled={disabled || !settings.ready}>
          {!settings.ready && <option value="">{config ? 'None configured' : 'Loading'}</option>}
          {config?.providers.map((p) => {
            const problem = settings.engineProblem(p);
            return (
              <option key={p} value={p} disabled={!!problem}>
                {config.engines[p]?.label ?? p}
                {problem ? ` (${problem})` : ''}
              </option>
            );
          })}
        </select>
      </label>

      {settings.canMix && (
        <label className="check">
          <input type="checkbox" checked={settings.mixed} onChange={(e) => settings.setMixed(e.target.checked)} disabled={disabled} />
          <span>Mixed with English</span>
        </label>
      )}
    </>
  );
}
