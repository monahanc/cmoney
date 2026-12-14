import { describe, expect, it } from 'vitest';
import { openDatabase } from '../../db/database.js';
import {
  commitHoldingsImport,
  getInvestmentsOverview,
  previewHoldingsImport,
} from '../../services/investments-service.js';
import { detectHoldingsImporter } from './registry.js';

const SCHWAB_FIXTURE = `"Positions for account Individual ...111 as of 09:30 PM ET, 2026/12/13"

"Symbol","Description","Qty (Quantity)","Price","Price Chng $ (Price Change $)","Price Chng % (Price Change %)","Mkt Val (Market Value)","Day Chng $ (Day Change $)","Day Chng % (Day Change %)","Cost Basis","Gain $ (Gain/Loss $)","Gain % (Gain/Loss %)","Reinvest?","Reinvest Capital Gains?","Asset Type",
"ACME","ACME CORP","10","150.00","2.00","1.35%","$1,500.00","$20.00","1.35%","$1,200.00","$300.00","25.00%","No","N/A","Equity",
"VTI","VANGUARD TOTAL STOCK MARKET ETF","20","300.00","1.00","0.33%","$6,000.00","$20.00","0.33%","$5,500.00","$500.00","9.09%","No","N/A","ETFs & Closed End Funds",
"Cash & Cash Investments","--","--","--","--","--","$2,500.00","$0.00","0%","--","--","--","--","--","Cash and Money Market",
"Positions Total","","--","--","--","--","$10,000.00","$40.00","0.40%","$6,700.00","$800.00","11.94%","--","--","--",
`;

const USBANK_ADVISORS_FIXTURE = `Account number,Account name,Symbol,Description,Quantity,Last price,Last price change,Current value,Today's gain/loss dollar,Today's gain/loss percent,Total gain/loss dollar,Total gain/loss percent,Percent of account,Cost basis total,Average cost basis,Account type
F10002222,Advisory ...2222,FOO,FOO INDUSTRIES,10,$50.00,$0.00,"$500.00",-$50.00,-9.09%,"-$999.00",-5.00%,25.00%,"$550.00",$55.0000,Cash
F10002222,Advisory ...2222,BAR,BAR CORP,10,$100.00,$0.00,"$1,000.00",+$100.00,+11.11%,"-$999.00",-5.00%,50.00%,"$900.00",$90.0000,Cash
F10002222,Advisory ...2222,FGZXX,FIRST AMERICAN GOVER OBLIGATIONS FUND Z,"500.00",–,–,"$500.00",–,–,$0.00,0.00%,25.00%,–,–,Cash

"Disclosure: "
"This download gives you a view of the account information available to U.S. Bancorp Advisors."

Timestamp: 20261214_014434
`;

const FIDELITY_FIXTURE = `Account number,Account name,Symbol,Description,Quantity,Last price,Last price change,Current value,Today's gain/loss dollar,Today's gain/loss percent,Total gain/loss dollar,Total gain/loss percent,Percent of account,Cost basis total,Average cost basis,Type
10001,"ALPHA 401(K) PLAN",31617E851,FID CONTRA POOL CL A,100,$50.00,+$0.50,$5000.00,+$50.00,+1.01%,+$1000.00,+25.00%,100.00%,$4000.00,$40.00,,
20002,BETA 401(K),NON40O26H,TARGET DATE 2060,50,$20.00,-$0.10,$1000.00,-$5.00,-0.50%,+$200.00,+25.00%,100.00%,$800.00,$16.00,,

"Brokerage services are provided by Fidelity Brokerage Services LLC (FBS)."
"Date downloaded Dec-13-2026 9:47 p.m ET"
`;

const STOCK_PLAN_FIXTURE = `Record Type,Symbol,Purchase Date,Purchase Price,Purchased Qty.,Sellable Qty.,Expected Gain/Loss,Est. Market Value
Purchase,ACME,31-AUG-2026,100.00,20,10,500.00,1500.00
Totals,,,,,10,,1500.00
Record Type,Symbol,Grant Date,Settlement Type,Granted Qty.,Withheld Qty.,Vested Qty.,Unvested Qty.,Deferred / Pending Release Qty.,Sellable Qty.,Est. Market Value,Grant Number
Grant,ACME,19-SEP-2024,Stock,100,0,50,0,,20,3000.00,900001
Totals,,,,,0,,0,,20,3000.00,
`;

