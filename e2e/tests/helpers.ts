import type { APIRequestContext } from '@playwright/test';

/** A short mono 16 kHz WAV (a quiet tone) to use as an upload. */
export function makeWav(seconds = 3): Buffer {
  const samples = Math.round(16000 * seconds);
  const data = Buffer.alloc(samples * 2);
  for (let i = 0; i < samples; i++) data.writeInt16LE(Math.round(Math.sin((2 * Math.PI * 220 * i) / 16000) * 3000), i * 2);
  const h = Buffer.alloc(44);
  h.write('RIFF', 0);
  h.writeUInt32LE(36 + data.length, 4);
  h.write('WAVE', 8);
  h.write('fmt ', 12);
  h.writeUInt32LE(16, 16);
  h.writeUInt16LE(1, 20);
  h.writeUInt16LE(1, 22);
  h.writeUInt32LE(16000, 24);
  h.writeUInt32LE(32000, 28);
  h.writeUInt16LE(2, 32);
  h.writeUInt16LE(16, 34);
  h.write('data', 36);
  h.writeUInt32LE(data.length, 40);
  return Buffer.concat([h, data]);
}

/** Creates a transcription through the API (faster than the UI when it is only setup). */
export async function createEntry(request: APIRequestContext, text: string, title?: string): Promise<{ id: number; title: string }> {
  const res = await request.post('/api/transcriptions', { data: { text, title } });
  if (!res.ok()) throw new Error(`create failed: ${res.status()}`);
  return res.json();
}

/** Uploads a WAV through the API, which (with the fake engine) gives timed segments. */
export async function uploadEntry(request: APIRequestContext, name = 'Team agenda.wav'): Promise<{ id: number; title: string }> {
  const res = await request.post('/api/transcriptions/upload', {
    multipart: { provider: 'fake', file: { name, mimeType: 'audio/wav', buffer: makeWav(4) } },
  });
  if (!res.ok()) throw new Error(`upload failed: ${res.status()} ${await res.text()}`);
  return res.json();
}
