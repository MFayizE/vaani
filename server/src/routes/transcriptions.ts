import { Router, type Request, type Response, type NextFunction } from 'express';
import { z } from 'zod';
import { EXPORT_FORMATS, contentDisposition, contentType, render } from '../export.js';
import type { TranscriptionRepository } from '../repository.js';

const idSchema = z.coerce.number().int().positive();

const exportSchema = z.object({ format: z.enum(EXPORT_FORMATS).default('txt'), lang: z.string().max(16).optional() });

const listSchema = z.object({
  q: z.string().trim().max(200).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(20),
  offset: z.coerce.number().int().min(0).default(0),
});

/** Trims and drops NUL characters before length checks, so "\u0000" alone counts as empty. */
const text = () =>
  z
    .string()
    .transform((s) => s.replace(/\u0000/g, '').trim())
    .pipe(z.string().min(1, 'text is required').max(50_000));

const createSchema = z.object({
  title: z.string().trim().max(200).optional(),
  text: text(),
  language: z.string().trim().max(32).nullish(),
  provider: z.string().trim().max(32).optional(),
  durationMs: z.number().int().min(0).nullish(),
});

const updateSchema = z
  .object({
    title: z.string().trim().max(200),
    text: text(),
    language: z.string().trim().max(32).nullable(),
  })
  .partial()
  .refine((v) => Object.keys(v).length > 0, 'at least one of title, text, language is required');

type Handler = (req: Request, res: Response) => Promise<void>;
const wrap = (fn: Handler) => (req: Request, res: Response, next: NextFunction) => fn(req, res).catch(next);

export function transcriptionsRouter(repo: TranscriptionRepository): Router {
  const router = Router();

  router.get(
    '/',
    wrap(async (req, res) => {
      const query = listSchema.parse(req.query);
      res.json({ ...(await repo.list(query)), limit: query.limit, offset: query.offset });
    }),
  );

  router.get(
    '/:id',
    wrap(async (req, res) => {
      const id = idSchema.parse(req.params.id);
      const item = await repo.get(id);
      if (!item) {
        res.status(404).json({ error: 'Transcription not found' });
        return;
      }
      res.json({ ...item, segments: await repo.segments(id), translations: await repo.translations(id) });
    }),
  );

  router.get(
    '/:id/export',
    wrap(async (req, res) => {
      const id = idSchema.parse(req.params.id);
      const { format, lang } = exportSchema.parse(req.query);
      const item = await repo.get(id);
      if (!item) {
        res.status(404).json({ error: 'Transcription not found' });
        return;
      }
      let segments = await repo.segments(id);
      let subject = item;
      if (lang) {
        // Export a translation: same timings, translated text.
        const translation = await repo.translation(id, lang);
        if (!translation) {
          res.status(404).json({ error: `No ${lang} translation for this transcription` });
          return;
        }
        subject = { ...item, text: translation.text, language: lang };
        segments =
          translation.segments.length === segments.length ? segments.map((s, i) => ({ ...s, text: translation.segments[i] })) : [];
      }
      const body = render(format, subject, segments, { summary: item.summary, actionItems: item.actionItems });
      res.setHeader('Content-Type', contentType(format));
      res.setHeader('Content-Disposition', contentDisposition(item, format, lang ?? ''));
      res.send(body);
    }),
  );

  router.post(
    '/',
    wrap(async (req, res) => {
      res.status(201).json(await repo.create(createSchema.parse(req.body)));
    }),
  );

  // PUT and PATCH both accept a partial body; the dashboard edits title and text in place.
  const update = wrap(async (req, res) => {
    const item = await repo.update(idSchema.parse(req.params.id), updateSchema.parse(req.body));
    if (!item) {
      res.status(404).json({ error: 'Transcription not found' });
      return;
    }
    res.json(item);
  });
  router.put('/:id', update);
  router.patch('/:id', update);

  router.delete(
    '/:id',
    wrap(async (req, res) => {
      const removed = await repo.remove(idSchema.parse(req.params.id));
      if (!removed) {
        res.status(404).json({ error: 'Transcription not found' });
        return;
      }
      res.status(204).end();
    }),
  );

  return router;
}
