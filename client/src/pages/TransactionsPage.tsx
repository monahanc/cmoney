import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowLeftRight,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Filter,
  GitFork,
  Plus,
  Search,
  Sparkles,
  Trash2,
  X,
} from 'lucide-react';
import { formatCents, formatIsoDateShort } from '@shared/format';
import type { JournalEntryDto, LedgerAccountDto, TagDto } from '@shared/types';
import { api, type TransactionQueryParams } from '../lib/api';
import { buildUrl, navigate } from '../lib/router';
import { AddTransactionModal } from '../components/AddTransactionModal';
import { AiCategorizeModal } from '../components/AiCategorizeModal';
import { LedgerAccountSelect } from '../components/LedgerAccountSelect';
import { TransactionDrawer } from '../components/TransactionDrawer';

interface TransactionsPageProps {
  search: string;
  accounts: LedgerAccountDto[];
  tags: TagDto[];
  onCreateRuleFromEntry: (entry: JournalEntryDto) => void;
  onDataChanged: () => void;
}

const VALID_STATUSES = new Set<NonNullable<TransactionQueryParams['status']>>([
  'all',
  'unreviewed',
  'reviewed',
  'imbalanced',
  'uncategorized',
  'splits',
  'spending',
  'income',
  'transfers',
]);

const VALID_SORTS = new Set<NonNullable<TransactionQueryParams['sort']>>([
  'date_desc',
  'date_asc',
  'amount_asc',
  'amount_desc',
  'payee_asc',
]);

const VALID_SCOPES = new Set<NonNullable<TransactionQueryParams['scope']>>([
  'banking',
  'investments',
  'all',
]);

function parseTxSearch(search: string) {
  const sp = new URLSearchParams(search);
  const rawStatus = sp.get('status') as NonNullable<TransactionQueryParams['status']> | null;
  const rawScope = sp.get('scope') as NonNullable<TransactionQueryParams['scope']> | null;
  const rawSort = sp.get('sort') as NonNullable<TransactionQueryParams['sort']> | null;
  const rawOffset = Number(sp.get('offset') ?? '0');
  const rawTx = Number(sp.get('tx') ?? '');
  const accountId = sp.get('accountId') ?? '';
  const offsetAccountId = sp.get('offsetAccountId') ?? sp.get('categoryId') ?? '';
  const defaultScope: NonNullable<TransactionQueryParams['scope']> =
    accountId || offsetAccountId ? 'all' : 'banking';
  return {
    q: sp.get('q') ?? '',
    accountId,
    offsetAccountId,
    tagId: sp.get('tagId') ?? '',
    status: rawStatus && VALID_STATUSES.has(rawStatus) ? rawStatus : 'all',
    scope: rawScope && VALID_SCOPES.has(rawScope) ? rawScope : defaultScope,
    startDate: sp.get('startDate') ?? '',
    endDate: sp.get('endDate') ?? '',
    sort: rawSort && VALID_SORTS.has(rawSort) ? rawSort : 'date_desc',
    offset: Number.isFinite(rawOffset) && rawOffset > 0 ? Math.floor(rawOffset) : 0,
    txId: Number.isInteger(rawTx) && rawTx > 0 ? rawTx : null,
  };
}

const STATUS_PILLS: Array<{
  id: NonNullable<TransactionQueryParams['status']>;
  label: string;
}> = [
  { id: 'all', label: 'All' },
  { id: 'unreviewed', label: 'Unreviewed' },
  { id: 'imbalanced', label: 'Imbalanced' },
  { id: 'splits', label: 'Splits' },
  { id: 'spending', label: 'Expenses' },
  { id: 'income', label: 'Income' },
  { id: 'transfers', label: 'Transfers' },
];

const PAGE_SIZE = 75;

