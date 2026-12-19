import { parseCsv } from '../csv.js';
import {
  parseFlexibleDate,
  parseOptionalCents,
  parseOptionalFloat,
  todayIsoDate,
  type HoldingsImporter,
  type HoldingsParseResult,
  type ParsedAccountSnapshot,
  type ParsedHolding,
} from './types.js';

/**
 * Parses equity compensation / stock plan CSV exports (e.g. E*TRADE / Morgan Stanley / Shareworks)
 * containing ESPP Purchase lots and/or RSU Grant rows (either stacked in one file or separate).
 */
export const stockPlanImporter: HoldingsImporter = {
  info: {
    id: 'stock_plan_csv',
    label: 'Stock Plan CSV / Excel (ESPP & RSU)',
    description:
      'Equity compensation export (.csv or .xlsx) containing ESPP Purchase lots and/or RSU Grant tables (Record Type, Symbol, Sellable Qty., Est. Market Value).',
    fileExtensions: ['.csv', '.xlsx'],
  },

  detect(content: string, filename = ''): boolean {
    const clean = content.replace(/^\uFEFF/, '').toLowerCase();
    return (
      (clean.includes('record type') &&
        clean.includes('sellable qty') &&
        clean.includes('est. market value')) ||
      filename.toLowerCase().includes('stock_plan') ||
      filename.toLowerCase().includes('espp') ||
      filename.toLowerCase().includes('rsu')
    );
  },

  parse(content: string, filename = ''): HoldingsParseResult {
    const matrix = parseCsv(content);
    const warnings: string[] = [];
    const asOfDate = parseFlexibleDate(filename) ?? todayIsoDate();

    const esppHoldings: ParsedHolding[] = [];
    const rsuHoldings: ParsedHolding[] = [];

    let section: 'none' | 'espp' | 'rsu' = 'none';
    let headerMap = new Map<string, number>();

    const getCell = (row: string[], ...names: string[]): string => {
      for (const n of names) {
        const idx = headerMap.get(n);
        if (idx !== undefined && idx >= 0) {
          return (row[idx] ?? '').trim();
        }
      }
      return '';
    };

    for (let i = 0; i < matrix.length; i++) {
      const row = matrix[i];
      const first = (row[0] ?? '').trim();
      const firstLower = first.toLowerCase();

      if (firstLower === 'record type') {
        headerMap = new Map<string, number>();
        row.forEach((h, idx) => headerMap.set(h.trim().toLowerCase(), idx));
        if (headerMap.has('purchase date') || headerMap.has('purchase price')) {
          section = 'espp';
        } else if (headerMap.has('grant date') || headerMap.has('grant number')) {
          section = 'rsu';
        } else {
          section = 'none';
        }
        continue;
      }

      if (!first || firstLower === 'totals' || firstLower.startsWith('total')) {
        continue;
      }

      if (section === 'espp' && firstLower === 'purchase') {
        const symbol = getCell(row, 'symbol').toUpperCase();
        if (!symbol) continue;

        const acquiredDate = parseFlexibleDate(getCell(row, 'purchase date'));
        const purchasePrice = parseOptionalFloat(getCell(row, 'purchase price'));
        const purchasedQty = parseOptionalFloat(getCell(row, 'purchased qty.', 'purchased qty'));
        const sellableQty =
          parseOptionalFloat(getCell(row, 'sellable qty.', 'sellable qty')) ?? 0;
        const gainLossCents = parseOptionalCents(getCell(row, 'expected gain/loss'));
        const marketValueCents = parseOptionalCents(getCell(row, 'est. market value'));

        if (marketValueCents === null) {
          warnings.push(`Row ${i + 1}: skipped ESPP lot for ${symbol} (missing Est. Market Value).`);
          continue;
        }

        const unitPrice = sellableQty > 0 ? marketValueCents / 100 / sellableQty : purchasePrice;
        // Derive exact basis consistent with broker-reported Expected Gain/Loss when available
        let costBasisCents: number | null = null;
        if (gainLossCents !== null) {
          costBasisCents = marketValueCents - gainLossCents;
        } else if (purchasePrice !== null && sellableQty > 0) {
          costBasisCents = Math.round(purchasePrice * sellableQty * 100);
        }

        esppHoldings.push({
          symbol,
          description: `${symbol} ESPP Lot${acquiredDate ? ` (${acquiredDate})` : ''}`,
          assetClass: 'equity',
          quantity: sellableQty,
          unitPrice: unitPrice !== null ? Math.round(unitPrice * 10000) / 10000 : null,
          marketValueCents,
          costBasisCents,
          gainLossCents,
          dayChangeCents: null,
          lotType: 'espp',
          acquiredDate,
          grantNumber: null,
          grantedQty: purchasedQty,
          vestedQty: sellableQty,
          unvestedQty: 0,
        });
      } else if (section === 'rsu' && firstLower === 'grant') {
        const symbol = getCell(row, 'symbol').toUpperCase();
        if (!symbol) continue;

        const acquiredDate = parseFlexibleDate(getCell(row, 'grant date'));
        const grantNumber = getCell(row, 'grant number') || null;
        const grantedQty = parseOptionalFloat(getCell(row, 'granted qty.', 'granted qty'));
        const vestedQty = parseOptionalFloat(getCell(row, 'vested qty.', 'vested qty'));
        const rawUnvested = parseOptionalFloat(getCell(row, 'unvested qty.', 'unvested qty'));
        const sellableQty =
          parseOptionalFloat(getCell(row, 'sellable qty.', 'sellable qty')) ?? 0;
        const marketValueCents = parseOptionalCents(getCell(row, 'est. market value'));

        if (marketValueCents === null) {
          warnings.push(`Row ${i + 1}: skipped RSU grant ${grantNumber ?? ''} (missing Est. Market Value).`);
          continue;
        }

        const unitPrice = sellableQty > 0 ? marketValueCents / 100 / sellableQty : null;
        // Some stock-plan exports emit 0 in Unvested Qty even when Granted > Vested; capture unvested accurately
        const inferredUnvested =
          rawUnvested && rawUnvested > 0
            ? rawUnvested
            : grantedQty !== null && vestedQty !== null && grantedQty > vestedQty
              ? grantedQty - vestedQty
              : 0;

        rsuHoldings.push({
          symbol,
          description: `${symbol} RSU Grant${grantNumber ? ` #${grantNumber}` : ''}`,
          assetClass: 'equity',
          quantity: sellableQty,
          unitPrice: unitPrice !== null ? Math.round(unitPrice * 10000) / 10000 : null,
          marketValueCents,
          costBasisCents: null,
          gainLossCents: null,
          dayChangeCents: null,
          lotType: 'rsu',
          acquiredDate,
          grantNumber,
          grantedQty,
          vestedQty,
          unvestedQty: inferredUnvested,
        });
      }
    }

    const accounts: ParsedAccountSnapshot[] = [];
    if (esppHoldings.length > 0) {
      accounts.push({
        accountName: 'Stock Plan — ESPP',
        institution: 'Stock Plan',
        mask: null,
        asOfDate,
        holdings: esppHoldings,
      });
    }
    if (rsuHoldings.length > 0) {
      accounts.push({
        accountName: 'Stock Plan — RSU',
        institution: 'Stock Plan',
        mask: null,
        asOfDate,
        holdings: rsuHoldings,
      });
    }

    if (accounts.length === 0) {
      throw new Error('No ESPP Purchase or RSU Grant rows found in Stock Plan CSV.');
    }

    return { accounts, warnings };
  },
};
