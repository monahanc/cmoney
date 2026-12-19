import type { AccountType, CategoryKind } from '../../../shared/types.js';
import { parseCsv } from './csv.js';
import { parseFlexibleDate, parseOptionalCents } from './holdings/types.js';
import {
  computeDedupHash,
  type ParseOptions,
  type ParsedTransaction,
  type ParseResult,
  type TransactionImporter,
} from './types.js';

function splitHeaderLine(firstLine: string): string[] {
  const delimiter = firstLine.includes('\t') && !firstLine.includes(',') ? '\t' : ',';
  return firstLine
    .split(delimiter)
    .map((c) => c.trim().replace(/^"|"$/g, '').toLowerCase());
}

function parseDelimited(content: string): string[][] {
  const cleaned = content.replace(/^\uFEFF/, '');
  const firstLine = cleaned.split(/\r?\n/, 1)[0] ?? '';
  if (firstLine.includes('\t') && !firstLine.includes(',')) {
    return cleaned
      .split(/\r?\n/)
      .map((line) => line.split('\t').map((cell) => cell.trim().replace(/^"|"$/g, '')))
      .filter((row) => row.some((cell) => cell.length > 0));
  }
  return parseCsv(content);
}

function isLikelyYear(fourDigits: string): boolean {
  const n = Number(fourDigits);
  return n >= 1990 && n <= 2099;
}

/**
 * Extracts a 4-digit account mask from common U.S. Bank export filenames
 * (e.g. "Checking - 1234.csv", "Credit Card - 5678_2026-01-01_2026-12-19.csv",
 * "USBank_Savings_x9012.csv"), while avoiding date years like 2026.
 */
function extractUsBankMask(filename: string): string | null {
  if (!filename) return null;
  const stem = filename.replace(/\.[^.]+$/, '');

  // Strip US (MM-DD-YYYY) and ISO/compact (YYYY-MM-DD / YYYYMMDD) dates first
  // so date components are never mistaken for a 4-digit account mask.
  const withoutDates = stem
    .replace(/(?<!\d)\d{2}([-/])\d{2}\1(?:19|20)\d{2}(?!\d)/g, ' ')
    .replace(/(?<!\d)(?:19|20)\d{2}(?:([-/])\d{2}\1\d{2}|\d{4})(?!\d)/g, ' ');

  const explicitPatterns = [
    /(?:x+|•+|\*+)(\d{4})(?!\d)/i,
    /(?:checking|savings|credit\s*card|card|us\s*bank|usbank)[^0-9]*?(\d{4})(?!\d)/i,
    /-\s*(\d{4})(?!\d)/,
  ];

  for (const re of explicitPatterns) {
    const m = re.exec(withoutDates);
    if (m) {
      return m[1];
    }
  }

  const fallback = /(?<!\d)(\d{4})(?!\d)/.exec(withoutDates);
  if (fallback && !isLikelyYear(fallback[1])) {
    return fallback[1];
  }
  return null;
}

function isUsBankCardMetadataMemo(memo: string): boolean {
  const trimmed = memo.trim();
  return (
    /^\d{10,};\s*[\d\s;]*$/.test(trimmed) ||
    /^[a-z0-9\s/-]{1,32};\s*\d{4,5};\s*;\s*(?:;\s*)*$/i.test(trimmed)
  );
}

function cleanUsBankMemo(rawMemo: string): string | null {
  const trimmed = rawMemo.trim();
  if (!trimmed) return null;
  if (isUsBankCardMetadataMemo(trimmed)) return null;

  const withoutBoilerplate = trimmed.replace(/^download from usbank\.com\.?\s*/i, '').trim();
  return withoutBoilerplate || null;
}

