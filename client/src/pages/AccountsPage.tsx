import { useMemo, useState } from 'react';
import {
  ArrowLeftRight,
  ChevronDown,
  ChevronRight,
  Pencil,
  Plus,
  Scale,
  Tag,
  Trash2,
  X,
} from 'lucide-react';
import { formatCents, parseAmountToCents } from '@shared/format';
import type {
  LedgerAccountClass,
  LedgerAccountDto,
  LedgerAccountSubtype,
  TagDto,
} from '@shared/types';
import { api } from '../lib/api';

interface AccountsPageProps {
  accounts: LedgerAccountDto[];
  tags: TagDto[];
  onRefresh: () => void;
  onSelectAccount: (accountId: number) => void;
  onSelectTag: (tagId: number) => void;
}

type ViewFilter = 'all' | 'balance_sheet' | 'income_expense' | 'tags';

const CLASS_META: Record<
  LedgerAccountClass,
  { title: string; subtitle: string; badgeClass: string; defaultSubtype: LedgerAccountSubtype }
> = {
  asset: {
    title: 'Assets',
    subtitle: 'Checking, savings, investments, cash & reimbursable receivables',
    badgeClass: 'bg-blue-50 text-blue-700',
    defaultSubtype: 'checking',
  },
  liability: {
    title: 'Liabilities',
    subtitle: 'Credit cards & loans',
    badgeClass: 'bg-rose-50 text-rose-700',
    defaultSubtype: 'credit_card',
  },
  income: {
    title: 'Income',
    subtitle: 'Paychecks, interest, dividends & other earnings',
    badgeClass: 'bg-emerald-50 text-emerald-700',
    defaultSubtype: 'income',
  },
  expense: {
    title: 'Expenses',
    subtitle: 'Spending categories (net of refunds & reimbursements)',
    badgeClass: 'bg-amber-50 text-amber-800',
    defaultSubtype: 'expense',
  },
  equity: {
    title: 'Equity',
    subtitle: 'Opening balances, investment trades & imbalanced entries',
    badgeClass: 'bg-slate-100 text-slate-700',
    defaultSubtype: 'other',
  },
};

const SUBTYPES_BY_CLASS: Record<LedgerAccountClass, LedgerAccountSubtype[]> = {
  asset: ['checking', 'savings', 'investment', 'receivable', 'cash', 'other'],
  liability: ['credit_card', 'loan', 'other'],
  income: ['income'],
  expense: ['expense'],
  equity: ['opening_balances', 'imbalance', 'investment_trade', 'other'],
};

