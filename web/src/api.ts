export interface Transcription {
  id: number;
  title: string;
  text: string;
  language: string | null;
  provider: string;
  durationMs: number | null;
  createdAt: string;
  updatedAt: string;
}

export interface Segment {
  startMs: number;
  endMs: number;
  text: string;
  speaker: string | null;
}

export interface TranscriptionDetail extends Transcription {
  segments: Segment[];
}

export const EXPORT_FORMATS = [
  { format: 'txt', label: 'Plain text', ext: '.txt' },
  { format: 'md', label: 'Markdown', ext: '.md' },
  { format: 'srt', label: 'Subtitles (SRT)', ext: '.srt' },
  { format: 'vtt', label: 'Subtitles (WebVTT)', ext: '.vtt' },
  { format: 'json', label: 'JSON', ext: '.json' },
] as const;

export function exportUrl(id: number, format: string): string {
  return `/api/transcriptions/${id}/export?format=${format}`;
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
};

export function liveSocketUrl(): string {
  const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
  return `${proto}//${location.host}/ws/transcribe`;
}
