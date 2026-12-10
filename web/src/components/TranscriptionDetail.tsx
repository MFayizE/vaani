import { useEffect, useState } from 'react';
import { ArrowLeft, Check, Copy, Languages, LoaderCircle, Pause, Play, Sparkles, X } from 'lucide-react';
import { api, ApiError, type AppConfig, type TranscriptionDetail as Detail } from '../api';
import { clock, engineName, fullDate, languageName, wordCount } from '../format';
import { canSpeak, speak, stopSpeaking } from '../tts';
import { ExportMenu } from './ExportMenu';

const ICON = { size: 16, strokeWidth: 1.5, 'aria-hidden': true } as const;

/** Engines label speakers with raw ids ("spk:0", "spk_2"); number them by order of appearance instead. */
function speakerNames(segments: { speaker: string | null }[]): Map<string, string> {
  const names = new Map<string, string>();
  for (const s of segments) if (s.speaker && !names.has(s.speaker)) names.set(s.speaker, `Speaker ${names.size + 1}`);
  return names;
}

function LanguageSelect({ config, value, onChange, disabled, label }: { config: AppConfig | null; value: string; onChange: (v: string) => void; disabled: boolean; label: string }) {
  return (
    <select aria-label={label} value={value} onChange={(e) => onChange(e.target.value)} disabled={disabled} className="select-sm">
      {(config?.languages ?? []).map((l) => (
        <option key={l.code} value={l.code}>
          {l.name}
          {l.native && l.native !== 'English' && l.native !== l.name ? ` · ${l.native}` : ''}
        </option>
      ))}
    </select>
  );
}

