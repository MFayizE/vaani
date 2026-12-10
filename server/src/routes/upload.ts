import path from 'node:path';
import { Router, type NextFunction, type Request, type Response } from 'express';
import multer from 'multer';
import { z } from 'zod';
import { resolveLanguages } from '../languages.js';
import { clean, type TranscriptionRepository } from '../repository.js';
import { wavDurationMs } from '../segments.js';
import type { ProviderRegistry } from '../stt/registry.js';

/** Extensions we accept, with the MIME type to send when the browser reports a generic one. */
const AUDIO_TYPES: Record<string, string> = {
  '.mp3': 'audio/mp3',
  '.wav': 'audio/wav',
  '.m4a': 'audio/m4a',
  '.aac': 'audio/aac',
  '.ogg': 'audio/ogg',
  '.oga': 'audio/ogg',
  '.opus': 'audio/opus',
  '.flac': 'audio/flac',
  '.webm': 'audio/webm',
  '.aiff': 'audio/aiff',
};

export const ACCEPTED_EXTENSIONS = Object.keys(AUDIO_TYPES);

const fieldsSchema = z.object({
  provider: z.string().max(32).optional(),
  languageCodes: z
    .string()
    .max(100)
    .optional()
    .transform((v) => (v ? v.split(',').map((c) => c.trim()).filter(Boolean) : [])),
  speakers: z
    .string()
    .optional()
    .transform((v) => v === 'true'),
  /** The browser's measurement of the file's length; used only when the server cannot read it itself. */
  durationMs: z.coerce.number().int().positive().max(24 * 3600 * 1000).optional(),
});

/** Browsers report m4a as audio/x-m4a or video/mp4, mp3 as audio/mpeg, some files as octet-stream. */
export function audioMimeType(fileName: string, reported: string): string | null {
  const ext = path.extname(fileName).toLowerCase();
  if (AUDIO_TYPES[ext]) return AUDIO_TYPES[ext];
  return reported.startsWith('audio/') ? reported : null;
}

/**
 * Checks the file's first bytes, not just its name, so a renamed document or executable is never sent to an
 * engine. Returns the container type or null.
 */
export function sniffAudio(data: Buffer): string | null {
  const ascii = (start: number, end: number) => data.toString('latin1', start, end);
  if (data.length < 12) return null;
  if (ascii(0, 4) === 'RIFF' && ascii(8, 12) === 'WAVE') return 'wav';
  if (ascii(0, 4) === 'FORM' && ['AIFF', 'AIFC'].includes(ascii(8, 12))) return 'aiff';
  if (ascii(0, 4) === 'fLaC') return 'flac';
  if (ascii(0, 4) === 'OggS') return 'ogg';
  if (ascii(4, 8) === 'ftyp') return 'mp4';
  if (data.readUInt32BE(0) === 0x1a45dfa3) return 'webm';
  if (ascii(0, 3) === 'ID3') return 'mp3';
  // MPEG audio frame sync (MP3) or ADTS (AAC): 11 set bits at the start.
  if (data[0] === 0xff && (data[1] & 0xe0) === 0xe0) return data[1] & 0x06 ? 'mp3' : 'aac';
  return null;
}

/** "Team call (final).m4a" -> "Team call (final)"; generic names fall back to the text-based default. */
export function titleFromFileName(fileName: string): string {
  const base = clean(path.basename(fileName, path.extname(fileName)).replace(/[_\s]+/g, ' '));
  return /^(audio|recording|rec|voice|untitled|new recording)[\s\d-]*$/i.test(base) ? '' : base.slice(0, 200);
}

type Handler = (req: Request, res: Response) => Promise<void>;
const wrap = (fn: Handler) => (req: Request, res: Response, next: NextFunction) => fn(req, res).catch(next);

export function uploadRouter(repo: TranscriptionRepository, registry: ProviderRegistry, maxUploadMb: number): Router {
  const router = Router();
  const upload = multer({
    storage: multer.memoryStorage(),
    limits: { fileSize: maxUploadMb * 1024 * 1024, files: 1, fields: 10 },
  });

  router.post(
    '/upload',
    (req, res, next) =>
      upload.single('file')(req, res, (err: unknown) => {
        if (err instanceof multer.MulterError) {
          const tooBig = err.code === 'LIMIT_FILE_SIZE';
          res.status(tooBig ? 413 : 400).json({ error: tooBig ? `File too large (limit ${maxUploadMb} MB)` : err.message });
          return;
        }
        next(err);
      }),
    wrap(async (req, res) => {
      const file = req.file;
      if (!file) {
        res.status(400).json({ error: 'Attach an audio file in the "file" field' });
        return;
      }
      const fileName = Buffer.from(file.originalname, 'latin1').toString('utf8'); // multer decodes names as latin1
      const mimeType = audioMimeType(fileName, file.mimetype);
      if (!mimeType) {
        res.status(415).json({ error: `Unsupported file type. Use one of: ${ACCEPTED_EXTENSIONS.join(', ')}` });
        return;
      }
      if (!sniffAudio(file.buffer)) {
        res.status(415).json({ error: 'This file does not look like audio. Check that it is a real audio recording.' });
        return;
      }
      const fields = fieldsSchema.parse(req.body);
      const provider = registry.get(fields.provider);
      if (!provider) {
        res.status(400).json({ error: fields.provider ? `Unknown or unconfigured provider "${fields.provider}"` : 'No speech-to-text provider configured' });
        return;
      }
      if (!provider.transcribeFile) {
        res.status(400).json({ error: `${provider.name} supports live recording only. Pick another engine for files.` });
        return;
      }
      const resolved = resolveLanguages(provider.name, fields.languageCodes);
      if (!resolved.ok) {
        res.status(400).json({ error: resolved.message });
        return;
      }

      let result;
      try {
        result = await provider.transcribeFile({
          data: file.buffer,
          mimeType,
          fileName,
          languageCodes: resolved.engineCodes,
          speakers: fields.speakers,
          durationHintMs: wavDurationMs(file.buffer) ?? fields.durationMs ?? null,
        });
      } catch (err) {
        res.status(502).json({ error: err instanceof Error ? err.message : String(err) });
        return;
      }
      if (!result.text.trim()) {
        res.status(422).json({ error: 'No speech was found in the file.' });
        return;
      }
      const transcription = await repo.create({
        title: titleFromFileName(fileName),
        text: result.text,
        language: fields.languageCodes.length ? fields.languageCodes.join(',') : 'auto',
        provider: provider.name,
        durationMs: result.durationMs,
        segments: result.segments,
      });
      res.status(201).json(transcription);
    }),
  );

  return router;
}
