import { parseAmountToCents } from '../../../shared/format.js';
import type { CategoryKind } from '../../../shared/types.js';
import { parseCsv } from './csv.js';
import {
  computeDedupHash,
  inferAccountMetadata,
  inferCategoryKind,
  type ParsedTransaction,
  type ParseOptions,
  type ParseResult,
  type TransactionImporter,
} from './types.js';

const MONTHS: Record<string, string> = {
  jan: '01',
  feb: '02',
  mar: '03',
  apr: '04',
  may: '05',
  jun: '06',
  jul: '07',
  aug: '08',
  sep: '09',
  oct: '10',
  nov: '11',
  dec: '12',
};

/**
 * Parses Quicken Simplifi dates such as "Dec 12, 2026", ISO "2026-12-12", or "12/12/2026".
 */
export function parseSimplifiDate(raw: string): string {
  const cleaned = raw.trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(cleaned)) {
    return cleaned;
  }

  const mdyText = /^([A-Za-z]{3,9})\s+(\d{1,2}),?\s+(\d{4})$/.exec(cleaned);
  if (mdyText) {
    const monKey = mdyText[1].slice(0, 3).toLowerCase();
    const month = MONTHS[monKey];
    if (month) {
      const day = mdyText[2].padStart(2, '0');
      return `${mdyText[3]}-${month}-${day}`;
    }
  }

  const mdySlash = /^(\d{1,2})\/(\d{1,2})\/(\d{2,4})$/.exec(cleaned);
  if (mdySlash) {
    const year = mdySlash[3].length === 2 ? `20${mdySlash[3]}` : mdySlash[3];
    return `${year}-${mdySlash[1].padStart(2, '0')}-${mdySlash[2].padStart(2, '0')}`;
  }

  throw new Error(`Unrecognized date format: "${raw}"`);
}

function parseBoolYesNo(raw: string | undefined): boolean {
  const val = (raw ?? '').trim().toLowerCase();
  return val === 'yes' || val === 'true' || val === '1' || val === 'y';
}

