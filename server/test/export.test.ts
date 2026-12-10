import { describe, expect, it } from 'vitest';
import { clock, contentDisposition, cues, render, timestamp } from '../src/export.js';
import type { Transcription } from '../src/repository.js';

const t: Transcription = {
  id: 7,
  title: 'Weekly sync',
  text: 'Good morning team. Aaj ka agenda simple hai.',
  language: 'hi-IN,en-IN',
  provider: 'gemini',
  durationMs: 6500,
  createdAt: '2026-12-10T10:00:00.000Z',
  updatedAt: '2026-12-10T10:00:00.000Z',
};
const segments = [
  { startMs: 0, endMs: 2100, text: 'Good morning team.' },
  { startMs: 2100, endMs: 6400, text: 'Aaj ka agenda simple hai.' },
];

describe('time formatting', () => {
  it('formats SRT and VTT timestamps', () => {
    expect(timestamp(3_723_456, ',')).toBe('01:02:03,456');
    expect(timestamp(0, '.')).toBe('00:00:00.000');
    expect(timestamp(-5, ',')).toBe('00:00:00,000');
  });

  it('formats a short clock', () => {
    expect(clock(83_000)).toBe('1:23');
    expect(clock(3_723_000)).toBe('1:02:03');
  });
});

describe('render', () => {
  it('writes numbered SRT cues', () => {
    expect(render('srt', t, segments)).toBe(
      '1\n00:00:00,000 --> 00:00:02,100\nGood morning team.\n\n2\n00:00:02,100 --> 00:00:06,400\nAaj ka agenda simple hai.\n',
    );
  });

  it('writes WebVTT with a header', () => {
    expect(render('vtt', t, segments)).toBe(
      'WEBVTT\n\n00:00:00.000 --> 00:00:02.100\nGood morning team.\n\n00:00:02.100 --> 00:00:06.400\nAaj ka agenda simple hai.\n',
    );
  });

  it('writes Markdown with metadata, summary, action items and timestamped lines', () => {
    const md = render('md', t, segments, { summary: 'Agenda for the week.', actionItems: ['Share slides'] });
    expect(md).toContain('# Weekly sync');
    expect(md).toContain('- Duration: 0:07');
    expect(md).toContain('## Summary\n\nAgenda for the week.');
    expect(md).toContain('- [ ] Share slides');
    expect(md).toContain('**[0:02]** Aaj ka agenda simple hai.');
  });

  it('writes JSON with segments and omits empty extras', () => {
    const json = JSON.parse(render('json', t, segments, { summary: null, actionItems: [] }));
    expect(json.segments).toHaveLength(2);
    expect(json).not.toHaveProperty('summary');
    expect(json.title).toBe('Weekly sync');
  });

  it('writes plain text', () => {
    expect(render('txt', t, segments)).toBe('Good morning team. Aaj ka agenda simple hai.\n');
  });

  it('keeps blank lines out of subtitle cues', () => {
    expect(render('srt', t, [{ startMs: 0, endMs: 1000, text: 'line one\n\n\nline two' }])).toContain('line one\nline two\n');
  });
});

describe('cues without timed segments', () => {
  it('spans the whole recording', () => {
    expect(cues(t, [])).toEqual([{ startMs: 0, endMs: 6500, text: t.text }]);
  });

  it('estimates from word count when the duration is unknown', () => {
    expect(cues({ ...t, durationMs: null }, [])[0].endMs).toBe(8 * 400);
  });
});

describe('contentDisposition', () => {
  it('gives an ASCII fallback and the UTF-8 title', () => {
    const header = contentDisposition({ ...t, title: 'मुझे report: Q3/Q4' }, 'srt');
    expect(header).toContain('filename="report-Q3-Q4.srt"');
    expect(header).toContain("filename*=UTF-8''" + encodeURIComponent('मुझे report Q3 Q4.srt'));
  });

  it('drops trailing dots and keeps only letters, digits and dashes in the ASCII name', () => {
    const header = contentDisposition({ ...t, title: 'Good morning team. Aaj ka agenda simple hai.' }, 'vtt');
    expect(header).toContain('filename="Good-morning-team-Aaj-ka-agenda-simple-hai.vtt"');
    expect(header).toContain("filename*=UTF-8''" + encodeURIComponent('Good morning team. Aaj ka agenda simple hai.vtt'));
  });

  it('falls back to the id when the title has no ASCII', () => {
    expect(contentDisposition({ ...t, title: 'नमस्ते' }, 'txt')).toContain('filename="transcription-7.txt"');
  });
});
