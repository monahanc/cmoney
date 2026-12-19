import { GoogleGenAI, Type, type Schema } from '@google/genai';
import type {
  AccountType,
  AiCategorizeApplyResultDto,
  AiCategorizePreviewDto,
  AiCategorizeStatusDto,
  AiCategorizeSuggestionDto,
  AiConfidence,
  AiModelOptionDto,
  CategoryKind,
} from '../../../shared/types.js';
import type { DbInstance } from '../db/database.js';
import { getSystemLedgerAccounts } from '../db/database.js';
import { reassignEntryOffsetAccount } from './ledger.js';

export const DEFAULT_GEMINI_MODEL = 'gemini-3.8-flash';
const MAX_HISTORY_ROWS = 5000;
const BATCH_SIZE = 50;
const BATCH_CONCURRENCY = 2;
const MODELS_CACHE_TTL_MS = 10 * 60 * 1000;

let cachedModels: { apiKey: string; fetchedAt: number; models: AiModelOptionDto[] } | null = null;

export interface AiCategorizeConfig {
  apiKey: string;
  model: string;
}

export function getAiCategorizeConfig(): AiCategorizeConfig {
  return {
    apiKey: process.env.GEMINI_API_KEY?.trim() || '',
    model: process.env.GEMINI_MODEL?.trim() || DEFAULT_GEMINI_MODEL,
  };
}

interface UncategorizedRow {
  id: number;
  account_id: number;
  account_name: string;
  account_type: AccountType;
  date: string;
  payee: string;
  original_payee: string;
  amount_cents: number;
  notes: string | null;
  is_transfer: number;
  is_excluded: number;
}

interface HistoryRow {
  date: string;
  payee: string;
  original_payee: string;
  amount_cents: number;
  account_name: string;
  category_id: number;
  category_full_name: string;
  category_kind: CategoryKind;
}

interface CategoryRow {
  id: number;
  full_name: string;
  kind: CategoryKind;
  color: string;
}

interface RuleRow {
  name: string;
  match_field: string;
  match_type: string;
  match_value: string;
  set_category_id: number | null;
  category_full_name: string | null;
}

const STOP_TOKENS = new Set([
  'the',
  'and',
  'inc',
  'llc',
  'corp',
  'co',
  'com',
  'www',
  'pos',
  'ach',
  'debit',
  'credit',
  'card',
  'purchase',
  'payment',
  'store',
  'shop',
  'online',
  'sq',
  'tst',
  'paypal',
  'amzn',
  'mktp',
  'us',
  'usa',
]);

