import { parseCsv } from '../csv.js';
import {
  extractAccountMask,
  inferAssetClass,
  parseFlexibleDate,
  parseOptionalCents,
  parseOptionalFloat,
  todayIsoDate,
  type HoldingsImporter,
  type HoldingsParseResult,
  type ParsedAccountSnapshot,
  type ParsedHolding,
} from './types.js';

export const fidelityPositionsImporter: HoldingsImporter = {
  info: {
    id: 'fidelity_positions',
    label: 'Fidelity Portfolio Positions CSV',
    description:
      'Portfolio positions export from Fidelity / NetBenefits (supports multi-account exports such as multiple 401(k) plans).',
    fileExtensions: ['.csv'],
  },

  detect(content: string, filename = ''): boolean {
    const clean = content.replace(/^\uFEFF/, '');
    const lower = clean.toLowerCase();
    const firstLine = clean.split(/\r?\n/, 1)[0]?.toLowerCase() ?? '';
    return (
      lower.includes('fidelity brokerage services') ||
      lower.includes('fidelity.com') ||
      (firstLine.includes('account number') &&
        firstLine.includes('cost basis total') &&
        !firstLine.includes('account type') &&
        firstLine.includes('type')) ||
      filename.toLowerCase().includes('fidelity')
    );
  },

  parse(content: string, filename = ''): HoldingsParseResult {
    const matrix = parseCsv(content);
    const warnings: string[] = [];

    if (matrix.length < 2) {
      throw new Error('Fidelity Positions CSV is empty.');
    }

    let asOfDate: string | null = null;
    for (let i = matrix.length - 1; i >= Math.max(0, matrix.length - 10); i--) {
      const joined = matrix[i].join(' ');
      if (joined.toLowerCase().includes('date downloaded')) {
        asOfDate = parseFlexibleDate(joined);
        if (asOfDate) break;
      }
    }
    if (!asOfDate) {
      asOfDate = parseFlexibleDate(filename) ?? todayIsoDate();
    }

    const header = matrix[0].map((h) => h.trim().toLowerCase());
    const idx = {
      accountNumber: header.indexOf('account number'),
      accountName: header.indexOf('account name'),
      symbol: header.indexOf('symbol'),
      description: header.indexOf('description'),
      quantity: header.indexOf('quantity'),
      lastPrice: header.indexOf('last price'),
      currentValue: header.indexOf('current value'),
      todayGainDollar: header.indexOf("today's gain/loss dollar"),
      totalGainDollar: header.indexOf('total gain/loss dollar'),
      costBasisTotal: header.indexOf('cost basis total'),
      type: header.indexOf('type'),
    };

    if (idx.symbol < 0 || idx.currentValue < 0) {
      throw new Error('Missing required columns (Symbol, Current value) in Fidelity CSV.');
    }

    const accountBuckets = new Map<
      string,
      { accountName: string; mask: string | null; holdings: ParsedHolding[] }
    >();

    for (let i = 1; i < matrix.length; i++) {
      const row = matrix[i];
      const firstCell = (row[0] ?? '').trim();
      const firstLower = firstCell.toLowerCase();

      if (
        !firstCell ||
        firstLower.startsWith('the data and information') ||
        firstLower.startsWith('brokerage services') ||
        firstLower.startsWith('date downloaded') ||
        firstLower.startsWith('pending activity')
      ) {
        continue;
      }

      const rawSymbol = (row[idx.symbol] ?? '').trim();
      if (!rawSymbol) continue;

      const marketValueCents = parseOptionalCents(row[idx.currentValue]);
      if (marketValueCents === null) {
        warnings.push(`Row ${i + 1}: skipped "${rawSymbol}" (missing current value).`);
        continue;
      }

      const rawAcctNum = idx.accountNumber >= 0 ? (row[idx.accountNumber] ?? '').trim() : '';
      const rawAcctName = idx.accountName >= 0 ? (row[idx.accountName] ?? '').trim() : 'Fidelity';
      const accountName = rawAcctName.toLowerCase().includes('fidelity')
        ? rawAcctName
        : `Fidelity — ${rawAcctName}`;
      const mask = extractAccountMask(rawAcctNum) || extractAccountMask(rawAcctName);

      const symbol = rawSymbol.replace(/\*+$/, '').toUpperCase();
      const description = (idx.description >= 0 ? row[idx.description] : '')?.trim() || symbol;
      const brokerType = idx.type >= 0 ? (row[idx.type] ?? '').trim() : '';
      const assetClass = inferAssetClass(symbol, description, brokerType);

      let quantity = parseOptionalFloat(row[idx.quantity]) ?? 0;
      let unitPrice = parseOptionalFloat(row[idx.lastPrice]);
      let costBasisCents =
        idx.costBasisTotal >= 0 ? parseOptionalCents(row[idx.costBasisTotal]) : null;
      let gainLossCents =
        idx.totalGainDollar >= 0 ? parseOptionalCents(row[idx.totalGainDollar]) : null;
      const dayChangeCents =
        idx.todayGainDollar >= 0 ? parseOptionalCents(row[idx.todayGainDollar]) : null;

      if (assetClass === 'cash') {
        if (unitPrice === null) unitPrice = 1;
        if (quantity === 0) quantity = marketValueCents / 100;
        if (costBasisCents === null) costBasisCents = marketValueCents;
        if (gainLossCents === null) gainLossCents = 0;
      } else if (gainLossCents === null && costBasisCents !== null) {
        gainLossCents = marketValueCents - costBasisCents;
      }

      const bucketKey = `${rawAcctNum}|${accountName}`;
      let bucket = accountBuckets.get(bucketKey);
      if (!bucket) {
        bucket = { accountName, mask, holdings: [] };
        accountBuckets.set(bucketKey, bucket);
      }

      bucket.holdings.push({
        symbol,
        description,
        assetClass,
        quantity,
        unitPrice,
        marketValueCents,
        costBasisCents,
        gainLossCents,
        dayChangeCents,
        lotType: 'position',
        acquiredDate: null,
        grantNumber: null,
        grantedQty: null,
        vestedQty: null,
        unvestedQty: null,
      });
    }

    const accounts: ParsedAccountSnapshot[] = Array.from(accountBuckets.values()).map((b) => ({
      accountName: b.accountName,
      institution: 'Fidelity',
      mask: b.mask,
      asOfDate,
      holdings: b.holdings,
    }));

    return { accounts, warnings };
  },
};