describe('Brokerage holdings importers', () => {
  it('auto-detects all 4 brokerage CSV formats accurately', () => {
    expect(detectHoldingsImporter(SCHWAB_FIXTURE, 'schwab.csv')?.info.id).toBe('schwab_positions');
    expect(detectHoldingsImporter(USBANK_ADVISORS_FIXTURE, 'usbank.csv')?.info.id).toBe(
      'usbank_advisors_holdings',
    );
    expect(detectHoldingsImporter(FIDELITY_FIXTURE, 'fidelity.csv')?.info.id).toBe(
      'fidelity_positions',
    );
    expect(detectHoldingsImporter(STOCK_PLAN_FIXTURE, 'equity.csv')?.info.id).toBe(
      'stock_plan_csv',
    );
  });

  it('imports all 4 formats, consolidates positions across accounts, and replaces same-day snapshots idempotently', () => {
    const db = openDatabase(':memory:');

    const schwabRes = commitHoldingsImport(db, {
      content: SCHWAB_FIXTURE,
      filename: 'schwab_Individual-Positions-2026-12-13.csv',
    });
    expect(schwabRes.totalHoldingsImported).toBe(3);
    expect(schwabRes.totalValueCents).toBe(1000000);
    expect(schwabRes.snapshots[0].asOfDate).toBe('2026-12-13');

    const usbankRes = commitHoldingsImport(db, {
      content: USBANK_ADVISORS_FIXTURE,
      filename: 'usbankadvisors_Holdings_Report_20261214.csv',
    });
    expect(usbankRes.totalHoldingsImported).toBe(3);
    expect(usbankRes.totalValueCents).toBe(200000);
    // Exact per-position gain/loss: (-$50) + (+$100) + $0 = +$50 (NOT 3 * -$999!)
    expect(usbankRes.snapshots[0].totalGainLossCents).toBe(5000);

    const fidelityRes = commitHoldingsImport(db, {
      content: FIDELITY_FIXTURE,
      filename: 'fidelity_401k.csv',
    });
    // Multi-account Fidelity export creates 2 separate account snapshots
    expect(fidelityRes.snapshots).toHaveLength(2);
    expect(fidelityRes.totalValueCents).toBe(600000);

    const stockPlanRes = commitHoldingsImport(db, {
      content: STOCK_PLAN_FIXTURE,
      filename: 'stock_plan_2026-12-13.csv',
    });
    expect(stockPlanRes.snapshots).toHaveLength(2);
    expect(stockPlanRes.totalValueCents).toBe(450000);

    // Re-importing Schwab on same date replaces the snapshot cleanly instead of duplicating
    const previewAgain = previewHoldingsImport(db, {
      content: SCHWAB_FIXTURE,
      filename: 'schwab_Individual-Positions-2026-12-13.csv',
    });
    expect(previewAgain.accounts[0].replacesExistingSnapshot).toBe(true);
    const schwabReimport = commitHoldingsImport(db, {
      content: SCHWAB_FIXTURE,
      filename: 'schwab_Individual-Positions-2026-12-13.csv',
    });
    expect(schwabReimport.snapshotsReplaced).toBe(1);

    // Overview consolidates ACME across Schwab (10 sh) + Stock Plan ESPP (10 sh) + RSU (20 sh) = 40 sh ($6,000)
    const overview = getInvestmentsOverview(db);
    expect(overview.totals.accountsCount).toBe(6);
    expect(overview.totals.totalValueCents).toBe(2250000);

    const acme = overview.positions.find((p) => p.symbol === 'ACME')!;
    expect(acme.quantity).toBe(40);
    expect(acme.marketValueCents).toBe(600000);
    expect(acme.accountCount).toBe(3);

    // History carries forward Dec 13 accounts onto Dec 14 so total matches $22,500
    expect(overview.history).toHaveLength(2);
    expect(overview.history[1].date).toBe('2026-12-14');
    expect(overview.history[1].totalValueCents).toBe(2250000);

    db.close();
  });
});
