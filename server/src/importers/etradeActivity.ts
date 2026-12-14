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

function mapEtradeType(
  activityRaw: string,
  description: string,
  amountCents: number,
  rawQty: number | null,
): {
  activityType: InvestmentActivityType;
  categoryFullName: string;
  categoryKind: CategoryKind;
  isTransfer: boolean;
  signedQty: number | null;
} {
  const a = activityRaw.trim().toLowerCase();
  const d = description.toLowerCase();

  if (a === 'sold' || a === 'sell') {
    return {
      activityType: 'sell',
      categoryFullName: 'Investment:Sell',
      categoryKind: 'transfer',
      isTransfer: false,
      signedQty: rawQty !== null ? -Math.abs(rawQty) : null,
    };
  }
  if (a === 'bought' || a === 'buy') {
    return {
      activityType: 'buy',
      categoryFullName: 'Investment:Buy',
      categoryKind: 'transfer',
      isTransfer: false,
      signedQty: rawQty !== null ? Math.abs(rawQty) : null,
    };
  }
  if (a.includes('online transfer') || a.includes('ach') || a.includes('wire')) {
    return {
      activityType: amountCents >= 0 ? 'deposit' : 'withdrawal',
      categoryFullName: 'Transfer:Investment Transfer',
      categoryKind: 'transfer',
      isTransfer: true,
      signedQty: null,
    };
  }
  if (a === 'transfer') {
    return {
      activityType: 'transfer',
      categoryFullName: 'Transfer:Investment Transfer',
      categoryKind: 'transfer',
      isTransfer: true,
      signedQty: rawQty,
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
  if (a.includes('dividend')) {
    return {
      activityType: 'dividend',
      categoryFullName: 'Investment:Dividend',
      categoryKind: 'income',
      isTransfer: false,
      signedQty: rawQty,
    };
  }
  if (a.includes('adjustment') && (d.includes('sp company due') || d.includes('tax'))) {
    return {
      activityType: 'tax_withholding',
      categoryFullName: 'Investment:Tax Withholding',
      categoryKind: 'expense',
      isTransfer: false,
      signedQty: null,
    };
  }
  if (a.includes('fee')) {
    return {
      activityType: 'fee',
      categoryFullName: 'Investment:Fee',
      categoryKind: 'expense',
      isTransfer: false,
      signedQty: null,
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

export const etradeActivityImporter: TransactionImporter = {
  id: 'etrade_activity',
  label: 'E*TRADE / Morgan Stanley Activity CSV',
  description:
    'Brokerage & Stock Plan activity export from E*TRADE / Morgan Stanley (Activity/Trade Date, Activity Type, Description, Symbol, Quantity #, Price $, Amount $, Commission).',
  fileExtensions: ['.csv'],

  detect(content: string, filename = ''): boolean {
    const clean = content.replace(/^\uFEFF/, '').toLowerCase();
    return (
      (clean.includes('activity/trade date') &&
        clean.includes('activity type') &&
        clean.includes('quantity #')) ||
      filename.toLowerCase().includes('etrade') ||
      filename.toLowerCase().includes('morganstanley')
    );
  },

  parse(content: string): ParseResult {
    const matrix = parseCsv(content);
    const warnings: string[] = [];

    let accountName = 'Stock Plan — Individual Brokerage';
    let mask: string | null = null;
    let headerIdx = -1;

    for (let i = 0; i < Math.min(matrix.length, 15); i++) {
      const firstCell = (matrix[i][0] ?? '').trim();
      const firstLower = firstCell.toLowerCase();
      if (firstLower.startsWith('account activity for')) {
        const m = /account activity for\s+(.+?)(?:\s+from\s+.+)?$/i.exec(firstCell);
        if (m) {
          const rawAcct = m[1].trim();
          mask = extractAccountMask(rawAcct);
          accountName = mask ? `Stock Plan — Individual ...${mask}` : `Stock Plan — ${rawAcct}`;
        }
      }
      if (firstLower === 'activity/trade date') {
        headerIdx = i;
        break;
      }
    }

    if (headerIdx < 0) {
      throw new Error('Could not find E*TRADE / Morgan Stanley "Activity/Trade Date" header row.');
    }

    const header = matrix[headerIdx].map((h) => h.trim().toLowerCase());
    const idx = {
      tradeDate: header.indexOf('activity/trade date'),
      txDate: header.indexOf('transaction date'),
      settlementDate: header.indexOf('settlement date'),
      activityType: header.indexOf('activity type'),
      description: header.indexOf('description'),
      symbol: header.indexOf('symbol'),
      quantity: header.findIndex((h) => h.startsWith('quantity')),
      price: header.findIndex((h) => h.startsWith('price')),
      amount: header.findIndex((h) => h.startsWith('amount')),
      commission: header.indexOf('commission'),
      note: header.indexOf('note'),
    };

    const occMap = new Map<string, number>();
    const transactions: ParsedTransaction[] = [];

    for (let i = headerIdx + 1; i < matrix.length; i++) {
      const row = matrix[i];
      const rawDate = (row[idx.tradeDate] ?? '').trim();
      const date = parseFlexibleDate(rawDate);
      if (!date) continue; // skips blank/footer disclaimer paragraphs cleanly

      const activityRaw = (row[idx.activityType] ?? '').trim();
      if (!activityRaw) continue;

      const settlementDate =
        idx.settlementDate >= 0 ? parseFlexibleDate(row[idx.settlementDate]) : null;
      const rawSymbol = (idx.symbol >= 0 ? row[idx.symbol] : '')?.trim().toUpperCase();
      const symbol = rawSymbol && rawSymbol !== '--' ? rawSymbol : null;
      const description = (idx.description >= 0 ? row[idx.description] : '')?.trim() || activityRaw;
      const rawQty = idx.quantity >= 0 ? parseOptionalFloat(row[idx.quantity]) : null;
      const unitPrice = idx.price >= 0 ? parseOptionalFloat(row[idx.price]) : null;
      const amountCents = parseOptionalCents(row[idx.amount]) ?? 0;
      const commissionCents = idx.commission >= 0 ? parseOptionalCents(row[idx.commission]) : null;
      const rawNote = (idx.note >= 0 ? row[idx.note] : '')?.trim();
      const note = rawNote && rawNote !== '--' ? rawNote : null;

      const mapped = mapEtradeType(activityRaw, description, amountCents, rawQty);
      const originalPayee = symbol
        ? `${activityRaw}: ${symbol} — ${description}`
        : `${activityRaw}: ${description}`;
      const payee = symbol ? `${activityRaw} ${symbol}` : description;

      const baseKey = `${accountName.toLowerCase()}|${date}|${amountCents}|${originalPayee.toLowerCase()}|${mapped.signedQty ?? ''}`;
      const occ = occMap.get(baseKey) ?? 0;
      occMap.set(baseKey, occ + 1);

      const dedupHash = computeDedupHash(
        'etrade_activity',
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
        inferredInstitution: 'Stock Plan',
        payee,
        originalPayee,
        categoryFullName: mapped.categoryFullName,
        inferredCategoryKind: mapped.categoryKind,
        amountCents,
        isReviewed: false,
        isExcluded: true,
        isTransfer: mapped.isTransfer,
        notes: [description !== payee ? description : '', note ?? ''].filter(Boolean).join(' · ') || null,
        dedupHash,
        activityType: mapped.activityType,
        symbol,
        quantity: mapped.signedQty,
        unitPrice,
        feesCents: commissionCents && commissionCents !== 0 ? Math.abs(commissionCents) : null,
        settlementDate,
      });
    }

    return { transactions, warnings };
  },
};
