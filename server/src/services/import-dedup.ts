export interface ExistingTxForDedup {
  id: number;
  accountId: number;
  date: string;
  amountCents: number;
  payee: string;
  originalPayee: string;
  importSource: string | null;
  dedupHash: string | null;
  aliasHashes?: string[];
  claimedSources?: Set<string>;
}

export interface IncomingTxForDedup {
  index: number;
  accountId: number | null;
  date: string;
  settlementDate?: string | null;
  amountCents: number;
  originalPayee: string;
  effectiveHash: string;
  importSource: string;
}

const PAYEE_STOP_WORDS = new Set([
  'the',
  'and',
  'for',
  'from',
  'web',
  'pmt',
  'payment',
  'authorized',
  'electronic',
  'withdrawal',
  'deposit',
  'debit',
  'credit',
  'purchase',
  'card',
  'visa',
  'pos',
  'ach',
  'com',
  'www',
  'inc',
  'llc',
  'corp',
  'usa',
]);

function daysBetweenIso(isoA: string, isoB: string): number {
  const a = Date.parse(`${isoA}T00:00:00Z`);
  const b = Date.parse(`${isoB}T00:00:00Z`);
  if (!Number.isFinite(a) || !Number.isFinite(b)) return Infinity;
  return Math.abs(Math.round((a - b) / 86_400_000));
}

function minDateDistance(dbDate: string, txDate: string, settlementDate?: string | null): number {
  const d1 = daysBetweenIso(dbDate, txDate);
  if (!settlementDate) return d1;
  return Math.min(d1, daysBetweenIso(dbDate, settlementDate));
}