export const simplifiCsvImporter: TransactionImporter = {
  id: 'simplifi_csv',
  label: 'Quicken Simplifi CSV',
  description:
    'Standard transaction export from Quicken Simplifi (Date, Account, Reviewed, Payee, Category, Exclusion, Amount).',
  fileExtensions: ['.csv'],

  detect(content: string, filename?: string): boolean {
    const firstLine = content.replace(/^\uFEFF/, '').split(/\r?\n/, 1)[0] ?? '';
    const cols = firstLine
      .split(',')
      .map((c) => c.trim().replace(/^"|"$/g, '').toLowerCase());
    const hasExpectedHeaders =
      cols.includes('date') &&
      cols.includes('account') &&
      cols.includes('payee') &&
      cols.includes('category') &&
      cols.includes('amount') &&
      (cols.includes('exclusion') || cols.includes('reviewed'));
    return hasExpectedHeaders || (filename ?? '').toLowerCase().includes('simplifi');
  },

  parse(content: string, options?: ParseOptions): ParseResult {
    const matrix = parseCsv(content);
    if (matrix.length === 0) {
      return { transactions: [], warnings: ['CSV file is empty.'] };
    }

    const header = matrix[0].map((h) => h.trim().toLowerCase());
    const idx = {
      date: header.indexOf('date'),
      account: header.indexOf('account'),
      reviewed: header.indexOf('reviewed'),
      payee: header.indexOf('payee'),
      category: header.indexOf('category'),
      exclusion: header.indexOf('exclusion'),
      amount: header.indexOf('amount'),
      notes: header.indexOf('notes'),
    };

    if (idx.date < 0 || idx.account < 0 || idx.payee < 0 || idx.amount < 0) {
      throw new Error(
        `Missing required Simplifi CSV columns. Found headers: ${matrix[0].join(', ')}`,
      );
    }

    const warnings: string[] = [];
    const dataRows = matrix.slice(1);

    // Collect all account names (from DB + this CSV) to detect Simplifi transfer rows
    // where Simplifi puts the counterparty account name into the Category column.
    const accountNamesLower = new Set<string>(
      (options?.knownAccountNames ?? []).map((a) => a.trim().toLowerCase()),
    );
    for (const r of dataRows) {
      const acc = (r[idx.account] ?? '').trim();
      if (acc) accountNamesLower.add(acc.toLowerCase());
    }

    const occurrenceMap = new Map<string, number>();
    const transactions: ParsedTransaction[] = [];

    for (let i = 0; i < dataRows.length; i++) {
      const r = dataRows[i];
      const rowNumber = i + 2;
      try {
        const rawDate = (r[idx.date] ?? '').trim();
        const accountName = (r[idx.account] ?? '').trim();
        const rawPayee = (r[idx.payee] ?? '').trim();
        const rawCategory = (idx.category >= 0 ? (r[idx.category] ?? '') : '').trim();
        const rawAmount = (r[idx.amount] ?? '').trim();

        if (!rawDate || !accountName || !rawAmount) {
          warnings.push(`Row ${rowNumber}: skipped due to missing date, account, or amount.`);
          continue;
        }

        const date = parseSimplifiDate(rawDate);
        const amountCents = parseAmountToCents(rawAmount);
        const originalPayee = rawPayee || 'Unknown Payee';
        const isReviewed = idx.reviewed >= 0 ? parseBoolYesNo(r[idx.reviewed]) : false;
        let isExcluded = idx.exclusion >= 0 ? parseBoolYesNo(r[idx.exclusion]) : false;
        const notes = idx.notes >= 0 && r[idx.notes]?.trim() ? r[idx.notes].trim() : null;

        const catLower = rawCategory.toLowerCase();
        const isCategoryAnAccount = rawCategory.length > 0 && accountNamesLower.has(catLower);
        const isCreditCardPayment =
          catLower === 'credit card payment' || catLower === 'transfer:credit card payment';
        const isGenericTransfer = catLower === 'transfer' || catLower.startsWith('transfer:');

        let isTransfer = false;
        let categoryFullName = rawCategory || 'Uncategorized';
        let inferredCategoryKind: CategoryKind = inferCategoryKind(categoryFullName);

        if (isCategoryAnAccount || isCreditCardPayment || isGenericTransfer) {
          isTransfer = true;
          isExcluded = true;
          inferredCategoryKind = 'transfer';
          const accountMeta = inferAccountMetadata(accountName);
          const targetMeta = isCategoryAnAccount ? inferAccountMetadata(rawCategory) : null;
          if (
            isCreditCardPayment ||
            accountMeta.accountType === 'credit_card' ||
            targetMeta?.accountType === 'credit_card'
          ) {
            categoryFullName = 'Transfer:Credit Card Payment';
          } else {
            categoryFullName = 'Transfer';
          }
        } else if (inferredCategoryKind === 'income' && amountCents > 0) {
          // Simplifi marks Income rows with Exclusion=yes (excluded from Spending Plan).
          // Keep regular income included in cmoney cash-flow & income reports!
          isExcluded = false;
        }

        const baseKey = `${accountName.toLowerCase()}|${date}|${amountCents}|${originalPayee.toLowerCase()}`;
        const occ = occurrenceMap.get(baseKey) ?? 0;
        occurrenceMap.set(baseKey, occ + 1);

        const dedupHash = computeDedupHash(
          'simplifi_csv',
          accountName,
          date,
          amountCents,
          originalPayee,
          occ,
        );

        const meta = inferAccountMetadata(accountName);

        transactions.push({
          rowNumber,
          date,
          accountName,
          inferredAccountType: meta.accountType,
          inferredMask: meta.mask,
          inferredInstitution: meta.institution,
          payee: originalPayee,
          originalPayee,
          categoryFullName,
          inferredCategoryKind,
          amountCents,
          isReviewed,
          isExcluded,
          isTransfer,
          notes,
          dedupHash,
        });
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        warnings.push(`Row ${rowNumber}: ${message}`);
      }
    }

    return { transactions, warnings };
  },
};
