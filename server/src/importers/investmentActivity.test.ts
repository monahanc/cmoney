import { describe, expect, it } from 'vitest';
import { openDatabase } from '../db/database.js';
import { commitImport } from '../services/import-service.js';
import {
  commitHoldingsImport,
  getInvestmentsOverview,
  getTaxYearSummary,
} from '../services/investments-service.js';
import { detectImporter } from './registry.js';

const BANKING_CSV = `Date,Account,Reviewed,Payee,Category,Exclusion,Amount
"Dec 4, 2026",Checking - 9999,no,Brokerage Wire,Uncategorized,no, -5000.00
"Nov 25, 2026",Savings - 8888,no,Interest Paid,Personal Income:Interest Earned,yes, 125.50
`;

const SCHWAB_TX_CSV = `"Date","Action","Symbol","Description","Quantity","Price","Fees & Comm","Amount"
"12/15/2026","Buy","ACME","ACME CORP","5","$160.00","","-$800.00"
"11/19/2026","MoneyLink Deposit","","MSPBNA","","","","$2500.00"
"10/08/2026","Foreign Tax Paid","INTL","INTL ADR","","","","-$5.00"
"10/08/2026","Qualified Dividend","INTL","INTL ADR","","","","$25.00"
"06/29/2026","Sell","OLDCO","OLD CORP","10","$100.00","$0.25","$999.75"
`;

const USBANK_ACT_CSV = `Account number,Account name,Run date,Entry date,Transaction type,Transaction description,Symbol,Description,Price ($),Quantity,Commission ($),Fees ($),Amount ($),Coupon rate,Trade date,Settlement date
F10002222,Advisory ...2222,12/04/2026,12/04/2026,Deposit,EFT funds from bank account,,,,,,,"+$5,000.00",,12/04/2026,12/04/2026
F10002222,Advisory ...2222,12/08/2026,12/08/2026,Sell,Sold 5 shares of FOO @ $50.00,FOO,Common Stock,$50.00,-5,,$0.05,"+$249.95",,12/08/2026,12/09/2026

Timestamp: 20261214_030000
`;

const FIDELITY_401K_TX_CSV = `Date,Plan name,Plan number,Transaction type,Transaction description,Investment,Source,Contributed by,Shares/units,Amount
12/10/2026,"ALPHA 401(K)",10001,Dividend,Dividend,FID CONTRA POOL CL A,EMPLOYEE DEFERRAL,You,2.0,100.00
10/13/2026,"ALPHA 401(K)",10001,Contribution,Contributions: Employee,FID CONTRA POOL CL A,EMPLOYEE DEFERRAL,You,10.0,500.00
10/13/2026,"ALPHA 401(K)",10001,Contribution,Contributions: Employer,FID CONTRA POOL CL A,EMPLOYER MATCH,Employer,2.0,100.00
`;

const ETRADE_ACT_CSV = `All Transactions Activity Types,,,,,,,,,,,,
Account Activity for Individual Brokerage -0292 from Current Year,,,,,,,,,,,,
Activity/Trade Date,Transaction Date,Settlement Date,Activity Type,Description,Symbol,Cusip,Quantity #,Price $,Amount $,Commission,Category,Note
11/19/2026,11/19/2026,11/19/2026,Interest Income,MORGAN STANLEY BANK N.A.,MSBNK,--,,,0.50,0,--,--
11/18/2026,11/18/2026,11/18/2026,Online Transfer,ACH WITHDRAWL,--,--,,,-2500.00,0,--,--
11/17/2026,11/17/2026,11/17/2026,Adjustment,SP Company Due TID 100,--,--,,,-1000.00,0,--,--
11/12/2026,11/12/2026,11/13/2026,Sold,ACME UNSOLICITED TRADE,ACME,--,-20,150.00,2999.50,0.50,--,--
`;

const SCHWAB_HOLDINGS_ANCHOR = `"Positions for account Individual ...111 as of 09:30 PM ET, 2026/12/13"

"Symbol","Description","Qty (Quantity)","Price","Price Chng $ (Price Change $)","Price Chng % (Price Change %)","Mkt Val (Market Value)","Day Chng $ (Day Change $)","Day Chng % (Day Change %)","Cost Basis","Gain $ (Gain/Loss $)","Gain % (Gain/Loss %)","Reinvest?","Reinvest Capital Gains?","Asset Type",
"ACME","ACME CORP","10","150.00","0.00","0%","$1,500.00","$0.00","0%","$1,200.00","$300.00","25.00%","No","N/A","Equity",
"Cash & Cash Investments","--","--","--","--","--","$2,000.00","$0.00","0%","--","--","--","--","--","Cash and Money Market",
`;

