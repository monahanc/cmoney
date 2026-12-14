import type { CategoryKind, InvestmentActivityType } from '../../../shared/types.js';
import { parseCsv } from './csv.js';
import {
  extractAccountMask,
  parseFlexibleDate,
  parseOptionalCents,
  parseOptionalFloat,
} from './holdings/types.js';
import {
  computeDedupHash,
  type ParseOptions,
  type ParsedTransaction,
  type ParseResult,
  type TransactionImporter,
} from './types.js';

function mapSchwabAction(
  actionRaw: string,
  amountCents: number,
  rawQty: number | null,
): {
  activityType: InvestmentActivityType;
  categoryFullName: string;
  categoryKind: CategoryKind;
  isTransfer: boolean;
  signedQty: number | null;
} {
  const a = actionRaw.trim().toLowerCase();
  const absQty = rawQty !== null ? Math.abs(rawQty) : null;

  if (a === 'buy' || a === 'bought') {
    return {
      activityType: 'buy',
      categoryFullName: 'Investment:Buy',
      categoryKind: 'transfer',
      isTransfer: false,
      signedQty: absQty,
    };
  }
  if (a === 'sell' || a === 'sold') {
    return {
      activityType: 'sell',
      categoryFullName: 'Investment:Sell',
      categoryKind: 'transfer',
      isTransfer: false,
      signedQty: absQty !== null ? -absQty : null,
    };
  }
  if (a.includes('reinvest shares')) {
    return {
      activityType: 'reinvest',
      categoryFullName: 'Investment:Reinvest',
      categoryKind: 'transfer',
      isTransfer: false,
      signedQty: absQty,
    };
  }
  if (a.includes('qualified dividend')) {
    return {
      activityType: 'qualified_dividend',
      categoryFullName: 'Investment:Qualified Dividend',
      categoryKind: 'income',
      isTransfer: false,
      signedQty: null,
    };
  }
  if (a.includes('dividend')) {
    return {
      activityType: 'dividend',
      categoryFullName: 'Investment:Dividend',
      categoryKind: 'income',
      isTransfer: false,
      signedQty: null,
    };
  }
  if (a.includes('interest')) {
    return {
      activityType: 'interest',
      categoryFullName: 'Investment:Interest',
      categoryKind: 'income',
      isTransfer: false,
      signedQty: null,
    };
  }
  if (a.includes('foreign tax')) {
    return {
      activityType: 'foreign_tax',
      categoryFullName: 'Investment:Foreign Tax',
      categoryKind: 'expense',
      isTransfer: false,
      signedQty: null,
    };
  }
  if (a.includes('moneylink') || a.includes('wire') || a.includes('deposit') || a.includes('ach')) {
    return {
      activityType: amountCents >= 0 ? 'deposit' : 'withdrawal',
      categoryFullName: 'Transfer:Investment Transfer',
      categoryKind: 'transfer',
      isTransfer: true,
      signedQty: null,
    };
  }
  if (a.includes('journal') || a.includes('transfer')) {
    return {
      activityType: 'transfer',
      categoryFullName: 'Transfer:Investment Transfer',
      categoryKind: 'transfer',
      isTransfer: true,
      signedQty: rawQty,
    };
  }
  if (a.includes('fee')) {
    return {
      activityType: 'fee',
      categoryFullName: 'Investment:Fee',
      categoryKind: 'expense',
      isTransfer: false,
      signedQty: rawQty,
    };
  }
  return {
    activityType: 'other',
    categoryFullName: 'Investment:Other',
    categoryKind: 'transfer',
    isTransfer: false,
    signedQty: rawQty,
  };
}