function normalizePayeeText(raw: string): string {
  return raw
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

function extractPayeeTokens(raw: string): Set<string> {
  const tokens = normalizePayeeText(raw)
    .split(' ')
    .filter((t) => t.length >= 3 && !/^\d+$/.test(t) && !PAYEE_STOP_WORDS.has(t));
  return new Set(tokens);
}

/**
 * Computes a 0..1 similarity score between an incoming raw payee and an existing
 * transaction's payee/originalPayee. Designed to bridge aggregator-normalized payees
 * (e.g. Simplifi "Target", "Redwood City Parks") with raw bank payees
 * (e.g. "TARGET T-0321 REDWOOD CITY CA", "SQ *REDWOOD CITY PARKS").
 */
export function computePayeeSimilarity(incomingPayee: string, existingPayee: string): number {
  const normA = normalizePayeeText(incomingPayee);
  const normB = normalizePayeeText(existingPayee);
  if (!normA || !normB) return 0;
  if (normA === normB) return 1;

  const compactA = normA.replace(/\s+/g, '');
  const compactB = normB.replace(/\s+/g, '');
  if (
    compactA.length >= 4 &&
    compactB.length >= 4 &&
    (compactA.includes(compactB) || compactB.includes(compactA))
  ) {
    return 0.85;
  }

  const tokensA = extractPayeeTokens(incomingPayee);
  const tokensB = extractPayeeTokens(existingPayee);
  if (tokensA.size === 0 || tokensB.size === 0) return 0;

  let overlap = 0;
  for (const tA of tokensA) {
    if (tokensB.has(tA)) {
      overlap++;
      continue;
    }
    // Partial stem match for joined words (e.g. "tickets" inside "aftontickets")
    if (tA.length >= 4) {
      for (const tB of tokensB) {
        if (tB.length >= 4 && (tA.includes(tB) || tB.includes(tA))) {
          overlap += 0.75;
          break;
        }
      }
    }
  }

  if (overlap === 0) return 0;
  return Math.min(1, overlap / Math.min(tokensA.size, tokensB.size));
}

/**
 * Determines which incoming transactions are duplicates of existing DB transactions,
 * returning a map of `incomingIndex -> matchedExistingTransactionId`.
 * Uses 1-to-1 matching in three priority passes so preview and commit always agree
 * and genuine same-day duplicate charges are never dropped:
 *
 * 1. Exact `dedup_hash` (or alias hash) match — handles same-source re-imports even
 *    after manual edits or prior cross-source alias linking.
 * 2. Same-source, same-account, same-day, same-amount, same normalized `original_payee`
 *    — handles re-imports where filename/mask or target-account override changed the hash.
 * 3. Cross-source fuzzy match (`dbTx.importSource !== incoming.importSource`, including
 *    manual entries where `importSource` is null, and skipping rows already claimed by
 *    `incoming.importSource`) on same account + exact amount:
 *    - Same day (`dayDiff === 0`), OR
 *    - Within 4 days with payee similarity (`dayDiff <= 4 && payeeScore > 0`), OR
 *    - Within 2 days for non-whole-dollar amounts (`dayDiff <= 2 && |cents| % 100 !== 0`).
 */
export function findDuplicateMatches(
  incoming: IncomingTxForDedup[],
  existing: ExistingTxForDedup[],
): Map<number, number> {
  const matchedByIncomingIndex = new Map<number, number>();
  const consumedExistingIds = new Set<number>();

  // Index existing transactions by primary & alias dedup_hash for O(1) Pass 1 lookup
  const existingByHash = new Map<string, ExistingTxForDedup>();
  // Index existing transactions by (accountId, amountCents) for fast Pass 2 & 3 lookup
  const existingByAccountAmount = new Map<string, ExistingTxForDedup[]>();

  for (const e of existing) {
    if (e.dedupHash) {
      existingByHash.set(e.dedupHash, e);
    }
    if (e.aliasHashes) {
      for (const h of e.aliasHashes) {
        existingByHash.set(h, e);
      }
    }
    const key = `${e.accountId}|${e.amountCents}`;
    const list = existingByAccountAmount.get(key);
    if (list) list.push(e);
    else existingByAccountAmount.set(key, [e]);
  }

  // Pass 1: Exact dedup_hash (or previously recorded alias hash) match
  for (const tx of incoming) {
    const match = existingByHash.get(tx.effectiveHash);
    if (match && !consumedExistingIds.has(match.id)) {
      matchedByIncomingIndex.set(tx.index, match.id);
      consumedExistingIds.add(match.id);
    }
  }

  // Pass 2: Same-source hash-drift fallback (same account, same day, same amount, same normalized originalPayee)
  for (const tx of incoming) {
    if (matchedByIncomingIndex.has(tx.index) || tx.accountId === null) continue;
    const candidates = existingByAccountAmount.get(`${tx.accountId}|${tx.amountCents}`);
    if (!candidates) continue;

    const normIncoming = normalizePayeeText(tx.originalPayee);
    for (const e of candidates) {
      if (consumedExistingIds.has(e.id)) continue;
      if (e.importSource !== tx.importSource) continue;
      if (e.date !== tx.date) continue;
      if (normalizePayeeText(e.originalPayee) === normIncoming) {
        matchedByIncomingIndex.set(tx.index, e.id);
        consumedExistingIds.add(e.id);
        break;
      }
    }
  }

  // Pass 3: Cross-source & manual-entry 1-to-1 best-score matching
  interface CandidatePair {
    incomingIndex: number;
    existingId: number;
    dayDiff: number;
    payeeScore: number;
  }

  const pairs: CandidatePair[] = [];

  for (const tx of incoming) {
    if (matchedByIncomingIndex.has(tx.index) || tx.accountId === null) continue;
    const candidates = existingByAccountAmount.get(`${tx.accountId}|${tx.amountCents}`);
    if (!candidates) continue;

    const isNonRoundDollar = Math.abs(tx.amountCents) % 100 !== 0;

    for (const e of candidates) {
      if (consumedExistingIds.has(e.id)) continue;
      // Only bridge across different sources (e.g. simplifi_csv -> usbank_banking_csv, or manual -> bank CSV)
      if (e.importSource === tx.importSource) continue;

      const dayDiff = minDateDistance(e.date, tx.date, tx.settlementDate);
      if (dayDiff > 4) continue;
      // Do not re-match a date-shifted row that was already claimed by this import source in a prior import
      if (dayDiff > 0 && e.claimedSources?.has(tx.importSource)) continue;

      const payeeScore = Math.max(
        computePayeeSimilarity(tx.originalPayee, e.originalPayee),
        computePayeeSimilarity(tx.originalPayee, e.payee),
      );

      const eligible =
        dayDiff === 0 ||
        payeeScore > 0 ||
        (dayDiff <= 2 && isNonRoundDollar);

      if (eligible) {
        pairs.push({
          incomingIndex: tx.index,
          existingId: e.id,
          dayDiff,
          payeeScore,
        });
      }
    }
  }

  // Greedily assign best pairs first: smallest date distance, then highest payee similarity
  pairs.sort((a, b) => {
    if (a.dayDiff !== b.dayDiff) return a.dayDiff - b.dayDiff;
    if (b.payeeScore !== a.payeeScore) return b.payeeScore - a.payeeScore;
    if (a.incomingIndex !== b.incomingIndex) return a.incomingIndex - b.incomingIndex;
    return a.existingId - b.existingId;
  });

  for (const pair of pairs) {
    if (matchedByIncomingIndex.has(pair.incomingIndex)) continue;
    if (consumedExistingIds.has(pair.existingId)) continue;
    matchedByIncomingIndex.set(pair.incomingIndex, pair.existingId);
    consumedExistingIds.add(pair.existingId);
  }

  return matchedByIncomingIndex;
}
