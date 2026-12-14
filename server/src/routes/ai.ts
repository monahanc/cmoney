import { Hono } from 'hono';
import { z } from 'zod';
import { getDb } from '../db/database.js';
import {
  applyAiCategorization,
  getAiCategorizeConfig,
  getAiCategorizeStatus,
  previewAiCategorization,
} from '../services/ai-categorize.js';

export const aiRouter = new Hono();

const previewSchema = z.object({
  accountId: z.number().int().positive().optional(),
  transactionIds: z.array(z.number().int().positive()).max(500).optional(),
  limit: z.number().int().min(1).max(500).optional(),
  model: z.string().trim().min(1).max(120).optional(),
});

const applySchema = z.object({
  assignments: z
    .array(
      z.object({
        transactionId: z.number().int().positive(),
        categoryId: z.number().int().positive(),
      }),
    )
    .min(1)
    .max(500),
  markReviewed: z.boolean().default(false),
});

aiRouter.get('/categorize/status', async (c) => {
  const db = getDb();
  return c.json(await getAiCategorizeStatus(db));
});

aiRouter.post('/categorize/preview', async (c) => {
  const cfg = getAiCategorizeConfig();
  if (!cfg.apiKey) {
    return c.json(
      {
        error:
          'GEMINI_API_KEY is not configured on the server. Set GEMINI_API_KEY in your environment to enable AI categorization.',
      },
      503,
    );
  }

  let body: unknown = {};
  try {
    const text = await c.req.text();
    if (text.trim()) {
      body = JSON.parse(text);
    }
  } catch {
    return c.json({ error: 'Invalid JSON request body' }, 400);
  }

  const parsed = previewSchema.safeParse(body);
  if (!parsed.success) {
    return c.json({ error: 'Invalid preview options', details: parsed.error.flatten() }, 400);
  }

  const db = getDb();
  try {
    const result = await previewAiCategorization(db, parsed.data);
    return c.json(result);
  } catch (err) {
    const message = err instanceof Error ? err.message : 'AI categorization failed';
    console.error('[cmoney AI categorize error]', err);
    return c.json({ error: message }, 502);
  }
});

aiRouter.post('/categorize/apply', async (c) => {
  const body = await c.req.json();
  const parsed = applySchema.safeParse(body);
  if (!parsed.success) {
    return c.json({ error: 'Invalid apply payload', details: parsed.error.flatten() }, 400);
  }

  const db = getDb();
  try {
    const result = applyAiCategorization(db, parsed.data.assignments, {
      markReviewed: parsed.data.markReviewed,
    });
    return c.json(result);
  } catch (err) {
    return c.json(
      { error: err instanceof Error ? err.message : 'Failed to apply categories' },
      400,
    );
  }
});
