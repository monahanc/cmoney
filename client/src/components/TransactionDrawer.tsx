import { useEffect, useState } from 'react';
import {
  ArrowLeftRight,
  CheckCircle2,
  EyeOff,
  Link2,
  Sparkles,
  Trash2,
  Unlink,
  X,
} from 'lucide-react';
import { formatCents, parseAmountToCents } from '@shared/format';
import type { AccountDto, CategoryDto, TagDto, TransactionDto } from '@shared/types';
import { api, type TransferCandidateDto } from '../lib/api';

interface TransactionDrawerProps {
  transaction: TransactionDto | null;
  accounts: AccountDto[];
  categories: CategoryDto[];
  tags: TagDto[];
  onClose: () => void;
  onUpdated: (tx: TransactionDto) => void;
  onDeleted: (id: number) => void;
  onCreateRuleFromTx: (tx: TransactionDto) => void;
}

export function TransactionDrawer({
  transaction,
  accounts,
  categories,
  tags,
  onClose,
  onUpdated,
  onDeleted,
  onCreateRuleFromTx,
}: TransactionDrawerProps) {
  const [payee, setPayee] = useState('');
  const [date, setDate] = useState('');
  const [amountInput, setAmountInput] = useState('');
  const [accountId, setAccountId] = useState<number>(0);
  const [categoryId, setCategoryId] = useState<string>('');
  const [isReviewed, setIsReviewed] = useState(false);
  const [isExcluded, setIsExcluded] = useState(false);
  const [isTransfer, setIsTransfer] = useState(false);
  const [notes, setNotes] = useState('');
  const [selectedTagIds, setSelectedTagIds] = useState<number[]>([]);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [candidates, setCandidates] = useState<TransferCandidateDto[]>([]);
  const [loadingCandidates, setLoadingCandidates] = useState(false);

  useEffect(() => {
    if (!transaction) return;
    setPayee(transaction.payee);
    setDate(transaction.date);
    setAmountInput((transaction.amountCents / 100).toFixed(2));
    setAccountId(transaction.accountId);
    setCategoryId(transaction.categoryId ? String(transaction.categoryId) : '');
    setIsReviewed(transaction.isReviewed);
    setIsExcluded(transaction.isExcluded);
    setIsTransfer(transaction.isTransfer);
    setNotes(transaction.notes ?? '');
    setSelectedTagIds(transaction.tags.map((t) => t.id));
    setError(null);
    setCandidates([]);

    if (!transaction.transferPeer) {
      setLoadingCandidates(true);
      api
        .getTransferCandidates(transaction.id)
        .then((res) => setCandidates(res.candidates))
        .catch(() => setCandidates([]))
        .finally(() => setLoadingCandidates(false));
    }
  }, [transaction]);

  useEffect(() => {
    if (!transaction) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [transaction, onClose]);

  if (!transaction) return null;

  const toggleTag = (tagId: number) => {
    setSelectedTagIds((prev) =>
      prev.includes(tagId) ? prev.filter((id) => id !== tagId) : [...prev, tagId],
    );
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    let amountCents: number;
    try {
      amountCents = parseAmountToCents(amountInput);
    } catch {
      setError('Enter a valid amount (e.g. -42.50 or 1200.00)');
      return;
    }

    setSaving(true);
    try {
      const res = await api.updateTransaction(transaction.id, {
        payee: payee.trim(),
        date,
        amountCents,
        accountId,
        categoryId: categoryId ? Number(categoryId) : null,
        isReviewed,
        isExcluded,
        isTransfer,
        notes: notes.trim() || null,
        tagIds: selectedTagIds,
      });
      onUpdated(res.transaction);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save transaction');
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = async () => {
    if (!window.confirm('Delete this transaction permanently?')) return;
    setSaving(true);
    try {
      await api.deleteTransaction(transaction.id);
      onDeleted(transaction.id);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to delete transaction');
      setSaving(false);
    }
  };

  const handleLinkTransfer = async (peerId: number) => {
    setSaving(true);
    try {
      const res = await api.linkTransfer(transaction.id, peerId);
      onUpdated(res.transaction);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to link transfer');
    } finally {
      setSaving(false);
    }
  };

  const handleUnlinkTransfer = async () => {
    setSaving(true);
    try {
      const res = await api.unlinkTransfer(transaction.id);
      onUpdated(res.transaction);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to unlink transfer');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex justify-end bg-slate-950/40 backdrop-blur-[1px]">
      <div className="fixed inset-0" onClick={onClose} />
      <div className="relative z-10 w-full max-w-lg bg-white h-dvh shadow-2xl flex flex-col overflow-hidden">
        <div className="px-6 pb-4 safe-top border-b border-slate-200 flex items-center justify-between bg-slate-50/70">
          <div>
            <h2 className="text-lg font-semibold text-slate-900">Edit Transaction</h2>
            <p className="text-xs text-slate-500 mt-0.5 truncate max-w-xs">
              Original: {transaction.originalPayee}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-2 rounded-xl text-slate-500 hover:bg-slate-200/70 min-w-[44px] min-h-[44px] flex items-center justify-center"
            aria-label="Close drawer"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        <form onSubmit={handleSave} className="flex-1 overflow-y-auto px-6 py-5 space-y-5">
          {error && (
            <div className="p-3 rounded-xl bg-rose-50 border border-rose-200 text-sm text-rose-700">
              {error}
            </div>
          )}

          {/* Payee */}
          <div>
            <label className="block text-xs font-semibold uppercase tracking-wider text-slate-500 mb-1.5">
              Payee
            </label>
            <input
              type="text"
              required
              value={payee}
              onChange={(e) => setPayee(e.target.value)}
              className="w-full px-3.5 py-2.5 rounded-xl border border-slate-300 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500 min-h-[44px]"
            />
          </div>

          {/* Date & Amount */}
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-semibold uppercase tracking-wider text-slate-500 mb-1.5">
                Date
              </label>
              <input
                type="date"
                required
                value={date}
                onChange={(e) => setDate(e.target.value)}
                className="w-full px-3.5 py-2.5 rounded-xl border border-slate-300 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500 min-h-[44px]"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold uppercase tracking-wider text-slate-500 mb-1.5">
                Amount ($)
              </label>
              <input
                type="text"
                inputMode="decimal"
                required
                value={amountInput}
                onChange={(e) => setAmountInput(e.target.value)}
                className="w-full px-3.5 py-2.5 rounded-xl border border-slate-300 text-sm tabular-nums font-medium focus:outline-none focus:ring-2 focus:ring-blue-500 min-h-[44px]"
              />
            </div>
          </div>

          {/* Account */}
          <div>
            <label className="block text-xs font-semibold uppercase tracking-wider text-slate-500 mb-1.5">
              Account
            </label>
            <select
              value={accountId}
              onChange={(e) => setAccountId(Number(e.target.value))}
              className="w-full px-3.5 py-2.5 rounded-xl border border-slate-300 text-sm bg-white focus:outline-none focus:ring-2 focus:ring-blue-500 min-h-[44px]"
            >
              {accounts.map((acc) => (
                <option key={acc.id} value={acc.id}>
                  {acc.name}
                </option>
              ))}
            </select>
          </div>

          {/* Category */}
          <div>
            <label className="block text-xs font-semibold uppercase tracking-wider text-slate-500 mb-1.5">
              Category
            </label>
            <select
              value={categoryId}
              onChange={(e) => setCategoryId(e.target.value)}
              className="w-full px-3.5 py-2.5 rounded-xl border border-slate-300 text-sm bg-white focus:outline-none focus:ring-2 focus:ring-blue-500 min-h-[44px]"
            >
              <option value="">Uncategorized</option>
              {categories.map((cat) => (
                <option key={cat.id} value={cat.id}>
                  {cat.fullName}
                </option>
              ))}
            </select>
          </div>

          {/* Status Toggles */}
          <div className="grid grid-cols-3 gap-2">
            <button
              type="button"
              onClick={() => setIsReviewed((v) => !v)}
              className={`flex items-center justify-center gap-1.5 px-3 py-2.5 rounded-xl border text-xs font-semibold min-h-[44px] transition-colors ${
                isReviewed
                  ? 'bg-emerald-50 border-emerald-300 text-emerald-700'
                  : 'bg-white border-slate-200 text-slate-600'
              }`}
            >
              <CheckCircle2 className="w-4 h-4" />
              {isReviewed ? 'Reviewed' : 'Unreviewed'}
            </button>

            <button
              type="button"
              onClick={() => setIsExcluded((v) => !v)}
              className={`flex items-center justify-center gap-1.5 px-3 py-2.5 rounded-xl border text-xs font-semibold min-h-[44px] transition-colors ${
                isExcluded
                  ? 'bg-amber-50 border-amber-300 text-amber-800'
                  : 'bg-white border-slate-200 text-slate-600'
              }`}
            >
              <EyeOff className="w-4 h-4" />
              {isExcluded ? 'Excluded' : 'Included'}
            </button>

            <button
              type="button"
              onClick={() => setIsTransfer((v) => !v)}
              className={`flex items-center justify-center gap-1.5 px-3 py-2.5 rounded-xl border text-xs font-semibold min-h-[44px] transition-colors ${
                isTransfer
                  ? 'bg-slate-800 border-slate-800 text-white'
                  : 'bg-white border-slate-200 text-slate-600'
              }`}
            >
              <ArrowLeftRight className="w-4 h-4" />
              Transfer
            </button>
          </div>

          {/* Tags */}
          <div>
            <label className="block text-xs font-semibold uppercase tracking-wider text-slate-500 mb-2">
              Tags
            </label>
            {tags.length === 0 ? (
              <p className="text-xs text-slate-400">
                No tags yet — create custom tags under Categories &amp; Tags.
              </p>
            ) : (
              <div className="flex flex-wrap gap-2">
                {tags.map((tag) => {
                  const active = selectedTagIds.includes(tag.id);
                  return (
                    <button
                      key={tag.id}
                      type="button"
                      onClick={() => toggleTag(tag.id)}
                      className={`px-3 py-1.5 rounded-full text-xs font-medium border transition-all min-h-[36px] flex items-center gap-1.5 ${
                        active
                          ? 'bg-slate-900 text-white border-slate-900'
                          : 'bg-white text-slate-700 border-slate-200 hover:border-slate-300'
                      }`}
                    >
                      <span
                        className="w-2 h-2 rounded-full"
                        style={{ backgroundColor: tag.color }}
                      />
                      {tag.name}
                    </button>
                  );
                })}
              </div>
            )}
          </div>

          {/* Transfer Pair Section */}
          <div className="p-3.5 rounded-xl bg-slate-50 border border-slate-200 space-y-2.5">
            <div className="text-xs font-semibold uppercase tracking-wider text-slate-500 flex items-center gap-1.5">
              <Link2 className="w-3.5 h-3.5" />
              Transfer Pair
            </div>
            {transaction.transferPeer ? (
              <div className="flex items-center justify-between gap-2 text-sm">
                <div>
                  <div className="font-medium text-slate-800">
                    Linked to {transaction.transferPeer.accountName}
                  </div>
                  <div className="text-xs text-slate-500 tabular-nums">
                    {transaction.transferPeer.date} ·{' '}
                    {formatCents(transaction.transferPeer.amountCents, { showPlus: true })}
                  </div>
                </div>
                <button
                  type="button"
                  onClick={handleUnlinkTransfer}
                  disabled={saving}
                  className="px-3 py-1.5 rounded-lg border border-slate-300 text-xs font-medium text-slate-700 hover:bg-slate-100 flex items-center gap-1"
                >
                  <Unlink className="w-3.5 h-3.5" />
                  Unlink
                </button>
              </div>
            ) : loadingCandidates ? (
              <p className="text-xs text-slate-400">Searching matching counter-transactions...</p>
            ) : candidates.length > 0 ? (
              <div className="space-y-1.5">
                <p className="text-xs text-slate-500">Possible matching legs:</p>
                {candidates.map((cand) => (
                  <div
                    key={cand.id}
                    className="flex items-center justify-between gap-2 bg-white p-2.5 rounded-lg border border-slate-200 text-xs"
                  >
                    <div className="min-w-0">
                      <div className="font-medium text-slate-800 truncate">
                        {cand.accountName} · {cand.payee}
                      </div>
                      <div className="text-slate-500 tabular-nums">
                        {cand.date} · {formatCents(cand.amountCents, { showPlus: true })}
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() => handleLinkTransfer(cand.id)}
                      disabled={saving}
                      className="shrink-0 px-2.5 py-1.5 rounded-lg bg-blue-600 text-white font-medium hover:bg-blue-700"
                    >
                      Link
                    </button>
                  </div>
                ))}
              </div>
            ) : (
              <p className="text-xs text-slate-400">
                No matching opposite-amount transaction found within ±10 days.
              </p>
            )}
          </div>

          {/* Notes */}
          <div>
            <label className="block text-xs font-semibold uppercase tracking-wider text-slate-500 mb-1.5">
              Notes
            </label>
            <textarea
              rows={3}
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              placeholder="Add personal notes, receipt details, split context..."
              className="w-full px-3.5 py-2.5 rounded-xl border border-slate-300 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500"
            />
          </div>

          {/* Quick Create Rule Button */}
          <button
            type="button"
            onClick={() => onCreateRuleFromTx(transaction)}
            className="w-full flex items-center justify-center gap-2 px-4 py-2.5 rounded-xl border border-blue-200 bg-blue-50/70 text-blue-700 text-sm font-medium hover:bg-blue-100/70 min-h-[44px]"
          >
            <Sparkles className="w-4 h-4" />
            Create Auto-Categorization Rule from Payee
          </button>

          {/* Footer Actions */}
          <div className="pt-2 pb-2 safe-bottom border-t border-slate-200 flex items-center justify-between gap-3">
            <button
              type="button"
              onClick={handleDelete}
              disabled={saving}
              className="px-3.5 py-2.5 rounded-xl text-rose-600 hover:bg-rose-50 text-sm font-medium flex items-center gap-1.5 min-h-[44px]"
            >
              <Trash2 className="w-4 h-4" />
              Delete
            </button>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={onClose}
                className="px-4 py-2.5 rounded-xl border border-slate-300 text-slate-700 text-sm font-medium hover:bg-slate-50 min-h-[44px]"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={saving}
                className="px-5 py-2.5 rounded-xl bg-blue-600 text-white text-sm font-semibold hover:bg-blue-700 disabled:opacity-50 min-h-[44px]"
              >
                {saving ? 'Saving...' : 'Save Changes'}
              </button>
            </div>
          </div>
        </form>
      </div>
    </div>
  );
}
