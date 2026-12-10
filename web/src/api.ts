export interface Transcription {
  id: number;
  title: string;
  text: string;
  language: string | null;
  provider: string;
  durationMs: number | null;
  createdAt: string;
  updatedAt: string;
  summary: string | null;
  actionItems: string[] | null;
  summaryLanguage: string | null;
}

export interface Translation {
  language: string;
  text: string;
  /** Translated text per segment, same order as the transcription's segments; empty without segments. */
  segments: string[];
  createdAt: string;
}

export interface Segment {
  startMs: number;
  endMs: number;
  text: string;
  speaker: string | null;
}

export interface TranscriptionDetail extends Transcription {
  segments: Segment[];
  translations: Translation[];
}

export const EXPORT_FORMATS = [
  { format: 'txt', label: 'Plain text', ext: '.txt' },
  { format: 'md', label: 'Markdown', ext: '.md' },
  { format: 'srt', label: 'Subtitles (SRT)', ext: '.srt' },
  { format: 'vtt', label: 'Subtitles (WebVTT)', ext: '.vtt' },
  { format: 'json', label: 'JSON', ext: '.json' },
] as const;

/** lang: a translation's language code, to export the translation instead of the original. */
export function exportUrl(id: number, format: string, lang?: string): string {
  return `/api/transcriptions/${id}/export?format=${format}${lang ? `&lang=${encodeURIComponent(lang)}` : ''}`;
}

export interface Page {
  items: Transcription[];
  total: number;
  limit: number;
  offset: number;
}

export interface EngineInfo {
  label: string;
  /** Can detect the language itself. */
  autoDetect: boolean;
  /** Accepts several language hints at once (code-mixed speech). */
  multiLanguage: boolean;
  /** Can transcribe uploaded files. */
  files: boolean;
  /** Can label speakers in uploaded files. */
  speakers: boolean;
}

export interface LanguageInfo {
  code: string;
  name: string;
  native: string;
  /** Configured engines that can transcribe this language. */
  engines: string[];
}

export interface AppConfig {
  providers: string[];
  defaultProvider: string | null;
  engines: Record<string, EngineInfo>;
  languages: LanguageInfo[];
  upload: { maxMb: number; extensions: string[] };
  ai: { enabled: boolean; model: string | null };
}

export class ApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
  }
}

async function http<T>(path: string, init?: RequestInit): Promise<T> {
  let res: Response;
  try {
    res = await fetch(path, {
      ...init,
      headers: init?.body ? { 'Content-Type': 'application/json' } : undefined,
    });
  } catch {
    throw new ApiError('Cannot reach the server. Check your connection', 0);
  }
  if (res.status === 204) return undefined as T;
  const body = await res.json().catch(() => ({}));
  if (!res.ok) {
    const detail = body.issues?.map((i: { path: string; message: string }) => `${i.path}: ${i.message}`).join(', ');
    throw new ApiError(detail || body.error || `Request failed (${res.status})`, res.status);
  }
  return body as T;
}

export const api = {
  config: () => http<AppConfig>('/api/config'),
  list: (params: { q?: string; limit: number; offset: number }) => {
    const qs = new URLSearchParams({ limit: String(params.limit), offset: String(params.offset) });
    if (params.q) qs.set('q', params.q);
    return http<Page>(`/api/transcriptions?${qs}`);
  },
  get: (id: number) => http<TranscriptionDetail>(`/api/transcriptions/${id}`),
  create: (data: { title?: string; text: string }) =>
    http<Transcription>('/api/transcriptions', { method: 'POST', body: JSON.stringify(data) }),
  update: (id: number, data: { title?: string; text?: string }) =>
    http<Transcription>(`/api/transcriptions/${id}`, { method: 'PATCH', body: JSON.stringify(data) }),
  remove: (id: number) => http<void>(`/api/transcriptions/${id}`, { method: 'DELETE' }),
  summarize: (id: number, language: string) =>
    http<Transcription>(`/api/transcriptions/${id}/summary`, { method: 'POST', body: JSON.stringify({ language }) }),
  translate: (id: number, language: string) =>
    http<Translation>(`/api/transcriptions/${id}/translations`, { method: 'POST', body: JSON.stringify({ language }) }),
  removeTranslation: (id: number, language: string) =>
    http<void>(`/api/transcriptions/${id}/translations/${encodeURIComponent(language)}`, { method: 'DELETE' }),
};

export interface UploadRequest {
  file: File;
  provider: string;
  languageCodes: string[];
  speakers: boolean;
  /** Length measured by the browser, if it could decode the file. */
  durationMs: number | null;
  onProgress: (fraction: number) => void;
}

/**
 * Uploads with XMLHttpRequest rather than fetch, because only XHR reports upload progress.
 * Returns the request so the caller can abort it.
 */
export function uploadAudio(req: UploadRequest): { promise: Promise<Transcription>; abort: () => void } {
  const xhr = new XMLHttpRequest();
  const promise = new Promise<Transcription>((resolve, reject) => {
    const form = new FormData();
    form.append('provider', req.provider);
    form.append('languageCodes', req.languageCodes.join(','));
    form.append('speakers', String(req.speakers));
    if (req.durationMs) form.append('durationMs', String(Math.round(req.durationMs)));
    form.append('file', req.file, req.file.name);
    xhr.open('POST', '/api/transcriptions/upload');
    xhr.responseType = 'json';
    xhr.upload.onprogress = (e) => e.lengthComputable && req.onProgress(e.loaded / e.total);
    xhr.onload = () => {
      const body = xhr.response ?? {};
      if (xhr.status === 201) resolve(body as Transcription);
      else reject(new ApiError(body.error ?? `Upload failed (${xhr.status})`, xhr.status));
    };
    xhr.onerror = () => reject(new ApiError('Cannot reach the server. Check your connection', 0));
    xhr.onabort = () => reject(new ApiError('Upload cancelled', -1));
    xhr.send(form);
  });
  return { promise, abort: () => xhr.abort() };
}

export function liveSocketUrl(): string {
  const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
  return `${proto}//${location.host}/ws/transcribe`;
}
