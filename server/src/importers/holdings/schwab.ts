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
  type ParsedHolding,
} from './types.js';

export const schwabPositionsImporter: HoldingsImporter = {
  info: {
    id: 'schwab_positions',
    label: 'Charles Schwab Positions CSV',
    description:
      'Positions export from Charles Schwab ("Positions for account ..." header, Symbol, Qty, Price, Mkt Val, Cost Basis, Asset Type).',
    fileExtensions: ['.csv'],
  },

  detect(content: string, filename = ''): boolean {
    const head = content.replace(/^\uFEFF/, '').slice(0, 800).toLowerCase();
    return (
      head.includes('positions for account') ||
      (head.includes('mkt val (market value)') && head.includes('asset type')) ||
      filename.toLowerCase().includes('schwab')
    );
  },

  parse(content: string, filename = ''): HoldingsParseResult {
    const matrix = parseCsv(content);
    const warnings: string[] = [];

    let accountLabel = 'Schwab Individual';
    let mask: string | null = null;
    let asOfDate: string | null = null;
    let headerIdx = -1;

    for (let i = 0; i < Math.min(matrix.length, 10); i++) {
      const firstCell = (matrix[i][0] ?? '').trim();
      const firstLower = firstCell.toLowerCase();

      if (firstLower.startsWith('positions for account')) {
        const acctMatch = /positions for account\s+(.+?)\s+as of\s+(.+)$/i.exec(firstCell);
        if (acctMatch) {
          const rawAcct = acctMatch[1].trim();
          accountLabel = rawAcct.toLowerCase().startsWith('schwab')
            ? rawAcct
            : `Schwab ${rawAcct}`;
          mask = extractAccountMask(rawAcct);
          asOfDate = parseFlexibleDate(acctMatch[2]);
        }
      }

      const rowLower = matrix[i].map((c) => c.trim().toLowerCase());
      if (rowLower.includes('symbol') && rowLower.some((c) => c.includes('mkt val'))) {
        headerIdx = i;
        break;
      }
    }

    if (headerIdx < 0) {
      throw new Error('Could not find Charles Schwab positions header row.');
    }

    if (!asOfDate) {
      asOfDate = parseFlexibleDate(filename) ?? todayIsoDate();
    }

    const header = matrix[headerIdx].map((h) => h.trim().toLowerCase());
    const col = (pred: (h: string) => boolean) => header.findIndex(pred);

    const idx = {
      symbol: col((h) => h === 'symbol'),
      description: col((h) => h === 'description'),
      qty: col((h) => h.startsWith('qty') || h === 'quantity'),
      price: col((h) => h === 'price'),
      mktVal: col((h) => h.startsWith('mkt val') || h === 'market value'),
      dayChng: col((h) => h.startsWith('day chng $')),
      costBasis: col((h) => h === 'cost basis'),
      gainDollar: col((h) => h.startsWith('gain $')),
      assetType: col((h) => h === 'asset type'),
    };

    const holdings: ParsedHolding[] = [];

    for (let i = headerIdx + 1; i < matrix.length; i++) {
      const row = matrix[i];
      const rawSymbol = (row[idx.symbol] ?? '').trim();
      if (!rawSymbol) continue;
      const lowerSym = rawSymbol.toLowerCase();

      if (lowerSym.startsWith('positions total') || lowerSym.startsWith('account total')) {
        continue;
      }

      const marketValueCents = parseOptionalCents(row[idx.mktVal]);
      if (marketValueCents === null) {
        warnings.push(`Row ${i + 1}: skipped "${rawSymbol}" (missing market value).`);
        continue;
      }

      const rawDesc = (idx.description >= 0 ? row[idx.description] : '')?.trim() || rawSymbol;
      const rawAssetType = idx.assetType >= 0 ? (row[idx.assetType] ?? '').trim() : '';

      const isCashSweep =
        lowerSym.includes('cash & cash') ||
        lowerSym === 'cash' ||
        rawAssetType.toLowerCase().includes('cash and money market');

      const symbol = lowerSym.includes('cash & cash') ? 'CASH' : rawSymbol.toUpperCase();
      const description =
        lowerSym.includes('cash & cash') ? 'Cash & Cash Investments' : rawDesc;
      const assetClass = inferAssetClass(symbol, description, rawAssetType);

      let quantity = parseOptionalFloat(row[idx.qty]);
      let unitPrice = parseOptionalFloat(row[idx.price]);
      let costBasisCents = idx.costBasis >= 0 ? parseOptionalCents(row[idx.costBasis]) : null;
      let gainLossCents = idx.gainDollar >= 0 ? parseOptionalCents(row[idx.gainDollar]) : null;
      const dayChangeCents = idx.dayChng >= 0 ? parseOptionalCents(row[idx.dayChng]) : null;

      if (isCashSweep && (quantity === null || unitPrice === null)) {
        quantity = marketValueCents / 100;
        unitPrice = 1;
        if (costBasisCents === null) costBasisCents = marketValueCents;
        if (gainLossCents === null) gainLossCents = 0;
      }

      if (gainLossCents === null && costBasisCents !== null) {
        gainLossCents = marketValueCents - costBasisCents;
      }

      holdings.push({
        symbol,
        description,
        assetClass,
        quantity: quantity ?? 0,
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

    return {
      accounts: [
        {
          accountName: accountLabel,
          institution: 'Charles Schwab',
          mask,
          asOfDate,
          holdings,
        },
      ],
      warnings,
    };
  },
};
