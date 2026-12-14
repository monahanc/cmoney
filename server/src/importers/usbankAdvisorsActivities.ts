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
  type ParsedTransaction,
  type ParseResult,
  type TransactionImporter,
} from './types.js';

function mapUsBankActivityType(
  txTypeRaw: string,
  amountCents: number,
  rawQty: number | null,
): {
  activityType: InvestmentActivityType;
  categoryFullName: string;
  categoryKind: CategoryKind;
  isTransfer: boolean;
  signedQty: number | null;
} {
  const t = txTypeRaw.trim().toLowerCase();
  if (t === 'buy') {
    return {
      activityType: 'buy',
      categoryFullName: 'Investment:Buy',
      categoryKind: 'transfer',
      isTransfer: false,
      signedQty: rawQty !== null ? Math.abs(rawQty) : null,
    };
  }
  if (t === 'sell') {
    return {
      activityType: 'sell',
      categoryFullName: 'Investment:Sell',
      categoryKind: 'transfer',
      isTransfer: false,
      signedQty: rawQty !== null ? -Math.abs(rawQty) : null,
    };
  }
  if (t === 'deposit' || t === 'withdrawal' || t.includes('eft') || t.includes('transfer')) {
    return {
      activityType: amountCents >= 0 ? 'deposit' : 'withdrawal',
      categoryFullName: 'Transfer:Investment Transfer',
      categoryKind: 'transfer',
      isTransfer: true,
      signedQty: null,
    };
  }
  if (t.includes('dividend')) {
    return {
      activityType: t.includes('qualified') ? 'qualified_dividend' : 'dividend',
      categoryFullName: t.includes('qualified')
        ? 'Investment:Qualified Dividend'
        : 'Investment:Dividend',
      categoryKind: 'income',
      isTransfer: false,
      signedQty: rawQty,
    };
  }
  if (t.includes('interest')) {
    return {
      activityType: 'interest',
      categoryFullName: 'Investment:Interest',
      categoryKind: 'income',
      isTransfer: false,
      signedQty: null,
    };
  }
  if (t.includes('fee')) {
    return {
      activityType: 'fee',
      categoryFullName: 'Investment:Fee',
      categoryKind: 'expense',
      isTransfer: false,
      signedQty: null,
    };
  }
  if (t === 'journal') {
    return {
      activityType: 'transfer',
      categoryFullName: 'Transfer:Investment Transfer',
      categoryKind: 'transfer',
      isTransfer: true,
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

export const usbankAdvisorsActivitiesImporter: TransactionImporter = {
  id: 'usbank_advisors_activities',
  label: 'U.S. Bancorp Advisors Activities CSV',
  description:
    'Activities report exported from U.S. Bancorp Advisors (Run date, Entry date, Transaction type, Symbol, Quantity, Price, Amount, Trade date, Settlement date).',
  fileExtensions: ['.csv'],

  detect(content: string, filename = ''): boolean {
    const clean = content.replace(/^\uFEFF/, '');
    const firstLine = clean.split(/\r?\n/, 1)[0]?.toLowerCase() ?? '';
    return (
      (firstLine.includes('run date') &&
        firstLine.includes('entry date') &&
        firstLine.includes('transaction type') &&
        firstLine.includes('trade date')) ||
      (filename.toLowerCase().includes('usbankadvisors') &&
        filename.toLowerCase().includes('activities'))
    );
  },

  parse(content: string): ParseResult {
    const matrix = parseCsv(content);
    const warnings: string[] = [];
    if (matrix.length < 2) {
      return { transactions: [], warnings: ['U.S. Bancorp Advisors activities CSV is empty.'] };
    }

    const header = matrix[0].map((h) => h.trim().toLowerCase());
    const idx = {
      accountNumber: header.indexOf('account number'),
      accountName: header.indexOf('account name'),
      runDate: header.indexOf('run date'),
      entryDate: header.indexOf('entry date'),
      txType: header.indexOf('transaction type'),
      txDesc: header.indexOf('transaction description'),
      symbol: header.indexOf('symbol'),
      description: header.indexOf('description'),
      price: header.findIndex((h) => h.startsWith('price')),
      quantity: header.indexOf('quantity'),
      commission: header.findIndex((h) => h.startsWith('commission')),
      fees: header.findIndex((h) => h.startsWith('fees')),
      amount: header.findIndex((h) => h.startsWith('amount')),
      tradeDate: header.indexOf('trade date'),
      settlementDate: header.indexOf('settlement date'),
    };

    if (idx.txType < 0 || idx.amount < 0) {
      throw new Error('Missing required columns in U.S. Bancorp Advisors activities CSV.');
    }

    const occMap = new Map<string, number>();
    const transactions: ParsedTransaction[] = [];

    for (let i = 1; i < matrix.length; i++) {
      const row = matrix[i];
      const firstCell = (row[0] ?? '').trim();
      const firstLower = firstCell.toLowerCase();

      if (
        !firstCell ||
        firstLower.startsWith('disclosure') ||
        firstLower.startsWith('this download') ||
        firstLower.startsWith('use this file') ||
        firstLower.startsWith('for official') ||
        firstLower.startsWith('timestamp:')
      ) {
        continue;
      }

      const txType = (row[idx.txType] ?? '').trim();
      if (!txType) continue;

      const rawDate =
        (idx.tradeDate >= 0 ? row[idx.tradeDate] : '')?.trim() ||
        (idx.entryDate >= 0 ? row[idx.entryDate] : '')?.trim() ||
        (idx.runDate >= 0 ? row[idx.runDate] : '')?.trim() ||
        '';
      const date = parseFlexibleDate(rawDate);
      if (!date) {
        warnings.push(`Row ${i + 1}: unrecognized date "${rawDate}".`);
        continue;
      }

      const settlementDate =
        idx.settlementDate >= 0 ? parseFlexibleDate(row[idx.settlementDate]) : null;
      const rawAcctNum = idx.accountNumber >= 0 ? (row[idx.accountNumber] ?? '').trim() : '';
      const rawAcctName = idx.accountName >= 0 ? (row[idx.accountName] ?? '').trim() : 'Advisory';
      const accountName = rawAcctName.toLowerCase().includes('u.s. bancorp')
        ? rawAcctName
        : `U.S. Bancorp Advisors — ${rawAcctName}`;
      const mask = extractAccountMask(rawAcctName) || extractAccountMask(rawAcctNum);

      const symbol = (idx.symbol >= 0 ? row[idx.symbol] : '')?.trim().toUpperCase() || null;
      const txDesc = (idx.txDesc >= 0 ? row[idx.txDesc] : '')?.trim() || txType;
      const rawQty = idx.quantity >= 0 ? parseOptionalFloat(row[idx.quantity]) : null;
      const unitPrice = idx.price >= 0 ? parseOptionalFloat(row[idx.price]) : null;
      const commCents = idx.commission >= 0 ? (parseOptionalCents(row[idx.commission]) ?? 0) : 0;
      const feeCents = idx.fees >= 0 ? (parseOptionalCents(row[idx.fees]) ?? 0) : 0;
      const totalFees = Math.abs(commCents) + Math.abs(feeCents);
      const amountCents = parseOptionalCents(row[idx.amount]) ?? 0;

      const mapped = mapUsBankActivityType(txType, amountCents, rawQty);
      const originalPayee = symbol ? `${txType}: ${symbol} — ${txDesc}` : `${txType}: ${txDesc}`;
      const payee = symbol ? `${txType} ${symbol}` : txDesc;

      const baseKey = `${accountName.toLowerCase()}|${date}|${amountCents}|${originalPayee.toLowerCase()}|${mapped.signedQty ?? ''}`;
      const occ = occMap.get(baseKey) ?? 0;
      occMap.set(baseKey, occ + 1);

      const dedupHash = computeDedupHash(
        'usbank_advisors_activities',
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
        inferredInstitution: 'U.S. Bancorp Advisors',
        payee,
        originalPayee,
        categoryFullName: mapped.categoryFullName,
        inferredCategoryKind: mapped.categoryKind,
        amountCents,
        isReviewed: false,
        isExcluded: true,
        isTransfer: mapped.isTransfer,
        notes: txDesc !== payee ? txDesc : null,
        dedupHash,
        activityType: mapped.activityType,
        symbol,
        quantity: mapped.signedQty,
        unitPrice,
        feesCents: totalFees > 0 ? totalFees : null,
        settlementDate,
      });
    }

    return { transactions, warnings };
  },
};