describe('Unified banking + investment transactions ledger', () => {
  it('auto-detects all 4 brokerage activity CSVs in the shared TransactionImporter registry', () => {
    expect(detectImporter(SCHWAB_TX_CSV, 'schwab_Individual_XXX111_Transactions.csv')?.id).toBe(
      'schwab_transactions',
    );
    expect(detectImporter(USBANK_ACT_CSV, 'usbankadvisors_Activities.csv')?.id).toBe(
      'usbank_advisors_activities',
    );
    expect(detectImporter(FIDELITY_401K_TX_CSV, 'fidelity_401k_transactionHistory.csv')?.id).toBe(
      'fidelity_401k_transactions',
    );
    expect(detectImporter(ETRADE_ACT_CSV, 'etrade.csv')?.id).toBe('etrade_activity');
  });

  it('links bank<->brokerage and brokerage<->brokerage transfers, rolls forward post-checkpoint shares, and computes tax summary', () => {
    const db = openDatabase(':memory:');

    // 1. Import holdings anchor (Schwab ...111 as of 2026-12-13: 10 ACME + $2,000 cash)
    commitHoldingsImport(db, {
      content: SCHWAB_HOLDINGS_ANCHOR,
      filename: 'schwab_Individual-Positions-2026-12-13.csv',
    });

    // 2. Import banking + all 4 brokerage activity CSVs through the SAME commitImport service
    commitImport(db, { content: BANKING_CSV, filename: 'simplifi.csv' });
    const schwabRes = commitImport(db, {
      content: SCHWAB_TX_CSV,
      filename: 'schwab_Individual_XXX111_Transactions.csv',
    });
    const usbankRes = commitImport(db, {
      content: USBANK_ACT_CSV,
      filename: 'usbankadvisors_Activities.csv',
    });
    commitImport(db, { content: FIDELITY_401K_TX_CSV, filename: 'fidelity_401k.csv' });
    const etradeRes = commitImport(db, { content: ETRADE_ACT_CSV, filename: 'etrade.csv' });

    // Schwab attached to existing Schwab Individual ...111 account (0 new accounts)
    expect(schwabRes.accountsCreated).toBe(0);
    // Checking -$5,000 linked to US Bank Advisors +$5,000 automatically!
    expect(usbankRes.transfersMatched).toBe(1);
    // E*TRADE -$2,500 linked to Schwab +$2,500 automatically!
    expect(etradeRes.transfersMatched).toBe(1);

    // Banking row was auto-marked as Transfer:Investment Transfer & excluded
    const bankWire = db
      .prepare(
        `SELECT t.is_transfer, t.is_excluded, t.transfer_pair_id, c.full_name
         FROM transactions t
         LEFT JOIN categories c ON c.id = t.category_id
         WHERE t.payee = 'Brokerage Wire'`,
      )
      .get() as {
      is_transfer: number;
      is_excluded: number;
      transfer_pair_id: number | null;
      full_name: string;
    };
    expect(bankWire.is_transfer).toBe(1);
    expect(bankWire.is_excluded).toBe(1);
    expect(bankWire.transfer_pair_id).not.toBeNull();
    expect(bankWire.full_name).toBe('Transfer:Investment Transfer');

    // Forward roll-up: Dec 15 Buy of 5 ACME @ $160 updates ACME from 10 -> 15 shares ($2,400) and Cash $2,000 -> $1,200
    const invOverview = getInvestmentsOverview(db);
    const acme = invOverview.positions.find((p) => p.symbol === 'ACME')!;
    const cash = invOverview.positions.find((p) => p.symbol === 'CASH')!;
    expect(acme.quantity).toBe(15);
    expect(acme.marketValueCents).toBe(240000);
    expect(cash.marketValueCents).toBe(120000);

    // Tax year summary aggregates dividends, foreign tax, bank+brokerage interest, sales, 401k, equity comp
    const tax = getTaxYearSummary(db, 2026);
    expect(tax.taxableDividends.qualifiedCents).toBe(2500);
    expect(tax.taxableDividends.foreignTaxPaidCents).toBe(500);
    expect(tax.taxableInterest.brokerageCents).toBe(50);
    expect(tax.taxableInterest.bankingCents).toBe(12550);
    expect(tax.taxableSales.count).toBe(3); // OLDCO + FOO + ACME
    expect(tax.retirement401k.employeeDeferralCents).toBe(50000);
    expect(tax.retirement401k.employerMatchCents).toBe(10000);
    expect(tax.equityComp.taxWithholdingCents).toBe(100000);

    db.close();
  });
});
