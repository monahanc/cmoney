import crypto from 'node:crypto';
import type { AccountType, CategoryKind, InvestmentActivityType } from '../../../shared/types.js';

export interface ParsedTransaction {
  rowNumber: number;
  date: string; // YYYY-MM-DD
  accountName: string;
  inferredAccountType: AccountType;
  inferredMask: string | null;
  inferredInstitution: string | null;
  payee: string;
  originalPayee: string;
  categoryFullName: string;
  inferredCategoryKind: CategoryKind;
  amountCents: number;
  isReviewed: boolean;
  isExcluded: boolean;
  isTransfer: boolean;
  notes: string | null;
  dedupHash: string;
  activityType?: InvestmentActivityType | null;
  symbol?: string | null;
  quantity?: number | null;
  unitPrice?: number | null;
  feesCents?: number | null;
  settlementDate?: string | null;
}

export interface ParseOptions {
  knownAccountNames?: string[];
  filename?: string;
}

export interface ParseResult {
  transactions: ParsedTransaction[];
  warnings: string[];
}

export interface TransactionImporter {
  id: string;
  label: string;
  description: string;
  fileExtensions: string[];
  detect(content: string, filename?: string): boolean;
  parse(content: string, options?: ParseOptions): ParseResult;
}

export function computeDedupHash(
  sourceId: string,
  accountName: string,
  date: string,
  amountCents: number,
  originalPayee: string,
  occurrenceIndex: number,
): string {
  const payload = [
    sourceId,
    accountName.trim().toLowerCase(),
    date,
    String(amountCents),
    originalPayee.trim().toLowerCase(),
    String(occurrenceIndex),
  ].join('|');
  return crypto.createHash('sha256').update(payload).digest('hex').slice(0, 32);
}

export function inferAccountMetadata(accountName: string): {
  accountType: AccountType;
  mask: string | null;
  institution: string | null;
} {
  const lower = accountName.toLowerCase();
  const maskMatch = /(?:-\s*|\b)(\d{4})\b\s*$/.exec(accountName.trim());
  const mask = maskMatch ? maskMatch[1] : null;

  let accountType: AccountType = 'other';
  if (lower.includes('checking')) accountType = 'checking';
  else if (lower.includes('saving')) accountType = 'savings';
  else if (
    lower.includes('credit') ||
    lower.includes('visa') ||
    lower.includes('mastercard') ||
    lower.includes('amex') ||
    lower.includes('discover') ||
    lower.includes('card')
  ) {
    accountType = 'credit_card';
  } else if (
    lower.includes('401k') ||
    lower.includes('ira') ||
    lower.includes('brokerage') ||
    lower.includes('invest') ||
    lower.includes('fidelity') ||
    lower.includes('vanguard')
  ) {
    accountType = 'investment';
  } else if (lower.includes('cash') || lower.includes('wallet')) {
    accountType = 'cash';
  } else if (lower.includes('loan') || lower.includes('mortgage')) {
    accountType = 'loan';
  }

  let institution: string | null = null;
  if (lower.includes('citi')) institution = 'Citi';
  else if (lower.includes('chase')) institution = 'Chase';
  else if (lower.includes('u.s. bank') || lower.includes('us bank')) institution = 'U.S. Bank';
  else if (lower.includes('apple')) institution = 'Apple Card';
  else if (lower.includes('fidelity')) institution = 'Fidelity';
  else if (lower.includes('amex') || lower.includes('american express')) institution = 'American Express';
  else if (lower.includes('bilt')) institution = 'Bilt';

  return { accountType, mask, institution };
}

export function inferCategoryKind(fullName: string): CategoryKind {
  const lower = fullName.trim().toLowerCase();
  if (!lower || lower === 'uncategorized') return 'uncategorized';
  if (
    lower === 'transfer' ||
    lower.startsWith('transfer:') ||
    lower === 'credit card payment' ||
    lower.includes('credit card payment')
  ) {
    return 'transfer';
  }
  if (
    lower.includes('income') ||
    lower.includes('paycheck') ||
    lower.includes('salary') ||
    lower.includes('interest earned') ||
    lower.includes('dividend') ||
    lower.includes('bonus')
  ) {
    return 'income';
  }
  return 'expense';
}
