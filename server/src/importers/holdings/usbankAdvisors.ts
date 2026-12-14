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

export const usbankAdvisorsImporter: HoldingsImporter = {
  info: {
    id: 'usbank_advisors_holdings',
    label: 'U.S. Bancorp Advisors Holdings CSV',
    description:
      'Holdings report exported from U.S. Bancorp Advisors (computes exact per-position unrealized gain/loss from Current value and Cost basis total).',
    fileExtensions: ['.csv'],
  },

  detect(content: string, filename = ''): boolean {
    const clean = content.replace(/^\uFEFF/, '');
    const lower = clean.toLowerCase();
    const firstLine = clean.split(/\r?\n/, 1)[0]?.toLowerCase() ?? '';
    return (
      lower.includes('u.s. bancorp advisors') ||
      (firstLine.includes('account number') &&
        firstLine.includes('account type') &&
        firstLine.includes('cost basis total')) ||
      filename.toLowerCase().includes('usbankadvisors')
    );
  },

  parse(content: string, filename = ''): HoldingsParseResult {
    const matrix = parseCsv(content);
    const warnings: string[] = [];

    if (matrix.length < 2) {
      throw new Error('U.S. Bancorp Advisors CSV is empty.');
    }

    // Look for footer "Timestamp: 20261214_014434"
    let asOfDate: string | null = null;
    for (let i = matrix.length - 1; i >= Math.max(0, matrix.length - 12); i--) {
      const joined = matrix[i].join(' ');
      if (joined.toLowerCase().includes('timestamp:')) {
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
      costBasisTotal: header.indexOf('cost basis total'),
      avgCostBasis: header.indexOf('average cost basis'),
    };

    if (idx.symbol < 0 || idx.currentValue < 0) {
      throw new Error('Missing required columns (Symbol, Current value) in U.S. Bancorp Advisors CSV.');
    }

    const accountBuckets = new Map<
      string,
      { accountName: string; mask: string | null; holdings: ParsedHolding[] }
    >();

    for (let i = 1; i < matrix.length; i++) {
      const row = matrix[i];
      const firstCell = (row[0] ?? '').trim();
      const firstLower = firstCell.toLowerCase();

      // Stop at disclosure / timestamp footer rows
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

      const symbol = (row[idx.symbol] ?? '').trim().toUpperCase();
      if (!symbol) continue;

      const marketValueCents = parseOptionalCents(row[idx.currentValue]);
      if (marketValueCents === null) {
        warnings.push(`Row ${i + 1}: skipped "${symbol}" (missing current value).`);
        continue;
      }

      const rawAcctNum = idx.accountNumber >= 0 ? (row[idx.accountNumber] ?? '').trim() : '';
      const rawAcctName = idx.accountName >= 0 ? (row[idx.accountName] ?? '').trim() : 'Advisory';
      const accountName = rawAcctName.toLowerCase().includes('u.s. bancorp')
        ? rawAcctName
        : `U.S. Bancorp Advisors — ${rawAcctName}`;
      const mask = extractAccountMask(rawAcctName) || extractAccountMask(rawAcctNum);

      const description = (idx.description >= 0 ? row[idx.description] : '')?.trim() || symbol;
      const assetClass = inferAssetClass(symbol, description);

      let quantity = parseOptionalFloat(row[idx.quantity]) ?? 0;
      let unitPrice = parseOptionalFloat(row[idx.lastPrice]);
      let costBasisCents =
        idx.costBasisTotal >= 0 ? parseOptionalCents(row[idx.costBasisTotal]) : null;

      if (assetClass === 'cash') {
        if (unitPrice === null) unitPrice = 1;
        if (quantity === 0) quantity = marketValueCents / 100;
        if (costBasisCents === null) costBasisCents = marketValueCents;
      }

      // NOTE: U.S. Bancorp Advisors repeats a sleeve-level Total gain/loss dollar on every row.
      // Compute exact per-position gain/loss directly from Current value - Cost basis total.
      const gainLossCents =
        costBasisCents !== null ? marketValueCents - costBasisCents : null;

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
        dayChangeCents: null,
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
      institution: 'U.S. Bancorp Advisors',
      mask: b.mask,
      asOfDate,
      holdings: b.holdings,
    }));

    return { accounts, warnings };
  },
};
