import { Router, type NextFunction, type Request, type Response } from 'express';
import { z } from 'zod';
import type { Assistant } from '../ai.js';
import { findLanguage } from '../languages.js';
import type { TranscriptionRepository } from '../repository.js';

const idSchema = z.coerce.number().int().positive();
const languageCode = z.string().refine((c) => !!findLanguage(c), { message: 'Unknown language code' });

type Handler = (req: Request, res: Response) => Promise<void>;
const wrap = (fn: Handler) => (req: Request, res: Response, next: NextFunction) => fn(req, res).catch(next);

/** Summary, action items and translations of a transcription. Disabled (503) without an assistant. */
export function aiRouter(repo: TranscriptionRepository, assistant: Assistant | undefined): Router {
  const router = Router();

  const unavailable = (res: Response) => res.status(503).json({ error: 'AI features need GEMINI_API_KEY on the server.' });

  router.post(
    '/:id/summary',
    wrap(async (req, res) => {
      if (!assistant) return void unavailable(res);
      const id = idSchema.parse(req.params.id);
      const { language } = z.object({ language: languageCode.default('en-IN') }).parse(req.body ?? {});
      const item = await repo.get(id);
      if (!item) return void res.status(404).json({ error: 'Transcription not found' });
      let result;
      try {
        result = await assistant.summarize(item.text, findLanguage(language)!.name);
      } catch (err) {
        return void res.status(502).json({ error: (err as Error).message });
      }
      res.json(await repo.saveSummary(id, { ...result, language }));
    }),
  );

  router.post(
    '/:id/translations',
    wrap(async (req, res) => {
      if (!assistant) return void unavailable(res);
      const id = idSchema.parse(req.params.id);
      const { language } = z.object({ language: languageCode }).parse(req.body ?? {});
      const item = await repo.get(id);
      if (!item) return void res.status(404).json({ error: 'Transcription not found' });
      // Translating segment by segment keeps subtitle timings; without segments the text goes as one piece.
      const segments = await repo.segments(id);
      const sources = segments.length ? segments.map((s) => s.text) : [item.text];
      let translated: string[];
      try {
        translated = await assistant.translate(sources, findLanguage(language)!.name);
      } catch (err) {
        return void res.status(502).json({ error: (err as Error).message });
      }
      const text = translated.join(' ').replace(/\s+/g, ' ').trim();
      res.status(201).json(await repo.saveTranslation(id, language, text, segments.length ? translated : []));
    }),
  );

  router.delete(
    '/:id/translations/:language',
    wrap(async (req, res) => {
      const id = idSchema.parse(req.params.id);
      const removed = await repo.removeTranslation(id, String(req.params.language));
      res.status(removed ? 204 : 404).end();
    }),
  );

  return router;
}
