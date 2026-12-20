import { useEffect, useMemo, useState } from 'react';
import {
  ArrowDownRight,
  ArrowLeftRight,
  ArrowUpRight,
  Award,
  Briefcase,
  ChevronDown,
  ChevronRight,
  FileText,
  Layers,
  ListOrdered,
  PieChart as PieChartIcon,
  RefreshCw,
  Search,
  TrendingUp,
  Upload,
  X,
} from 'lucide-react';
import {
  Area,
  AreaChart,
  CartesianGrid,
  Cell,
  Pie,
  PieChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { formatCents, formatIsoDateShort } from '@shared/format';
import type {
  AssetClass,
  InvestmentsOverviewDto,
  TaxYearSummaryDto,
  JournalEntryDto,
} from '@shared/types';
import { api } from '../lib/api';
import { RefreshQuotesModal } from '../components/RefreshQuotesModal';

interface InvestmentsPageProps {
  refreshKey: number;
  onGoToHoldingsImport: () => void;
  onViewInvestmentActivity: (accountId?: number | null) => void;
  onDataChanged?: () => void;
}

type ViewTab = 'positions' | 'accounts' | 'equity' | 'activity' | 'tax';
type SortKey = 'value_desc' | 'gain_desc' | 'gain_asc' | 'symbol_asc';

const ASSET_LABELS: Record<AssetClass, string> = {
  equity: 'Equity',
  etf: 'ETF',
  mutual_fund: 'Fund / 401k',
  cash: 'Cash / MMF',
  fixed_income: 'Fixed Income',
  crypto: 'Crypto',
  other: 'Other',
};

function formatQty(qty: number): string {
  if (Number.isInteger(qty)) return qty.toLocaleString('en-US');
  return qty.toLocaleString('en-US', { minimumFractionDigits: 0, maximumFractionDigits: 4 });
}

function formatPrice(price: number | null): string {
  if (price === null) return '—';
  return new Intl.NumberFormat('en-US', {
    style: 'currency',
    currency: 'USD',
    minimumFractionDigits: 2,
    maximumFractionDigits: price < 10 ? 4 : 2,
  }).format(price);
}

export function InvestmentsPage({
  refreshKey,
  onGoToHoldingsImport,
  onViewInvestmentActivity,
  onDataChanged,
}: InvestmentsPageProps) {
  const [data, setData] = useState<InvestmentsOverviewDto | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [quotesModalOpen, setQuotesModalOpen] = useState(false);
  const [localRefresh, setLocalRefresh] = useState(0);

  const [viewTab, setViewTab] = useState<ViewTab>('positions');
  const [search, setSearch] = useState('');
  const [selectedAssetClass, setSelectedAssetClass] = useState<AssetClass | 'all'>('all');
  const [selectedAccountId, setSelectedAccountId] = useState<number | null>(null);
  const [sortBy, setSortBy] = useState<SortKey>('value_desc');
  const [expandedSymbol, setExpandedSymbol] = useState<string | null>(null);

  const [activityRows, setActivityRows] = useState<JournalEntryDto[]>([]);
  const [activityTotal, setActivityTotal] = useState(0);
  const [activityLoading, setActivityLoading] = useState(false);

  const [taxYear, setTaxYear] = useState<number | undefined>(undefined);
  const [taxData, setTaxData] = useState<TaxYearSummaryDto | null>(null);
  const [taxLoading, setTaxLoading] = useState(false);

  useEffect(() => {
    if (viewTab !== 'activity') return;
    let cancelled = false;
    setActivityLoading(true);
    api
      .listTransactions({
        scope: 'investments',
        accountId: selectedAccountId ?? undefined,
        q: search.trim() || undefined,
        limit: 100,
      })
      .then((res) => {
        if (!cancelled) {
          setActivityRows(res.entries);
          setActivityTotal(res.total);
        }
      })
      .finally(() => {
        if (!cancelled) setActivityLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [viewTab, selectedAccountId, search, refreshKey]);

  useEffect(() => {
    if (viewTab !== 'tax') return;
    let cancelled = false;
    setTaxLoading(true);
    api
      .getTaxSummary(taxYear)
      .then((res) => {
        if (!cancelled) {
          setTaxData(res);
          if (taxYear === undefined) setTaxYear(res.year);
        }
      })
      .finally(() => {
        if (!cancelled) setTaxLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [viewTab, taxYear, refreshKey]);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError(null);
    api
      .getInvestmentsOverview()
      .then((res) => {
        if (!cancelled) setData(res);
      })
      .catch((err) => {
        if (!cancelled) setError(err instanceof Error ? err.message : 'Failed to load investments');
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [refreshKey, localRefresh]);

  const filteredPositions = useMemo(() => {
    if (!data) return [];
    const q = search.trim().toLowerCase();
    const list = data.positions.filter((p) => {
      if (selectedAssetClass !== 'all' && p.assetClass !== selectedAssetClass) return false;
      if (selectedAccountId !== null && !p.accounts.some((a) => a.accountId === selectedAccountId)) {
        return false;
      }
      if (q) {
        return (
          p.symbol.toLowerCase().includes(q) ||
          p.description.toLowerCase().includes(q) ||
          p.accounts.some((a) => a.accountName.toLowerCase().includes(q))
        );
      }
      return true;
    });

    return [...list].sort((a, b) => {
      switch (sortBy) {
        case 'gain_desc':
          return (b.gainLossCents ?? -Infinity) - (a.gainLossCents ?? -Infinity);
        case 'gain_asc':
          return (a.gainLossCents ?? Infinity) - (b.gainLossCents ?? Infinity);
        case 'symbol_asc':
          return a.symbol.localeCompare(b.symbol);
        case 'value_desc':
        default:
          return b.marketValueCents - a.marketValueCents;
      }
    });
  }, [data, search, selectedAssetClass, selectedAccountId, sortBy]);

  const filteredAccountHoldings = useMemo(() => {
    if (!data) return [];
    const q = search.trim().toLowerCase();
    return data.holdings
      .filter((h) => {
        if (selectedAccountId !== null && h.accountId !== selectedAccountId) return false;
        if (selectedAssetClass !== 'all' && h.assetClass !== selectedAssetClass) return false;
        if (q) {
          return (
            h.symbol.toLowerCase().includes(q) ||
            h.description.toLowerCase().includes(q) ||
            h.accountName.toLowerCase().includes(q)
          );
        }
        return true;
      })
      .sort((a, b) => b.marketValueCents - a.marketValueCents);
  }, [data, search, selectedAccountId, selectedAssetClass]);

  const equityCompLots = useMemo(() => {
    if (!data) return { espp: [], rsu: [] };
    const espp = data.holdings
      .filter((h) => h.lotType === 'espp')
      .sort((a, b) => (b.acquiredDate ?? '').localeCompare(a.acquiredDate ?? ''));
    const rsu = data.holdings
      .filter((h) => h.lotType === 'rsu')
      .sort((a, b) => (b.acquiredDate ?? '').localeCompare(a.acquiredDate ?? ''));
    return { espp, rsu };
  }, [data]);

  if (error) {
    return (
      <div className="rounded-2xl border border-rose-200 bg-rose-50 p-6 text-rose-800">
        <p className="font-semibold">Could not load investments</p>
        <p className="mt-1 text-sm">{error}</p>
      </div>
    );
  }

  if (loading && !data) {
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

  if (!data || data.accounts.length === 0) {
    return (
      <div className="space-y-6">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h1 className="text-2xl font-bold tracking-tight text-slate-900">Investments</h1>
            <p className="text-sm text-slate-500">
              Track brokerage accounts, 401(k) plans, ESPP lots, and RSU grants in one portfolio.
            </p>
          </div>
        </div>

        <div className="rounded-2xl border border-dashed border-slate-300 bg-white p-12 text-center">
          <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-2xl bg-blue-50 text-blue-600">
            <TrendingUp className="h-6 w-6" />
          </div>
          <h2 className="mt-4 text-base font-semibold text-slate-900">
            No investment holdings imported yet
          </h2>
          <p className="mx-auto mt-1 max-w-md text-sm text-slate-500">
            Import holdings CSV exports from Charles Schwab, U.S. Bancorp Advisors, Fidelity
            401(k), or Stock Plan (ESPP &amp; RSU) reports to populate your portfolio.
          </p>
          <button
            type="button"
            onClick={onGoToHoldingsImport}
            className="mt-5 inline-flex min-h-11 items-center gap-2 rounded-xl bg-slate-900 px-5 text-sm font-semibold text-white hover:bg-slate-800"
          >
            <Upload className="h-4 w-4" />
            Import Holdings CSV
          </button>
        </div>
      </div>
    );
  }

  const { totals, accounts, allocation, history } = data;
  const hasEquityComp = equityCompLots.espp.length > 0 || equityCompLots.rsu.length > 0;
  const basisCoveragePct =
    totals.totalValueCents > 0
      ? Math.round((totals.costBasisCoverageCents / totals.totalValueCents) * 100)
      : 0;

  const historyChartData = history.map((pt) => ({
    date: pt.date,
    Value: Number((pt.totalValueCents / 100).toFixed(2)),
  }));

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-slate-900">Investments</h1>
          <p className="text-sm text-slate-500">
            {totals.accountsCount} accounts · {totals.uniqueSymbolsCount} unique positions
            {totals.latestAsOfDate ? ` · snapshot ${formatIsoDateShort(totals.latestAsOfDate)}` : ''}
            {totals.quotesUpdatedAt ? (
              <span className="ml-1.5 inline-flex items-center gap-1 rounded-full bg-emerald-50 px-2 py-0.5 text-xs font-medium text-emerald-700 border border-emerald-200/80">
                <span className="w-1.5 h-1.5 rounded-full bg-emerald-500" />
                Quotes updated{' '}
                {new Intl.DateTimeFormat('en-US', {
                  month: 'short',
                  day: 'numeric',
                  hour: 'numeric',
                  minute: '2-digit',
                }).format(new Date(totals.quotesUpdatedAt))}{' '}
                ({totals.quotedSymbolCount} live)
              </span>
            ) : (
              <span className="ml-1.5 text-xs text-slate-400">· snapshot prices</span>
            )}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => setQuotesModalOpen(true)}
            className="flex min-h-11 items-center gap-2 rounded-xl border border-slate-300 bg-white px-4 text-sm font-semibold text-slate-800 shadow-2xs hover:bg-slate-50"
          >
            <RefreshCw className="h-4 w-4 text-blue-600" />
            Refresh Quotes
          </button>
          <button
            type="button"
            onClick={onGoToHoldingsImport}
            className="flex min-h-11 items-center gap-2 rounded-xl bg-slate-900 px-4 text-sm font-semibold text-white shadow-xs hover:bg-slate-800"
          >
            <Upload className="h-4 w-4" />
            Import Holdings
          </button>
        </div>
      </div>

      <RefreshQuotesModal
        open={quotesModalOpen}
        onClose={() => setQuotesModalOpen(false)}
        onApplied={() => {
          setLocalRefresh((k) => k + 1);
          onDataChanged?.();
        }}
      />

      {/* KPI Strip */}
      <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
        <div className="rounded-2xl border border-slate-200 bg-white p-4 shadow-2xs">
          <div className="flex items-center justify-between">
            <span className="text-xs font-semibold uppercase tracking-wide text-slate-500">
              Portfolio Value
            </span>
            <span className="flex h-7 w-7 items-center justify-center rounded-lg bg-blue-50 text-blue-600">
              <Briefcase className="h-4 w-4" />
            </span>
          </div>
          <p className="tabular-nums mt-2 text-2xl font-bold text-slate-900">
            {formatCents(totals.totalValueCents)}
          </p>
          <p className="mt-1 text-xs text-slate-400">Across {totals.accountsCount} accounts</p>
        </div>

        <div className="rounded-2xl border border-slate-200 bg-white p-4 shadow-2xs">
          <div className="flex items-center justify-between">
            <span className="text-xs font-semibold uppercase tracking-wide text-slate-500">
              Unrealized Gain / Loss
            </span>
            {totals.totalGainLossCents !== null && totals.totalGainLossCents >= 0 ? (
              <span className="flex h-7 w-7 items-center justify-center rounded-lg bg-emerald-50 text-emerald-600">
                <ArrowUpRight className="h-4 w-4" />
              </span>
            ) : (
              <span className="flex h-7 w-7 items-center justify-center rounded-lg bg-rose-50 text-rose-600">
                <ArrowDownRight className="h-4 w-4" />
              </span>
            )}
          </div>
          <p
            className={`tabular-nums mt-2 text-2xl font-bold ${
              (totals.totalGainLossCents ?? 0) >= 0 ? 'text-emerald-700' : 'text-rose-600'
            }`}
          >
            {totals.totalGainLossCents !== null
              ? formatCents(totals.totalGainLossCents, { showPlus: true })
              : '—'}
          </p>
          <p className="tabular-nums mt-1 text-xs text-slate-400">
            {totals.gainLossPercent !== null
              ? `${totals.gainLossPercent >= 0 ? '+' : ''}${totals.gainLossPercent.toFixed(2)}% on ${basisCoveragePct}% w/ basis`
              : 'No cost basis reported'}
          </p>
        </div>

        <div className="rounded-2xl border border-slate-200 bg-white p-4 shadow-2xs">
          <span className="text-xs font-semibold uppercase tracking-wide text-slate-500">
            Reported Day Change
          </span>
          <p
            className={`tabular-nums mt-2 text-2xl font-bold ${
              (totals.dayChangeCents ?? 0) >= 0 ? 'text-emerald-700' : 'text-rose-600'
            }`}
          >
            {totals.dayChangeCents !== null
              ? formatCents(totals.dayChangeCents, { showPlus: true })
              : '—'}
          </p>
          <p className="mt-1 text-xs text-slate-400">Schwab &amp; Fidelity snapshots</p>
        </div>

        <div className="rounded-2xl border border-slate-200 bg-white p-4 shadow-2xs">
          <span className="text-xs font-semibold uppercase tracking-wide text-slate-500">
            Largest Position
          </span>
          {data.positions[0] ? (
            <>
              <p className="tabular-nums mt-2 text-2xl font-bold text-slate-900">
                {data.positions[0].symbol}{' '}
                <span className="text-base font-semibold text-slate-500">
                  {data.positions[0].weightPercent.toFixed(1)}%
                </span>
              </p>
              <p className="tabular-nums mt-1 truncate text-xs text-slate-400">
                {formatCents(data.positions[0].marketValueCents)} across{' '}
                {data.positions[0].accountCount}{' '}
                {data.positions[0].accountCount === 1 ? 'account' : 'accounts'}
              </p>
            </>
          ) : (
            <p className="mt-2 text-2xl font-bold text-slate-400">—</p>
          )}
        </div>
      </div>

      {/* Allocation & Accounts Grid */}
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
        {/* Asset Class Allocation Donut */}
        <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-2xs lg:col-span-5">
          <div className="mb-3 flex items-center justify-between">
            <div>
              <h2 className="flex items-center gap-2 text-base font-semibold text-slate-900">
                <PieChartIcon className="h-4 w-4 text-blue-600" />
                Asset Allocation
              </h2>
              <p className="text-xs text-slate-500">Tap a slice or row to filter holdings</p>
            </div>
            {selectedAssetClass !== 'all' && (
              <button
                type="button"
                onClick={() => setSelectedAssetClass('all')}
                className="text-xs font-semibold text-blue-600 hover:text-blue-700"
              >
                Clear
              </button>
            )}
          </div>

          <div className="h-52 w-full">
            <ResponsiveContainer width="100%" height="100%">
              <PieChart>
                <Pie
                  data={allocation}
                  dataKey="valueCents"
                  nameKey="label"
                  cx="50%"
                  cy="50%"
                  innerRadius={56}
                  outerRadius={86}
                  paddingAngle={2}
                  onClick={(entry: { assetClass?: AssetClass }) => {
                    if (!entry?.assetClass) return;
                    setSelectedAssetClass((cur) =>
                      cur === entry.assetClass ? 'all' : entry.assetClass!,
                    );
                  }}
                >
                  {allocation.map((item) => (
                    <Cell
                      key={item.assetClass}
                      fill={item.color}
                      opacity={
                        selectedAssetClass === 'all' || selectedAssetClass === item.assetClass
                          ? 1
                          : 0.3
                      }
                      style={{ cursor: 'pointer' }}
                    />
                  ))}
                </Pie>
                <Tooltip
                  formatter={(value: number | string) => formatCents(Number(value))}
                  contentStyle={{
                    borderRadius: '12px',
                    border: '1px solid #e2e8f0',
                  }}
                />
              </PieChart>
            </ResponsiveContainer>
          </div>

          <div className="mt-2 space-y-1.5">
            {allocation.map((item) => {
              const active = selectedAssetClass === item.assetClass;
              return (
                <button
                  key={item.assetClass}
                  type="button"
                  onClick={() =>
                    setSelectedAssetClass((cur) =>
                      cur === item.assetClass ? 'all' : item.assetClass,
                    )
                  }
                  className={`flex w-full items-center justify-between rounded-xl px-2.5 py-2 text-xs transition ${
                    active ? 'bg-blue-50 ring-1 ring-blue-200' : 'hover:bg-slate-50'
                  }`}
                >
                  <span className="flex items-center gap-2 font-medium text-slate-800">
                    <span
                      className="h-2.5 w-2.5 rounded-full"
                      style={{ backgroundColor: item.color }}
                    />
                    {item.label}
                  </span>
                  <span className="tabular-nums flex items-center gap-3">
                    <span className="text-slate-500">{item.percent.toFixed(1)}%</span>
                    <span className="font-semibold text-slate-900">
                      {formatCents(item.valueCents)}
                    </span>
                  </span>
                </button>
              );
            })}
          </div>
        </section>

        {/* Accounts Breakdown */}
        <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-2xs lg:col-span-7">
          <div className="mb-4 flex items-center justify-between">
            <div>
              <h2 className="text-base font-semibold text-slate-900">Investment Accounts</h2>
              <p className="text-xs text-slate-500">Tap an account to filter holdings below</p>
            </div>
            {selectedAccountId !== null && (
              <button
                type="button"
                onClick={() => setSelectedAccountId(null)}
                className="text-xs font-semibold text-blue-600 hover:text-blue-700"
              >
                Show all accounts
              </button>
            )}
          </div>

          <div className="space-y-2.5">
            {accounts.map((acc) => {
              const active = selectedAccountId === acc.accountId;
              return (
                <button
                  key={acc.accountId}
                  type="button"
                  onClick={() =>
                    setSelectedAccountId((cur) => (cur === acc.accountId ? null : acc.accountId))
                  }
                  className={`w-full rounded-xl border p-3.5 text-left transition ${
                    active
                      ? 'border-blue-300 bg-blue-50/70'
                      : 'border-slate-100 bg-slate-50/50 hover:border-slate-300 hover:bg-white'
                  }`}
                >
                  <div className="flex items-center justify-between gap-3">
                    <div className="min-w-0">
                      <p className="truncate text-sm font-semibold text-slate-900">
                        {acc.accountName}
                      </p>
                      <p className="text-xs text-slate-500">
                        {acc.institution ?? 'Brokerage'} · {acc.holdingsCount}{' '}
                        {acc.holdingsCount === 1 ? 'holding' : 'holdings'} · as of {acc.asOfDate}
                      </p>
                    </div>
                    <div className="shrink-0 text-right">
                      <p className="tabular-nums text-sm font-bold text-slate-900">
                        {formatCents(acc.totalValueCents)}
                      </p>
                      <p className="tabular-nums text-xs">
                        <span className="text-slate-400">{acc.weightPercent.toFixed(1)}%</span>
                        {acc.totalGainLossCents !== null && (
                          <span
                            className={`ml-2 font-medium ${
                              acc.totalGainLossCents >= 0 ? 'text-emerald-700' : 'text-rose-600'
                            }`}
                          >
                            {formatCents(acc.totalGainLossCents, { showPlus: true })}
                          </span>
                        )}
                      </p>
                    </div>
                  </div>
                  <div className="mt-2 h-1.5 w-full overflow-hidden rounded-full bg-slate-200/80">
                    <div
                      className="h-full rounded-full bg-blue-600"
                      style={{ width: `${Math.max(2, Math.min(100, acc.weightPercent))}%` }}
                    />
                  </div>
                </button>
              );
            })}
          </div>
        </section>
      </div>

      {/* Portfolio History Chart (shown when >= 2 snapshot dates exist) */}
      {historyChartData.length >= 2 && (
        <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-2xs">
          <div className="mb-3">
            <h2 className="text-base font-semibold text-slate-900">Portfolio Value Over Time</h2>
            <p className="text-xs text-slate-500">
              Combined snapshot history across all imported investment accounts
            </p>
          </div>
          <div className="h-56 w-full">
            <ResponsiveContainer width="100%" height="100%">
              <AreaChart data={historyChartData} margin={{ top: 8, right: 12, left: 0, bottom: 0 }}>
                <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" vertical={false} />
                <XAxis dataKey="date" tick={{ fontSize: 12, fill: '#64748b' }} axisLine={false} />
                <YAxis
                  tick={{ fontSize: 12, fill: '#64748b' }}
                  axisLine={false}
                  tickFormatter={(v: number) => formatCents(Math.round(v * 100), { compact: true })}
                />
                <Tooltip
                  formatter={(v: number | string) => formatCents(Math.round(Number(v) * 100))}
                  contentStyle={{ borderRadius: '12px', border: '1px solid #e2e8f0' }}
                />
                <Area
                  type="monotone"
                  dataKey="Value"
                  stroke="#2563eb"
                  fill="#dbeafe"
                  strokeWidth={2.5}
                />
              </AreaChart>
            </ResponsiveContainer>
          </div>
        </section>
      )}

      {/* Holdings Explorer */}
      <section className="rounded-2xl border border-slate-200 bg-white shadow-2xs overflow-hidden">
        <div className="border-b border-slate-200 p-4 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex rounded-xl bg-slate-100 p-1">
              <button
                type="button"
                onClick={() => setViewTab('positions')}
                className={`flex min-h-9 items-center gap-1.5 rounded-lg px-3 text-xs font-semibold transition ${
                  viewTab === 'positions'
                    ? 'bg-white text-slate-900 shadow-2xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                <Layers className="h-3.5 w-3.5" />
                Consolidated ({filteredPositions.length})
              </button>
              <button
                type="button"
                onClick={() => setViewTab('accounts')}
                className={`flex min-h-9 items-center gap-1.5 rounded-lg px-3 text-xs font-semibold transition ${
                  viewTab === 'accounts'
                    ? 'bg-white text-slate-900 shadow-2xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                <Briefcase className="h-3.5 w-3.5" />
                All Lots ({filteredAccountHoldings.length})
              </button>
              {hasEquityComp && (
                <button
                  type="button"
                  onClick={() => setViewTab('equity')}
                  className={`flex min-h-9 items-center gap-1.5 rounded-lg px-3 text-xs font-semibold transition ${
                    viewTab === 'equity'
                      ? 'bg-white text-slate-900 shadow-2xs'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  <Award className="h-3.5 w-3.5" />
                  ESPP &amp; RSU ({equityCompLots.espp.length + equityCompLots.rsu.length})
                </button>
              )}
              <button
                type="button"
                onClick={() => setViewTab('activity')}
                className={`flex min-h-9 items-center gap-1.5 rounded-lg px-3 text-xs font-semibold transition ${
                  viewTab === 'activity'
                    ? 'bg-white text-slate-900 shadow-2xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                <ListOrdered className="h-3.5 w-3.5" />
                Activity
              </button>
              <button
                type="button"
                onClick={() => setViewTab('tax')}
                className={`flex min-h-9 items-center gap-1.5 rounded-lg px-3 text-xs font-semibold transition ${
                  viewTab === 'tax'
                    ? 'bg-white text-slate-900 shadow-2xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                <FileText className="h-3.5 w-3.5" />
                Tax Summary
              </button>
            </div>

            {viewTab !== 'equity' && viewTab !== 'tax' && (
              <div className="flex flex-1 flex-wrap items-center justify-end gap-2">
                <div className="relative min-w-52 flex-1 sm:max-w-xs">
                  <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
                  <input
                    type="search"
                    value={search}
                    onChange={(e) => setSearch(e.target.value)}
                    placeholder="Filter ticker, fund, account..."
                    className="min-h-10 w-full rounded-xl border border-slate-200 bg-slate-50 pl-9 pr-3 text-sm focus:border-blue-500 focus:bg-white focus:outline-none"
                  />
                </div>
                {viewTab === 'positions' && (
                  <select
                    aria-label="Sort positions"
                    value={sortBy}
                    onChange={(e) => setSortBy(e.target.value as SortKey)}
                    className="min-h-10 rounded-xl border border-slate-200 bg-white px-3 text-xs font-medium text-slate-700"
                  >
                    <option value="value_desc">Largest value</option>
                    <option value="gain_desc">Highest gain</option>
                    <option value="gain_asc">Biggest loss</option>
                    <option value="symbol_asc">Symbol A–Z</option>
                  </select>
                )}
              </div>
            )}
          </div>

          {(selectedAccountId !== null || selectedAssetClass !== 'all') && (
            <div className="flex flex-wrap items-center gap-2 text-xs">
              <span className="text-slate-500">Active filters:</span>
              {selectedAccountId !== null && (
                <button
                  type="button"
                  onClick={() => setSelectedAccountId(null)}
                  className="inline-flex items-center gap-1 rounded-full bg-blue-50 px-2.5 py-1 font-medium text-blue-700"
                >
                  {accounts.find((a) => a.accountId === selectedAccountId)?.accountName}
                  <X className="h-3 w-3" />
                </button>
              )}
              {selectedAssetClass !== 'all' && (
                <button
                  type="button"
                  onClick={() => setSelectedAssetClass('all')}
                  className="inline-flex items-center gap-1 rounded-full bg-blue-50 px-2.5 py-1 font-medium text-blue-700"
                >
                  {ASSET_LABELS[selectedAssetClass]}
                  <X className="h-3 w-3" />
                </button>
              )}
            </div>
          )}
        </div>

        {/* View 1: Consolidated Positions */}
        {viewTab === 'positions' && (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-sm">
              <thead className="border-b border-slate-200 bg-slate-50/80 text-xs uppercase tracking-wide text-slate-500">
                <tr>
                  <th className="px-4 py-3 font-semibold">Holding</th>
                  <th className="px-3 py-3 font-semibold">Type</th>
                  <th className="px-3 py-3 text-right font-semibold">Qty</th>
                  <th className="px-3 py-3 text-right font-semibold">Price</th>
                  <th className="px-3 py-3 text-right font-semibold">Market Value</th>
                  <th className="px-3 py-3 text-right font-semibold">Weight</th>
                  <th className="px-4 py-3 text-right font-semibold">Unrealized G/L</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {filteredPositions.map((pos) => {
                  const isExpanded = expandedSymbol === pos.symbol;
                  const expandable = pos.accountCount > 1 || pos.accounts[0]?.lotCount > 1;
                  return (
                    <tr
                      key={pos.symbol}
                      onClick={() => expandable && setExpandedSymbol(isExpanded ? null : pos.symbol)}
                      className={`${expandable ? 'cursor-pointer hover:bg-slate-50' : ''}`}
                    >
                      <td className="px-4 py-3">
                        <div className="flex items-start gap-2">
                          <span className="mt-0.5 text-slate-400">
                            {expandable ? (
                              isExpanded ? (
                                <ChevronDown className="h-4 w-4" />
                              ) : (
                                <ChevronRight className="h-4 w-4" />
                              )
                            ) : (
                              <span className="inline-block w-4" />
                            )}
                          </span>
                          <div className="min-w-0">
                            <div className="flex items-center gap-2">
                              <span className="font-bold text-slate-900">{pos.symbol}</span>
                              {pos.accountCount > 1 && (
                                <span className="rounded bg-blue-50 px-1.5 py-0.5 text-[10px] font-semibold text-blue-700">
                                  {pos.accountCount} accts
                                </span>
                              )}
                            </div>
                            <p className="max-w-xs truncate text-xs text-slate-500">
                              {pos.description}
                            </p>
                            {isExpanded && (
                              <div className="mt-2 space-y-1 rounded-lg bg-slate-50 p-2 text-xs">
                                {pos.accounts.map((a) => (
                                  <div
                                    key={a.accountId}
                                    className="flex items-center justify-between gap-4"
                                  >
                                    <span className="text-slate-600">
                                      {a.accountName}
                                      {a.lotCount > 1 ? ` (${a.lotCount} lots)` : ''}
                                    </span>
                                    <span className="tabular-nums font-medium text-slate-900">
                                      {formatQty(a.quantity)} sh · {formatCents(a.marketValueCents)}
                                    </span>
                                  </div>
                                ))}
                              </div>
                            )}
                          </div>
                        </div>
                      </td>
                      <td className="px-3 py-3">
                        <span className="rounded-md bg-slate-100 px-2 py-0.5 text-xs font-medium text-slate-600">
                          {ASSET_LABELS[pos.assetClass]}
                        </span>
                      </td>
                      <td className="tabular-nums px-3 py-3 text-right text-slate-700">
                        {formatQty(pos.quantity)}
                      </td>
                      <td className="tabular-nums px-3 py-3 text-right text-slate-600">
                        <div>{formatPrice(pos.unitPrice)}</div>
                        {pos.priceSource === 'live' && pos.priceUpdatedAt && (
                          <div className="text-[10px] font-medium text-emerald-600">
                            live{' '}
                            {new Intl.DateTimeFormat('en-US', {
                              month: 'short',
                              day: 'numeric',
                            }).format(new Date(pos.priceUpdatedAt))}
                          </div>
                        )}
                      </td>
                      <td className="tabular-nums px-3 py-3 text-right font-semibold text-slate-900">
                        {formatCents(pos.marketValueCents)}
                      </td>
                      <td className="tabular-nums px-3 py-3 text-right text-slate-500">
                        {pos.weightPercent.toFixed(1)}%
                      </td>
                      <td className="tabular-nums px-4 py-3 text-right">
                        {pos.gainLossCents !== null ? (
                          <div
                            className={`font-semibold ${
                              pos.gainLossCents >= 0 ? 'text-emerald-700' : 'text-rose-600'
                            }`}
                          >
                            {formatCents(pos.gainLossCents, { showPlus: true })}
                            {pos.gainLossPercent !== null && (
                              <div className="text-[11px] font-normal">
                                {pos.gainLossPercent >= 0 ? '+' : ''}
                                {pos.gainLossPercent.toFixed(2)}%
                              </div>
                            )}
                          </div>
                        ) : (
                          <span className="text-slate-400">—</span>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}

        {/* View 2: All Individual Account Holdings */}
        {viewTab === 'accounts' && (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-sm">
              <thead className="border-b border-slate-200 bg-slate-50/80 text-xs uppercase tracking-wide text-slate-500">
                <tr>
                  <th className="px-4 py-3 font-semibold">Account</th>
                  <th className="px-3 py-3 font-semibold">Holding</th>
                  <th className="px-3 py-3 text-right font-semibold">Qty</th>
                  <th className="px-3 py-3 text-right font-semibold">Cost Basis</th>
                  <th className="px-3 py-3 text-right font-semibold">Market Value</th>
                  <th className="px-4 py-3 text-right font-semibold">Unrealized G/L</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {filteredAccountHoldings.map((h) => (
                  <tr key={h.id} className="hover:bg-slate-50">
                    <td className="px-4 py-3 text-xs font-medium text-slate-600">
                      {h.accountName}
                    </td>
                    <td className="px-3 py-3">
                      <span className="font-bold text-slate-900">{h.symbol}</span>
                      <p className="max-w-xs truncate text-xs text-slate-500">{h.description}</p>
                    </td>
                    <td className="tabular-nums px-3 py-3 text-right text-slate-700">
                      {formatQty(h.quantity)}
                    </td>
                    <td className="tabular-nums px-3 py-3 text-right text-slate-600">
                      {h.costBasisCents !== null ? formatCents(h.costBasisCents) : '—'}
                    </td>
                    <td className="tabular-nums px-3 py-3 text-right font-semibold text-slate-900">
                      {formatCents(h.marketValueCents)}
                    </td>
                    <td
                      className={`tabular-nums px-4 py-3 text-right font-semibold ${
                        h.gainLossCents === null
                          ? 'text-slate-400'
                          : h.gainLossCents >= 0
                            ? 'text-emerald-700'
                            : 'text-rose-600'
                      }`}
                    >
                      {h.gainLossCents !== null
                        ? formatCents(h.gainLossCents, { showPlus: true })
                        : '—'}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}

        {/* View 3: Equity Compensation (ESPP & RSU) */}
        {viewTab === 'equity' && (
          <div className="divide-y divide-slate-200">
            {equityCompLots.espp.length > 0 && (
              <div className="p-4 space-y-3">
                <div className="flex items-center justify-between">
                  <h3 className="text-sm font-semibold text-slate-900">ESPP Purchase Lots</h3>
                  <span className="tabular-nums text-sm font-bold text-slate-900">
                    {formatCents(
                      equityCompLots.espp.reduce((s, l) => s + l.marketValueCents, 0),
                    )}
                  </span>
                </div>
                <div className="overflow-x-auto rounded-xl border border-slate-200">
                  <table className="w-full text-left text-xs">
                    <thead className="bg-slate-50 text-slate-500">
                      <tr>
                        <th className="px-3 py-2.5 font-semibold">Symbol</th>
                        <th className="px-3 py-2.5 font-semibold">Purchase Date</th>
                        <th className="px-3 py-2.5 text-right font-semibold">Purchased Qty</th>
                        <th className="px-3 py-2.5 text-right font-semibold">Sellable Qty</th>
                        <th className="px-3 py-2.5 text-right font-semibold">Basis</th>
                        <th className="px-3 py-2.5 text-right font-semibold">Est. Gain / Loss</th>
                        <th className="px-3 py-2.5 text-right font-semibold">Est. Market Value</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {equityCompLots.espp.map((lot) => (
                        <tr key={lot.id}>
                          <td className="px-3 py-2.5 font-bold text-slate-900">{lot.symbol}</td>
                          <td className="tabular-nums px-3 py-2.5 text-slate-600">
                            {lot.acquiredDate ? formatIsoDateShort(lot.acquiredDate) : '—'}
                          </td>
                          <td className="tabular-nums px-3 py-2.5 text-right text-slate-600">
                            {lot.grantedQty !== null ? formatQty(lot.grantedQty) : '—'}
                          </td>
                          <td className="tabular-nums px-3 py-2.5 text-right font-semibold text-slate-900">
                            {formatQty(lot.quantity)}
                          </td>
                          <td className="tabular-nums px-3 py-2.5 text-right text-slate-600">
                            {lot.costBasisCents !== null ? formatCents(lot.costBasisCents) : '—'}
                          </td>
                          <td
                            className={`tabular-nums px-3 py-2.5 text-right font-semibold ${
                              (lot.gainLossCents ?? 0) >= 0 ? 'text-emerald-700' : 'text-rose-600'
                            }`}
                          >
                            {lot.gainLossCents !== null
                              ? formatCents(lot.gainLossCents, { showPlus: true })
                              : '—'}
                          </td>
                          <td className="tabular-nums px-3 py-2.5 text-right font-semibold text-slate-900">
                            {formatCents(lot.marketValueCents)}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            )}

            {equityCompLots.rsu.length > 0 && (
              <div className="p-4 space-y-3">
                <div className="flex items-center justify-between">
                  <div>
                    <h3 className="text-sm font-semibold text-slate-900">RSU Grants</h3>
                    <p className="text-xs text-slate-500">
                      Portfolio value includes only sellable shares; unvested shares shown for
                      visibility.
                    </p>
                  </div>
                  <span className="tabular-nums text-sm font-bold text-slate-900">
                    {formatCents(
                      equityCompLots.rsu.reduce((s, l) => s + l.marketValueCents, 0),
                    )}
                  </span>
                </div>
                <div className="overflow-x-auto rounded-xl border border-slate-200">
                  <table className="w-full text-left text-xs">
                    <thead className="bg-slate-50 text-slate-500">
                      <tr>
                        <th className="px-3 py-2.5 font-semibold">Grant #</th>
                        <th className="px-3 py-2.5 font-semibold">Grant Date</th>
                        <th className="px-3 py-2.5 text-right font-semibold">Granted</th>
                        <th className="px-3 py-2.5 text-right font-semibold">Vested</th>
                        <th className="px-3 py-2.5 text-right font-semibold">Remaining Unvested</th>
                        <th className="px-3 py-2.5 text-right font-semibold">Sellable Qty</th>
                        <th className="px-3 py-2.5 text-right font-semibold">Est. Market Value</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {equityCompLots.rsu.map((grant) => (
                        <tr key={grant.id}>
                          <td className="tabular-nums px-3 py-2.5 font-semibold text-slate-900">
                            {grant.symbol} #{grant.grantNumber ?? '—'}
                          </td>
                          <td className="tabular-nums px-3 py-2.5 text-slate-600">
                            {grant.acquiredDate ? formatIsoDateShort(grant.acquiredDate) : '—'}
                          </td>
                          <td className="tabular-nums px-3 py-2.5 text-right text-slate-600">
                            {grant.grantedQty !== null ? formatQty(grant.grantedQty) : '—'}
                          </td>
                          <td className="tabular-nums px-3 py-2.5 text-right text-slate-600">
                            {grant.vestedQty !== null ? formatQty(grant.vestedQty) : '—'}
                          </td>
                          <td className="tabular-nums px-3 py-2.5 text-right text-amber-700">
                            {grant.unvestedQty ? formatQty(grant.unvestedQty) : '0'}
                          </td>
                          <td className="tabular-nums px-3 py-2.5 text-right font-semibold text-slate-900">
                            {formatQty(grant.quantity)}
                          </td>
                          <td className="tabular-nums px-3 py-2.5 text-right font-semibold text-slate-900">
                            {formatCents(grant.marketValueCents)}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            )}
          </div>
        )}

        {/* View 4: Investment Activity Ledger (shared unified transactions table) */}
        {viewTab === 'activity' && (
          <div>
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 bg-slate-50/50 px-4 py-2.5 text-xs text-slate-500">
              <span>
                Showing {activityRows.length} of {activityTotal.toLocaleString()} investment
                transactions
              </span>
              <button
                type="button"
                onClick={() => onViewInvestmentActivity(selectedAccountId)}
                className="font-semibold text-blue-600 hover:text-blue-700"
              >
                Open in Full Transactions Ledger →
              </button>
            </div>
            {activityLoading ? (
              <div className="p-10 text-center text-sm text-slate-400">
                Loading investment activity...
              </div>
            ) : activityRows.length === 0 ? (
              <div className="p-10 text-center text-sm text-slate-400">
                No investment transactions imported yet. Upload brokerage activity CSVs on the
                Import tab.
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead className="border-b border-slate-200 bg-slate-50/80 uppercase tracking-wide text-slate-500">
                    <tr>
                      <th className="px-4 py-2.5 font-semibold">Date</th>
                      <th className="px-3 py-2.5 font-semibold">Account</th>
                      <th className="px-3 py-2.5 font-semibold">Activity</th>
                      <th className="px-3 py-2.5 font-semibold">Symbol / Details</th>
                      <th className="px-3 py-2.5 text-right font-semibold">Qty</th>
                      <th className="px-3 py-2.5 text-right font-semibold">Price</th>
                      <th className="px-4 py-2.5 text-right font-semibold">Amount</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {activityRows.map((tx) => (
                      <tr key={tx.id} className="hover:bg-slate-50">
                        <td className="tabular-nums whitespace-nowrap px-4 py-2.5 text-slate-600">
                          {formatIsoDateShort(tx.date)}
                        </td>
                        <td className="max-w-44 truncate px-3 py-2.5 text-slate-600">
                          {tx.primaryAccountName}
                        </td>
                        <td className="px-3 py-2.5">
                          <span className="inline-flex items-center gap-1 rounded-md bg-slate-100 px-2 py-0.5 font-medium capitalize text-slate-700">
                            {(tx.activityType ?? 'other').replace(/_/g, ' ')}
                          </span>
                        </td>
                        <td className="px-3 py-2.5">
                          <div className="flex items-center gap-1.5">
                            {tx.symbol && (
                              <span className="font-bold text-slate-900">{tx.symbol}</span>
                            )}
                            <span className="max-w-xs truncate text-slate-600">{tx.description}</span>
                            {tx.isTransfer && (
                              <span className="inline-flex shrink-0 items-center gap-0.5 rounded bg-blue-50 px-1.5 py-0.5 text-[10px] font-medium text-blue-700">
                                <ArrowLeftRight className="h-2.5 w-2.5" />
                                {tx.offsetAccountName}
                              </span>
                            )}
                          </div>
                        </td>
                        <td className="tabular-nums px-3 py-2.5 text-right text-slate-700">
                          {tx.quantity !== null ? formatQty(tx.quantity) : '—'}
                        </td>
                        <td className="tabular-nums px-3 py-2.5 text-right text-slate-600">
                          {formatPrice(tx.unitPrice)}
                        </td>
                        <td
                          className={`tabular-nums px-4 py-2.5 text-right font-semibold ${
                            tx.amountCents > 0 ? 'text-emerald-700' : 'text-slate-900'
                          }`}
                        >
                          {formatCents(tx.amountCents, { showPlus: tx.amountCents > 0 })}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        )}

        {/* View 5: Tax Year Summary (1099-DIV, 1099-INT, 1099-B, 401k, Equity Comp) */}
        {viewTab === 'tax' && (
          <div className="p-5 space-y-6">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <h3 className="text-base font-semibold text-slate-900">
                  Tax Season Summary ({taxData?.year ?? ''})
                </h3>
                <p className="text-xs text-slate-500">
                  Compiled from unified banking &amp; brokerage transactions (informational — verify
                  against official 1099/W-2 forms).
                </p>
              </div>
              {taxData && taxData.availableYears.length > 0 && (
                <select
                  aria-label="Tax year"
                  value={taxYear ?? taxData.year}
                  onChange={(e) => setTaxYear(Number(e.target.value))}
                  className="min-h-10 rounded-xl border border-slate-200 bg-white px-3 text-sm font-semibold text-slate-900"
                >
                  {taxData.availableYears.map((yr) => (
                    <option key={yr} value={yr}>
                      Tax Year {yr}
                    </option>
                  ))}
                </select>
              )}
            </div>

            {taxLoading || !taxData ? (
              <div className="py-10 text-center text-sm text-slate-400">
                Compiling tax year summary...
              </div>
            ) : (
              <>
                <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
                  <div className="rounded-xl border border-slate-200 bg-slate-50/70 p-3.5">
                    <p className="text-xs font-semibold uppercase text-slate-500">
                      1099-DIV Dividends
                    </p>
                    <p className="tabular-nums mt-1.5 text-xl font-bold text-slate-900">
                      {formatCents(taxData.taxableDividends.totalCents)}
                    </p>
                    <p className="tabular-nums mt-1 text-xs text-slate-500">
                      Qualified {formatCents(taxData.taxableDividends.qualifiedCents)} · Foreign tax{' '}
                      {formatCents(taxData.taxableDividends.foreignTaxPaidCents)}
                    </p>
                  </div>

                  <div className="rounded-xl border border-slate-200 bg-slate-50/70 p-3.5">
                    <p className="text-xs font-semibold uppercase text-slate-500">
                      1099-INT Interest
                    </p>
                    <p className="tabular-nums mt-1.5 text-xl font-bold text-slate-900">
                      {formatCents(taxData.taxableInterest.totalCents)}
                    </p>
                    <p className="tabular-nums mt-1 text-xs text-slate-500">
                      Bank {formatCents(taxData.taxableInterest.bankingCents)} · Brokerage{' '}
                      {formatCents(taxData.taxableInterest.brokerageCents)}
                    </p>
                  </div>

                  <div className="rounded-xl border border-slate-200 bg-slate-50/70 p-3.5">
                    <p className="text-xs font-semibold uppercase text-slate-500">
                      1099-B Sales Proceeds
                    </p>
                    <p className="tabular-nums mt-1.5 text-xl font-bold text-slate-900">
                      {formatCents(taxData.taxableSales.totalProceedsCents)}
                    </p>
                    <p className="tabular-nums mt-1 text-xs text-slate-500">
                      {taxData.taxableSales.count} taxable sales · Fees{' '}
                      {formatCents(taxData.taxableSales.totalFeesCents)}
                    </p>
                  </div>

                  <div className="rounded-xl border border-slate-200 bg-slate-50/70 p-3.5">
                    <p className="text-xs font-semibold uppercase text-slate-500">
                      401(k) Contributions
                    </p>
                    <p className="tabular-nums mt-1.5 text-xl font-bold text-emerald-700">
                      {formatCents(taxData.retirement401k.employeeDeferralCents)}
                    </p>
                    <p className="tabular-nums mt-1 text-xs text-slate-500">
                      Employer match {formatCents(taxData.retirement401k.employerMatchCents)}
                    </p>
                  </div>
                </div>

                {/* Dividends & Interest Breakdown */}
                <div className="grid grid-cols-1 gap-5 lg:grid-cols-2">
                  <div className="rounded-xl border border-slate-200 overflow-hidden">
                    <div className="border-b border-slate-200 bg-slate-50 px-4 py-2.5 text-xs font-semibold text-slate-700">
                      Taxable Dividends &amp; Foreign Tax by Ticker
                    </div>
                    {taxData.taxableDividends.byHolding.length === 0 ? (
                      <p className="p-4 text-xs text-slate-400">No taxable dividends in {taxData.year}.</p>
                    ) : (
                      <table className="w-full text-left text-xs">
                        <thead className="border-b border-slate-100 text-slate-500">
                          <tr>
                            <th className="px-3 py-2 font-semibold">Symbol</th>
                            <th className="px-3 py-2 text-right font-semibold">Qualified</th>
                            <th className="px-3 py-2 text-right font-semibold">Ordinary</th>
                            <th className="px-3 py-2 text-right font-semibold">Foreign Tax</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-100">
                          {taxData.taxableDividends.byHolding.map((d) => (
                            <tr key={`${d.accountName}-${d.symbol}`}>
                              <td className="px-3 py-2 font-bold text-slate-900">{d.symbol}</td>
                              <td className="tabular-nums px-3 py-2 text-right text-slate-700">
                                {formatCents(d.qualifiedCents)}
                              </td>
                              <td className="tabular-nums px-3 py-2 text-right text-slate-700">
                                {formatCents(d.ordinaryCents)}
                              </td>
                              <td className="tabular-nums px-3 py-2 text-right text-amber-700">
                                {d.foreignTaxCents > 0 ? formatCents(d.foreignTaxCents) : '—'}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    )}
                  </div>

                  <div className="space-y-4">
                    <div className="rounded-xl border border-slate-200 overflow-hidden">
                      <div className="border-b border-slate-200 bg-slate-50 px-4 py-2.5 text-xs font-semibold text-slate-700">
                        Interest Income by Account (1099-INT)
                      </div>
                      {taxData.taxableInterest.byAccount.length === 0 ? (
                        <p className="p-4 text-xs text-slate-400">No interest recorded in {taxData.year}.</p>
                      ) : (
                        <div className="divide-y divide-slate-100">
                          {taxData.taxableInterest.byAccount.map((acc) => (
                            <div
                              key={acc.accountName}
                              className="flex items-center justify-between px-4 py-2.5 text-xs"
                            >
                              <span className="font-medium text-slate-800">{acc.accountName}</span>
                              <span className="tabular-nums font-semibold text-slate-900">
                                {formatCents(acc.amountCents)}
                              </span>
                            </div>
                          ))}
                        </div>
                      )}
                    </div>

                    {taxData.equityComp.taxWithholdingCents > 0 && (
                      <div className="rounded-xl border border-amber-200 bg-amber-50/70 p-4 text-xs text-amber-950">
                        <p className="font-semibold">Stock Plan Tax Withholding</p>
                        <p className="tabular-nums mt-1">
                          Total company tax withholding (SP Company Due):{' '}
                          <strong>{formatCents(taxData.equityComp.taxWithholdingCents)}</strong> ·
                          Stock plan sales ({taxData.equityComp.salesCount}):{' '}
                          <strong>{formatCents(taxData.equityComp.salesProceedsCents)}</strong>
                        </p>
                      </div>
                    )}
                  </div>
                </div>

                {/* Taxable Sales Log (1099-B) */}
                {taxData.taxableSales.items.length > 0 && (
                  <div className="rounded-xl border border-slate-200 overflow-hidden">
                    <div className="border-b border-slate-200 bg-slate-50 px-4 py-2.5 text-xs font-semibold text-slate-700">
                      Taxable Security Sales Log (1099-B Activity — {taxData.taxableSales.count}{' '}
                      trades)
                    </div>
                    <div className="overflow-x-auto">
                      <table className="w-full text-left text-xs">
                        <thead className="border-b border-slate-100 text-slate-500">
                          <tr>
                            <th className="px-3 py-2 font-semibold">Trade Date</th>
                            <th className="px-3 py-2 font-semibold">Account</th>
                            <th className="px-3 py-2 font-semibold">Symbol</th>
                            <th className="px-3 py-2 text-right font-semibold">Qty Sold</th>
                            <th className="px-3 py-2 text-right font-semibold">Price</th>
                            <th className="px-3 py-2 text-right font-semibold">Fees</th>
                            <th className="px-3 py-2 text-right font-semibold">Proceeds</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-100">
                          {taxData.taxableSales.items.map((s) => (
                            <tr key={s.id}>
                              <td className="tabular-nums px-3 py-2 text-slate-600">{s.date}</td>
                              <td className="px-3 py-2 text-slate-600">{s.accountName}</td>
                              <td className="px-3 py-2 font-bold text-slate-900">{s.symbol}</td>
                              <td className="tabular-nums px-3 py-2 text-right text-slate-700">
                                {formatQty(s.quantity)}
                              </td>
                              <td className="tabular-nums px-3 py-2 text-right text-slate-600">
                                {formatPrice(s.unitPrice)}
                              </td>
                              <td className="tabular-nums px-3 py-2 text-right text-slate-500">
                                {s.feesCents > 0 ? formatCents(s.feesCents) : '—'}
                              </td>
                              <td className="tabular-nums px-3 py-2 text-right font-semibold text-slate-900">
                                {formatCents(s.proceedsCents)}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  </div>
                )}
              </>
            )}
          </div>
        )}
      </section>
    </div>
  );
}
