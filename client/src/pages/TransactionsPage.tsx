import { useCallback, useEffect, useRef, useState } from 'react';
import {
  ArrowLeftRight,
  Check,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  EyeOff,
  Filter,
  Plus,
  Search,
  Sparkles,
  Trash2,
  X,
} from 'lucide-react';
import { formatCents, formatIsoDateShort } from '@shared/format';
import type { AccountDto, CategoryDto, TagDto, TransactionDto } from '@shared/types';
import { api, type TransactionQueryParams } from '../lib/api';
import { buildUrl, navigate } from '../lib/router';
import { AddTransactionModal } from '../components/AddTransactionModal';
import { AiCategorizeModal } from '../components/AiCategorizeModal';
import { TransactionDrawer } from '../components/TransactionDrawer';

interface TransactionsPageProps {
  search: string;
  accounts: AccountDto[];
  categories: CategoryDto[];
  tags: TagDto[];
  onCreateRuleFromTx: (tx: TransactionDto) => void;
  onDataChanged: () => void;
}

const VALID_STATUSES = new Set<NonNullable<TransactionQueryParams['status']>>([
  'all',
  'unreviewed',
  'reviewed',
  'uncategorized',
  'spending',
  'income',
  'transfers',
  'excluded',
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
  // Default to 'banking' when browsing generally, or 'all' when a specific accountId is filtered
  const defaultScope: NonNullable<TransactionQueryParams['scope']> = accountId ? 'all' : 'banking';
  return {
    q: sp.get('q') ?? '',
    accountId,
    categoryId: sp.get('categoryId') ?? '',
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
  { id: 'uncategorized', label: 'Uncategorized' },
  { id: 'spending', label: 'Spending' },
  { id: 'income', label: 'Income' },
  { id: 'transfers', label: 'Transfers' },
  { id: 'excluded', label: 'Excluded' },
];

const PAGE_SIZE = 75;

export function TransactionsPage({
  search,
  accounts,
  categories,
  tags,
  onCreateRuleFromTx,
  onDataChanged,
}: TransactionsPageProps) {
  const initial = parseTxSearch(search);
  const [searchInput, setSearchInput] = useState(initial.q);
  const [debouncedQuery, setDebouncedQuery] = useState(initial.q);
  const [accountId, setAccountId] = useState<string>(initial.accountId);
  const [categoryId, setCategoryId] = useState<string>(initial.categoryId);
  const [tagId, setTagId] = useState<string>(initial.tagId);
  const [status, setStatus] = useState<NonNullable<TransactionQueryParams['status']>>(
    initial.status,
  );
  const [scope, setScope] = useState<NonNullable<TransactionQueryParams['scope']>>(initial.scope);
  const [startDate, setStartDate] = useState(initial.startDate);
  const [endDate, setEndDate] = useState(initial.endDate);
  const [sort, setSort] = useState<NonNullable<TransactionQueryParams['sort']>>(initial.sort);
  const [offset, setOffset] = useState(initial.offset);
  const [showFilters, setShowFilters] = useState(
    Boolean(initial.accountId || initial.categoryId || initial.tagId || initial.startDate || initial.endDate),
  );

  const [transactions, setTransactions] = useState<TransactionDto[]>([]);
  const [total, setTotal] = useState(0);
  const [sumCents, setSumCents] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [selectedIds, setSelectedIds] = useState<Set<number>>(new Set());
  const [bulkCategoryId, setBulkCategoryId] = useState('');
  const [bulkTagId, setBulkTagId] = useState('');
  const [bulkBusy, setBulkBusy] = useState(false);

  const [editingTx, setEditingTx] = useState<TransactionDto | null>(null);
  const [pendingTxId, setPendingTxId] = useState<number | null>(initial.txId);
  const [addModalOpen, setAddModalOpen] = useState(false);
  const [aiModalOpen, setAiModalOpen] = useState(false);

  const lastSyncedSearchRef = useRef<string>(search);
  const isFirstRenderRef = useRef(true);

  const buildCurrentUrl = useCallback(
    (txIdOverride?: number | null) =>
      buildUrl('transactions', {
        q: debouncedQuery || undefined,
        accountId: accountId || undefined,
        categoryId: categoryId || undefined,
        tagId: tagId || undefined,
        status: status !== 'all' ? status : undefined,
        scope: scope !== 'banking' ? scope : undefined,
        startDate: startDate || undefined,
        endDate: endDate || undefined,
        sort: sort !== 'date_desc' ? sort : undefined,
        offset: offset > 0 ? offset : undefined,
        tx: txIdOverride !== undefined ? (txIdOverride ?? undefined) : (editingTx?.id ?? undefined),
      }),
    [debouncedQuery, accountId, categoryId, tagId, status, scope, startDate, endDate, sort, offset, editingTx],
  );

  // Sync incoming URL changes (browser Back / Forward or deep links)
  useEffect(() => {
    if (search === lastSyncedSearchRef.current) return;
    lastSyncedSearchRef.current = search;
    const parsed = parseTxSearch(search);
    setSearchInput(parsed.q);
    setDebouncedQuery(parsed.q);
    setAccountId(parsed.accountId);
    setCategoryId(parsed.categoryId);
    setTagId(parsed.tagId);
    setStatus(parsed.status);
    setScope(parsed.scope);
    setStartDate(parsed.startDate);
    setEndDate(parsed.endDate);
    setSort(parsed.sort);
    setOffset(parsed.offset);
    if (parsed.accountId || parsed.categoryId || parsed.tagId || parsed.startDate || parsed.endDate) {
      setShowFilters(true);
    }
    setPendingTxId(parsed.txId);
    if (parsed.txId === null) {
      setEditingTx(null);
    } else {
      setEditingTx((cur) => {
        if (cur?.id === parsed.txId) return cur;
        return transactions.find((t) => t.id === parsed.txId) ?? cur;
      });
    }
  }, [search, transactions]);

  // Reflect filter edits in URL with replaceState so Back returns cleanly to the previous screen
  useEffect(() => {
    if (isFirstRenderRef.current) {
      isFirstRenderRef.current = false;
      return;
    }
    const url = buildCurrentUrl();
    const qsIdx = url.indexOf('?');
    const nextSearch = qsIdx >= 0 ? url.slice(qsIdx) : '';
    if (nextSearch !== lastSyncedSearchRef.current) {
      lastSyncedSearchRef.current = nextSearch;
      const prevState =
        window.history.state && typeof window.history.state === 'object'
          ? (window.history.state as Record<string, unknown>)
          : {};
      navigate(url, { replace: true, state: prevState });
    }
  }, [buildCurrentUrl]);

  // Resolve pendingTxId from URL once transactions load
  useEffect(() => {
    if (pendingTxId === null) return;
    const found = transactions.find((t) => t.id === pendingTxId);
    if (found) {
      setEditingTx(found);
      setPendingTxId(null);
    }
  }, [pendingTxId, transactions]);

  const openDrawer = useCallback(
    (tx: TransactionDto) => {
      setEditingTx(tx);
      setPendingTxId(null);
      const url = buildCurrentUrl(tx.id);
      const qsIdx = url.indexOf('?');
      lastSyncedSearchRef.current = qsIdx >= 0 ? url.slice(qsIdx) : '';
      navigate(url, { state: { drawer: true } });
    },
    [buildCurrentUrl],
  );

  const closeDrawer = useCallback(() => {
    setEditingTx(null);
    setPendingTxId(null);
    const hasDrawerState = Boolean(
      window.history.state && (window.history.state as { drawer?: boolean }).drawer,
    );
    if (hasDrawerState) {
      window.history.back();
    } else {
      const url = buildCurrentUrl(null);
      const qsIdx = url.indexOf('?');
      lastSyncedSearchRef.current = qsIdx >= 0 ? url.slice(qsIdx) : '';
      navigate(url, { replace: true });
    }
  }, [buildCurrentUrl]);

  useEffect(() => {
    const timer = setTimeout(() => {
      setDebouncedQuery((prev) => {
        if (prev !== searchInput) setOffset(0);
        return searchInput;
      });
    }, 220);
    return () => clearTimeout(timer);
  }, [searchInput]);

  const loadTransactions = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await api.listTransactions({
        q: debouncedQuery || undefined,
        accountId: accountId ? Number(accountId) : undefined,
        categoryId: categoryId ? Number(categoryId) : undefined,
        tagId: tagId ? Number(tagId) : undefined,
        startDate: startDate || undefined,
        endDate: endDate || undefined,
        status,
        scope,
        sort,
        limit: PAGE_SIZE,
        offset,
      });
      setTransactions(res.transactions);
      setTotal(res.total);
      setSumCents(res.sumCents);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load transactions');
    } finally {
      setLoading(false);
    }
  }, [debouncedQuery, accountId, categoryId, tagId, startDate, endDate, status, scope, sort, offset]);

  useEffect(() => {
    loadTransactions();
  }, [loadTransactions]);

  const toggleSelect = (id: number) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const toggleSelectAllOnPage = () => {
    if (transactions.length === 0) return;
    const allSelected = transactions.every((t) => selectedIds.has(t.id));
    if (allSelected) {
      setSelectedIds(new Set());
    } else {
      setSelectedIds(new Set(transactions.map((t) => t.id)));
    }
  };

  const handleQuickReview = async (tx: TransactionDto, e: React.MouseEvent) => {
    e.stopPropagation();
    const nextReviewed = !tx.isReviewed;
    setTransactions((prev) =>
      prev.map((item) => (item.id === tx.id ? { ...item, isReviewed: nextReviewed } : item)),
    );
    try {
      await api.updateTransaction(tx.id, { isReviewed: nextReviewed });
      onDataChanged();
    } catch {
      loadTransactions();
    }
  };

  const handleInlineCategory = async (tx: TransactionDto, nextCatId: string) => {
    const cid = nextCatId ? Number(nextCatId) : null;
    try {
      const res = await api.updateTransaction(tx.id, { categoryId: cid });
      setTransactions((prev) =>
        prev.map((item) => (item.id === tx.id ? res.transaction : item)),
      );
      onDataChanged();
    } catch {
      loadTransactions();
    }
  };

  const handleBulkAction = async (
    action:
      | 'mark_reviewed'
      | 'mark_unreviewed'
      | 'set_category'
      | 'add_tag'
      | 'set_excluded'
      | 'delete',
    opts?: { categoryId?: number | null; tagId?: number; isExcluded?: boolean },
  ) => {
    const ids = Array.from(selectedIds);
    if (ids.length === 0) return;
    if (action === 'delete' && !window.confirm(`Delete ${ids.length} selected transactions?`)) {
      return;
    }

    setBulkBusy(true);
    try {
      await api.bulkUpdateTransactions({ ids, action, ...opts });
      setSelectedIds(new Set());
      setBulkCategoryId('');
      setBulkTagId('');
      await loadTransactions();
      onDataChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Bulk action failed');
    } finally {
      setBulkBusy(false);
    }
  };

  const resetAllFilters = () => {
    setSearchInput('');
    setDebouncedQuery('');
    setAccountId('');
    setCategoryId('');
    setTagId('');
    setStatus('all');
    setStartDate('');
    setEndDate('');
    setOffset(0);
  };

  const hasActiveFilters = Boolean(
    debouncedQuery || accountId || categoryId || tagId || status !== 'all' || startDate || endDate,
  );

  const pageStart = total === 0 ? 0 : offset + 1;
  const pageEnd = Math.min(offset + transactions.length, total);

  return (
    <div className="space-y-5">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-slate-900">Transactions</h1>
          <p className="text-xs text-slate-500 mt-0.5 tabular-nums">
            {total.toLocaleString()} matching · Net sum:{' '}
            <span
              className={`font-semibold ${sumCents >= 0 ? 'text-emerald-600' : 'text-slate-800'}`}
            >
              {formatCents(sumCents, { showPlus: true })}
            </span>
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="inline-flex rounded-xl border border-slate-200 bg-white p-1 shadow-2xs">
            {(
              [
                ['banking', 'Banking'],
                ['investments', 'Investments'],
                ['all', 'All'],
              ] as const
            ).map(([key, label]) => (
              <button
                key={key}
                type="button"
                onClick={() => {
                  setScope(key);
                  setOffset(0);
                }}
                className={`min-h-9 rounded-lg px-3 text-xs font-semibold transition ${
                  scope === key
                    ? 'bg-slate-900 text-white'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                {label}
              </button>
            ))}
          </div>

          <button
            type="button"
            onClick={() => setAiModalOpen(true)}
            className="inline-flex items-center justify-center gap-2 px-3.5 py-2.5 rounded-xl border border-indigo-200 bg-indigo-50 text-indigo-700 text-sm font-semibold hover:bg-indigo-100 shadow-2xs min-h-[44px]"
          >
            <Sparkles className="w-4 h-4" />
            Auto-Categorize
          </button>

          <button
            type="button"
            onClick={() => setAddModalOpen(true)}
            className="inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-xl bg-blue-600 text-white text-sm font-semibold hover:bg-blue-700 shadow-xs min-h-[44px]"
          >
            <Plus className="w-4 h-4" />
            Add Transaction
          </button>
        </div>
      </div>

      {/* Search + Filter Controls */}
      <div className="bg-white rounded-2xl border border-slate-200 p-4 shadow-xs space-y-3">
        <div className="flex flex-col sm:flex-row gap-2.5">
          <div className="relative flex-1">
            <Search className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="text"
              value={searchInput}
              onChange={(e) => setSearchInput(e.target.value)}
              placeholder="Search payee, bank memo, category, account, notes..."
              className="w-full pl-10 pr-9 py-2.5 rounded-xl border border-slate-300 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500 min-h-[44px]"
            />
            {searchInput && (
              <button
                type="button"
                onClick={() => setSearchInput('')}
                className="absolute right-2.5 top-1/2 -translate-y-1/2 p-1 text-slate-400 hover:text-slate-700"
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
              aria-label="Sort transactions"
              className="px-3 py-2.5 rounded-xl border border-slate-300 bg-white text-sm text-slate-700 min-h-[44px]"
            >
              <option value="date_desc">Newest first</option>
              <option value="date_asc">Oldest first</option>
              <option value="amount_asc">Largest spend</option>
              <option value="amount_desc">Largest inflow</option>
              <option value="payee_asc">Payee A–Z</option>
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
            <select
              value={accountId}
              onChange={(e) => {
                setAccountId(e.target.value);
                setOffset(0);
              }}
              className="px-3 py-2 rounded-xl border border-slate-300 bg-white text-sm min-h-[42px]"
            >
              <option value="">All accounts</option>
              {accounts.map((acc) => (
                <option key={acc.id} value={acc.id}>
                  {acc.name}
                </option>
              ))}
            </select>

            <select
              value={categoryId}
              onChange={(e) => {
                setCategoryId(e.target.value);
                setOffset(0);
              }}
              className="px-3 py-2 rounded-xl border border-slate-300 bg-white text-sm min-h-[42px]"
            >
              <option value="">All categories</option>
              {categories.map((cat) => (
                <option key={cat.id} value={cat.id}>
                  {cat.fullName}
                </option>
              ))}
            </select>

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

      {/* Bulk Action Bar */}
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
            <select
              value={bulkCategoryId}
              onChange={(e) => setBulkCategoryId(e.target.value)}
              className="px-2.5 py-1.5 rounded-lg bg-slate-800 border border-slate-700 text-xs text-white min-h-[38px]"
            >
              <option value="">Set category...</option>
              {categories.map((cat) => (
                <option key={cat.id} value={cat.id}>
                  {cat.fullName}
                </option>
              ))}
            </select>
            {bulkCategoryId && (
              <button
                type="button"
                disabled={bulkBusy}
                onClick={() =>
                  handleBulkAction('set_category', { categoryId: Number(bulkCategoryId) })
                }
                className="px-2.5 py-1.5 rounded-lg bg-blue-600 hover:bg-blue-500 text-xs font-semibold min-h-[38px]"
              >
                Apply
              </button>
            )}
          </div>

          {tags.length > 0 && (
            <div className="flex items-center gap-1.5">
              <select
                value={bulkTagId}
                onChange={(e) => setBulkTagId(e.target.value)}
                className="px-2.5 py-1.5 rounded-lg bg-slate-800 border border-slate-700 text-xs text-white min-h-[38px]"
              >
                <option value="">Add tag...</option>
                {tags.map((t) => (
                  <option key={t.id} value={t.id}>
                    #{t.name}
                  </option>
                ))}
              </select>
              {bulkTagId && (
                <button
                  type="button"
                  disabled={bulkBusy}
                  onClick={() => handleBulkAction('add_tag', { tagId: Number(bulkTagId) })}
                  className="px-2.5 py-1.5 rounded-lg bg-blue-600 hover:bg-blue-500 text-xs font-semibold min-h-[38px]"
                >
                  Tag
                </button>
              )}
            </div>
          )}

          <button
            type="button"
            disabled={bulkBusy}
            onClick={() => handleBulkAction('set_excluded', { isExcluded: true })}
            className="px-3 py-1.5 rounded-lg bg-slate-700 hover:bg-slate-600 text-xs font-medium min-h-[38px]"
          >
            Exclude
          </button>

          <button
            type="button"
            disabled={bulkBusy}
            onClick={() => handleBulkAction('delete')}
            className="px-3 py-1.5 rounded-lg bg-rose-600/90 hover:bg-rose-500 text-xs font-semibold flex items-center gap-1 min-h-[38px]"
          >
            <Trash2 className="w-3.5 h-3.5" />
            Delete
          </button>

          <button
            type="button"
            onClick={() => setSelectedIds(new Set())}
            className="ml-auto text-xs text-slate-400 hover:text-white px-2"
          >
            Clear
          </button>
        </div>
      )}

      {error && (
        <div className="p-4 rounded-xl bg-rose-50 border border-rose-200 text-sm text-rose-700">
          {error}
        </div>
      )}

      {/* Transactions Ledger Table */}
      <div className="bg-white rounded-2xl border border-slate-200 shadow-xs overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="border-b border-slate-200 bg-slate-50/80 text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                <th className="py-3 pl-4 pr-2 w-10">
                  <input
                    type="checkbox"
                    checked={
                      transactions.length > 0 && transactions.every((t) => selectedIds.has(t.id))
                    }
                    onChange={toggleSelectAllOnPage}
                    aria-label="Select all on page"
                    className="w-4 h-4 rounded border-slate-300 text-blue-600"
                  />
                </th>
                <th className="py-3 px-2 w-10 text-center" title="Reviewed">
                  <CheckCircle2 className="w-4 h-4 mx-auto text-slate-400" />
                </th>
                <th className="py-3 px-3 whitespace-nowrap">Date</th>
                <th className="py-3 px-3">Payee</th>
                <th className="py-3 px-3 hidden md:table-cell">Category</th>
                <th className="py-3 px-3 hidden xl:table-cell">Account</th>
                <th className="py-3 pl-3 pr-5 text-right whitespace-nowrap">Amount</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 text-sm">
              {loading && transactions.length === 0 ? (
                <tr>
                  <td colSpan={7} className="py-12 text-center text-slate-400">
                    Loading transactions...
                  </td>
                </tr>
              ) : transactions.length === 0 ? (
                <tr>
                  <td colSpan={7} className="py-12 text-center text-slate-400">
                    No transactions match your current filters.
                  </td>
                </tr>
              ) : (
                transactions.map((tx) => {
                  const selected = selectedIds.has(tx.id);
                  return (
                    <tr
                      key={tx.id}
                      onClick={() => openDrawer(tx)}
                      className={`cursor-pointer transition-colors ${
                        selected
                          ? 'bg-blue-50/70'
                          : tx.isExcluded
                            ? 'bg-slate-50/40 hover:bg-slate-100/60'
                            : 'hover:bg-slate-50'
                      }`}
                    >
                      <td
                        className="py-3 pl-4 pr-2"
                        onClick={(e) => {
                          e.stopPropagation();
                          toggleSelect(tx.id);
                        }}
                      >
                        <input
                          type="checkbox"
                          checked={selected}
                          onChange={() => {}}
                          aria-label={`Select ${tx.payee}`}
                          className="w-4 h-4 rounded border-slate-300 text-blue-600"
                        />
                      </td>

                      <td className="py-3 px-2 text-center">
                        <button
                          type="button"
                          onClick={(e) => handleQuickReview(tx, e)}
                          title={tx.isReviewed ? 'Reviewed (tap to unmark)' : 'Mark reviewed'}
                          className={`w-8 h-8 rounded-full inline-flex items-center justify-center transition-colors ${
                            tx.isReviewed
                              ? 'bg-emerald-100 text-emerald-700'
                              : 'border border-slate-300 text-transparent hover:border-emerald-400'
                          }`}
                        >
                          <Check className="w-4 h-4" />
                        </button>
                      </td>

                      <td className="py-3 px-3 whitespace-nowrap text-xs font-medium text-slate-500 tabular-nums">
                        {formatIsoDateShort(tx.date)}
                      </td>

                      <td className="py-3 px-3 min-w-[180px] max-w-[320px]">
                        <div className="flex items-center gap-1.5">
                          <span
                            className={`font-medium truncate ${
                              tx.isExcluded ? 'text-slate-500' : 'text-slate-900'
                            }`}
                          >
                            {tx.payee}
                          </span>
                          {tx.isTransfer && (
                            <span
                              title={
                                tx.transferPeer
                                  ? `Linked to ${tx.transferPeer.accountName}`
                                  : 'Transfer'
                              }
                              className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded bg-slate-100 text-slate-600 text-[10px] font-semibold shrink-0"
                            >
                              <ArrowLeftRight className="w-3 h-3" />
                              {tx.transferPeer ? 'Paired' : 'Xfer'}
                            </span>
                          )}
                          {tx.isExcluded && !tx.isTransfer && (
                            <span
                              title="Excluded from reports"
                              className="inline-flex items-center px-1.5 py-0.5 rounded bg-amber-100 text-amber-800 text-[10px] font-semibold shrink-0"
                            >
                              <EyeOff className="w-3 h-3" />
                            </span>
                          )}
                        </div>
                        <div className="flex flex-wrap items-center gap-1.5 mt-0.5">
                          <span className="xl:hidden text-[11px] text-slate-400 truncate max-w-[160px]">
                            {tx.accountName}
                          </span>
                          <span className="md:hidden text-[11px] font-medium text-slate-500">
                            · {tx.categoryFullName ?? 'Uncategorized'}
                          </span>
                          {tx.tags.map((tag) => (
                            <span
                              key={tag.id}
                              className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-full text-[10px] font-medium bg-slate-100 text-slate-700"
                            >
                              <span
                                className="w-1.5 h-1.5 rounded-full"
                                style={{ backgroundColor: tag.color }}
                              />
                              {tag.name}
                            </span>
                          ))}
                        </div>
                      </td>

                      <td
                        className="py-3 px-3 hidden md:table-cell"
                        onClick={(e) => e.stopPropagation()}
                      >
                        <select
                          value={tx.categoryId ?? ''}
                          onChange={(e) => handleInlineCategory(tx, e.target.value)}
                          aria-label={`Category for ${tx.payee}`}
                          className="max-w-[210px] text-xs font-medium px-2.5 py-1.5 rounded-lg border border-slate-200 bg-slate-50 hover:bg-white focus:bg-white focus:outline-none focus:ring-2 focus:ring-blue-500 truncate"
                        >
                          <option value="">Uncategorized</option>
                          {categories.map((cat) => (
                            <option key={cat.id} value={cat.id}>
                              {cat.fullName}
                            </option>
                          ))}
                        </select>
                      </td>

                      <td className="py-3 px-3 hidden xl:table-cell text-xs text-slate-500 whitespace-nowrap">
                        {tx.accountName}
                      </td>

                      <td
                        className={`py-3 pl-3 pr-5 text-right font-semibold tabular-nums whitespace-nowrap ${
                          tx.isExcluded
                            ? 'text-slate-400'
                            : tx.amountCents > 0
                              ? 'text-emerald-600'
                              : 'text-slate-900'
                        }`}
                      >
                        {formatCents(tx.amountCents, { showPlus: tx.amountCents > 0 })}
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>

        {/* Pagination */}
        {total > PAGE_SIZE && (
          <div className="px-4 py-3 border-t border-slate-200 bg-slate-50/70 flex items-center justify-between text-xs text-slate-600">
            <span className="tabular-nums">
              Showing {pageStart}–{pageEnd} of {total.toLocaleString()}
            </span>
            <div className="flex items-center gap-2">
              <button
                type="button"
                disabled={offset === 0}
                onClick={() => setOffset((o) => Math.max(0, o - PAGE_SIZE))}
                className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg border border-slate-300 bg-white font-medium disabled:opacity-40 min-h-[38px]"
              >
                <ChevronLeft className="w-4 h-4" />
                Prev
              </button>
              <button
                type="button"
                disabled={offset + PAGE_SIZE >= total}
                onClick={() => setOffset((o) => o + PAGE_SIZE)}
                className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg border border-slate-300 bg-white font-medium disabled:opacity-40 min-h-[38px]"
              >
                Next
                <ChevronRight className="w-4 h-4" />
              </button>
            </div>
          </div>
        )}
      </div>

      {/* Edit Slide-Over Drawer */}
      <TransactionDrawer
        transaction={editingTx}
        accounts={accounts}
        categories={categories}
        tags={tags}
        onClose={closeDrawer}
        onUpdated={(updated) => {
          setTransactions((prev) => prev.map((t) => (t.id === updated.id ? updated : t)));
          onDataChanged();
        }}
        onDeleted={(id) => {
          setTransactions((prev) => prev.filter((t) => t.id !== id));
          setTotal((n) => Math.max(0, n - 1));
          onDataChanged();
        }}
        onCreateRuleFromTx={onCreateRuleFromTx}
      />

      {/* Add Manual Transaction Modal */}
      <AddTransactionModal
        open={addModalOpen}
        accounts={accounts}
        categories={categories}
        onClose={() => setAddModalOpen(false)}
        onCreated={() => {
          loadTransactions();
          onDataChanged();
        }}
      />

      {/* Gemini Auto-Categorize Modal */}
      <AiCategorizeModal
        open={aiModalOpen}
        accounts={accounts}
        categories={categories}
        defaultAccountId={accountId}
        onClose={() => setAiModalOpen(false)}
        onApplied={() => {
          loadTransactions();
          onDataChanged();
        }}
      />
    </div>
  );
}