function inferUsBankAccountType(
  filename: string,
  rows: string[][],
  memoIdx: number,
  nameIdx: number,
): AccountType {
  const lowerFile = filename.toLowerCase();
  if (lowerFile.includes('saving')) return 'savings';
  if (lowerFile.includes('checking')) return 'checking';
  if (
    lowerFile.includes('credit') ||
    lowerFile.includes('card') ||
    lowerFile.includes('visa') ||
    lowerFile.includes('altitude') ||
    lowerFile.includes('cash+') ||
    lowerFile.includes('smartly')
  ) {
    return 'credit_card';
  }

  let hasAcquirerRef = false;
  let hasDepositBoilerplate = false;
  for (let i = 1; i < Math.min(rows.length, 30); i++) {
    const memo = memoIdx >= 0 ? (rows[i][memoIdx] ?? '').trim() : '';
    const name = nameIdx >= 0 ? (rows[i][nameIdx] ?? '').trim().toLowerCase() : '';
    if (memo && isUsBankCardMetadataMemo(memo)) {
      hasAcquirerRef = true;
    }
    if (
      memo.toLowerCase().includes('download from usbank.com') ||
      name.includes('direct deposit') ||
      name.includes('atm withdrawal') ||
      name.includes('mobile check deposit')
    ) {
      hasDepositBoilerplate = true;
    }
  }

  if (hasAcquirerRef && !hasDepositBoilerplate) return 'credit_card';
  return 'checking';
}

function defaultAccountName(accountType: AccountType, mask: string | null): string {
  const label =
    accountType === 'credit_card'
      ? 'U.S. Bank Credit Card'
      : accountType === 'savings'
        ? 'U.S. Bank Savings'
        : 'U.S. Bank Checking';
  return mask ? `${label} - ${mask}` : label;
}

function classifyUsBankRow(
  name: string,
  amountCents: number,
  accountType: AccountType,
): {
  categoryFullName: string;
  kind: CategoryKind;
  isTransfer: boolean;
  isExcluded: boolean;
} {
  const lower = name.trim().replace(/\s+/g, ' ').toLowerCase();

  if (
    accountType === 'credit_card' &&
    amountCents > 0 &&
    (lower.includes('payment thank you') ||
      lower.includes('automatic payment') ||
      lower.includes('online payment') ||
      lower.includes('mobile payment') ||
      lower.includes('autopay') ||
      lower.includes('payment - thank you'))
  ) {
    return {
      categoryFullName: 'Transfer:Credit Card Payment',
      kind: 'transfer',
      isTransfer: true,
      isExcluded: true,
    };
  }

  if (
    accountType !== 'credit_card' &&
    amountCents < 0 &&
    (lower.includes('credit card payment') ||
      lower.includes('chase credit crd') ||
      lower.includes('citi card') ||
      lower.includes('citi autopay') ||
      lower.includes('applecard') ||
      lower.includes('apple card') ||
      lower.includes('bilt payment') ||
      lower.includes('bilt card') ||
      lower.includes('cardmember serv') ||
      lower.includes('amex epayment') ||
      lower.includes('pmt u.s. bank') ||
      lower.includes('pmt us bank') ||
      lower.includes('us bank credit card'))
  ) {
    return {
      categoryFullName: 'Transfer:Credit Card Payment',
      kind: 'transfer',
      isTransfer: true,
      isExcluded: true,
    };
  }

  if (
    lower.includes('online banking transfer') ||
    lower.includes('mobile banking transfer') ||
    lower.includes('internet transfer') ||
    lower.includes('internal transfer') ||
    lower.includes('funds transfer') ||
    /\bxfr\b/.test(lower) ||
    lower.startsWith('transfer to ') ||
    lower.startsWith('transfer from ')
  ) {
    return {
      categoryFullName: 'Transfer',
      kind: 'transfer',
      isTransfer: true,
      isExcluded: true,
    };
  }

  if (
    amountCents > 0 &&
    (lower.includes('interest paid') ||
      lower.includes('interest earned') ||
      lower.includes('interest credit'))
  ) {
    return {
      categoryFullName: 'Personal Income:Interest Earned',
      kind: 'income',
      isTransfer: false,
      isExcluded: false,
    };
  }

  if (amountCents > 0 && lower.includes('payroll')) {
    return {
      categoryFullName: 'Personal Income:Paycheck',
      kind: 'income',
      isTransfer: false,
      isExcluded: false,
    };
  }

  return {
    categoryFullName: 'Uncategorized',
    kind: 'uncategorized',
    isTransfer: false,
    isExcluded: false,
  };
}

