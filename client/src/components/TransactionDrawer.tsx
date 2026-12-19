import { useEffect, useMemo, useState } from 'react';
import {
  CheckCircle2,
  Plus,
  Scale,
  Sparkles,
  Trash2,
  Users,
  X,
} from 'lucide-react';
import { formatCents, parseAmountToCents } from '@shared/format';
import type { JournalEntryDto, LedgerAccountDto, SplitInputDto, TagDto } from '@shared/types';
import { api } from '../lib/api';
import { LedgerAccountSelect } from './LedgerAccountSelect';

interface TransactionDrawerProps {
  entry: JournalEntryDto | null;
  accounts: LedgerAccountDto[];
  tags: TagDto[];
  onClose: () => void;
  onUpdated: (entry: JournalEntryDto) => void;
  onDeleted: (id: number) => void;
  onCreateRuleFromEntry: (entry: JournalEntryDto) => void;
}

interface EditableSplitRow {
  key: string;
  accountId: number | null;
  debitInput: string;
  creditInput: string;
  memo: string;
}

let nextSplitRowKey = 1;
function makeKey(): string {
  return `s-${nextSplitRowKey++}`;
}

function parseSplitCents(debitInput: string, creditInput: string): number | null {
  const dTrim = debitInput.trim();
  const cTrim = creditInput.trim();
  if (!dTrim && !cTrim) return 0;
  try {
    const d = dTrim ? Math.abs(parseAmountToCents(dTrim)) : 0;
    const c = cTrim ? Math.abs(parseAmountToCents(cTrim)) : 0;
    return d - c;
  } catch {
    return null;
  }
}

