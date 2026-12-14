import { useState } from 'react';
import { X } from 'lucide-react';
import { parseAmountToCents } from '@shared/format';
import type { AccountDto, CategoryDto, TransactionDto } from '@shared/types';
import { api } from '../lib/api';
import { CategorySelect } from './CategorySelect';

interface AddTransactionModalProps {
  open: boolean;
  accounts: AccountDto[];
  categories: CategoryDto[];
  onClose: () => void;
  onCreated: (tx: TransactionDto) => void;
}

export function AddTransactionModal({
  open,
  accounts,
  categories,
  onClose,
  onCreated,
}: AddTransactionModalProps) {
  const [date, setDate] = useState(() => new Date().toISOString().slice(0, 10));
  const [accountId, setAccountId] = useState<number>(() => accounts[0]?.id ?? 0);
  const [payee, setPayee] = useState('');
  const [direction, setDirection] = useState<'outflow' | 'inflow'>('outflow');
  const [amountInput, setAmountInput] = useState('');
  const [categoryId, setCategoryId] = useState<number | null>(null);
  const [notes, setNotes] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (!open) return null;

  const effectiveAccountId = accountId || accounts[0]?.id || 0;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    if (!effectiveAccountId) {
      setError('Create an account first before adding a transaction.');
      return;
    }

    let rawCents: number;
    try {
      rawCents = Math.abs(parseAmountToCents(amountInput));
    } catch {
      setError('Enter a valid amount (e.g. 24.50).');
      return;
    }

    const signedCents = direction === 'outflow' ? -rawCents : rawCents;

    setSaving(true);
    try {
      const res = await api.createTransaction({
        accountId: effectiveAccountId,
        date,
        payee: payee.trim(),
        amountCents: signedCents,
        categoryId,
        notes: notes.trim() || null,
        isReviewed: true,
      });
      setPayee('');
      setAmountInput('');
      setNotes('');
      onCreated(res.transaction);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to create transaction');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/45 p-4 backdrop-blur-[1px]">
      <div className="fixed inset-0" onClick={onClose} />
      <div className="relative z-10 w-full max-w-md rounded-2xl bg-white shadow-2xl">
        <div className="flex items-center justify-between border-b border-slate-200 px-5 py-4">
          <h2 className="text-lg font-semibold text-slate-900">Add Transaction</h2>
          <button
            type="button"
            onClick={onClose}
            className="flex h-9 w-9 items-center justify-center rounded-xl text-slate-500 hover:bg-slate-100"
          >
            <X className="h-5 w-5" />
          </button>
        </div>
        <form onSubmit={handleSubmit} className="space-y-4 p-5">
          {error && (
            <div className="rounded-xl border border-rose-200 bg-rose-50 px-3 py-2 text-sm text-rose-700">
              {error}
            </div>
          )}

          <div className="grid grid-cols-2 gap-2 rounded-xl bg-slate-100 p-1">
            <button
              type="button"
              onClick={() => setDirection('outflow')}
              className={`min-h-10 rounded-lg text-sm font-medium transition ${
                direction === 'outflow'
                  ? 'bg-white text-slate-900 shadow-xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              Expense (-)
            </button>
            <button
              type="button"
              onClick={() => setDirection('inflow')}
              className={`min-h-10 rounded-lg text-sm font-medium transition ${
                direction === 'inflow'
                  ? 'bg-white text-emerald-700 shadow-xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              Income / Refund (+)
            </button>
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="mb-1 block text-xs font-medium text-slate-500">Date</label>
              <input
                type="date"
                value={date}
                onChange={(e) => setDate(e.target.value)}
                required
                className="w-full rounded-xl border border-slate-200 px-3 py-2.5 text-sm"
              />
            </div>
            <div>
              <label className="mb-1 block text-xs font-medium text-slate-500">Amount ($)</label>
              <input
                type="text"
                inputMode="decimal"
                placeholder="0.00"
                value={amountInput}
                onChange={(e) => setAmountInput(e.target.value)}
                required
                className="tabular-nums w-full rounded-xl border border-slate-200 px-3 py-2.5 text-sm font-medium"
              />
            </div>
          </div>

          <div>
            <label className="mb-1 block text-xs font-medium text-slate-500">Payee</label>
            <input
              type="text"
              placeholder="e.g. Trader Joe's"
              value={payee}
              onChange={(e) => setPayee(e.target.value)}
              required
              className="w-full rounded-xl border border-slate-200 px-3 py-2.5 text-sm"
            />
          </div>

          <div>
            <label className="mb-1 block text-xs font-medium text-slate-500">Account</label>
            <select
              value={effectiveAccountId}
              onChange={(e) => setAccountId(Number(e.target.value))}
              className="w-full rounded-xl border border-slate-200 bg-white px-3 py-2.5 text-sm"
            >
              {accounts.map((acc) => (
                <option key={acc.id} value={acc.id}>
                  {acc.name}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label className="mb-1 block text-xs font-medium text-slate-500">Category</label>
            <CategorySelect
              categories={categories}
              value={categoryId}
              onChange={setCategoryId}
              allowEmpty
              emptyLabel="Uncategorized"
            />
          </div>

          <div>
            <label className="mb-1 block text-xs font-medium text-slate-500">Notes</label>
            <input
              type="text"
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              placeholder="Optional note"
              className="w-full rounded-xl border border-slate-200 px-3 py-2.5 text-sm"
            />
          </div>

          <div className="flex justify-end gap-2 pt-2">
            <button
              type="button"
              onClick={onClose}
              className="min-h-11 rounded-xl border border-slate-200 px-4 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={saving}
              className="min-h-11 rounded-xl bg-slate-900 px-5 py-2 text-sm font-medium text-white hover:bg-slate-800 disabled:opacity-50"
            >
              {saving ? 'Adding...' : 'Add Transaction'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
