import { useMemo, useState } from 'react';
import { Plus, Trash2, X } from 'lucide-react';
import { formatCents, parseAmountToCents } from '@shared/format';
import type { JournalEntryDto, LedgerAccountDto, SplitInputDto } from '@shared/types';
import { api } from '../lib/api';
import { LedgerAccountSelect } from './LedgerAccountSelect';

interface AddTransactionModalProps {
  open: boolean;
  accounts: LedgerAccountDto[];
  defaultAccountId?: number | null;
  onClose: () => void;
  onCreated: (entry: JournalEntryDto) => void;
}

interface NewSplitRow {
  key: string;
  accountId: number | null;
  debitInput: string;
  creditInput: string;
  memo: string;
}

let keySeq = 1;
const nextKey = () => `new-${keySeq++}`;

function parseRowCents(debitInput: string, creditInput: string): number | null {
  const d = debitInput.trim();
  const c = creditInput.trim();
  if (!d && !c) return 0;
  try {
    return (d ? Math.abs(parseAmountToCents(d)) : 0) - (c ? Math.abs(parseAmountToCents(c)) : 0);
  } catch {
    return null;
  }
}

export function AddTransactionModal({
  open,
  accounts,
  defaultAccountId,
  onClose,
  onCreated,
}: AddTransactionModalProps) {
  const today = new Date().toISOString().slice(0, 10);
  const defaultBank =
    accounts.find((a) => a.id === defaultAccountId) ??
    accounts.find((a) => a.accountClass === 'asset' || a.accountClass === 'liability') ??
    null;
  const defaultExpense = accounts.find((a) => a.accountClass === 'expense') ?? null;

  const [date, setDate] = useState(today);
  const [description, setDescription] = useState('');
  const [notes, setNotes] = useState('');
  const [splits, setSplits] = useState<NewSplitRow[]>(() => [
    { key: nextKey(), accountId: defaultBank?.id ?? null, debitInput: '', creditInput: '', memo: '' },
    { key: nextKey(), accountId: defaultExpense?.id ?? null, debitInput: '', creditInput: '', memo: '' },
  ]);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const balance = useMemo(() => {
    let sum = 0;
    let totalDebits = 0;
    let invalid = false;
    for (const r of splits) {
      const c = parseRowCents(r.debitInput, r.creditInput);
      if (c === null) {
        invalid = true;
        continue;
      }
      sum += c;
      if (c > 0) totalDebits += c;
    }
    return { sum, totalDebits, invalid };
  }, [splits]);

  if (!open) return null;

  const updateRow = (key: string, patch: Partial<NewSplitRow>) => {
    setSplits((prev) => {
      const next = prev.map((r) => (r.key === key ? { ...r, ...patch } : r));
      // Auto-balance 2-row entries when typing the first row's amount
      if (next.length === 2 && (patch.debitInput !== undefined || patch.creditInput !== undefined)) {
        const editedIdx = next.findIndex((r) => r.key === key);
        const otherIdx = editedIdx === 0 ? 1 : 0;
        const c = parseRowCents(next[editedIdx].debitInput, next[editedIdx].creditInput);
        if (c !== null && c !== 0) {
          next[otherIdx] = {
            ...next[otherIdx],
            debitInput: c < 0 ? (Math.abs(c) / 100).toFixed(2) : '',
            creditInput: c > 0 ? (c / 100).toFixed(2) : '',
          };
        }
      }
      return next;
    });
  };

  const addRow = () => {
    const preset = balance.invalid ? 0 : -balance.sum;
    setSplits((prev) => [
      ...prev,
      {
        key: nextKey(),
        accountId: null,
        debitInput: preset > 0 ? (preset / 100).toFixed(2) : '',
        creditInput: preset < 0 ? (Math.abs(preset) / 100).toFixed(2) : '',
        memo: '',
      },
    ]);
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);

    if (balance.invalid || balance.sum !== 0 || balance.totalDebits === 0) {
      setError('Enter balanced non-zero Debit and Credit splits (sum must equal $0.00).');
      return;
    }

    const payloadSplits: SplitInputDto[] = [];
    for (const r of splits) {
      if (!r.accountId) {
        setError('Every split must have an account selected.');
        return;
      }
      const cents = parseRowCents(r.debitInput, r.creditInput);
      if (cents === null) {
        setError('Invalid amount.');
        return;
      }
      payloadSplits.push({
        accountId: r.accountId,
        amountCents: cents,
        memo: r.memo.trim() || null,
      });
    }

    setSaving(true);
    try {
      const created = await api.createTransaction({
        date,
        description: description.trim(),
        notes: notes.trim() || null,
        isReviewed: true,
        splits: payloadSplits,
      });
      onCreated(created);
      setDescription('');
      setNotes('');
      setSplits([
        { key: nextKey(), accountId: defaultBank?.id ?? null, debitInput: '', creditInput: '', memo: '' },
        { key: nextKey(), accountId: defaultExpense?.id ?? null, debitInput: '', creditInput: '', memo: '' },
      ]);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to create journal entry');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/40 backdrop-blur-[1px] p-4">
      <div className="fixed inset-0" onClick={onClose} />
      <div className="relative z-10 w-full max-w-lg max-h-[92dvh] bg-white rounded-2xl shadow-2xl overflow-hidden flex flex-col">
        <div className="px-6 py-4 border-b border-slate-200 flex items-center justify-between">
          <h2 className="text-lg font-semibold text-slate-900">New Journal Entry</h2>
          <button
            type="button"
            onClick={onClose}
            className="p-2 rounded-xl text-slate-500 hover:bg-slate-100 min-w-[44px] min-h-[44px] flex items-center justify-center"
            aria-label="Close"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="p-6 space-y-4 overflow-y-auto">
          {error && (
            <div className="p-3 rounded-xl bg-rose-50 border border-rose-200 text-sm text-rose-700">
              {error}
            </div>
          )}

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <div className="sm:col-span-2">
              <label className="block text-xs font-semibold uppercase tracking-wider text-slate-500 mb-1">
                Description / Payee
              </label>
              <input
                type="text"
                required
                placeholder="e.g. Trader Joe's, Dinner Split, CC Payment"
                value={description}
                onChange={(e) => setDescription(e.target.value)}
                className="w-full px-3.5 py-2.5 rounded-xl border border-slate-300 text-sm min-h-[44px]"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold uppercase tracking-wider text-slate-500 mb-1">
                Date
              </label>
              <input
                type="date"
                required
                value={date}
                onChange={(e) => setDate(e.target.value)}
                className="w-full px-3 py-2.5 rounded-xl border border-slate-300 text-sm min-h-[44px]"
              />
            </div>
          </div>

          <div className="space-y-2.5">
            <div className="flex items-center justify-between">
              <span className="text-xs font-semibold uppercase tracking-wider text-slate-500">
                Splits (Debit = +, Credit = −)
              </span>
              {balance.invalid ? (
                <span className="text-xs font-semibold text-rose-600">Invalid amount</span>
              ) : balance.sum === 0 && balance.totalDebits > 0 ? (
                <span className="text-xs font-semibold text-emerald-700 tabular-nums">
                  Balanced · {formatCents(balance.totalDebits)}
                </span>
              ) : (
                <span className="text-xs font-semibold text-amber-700 tabular-nums">
                  {balance.sum === 0
                    ? 'Enter amounts'
                    : `Off by ${formatCents(Math.abs(balance.sum))}`}
                </span>
              )}
            </div>

            {splits.map((row, idx) => (
              <div key={row.key} className="rounded-xl border border-slate-200 bg-slate-50/70 p-3 space-y-2">
                <div className="flex items-center gap-2">
                  <div className="flex-1 min-w-0">
                    <LedgerAccountSelect
                      accounts={accounts}
                      value={row.accountId ?? ''}
                      onChange={(id) => updateRow(row.key, { accountId: id })}
                      ariaLabel={`Split ${idx + 1} account`}
                    />
                  </div>
                  {splits.length > 2 && (
                    <button
                      type="button"
                      onClick={() => setSplits((prev) => prev.filter((r) => r.key !== row.key))}
                      className="p-2 rounded-xl text-slate-400 hover:text-rose-600 min-w-[40px] min-h-[40px] flex items-center justify-center"
                    >
                      <Trash2 className="w-4 h-4" />
                    </button>
                  )}
                </div>
                <div className="grid grid-cols-2 gap-2">
                  <input
                    type="text"
                    inputMode="decimal"
                    placeholder="Debit (+)"
                    value={row.debitInput}
                    onChange={(e) =>
                      updateRow(row.key, {
                        debitInput: e.target.value,
                        creditInput: e.target.value.trim() ? '' : row.creditInput,
                      })
                    }
                    className="w-full px-3 py-2 rounded-lg border border-slate-300 bg-white text-sm tabular-nums text-right min-h-[40px]"
                  />
                  <input
                    type="text"
                    inputMode="decimal"
                    placeholder="Credit (−)"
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
            ))}

            <button
              type="button"
              onClick={addRow}
              className="w-full flex items-center justify-center gap-1.5 px-3 py-2 rounded-xl border border-dashed border-slate-300 text-xs font-semibold text-slate-600 hover:bg-slate-50 min-h-[40px]"
            >
              <Plus className="w-4 h-4" />
              Add Split Line
            </button>
          </div>

          <div>
            <label className="block text-xs font-semibold uppercase tracking-wider text-slate-500 mb-1">
              Notes (optional)
            </label>
            <input
              type="text"
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              className="w-full px-3.5 py-2.5 rounded-xl border border-slate-300 text-sm min-h-[44px]"
            />
          </div>

          <div className="pt-2 flex justify-end gap-2">
            <button
              type="button"
              onClick={onClose}
              className="px-4 py-2.5 rounded-xl border border-slate-300 text-sm font-medium text-slate-700 hover:bg-slate-50 min-h-[44px]"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={saving || balance.invalid || balance.sum !== 0 || balance.totalDebits === 0}
              className="px-5 py-2.5 rounded-xl bg-blue-600 text-white text-sm font-semibold hover:bg-blue-700 disabled:opacity-40 min-h-[44px]"
            >
              {saving ? 'Adding...' : 'Add Entry'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
