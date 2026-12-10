import { useEffect, useState } from 'react';
import { ArrowLeft, Check, Copy, LoaderCircle, Pause, Play } from 'lucide-react';
import { api, ApiError, type AppConfig, type TranscriptionDetail as Detail } from '../api';
import { clock, engineName, fullDate, languageName, wordCount } from '../format';
import { canSpeak, speak, stopSpeaking } from '../tts';
import { ExportMenu } from './ExportMenu';

const ICON = { size: 16, strokeWidth: 1.5, 'aria-hidden': true } as const;

/** One transcription: timestamped segments, playback, copy and export. */
export function TranscriptionDetail({ id }: { id: number; config: AppConfig | null }) {
  const [item, setItem] = useState<Detail | null>(null);
  const [error, setError] = useState('');
  const [speaking, setSpeaking] = useState(false);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    api.get(id).then(
      (t) => {
        setItem(t);
        document.title = `${t.title} · Vaani`;
      },
      (err) => setError(err instanceof ApiError && err.status === 404 ? 'This transcription does not exist. It may have been deleted.' : (err as Error).message),
    );
    return () => stopSpeaking();
  }, [id]);

  async function copy() {
    if (!item) return;
    try {
      await navigator.clipboard.writeText(item.text);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      setError('Could not copy. Select the text and copy it manually.');
    }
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
                      speak(item.text, item.language, () => setSpeaking(false));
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
              <ExportMenu id={item.id} />
            </div>
          </header>

          <section className="panel" aria-labelledby="transcript-heading">
            <h2 id="transcript-heading" className="panel-title">
              Transcript
            </h2>
            {item.segments.length ? (
              <ol className="segments">
                {item.segments.map((s, i) => (
                  <li key={i} className="segment">
                    <span className="segment-time num">{clock(s.startMs)}</span>
                    <p dir="auto">{s.text}</p>
                  </li>
                ))}
              </ol>
            ) : (
              <p className="detail-text" dir="auto">
                {item.text}
              </p>
            )}
          </section>
        </>
      )}
    </div>
  );
}
