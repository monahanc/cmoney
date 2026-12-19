import { Hono } from 'hono';
import { z } from 'zod';
import { getDb } from '../db/database.js';
import { listHoldingsImporters } from '../importers/holdings/registry.js';
import {
  commitHoldingsImport,
  deleteInvestmentSnapshot,
  getInvestmentsOverview,
  getTaxYearSummary,
  listInvestmentSnapshots,
  previewHoldingsImport,
} from '../services/investments-service.js';

const holdingsImportSchema = z.object({
  content: z.string().min(1),
  filename: z.string().trim().min(1).max(260).default('holdings.csv'),
  importerId: z.string().trim().optional(),
  asOfDate: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    .optional(),
  encoding: z.enum(['utf8', 'base64']).optional(),
});

export const investmentsRouter = new Hono();

investmentsRouter.get('/overview', (c) => {
  const db = getDb();
  return c.json(getInvestmentsOverview(db));
});

investmentsRouter.get('/tax-summary', (c) => {
  const db = getDb();
  const rawYear = c.req.query('year');
  const year = rawYear && /^\d{4}$/.test(rawYear) ? Number(rawYear) : undefined;
  return c.json(getTaxYearSummary(db, year));
});

investmentsRouter.get('/importers', (c) => {
  return c.json({ importers: listHoldingsImporters() });
});

investmentsRouter.get('/snapshots', (c) => {
  const db = getDb();
  return c.json({ snapshots: listInvestmentSnapshots(db) });
});

investmentsRouter.delete('/snapshots/:id', (c) => {
  const id = Number(c.req.param('id'));
  if (!Number.isInteger(id) || id <= 0) {
    return c.json({ error: 'Invalid snapshot ID' }, 400);
  }
  const db = getDb();
  const deleted = deleteInvestmentSnapshot(db, id);
  if (!deleted) {
    return c.json({ error: 'Snapshot not found' }, 404);
  }
  return c.json({ deleted: true });
});

investmentsRouter.post('/import/preview', async (c) => {
  const parsed = holdingsImportSchema.safeParse(await c.req.json());
  if (!parsed.success) {
    return c.json({ error: parsed.error.flatten() }, 400);
  }
  const db = getDb();
  try {
    const preview = previewHoldingsImport(db, {
      content: parsed.data.content,
      filename: parsed.data.filename,
      importerId: parsed.data.importerId || undefined,
      asOfDate: parsed.data.asOfDate,
      encoding: parsed.data.encoding,
    });
    return c.json({ preview });
  } catch (err) {
    return c.json(
      { error: err instanceof Error ? err.message : 'Failed to parse holdings file' },
      400,
    );
  }
});

investmentsRouter.post('/import/commit', async (c) => {
  const parsed = holdingsImportSchema.safeParse(await c.req.json());
  if (!parsed.success) {
    return c.json({ error: parsed.error.flatten() }, 400);
  }
  const db = getDb();
  try {
    const result = commitHoldingsImport(db, {
      content: parsed.data.content,
      filename: parsed.data.filename,
      importerId: parsed.data.importerId || undefined,
      asOfDate: parsed.data.asOfDate,
      encoding: parsed.data.encoding,
    });
    return c.json({ result }, 201);
  } catch (err) {
    return c.json(
      { error: err instanceof Error ? err.message : 'Failed to import holdings file' },
      400,
    );
  }
});
