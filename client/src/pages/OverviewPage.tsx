import { useCallback, useEffect, useState } from 'react';
import {
  AlertCircle,
  ArrowDownRight,
  ArrowUpRight,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  CreditCard,
  Landmark,
  PiggyBank,
  TrendingUp,
  Wallet,
} from 'lucide-react';
import {
  Bar,
  CartesianGrid,
  ComposedChart,
  Legend,
  Line,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { formatCents, formatMonthLabel } from '@shared/format';
import type { AccountType, OverviewData } from '@shared/types';
import { api, type TransactionQueryParams } from '../lib/api';
import { buildUrl, navigate } from '../lib/router';

type PeriodPreset = 'month' | '3m' | '6m' | 'ytd' | '12m' | 'all';

const VALID_PRESETS = new Set<PeriodPreset>(['month', '3m', '6m', 'ytd', '12m', 'all']);

function parseOverviewSearch(search: string): { preset: PeriodPreset; month: string | null } {
  const sp = new URLSearchParams(search);
  const rawPreset = sp.get('preset') as PeriodPreset | null;
  const preset = rawPreset && VALID_PRESETS.has(rawPreset) ? rawPreset : 'month';
  const rawMonth = sp.get('month');
  const month = rawMonth && /^\d{4}-\d{2}$/.test(rawMonth) ? rawMonth : null;
  return { preset, month };
}

interface OverviewPageProps {
  search: string;
  refreshKey: number;
  onJumpToTransactions: (filter: Partial<TransactionQueryParams>) => void;
  onNavigateAccounts: () => void;
  onNavigateInvestments: () => void;
}

function monthRange(ym: string): { startDate: string; endDate: string } {
  const [y, m] = ym.split('-').map(Number);
  const lastDay = new Date(Date.UTC(y, m, 0)).getUTCDate();
  return {
    startDate: `${ym}-01`,
    endDate: `${ym}-${String(lastDay).padStart(2, '0')}`,
  };
}

function shiftMonth(ym: string, delta: number): string {
  const [y, m] = ym.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1 + delta, 1));
  return `${dt.getUTCFullYear()}-${String(dt.getUTCMonth() + 1).padStart(2, '0')}`;
}

function formatMonthLong(ym: string): string {
  const [y, m] = ym.split('-').map(Number);
  if (!y || !m) return ym;
  return new Intl.DateTimeFormat('en-US', {
    month: 'long',
    year: 'numeric',
    timeZone: 'UTC',
  }).format(new Date(Date.UTC(y, m - 1, 1)));
}

function accountIcon(type: AccountType) {
  switch (type) {
    case 'checking':
      return <Landmark className="h-4 w-4 text-blue-600" />;
    case 'savings':
      return <PiggyBank className="h-4 w-4 text-emerald-600" />;
    case 'credit_card':
      return <CreditCard className="h-4 w-4 text-violet-600" />;
    case 'investment':
      return <TrendingUp className="h-4 w-4 text-teal-600" />;
    default:
      return <Wallet className="h-4 w-4 text-slate-600" />;
  }
}