/** One transcription: timestamped segments, AI summary and translations, playback, copy and export. */
export function TranscriptionDetail({ id, config }: { id: number; config: AppConfig | null }) {
  const [item, setItem] = useState<Detail | null>(null);
  const [error, setError] = useState('');
  const [speaking, setSpeaking] = useState(false);
  const [copied, setCopied] = useState(false);
  /** "" = original; otherwise a translation's language code. */
  const [view, setView] = useState('');
  const [summaryLang, setSummaryLang] = useState('en-IN');
  const [translateLang, setTranslateLang] = useState('hi-IN');
  const [busy, setBusy] = useState<'summary' | 'translate' | null>(null);
  const [aiError, setAiError] = useState('');

  useEffect(() => {
    api.get(id).then(
      (t) => {
        setItem(t);
        if (t.summaryLanguage) setSummaryLang(t.summaryLanguage);
        document.title = `${t.title} · Vaani`;
      },
      (err) => setError(err instanceof ApiError && err.status === 404 ? 'This transcription does not exist. It may have been deleted.' : (err as Error).message),
    );
    return () => stopSpeaking();
  }, [id]);

  const translation = item?.translations.find((t) => t.language === view) ?? null;
  const shownText = translation?.text ?? item?.text ?? '';
  const shownLanguage = translation ? translation.language : (item?.language ?? null);
  const segments = item
    ? item.segments.map((s, i) => ({ ...s, text: translation && translation.segments.length === item.segments.length ? translation.segments[i] : s.text }))
    : [];
  const showSegments = segments.length > 0 && (!translation || translation.segments.length === item!.segments.length);
  const speakers = speakerNames(item?.segments ?? []);
  const aiEnabled = !!config?.ai.enabled;

  async function copy() {
    try {
      await navigator.clipboard.writeText(shownText);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      setError('Could not copy. Select the text and copy it manually.');
    }
  }

  async function summarize() {
    if (!item) return;
    setBusy('summary');
    setAiError('');
    try {
      const updated = await api.summarize(item.id, summaryLang);
      setItem({ ...item, ...updated });
      document.title = `${updated.title} · Vaani`;
    } catch (err) {
      setAiError((err as Error).message);
    } finally {
      setBusy(null);
    }
  }

  async function translate() {
    if (!item) return;
    setBusy('translate');
    setAiError('');
    try {
      const t = await api.translate(item.id, translateLang);
      setItem({ ...item, translations: [...item.translations.filter((x) => x.language !== t.language), t] });
      setView(t.language);
    } catch (err) {
      setAiError((err as Error).message);
    } finally {
      setBusy(null);
    }
  }

  async function removeTranslation(language: string) {
    if (!item) return;
    try {
      await api.removeTranslation(item.id, language);
    } catch (err) {
      if (!(err instanceof ApiError && err.status === 404)) return setAiError((err as Error).message);
    }
    setItem({ ...item, translations: item.translations.filter((t) => t.language !== language) });
    if (view === language) setView('');
  }

  return (
    <div className="page">
      <a className="back-link" href="#/history">
        <ArrowLeft {...ICON} />
        History
      </a>

      {error && (
        <div className="notice is-error" role="alert">
          {error}
        </div>
      )}

      {!item && !error && (
        <div className="empty">
          <LoaderCircle {...ICON} className="spin" />
          <p>Loading</p>
        </div>
      )}

      {item && (
        <>
          <header className="page-head page-head-row">
            <div className="min-w-0">
              <h1 dir="auto">{item.title}</h1>
              <p className="lede meta-line">
                <span>{fullDate(item.createdAt)}</span>
                <span>{engineName(item.provider)}</span>
                <span>{languageName(item.language)}</span>
                {item.durationMs != null && <span className="num">{clock(item.durationMs)}</span>}
                <span>{wordCount(item.text)} words</span>
              </p>
            </div>
            <div className="btn-row">
              {canSpeak() && (
                <button
                  type="button"
                  className="btn"
                  onClick={() => {
                    if (speaking) {
                      stopSpeaking();
                      setSpeaking(false);
                    } else {
                      setSpeaking(true);
                      speak(shownText, shownLanguage, () => setSpeaking(false));
                    }
                  }}
                >
                  {speaking ? <Pause {...ICON} /> : <Play {...ICON} />}
                  {speaking ? 'Stop' : 'Play'}
                </button>
              )}
              <button type="button" className="btn" onClick={copy}>
                {copied ? <Check {...ICON} /> : <Copy {...ICON} />}
                {copied ? 'Copied' : 'Copy'}
              </button>
              <ExportMenu id={item.id} lang={view || undefined} />
            </div>
          </header>

          <div className="detail-layout">
            <section className="panel" aria-labelledby="transcript-heading">
              <div className="panel-head">
                <h2 id="transcript-heading" className="panel-title">
                  Transcript
                </h2>
                {item.translations.length > 0 && (
                  <div className="view-tabs" role="tablist" aria-label="Transcript language">
                    <button type="button" role="tab" aria-selected={view === ''} className="view-tab" onClick={() => setView('')}>
                      Original
                    </button>
                    {item.translations.map((t) => (
                      <span key={t.language} className="view-tab-wrap">
                        <button type="button" role="tab" aria-selected={view === t.language} className="view-tab" onClick={() => setView(t.language)}>
                          {languageName(t.language)}
                        </button>
                        <button
                          type="button"
                          className="view-tab-remove"
                          onClick={() => removeTranslation(t.language)}
                          aria-label={`Remove ${languageName(t.language)} translation`}
                          title="Remove translation"
                        >
                          <X size={12} strokeWidth={1.5} aria-hidden />
                        </button>
                      </span>
                    ))}
                  </div>
                )}
              </div>
              {showSegments ? (
                <ol className="segments">
                  {segments.map((s, i) => (
                    <li key={i} className="segment">
                      <span className="segment-time num">{clock(s.startMs)}</span>
                      <div className="min-w-0">
                        {s.speaker && (i === 0 || segments[i - 1].speaker !== s.speaker) && <span className="speaker">{speakers.get(s.speaker)}</span>}
                        <p dir="auto">{s.text}</p>
                      </div>
                    </li>
                  ))}
                </ol>
              ) : (
                <p className="detail-text" dir="auto">
                  {shownText}
                </p>
              )}
            </section>

            {aiEnabled && (
              <aside className="side">
                <section className="panel" aria-labelledby="ai-heading">
                  <h2 id="ai-heading" className="panel-title">
                    Summary
                  </h2>
                  {item.summary ? (
                    <div className="summary">
                      <p dir="auto">{item.summary}</p>
                      {!!item.actionItems?.length && (
                        <>
                          <h3 className="summary-subhead">Action items</h3>
                          <ul className="action-items">
                            {item.actionItems.map((a, i) => (
                              <li key={i} dir="auto">
                                {a}
                              </li>
                            ))}
                          </ul>
                        </>
                      )}
                    </div>
                  ) : (
                    <p className="muted-text">A short summary, action items and a better title, written by {config?.ai.model ?? 'Gemini'}.</p>
                  )}
                  <div className="ai-row">
                    <LanguageSelect config={config} value={summaryLang} onChange={setSummaryLang} disabled={!!busy} label="Summary language" />
                    <button type="button" className="btn" onClick={summarize} disabled={!!busy}>
                      {busy === 'summary' ? <LoaderCircle {...ICON} className="spin" /> : <Sparkles {...ICON} />}
                      {item.summary ? 'Redo' : 'Summarize'}
                    </button>
                  </div>
                </section>

                <section className="panel" aria-labelledby="translate-heading">
                  <h2 id="translate-heading" className="panel-title">
                    Translate
                  </h2>
                  <p className="muted-text">Keeps the timestamps, so you can download translated subtitles.</p>
                  <div className="ai-row">
                    <LanguageSelect config={config} value={translateLang} onChange={setTranslateLang} disabled={!!busy} label="Translate to" />
                    <button type="button" className="btn" onClick={translate} disabled={!!busy}>
                      {busy === 'translate' ? <LoaderCircle {...ICON} className="spin" /> : <Languages {...ICON} />}
                      Translate
                    </button>
                  </div>
                </section>

                {aiError && (
                  <div className="notice is-error" role="alert">
                    {aiError}
                  </div>
                )}
              </aside>
            )}
          </div>
        </>
      )}
    </div>
  );
}