export function AccountsPage({
  accounts,
  tags,
  onRefresh,
  onSelectAccount,
  onSelectTag,
}: AccountsPageProps) {
  const [view, setView] = useState<ViewFilter>('all');
  const [collapsedClasses, setCollapsedClasses] = useState<Set<LedgerAccountClass>>(new Set());
  const [matchingBusy, setMatchingBusy] = useState(false);
  const [statusBanner, setStatusBanner] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  // Add / Edit Account Modal
  const [modalOpen, setModalOpen] = useState(false);
  const [editingAcc, setEditingAcc] = useState<LedgerAccountDto | null>(null);
  const [formName, setFormName] = useState('');
  const [formClass, setFormClass] = useState<LedgerAccountClass>('expense');
  const [formSubtype, setFormSubtype] = useState<LedgerAccountSubtype>('expense');
  const [formParentId, setFormParentId] = useState<string>('');
  const [formInstitution, setFormInstitution] = useState('');
  const [formMask, setFormMask] = useState('');
  const [formOpening, setFormOpening] = useState('');
  const [saving, setSaving] = useState(false);

  // Balance calibration modal
  const [calibrateAcc, setCalibrateAcc] = useState<LedgerAccountDto | null>(null);
  const [calibrateInput, setCalibrateInput] = useState('');

  // New tag input
  const [newTagName, setNewTagName] = useState('');

  const visibleClasses: LedgerAccountClass[] = useMemo(() => {
    if (view === 'balance_sheet') return ['asset', 'liability'];
    if (view === 'income_expense') return ['income', 'expense'];
    return ['asset', 'liability', 'income', 'expense', 'equity'];
  }, [view]);

  const summary = useMemo(() => {
    let assets = 0;
    let liabilities = 0;
    let imbalance = 0;
    for (const a of accounts) {
      if (a.accountClass === 'asset') assets += a.balanceCents;
      else if (a.accountClass === 'liability') liabilities += a.balanceCents;
      else if (a.subtype === 'imbalance') imbalance += a.balanceCents;
    }
    return { assets, liabilities, netWorth: assets + liabilities, imbalance };
  }, [accounts]);

  const openCreateModal = (presetClass: LedgerAccountClass = 'expense') => {
    setEditingAcc(null);
    setFormName('');
    setFormClass(presetClass);
    setFormSubtype(CLASS_META[presetClass].defaultSubtype);
    setFormParentId('');
    setFormInstitution('');
    setFormMask('');
    setFormOpening('');
    setError(null);
    setModalOpen(true);
  };

  const openEditModal = (acc: LedgerAccountDto, ev: React.MouseEvent) => {
    ev.stopPropagation();
    setEditingAcc(acc);
    setFormName(acc.name);
    setFormClass(acc.accountClass);
    setFormSubtype(acc.subtype);
    setFormParentId(acc.parentId ? String(acc.parentId) : '');
    setFormInstitution(acc.institution ?? '');
    setFormMask(acc.mask ?? '');
    setFormOpening('');
    setError(null);
    setModalOpen(true);
  };

  const handleSaveAccount = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setSaving(true);
    try {
      if (editingAcc) {
        await api.updateAccount(editingAcc.id, {
          name: formName.trim(),
          parentId: formParentId ? Number(formParentId) : null,
          accountClass: formClass,
          subtype: formSubtype,
          institution: formInstitution.trim() || null,
          mask: formMask.trim() || null,
        });
      } else {
        let openingCents = 0;
        if (formOpening.trim()) {
          openingCents = parseAmountToCents(formOpening.trim());
        }
        await api.createAccount({
          name: formName.trim(),
          parentId: formParentId ? Number(formParentId) : null,
          accountClass: formClass,
          subtype: formSubtype,
          institution: formInstitution.trim() || null,
          mask: formMask.trim() || null,
          openingBalanceCents: openingCents,
        });
      }
      setModalOpen(false);
      onRefresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save account');
    } finally {
      setSaving(false);
    }
  };

  const handleDeleteAccount = async (acc: LedgerAccountDto, ev: React.MouseEvent) => {
    ev.stopPropagation();
    if (!confirm(`Delete account "${acc.fullName}"?`)) return;
    setError(null);
    try {
      await api.deleteAccount(acc.id);
      onRefresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to delete account');
    }
  };

  const handleCalibrateSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!calibrateAcc) return;
    setError(null);
    try {
      const targetCents = parseAmountToCents(calibrateInput.trim());
      await api.calibrateAccountBalance(calibrateAcc.id, targetCents);
      setCalibrateAcc(null);
      setCalibrateInput('');
      onRefresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Invalid balance amount');
    }
  };

  const handleAutoMergeTransfers = async () => {
    setMatchingBusy(true);
    setStatusBanner(null);
    setError(null);
    try {
      const res = await api.autoMatchTransfers();
      setStatusBanner(
        res.matchedPairs > 0
          ? `Merged ${res.matchedPairs} matching transfer ${res.matchedPairs === 1 ? 'pair' : 'pairs'} into balanced 2-split entries.`
          : 'No unmatched opposite-sign transfers found to merge.',
      );
      onRefresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to merge transfers');
    } finally {
      setMatchingBusy(false);
    }
  };

  const handleCreateTag = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newTagName.trim()) return;
    try {
      await api.createTag({ name: newTagName.trim() });
      setNewTagName('');
      onRefresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to create tag');
    }
  };

  const handleDeleteTag = async (tag: TagDto) => {
    if (!confirm(`Delete tag "#${tag.name}"?`)) return;
    await api.deleteTag(tag.id);
    onRefresh();
  };

  const toggleCollapse = (cls: LedgerAccountClass) => {
    setCollapsedClasses((prev) => {
      const next = new Set(prev);
      if (next.has(cls)) next.delete(cls);
      else next.add(cls);
      return next;
    });
  };

  const formatClassBalance = (cls: LedgerAccountClass, rawCents: number): string => {
    // Display Income as positive earned, Expense as positive spent, Assets/Liabilities/Equity signed
    if (cls === 'income') return formatCents(-rawCents);
    return formatCents(rawCents);
  };

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-slate-900">Chart of Accounts</h1>
          <p className="text-sm text-slate-500 mt-0.5">
            Unified double-entry accounts — tap any account to open its register.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            disabled={matchingBusy}
            onClick={handleAutoMergeTransfers}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl border border-slate-300 bg-white text-slate-700 hover:bg-slate-50 text-xs font-semibold min-h-[44px]"
          >
            <ArrowLeftRight className="w-4 h-4" />
            {matchingBusy ? 'Merging…' : 'Merge Transfers'}
          </button>
          <button
            type="button"
            onClick={() => openCreateModal(view === 'balance_sheet' ? 'asset' : 'expense')}
            className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-blue-600 text-white hover:bg-blue-700 text-sm font-semibold min-h-[44px]"
          >
            <Plus className="w-4 h-4" />
            New Account
          </button>
        </div>
      </div>

      {/* Net Worth Summary Cards */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        <div className="bg-white rounded-2xl border border-slate-200 p-4 shadow-2xs">
          <div className="text-xs font-medium text-slate-500">Total Assets</div>
          <div className="text-xl font-bold text-slate-900 mt-1 tabular-nums">
            {formatCents(summary.assets)}
          </div>
        </div>
        <div className="bg-white rounded-2xl border border-slate-200 p-4 shadow-2xs">
          <div className="text-xs font-medium text-slate-500">Total Liabilities</div>
          <div className="text-xl font-bold text-rose-700 mt-1 tabular-nums">
            {formatCents(summary.liabilities)}
          </div>
        </div>
        <div className="bg-white rounded-2xl border border-slate-200 p-4 shadow-2xs">
          <div className="text-xs font-medium text-slate-500">Net Worth</div>
          <div className="text-xl font-bold text-emerald-700 mt-1 tabular-nums">
            {formatCents(summary.netWorth)}
          </div>
        </div>
        <div className="bg-white rounded-2xl border border-slate-200 p-4 shadow-2xs">
          <div className="text-xs font-medium text-slate-500">Equity:Imbalance</div>
          <div className="text-xl font-bold text-amber-700 mt-1 tabular-nums">
            {formatCents(summary.imbalance)}
          </div>
        </div>
      </div>

      {/* Filter Tabs */}
      <div className="inline-flex flex-wrap rounded-xl border border-slate-200 bg-white p-1 shadow-2xs">
        {(
          [
            ['all', 'All Accounts'],
            ['balance_sheet', 'Balance Sheet'],
            ['income_expense', 'Income & Expenses'],
            ['tags', `Tags (${tags.length})`],
          ] as Array<[ViewFilter, string]>
        ).map(([id, label]) => (
          <button
            key={id}
            type="button"
            onClick={() => setView(id)}
            className={`px-3.5 py-2 rounded-lg text-xs font-semibold min-h-[40px] transition-colors ${
              view === id ? 'bg-slate-900 text-white' : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            {label}
          </button>
        ))}
      </div>

      {statusBanner && (
        <div className="p-3.5 rounded-2xl bg-emerald-50 border border-emerald-200 text-sm text-emerald-800">
          {statusBanner}
        </div>
      )}
      {error && (
        <div className="p-3.5 rounded-2xl bg-rose-50 border border-rose-200 text-sm text-rose-700">
          {error}
        </div>
      )}

      {view === 'tags' ? (
        <div className="bg-white rounded-2xl border border-slate-200 p-5 shadow-2xs space-y-4">
          <form onSubmit={handleCreateTag} className="flex gap-2">
            <input
              type="text"
              placeholder="New tag name (e.g. japan-trip, reimbursable)"
              value={newTagName}
              onChange={(e) => setNewTagName(e.target.value)}
              className="flex-1 px-3.5 py-2.5 rounded-xl border border-slate-300 text-sm min-h-[44px]"
            />
            <button
              type="submit"
              className="px-4 py-2.5 rounded-xl bg-slate-900 text-white text-sm font-semibold min-h-[44px]"
            >
              Add Tag
            </button>
          </form>

          {tags.length === 0 ? (
            <p className="text-sm text-slate-400 text-center py-6">No tags created yet.</p>
          ) : (
            <div className="divide-y divide-slate-100">
              {tags.map((tag) => (
                <div
                  key={tag.id}
                  className="py-3 flex items-center justify-between gap-3 hover:bg-slate-50 px-2 rounded-xl"
                >
                  <button
                    type="button"
                    onClick={() => onSelectTag(tag.id)}
                    className="flex items-center gap-2 text-sm font-medium text-slate-900 min-h-[40px]"
                  >
                    <Tag className="w-4 h-4 text-blue-600" />
                    <span>#{tag.name}</span>
                    <span className="text-xs text-slate-400 tabular-nums">
                      ({tag.transactionCount ?? 0} entries)
                    </span>
                  </button>
                  <button
                    type="button"
                    onClick={() => handleDeleteTag(tag)}
                    className="p-2 rounded-lg text-slate-400 hover:text-rose-600 hover:bg-rose-50 min-w-[40px] min-h-[40px] flex items-center justify-center"
                    aria-label={`Delete tag ${tag.name}`}
                  >
                    <Trash2 className="w-4 h-4" />
                  </button>
                </div>
              ))}
            </div>
          )}
        </div>
      ) : (
        <div className="space-y-4">
          {visibleClasses.map((cls) => {
            const items = accounts
              .filter((a) => a.accountClass === cls && !a.isHidden)
              .sort((a, b) => a.fullName.localeCompare(b.fullName));
            const groupTotal = items.reduce((acc, a) => acc + a.balanceCents, 0);
            const collapsed = collapsedClasses.has(cls);
            const meta = CLASS_META[cls];

            return (
              <section
                key={cls}
                className="bg-white rounded-2xl border border-slate-200 shadow-2xs overflow-hidden"
              >
                <div
                  onClick={() => toggleCollapse(cls)}
                  className="px-5 py-3.5 bg-slate-50/80 border-b border-slate-200 flex items-center justify-between gap-3 cursor-pointer"
                >
                  <div className="flex items-center gap-2.5 min-w-0">
                    {collapsed ? (
                      <ChevronRight className="w-4 h-4 text-slate-400 shrink-0" />
                    ) : (
                      <ChevronDown className="w-4 h-4 text-slate-400 shrink-0" />
                    )}
                    <div className="min-w-0">
                      <div className="flex items-center gap-2">
                        <h2 className="text-base font-semibold text-slate-900">{meta.title}</h2>
                        <span className={`px-2 py-0.5 rounded-full text-[11px] font-semibold ${meta.badgeClass}`}>
                          {items.length}
                        </span>
                      </div>
                      <p className="text-xs text-slate-500 truncate">{meta.subtitle}</p>
                    </div>
                  </div>
                  <div className="text-right tabular-nums font-bold text-slate-900 shrink-0">
                    {formatClassBalance(cls, groupTotal)}
                  </div>
                </div>

                {!collapsed && (
                  <div className="divide-y divide-slate-100">
                    {items.length === 0 ? (
                      <div className="px-5 py-6 text-sm text-slate-400 text-center">
                        No {meta.title.toLowerCase()} accounts yet.
                      </div>
                    ) : (
                      items.map((acc) => {
                        const depth = acc.fullName.split(':').length - 1;
                        return (
                          <div
                            key={acc.id}
                            onClick={() => onSelectAccount(acc.id)}
                            className="px-5 py-3 flex items-center justify-between gap-3 hover:bg-blue-50/40 cursor-pointer transition-colors"
                          >
                            <div
                              className="flex items-center gap-2.5 min-w-0"
                              style={{ paddingLeft: `${Math.min(depth, 3) * 16}px` }}
                            >
                              <span
                                className="w-2.5 h-2.5 rounded-full shrink-0"
                                style={{ backgroundColor: acc.color }}
                              />
                              <div className="min-w-0">
                                <div className="text-sm font-medium text-slate-900 truncate">
                                  {acc.fullName}
                                  {acc.mask ? (
                                    <span className="ml-1.5 text-xs text-slate-400 font-mono">
                                      ••{acc.mask}
                                    </span>
                                  ) : null}
                                </div>
                                <div className="text-xs text-slate-500 tabular-nums">
                                  {acc.subtype.replace(/_/g, ' ')} · {acc.splitCount.toLocaleString()}{' '}
                                  {acc.splitCount === 1 ? 'split' : 'splits'}
                                  {acc.lastEntryDate ? ` · last ${acc.lastEntryDate}` : ''}
                                </div>
                              </div>
                            </div>

                            <div className="flex items-center gap-2 shrink-0">
                              <span
                                className={`tabular-nums text-sm font-semibold ${
                                  acc.accountClass === 'liability' && acc.balanceCents < 0
                                    ? 'text-rose-700'
                                    : 'text-slate-900'
                                }`}
                              >
                                {formatClassBalance(cls, acc.balanceCents)}
                              </span>

                              {(acc.accountClass === 'asset' || acc.accountClass === 'liability') && (
                                <button
                                  type="button"
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    setCalibrateAcc(acc);
                                    setCalibrateInput((acc.balanceCents / 100).toFixed(2));
                                  }}
                                  title="Calibrate balance"
                                  className="p-2 rounded-lg text-slate-400 hover:text-blue-600 hover:bg-blue-50 min-w-[38px] min-h-[38px] flex items-center justify-center"
                                >
                                  <Scale className="w-4 h-4" />
                                </button>
                              )}

                              {!acc.isSystem && (
                                <>
                                  <button
                                    type="button"
                                    onClick={(e) => openEditModal(acc, e)}
                                    title="Edit account"
                                    className="p-2 rounded-lg text-slate-400 hover:text-slate-700 hover:bg-slate-100 min-w-[38px] min-h-[38px] flex items-center justify-center"
                                  >
                                    <Pencil className="w-4 h-4" />
                                  </button>
                                  <button
                                    type="button"
                                    onClick={(e) => handleDeleteAccount(acc, e)}
                                    title="Delete account"
                                    className="p-2 rounded-lg text-slate-400 hover:text-rose-600 hover:bg-rose-50 min-w-[38px] min-h-[38px] flex items-center justify-center"
                                  >
                                    <Trash2 className="w-4 h-4" />
                                  </button>
                                </>
                              )}
                            </div>
                          </div>
                        );
                      })
                    )}
                  </div>
                )}
              </section>
            );
          })}
        </div>
      )}

      {/* Create / Edit Account Modal */}
      {modalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/40 p-4">
          <div className="fixed inset-0" onClick={() => setModalOpen(false)} />
          <div className="relative z-10 w-full max-w-md bg-white rounded-2xl shadow-2xl overflow-hidden">
            <div className="px-6 py-4 border-b border-slate-200 flex items-center justify-between">
              <h2 className="text-lg font-semibold text-slate-900">
                {editingAcc ? 'Edit Account' : 'New Ledger Account'}
              </h2>
              <button
                type="button"
                onClick={() => setModalOpen(false)}
                className="p-2 rounded-xl text-slate-500 hover:bg-slate-100 min-w-[44px] min-h-[44px] flex items-center justify-center"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            <form onSubmit={handleSaveAccount} className="p-6 space-y-4">
              <div>
                <label className="block text-xs font-semibold uppercase tracking-wider text-slate-500 mb-1">
                  Account Name
                </label>
                <input
                  type="text"
                  required
                  value={formName}
                  onChange={(e) => setFormName(e.target.value)}
                  placeholder="e.g. Dining & Drinks, Checking - 1234"
                  className="w-full px-3.5 py-2.5 rounded-xl border border-slate-300 text-sm min-h-[44px]"
                />
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-semibold uppercase tracking-wider text-slate-500 mb-1">
                    Class
                  </label>
                  <select
                    value={formClass}
                    onChange={(e) => {
                      const cls = e.target.value as LedgerAccountClass;
                      setFormClass(cls);
                      setFormSubtype(CLASS_META[cls].defaultSubtype);
                    }}
                    className="w-full px-3 py-2.5 rounded-xl border border-slate-300 bg-white text-sm min-h-[44px]"
                  >
                    <option value="asset">Asset</option>
                    <option value="liability">Liability</option>
                    <option value="income">Income</option>
                    <option value="expense">Expense</option>
                    <option value="equity">Equity</option>
                  </select>
                </div>

                <div>
                  <label className="block text-xs font-semibold uppercase tracking-wider text-slate-500 mb-1">
                    Subtype
                  </label>
                  <select
                    value={formSubtype}
                    onChange={(e) => setFormSubtype(e.target.value as LedgerAccountSubtype)}
                    className="w-full px-3 py-2.5 rounded-xl border border-slate-300 bg-white text-sm min-h-[44px]"
                  >
                    {SUBTYPES_BY_CLASS[formClass].map((st) => (
                      <option key={st} value={st}>
                        {st.replace(/_/g, ' ')}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              <div>
                <label className="block text-xs font-semibold uppercase tracking-wider text-slate-500 mb-1">
                  Parent Account (optional)
                </label>
                <select
                  value={formParentId}
                  onChange={(e) => setFormParentId(e.target.value)}
                  className="w-full px-3 py-2.5 rounded-xl border border-slate-300 bg-white text-sm min-h-[44px]"
                >
                  <option value="">None (top-level)</option>
                  {accounts
                    .filter((a) => a.accountClass === formClass && a.id !== editingAcc?.id)
                    .map((a) => (
                      <option key={a.id} value={a.id}>
                        {a.fullName}
                      </option>
                    ))}
                </select>
              </div>

              {(formClass === 'asset' || formClass === 'liability') && (
                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <label className="block text-xs font-semibold uppercase tracking-wider text-slate-500 mb-1">
                      Institution
                    </label>
                    <input
                      type="text"
                      value={formInstitution}
                      onChange={(e) => setFormInstitution(e.target.value)}
                      placeholder="e.g. U.S. Bank"
                      className="w-full px-3 py-2.5 rounded-xl border border-slate-300 text-sm min-h-[44px]"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-semibold uppercase tracking-wider text-slate-500 mb-1">
                      Last 4 Digits
                    </label>
                    <input
                      type="text"
                      value={formMask}
                      onChange={(e) => setFormMask(e.target.value)}
                      placeholder="1234"
                      className="w-full px-3 py-2.5 rounded-xl border border-slate-300 text-sm min-h-[44px]"
                    />
                  </div>
                </div>
              )}

              {!editingAcc && (formClass === 'asset' || formClass === 'liability') && (
                <div>
                  <label className="block text-xs font-semibold uppercase tracking-wider text-slate-500 mb-1">
                    Opening Balance ($)
                  </label>
                  <input
                    type="text"
                    inputMode="decimal"
                    value={formOpening}
                    onChange={(e) => setFormOpening(e.target.value)}
                    placeholder="0.00 (negative for credit card balance owed)"
                    className="w-full px-3.5 py-2.5 rounded-xl border border-slate-300 text-sm tabular-nums min-h-[44px]"
                  />
                </div>
              )}

              <div className="pt-2 flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setModalOpen(false)}
                  className="px-4 py-2.5 rounded-xl border border-slate-300 text-sm font-medium min-h-[44px]"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={saving}
                  className="px-5 py-2.5 rounded-xl bg-blue-600 text-white text-sm font-semibold min-h-[44px]"
                >
                  {saving ? 'Saving…' : 'Save Account'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Calibrate Balance Modal */}
      {calibrateAcc && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/40 p-4">
          <div className="fixed inset-0" onClick={() => setCalibrateAcc(null)} />
          <div className="relative z-10 w-full max-w-sm bg-white rounded-2xl shadow-2xl p-6 space-y-4">
            <h2 className="text-lg font-semibold text-slate-900">
              Calibrate {calibrateAcc.fullName}
            </h2>
            <p className="text-xs text-slate-500">
              Creates a balancing adjustment entry against <strong>Equity:Opening Balances</strong>{' '}
              so this account matches your statement balance.
            </p>
            <form onSubmit={handleCalibrateSubmit} className="space-y-4">
              <input
                type="text"
                inputMode="decimal"
                required
                value={calibrateInput}
                onChange={(e) => setCalibrateInput(e.target.value)}
                className="w-full px-3.5 py-2.5 rounded-xl border border-slate-300 text-sm tabular-nums min-h-[44px]"
              />
              <div className="flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setCalibrateAcc(null)}
                  className="px-4 py-2 rounded-xl border border-slate-300 text-sm min-h-[44px]"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className="px-5 py-2 rounded-xl bg-blue-600 text-white text-sm font-semibold min-h-[44px]"
                >
                  Save Adjustment
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
