import { Hono } from 'hono';
import type {
  CategorySpendingItem,
  MonthlyCashFlowPoint,
  OverviewData,
} from '../../../shared/types.js';
import { getDb } from '../db/database.js';
import { listAccountsWithBalances } from './accounts.js';

export const overviewRouter = new Hono();

overviewRouter.get('/', (c) => {
  const db = getDb();

  const bounds = db
    .prepare('SELECT MIN(date) AS minDate, MAX(date) AS maxDate FROM transactions')
    .get() as { minDate: string | null; maxDate: string | null };

  let startDate = c.req.query('startDate');
  let endDate = c.req.query('endDate');

  if (!startDate || !endDate) {
    // Default to the latest calendar month with data (or current month if DB is empty)
    const anchor = bounds.maxDate || new Date().toISOString().slice(0, 10);
    const ym = anchor.slice(0, 7);
    const [year, month] = ym.split('-').map(Number);
    const lastDay = new Date(Date.UTC(year, month, 0)).getUTCDate();
    startDate = startDate || `${ym}-01`;
    endDate = endDate || `${ym}-${String(lastDay).padStart(2, '0')}`;
  }

  const totalsRow = db
    .prepare(
      `SELECT
         COALESCE(SUM(CASE WHEN a.account_type != 'investment' AND t.is_excluded = 0 AND t.is_transfer = 0 AND t.amount_cents > 0 THEN t.amount_cents ELSE 0 END), 0) AS income_cents,
         COALESCE(SUM(CASE WHEN a.account_type != 'investment' AND t.is_excluded = 0 AND t.is_transfer = 0 AND t.amount_cents < 0 THEN -t.amount_cents ELSE 0 END), 0) AS expense_cents,
         COALESCE(SUM(CASE WHEN a.account_type != 'investment' THEN 1 ELSE 0 END), 0) AS transaction_count,
         COALESCE(SUM(CASE WHEN a.account_type != 'investment' AND t.is_reviewed = 0 THEN 1 ELSE 0 END), 0) AS unreviewed_count,
         COALESCE(SUM(CASE WHEN a.account_type != 'investment' AND t.is_excluded = 0 AND t.is_transfer = 0 AND (t.category_id IS NULL OR c.full_name = 'Uncategorized') THEN 1 ELSE 0 END), 0) AS uncategorized_count
       FROM transactions t
       JOIN accounts a ON a.id = t.account_id
       LEFT JOIN categories c ON c.id = t.category_id
       WHERE t.date >= ? AND t.date <= ?`,
    )
    .get(startDate, endDate) as {
    income_cents: number;
    expense_cents: number;
    transaction_count: number;
    unreviewed_count: number;
    uncategorized_count: number;
  };

  const netCents = totalsRow.income_cents - totalsRow.expense_cents;
  const savingsRate =
    totalsRow.income_cents > 0
      ? Math.round((netCents / totalsRow.income_cents) * 1000) / 10
      : null;

  // Monthly cash flow (at least 12 months ending at endDate's month, or full selected range if longer)
  const endYm = endDate.slice(0, 7);
  const [eY, eM] = endYm.split('-').map(Number);
  const twelveMonthsAgoDate = new Date(Date.UTC(eY, eM - 12, 1));
  const twelveMonthsAgo = twelveMonthsAgoDate.toISOString().slice(0, 10);
  const cashFlowStart = startDate < twelveMonthsAgo ? startDate : twelveMonthsAgo;
  const cashFlowEnd = `${endYm}-31`;

  const cashFlowRows = db
    .prepare(
      `SELECT
         substr(t.date, 1, 7) AS month,
         COALESCE(SUM(CASE WHEN t.amount_cents > 0 THEN t.amount_cents ELSE 0 END), 0) AS income_cents,
         COALESCE(SUM(CASE WHEN t.amount_cents < 0 THEN -t.amount_cents ELSE 0 END), 0) AS expense_cents
       FROM transactions t
       WHERE t.is_excluded = 0
         AND t.is_transfer = 0
         AND t.date >= ?
         AND t.date <= ?
       GROUP BY substr(t.date, 1, 7)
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

  // Spending by category rolled up to top-level parent category with subcategory drill-down
  const spendRows = db
    .prepare(
      `SELECT
         c.id AS category_id,
         c.name AS category_name,
         c.full_name AS category_full_name,
         c.color AS category_color,
         p.id AS parent_cat_id,
         p.name AS parent_name,
         p.full_name AS parent_full_name,
         p.color AS parent_color,
         SUM(-t.amount_cents) AS amount_cents,
         COUNT(*) AS transaction_count
       FROM transactions t
       LEFT JOIN categories c ON c.id = t.category_id
       LEFT JOIN categories p ON p.id = c.parent_id
       WHERE t.is_excluded = 0
         AND t.is_transfer = 0
         AND t.amount_cents < 0
         AND t.date >= ?
         AND t.date <= ?
       GROUP BY c.id
       ORDER BY amount_cents DESC`,
    )
    .all(startDate, endDate) as Array<{
    category_id: number | null;
    category_name: string | null;
    category_full_name: string | null;
    category_color: string | null;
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
    const topName = isSub ? row.parent_name! : (row.category_name ?? 'Uncategorized');
    const topFullName = isSub
      ? row.parent_full_name!
      : (row.category_full_name ?? 'Uncategorized');
    const topColor = isSub ? row.parent_color! : (row.category_color ?? '#94a3b8');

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

    if (isSub && row.category_id !== null) {
      group.subcategories.push({
        categoryId: row.category_id,
        name: row.category_name!,
        fullName: row.category_full_name!,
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

  const accounts = listAccountsWithBalances().filter((a) => !a.isHidden);

  let cashCents = 0;
  let investmentsCents = 0;
  let otherAssetsCents = 0;
  let liabilitiesCents = 0;

  for (const acc of accounts) {
    if (acc.accountType === 'checking' || acc.accountType === 'savings' || acc.accountType === 'cash') {
      cashCents += acc.balanceCents;
    } else if (acc.accountType === 'investment') {
      investmentsCents += acc.balanceCents;
    } else if (acc.accountType === 'credit_card' || acc.accountType === 'loan') {
      liabilitiesCents += acc.balanceCents;
    } else if (acc.balanceCents >= 0) {
      otherAssetsCents += acc.balanceCents;
    } else {
      liabilitiesCents += acc.balanceCents;
    }
  }

  const totalAssetsCents = cashCents + investmentsCents + otherAssetsCents;
  const netWorthCents = totalAssetsCents + liabilitiesCents;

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
      incomeCents: totalsRow.income_cents,
      expenseCents: totalsRow.expense_cents,
      netCents,
      savingsRate,
      transactionCount: totalsRow.transaction_count,
      unreviewedCount: totalsRow.unreviewed_count,
      uncategorizedCount: totalsRow.uncategorized_count,
    },
    cashFlow,
    spendingByCategory,
    accounts,
    dateBounds: bounds,
  };

  return c.json(payload);
});