export function OverviewPage({
  search,
  refreshKey,
  onJumpToTransactions,
  onNavigateAccounts,
  onNavigateInvestments,
}: OverviewPageProps) {
  const initial = parseOverviewSearch(search);
  const [preset, setPresetState] = useState<PeriodPreset>(initial.preset);
  const [activeMonth, setActiveMonthState] = useState<string | null>(initial.month);
  const [data, setData] = useState<OverviewData | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [expandedCat, setExpandedCat] = useState<string | null>(null);

  // Sync state when navigating via browser Back / Forward
  useEffect(() => {
    const parsed = parseOverviewSearch(search);
    setPresetState(parsed.preset);
    if (parsed.month !== null) {
      setActiveMonthState(parsed.month);
    }
  }, [search]);

  const setPreset = (next: PeriodPreset) => {
    setPresetState(next);
    navigate(
      buildUrl('overview', {
        preset: next === 'month' ? undefined : next,
        month: activeMonth ?? undefined,
      }),
      { replace: true },
    );
  };

  const setActiveMonth = (next: string) => {
    setActiveMonthState(next);
    navigate(
      buildUrl('overview', {
        preset: preset === 'month' ? undefined : preset,
        month: next,
      }),
      { replace: true },
    );
  };

  const computeRange = useCallback(
    (p: PeriodPreset, anchorYm: string | null, minDate?: string | null, maxDate?: string | null) => {
      if (!anchorYm) return undefined;
      if (p === 'month') return monthRange(anchorYm);
      const end = monthRange(anchorYm).endDate;
      if (p === '3m') {
        return { startDate: `${shiftMonth(anchorYm, -2)}-01`, endDate: end };
      }
      if (p === '6m') {
        return { startDate: `${shiftMonth(anchorYm, -5)}-01`, endDate: end };
      }
      if (p === '12m') {
        return { startDate: `${shiftMonth(anchorYm, -11)}-01`, endDate: end };
      }
      if (p === 'ytd') {
        return { startDate: `${anchorYm.slice(0, 4)}-01-01`, endDate: end };
      }
      if (p === 'all' && minDate && maxDate) {
        return { startDate: minDate, endDate: maxDate };
      }
      return monthRange(anchorYm);
    },
    [],
  );

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError(null);

    const range = computeRange(preset, activeMonth, data?.dateBounds.minDate, data?.dateBounds.maxDate);

    api
      .getOverview(range)
      .then((res) => {
        if (cancelled) return;
        setData(res);
        if (!activeMonth) {
          setActiveMonthState(res.period.endDate.slice(0, 7));
        }
      })
      .catch((err) => {
        if (!cancelled) setError(err instanceof Error ? err.message : 'Failed to load overview');
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [preset, activeMonth, refreshKey]);

  if (error) {
    return (
      <div className="rounded-2xl border border-rose-200 bg-rose-50 p-6 text-rose-800">
        <p className="font-semibold">Could not load dashboard</p>
        <p className="mt-1 text-sm">{error}</p>
      </div>
    );
  }

  if (!data && loading) {
    return (
      <div className="space-y-4 animate-pulse">
        <div className="h-12 rounded-2xl bg-slate-200/70" />
        <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
          {[1, 2, 3, 4].map((i) => (
            <div key={i} className="h-28 rounded-2xl bg-slate-200/70" />
          ))}
        </div>
        <div className="h-72 rounded-2xl bg-slate-200/70" />
      </div>
    );
  }

  if (!data) return null;

  const { netWorth, totals, cashFlow, spendingByCategory, accounts, period } = data;
  const totalCategorySpend = spendingByCategory.reduce((acc, item) => acc + item.amountCents, 0);
  const grossScale = Math.max(
    1,
    Math.max(0, netWorth.cashCents) +
      Math.max(0, netWorth.investmentsCents) +
      Math.max(0, netWorth.otherAssetsCents) +
      Math.abs(Math.min(0, netWorth.liabilitiesCents)),
  );
  const cashBarPct = (Math.max(0, netWorth.cashCents) / grossScale) * 100;
  const invBarPct = (Math.max(0, netWorth.investmentsCents) / grossScale) * 100;
  const debtBarPct = (Math.abs(Math.min(0, netWorth.liabilitiesCents)) / grossScale) * 100;

  const chartData = cashFlow.map((pt) => ({
    month: formatMonthLabel(pt.month),
    rawMonth: pt.month,
    Income: Number((pt.incomeCents / 100).toFixed(2)),
    Spending: Number((pt.expenseCents / 100).toFixed(2)),
    Net: Number((pt.netCents / 100).toFixed(2)),
  }));

  const currentMonth = activeMonth || period.endDate.slice(0, 7);

  return (
    <div className="space-y-6">
      {/* Period Controls */}
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-slate-900">Overview</h1>
          <p className="text-sm text-slate-500">
            {preset === 'month'
              ? formatMonthLong(currentMonth)
              : `${period.startDate} to ${period.endDate}`}
            {' · '}
            {totals.transactionCount.toLocaleString()} transactions
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {preset === 'month' && (
            <div className="flex items-center rounded-xl border border-slate-200 bg-white p-1 shadow-2xs">
              <button
                type="button"
                onClick={() => setActiveMonth(shiftMonth(currentMonth, -1))}
                className="flex h-9 w-9 items-center justify-center rounded-lg text-slate-600 hover:bg-slate-100"
                aria-label="Previous month"
              >
                <ChevronLeft className="h-4 w-4" />
              </button>
              <span className="min-w-28 px-2 text-center text-sm font-medium text-slate-800">
                {formatMonthLabel(currentMonth)}
              </span>
              <button
                type="button"
                onClick={() => setActiveMonth(shiftMonth(currentMonth, 1))}
                className="flex h-9 w-9 items-center justify-center rounded-lg text-slate-600 hover:bg-slate-100"
                aria-label="Next month"
              >
                <ChevronRight className="h-4 w-4" />
              </button>
            </div>
          )}

          <div className="flex rounded-xl border border-slate-200 bg-white p-1 shadow-2xs">
            {(
              [
                ['month', '1M'],
                ['3m', '3M'],
                ['6m', '6M'],
                ['ytd', 'YTD'],
                ['12m', '1Y'],
                ['all', 'All'],
              ] as const
            ).map(([key, label]) => (
              <button
                key={key}
                type="button"
                onClick={() => setPreset(key)}
                className={`min-h-9 rounded-lg px-3 text-xs font-semibold transition ${
                  preset === key
                    ? 'bg-slate-900 text-white'
                    : 'text-slate-600 hover:bg-slate-100 hover:text-slate-900'
                }`}
              >
                {label}
              </button>
            ))}
          </div>
        </div>
      </div>

      {/* Net Worth Summary Card */}
      <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-2xs">
        <div className="flex flex-col gap-5 lg:flex-row lg:items-center lg:justify-between">
          <div>
            <div className="flex items-center gap-2">
              <span className="text-xs font-semibold uppercase tracking-wider text-slate-500">
                Net Worth
              </span>
              <button
                type="button"
                onClick={onNavigateAccounts}
                className="text-xs font-medium text-blue-600 hover:text-blue-700"
              >
                Calibrate balances
              </button>
            </div>
            <p
              className={`tabular-nums mt-1.5 text-3xl font-bold tracking-tight sm:text-4xl ${
                netWorth.netWorthCents >= 0 ? 'text-slate-950' : 'text-rose-600'
              }`}
            >
              {formatCents(netWorth.netWorthCents)}
            </p>
            <p className="tabular-nums mt-1 text-xs text-slate-500">
              Assets {formatCents(netWorth.totalAssetsCents)} · Liabilities{' '}
              {formatCents(netWorth.liabilitiesCents)}
            </p>
          </div>

          <div className="grid grid-cols-3 gap-3 lg:min-w-[460px]">
            <button
              type="button"
              onClick={onNavigateAccounts}
              className="rounded-xl border border-slate-100 bg-slate-50/70 p-3 text-left transition hover:border-emerald-300 hover:bg-white"
            >
              <div className="flex items-center gap-1.5 text-xs font-medium text-slate-500">
                <span className="h-2 w-2 rounded-full bg-emerald-500" />
                Cash &amp; Bank
              </div>
              <p className="tabular-nums mt-1.5 text-base font-bold text-slate-900 sm:text-lg">
                {formatCents(netWorth.cashCents)}
              </p>
            </button>

            <button
              type="button"
              onClick={onNavigateInvestments}
              className="rounded-xl border border-slate-100 bg-slate-50/70 p-3 text-left transition hover:border-blue-300 hover:bg-white"
            >
              <div className="flex items-center gap-1.5 text-xs font-medium text-slate-500">
                <span className="h-2 w-2 rounded-full bg-blue-600" />
                Investments
              </div>
              <p className="tabular-nums mt-1.5 text-base font-bold text-slate-900 sm:text-lg">
                {formatCents(netWorth.investmentsCents)}
              </p>
            </button>

            <button
              type="button"
              onClick={onNavigateAccounts}
              className="rounded-xl border border-slate-100 bg-slate-50/70 p-3 text-left transition hover:border-rose-300 hover:bg-white"
            >
              <div className="flex items-center gap-1.5 text-xs font-medium text-slate-500">
                <span className="h-2 w-2 rounded-full bg-rose-500" />
                Credit &amp; Debt
              </div>
              <p className="tabular-nums mt-1.5 text-base font-bold text-slate-900 sm:text-lg">
                {formatCents(netWorth.liabilitiesCents)}
              </p>
            </button>
          </div>
        </div>

        {/* Composition Bar */}
        <div className="mt-4 flex h-2 w-full overflow-hidden rounded-full bg-slate-100">
          {cashBarPct > 0 && (
            <div
              className="h-full bg-emerald-500"
              style={{ width: `${cashBarPct}%` }}
              title={`Cash & Bank: ${formatCents(netWorth.cashCents)}`}
            />
          )}
          {invBarPct > 0 && (
            <div
              className="h-full bg-blue-600"
              style={{ width: `${invBarPct}%` }}
              title={`Investments: ${formatCents(netWorth.investmentsCents)}`}
            />
          )}
          {debtBarPct > 0 && (
            <div
              className="h-full bg-rose-500"
              style={{ width: `${debtBarPct}%` }}
              title={`Credit & Debt: ${formatCents(netWorth.liabilitiesCents)}`}
            />
          )}
        </div>
      </section>

      {/* Review / Uncategorized Action Banner */}
      {(totals.unreviewedCount > 0 || totals.uncategorizedCount > 0) && (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-blue-200/80 bg-blue-50/70 px-4 py-3">
          <div className="flex items-center gap-2.5 text-sm text-blue-950">
            <AlertCircle className="h-4 w-4 shrink-0 text-blue-600" />
            <span>
              In this period: <strong>{totals.unreviewedCount}</strong> unreviewed
              {totals.uncategorizedCount > 0 && (
                <>
                  {' · '}
                  <strong>{totals.uncategorizedCount}</strong> uncategorized
                </>
              )}
            </span>
          </div>
          <div className="flex items-center gap-2">
            {totals.uncategorizedCount > 0 && (
              <button
                type="button"
                onClick={() =>
                  onJumpToTransactions({
                    status: 'uncategorized',
                    startDate: period.startDate,
                    endDate: period.endDate,
                  })
                }
                className="min-h-9 rounded-xl border border-blue-200 bg-white px-3 py-1.5 text-xs font-semibold text-blue-700 hover:bg-blue-50"
              >
                Categorize ({totals.uncategorizedCount})
              </button>
            )}
            {totals.unreviewedCount > 0 && (
              <button
                type="button"
                onClick={() =>
                  onJumpToTransactions({
                    status: 'unreviewed',
                    startDate: period.startDate,
                    endDate: period.endDate,
                  })
                }
                className="min-h-9 rounded-xl bg-blue-600 px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-blue-700"
              >
                Review Queue ({totals.unreviewedCount})
              </button>
            )}
          </div>
        </div>
      )}

      {/* KPI Cards */}
      <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
        <button
          type="button"
          onClick={() =>
            onJumpToTransactions({
              status: 'income',
              startDate: period.startDate,
              endDate: period.endDate,
            })
          }
          className="rounded-2xl border border-slate-200 bg-white p-4 text-left shadow-2xs transition hover:border-emerald-300"
        >
          <div className="flex items-center justify-between">
            <span className="text-xs font-semibold uppercase tracking-wide text-slate-500">
              Income
            </span>
            <span className="flex h-7 w-7 items-center justify-center rounded-lg bg-emerald-50 text-emerald-600">
              <ArrowUpRight className="h-4 w-4" />
            </span>
          </div>
          <p className="tabular-nums mt-2 text-2xl font-bold text-emerald-700">
            {formatCents(totals.incomeCents)}
          </p>
          <p className="mt-1 text-xs text-slate-400">Excludes transfers</p>
        </button>

        <button
          type="button"
          onClick={() =>
            onJumpToTransactions({
              status: 'spending',
              startDate: period.startDate,
              endDate: period.endDate,
            })
          }
          className="rounded-2xl border border-slate-200 bg-white p-4 text-left shadow-2xs transition hover:border-rose-300"
        >
          <div className="flex items-center justify-between">
            <span className="text-xs font-semibold uppercase tracking-wide text-slate-500">
              Spending
            </span>
            <span className="flex h-7 w-7 items-center justify-center rounded-lg bg-rose-50 text-rose-600">
              <ArrowDownRight className="h-4 w-4" />
            </span>
          </div>
          <p className="tabular-nums mt-2 text-2xl font-bold text-slate-900">
            {formatCents(totals.expenseCents)}
          </p>
          <p className="mt-1 text-xs text-slate-400">Tap to inspect</p>
        </button>

        <div className="rounded-2xl border border-slate-200 bg-white p-4 shadow-2xs">
          <span className="text-xs font-semibold uppercase tracking-wide text-slate-500">
            Net Cash Flow
          </span>
          <p
            className={`tabular-nums mt-2 text-2xl font-bold ${
              totals.netCents >= 0 ? 'text-emerald-700' : 'text-rose-600'
            }`}
          >
            {formatCents(totals.netCents, { showPlus: true })}
          </p>
          <p className="mt-1 text-xs text-slate-400">Income minus spending</p>
        </div>

        <div className="rounded-2xl border border-slate-200 bg-white p-4 shadow-2xs">
          <span className="text-xs font-semibold uppercase tracking-wide text-slate-500">
            Savings Rate
          </span>
          <p className="tabular-nums mt-2 text-2xl font-bold text-slate-900">
            {totals.savingsRate !== null ? `${totals.savingsRate.toFixed(1)}%` : '—'}
          </p>
          <p className="mt-1 text-xs text-slate-400">
            {totals.savingsRate !== null
              ? totals.savingsRate >= 20
                ? 'Healthy surplus'
                : 'Net share of income'
              : 'No income in period'}
          </p>
        </div>
      </div>

      {/* Monthly Cash Flow Chart */}
      <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-2xs">
        <div className="mb-4 flex items-center justify-between">
          <div>
            <h2 className="text-base font-semibold text-slate-900">Monthly Cash Flow</h2>
            <p className="text-xs text-slate-500">
              Income vs. spending trend (excluding internal transfers &amp; excluded items)
            </p>
          </div>
        </div>
        {chartData.length === 0 ? (
          <div className="flex h-60 items-center justify-center text-sm text-slate-400">
            Import transactions to visualize your monthly cash flow.
          </div>
        ) : (
          <div className="h-72 w-full">
            <ResponsiveContainer width="100%" height="100%">
              <ComposedChart data={chartData} margin={{ top: 8, right: 8, left: 0, bottom: 0 }}>
                <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" vertical={false} />
                <XAxis
                  dataKey="month"
                  tick={{ fontSize: 12, fill: '#64748b' }}
                  axisLine={false}
                  tickLine={false}
                />
                <YAxis
                  tick={{ fontSize: 12, fill: '#64748b' }}
                  axisLine={false}
                  tickLine={false}
                  tickFormatter={(val: number) =>
                    formatCents(Math.round(val * 100), { compact: true })
                  }
                />
                <Tooltip
                  formatter={(value: number | string) =>
                    formatCents(Math.round(Number(value) * 100))
                  }
                  contentStyle={{
                    borderRadius: '12px',
                    border: '1px solid #e2e8f0',
                    boxShadow: '0 8px 24px rgba(15, 23, 42, 0.08)',
                  }}
                />
                <Legend wrapperStyle={{ fontSize: '12px' }} />
                <Bar dataKey="Income" fill="#10b981" radius={[6, 6, 0, 0]} maxBarSize={28} />
                <Bar dataKey="Spending" fill="#f43f5e" radius={[6, 6, 0, 0]} maxBarSize={28} />
                <Line
                  type="monotone"
                  dataKey="Net"
                  stroke="#2563eb"
                  strokeWidth={2.5}
                  dot={{ r: 3 }}
                />
              </ComposedChart>
            </ResponsiveContainer>
          </div>
        )}
      </section>

      {/* Bottom 2-Column Grid: Category Spending + Accounts Snapshot */}
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
        {/* Spending by Category */}
        <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-2xs lg:col-span-7">
          <div className="mb-4 flex items-center justify-between">
            <div>
              <h2 className="text-base font-semibold text-slate-900">Spending by Category</h2>
              <p className="text-xs text-slate-500">Tap a category to filter its transactions</p>
            </div>
            <span className="tabular-nums text-sm font-semibold text-slate-700">
              {formatCents(totalCategorySpend)}
            </span>
          </div>

          {spendingByCategory.length === 0 ? (
            <p className="py-10 text-center text-sm text-slate-400">
              No spending recorded in this period.
            </p>
          ) : (
            <div className="space-y-2.5">
              {spendingByCategory.slice(0, 12).map((item) => {
                const pct =
                  totalCategorySpend > 0 ? (item.amountCents / totalCategorySpend) * 100 : 0;
                const isExpanded = expandedCat === item.fullName;
                const hasSubs = item.subcategories.length > 0;
                return (
                  <div
                    key={item.fullName}
                    className="rounded-xl border border-slate-100 bg-slate-50/50 p-3"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex min-w-0 items-center gap-2.5">
                        <span
                          className="h-3 w-3 shrink-0 rounded-full"
                          style={{ backgroundColor: item.color }}
                        />
                        <button
                          type="button"
                          onClick={() =>
                            onJumpToTransactions({
                              categoryId: item.categoryId,
                              startDate: period.startDate,
                              endDate: period.endDate,
                              status: 'spending',
                            })
                          }
                          className="truncate text-left text-sm font-semibold text-slate-900 hover:text-blue-600"
                        >
                          {item.name}
                        </button>
                        <span className="text-xs text-slate-400">{item.transactionCount}</span>
                      </div>

                      <div className="flex shrink-0 items-center gap-2">
                        <span className="tabular-nums text-xs text-slate-500">
                          {pct.toFixed(1)}%
                        </span>
                        <span className="tabular-nums text-sm font-semibold text-slate-900">
                          {formatCents(item.amountCents)}
                        </span>
                        {hasSubs && (
                          <button
                            type="button"
                            onClick={() => setExpandedCat(isExpanded ? null : item.fullName)}
                            className="flex h-7 w-7 items-center justify-center rounded-lg text-slate-500 hover:bg-slate-200/70"
                            aria-label="Toggle subcategories"
                          >
                            <ChevronDown
                              className={`h-4 w-4 transition-transform ${isExpanded ? 'rotate-180' : ''}`}
                            />
                          </button>
                        )}
                      </div>
                    </div>

                    <div className="mt-2 h-2 w-full overflow-hidden rounded-full bg-slate-200/70">
                      <div
                        className="h-full rounded-full transition-all"
                        style={{
                          width: `${Math.max(2, Math.min(100, pct))}%`,
                          backgroundColor: item.color,
                        }}
                      />
                    </div>

                    {isExpanded && hasSubs && (
                      <div className="mt-2.5 space-y-1.5 border-t border-slate-200/70 pt-2.5 pl-5">
                        {item.subcategories.map((sub) => (
                          <button
                            key={sub.categoryId}
                            type="button"
                            onClick={() =>
                              onJumpToTransactions({
                                categoryId: sub.categoryId,
                                startDate: period.startDate,
                                endDate: period.endDate,
                                status: 'spending',
                              })
                            }
                            className="flex w-full items-center justify-between rounded-lg px-2 py-1 text-xs hover:bg-white"
                          >
                            <span className="text-slate-700">
                              {sub.name}{' '}
                              <span className="text-slate-400">({sub.transactionCount})</span>
                            </span>
                            <span className="tabular-nums font-medium text-slate-900">
                              {formatCents(sub.amountCents)}
                            </span>
                          </button>
                        ))}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </section>

        {/* Accounts Summary */}
        <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-2xs lg:col-span-5">
          <div className="mb-4 flex items-center justify-between">
            <div>
              <h2 className="text-base font-semibold text-slate-900">Accounts</h2>
              <p className="text-xs text-slate-500">Ledger balance (calibrate anytime)</p>
            </div>
            <button
              type="button"
              onClick={onNavigateAccounts}
              className="text-xs font-semibold text-blue-600 hover:text-blue-700"
            >
              Manage
            </button>
          </div>

          {accounts.length === 0 ? (
            <p className="py-10 text-center text-sm text-slate-400">No accounts yet.</p>
          ) : (
            <div className="space-y-2.5">
              {accounts.map((acc) => {
                const isInvestment = acc.accountType === 'investment';
                return (
                  <button
                    key={acc.id}
                    type="button"
                    onClick={() =>
                      isInvestment
                        ? onNavigateInvestments()
                        : onJumpToTransactions({ accountId: acc.id, status: 'all' })
                    }
                    className="flex w-full items-center justify-between gap-3 rounded-xl border border-slate-100 bg-slate-50/50 p-3 text-left transition hover:border-slate-300 hover:bg-white"
                  >
                    <div className="flex min-w-0 items-center gap-3">
                      <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-white shadow-2xs ring-1 ring-slate-200/80">
                        {accountIcon(acc.accountType)}
                      </div>
                      <div className="min-w-0">
                        <p className="truncate text-sm font-semibold text-slate-900">{acc.name}</p>
                        <p className="text-xs text-slate-500">
                          {isInvestment
                            ? `Investment${acc.lastTransactionDate ? ` · as of ${acc.lastTransactionDate}` : ''}`
                            : `${acc.transactionCount.toLocaleString()} txns${acc.lastTransactionDate ? ` · last ${acc.lastTransactionDate}` : ''}`}
                        </p>
                      </div>
                    </div>
                    <span
                      className={`tabular-nums shrink-0 text-sm font-semibold ${
                        acc.balanceCents < 0 ? 'text-slate-900' : 'text-emerald-700'
                      }`}
                    >
                      {formatCents(acc.balanceCents)}
                    </span>
                  </button>
                );
              })}
            </div>
          )}
        </section>
      </div>
    </div>
  );
}
