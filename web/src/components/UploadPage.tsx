import { useEffect, useRef, useState, type DragEvent } from 'react';
import { FileAudio, LoaderCircle, Upload, X } from 'lucide-react';
import { ApiError, uploadAudio, type AppConfig, type Transcription } from '../api';
import { clock } from '../format';
import { SpeechSettingsFields, useSpeechSettings } from './SpeechSettings';

const ICON = { size: 16, strokeWidth: 1.5, 'aria-hidden': true } as const;

type Phase = { name: 'idle' } | { name: 'uploading'; fraction: number } | { name: 'transcribing' };

function formatSize(bytes: number): string {
  return bytes >= 1024 * 1024 ? `${(bytes / (1024 * 1024)).toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

/** Reads the duration from the file's metadata in the browser; null when the browser cannot decode it. */
function probeDuration(file: File): Promise<number | null> {
  return new Promise((resolve) => {
    const url = URL.createObjectURL(file);
    const audio = new Audio();
    const done = (value: number | null) => {
      URL.revokeObjectURL(url);
      resolve(value);
    };
    audio.preload = 'metadata';
    audio.onloadedmetadata = () => done(Number.isFinite(audio.duration) ? audio.duration * 1000 : null);
    audio.onerror = () => done(null);
    audio.src = url;
  });
}

export function UploadPage({ config, onSaved }: { config: AppConfig | null; onSaved: (t: Transcription) => void }) {
  const settings = useSpeechSettings(config, 'file');
  const [file, setFile] = useState<File | null>(null);
  const [durationMs, setDurationMs] = useState<number | null>(null);
  const [speakers, setSpeakers] = useState(false);
  const [phase, setPhase] = useState<Phase>({ name: 'idle' });
  const [error, setError] = useState('');
  const [dragging, setDragging] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const abortRef = useRef<(() => void) | null>(null);

  useEffect(() => () => abortRef.current?.(), []);

  const maxMb = config?.upload.maxMb ?? 25;
  const extensions = config?.upload.extensions ?? ['.mp3', '.wav', '.m4a', '.ogg', '.webm', '.flac'];
  const canSpeakers = !!config?.engines[settings.provider]?.speakers;
  const busy = phase.name !== 'idle';

  async function choose(f: File | undefined) {
    setError('');
    if (!f) return;
    const ext = f.name.includes('.') ? f.name.slice(f.name.lastIndexOf('.')).toLowerCase() : '';
    if (!extensions.includes(ext)) {
      setError(`That file type is not supported. Use ${extensions.join(', ')}.`);
      return;
    }
    if (f.size > maxMb * 1024 * 1024) {
      setError(`That file is ${formatSize(f.size)}; the limit is ${maxMb} MB. Trim or compress it, then try again.`);
      return;
    }
    setFile(f);
    setDurationMs(null);
    setDurationMs(await probeDuration(f));
  }

  async function submit() {
    if (!file) return;
    setError('');
    setPhase({ name: 'uploading', fraction: 0 });
    const { promise, abort } = uploadAudio({
      file,
      provider: settings.provider,
      languageCodes: settings.codes,
      speakers: canSpeakers && speakers,
      durationMs,
      onProgress: (fraction) => setPhase(fraction >= 1 ? { name: 'transcribing' } : { name: 'uploading', fraction }),
    });
    abortRef.current = abort;
    try {
      const saved = await promise;
      onSaved(saved);
      location.hash = `#/t/${saved.id}`;
    } catch (err) {
      if (!(err instanceof ApiError && err.status === -1)) setError((err as Error).message);
      setPhase({ name: 'idle' });
    } finally {
      abortRef.current = null;
    }
  }

  const onDrop = (e: DragEvent) => {
    e.preventDefault();
    setDragging(false);
    if (!busy) void choose(e.dataTransfer.files[0]);
  };

  return (
    <div className="page">
      <header className="page-head">
        <h1>Upload</h1>
        <p className="lede">Transcribe a recording you already have. Timestamps and subtitles come with it.</p>
      </header>

      <div className="record-layout">
        <section className="panel upload-panel" aria-labelledby="file-label">
          <h2 id="file-label" className="panel-title">
            Audio file
          </h2>
          <div
            className={`dropzone${dragging ? ' is-dragging' : ''}${file ? ' has-file' : ''}`}
            onDragOver={(e) => {
              e.preventDefault();
              if (!busy) setDragging(true);
            }}
            onDragLeave={() => setDragging(false)}
            onDrop={onDrop}
          >
            {file ? (
              <div className="file-chip">
                <FileAudio size={20} strokeWidth={1.5} aria-hidden />
                <div className="min-w-0">
                  <p className="file-name" dir="auto">
                    {file.name}
                  </p>
                  <p className="file-meta">
                    {formatSize(file.size)}
                    {durationMs != null && ` · ${clock(durationMs)}`}
                  </p>
                </div>
                {!busy && (
                  <button type="button" className="icon-btn" onClick={() => setFile(null)} aria-label="Remove file" title="Remove">
                    <X {...ICON} />
                  </button>
                )}
              </div>
            ) : (
              <>
                <Upload size={20} strokeWidth={1.5} aria-hidden />
                <p>
                  Drop an audio file here, or{' '}
                  <button type="button" className="link-btn" onClick={() => inputRef.current?.click()}>
                    browse
                  </button>
                </p>
                <p className="file-meta">
                  {extensions.join(' ')} · up to {maxMb} MB
                </p>
              </>
            )}
            <input
              ref={inputRef}
              type="file"
              accept={extensions.join(',')}
              hidden
              onChange={(e) => {
                void choose(e.target.files?.[0]);
                e.target.value = '';
              }}
            />
          </div>

          {error && (
            <div className="notice is-error" role="alert">
              {error}
            </div>
          )}

          {phase.name !== 'idle' && (
            <div className="progress" role="status" aria-live="polite">
              <div className="progress-row">
                <span>
                  {phase.name === 'uploading' ? `Uploading ${Math.round(phase.fraction * 100)}%` : 'Transcribing. Long files can take a minute or two.'}
                </span>
                <button type="button" className="btn btn-quiet" onClick={() => abortRef.current?.()}>
                  Cancel
                </button>
              </div>
              <div className="progress-track" aria-hidden>
                <div
                  className={`progress-bar${phase.name === 'transcribing' ? ' is-indeterminate' : ''}`}
                  style={phase.name === 'uploading' ? { transform: `scaleX(${phase.fraction})` } : undefined}
                />
              </div>
            </div>
          )}

          <div className="btn-row">
            <button
              type="button"
              className="btn btn-primary"
              onClick={submit}
              disabled={!file || busy || !settings.ready || !!settings.engineProblem(settings.provider)}
            >
              {busy ? <LoaderCircle {...ICON} className="spin" /> : <FileAudio {...ICON} />}
              {busy ? 'Working' : 'Transcribe file'}
            </button>
          </div>
        </section>

        <aside className="side">
          <section className="panel" aria-labelledby="upload-settings-label">
            <h2 id="upload-settings-label" className="panel-title">
              Settings
            </h2>
            <SpeechSettingsFields config={config} settings={settings} disabled={busy} />
            {canSpeakers && (
              <label className="check">
                <input type="checkbox" checked={speakers} onChange={(e) => setSpeakers(e.target.checked)} disabled={busy} />
                <span>Identify speakers</span>
              </label>
            )}
          </section>
        </aside>
      </div>
    </div>
  );
}
