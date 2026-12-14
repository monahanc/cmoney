import type { CategoryKind } from '../../../shared/types.js';
import { parseCsv } from './csv.js';
import { parseFlexibleDate, parseOptionalCents } from './holdings/types.js';
import {
  computeDedupHash,
  inferCategoryKind,
  type ParseOptions,
  type ParsedTransaction,
  type ParseResult,
  type TransactionImporter,
} from './types.js';

const CHASE_CATEGORY_MAP: Record<string, string> = {
  'food & drink': 'Dining & Drinks',
  groceries: 'Groceries',
  shopping: 'Shopping',
  travel: 'Travel',
  entertainment: 'Entertainment',
  'bills & utilities': 'Utilities',
  'fees & adjustments': 'Fees & Charges',
  'gifts & donations': 'Gifts & Donations',
  gas: 'Auto & Transport:Gas & Fuel',
  automotive: 'Auto & Transport',
  'health & wellness': 'Health',
  personal: 'Personal Care',
  home: 'Home',
  education: 'Education',
  'professional services': 'Work Expenses',
};

function mapChaseCategory(
  rawCategory: string,
  txType: string,
  description: string,
): { categoryFullName: string; kind: CategoryKind; isTransfer: boolean; isExcluded: boolean } {
  const typeLower = txType.trim().toLowerCase();
  const descLower = description.trim().toLowerCase();

  if (
    typeLower === 'payment' ||
    descLower.includes('payment thank you') ||
    descLower.includes('automatic payment')
  ) {
    return {
      categoryFullName: 'Transfer:Credit Card Payment',
      kind: 'transfer',
      isTransfer: true,
      isExcluded: true,
    };
  }

  const key = rawCategory.trim().toLowerCase();
  const mapped = CHASE_CATEGORY_MAP[key] || (rawCategory.trim() ? rawCategory.trim() : 'Uncategorized');
  return {
    categoryFullName: mapped,
    kind: inferCategoryKind(mapped),
    isTransfer: false,
    isExcluded: false,
  };
}

function extractChaseMask(filename: string): string | null {
  const m = /chase[^0-9]*(\d{4})\b/i.exec(filename) || /(?:^|[^0-9])(\d{4})(?:_activity|[^0-9])/i.exec(filename);
  return m ? m[1] : null;
}

export const chaseCreditImporter: TransactionImporter = {
  id: 'chase_credit_csv',
  label: 'Chase Credit Card CSV',
  description:
    'Activity CSV exported from Chase credit cards (Transaction Date, Post Date, Description, Category, Type, Amount, Memo).',
  fileExtensions: ['.csv'],

  detect(content: string, filename = ''): boolean {
    const firstLine = content.replace(/^\uFEFF/, '').split(/\r?\n/, 1)[0]?.toLowerCase() ?? '';
    return (
      (firstLine.includes('transaction date') &&
        firstLine.includes('post date') &&
        firstLine.includes('description') &&
        firstLine.includes('type') &&
        firstLine.includes('amount')) ||
      /^chase\d{4}/i.test(filename)
    );
  },

  parse(content: string, options?: ParseOptions): ParseResult {
    const matrix = parseCsv(content);
    const warnings: string[] = [];
    if (matrix.length < 2) {
      return { transactions: [], warnings: ['Chase CSV is empty.'] };
    }

    const header = matrix[0].map((h) => h.trim().toLowerCase());
    const idx = {
      txDate: header.indexOf('transaction date'),
      postDate: header.indexOf('post date'),
      description: header.indexOf('description'),
      category: header.indexOf('category'),
      type: header.indexOf('type'),
      amount: header.indexOf('amount'),
      memo: header.indexOf('memo'),
    };

    if (idx.txDate < 0 || idx.description < 0 || idx.amount < 0) {
      throw new Error(`Missing required Chase CSV columns. Found: ${matrix[0].join(', ')}`);
    }

    const filename = options?.filename ?? '';
    const mask = extractChaseMask(filename);
    const accountName = mask ? `Chase Credit Card - ${mask}` : 'Chase Credit Card';

    const occMap = new Map<string, number>();
    const transactions: ParsedTransaction[] = [];

    for (let i = 1; i < matrix.length; i++) {
      const row = matrix[i];
      const rawDate =
        (row[idx.txDate] ?? '').trim() ||
        (idx.postDate >= 0 ? (row[idx.postDate] ?? '').trim() : '');
      const date = parseFlexibleDate(rawDate);
      if (!date) {
        if (row.some((c) => c.trim())) {
          warnings.push(`Row ${i + 1}: unrecognized date "${rawDate}".`);
        }
        continue;
      }

      const description = (row[idx.description] ?? '').trim();
      if (!description) continue;

      const amountCents = parseOptionalCents(row[idx.amount]);
      if (amountCents === null) {
        warnings.push(`Row ${i + 1}: invalid amount "${row[idx.amount] ?? ''}".`);
        continue;
      }

      const rawCategory = idx.category >= 0 ? (row[idx.category] ?? '').trim() : '';
      const txType = idx.type >= 0 ? (row[idx.type] ?? '').trim() : '';
      const memo = idx.memo >= 0 ? (row[idx.memo] ?? '').trim() : '';
      const postDate = idx.postDate >= 0 ? parseFlexibleDate(row[idx.postDate]) : null;

      const mapped = mapChaseCategory(rawCategory, txType, description);

      const baseKey = `${accountName.toLowerCase()}|${date}|${amountCents}|${description.toLowerCase()}`;
      const occ = occMap.get(baseKey) ?? 0;
      occMap.set(baseKey, occ + 1);

      const dedupHash = computeDedupHash(
        'chase_credit_csv',
        accountName,
        date,
        amountCents,
        description,
        occ,
      );

      transactions.push({
        rowNumber: i + 1,
        date,
        accountName,
        inferredAccountType: 'credit_card',
        inferredMask: mask,
        inferredInstitution: 'Chase',
        payee: description,
        originalPayee: description,
        categoryFullName: mapped.categoryFullName,
        inferredCategoryKind: mapped.kind,
        amountCents,
        isReviewed: false,
        isExcluded: mapped.isExcluded,
        isTransfer: mapped.isTransfer,
        notes: memo || null,
        dedupHash,
        settlementDate: postDate,
      });
    }

    return { transactions, warnings };
  },
};
