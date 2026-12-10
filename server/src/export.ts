import type { Segment, Transcription } from './repository.js';

export const EXPORT_FORMATS = ['txt', 'md', 'json', 'srt', 'vtt'] as const;
export type ExportFormat = (typeof EXPORT_FORMATS)[number];

const CONTENT_TYPES: Record<ExportFormat, string> = {
  txt: 'text/plain; charset=utf-8',
  md: 'text/markdown; charset=utf-8',
  json: 'application/json; charset=utf-8',
  srt: 'application/x-subrip; charset=utf-8',
  vtt: 'text/vtt; charset=utf-8',
};

/** Extra fields shown in Markdown and JSON exports when present (AI summary etc.). */
export interface ExportExtras {
  summary?: string | null;
  actionItems?: string[] | null;
}

/**
 * Segments to export. Without timed segments (typed entries, edited text) the whole text becomes one cue
 * spanning the recording, or an estimate of ~0.4 s per word when the duration is unknown.
 */
export function cues(t: Transcription, segments: Segment[]): Segment[] {
  if (segments.length) return segments;
  const words = t.text.trim().split(/\s+/).filter(Boolean).length;
  const endMs = t.durationMs && t.durationMs > 0 ? t.durationMs : Math.max(1000, words * 400);
  return [{ startMs: 0, endMs, text: t.text }];
}

function pad(n: number, width = 2): string {
  return String(n).padStart(width, '0');
}

/** 3_723_456 -> "01:02:03,456" (SRT) or "01:02:03.456" (VTT). */
export function timestamp(ms: number, separator: ',' | '.'): string {
  const total = Math.max(0, Math.round(ms));
  const h = Math.floor(total / 3_600_000);
  const m = Math.floor((total % 3_600_000) / 60_000);
  const s = Math.floor((total % 60_000) / 1000);
  return `${pad(h)}:${pad(m)}:${pad(s)}${separator}${pad(total % 1000, 3)}`;
}

/** 83_000 -> "1:23"; 3_723_000 -> "1:02:03". */
export function clock(ms: number): string {
  const total = Math.max(0, Math.round(ms / 1000));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  return h ? `${h}:${pad(m)}:${pad(s)}` : `${m}:${pad(s)}`;
}

/** Subtitle cue text must not contain blank lines, which end a cue. */
function cueText(text: string): string {
  return text.replace(/\r/g, '').replace(/\n\s*\n+/g, '\n').trim();
}

export function render(format: ExportFormat, t: Transcription, segments: Segment[], extras: ExportExtras = {}): string {
  const list = cues(t, segments);
  switch (format) {
    case 'txt':
      return `${t.text.trim()}\n`;
    case 'srt':
      return list.map((c, i) => `${i + 1}\n${timestamp(c.startMs, ',')} --> ${timestamp(c.endMs, ',')}\n${cueText(c.text)}\n`).join('\n');
    case 'vtt':
      return `WEBVTT\n\n${list.map((c) => `${timestamp(c.startMs, '.')} --> ${timestamp(c.endMs, '.')}\n${cueText(c.text)}\n`).join('\n')}`;
    case 'json':
      return `${JSON.stringify({ ...t, ...cleanExtras(extras), segments }, null, 2)}\n`;
    case 'md': {
      const meta = [
        `- Recorded: ${t.createdAt}`,
        `- Language: ${t.language ?? 'auto'}`,
        `- Engine: ${t.provider}`,
        t.durationMs != null ? `- Duration: ${clock(t.durationMs)}` : null,
      ].filter(Boolean);
      const parts = [`# ${t.title}`, meta.join('\n')];
      if (extras.summary) parts.push(`## Summary\n\n${extras.summary.trim()}`);
      if (extras.actionItems?.length) parts.push(`## Action items\n\n${extras.actionItems.map((a) => `- [ ] ${a}`).join('\n')}`);
      const body = segments.length ? segments.map((s) => `**[${clock(s.startMs)}]** ${s.text}`).join('\n\n') : t.text.trim();
      parts.push(`## Transcript\n\n${body}`);
      return `${parts.join('\n\n')}\n`;
    }
  }
}

function cleanExtras(extras: ExportExtras): ExportExtras {
  return Object.fromEntries(Object.entries(extras).filter(([, v]) => v != null && !(Array.isArray(v) && !v.length)));
}

export function contentType(format: ExportFormat): string {
  return CONTENT_TYPES[format];
}

/**
 * Content-Disposition with an ASCII fallback name and the real (possibly non-Latin) title in filename*.
 * "मुझे kal tak report" -> filename="transcription-12.srt"; filename*=UTF-8''%E0%A4%AE...srt
 */
export function contentDisposition(t: Transcription, format: ExportFormat, suffix = ''): string {
  const titled =
    t.title
      .trim()
      .replace(/[\\/:*?"<>|\x00-\x1F]+/g, ' ')
      .replace(/\s+/g, ' ')
      .slice(0, 80)
      .replace(/[.\s]+$/, '') || `transcription-${t.id}`;
  // Translations get the language code appended, e.g. "Standup-ta-IN.srt".
  const base = suffix ? `${titled}-${suffix}` : titled;
  const ascii =
    base
      .replace(/[^A-Za-z0-9_-]+/g, '-')
      .replace(/-+/g, '-')
      .replace(/^-|-$/g, '') || `transcription-${t.id}`;
  return `attachment; filename="${ascii}.${format}"; filename*=UTF-8''${encodeURIComponent(`${base}.${format}`)}`;
}
