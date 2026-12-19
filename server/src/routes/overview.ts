import { Hono } from 'hono';
import type {
  AccountDto,
  AccountType,
  CategorySpendingItem,
  MonthlyCashFlowPoint,
  OverviewData,
} from '../../../shared/types.js';
import { getDb, getSystemLedgerAccounts } from '../db/database.js';
import { listLedgerAccounts } from '../services/ledger.js';

export const overviewRouter = new Hono();

overviewRouter.get('/', (c) => {
  const db = getDb();
  const sys = getSystemLedgerAccounts(db);

  const bounds = db
    .prepare('SELECT MIN(date) AS minDate, MAX(date) AS maxDate FROM journal_entries')
    .get() as { minDate: string | null; maxDate: string | null };

  let startDate = c.req.query('startDate');
  let endDate = c.req.query('endDate');

  if (!startDate || !endDate) {
    const anchor = bounds.maxDate || new Date().toISOString().slice(0, 10);
    const ym = anchor.slice(0, 7);
    const [year, month] = ym.split('-').map(Number);
    const lastDay = new Date(Date.UTC(year, month, 0)).getUTCDate();
    startDate = startDate || `${ym}-01`;
    endDate = endDate || `${ym}-${String(lastDay).padStart(2, '0')}`;
  }

  // Pure double-entry income & expense totals (transfers and reimbursable assets naturally excluded!)
  const incomeExpenseRow = db
    .prepare(
      `SELECT
         COALESCE(SUM(CASE WHEN a.account_class = 'income' THEN -s.amount_cents ELSE 0 END), 0) AS income_cents,
         COALESCE(SUM(CASE WHEN a.account_class = 'expense' THEN s.amount_cents ELSE 0 END), 0) AS expense_cents
       FROM splits s
       JOIN journal_entries e ON e.id = s.entry_id
       JOIN ledger_accounts a ON a.id = s.account_id
       WHERE e.date >= ? AND e.date <= ?
         AND a.account_class IN ('income', 'expense')`,
    )
    .get(startDate, endDate) as { income_cents: number; expense_cents: number };

  const countsRow = db
    .prepare(
      `SELECT
         COUNT(*) AS transaction_count,
         COALESCE(SUM(CASE WHEN e.is_reviewed = 0 THEN 1 ELSE 0 END), 0) AS unreviewed_count,
         COALESCE(SUM(CASE WHEN EXISTS (
           SELECT 1 FROM splits si WHERE si.entry_id = e.id AND si.account_id = ?
         ) THEN 1 ELSE 0 END), 0) AS uncategorized_count
       FROM journal_entries e
       WHERE e.date >= ? AND e.date <= ?
         AND EXISTS (
           SELECT 1 FROM splits sb
           JOIN ledger_accounts ab ON ab.id = sb.account_id
           WHERE sb.entry_id = e.id
             AND ab.account_class IN ('asset', 'liability')
             AND ab.subtype != 'investment'
         )`,
    )
    .get(sys.imbalanceId, startDate, endDate) as {
    transaction_count: number;
    unreviewed_count: number;
    uncategorized_count: number;
  };

  const netCents = incomeExpenseRow.income_cents - incomeExpenseRow.expense_cents;
  const savingsRate =
    incomeExpenseRow.income_cents > 0
      ? Math.round((netCents / incomeExpenseRow.income_cents) * 1000) / 10
      : null;

  // Monthly cash flow (at least 12 months ending at endDate's month)
  const endYm = endDate.slice(0, 7);
  const [eY, eM] = endYm.split('-').map(Number);
  const twelveMonthsAgoDate = new Date(Date.UTC(eY, eM - 12, 1));
  const twelveMonthsAgo = twelveMonthsAgoDate.toISOString().slice(0, 10);
  const cashFlowStart = startDate < twelveMonthsAgo ? startDate : twelveMonthsAgo;
  const cashFlowEnd = `${endYm}-31`;

  const cashFlowRows = db
    .prepare(
      `SELECT
         substr(e.date, 1, 7) AS month,
         COALESCE(SUM(CASE WHEN a.account_class = 'income' THEN -s.amount_cents ELSE 0 END), 0) AS income_cents,
         COALESCE(SUM(CASE WHEN a.account_class = 'expense' THEN s.amount_cents ELSE 0 END), 0) AS expense_cents
       FROM splits s
       JOIN journal_entries e ON e.id = s.entry_id
       JOIN ledger_accounts a ON a.id = s.account_id
       WHERE a.account_class IN ('income', 'expense')
         AND e.date >= ?
         AND e.date <= ?
       GROUP BY substr(e.date, 1, 7)
       ORDER BY month ASC`,
    )
    .all(cashFlowStart, cashFlowEnd) as Array<{
    month: string;
    income_cents: number;
    expense_cents: number;
  }>;

  const cashFlow: MonthlyCashFlowPoint[] = cashFlowRows.map((r) => ({
    month: r.month,
    incomeCents: r.income_cents,
    expenseCents: r.expense_cents,
    netCents: r.income_cents - r.expense_cents,
  }));

  // Spending by expense account rolled up to top-level parent (net of reimbursements/refunds!)
  const spendRows = db
    .prepare(
      `SELECT
         a.id AS category_id,
         a.name AS category_name,
         a.full_name AS category_full_name,
         a.color AS category_color,
         p.id AS parent_cat_id,
         p.name AS parent_name,
         p.full_name AS parent_full_name,
         p.color AS parent_color,
         SUM(s.amount_cents) AS amount_cents,
         COUNT(DISTINCT s.entry_id) AS transaction_count
       FROM splits s
       JOIN journal_entries e ON e.id = s.entry_id
       JOIN ledger_accounts a ON a.id = s.account_id
       LEFT JOIN ledger_accounts p ON p.id = a.parent_id
       WHERE a.account_class = 'expense'
         AND e.date >= ?
         AND e.date <= ?
       GROUP BY a.id
       HAVING SUM(s.amount_cents) > 0
       ORDER BY amount_cents DESC`,
    )
    .all(startDate, endDate) as Array<{
    category_id: number;
    category_name: string;
    category_full_name: string;
    category_color: string;
    parent_cat_id: number | null;
    parent_name: string | null;
    parent_full_name: string | null;
    parent_color: string | null;
    amount_cents: number;
    transaction_count: number;
  }>;

  const parentMap = new Map<string, CategorySpendingItem>();
  for (const row of spendRows) {
    const isSub = row.parent_cat_id !== null;
    const topId = isSub ? row.parent_cat_id : row.category_id;
    const topName = isSub ? row.parent_name! : row.category_name;
    const topFullName = isSub ? row.parent_full_name! : row.category_full_name;
    const topColor = isSub ? row.parent_color! : row.category_color;

    let group = parentMap.get(topFullName);
    if (!group) {
      group = {
        categoryId: topId,
        name: topName,
        fullName: topFullName,
        color: topColor,
        amountCents: 0,
        transactionCount: 0,
        subcategories: [],
      };
      parentMap.set(topFullName, group);
    }

    group.amountCents += row.amount_cents;
    group.transactionCount += row.transaction_count;

    if (isSub) {
      group.subcategories.push({
        categoryId: row.category_id,
        name: row.category_name,
        fullName: row.category_full_name,
        amountCents: row.amount_cents,
        transactionCount: row.transaction_count,
      });
    }
  }

  const spendingByCategory = Array.from(parentMap.values())
    .map((item) => ({
      ...item,
      subcategories: item.subcategories.sort((a, b) => b.amountCents - a.amountCents),
    }))
    .sort((a, b) => b.amountCents - a.amountCents);

  const balanceSheetAccounts = listLedgerAccounts(db).filter(
    (a) => !a.isHidden && (a.accountClass === 'asset' || a.accountClass === 'liability'),
  );

  let cashCents = 0;
  let investmentsCents = 0;
  let otherAssetsCents = 0;
  let liabilitiesCents = 0;

  for (const acc of balanceSheetAccounts) {
    if (acc.subtype === 'checking' || acc.subtype === 'savings' || acc.subtype === 'cash') {
      cashCents += acc.balanceCents;
    } else if (acc.subtype === 'investment') {
      investmentsCents += acc.balanceCents;
    } else if (acc.accountClass === 'liability') {
      liabilitiesCents += acc.balanceCents;
    } else if (acc.balanceCents >= 0) {
      otherAssetsCents += acc.balanceCents;
    } else {
      liabilitiesCents += acc.balanceCents;
    }
  }

  const totalAssetsCents = cashCents + investmentsCents + otherAssetsCents;
  const netWorthCents = totalAssetsCents + liabilitiesCents;

  const accounts: AccountDto[] = balanceSheetAccounts.map((a) => ({
    id: a.id,
    name: a.name,
    fullName: a.fullName,
    parentId: a.parentId,
    accountClass: a.accountClass,
    subtype: a.subtype,
    institution: a.institution,
    accountType: a.subtype as AccountType,
    mask: a.mask,
    color: a.color,
    balanceCents: a.balanceCents,
    transactionCount: a.splitCount,
    lastTransactionDate: a.lastEntryDate,
    isHidden: a.isHidden,
    isSystem: a.isSystem,
    notes: a.notes,
  }));

  const payload: OverviewData = {
    period: { startDate, endDate },
    netWorth: {
      netWorthCents,
      totalAssetsCents,
      cashCents,
      investmentsCents,
      otherAssetsCents,
      liabilitiesCents,
    },
    totals: {
      incomeCents: incomeExpenseRow.income_cents,
      expenseCents: incomeExpenseRow.expense_cents,
      netCents,
      savingsRate,
      transactionCount: countsRow.transaction_count,
      unreviewedCount: countsRow.unreviewed_count,
      uncategorizedCount: countsRow.uncategorized_count,
    },
    cashFlow,
    spendingByCategory,
    accounts,
    dateBounds: bounds,
  };

  return c.json(payload);
});