export const usbankBankingImporter: TransactionImporter = {
  id: 'usbank_banking_csv',
  label: 'U.S. Bank CSV (Checking, Savings & Credit Card)',
  description:
    'Transaction CSV exported from U.S. Bank checking, savings, or credit card accounts (Date, Transaction, Name, Memo, Amount).',
  fileExtensions: ['.csv'],

  detect(content: string): boolean {
    const firstLine = content.replace(/^\uFEFF/, '').split(/\r?\n/, 1)[0] ?? '';
    const cols = splitHeaderLine(firstLine);
    return (
      cols.includes('date') &&
      cols.includes('transaction') &&
      cols.includes('name') &&
      cols.includes('memo') &&
      cols.includes('amount')
    );
  },

  parse(content: string, options?: ParseOptions): ParseResult {
    const matrix = parseDelimited(content);
    const warnings: string[] = [];
    if (matrix.length < 2) {
      return { transactions: [], warnings: ['U.S. Bank CSV is empty.'] };
    }

    const header = matrix[0].map((h) => h.trim().toLowerCase());
    const idx = {
      date: header.indexOf('date'),
      transaction: header.indexOf('transaction'),
      name: header.indexOf('name'),
      memo: header.indexOf('memo'),
      amount: header.indexOf('amount'),
    };

    if (idx.date < 0 || idx.name < 0 || idx.amount < 0) {
      throw new Error(`Missing required U.S. Bank CSV columns. Found: ${matrix[0].join(', ')}`);
    }

    const filename = options?.filename ?? '';
    const mask = extractUsBankMask(filename);
    const accountType = inferUsBankAccountType(filename, matrix, idx.memo, idx.name);
    const accountName = defaultAccountName(accountType, mask);

    const occMap = new Map<string, number>();
    const transactions: ParsedTransaction[] = [];

    for (let i = 1; i < matrix.length; i++) {
      const row = matrix[i];
      const rawDate = (row[idx.date] ?? '').trim();
      const date = parseFlexibleDate(rawDate);
      if (!date) {
        if (row.some((c) => c.trim())) {
          warnings.push(`Row ${i + 1}: unrecognized date "${rawDate}".`);
        }
        continue;
      }

      const name = (row[idx.name] ?? '').trim();
      if (!name) {
        warnings.push(`Row ${i + 1}: skipped due to missing payee name.`);
        continue;
      }

      const rawAmountCents = parseOptionalCents(row[idx.amount]);
      if (rawAmountCents === null) {
        warnings.push(`Row ${i + 1}: invalid amount "${row[idx.amount] ?? ''}".`);
        continue;
      }

      const txDir = idx.transaction >= 0 ? (row[idx.transaction] ?? '').trim().toLowerCase() : '';
      let amountCents = rawAmountCents;
      if (txDir === 'debit' && amountCents > 0) {
        amountCents = -amountCents;
      } else if (txDir === 'credit' && amountCents < 0) {
        amountCents = Math.abs(amountCents);
      }

      const rawMemo = idx.memo >= 0 ? (row[idx.memo] ?? '') : '';
      const notes = cleanUsBankMemo(rawMemo);
      const classified = classifyUsBankRow(name, amountCents, accountType);

      const baseKey = `${accountName.toLowerCase()}|${date}|${amountCents}|${name.toLowerCase()}`;
      const occ = occMap.get(baseKey) ?? 0;
      occMap.set(baseKey, occ + 1);

      const dedupHash = computeDedupHash(
        'usbank_banking_csv',
        accountName,
        date,
        amountCents,
        name,
        occ,
      );

      transactions.push({
        rowNumber: i + 1,
        date,
        accountName,
        inferredAccountType: accountType,
        inferredMask: mask,
        inferredInstitution: 'U.S. Bank',
        payee: name,
        originalPayee: name,
        categoryFullName: classified.categoryFullName,
        inferredCategoryKind: classified.kind,
        amountCents,
        isReviewed: false,
        isExcluded: classified.isExcluded,
        isTransfer: classified.isTransfer,
        notes,
        dedupHash,
      });
    }

    return { transactions, warnings };
  },
};