export function TransactionDrawer({
  entry,
  accounts,
  tags,
  onClose,
  onUpdated,
  onDeleted,
  onCreateRuleFromEntry,
}: TransactionDrawerProps) {
  const [description, setDescription] = useState('');
  const [date, setDate] = useState('');
  const [notes, setNotes] = useState('');
  const [isReviewed, setIsReviewed] = useState(false);
  const [selectedTagIds, setSelectedTagIds] = useState<number[]>([]);
  const [splitRows, setSplitRows] = useState<EditableSplitRow[]>([]);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!entry) return;
    setDescription(entry.description);
    setDate(entry.date);
    setNotes(entry.notes ?? '');
    setIsReviewed(entry.isReviewed);
    setSelectedTagIds(entry.tags.map((t) => t.id));
    setSplitRows(
      entry.splits.map((s) => ({
        key: makeKey(),
        accountId: s.accountId,
        debitInput: s.amountCents > 0 ? (s.amountCents / 100).toFixed(2) : '',
        creditInput: s.amountCents < 0 ? (Math.abs(s.amountCents) / 100).toFixed(2) : '',
        memo: s.memo ?? '',
      })),
    );
    setError(null);
  }, [entry]);

  useEffect(() => {
    if (!entry) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [entry, onClose]);

  const balanceInfo = useMemo(() => {
    let sum = 0;
    let totalDebits = 0;
    let totalCredits = 0;
    let invalid = false;
    for (const row of splitRows) {
      const c = parseSplitCents(row.debitInput, row.creditInput);
      if (c === null) {
        invalid = true;
        continue;
      }
      sum += c;
      if (c > 0) totalDebits += c;
      else if (c < 0) totalCredits += -c;
    }
    return { sum, totalDebits, totalCredits, invalid };
  }, [splitRows]);

  const reimbursableAccount = useMemo(
    () =>
      accounts.find((a) => a.subtype === 'receivable') ??
      accounts.find((a) => a.fullName.toLowerCase().includes('reimbursable')) ??
      null,
    [accounts],
  );

  const imbalanceAccount = useMemo(
    () => accounts.find((a) => a.subtype === 'imbalance') ?? null,
    [accounts],
  );

  if (!entry) return null;

  const toggleTag = (tagId: number) => {
    setSelectedTagIds((prev) =>
      prev.includes(tagId) ? prev.filter((id) => id !== tagId) : [...prev, tagId],
    );
  };

  const updateRow = (key: string, patch: Partial<EditableSplitRow>) => {
    setSplitRows((prev) => prev.map((r) => (r.key === key ? { ...r, ...patch } : r)));
  };

  const addSplitRow = (presetCents = 0, accountId: number | null = null, memo = '') => {
    setSplitRows((prev) => [
      ...prev,
      {
        key: makeKey(),
        accountId,
        debitInput: presetCents > 0 ? (presetCents / 100).toFixed(2) : '',
        creditInput: presetCents < 0 ? (Math.abs(presetCents) / 100).toFixed(2) : '',
        memo,
      },
    ]);
  };

  const removeSplitRow = (key: string) => {
    setSplitRows((prev) => (prev.length <= 2 ? prev : prev.filter((r) => r.key !== key)));
  };

  const handleAddBalancingSplit = () => {
    if (balanceInfo.invalid || balanceInfo.sum === 0) return;
    addSplitRow(-balanceInfo.sum, imbalanceAccount?.id ?? null);
  };

  // One-tap group reimbursable split (e.g. 4 friends go out to dinner)
  const canQuickSplitGroup =
    splitRows.length === 2 &&
    reimbursableAccount !== null &&
    !balanceInfo.invalid &&
    balanceInfo.sum === 0 &&
    balanceInfo.totalDebits > 0;

  const handleGroupSplit = (ways: number) => {
    if (!canQuickSplitGroup || !reimbursableAccount) return;
    // Find the Debit (expense) split and Credit (bank/card) split
    const debitIdx = splitRows.findIndex((r) => {
      const c = parseSplitCents(r.debitInput, r.creditInput);
      return c !== null && c > 0;
    });
    if (debitIdx < 0) return;
    const totalCents = parseSplitCents(splitRows[debitIdx].debitInput, splitRows[debitIdx].creditInput)!;
    const myShareCents = Math.round(totalCents / ways);
    const owedCents = totalCents - myShareCents;

    setSplitRows((prev) => {
      const next = prev.map((r, idx) =>
        idx === debitIdx
          ? { ...r, debitInput: (myShareCents / 100).toFixed(2), creditInput: '', memo: `My 1/${ways} share` }
          : r,
      );
      next.push({
        key: makeKey(),
        accountId: reimbursableAccount.id,
        debitInput: (owedCents / 100).toFixed(2),
        creditInput: '',
        memo: `Reimbursable (${ways - 1}/${ways} owed)`,
      });
      return next;
    });
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);

    if (balanceInfo.invalid) {
      setError('One or more split amounts are invalid numbers.');
      return;
    }
    if (balanceInfo.sum !== 0) {
      setError(
        `Splits must balance to $0.00 (currently off by ${formatCents(Math.abs(balanceInfo.sum))}).`,
      );
      return;
    }

    const parsedSplits: SplitInputDto[] = [];
    for (const row of splitRows) {
      if (!row.accountId) {
        setError('Every split must have an account selected.');
        return;
      }
      const cents = parseSplitCents(row.debitInput, row.creditInput);
      if (cents === null) {
        setError('Invalid split amount.');
        return;
      }
      parsedSplits.push({
        accountId: row.accountId,
        amountCents: cents,
        memo: row.memo.trim() || null,
      });
    }

    setSaving(true);
    try {
      const updated = await api.updateTransaction(entry.id, {
        date,
        description: description.trim(),
        notes: notes.trim() || null,
        isReviewed,
        splits: parsedSplits,
        tagIds: selectedTagIds,
      });
      onUpdated(updated);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save changes');
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = async () => {
    if (!confirm('Delete this journal entry and all its splits permanently?')) return;
    setSaving(true);
    try {
      await api.deleteTransaction(entry.id);
      onDeleted(entry.id);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to delete entry');
      setSaving(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex justify-end bg-slate-950/40 backdrop-blur-[1px]">
      <div className="fixed inset-0" onClick={onClose} />
      <div className="relative z-10 w-full max-w-xl bg-white h-dvh shadow-2xl flex flex-col overflow-hidden">
        <div className="px-6 pb-4 safe-top border-b border-slate-200 flex items-center justify-between bg-slate-50/70">
          <div className="min-w-0">
            <h2 className="text-lg font-semibold text-slate-900">Edit Journal Entry</h2>
            <p className="text-xs text-slate-500 mt-0.5 truncate max-w-sm">
              Original: {entry.originalDescription}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-2 rounded-xl text-slate-500 hover:bg-slate-200/70 min-w-[44px] min-h-[44px] flex items-center justify-center shrink-0"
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

          {/* Description & Date */}
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <div className="sm:col-span-2">
              <label className="block text-xs font-semibold uppercase tracking-wider text-slate-500 mb-1.5">
                Description / Payee
              </label>
              <input
                type="text"
                required
                value={description}
                onChange={(e) => setDescription(e.target.value)}
                className="w-full px-3.5 py-2.5 rounded-xl border border-slate-300 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500 min-h-[44px]"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold uppercase tracking-wider text-slate-500 mb-1.5">
                Date
              </label>
              <input
                type="date"
                required
                value={date}
                onChange={(e) => setDate(e.target.value)}
                className="w-full px-3 py-2.5 rounded-xl border border-slate-300 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500 min-h-[44px]"
              />
            </div>
          </div>

          {/* Splits Section (GnuCash Double-Entry) */}
          <div className="space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Scale className="w-4 h-4 text-slate-500" />
                <span className="text-xs font-semibold uppercase tracking-wider text-slate-600">
                  Splits ({splitRows.length})
                </span>
              </div>

              {balanceInfo.invalid ? (
                <span className="text-xs font-semibold px-2.5 py-1 rounded-full bg-rose-100 text-rose-700">
                  Invalid amount
                </span>
              ) : balanceInfo.sum === 0 ? (
                <span className="text-xs font-semibold px-2.5 py-1 rounded-full bg-emerald-100 text-emerald-700 tabular-nums">
                  Balanced · {formatCents(balanceInfo.totalDebits)}
                </span>
              ) : (
                <button
                  type="button"
                  onClick={handleAddBalancingSplit}
                  className="text-xs font-semibold px-2.5 py-1 rounded-full bg-amber-100 text-amber-800 hover:bg-amber-200 tabular-nums"
                >
                  Off by {formatCents(Math.abs(balanceInfo.sum))} · + Balance split
                </button>
              )}
            </div>

            {/* Quick Reimbursable Split helper */}
            {canQuickSplitGroup && (
              <div className="flex flex-wrap items-center gap-2 rounded-xl bg-cyan-50/70 border border-cyan-200/80 px-3 py-2">
                <span className="inline-flex items-center gap-1.5 text-xs font-medium text-cyan-900">
                  <Users className="w-3.5 h-3.5 text-cyan-700" />
                  Split with friends → {reimbursableAccount.fullName}:
                </span>
                <div className="flex items-center gap-1.5">
                  {[2, 3, 4].map((ways) => (
                    <button
                      key={ways}
                      type="button"
                      onClick={() => handleGroupSplit(ways)}
                      className="px-2.5 py-1 rounded-lg bg-white border border-cyan-300 text-xs font-semibold text-cyan-800 hover:bg-cyan-100 min-h-[32px]"
                    >
                      ÷ {ways}
                    </button>
                  ))}
                </div>
              </div>
            )}

            <div className="space-y-2.5">
              {splitRows.map((row, idx) => (
                <div
                  key={row.key}
                  className="rounded-xl border border-slate-200 bg-slate-50/60 p-3 space-y-2"
                >
                  <div className="flex items-center gap-2">
                    <div className="flex-1 min-w-0">
                      <LedgerAccountSelect
                        accounts={accounts}
                        value={row.accountId ?? ''}
                        onChange={(id) => updateRow(row.key, { accountId: id })}
                        ariaLabel={`Split ${idx + 1} account`}
                      />
                    </div>
                    {splitRows.length > 2 && (
                      <button
                        type="button"
                        onClick={() => removeSplitRow(row.key)}
                        className="p-2 rounded-xl text-slate-400 hover:text-rose-600 hover:bg-rose-50 min-w-[40px] min-h-[40px] flex items-center justify-center shrink-0"
                        aria-label="Remove split"
                      >
                        <Trash2 className="w-4 h-4" />
                      </button>
                    )}
                  </div>

                  <div className="grid grid-cols-2 gap-2">
                    <div>
                      <label className="block text-[10px] font-semibold uppercase tracking-wide text-slate-500 mb-1">
                        Debit (+)
                      </label>
                      <input
                        type="text"
                        inputMode="decimal"
                        placeholder="0.00"
                        value={row.debitInput}
                        onChange={(e) =>
                          updateRow(row.key, {
                            debitInput: e.target.value,
                            creditInput: e.target.value.trim() ? '' : row.creditInput,
                          })
                        }
                        className="w-full px-3 py-2 rounded-lg border border-slate-300 bg-white text-sm tabular-nums text-right min-h-[40px]"
                      />
                    </div>
                    <div>
                      <label className="block text-[10px] font-semibold uppercase tracking-wide text-slate-500 mb-1">
                        Credit (−)
                      </label>
                      <input
                        type="text"
                        inputMode="decimal"
                        placeholder="0.00"
                        value={row.creditInput}
                        onChange={(e) =>
                          updateRow(row.key, {
                            creditInput: e.target.value,
                            debitInput: e.target.value.trim() ? '' : row.debitInput,
                          })
                        }
                        className="w-full px-3 py-2 rounded-lg border border-slate-300 bg-white text-sm tabular-nums text-right min-h-[40px]"
                      />
                    </div>
                  </div>

                  <input
                    type="text"
                    placeholder="Split memo (optional)"
                    value={row.memo}
                    onChange={(e) => updateRow(row.key, { memo: e.target.value })}
                    className="w-full px-3 py-1.5 rounded-lg border border-slate-200 bg-white text-xs text-slate-700 min-h-[36px]"
                  />
                </div>
              ))}
            </div>

            <button
              type="button"
              onClick={() => addSplitRow(-balanceInfo.sum, null)}
              className="w-full flex items-center justify-center gap-1.5 px-3 py-2.5 rounded-xl border border-dashed border-slate-300 text-xs font-semibold text-slate-600 hover:border-slate-400 hover:bg-slate-50 min-h-[42px]"
            >
              <Plus className="w-4 h-4" />
              Add Split Line
            </button>
          </div>

          {/* Reviewed Toggle */}
          <button
            type="button"
            onClick={() => setIsReviewed((v) => !v)}
            className={`w-full flex items-center justify-center gap-2 px-4 py-2.5 rounded-xl border text-sm font-medium transition-colors min-h-[44px] ${
              isReviewed
                ? 'bg-emerald-50 border-emerald-300 text-emerald-700'
                : 'bg-white border-slate-200 text-slate-600 hover:bg-slate-50'
            }`}
          >
            <CheckCircle2 className="w-4 h-4" />
            {isReviewed ? 'Reviewed' : 'Mark as Reviewed'}
          </button>

          {/* Tags */}
          {tags.length > 0 && (
            <div>
              <label className="block text-xs font-semibold uppercase tracking-wider text-slate-500 mb-1.5">
                Tags
              </label>
              <div className="flex flex-wrap gap-2">
                {tags.map((tag) => {
                  const active = selectedTagIds.includes(tag.id);
                  return (
                    <button
                      key={tag.id}
                      type="button"
                      onClick={() => toggleTag(tag.id)}
                      className={`px-3 py-1.5 rounded-full text-xs font-medium border transition-colors min-h-[36px] ${
                        active
                          ? 'bg-blue-600 border-blue-600 text-white'
                          : 'bg-white border-slate-200 text-slate-700 hover:bg-slate-50'
                      }`}
                    >
                      #{tag.name}
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          {/* Notes */}
          <div>
            <label className="block text-xs font-semibold uppercase tracking-wider text-slate-500 mb-1.5">
              Entry Notes
            </label>
            <textarea
              rows={2}
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              placeholder="Optional notes..."
              className="w-full px-3.5 py-2.5 rounded-xl border border-slate-300 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500"
            />
          </div>

          {/* Create Rule shortcut */}
          <button
            type="button"
            onClick={() => onCreateRuleFromEntry(entry)}
            className="w-full flex items-center justify-center gap-2 px-4 py-2.5 rounded-xl border border-blue-200 bg-blue-50/70 text-blue-700 text-sm font-medium hover:bg-blue-100/70 min-h-[44px]"
          >
            <Sparkles className="w-4 h-4" />
            Create Auto-Categorization Rule from Description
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
                disabled={saving || balanceInfo.invalid || balanceInfo.sum !== 0}
                className="px-5 py-2.5 rounded-xl bg-blue-600 text-white text-sm font-semibold hover:bg-blue-700 disabled:opacity-40 min-h-[44px]"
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
