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

function mapFidelity401kType(
  txTypeRaw: string,
  contributedByRaw: string,
  sourceRaw: string,
): {
  activityType: InvestmentActivityType;
  categoryFullName: string;
  categoryKind: CategoryKind;
  isTransfer: boolean;
} {
  const t = txTypeRaw.trim().toLowerCase();
  const by = contributedByRaw.trim().toLowerCase();
  const src = sourceRaw.trim().toLowerCase();

  if (t.includes('contribution')) {
    const isEmployer = by === 'employer' || src.includes('employer') || src.includes('match');
    return isEmployer
      ? {
          activityType: 'contribution_employer',
          categoryFullName: 'Investment:401k Employer Match',
          categoryKind: 'income',
          isTransfer: false,
        }
      : {
          activityType: 'contribution_employee',
          categoryFullName: 'Investment:401k Employee Contribution',
          categoryKind: 'transfer',
          isTransfer: false,
        };
  }
  if (t.includes('dividend')) {
    return {
      activityType: 'dividend',
      categoryFullName: 'Investment:Dividend',
      categoryKind: 'income',
      isTransfer: false,
    };
  }
  if (t.includes('fee')) {
    return {
      activityType: 'fee',
      categoryFullName: 'Investment:Fee',
      categoryKind: 'expense',
      isTransfer: false,
    };
  }
  if (t.includes('exchange') || t.includes('transfer') || t.includes('rebalance')) {
    return {
      activityType: 'transfer',
      categoryFullName: 'Transfer:Investment Transfer',
      categoryKind: 'transfer',
      isTransfer: true,
    };
  }
  return {
    activityType: 'other',
    categoryFullName: 'Investment:Other',
    categoryKind: 'transfer',
    isTransfer: false,
  };
}

export const fidelity401kTransactionsImporter: TransactionImporter = {
  id: 'fidelity_401k_transactions',
  label: 'Fidelity 401(k) Transaction History CSV',
  description:
    'NetBenefits 401(k) transaction history (Date, Plan name, Plan number, Transaction type, Investment, Source, Contributed by, Shares/units, Amount).',
  fileExtensions: ['.csv'],

  detect(content: string, filename = ''): boolean {
    const firstLine = content.replace(/^\uFEFF/, '').split(/\r?\n/, 1)[0]?.toLowerCase() ?? '';
    return (
      (firstLine.includes('plan name') &&
        firstLine.includes('plan number') &&
        firstLine.includes('contributed by') &&
        firstLine.includes('shares/units')) ||
      (filename.toLowerCase().includes('fidelity') &&
        filename.toLowerCase().includes('transactionhistory'))
    );
  },

  parse(content: string): ParseResult {
    const matrix = parseCsv(content);
    const warnings: string[] = [];
    if (matrix.length < 2) {
      return { transactions: [], warnings: ['Fidelity 401(k) transaction CSV is empty.'] };
    }

    const header = matrix[0].map((h) => h.trim().toLowerCase());
    const idx = {
      date: header.indexOf('date'),
      planName: header.indexOf('plan name'),
      planNumber: header.indexOf('plan number'),
      txType: header.indexOf('transaction type'),
      txDesc: header.indexOf('transaction description'),
      investment: header.indexOf('investment'),
      source: header.indexOf('source'),
      contributedBy: header.indexOf('contributed by'),
      shares: header.indexOf('shares/units'),
      amount: header.indexOf('amount'),
    };

    if (idx.date < 0 || idx.txType < 0 || idx.amount < 0) {
      throw new Error('Missing required columns in Fidelity 401(k) transaction history CSV.');
    }

    const occMap = new Map<string, number>();
    const transactions: ParsedTransaction[] = [];

    for (let i = 1; i < matrix.length; i++) {
      const row = matrix[i];
      const rawDate = (row[idx.date] ?? '').trim();
      const date = parseFlexibleDate(rawDate);
      if (!date) continue;

      const planName = (idx.planName >= 0 ? row[idx.planName] : '')?.trim() || '401(K)';
      const planNumber = (idx.planNumber >= 0 ? row[idx.planNumber] : '')?.trim() || '';
      const accountName = planName.toLowerCase().includes('fidelity')
        ? planName
        : `Fidelity — ${planName}`;
      const mask = extractAccountMask(planNumber);

      const txType = (row[idx.txType] ?? '').trim();
      const txDesc = (idx.txDesc >= 0 ? row[idx.txDesc] : '')?.trim() || txType;
      const investment = (idx.investment >= 0 ? row[idx.investment] : '')?.trim() || null;
      const source = (idx.source >= 0 ? row[idx.source] : '')?.trim() || '';
      const contributedBy = (idx.contributedBy >= 0 ? row[idx.contributedBy] : '')?.trim() || '';
      const shares = idx.shares >= 0 ? parseOptionalFloat(row[idx.shares]) : null;
      const amountCents = parseOptionalCents(row[idx.amount]) ?? 0;

      const mapped = mapFidelity401kType(txType, contributedBy, source);
      const unitPrice =
        shares && Math.abs(shares) > 0 && amountCents !== 0
          ? Math.round((Math.abs(amountCents) / 100 / Math.abs(shares)) * 10000) / 10000
          : null;

      const payee = investment ? `${txDesc} — ${investment}` : txDesc;
      const originalPayee = [txType, txDesc, investment, source].filter(Boolean).join(' | ');

      const baseKey = `${accountName.toLowerCase()}|${date}|${amountCents}|${originalPayee.toLowerCase()}|${shares ?? ''}`;
      const occ = occMap.get(baseKey) ?? 0;
      occMap.set(baseKey, occ + 1);

      const dedupHash = computeDedupHash(
        'fidelity_401k_transactions',
        accountName,
        date,
        amountCents,
        `${originalPayee}|${shares ?? ''}`,
        occ,
      );

      transactions.push({
        rowNumber: i + 1,
        date,
        accountName,
        inferredAccountType: 'investment',
        inferredMask: mask,
        inferredInstitution: 'Fidelity',
        payee,
        originalPayee,
        categoryFullName: mapped.categoryFullName,
        inferredCategoryKind: mapped.categoryKind,
        amountCents,
        isReviewed: false,
        isExcluded: true,
        isTransfer: mapped.isTransfer,
        notes: [source, contributedBy ? `By: ${contributedBy}` : ''].filter(Boolean).join(' · ') || null,
        dedupHash,
        activityType: mapped.activityType,
        symbol: investment,
        quantity: shares,
        unitPrice,
        feesCents: mapped.activityType === 'fee' ? Math.abs(amountCents) : null,
        settlementDate: null,
      });
    }

    return { transactions, warnings };
  },
};