export function normalizePayeeForMatching(raw: string): string {
  if (!raw) return '';
  return raw
    .toLowerCase()
    .replace(/#\d+\b/g, ' ')
    .replace(/\b\d{4,}\b/g, ' ')
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function extractTokens(normalized: string): string[] {
  return normalized.split(' ').filter((t) => t.length >= 3 && !STOP_TOKENS.has(t));
}

function formatDollars(cents: number): string {
  const sign = cents < 0 ? '-' : '';
  return `${sign}$${(Math.abs(cents) / 100).toFixed(2)}`;
}

export interface CategorizePreviewOptions {
  accountId?: number;
  transactionIds?: number[];
  limit?: number;
  model?: string;
}

export interface GeminiAssignment {
  transactionId: number;
  categoryId: number;
  confidence: AiConfidence;
  reason: string;
}

export type GeminiBatchGenerator = (args: {
  model: string;
  systemInstruction: string;
  prompt: string;
  responseSchema: Schema;
}) => Promise<GeminiAssignment[]>;

const RESPONSE_SCHEMA: Schema = {
  type: Type.OBJECT,
  properties: {
    assignments: {
      type: Type.ARRAY,
      description: 'One category assignment per input uncategorized transaction.',
      items: {
        type: Type.OBJECT,
        properties: {
          transactionId: {
            type: Type.INTEGER,
            description: 'The exact numeric id of the uncategorized transaction.',
          },
          categoryId: {
            type: Type.INTEGER,
            description: 'The exact numeric id of an existing category from the provided categories list.',
          },
          confidence: {
            type: Type.STRING,
            enum: ['high', 'medium', 'low'],
            description:
              'high = strong historical precedent, rule match, or unambiguous merchant/payment; medium = reasonable inference; low = ambiguous payee (e.g. P2P, check, ATM, generic retailer without precedent).',
          },
          reason: {
            type: Type.STRING,
            description: 'Concise 4-14 word justification referencing historical matches or merchant semantics.',
          },
        },
        required: ['transactionId', 'categoryId', 'confidence', 'reason'],
      },
    },
  },
  required: ['assignments'],
};

const SYSTEM_INSTRUCTION = [
  'You are a personal finance transaction categorization engine for cmoney.',
  'Classify EVERY transaction in the provided uncategorized batch into exactly one existing categoryId from the provided categories list.',
  'Follow this precedence order:',
  '1. Enabled user categorization rules.',
  '2. Exact historical payee matches (exactMatches) showing how this user previously categorized the same merchant.',
  '3. Similar historical payee matches (similarMatches).',
  '4. Representative category profiles (categoryProfiles) reflecting this user’s category naming, parent vs child preferences, and typical amount ranges.',
  '5. General merchant and banking semantics mapped to the closest existing category.',
  'Rules:',
  '- ONLY use categoryId values present in the provided categories list. Never invent IDs.',
  '- Credit card payments, internal bank transfers, and brokerage funding belong in a transfer-kind category (such as Transfer:Credit Card Payment or Transfer).',
  '- Positive amounts on checking/savings are typically income or transfer unless clearly a merchant refund.',
  '- Positive amounts on credit cards are either credit card payments (transfer) or merchant refunds/credits to an expense category.',
  '- Be consistent across identical payees in the same batch unless amounts, accounts, or notes indicate different categories.',
  '- Keep reasons concise (4-14 words).',
].join('\n');

export function countUncategorizedBanking(db: DbInstance, accountId?: number): number {
  const sys = getSystemLedgerAccounts(db);
  const whereExtra = accountId ? 'AND sb.account_id = ?' : '';
  const row = db
    .prepare(
      `SELECT COUNT(DISTINCT e.id) AS cnt
       FROM journal_entries e
       JOIN splits sb ON sb.entry_id = e.id
       JOIN ledger_accounts ab ON ab.id = sb.account_id
       JOIN splits si ON si.entry_id = e.id AND si.account_id = ?
       WHERE ab.account_class IN ('asset', 'liability')
         AND ab.subtype != 'investment'
         ${whereExtra}`,
    )
    .get(...(accountId ? [sys.imbalanceId, accountId] : [sys.imbalanceId])) as { cnt: number };
  return row.cnt;
}

export async function listAvailableGeminiModels(apiKey: string): Promise<AiModelOptionDto[]> {
  if (!apiKey) return [];
  const now = Date.now();
  if (
    cachedModels &&
    cachedModels.apiKey === apiKey &&
    now - cachedModels.fetchedAt < MODELS_CACHE_TTL_MS
  ) {
    return cachedModels.models;
  }

  try {
    const ai = new GoogleGenAI({ apiKey });
    const pager = await ai.models.list({ config: { pageSize: 100 } });
    const models: AiModelOptionDto[] = [];
    for await (const m of pager) {
      const rawName = m.name ?? '';
      const id = rawName.replace(/^models\//, '').trim();
      if (!id || !id.startsWith('gemini-')) continue;
      if (id.includes('embedding') || id.includes('imagen') || id.includes('veo') || id.includes('tts') || id.includes('audio')) {
        continue;
      }
      const actions = m.supportedActions ?? [];
      if (actions.length > 0 && !actions.includes('generateContent')) {
        continue;
      }
      models.push({
        id,
        displayName: (m.displayName || id).trim(),
      });
    }
    models.sort((a, b) => {
      const aFlash = a.id.includes('flash') ? 0 : 1;
      const bFlash = b.id.includes('flash') ? 0 : 1;
      if (aFlash !== bFlash) return aFlash - bFlash;
      return b.id.localeCompare(a.id);
    });
    cachedModels = { apiKey, fetchedAt: now, models };
    return models;
  } catch (err) {
    console.warn('[cmoney AI listModels warning]', err instanceof Error ? err.message : err);
    return [];
  }
}

function pickPreferredModel(configuredModel: string, available: AiModelOptionDto[]): string {
  if (available.length === 0) return configuredModel;
  if (available.some((m) => m.id === configuredModel)) return configuredModel;
  const preferred =
    available.find((m) => m.id === DEFAULT_GEMINI_MODEL) ??
    available.find((m) => m.id.includes('flash') && !m.id.includes('lite')) ??
    available.find((m) => m.id.includes('flash')) ??
    available[0];
  return preferred.id;
}

export async function getAiCategorizeStatus(db: DbInstance): Promise<AiCategorizeStatusDto> {
  const cfg = getAiCategorizeConfig();
  const availableModels = cfg.apiKey ? await listAvailableGeminiModels(cfg.apiKey) : [];
  return {
    configured: cfg.apiKey.length > 0,
    model: pickPreferredModel(cfg.model, availableModels),
    availableModels,
    uncategorizedCount: countUncategorizedBanking(db),
  };
}

export function buildCategorizationContext(
  db: DbInstance,
  options: CategorizePreviewOptions = {},
) {
  const sys = getSystemLedgerAccounts(db);

  const categories = db
    .prepare(
      `SELECT id, full_name,
              CASE
                WHEN account_class = 'income' THEN 'income'
                WHEN account_class = 'expense' THEN 'expense'
                ELSE 'transfer'
              END AS kind,
              color
       FROM ledger_accounts
       WHERE id != ?
         AND is_system = 0
         AND account_class IN ('expense', 'income', 'asset', 'liability')
       ORDER BY account_class ASC, full_name ASC`,
    )
    .all(sys.imbalanceId) as CategoryRow[];

  const enabledRules = db
    .prepare(
      `SELECT r.name, r.match_field, r.match_type, r.match_value,
              r.set_offset_account_id AS set_category_id,
              oa.full_name AS category_full_name
       FROM categorization_rules r
       LEFT JOIN ledger_accounts oa ON oa.id = r.set_offset_account_id
       WHERE r.enabled = 1
       ORDER BY r.priority ASC, r.id ASC`,
    )
    .all() as RuleRow[];

  const conditions: string[] = [
    `ab.account_class IN ('asset', 'liability')`,
    `ab.subtype != 'investment'`,
    `si.account_id = ?`,
  ];
  const params: unknown[] = [sys.imbalanceId];

  if (options.accountId) {
    conditions.push('sb.account_id = ?');
    params.push(options.accountId);
  }
  if (options.transactionIds && options.transactionIds.length > 0) {
    const placeholders = options.transactionIds.map(() => '?').join(',');
    conditions.push(`e.id IN (${placeholders})`);
    params.push(...options.transactionIds);
  }

  const limitClause = options.limit ? 'LIMIT ?' : '';
  if (options.limit) {
    params.push(options.limit);
  }

  const uncategorized = db
    .prepare(
      `SELECT e.id, sb.account_id, ab.name AS account_name, ab.subtype AS account_type,
              e.date, e.description AS payee, e.original_description AS original_payee,
              sb.amount_cents, e.notes, 0 AS is_transfer, 0 AS is_excluded
       FROM journal_entries e
       JOIN splits sb ON sb.entry_id = e.id
       JOIN ledger_accounts ab ON ab.id = sb.account_id
       JOIN splits si ON si.entry_id = e.id AND si.id != sb.id
       WHERE ${conditions.join(' AND ')}
       GROUP BY e.id
       ORDER BY e.date DESC, e.id DESC
       ${limitClause}`,
    )
    .all(...params) as UncategorizedRow[];

  const history = db
    .prepare(
      `SELECT e.date, e.description AS payee, e.original_description AS original_payee,
              sb.amount_cents, ab.name AS account_name,
              ao.id AS category_id, ao.full_name AS category_full_name,
              CASE
                WHEN ao.account_class = 'income' THEN 'income'
                WHEN ao.account_class = 'expense' THEN 'expense'
                ELSE 'transfer'
              END AS category_kind
       FROM journal_entries e
       JOIN splits sb ON sb.entry_id = e.id
       JOIN ledger_accounts ab ON ab.id = sb.account_id
       JOIN splits so ON so.entry_id = e.id AND so.id != sb.id
       JOIN ledger_accounts ao ON ao.id = so.account_id
       WHERE ab.account_class IN ('asset', 'liability')
         AND ab.subtype != 'investment'
         AND ao.id != ?
         AND ao.is_system = 0
         AND ao.account_class IN ('expense', 'income')
       ORDER BY e.date DESC, e.id DESC
       LIMIT ?`,
    )
    .all(sys.imbalanceId, MAX_HISTORY_ROWS) as HistoryRow[];

  // Build normalized-payee index, token index, and representative per-category profiles
  const exactByNormPayee = new Map<
    string,
    Map<number, { categoryId: number; categoryFullName: string; count: number; examplePayee: string }>
  >();
  const tokenToNormPayees = new Map<string, Set<string>>();
  const categoryStats = new Map<
    number,
    {
      id: number;
      fullName: string;
      kind: CategoryKind;
      count: number;
      payees: Map<string, { payee: string; count: number; minCents: number; maxCents: number }>;
    }
  >();

  for (const row of history) {
    const norm = normalizePayeeForMatching(row.payee) || normalizePayeeForMatching(row.original_payee);
    if (norm) {
      let catMap = exactByNormPayee.get(norm);
      if (!catMap) {
        catMap = new Map();
        exactByNormPayee.set(norm, catMap);
      }
      let entry = catMap.get(row.category_id);
      if (!entry) {
        entry = {
          categoryId: row.category_id,
          categoryFullName: row.category_full_name,
          count: 0,
          examplePayee: row.payee,
        };
        catMap.set(row.category_id, entry);
      }
      entry.count += 1;

      for (const tok of extractTokens(norm)) {
        let set = tokenToNormPayees.get(tok);
        if (!set) {
          set = new Set();
          tokenToNormPayees.set(tok, set);
        }
        set.add(norm);
      }
    }

    let profile = categoryStats.get(row.category_id);
    if (!profile) {
      profile = {
        id: row.category_id,
        fullName: row.category_full_name,
        kind: row.category_kind,
        count: 0,
        payees: new Map(),
      };
      categoryStats.set(row.category_id, profile);
    }
    profile.count += 1;

    const payeeKey = row.payee.trim();
    let pStat = profile.payees.get(payeeKey);
    if (!pStat) {
      pStat = {
        payee: payeeKey,
        count: 0,
        minCents: row.amount_cents,
        maxCents: row.amount_cents,
      };
      profile.payees.set(payeeKey, pStat);
    }
    pStat.count += 1;
    if (row.amount_cents < pStat.minCents) pStat.minCents = row.amount_cents;
    if (row.amount_cents > pStat.maxCents) pStat.maxCents = row.amount_cents;
  }

  const categoryProfiles = [...categoryStats.values()]
    .sort((a, b) => b.count - a.count)
    .map((p) => {
      const topPayees = [...p.payees.values()]
        .sort((a, b) => b.count - a.count)
        .slice(0, 10)
        .map((ps) => {
          const range =
            ps.minCents === ps.maxCents
              ? formatDollars(ps.minCents)
              : `${formatDollars(ps.minCents)}..${formatDollars(ps.maxCents)}`;
          return `${ps.payee} (${ps.count}x, ${range})`;
        });
      return {
        id: p.id,
        fullName: p.fullName,
        kind: p.kind,
        count: p.count,
        topPayees,
      };
    });

  const enrichedUncategorized = uncategorized.map((tx) => {
    const norm = normalizePayeeForMatching(tx.payee) || normalizePayeeForMatching(tx.original_payee);
    const exactMap = norm ? exactByNormPayee.get(norm) : undefined;
    const exactMatches = exactMap
      ? [...exactMap.values()]
          .sort((a, b) => b.count - a.count)
          .slice(0, 4)
          .map((m) => `${m.categoryFullName} [#${m.categoryId}] (${m.count}x)`)
      : [];

    const similarMatches: string[] = [];
    if (exactMatches.length === 0 && norm) {
      const tokens = extractTokens(norm);
      const candidateScores = new Map<string, number>();
      for (const tok of tokens) {
        const norms = tokenToNormPayees.get(tok);
        if (!norms) continue;
        for (const cand of norms) {
          if (cand === norm) continue;
          candidateScores.set(cand, (candidateScores.get(cand) ?? 0) + 1);
        }
      }
      const rankedNorms = [...candidateScores.entries()]
        .sort((a, b) => b[1] - a[1])
        .slice(0, 6);

      const catAgg = new Map<
        number,
        { categoryId: number; categoryFullName: string; count: number; matchedPayee: string; score: number }
      >();
      for (const [candNorm, score] of rankedNorms) {
        const cMap = exactByNormPayee.get(candNorm);
        if (!cMap) continue;
        for (const info of cMap.values()) {
          const prev = catAgg.get(info.categoryId);
          if (!prev || info.count > prev.count) {
            catAgg.set(info.categoryId, {
              categoryId: info.categoryId,
              categoryFullName: info.categoryFullName,
              count: info.count,
              matchedPayee: info.examplePayee,
              score,
            });
          }
        }
      }
      similarMatches.push(
        ...[...catAgg.values()]
          .sort((a, b) => b.score - a.score || b.count - a.count)
          .slice(0, 3)
          .map(
            (m) =>
              `${m.categoryFullName} [#${m.categoryId}] (${m.count}x via "${m.matchedPayee}")`,
          ),
      );
    }

    const promptItem: Record<string, unknown> = {
      id: tx.id,
      date: tx.date,
      account: `${tx.account_name} (${tx.account_type})`,
      payee: tx.payee,
      amount: formatDollars(tx.amount_cents),
    };
    if (tx.original_payee && tx.original_payee !== tx.payee) {
      promptItem.originalPayee = tx.original_payee;
    }
    if (tx.notes) promptItem.notes = tx.notes;
    if (tx.is_transfer) promptItem.isTransfer = true;
    if (exactMatches.length > 0) promptItem.exactMatches = exactMatches;
    if (similarMatches.length > 0) promptItem.similarMatches = similarMatches;

    return { row: tx, promptItem };
  });

  return {
    categories,
    enabledRules,
    categoryProfiles,
    historyCount: history.length,
    uncategorized: enrichedUncategorized,
  };
}

function createGeminiBatchGenerator(apiKey: string): GeminiBatchGenerator {
  const ai = new GoogleGenAI({ apiKey });
  return async ({ model, systemInstruction, prompt, responseSchema }) => {
    const response = await ai.models.generateContent({
      model,
      contents: prompt,
      config: {
        systemInstruction,
        responseMimeType: 'application/json',
        responseSchema,
        temperature: 0.1,
      },
    });
    const text = response.text?.trim();
    if (!text) {
      throw new Error('Gemini returned an empty response');
    }
    const parsed = JSON.parse(text) as { assignments?: GeminiAssignment[] };
    if (!Array.isArray(parsed.assignments)) {
      throw new Error('Gemini response JSON did not contain an assignments array');
    }
    return parsed.assignments;
  };
}

async function runWithConcurrency<T, R>(
  items: T[],
  concurrency: number,
  worker: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
  const results = new Array<R>(items.length);
  let nextIdx = 0;

  async function runNext() {
    while (nextIdx < items.length) {
      const idx = nextIdx++;
      results[idx] = await worker(items[idx], idx);
    }
  }

  const workers = Array.from({ length: Math.min(concurrency, items.length) }, () => runNext());
  await Promise.all(workers);
  return results;
}

export async function previewAiCategorization(
  db: DbInstance,
  options: CategorizePreviewOptions = {},
  generatorOverride?: GeminiBatchGenerator,
): Promise<AiCategorizePreviewDto> {
  const cfg = getAiCategorizeConfig();
  if (!generatorOverride && !cfg.apiKey) {
    throw new Error(
      'GEMINI_API_KEY is not configured on the server. Set GEMINI_API_KEY in your environment to enable AI categorization.',
    );
  }

  let selectedModel = options.model?.trim() || cfg.model;
  if (!generatorOverride && !options.model?.trim()) {
    const available = await listAvailableGeminiModels(cfg.apiKey);
    selectedModel = pickPreferredModel(cfg.model, available);
  }

  const ctx = buildCategorizationContext(db, options);
  if (ctx.uncategorized.length === 0) {
    return {
      model: selectedModel,
      totalUncategorized: 0,
      categorizedHistoryCount: ctx.historyCount,
      suggestions: [],
      skippedCount: 0,
      warnings: [],
    };
  }

  if (ctx.categories.length === 0) {
    throw new Error('No categories exist yet. Create at least one category before running AI categorization.');
  }

  const catById = new Map(ctx.categories.map((c) => [c.id, c]));
  const txById = new Map(ctx.uncategorized.map((u) => [u.row.id, u.row]));

  const sharedContextJson = JSON.stringify({
    categories: ctx.categories.map((c) => ({ id: c.id, fullName: c.full_name, kind: c.kind })),
    enabledRules: ctx.enabledRules.map((r) => ({
      name: r.name,
      match: `${r.match_field} ${r.match_type} "${r.match_value}"`,
      setCategoryId: r.set_category_id,
      setCategory: r.category_full_name,
    })),
    categoryProfiles: ctx.categoryProfiles,
  });

  const batches: Array<typeof ctx.uncategorized> = [];
  for (let i = 0; i < ctx.uncategorized.length; i += BATCH_SIZE) {
    batches.push(ctx.uncategorized.slice(i, i + BATCH_SIZE));
  }

  const generate = generatorOverride ?? createGeminiBatchGenerator(cfg.apiKey);
  const warnings: string[] = [];

  const batchResults = await runWithConcurrency(batches, BATCH_CONCURRENCY, async (batch) => {
    const prompt = [
      'USER TAXONOMY & HISTORICAL CONTEXT:',
      sharedContextJson,
      '',
      `UNCATEGORIZED BANK TRANSACTIONS TO CLASSIFY (${batch.length} items):`,
      JSON.stringify(batch.map((b) => b.promptItem)),
    ].join('\n');

    return generate({
      model: selectedModel,
      systemInstruction: SYSTEM_INSTRUCTION,
      prompt,
      responseSchema: RESPONSE_SCHEMA,
    });
  });

  const suggestionByTxId = new Map<number, AiCategorizeSuggestionDto>();
  let invalidCategoryCount = 0;

  for (const assignments of batchResults) {
    for (const item of assignments) {
      const tx = txById.get(item.transactionId);
      if (!tx) continue;
      const cat = catById.get(item.categoryId);
      if (!cat) {
        invalidCategoryCount += 1;
        continue;
      }
      const confidence: AiConfidence =
        item.confidence === 'high' || item.confidence === 'medium' || item.confidence === 'low'
          ? item.confidence
          : 'medium';

      suggestionByTxId.set(tx.id, {
        transactionId: tx.id,
        date: tx.date,
        accountId: tx.account_id,
        accountName: tx.account_name,
        payee: tx.payee,
        amountCents: tx.amount_cents,
        categoryId: cat.id,
        categoryFullName: cat.full_name,
        categoryColor: cat.color,
        categoryKind: cat.kind,
        confidence,
        reason: (item.reason || '').trim() || 'Categorized by Gemini',
      });
    }
  }

  // Preserve original newest-first order
  const suggestions: AiCategorizeSuggestionDto[] = [];
  for (const item of ctx.uncategorized) {
    const s = suggestionByTxId.get(item.row.id);
    if (s) suggestions.push(s);
  }

  const skippedCount = ctx.uncategorized.length - suggestions.length;
  if (invalidCategoryCount > 0) {
    warnings.push(
      `Ignored ${invalidCategoryCount} suggestion(s) referencing an unknown category ID.`,
    );
  }
  if (skippedCount > 0 && skippedCount !== invalidCategoryCount) {
    warnings.push(
      `Gemini did not return a valid assignment for ${skippedCount} transaction(s); you can re-run to retry them.`,
    );
  }

  return {
    model: selectedModel,
    totalUncategorized: ctx.uncategorized.length,
    categorizedHistoryCount: ctx.historyCount,
    suggestions,
    skippedCount,
    warnings,
  };
}

export function applyAiCategorization(
  db: DbInstance,
  assignments: Array<{ transactionId: number; categoryId: number }>,
  options: { markReviewed?: boolean } = {},
): AiCategorizeApplyResultDto {
  if (assignments.length === 0) {
    return {
      updatedCount: 0,
      remainingUncategorizedCount: countUncategorizedBanking(db),
    };
  }

  const sys = getSystemLedgerAccounts(db);
  const validAccounts = db
    .prepare(`SELECT id FROM ledger_accounts WHERE id != ? AND is_system = 0`)
    .all(sys.imbalanceId) as Array<{ id: number }>;
  const validIds = new Set(validAccounts.map((a) => a.id));

  for (const a of assignments) {
    if (!validIds.has(a.categoryId)) {
      throw new Error(`Invalid or Imbalance offset account ID: ${a.categoryId}`);
    }
  }

  let updatedCount = 0;
  const markReviewedStmt = db.prepare(
    `UPDATE journal_entries SET is_reviewed = 1, updated_at = datetime('now') WHERE id = ?`,
  );

  const run = db.transaction(() => {
    for (const a of assignments) {
      const changed = reassignEntryOffsetAccount(db, a.transactionId, a.categoryId);
      if (changed) {
        if (options.markReviewed) {
          markReviewedStmt.run(a.transactionId);
        }
        updatedCount++;
      }
    }
  });
  run();

  return {
    updatedCount,
    remainingUncategorizedCount: countUncategorizedBanking(db),
  };
}