function getColumnLabels(focusAccount: LedgerAccountDto | null): { debit: string; credit: string } {
  if (!focusAccount) return { debit: 'Debit (+)', credit: 'Credit (−)' };
  if (focusAccount.accountClass === 'liability') return { debit: 'Payment (Dr)', credit: 'Charge (Cr)' };
  if (focusAccount.accountClass === 'asset') return { debit: 'Deposit (Dr)', credit: 'Withdrawal (Cr)' };
  if (focusAccount.accountClass === 'expense') return { debit: 'Expense (Dr)', credit: 'Rebate (Cr)' };
  if (focusAccount.accountClass === 'income') return { debit: 'Charge (Dr)', credit: 'Income (Cr)' };
  return { debit: 'Debit (Dr)', credit: 'Credit (Cr)' };
}

export function TransactionsPage({
  search,
  accounts,
  tags,
  onCreateRuleFromEntry,
  onDataChanged,
}: TransactionsPageProps) {
  const initial = parseTxSearch(search);

  const [q, setQ] = useState(initial.q);
  const [accountId, setAccountId] = useState(initial.accountId);
  const [offsetAccountId, setOffsetAccountId] = useState(initial.offsetAccountId);
  const [tagId, setTagId] = useState(initial.tagId);
  const [status, setStatus] = useState<NonNullable<TransactionQueryParams['status']>>(
    initial.status,
  );
  const [scope, setScope] = useState<NonNullable<TransactionQueryParams['scope']>>(initial.scope);
  const [startDate, setStartDate] = useState(initial.startDate);
  const [endDate, setEndDate] = useState(initial.endDate);
  const [sort, setSort] = useState<NonNullable<TransactionQueryParams['sort']>>(initial.sort);
  const [offset, setOffset] = useState(initial.offset);

  const [entries, setEntries] = useState<JournalEntryDto[]>([]);
  const [total, setTotal] = useState(0);
  const [sumCents, setSumCents] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [showFilters, setShowFilters] = useState(
    Boolean(initial.accountId || initial.offsetAccountId || initial.tagId || initial.startDate || initial.endDate),
  );
  const [selectedIds, setSelectedIds] = useState<Set<number>>(new Set());
  const [expandedSplitIds, setExpandedSplitIds] = useState<Set<number>>(new Set());
  const [bulkOffsetAccountId, setBulkOffsetAccountId] = useState<number | null>(null);
  const [bulkTagId, setBulkTagId] = useState<string>('');
  const [bulkBusy, setBulkBusy] = useState(false);

  const [editingEntry, setEditingEntry] = useState<JournalEntryDto | null>(null);
  const [urlTxId, setUrlTxId] = useState<number | null>(initial.txId);
  const [addOpen, setAddOpen] = useState(false);
  const [aiModalOpen, setAiModalOpen] = useState(false);
  const [aiStatus, setAiStatus] = useState<{ configured: boolean; uncategorizedCount: number }>({
    configured: false,
    uncategorizedCount: 0,
  });

  const lastUrlRef = useRef(buildUrl('transactions') + search);

  const focusAccount = useMemo(
    () => (accountId ? (accounts.find((a) => String(a.id) === accountId) ?? null) : null),
    [accounts, accountId],
  );
  const colLabels = getColumnLabels(focusAccount);

  const loadAiStatus = useCallback(() => {
    api
      .getAiCategorizeStatus()
      .then((res) =>
        setAiStatus({ configured: res.configured, uncategorizedCount: res.uncategorizedCount }),
      )
      .catch(() => {});
  }, []);

  useEffect(() => {
    loadAiStatus();
  }, [loadAiStatus]);

  useEffect(() => {
    const currentUrl = buildUrl('transactions') + search;
    if (currentUrl === lastUrlRef.current) return;
    lastUrlRef.current = currentUrl;
    const parsed = parseTxSearch(search);
    setQ(parsed.q);
    setAccountId(parsed.accountId);
    setOffsetAccountId(parsed.offsetAccountId);
    setTagId(parsed.tagId);
    setStatus(parsed.status);
    setScope(parsed.scope);
    setStartDate(parsed.startDate);
    setEndDate(parsed.endDate);
    setSort(parsed.sort);
    setOffset(parsed.offset);
    setUrlTxId(parsed.txId);
    if (!parsed.txId) setEditingEntry(null);
  }, [search]);

  useEffect(() => {
    const defaultScope = accountId || offsetAccountId ? 'all' : 'banking';
    const nextUrl = buildUrl('transactions', {
      q: q || undefined,
      accountId: accountId || undefined,
      offsetAccountId: offsetAccountId || undefined,
      tagId: tagId || undefined,
      status: status !== 'all' ? status : undefined,
      scope: scope !== defaultScope ? scope : undefined,
      startDate: startDate || undefined,
      endDate: endDate || undefined,
      sort: sort !== 'date_desc' ? sort : undefined,
      offset: offset > 0 ? offset : undefined,
      tx: urlTxId ?? undefined,
    });
    if (nextUrl !== lastUrlRef.current) {
      lastUrlRef.current = nextUrl;
      navigate(nextUrl, { replace: true });
    }
  }, [q, accountId, offsetAccountId, tagId, status, scope, startDate, endDate, sort, offset, urlTxId]);

  const loadEntries = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await api.listTransactions({
        q: q || undefined,
        accountId: accountId || undefined,
        offsetAccountId: offsetAccountId || undefined,
        tagId: tagId || undefined,
        status,
        scope,
        startDate: startDate || undefined,
        endDate: endDate || undefined,
        sort,
        limit: PAGE_SIZE,
        offset,
      });
      setEntries(res.entries);
      setTotal(res.total);
      setSumCents(res.sumCents);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load ledger entries');
    } finally {
      setLoading(false);
    }
  }, [q, accountId, offsetAccountId, tagId, status, scope, startDate, endDate, sort, offset]);

  useEffect(() => {
    const timer = setTimeout(() => {
      loadEntries();
    }, 120);
    return () => clearTimeout(timer);
  }, [loadEntries]);

  useEffect(() => {
    if (!urlTxId) return;
    const found = entries.find((e) => e.id === urlTxId);
    if (found) {
      setEditingEntry(found);
      return;
    }
    api
      .getTransaction(urlTxId)
      .then((res) => setEditingEntry(res))
      .catch(() => setUrlTxId(null));
  }, [urlTxId, entries]);

  const openDrawer = (entry: JournalEntryDto) => {
    setEditingEntry(entry);
    setUrlTxId(entry.id);
    const nextUrl = buildUrl('transactions', {
      q: q || undefined,
      accountId: accountId || undefined,
      offsetAccountId: offsetAccountId || undefined,
      tagId: tagId || undefined,
      status: status !== 'all' ? status : undefined,
      scope: scope !== (accountId || offsetAccountId ? 'all' : 'banking') ? scope : undefined,
      startDate: startDate || undefined,
      endDate: endDate || undefined,
      sort: sort !== 'date_desc' ? sort : undefined,
      offset: offset > 0 ? offset : undefined,
      tx: entry.id,
    });
    lastUrlRef.current = nextUrl;
    navigate(nextUrl, { state: { drawer: true } });
  };

  const closeDrawer = () => {
    setEditingEntry(null);
    setUrlTxId(null);
    if (window.history.state && (window.history.state as { drawer?: boolean }).drawer) {
      window.history.back();
    }
  };

  const toggleSelect = (id: number) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const toggleSelectAll = () => {
    if (selectedIds.size === entries.length) {
      setSelectedIds(new Set());
    } else {
      setSelectedIds(new Set(entries.map((e) => e.id)));
    }
  };

  const toggleExpandSplit = (id: number, ev: React.MouseEvent) => {
    ev.stopPropagation();
    setExpandedSplitIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const handleBulkAction = async (
    action: 'mark_reviewed' | 'mark_unreviewed' | 'set_offset_account' | 'add_tag' | 'delete',
  ) => {
    const ids = Array.from(selectedIds);
    if (ids.length === 0) return;
    if (action === 'delete' && !confirm(`Delete ${ids.length} selected journal entries?`)) return;
    if (action === 'set_offset_account' && !bulkOffsetAccountId) return;
    if (action === 'add_tag' && !bulkTagId) return;

    setBulkBusy(true);
    try {
      await api.bulkUpdateTransactions({
        ids,
        action,
        offsetAccountId: action === 'set_offset_account' ? (bulkOffsetAccountId ?? undefined) : undefined,
        tagId: action === 'add_tag' ? Number(bulkTagId) : undefined,
      });
      setSelectedIds(new Set());
      setBulkOffsetAccountId(null);
      setBulkTagId('');
      await loadEntries();
      loadAiStatus();
      onDataChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Bulk action failed');
    } finally {
      setBulkBusy(false);
    }
  };

  const hasActiveFilters = Boolean(
    q || accountId || offsetAccountId || tagId || startDate || endDate || status !== 'all',
  );

  const resetAllFilters = () => {
    setQ('');
    setAccountId('');
    setOffsetAccountId('');
    setTagId('');
    setStartDate('');
    setEndDate('');
    setStatus('all');
    setScope('banking');
    setOffset(0);
  };

  const pageStart = total === 0 ? 0 : offset + 1;
  const pageEnd = Math.min(offset + entries.length, total);

  return (
    <div className="space-y-5">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-slate-900">
            {focusAccount ? focusAccount.fullName : 'Ledger Register'}
          </h1>
          <p className="text-sm text-slate-500 mt-0.5 tabular-nums">
            {total.toLocaleString()} {total === 1 ? 'entry' : 'entries'} · Net{' '}
            <span className={sumCents >= 0 ? 'text-emerald-700 font-medium' : 'text-slate-700 font-medium'}>
              {formatCents(sumCents, { showPlus: sumCents > 0 })}
            </span>
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {/* Scope Switch */}
          <div className="inline-flex rounded-xl border border-slate-200 bg-white p-1">
            {(['banking', 'investments', 'all'] as const).map((s) => (
              <button
                key={s}
                type="button"
                onClick={() => {
                  setScope(s);
                  setOffset(0);
                }}
                className={`px-3 py-1.5 rounded-lg text-xs font-semibold capitalize min-h-[36px] transition-colors ${
                  scope === s ? 'bg-slate-900 text-white' : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                {s}
              </button>
            ))}
          </div>

          {aiStatus.configured && (
            <button
              type="button"
              onClick={() => setAiModalOpen(true)}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl border border-violet-200 bg-violet-50 text-violet-700 hover:bg-violet-100 text-xs font-semibold min-h-[44px]"
            >
              <Sparkles className="w-4 h-4" />
              AI Categorize
              {aiStatus.uncategorizedCount > 0 && (
                <span className="ml-0.5 px-1.5 py-0.5 rounded-full bg-violet-600 text-white text-[10px] tabular-nums">
                  {aiStatus.uncategorizedCount}
                </span>
              )}
            </button>
          )}

          <button
            type="button"
            onClick={() => setAddOpen(true)}
            className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-blue-600 text-white hover:bg-blue-700 text-sm font-semibold min-h-[44px] shadow-2xs"
          >
            <Plus className="w-4 h-4" />
            New Entry
          </button>
        </div>
      </div>

      {/* Search & Filters Card */}
      <div className="bg-white rounded-2xl border border-slate-200 p-4 shadow-2xs space-y-3">
        <div className="flex flex-col sm:flex-row gap-2.5">
          <div className="relative flex-1">
            <Search className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={q}
              onChange={(e) => {
                setQ(e.target.value);
                setOffset(0);
              }}
              placeholder="Search description, account, memo, or symbol…"
              className="w-full pl-10 pr-9 py-2.5 rounded-xl border border-slate-300 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500 min-h-[44px]"
            />
            {q && (
              <button
                type="button"
                onClick={() => {
                  setQ('');
                  setOffset(0);
                }}
                className="absolute right-2 top-1/2 -translate-y-1/2 p-1.5 text-slate-400 hover:text-slate-600"
                aria-label="Clear search"
              >
                <X className="w-4 h-4" />
              </button>
            )}
          </div>

          <div className="flex gap-2">
            <button
              type="button"
              onClick={() => setShowFilters((v) => !v)}
              className={`inline-flex items-center gap-2 px-3.5 py-2.5 rounded-xl border text-sm font-medium min-h-[44px] ${
                showFilters
                  ? 'bg-slate-900 text-white border-slate-900'
                  : 'bg-white text-slate-700 border-slate-300 hover:bg-slate-50'
              }`}
            >
              <Filter className="w-4 h-4" />
              Filters
            </button>

            <select
              value={sort}
              onChange={(e) => {
                setSort(e.target.value as NonNullable<TransactionQueryParams['sort']>);
                setOffset(0);
              }}
              aria-label="Sort entries"
              className="px-3 py-2.5 rounded-xl border border-slate-300 bg-white text-sm text-slate-700 min-h-[44px]"
            >
              <option value="date_desc">Newest first</option>
              <option value="date_asc">Oldest first</option>
              <option value="amount_asc">Largest credit</option>
              <option value="amount_desc">Largest debit</option>
              <option value="payee_asc">Description A–Z</option>
            </select>
          </div>
        </div>

        {/* Status Quick Pills */}
        <div className="flex items-center gap-1.5 overflow-x-auto pb-0.5 no-scrollbar">
          {STATUS_PILLS.map((pill) => (
            <button
              key={pill.id}
              type="button"
              onClick={() => {
                setStatus(pill.id);
                setOffset(0);
              }}
              className={`px-3.5 py-2 rounded-full text-xs font-semibold whitespace-nowrap transition-colors min-h-[40px] ${
                status === pill.id
                  ? 'bg-blue-600 text-white'
                  : 'bg-slate-100 text-slate-600 hover:bg-slate-200'
              }`}
            >
              {pill.label}
            </button>
          ))}
          {hasActiveFilters && (
            <button
              type="button"
              onClick={resetAllFilters}
              className="px-3.5 py-2 rounded-full text-xs font-medium text-rose-600 hover:bg-rose-50 whitespace-nowrap min-h-[40px]"
            >
              Reset all
            </button>
          )}
        </div>

        {/* Expanded Filters */}
        {showFilters && (
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-2.5 pt-2 border-t border-slate-100">
            <LedgerAccountSelect
              accounts={accounts}
              value={accountId}
              onChange={(id) => {
                setAccountId(id ? String(id) : '');
                if (id) setScope('all');
                setOffset(0);
              }}
              placeholder="Register account (All)"
              ariaLabel="Filter by register account"
              className="px-3 py-2 rounded-xl border border-slate-300 bg-white text-sm min-h-[42px]"
            />

            <LedgerAccountSelect
              accounts={accounts}
              value={offsetAccountId}
              onChange={(id) => {
                setOffsetAccountId(id ? String(id) : '');
                if (id) setScope('all');
                setOffset(0);
              }}
              placeholder="Offset / Category (All)"
              ariaLabel="Filter by offset account"
              className="px-3 py-2 rounded-xl border border-slate-300 bg-white text-sm min-h-[42px]"
            />

            <select
              value={tagId}
              onChange={(e) => {
                setTagId(e.target.value);
                setOffset(0);
              }}
              className="px-3 py-2 rounded-xl border border-slate-300 bg-white text-sm min-h-[42px]"
            >
              <option value="">All tags</option>
              {tags.map((t) => (
                <option key={t.id} value={t.id}>
                  #{t.name}
                </option>
              ))}
            </select>

            <input
              type="date"
              value={startDate}
              onChange={(e) => {
                setStartDate(e.target.value);
                setOffset(0);
              }}
              aria-label="Start date"
              className="px-3 py-2 rounded-xl border border-slate-300 bg-white text-sm min-h-[42px]"
            />

            <input
              type="date"
              value={endDate}
              onChange={(e) => {
                setEndDate(e.target.value);
                setOffset(0);
              }}
              aria-label="End date"
              className="px-3 py-2 rounded-xl border border-slate-300 bg-white text-sm min-h-[42px]"
            />
          </div>
        )}
      </div>

      {/* Sticky Bulk Action Bar */}
      {selectedIds.size > 0 && (
        <div className="sticky top-16 lg:top-4 z-20 bg-slate-900/95 backdrop-blur-md text-white rounded-2xl p-3.5 shadow-lg flex flex-wrap items-center gap-2.5">
          <span className="text-sm font-semibold px-2 tabular-nums">
            {selectedIds.size} selected
          </span>

          <button
            type="button"
            disabled={bulkBusy}
            onClick={() => handleBulkAction('mark_reviewed')}
            className="px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-xs font-semibold min-h-[38px]"
          >
            Mark Reviewed
          </button>

          <div className="flex items-center gap-1.5">
            <LedgerAccountSelect
              accounts={accounts}
              value={bulkOffsetAccountId ?? ''}
              onChange={setBulkOffsetAccountId}
              placeholder="Assign offset account…"
              excludeSystem
              className="px-2.5 py-1.5 rounded-lg bg-slate-800 border border-slate-700 text-xs text-white min-h-[38px] max-w-[210px]"
            />
            <button
              type="button"
              disabled={bulkBusy || !bulkOffsetAccountId}
              onClick={() => handleBulkAction('set_offset_account')}
              className="px-3 py-1.5 rounded-lg bg-blue-600 hover:bg-blue-500 disabled:opacity-40 text-xs font-semibold min-h-[38px]"
            >
              Apply
            </button>
          </div>

          {tags.length > 0 && (
            <div className="flex items-center gap-1.5">
              <select
                value={bulkTagId}
                onChange={(e) => setBulkTagId(e.target.value)}
                className="px-2.5 py-1.5 rounded-lg bg-slate-800 border border-slate-700 text-xs text-white min-h-[38px]"
              >
                <option value="">Add tag…</option>
                {tags.map((t) => (
                  <option key={t.id} value={t.id}>
                    #{t.name}
                  </option>
                ))}
              </select>
              <button
                type="button"
                disabled={bulkBusy || !bulkTagId}
                onClick={() => handleBulkAction('add_tag')}
                className="px-3 py-1.5 rounded-lg bg-slate-700 hover:bg-slate-600 disabled:opacity-40 text-xs font-semibold min-h-[38px]"
              >
                Tag
              </button>
            </div>
          )}

          <button
            type="button"
            disabled={bulkBusy}
            onClick={() => handleBulkAction('delete')}
            className="ml-auto px-3 py-1.5 rounded-lg bg-rose-600/90 hover:bg-rose-500 text-xs font-semibold inline-flex items-center gap-1 min-h-[38px]"
          >
            <Trash2 className="w-3.5 h-3.5" />
            Delete
          </button>
        </div>
      )}

      {error && (
        <div className="p-4 rounded-2xl bg-rose-50 border border-rose-200 text-sm text-rose-700">
          {error}
        </div>
      )}

      {/* GnuCash-Style Register Table */}
      <div className="bg-white rounded-2xl border border-slate-200 shadow-2xs overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="border-b border-slate-200 bg-slate-50/90 text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                <th className="py-3 pl-4 pr-2 w-10">
                  <input
                    type="checkbox"
                    checked={entries.length > 0 && selectedIds.size === entries.length}
                    onChange={toggleSelectAll}
                    aria-label="Select all entries"
                    className="w-4 h-4 rounded border-slate-300"
                  />
                </th>
                <th className="py-3 px-2.5 whitespace-nowrap">Date</th>
                <th className="py-3 px-2.5">Description</th>
                {!focusAccount && <th className="py-3 px-2.5 hidden md:table-cell">Account</th>}
                <th className="py-3 px-2.5">Transfer / Offset</th>
                <th className="py-3 px-2.5 text-right whitespace-nowrap">{colLabels.debit}</th>
                <th className="py-3 px-2.5 text-right whitespace-nowrap">{colLabels.credit}</th>
                {focusAccount && (
                  <th className="py-3 pr-4 pl-2.5 text-right whitespace-nowrap">Balance</th>
                )}
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 text-sm">
              {loading && entries.length === 0 ? (
                <tr>
                  <td colSpan={focusAccount ? 7 : 7} className="py-12 text-center text-slate-400">
                    Loading ledger…
                  </td>
                </tr>
              ) : entries.length === 0 ? (
                <tr>
                  <td colSpan={focusAccount ? 7 : 7} className="py-12 text-center text-slate-400">
                    No journal entries match the current filters.
                  </td>
                </tr>
              ) : (
                entries.map((entry) => {
                  const isExpanded = expandedSplitIds.has(entry.id);
                  return (
                    <tr
                      key={entry.id}
                      onClick={() => openDrawer(entry)}
                      className="hover:bg-blue-50/40 cursor-pointer transition-colors group"
                    >
                      <td
                        className="py-3 pl-4 pr-2 align-top"
                        onClick={(e) => e.stopPropagation()}
                      >
                        <input
                          type="checkbox"
                          checked={selectedIds.has(entry.id)}
                          onChange={() => toggleSelect(entry.id)}
                          aria-label={`Select ${entry.description}`}
                          className="w-4 h-4 rounded border-slate-300 mt-0.5"
                        />
                      </td>
                      <td className="py-3 px-2.5 whitespace-nowrap text-slate-500 tabular-nums align-top text-xs sm:text-sm">
                        {formatIsoDateShort(entry.date)}
                      </td>
                      <td className="py-3 px-2.5 align-top min-w-[160px]">
                        <div className="flex items-center gap-1.5">
                          {entry.isReviewed ? (
                            <CheckCircle2 className="w-3.5 h-3.5 text-emerald-500 shrink-0" />
                          ) : (
                            <span
                              className="w-2 h-2 rounded-full bg-amber-400 shrink-0"
                              title="Unreviewed"
                            />
                          )}
                          <span className="font-medium text-slate-900 truncate max-w-[260px]">
                            {entry.description}
                          </span>
                          {entry.isTransfer && (
                            <ArrowLeftRight
                              className="w-3.5 h-3.5 text-slate-400 shrink-0"
                              aria-label="Account transfer"
                            />
                          )}
                        </div>
                        {!focusAccount && (
                          <div className="md:hidden text-xs text-slate-500 mt-0.5">
                            {entry.primaryAccountName}
                          </div>
                        )}
                        {entry.tags.length > 0 && (
                          <div className="flex flex-wrap gap-1 mt-1">
                            {entry.tags.map((t) => (
                              <span
                                key={t.id}
                                className="px-1.5 py-0.5 rounded bg-slate-100 text-slate-600 text-[10px] font-medium"
                              >
                                #{t.name}
                              </span>
                            ))}
                          </div>
                        )}

                        {/* Expanded inline splits preview */}
                        {isExpanded && (
                          <div
                            onClick={(e) => e.stopPropagation()}
                            className="mt-2 rounded-xl bg-slate-50 border border-slate-200 p-2 space-y-1 text-xs"
                          >
                            {entry.splits.map((sp) => (
                              <div
                                key={sp.id}
                                className="flex items-center justify-between gap-3 py-0.5"
                              >
                                <span className="truncate text-slate-700 font-medium">
                                  {sp.accountFullName}
                                  {sp.memo ? (
                                    <span className="text-slate-400 font-normal"> · {sp.memo}</span>
                                  ) : null}
                                </span>
                                <span className="tabular-nums font-mono text-[11px] shrink-0 text-slate-600">
                                  {sp.amountCents > 0
                                    ? `Dr ${formatCents(sp.amountCents)}`
                                    : `Cr ${formatCents(Math.abs(sp.amountCents))}`}
                                </span>
                              </div>
                            ))}
                          </div>
                        )}
                      </td>

                      {!focusAccount && (
                        <td className="py-3 px-2.5 hidden md:table-cell text-xs text-slate-600 align-top whitespace-nowrap">
                          {entry.primaryAccountName}
                        </td>
                      )}

                      <td className="py-3 px-2.5 align-top">
                        {entry.isSplit ? (
                          <button
                            type="button"
                            onClick={(e) => toggleExpandSplit(entry.id, e)}
                            className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-indigo-50 text-indigo-700 hover:bg-indigo-100 text-xs font-semibold"
                          >
                            <GitFork className="w-3 h-3" />
                            Split ({entry.splits.length})
                            <ChevronDown
                              className={`w-3 h-3 transition-transform ${isExpanded ? 'rotate-180' : ''}`}
                            />
                          </button>
                        ) : (
                          <span
                            className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs font-medium max-w-[200px] truncate ${
                              entry.isImbalanced
                                ? 'bg-amber-50 text-amber-800 border border-amber-200'
                                : entry.isTransfer
                                  ? 'bg-slate-100 text-slate-700'
                                  : 'bg-slate-100/80 text-slate-700'
                            }`}
                          >
                            <span
                              className="w-2 h-2 rounded-full shrink-0"
                              style={{ backgroundColor: entry.offsetAccountColor ?? '#94a3b8' }}
                            />
                            <span className="truncate">{entry.offsetAccountName}</span>
                          </span>
                        )}
                      </td>

                      <td className="py-3 px-2.5 text-right tabular-nums font-medium align-top whitespace-nowrap text-emerald-700">
                        {entry.debitCents > 0 ? formatCents(entry.debitCents) : ''}
                      </td>
                      <td className="py-3 px-2.5 text-right tabular-nums font-medium align-top whitespace-nowrap text-slate-900">
                        {entry.creditCents > 0 ? formatCents(entry.creditCents) : ''}
                      </td>

                      {focusAccount && (
                        <td
                          className={`py-3 pr-4 pl-2.5 text-right tabular-nums text-xs font-semibold align-top whitespace-nowrap ${
                            (entry.runningBalanceCents ?? 0) < 0
                              ? 'text-rose-700'
                              : 'text-slate-700'
                          }`}
                        >
                          {entry.runningBalanceCents !== null && entry.runningBalanceCents !== undefined
                            ? formatCents(entry.runningBalanceCents)
                            : '—'}
                        </td>
                      )}
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>

        {/* Pagination Footer */}
        <div className="px-4 py-3 border-t border-slate-200 bg-slate-50/60 flex items-center justify-between text-xs text-slate-600">
          <span className="tabular-nums">
            Showing {pageStart}–{pageEnd} of {total.toLocaleString()}
          </span>
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              disabled={offset === 0}
              onClick={() => setOffset((o) => Math.max(0, o - PAGE_SIZE))}
              className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg border border-slate-300 bg-white text-slate-700 hover:bg-slate-50 disabled:opacity-40 min-h-[38px]"
            >
              <ChevronLeft className="w-4 h-4" />
              Prev
            </button>
            <button
              type="button"
              disabled={offset + PAGE_SIZE >= total}
              onClick={() => setOffset((o) => o + PAGE_SIZE)}
              className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg border border-slate-300 bg-white text-slate-700 hover:bg-slate-50 disabled:opacity-40 min-h-[38px]"
            >
              Next
              <ChevronRight className="w-4 h-4" />
            </button>
          </div>
        </div>
      </div>

      {/* Modals & Drawers */}
      <TransactionDrawer
        entry={editingEntry}
        accounts={accounts}
        tags={tags}
        onClose={closeDrawer}
        onUpdated={() => {
          loadEntries();
          loadAiStatus();
          onDataChanged();
        }}
        onDeleted={() => {
          loadEntries();
          loadAiStatus();
          onDataChanged();
        }}
        onCreateRuleFromEntry={onCreateRuleFromEntry}
      />

      <AddTransactionModal
        open={addOpen}
        accounts={accounts}
        defaultAccountId={focusAccount?.id ?? null}
        onClose={() => setAddOpen(false)}
        onCreated={() => {
          loadEntries();
          loadAiStatus();
          onDataChanged();
        }}
      />

      <AiCategorizeModal
        open={aiModalOpen}
        accounts={accounts}
        accountId={focusAccount?.id}
        onClose={() => setAiModalOpen(false)}
        onApplied={() => {
          loadEntries();
          loadAiStatus();
          onDataChanged();
        }}
      />

      {/* Hidden icon reference to keep Check available if needed */}
      <span className="hidden">
        <Check />
      </span>
    </div>
  );
}
