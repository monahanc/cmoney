import { Hono } from 'hono';
import { z } from 'zod';
import type { ImportBatch } from '../../../shared/types.js';
import { getDb, getSystemLedgerAccounts } from '../db/database.js';
import { listImporters } from '../importers/registry.js';
import { commitImport, previewImport } from '../services/import-service.js';

const importPayloadSchema = z.object({
  content: z.string().min(1),
  filename: z.string().trim().min(1).max(260).default('upload.csv'),
  importerId: z.string().trim().optional(),
  applyRules: z.boolean().default(true),
  accountId: z.number().int().positive().optional(),
});

export const importsRouter = new Hono();

importsRouter.get('/importers', (c) => {
  return c.json({ importers: listImporters() });
});

importsRouter.get('/batches', (c) => {
  const db = getDb();
  const batches = db
    .prepare(
      `SELECT
         id,
         source_type AS sourceType,
         filename,
         rows_total AS rowsTotal,
         rows_imported AS rowsImported,
         rows_skipped AS rowsSkipped,
         created_at AS createdAt
       FROM import_batches
       ORDER BY id DESC
       LIMIT 50`,
    )
    .all() as ImportBatch[];
  return c.json({ batches });
});

importsRouter.post('/preview', async (c) => {
  const body = await c.req.json();
  const parsed = importPayloadSchema.safeParse(body);
  if (!parsed.success) {
    return c.json({ error: parsed.error.flatten() }, 400);
  }
  const db = getDb();
  try {
    const preview = previewImport(db, {
      content: parsed.data.content,
      filename: parsed.data.filename,
      importerId: parsed.data.importerId || undefined,
      accountId: parsed.data.accountId,
    });
    return c.json({ preview });
  } catch (err) {
    return c.json(
      { error: err instanceof Error ? err.message : 'Failed to parse CSV preview' },
      400,
    );
  }
});

importsRouter.post('/commit', async (c) => {
  const body = await c.req.json();
  const parsed = importPayloadSchema.safeParse(body);
  if (!parsed.success) {
    return c.json({ error: parsed.error.flatten() }, 400);
  }
  const db = getDb();
  try {
    const result = commitImport(db, {
      content: parsed.data.content,
      filename: parsed.data.filename,
      importerId: parsed.data.importerId || undefined,
      applyRules: parsed.data.applyRules,
      accountId: parsed.data.accountId,
    });
    return c.json({ result }, 201);
  } catch (err) {
    return c.json(
      { error: err instanceof Error ? err.message : 'Failed to import CSV' },
      400,
    );
  }
});

importsRouter.delete('/batches/:id', (c) => {
  const id = Number(c.req.param('id'));
  if (!Number.isInteger(id) || id <= 0) {
    return c.json({ error: 'Invalid batch ID' }, 400);
  }
  const db = getDb();
  const existing = db.prepare('SELECT id FROM import_batches WHERE id = ?').get(id);
  if (!existing) {
    return c.json({ error: 'Import batch not found' }, 404);
  }

  const sys = getSystemLedgerAccounts(db);

  // Undo batch safely while preserving the double-entry balance invariant:
  // - Entries whose imported splits ALL belong to this batch are deleted entirely.
  // - Merged transfer entries that have another split from a DIFFERENT batch have only this
  //   batch's split replaced with `Equity:Imbalance` so the other account's entry stays balanced!
  const run = db.transaction(() => {
    const affectedEntries = db
      .prepare(`SELECT DISTINCT entry_id FROM splits WHERE import_batch_id = ?`)
      .all(id) as Array<{ entry_id: number }>;

    const otherBatchCheck = db.prepare(
      `SELECT 1 FROM splits WHERE entry_id = ? AND import_batch_id IS NOT NULL AND import_batch_id != ? LIMIT 1`,
    );
    const deleteEntry = db.prepare(`DELETE FROM journal_entries WHERE id = ?`);
    const revertSplit = db.prepare(`
      UPDATE splits
      SET account_id = ?, import_batch_id = NULL, import_source = NULL, dedup_hash = NULL, memo = NULL
      WHERE entry_id = ? AND import_batch_id = ?
    `);

    for (const { entry_id } of affectedEntries) {
      const hasOtherImportedSplit = Boolean(otherBatchCheck.get(entry_id, id));
      if (hasOtherImportedSplit) {
        revertSplit.run(sys.imbalanceId, entry_id, id);
      } else {
        deleteEntry.run(entry_id);
      }
    }

    db.prepare('DELETE FROM import_batches WHERE id = ?').run(id);
  });
  run();

  return c.json({ deleted: true });
});