export const schwabTransactionsImporter: TransactionImporter = {
  id: 'schwab_transactions',
  label: 'Charles Schwab Transactions CSV',
  description:
    'Brokerage transaction history exported from Charles Schwab (Date, Action, Symbol, Description, Quantity, Price, Fees & Comm, Amount).',
  fileExtensions: ['.csv'],

  detect(content: string, filename = ''): boolean {
    const firstLine = content.replace(/^\uFEFF/, '').split(/\r?\n/, 1)[0]?.toLowerCase() ?? '';
    return (
      (firstLine.includes('action') &&
        firstLine.includes('fees & comm') &&
        firstLine.includes('symbol') &&
        firstLine.includes('amount')) ||
      (filename.toLowerCase().includes('schwab') && filename.toLowerCase().includes('transaction'))
    );
  },

  parse(content: string, options?: ParseOptions): ParseResult {
    const matrix = parseCsv(content);
    const warnings: string[] = [];
    if (matrix.length < 2) {
      return { transactions: [], warnings: ['Schwab transactions CSV is empty.'] };
    }

    const filename = options?.filename ?? '';
    const mask = extractAccountMask(filename);
    const accountName = mask ? `Schwab Individual ...${mask}` : 'Schwab Individual';

    const header = matrix[0].map((h) => h.trim().toLowerCase());
    const idx = {
      date: header.indexOf('date'),
      action: header.indexOf('action'),
      symbol: header.indexOf('symbol'),
      description: header.indexOf('description'),
      quantity: header.indexOf('quantity'),
      price: header.indexOf('price'),
      fees: header.findIndex((h) => h.startsWith('fees')),
      amount: header.indexOf('amount'),
    };

    if (idx.date < 0 || idx.action < 0 || idx.amount < 0) {
      throw new Error(`Missing required Schwab transaction columns. Found: ${matrix[0].join(', ')}`);
    }

    const occMap = new Map<string, number>();
    const transactions: ParsedTransaction[] = [];

    for (let i = 1; i < matrix.length; i++) {
      const row = matrix[i];
      const rawDate = (row[idx.date] ?? '').trim();
      const action = (row[idx.action] ?? '').trim();
      if (!rawDate || !action) continue;

      // Schwab sometimes formats dates like "11/18/2026 as of 11/17/2026"
      const date = parseFlexibleDate(rawDate.split(/\s+as of\s+/i)[0]);
      if (!date) {
        warnings.push(`Row ${i + 1}: unrecognized date "${rawDate}".`);
        continue;
      }

      const symbol = (idx.symbol >= 0 ? row[idx.symbol] : '')?.trim().toUpperCase() || null;
      const description = (idx.description >= 0 ? row[idx.description] : '')?.trim() || action;
      const rawQty = idx.quantity >= 0 ? parseOptionalFloat(row[idx.quantity]) : null;
      const unitPrice = idx.price >= 0 ? parseOptionalFloat(row[idx.price]) : null;
      const feesCents = idx.fees >= 0 ? parseOptionalCents(row[idx.fees]) : null;
      const amountCents = parseOptionalCents(row[idx.amount]) ?? 0;

      const mapped = mapSchwabAction(action, amountCents, rawQty);
      const originalPayee = symbol ? `${action}: ${symbol} — ${description}` : `${action}: ${description}`;
      const payee = symbol ? `${action} ${symbol}` : description;

      const baseKey = `${accountName.toLowerCase()}|${date}|${amountCents}|${originalPayee.toLowerCase()}|${mapped.signedQty ?? ''}`;
      const occ = occMap.get(baseKey) ?? 0;
      occMap.set(baseKey, occ + 1);

      const dedupHash = computeDedupHash(
        'schwab_transactions',
        accountName,
        date,
        amountCents,
        `${originalPayee}|${mapped.signedQty ?? ''}`,
        occ,
      );

      transactions.push({
        rowNumber: i + 1,
        date,
        accountName,
        inferredAccountType: 'investment',
        inferredMask: mask,
        inferredInstitution: 'Charles Schwab',
        payee,
        originalPayee,
        categoryFullName: mapped.categoryFullName,
        inferredCategoryKind: mapped.categoryKind,
        amountCents,
        isReviewed: false,
        isExcluded: true,
        isTransfer: mapped.isTransfer,
        notes: description !== payee ? description : null,
        dedupHash,
        activityType: mapped.activityType,
        symbol,
        quantity: mapped.signedQty,
        unitPrice,
        feesCents: feesCents !== null ? Math.abs(feesCents) : null,
        settlementDate: null,
      });
    }

    return { transactions, warnings };
  },
};
