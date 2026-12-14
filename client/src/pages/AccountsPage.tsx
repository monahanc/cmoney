import { useState } from 'react';
import {
  ArrowLeftRight,
  CreditCard,
  Eye,
  EyeOff,
  Landmark,
  Pencil,
  PiggyBank,
  Plus,
  Scale,
  TrendingUp,
  Wallet,
  X,
} from 'lucide-react';
import { formatCents, parseAmountToCents } from '@shared/format';
import type { AccountDto, AccountType } from '@shared/types';
import { api } from '../lib/api';

interface AccountsPageProps {
  accounts: AccountDto[];
  onRefresh: () => void;
  onSelectAccount: (accountId: number) => void;
}

const ACCOUNT_TYPES: Array<{ value: AccountType; label: string }> = [
  { value: 'checking', label: 'Checking' },
  { value: 'savings', label: 'Savings' },
  { value: 'credit_card', label: 'Credit Card' },
  { value: 'investment', label: 'Investment' },
  { value: 'cash', label: 'Cash' },
  { value: 'loan', label: 'Loan' },
  { value: 'other', label: 'Other' },
];

function iconFor(type: AccountType) {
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

export function AccountsPage({ accounts, onRefresh, onSelectAccount }: AccountsPageProps) {
  const [matching, setMatching] = useState(false);
  const [matchBanner, setMatchBanner] = useState<string | null>(null);
  const [showHidden, setShowHidden] = useState(false);

  const [editing, setEditing] = useState<AccountDto | null>(null);
  const [creating, setCreating] = useState(false);
  const [calibrating, setCalibrating] = useState<AccountDto | null>(null);
  const [calibrateInput, setCalibrateInput] = useState('');

  const [formName, setFormName] = useState('');
  const [formInstitution, setFormInstitution] = useState('');
  const [formType, setFormType] = useState<AccountType>('checking');
  const [formMask, setFormMask] = useState('');
  const [formNotes, setFormNotes] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const visibleAccounts = showHidden ? accounts : accounts.filter((a) => !a.isHidden);

  const assetsCents = accounts
    .filter(
      (a) => !a.isHidden && ['checking', 'savings', 'investment', 'cash'].includes(a.accountType),
    )
    .reduce((sum, a) => sum + a.balanceCents, 0);

  const liabilitiesCents = accounts
    .filter((a) => !a.isHidden && ['credit_card', 'loan'].includes(a.accountType))
    .reduce((sum, a) => sum + a.balanceCents, 0);

  const netWorthCents = assetsCents + liabilitiesCents;

  const openEdit = (acc: AccountDto) => {
    setEditing(acc);
    setCreating(false);
    setFormName(acc.name);
    setFormInstitution(acc.institution ?? '');
    setFormType(acc.accountType);
    setFormMask(acc.mask ?? '');
    setFormNotes(acc.notes ?? '');
    setError(null);
  };

  const openCreate = () => {
    setEditing(null);
    setCreating(true);
    setFormName('');
    setFormInstitution('');
    setFormType('checking');
    setFormMask('');
    setFormNotes('');
    setError(null);
  };

  const handleSaveAccount = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setError(null);
    try {
      if (editing) {
        await api.updateAccount(editing.id, {
          name: formName.trim(),
          institution: formInstitution.trim() || null,
          accountType: formType,
          mask: formMask.trim() || null,
          notes: formNotes.trim() || null,
        });
      } else {
        await api.createAccount({
          name: formName.trim(),
          institution: formInstitution.trim() || null,
          accountType: formType,
          mask: formMask.trim() || null,
          notes: formNotes.trim() || null,
        });
      }
      setEditing(null);
      setCreating(false);
      onRefresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save account');
    } finally {
      setSaving(false);
    }
  };

  const handleCalibrate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!calibrating) return;
    setError(null);
    let desiredCents: number;
    try {
      desiredCents = parseAmountToCents(calibrateInput);
    } catch {
      setError('Enter a valid balance (e.g. 5420.18 or -1240.50 for a credit card owed balance).');
      return;
    }
    setSaving(true);
    try {
      await api.calibrateAccountBalance(calibrating.id, desiredCents);
      setCalibrating(null);
      onRefresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Calibration failed');
    } finally {
      setSaving(false);
    }
  };

  const handleToggleHidden = async (acc: AccountDto) => {
    await api.updateAccount(acc.id, { isHidden: !acc.isHidden });
    onRefresh();
  };

  const handleAutoMatch = async () => {
    setMatching(true);
    setMatchBanner(null);
    try {
      const res = await api.autoMatchTransfers();
      setMatchBanner(
        res.matchedPairs > 0
          ? `Linked ${res.matchedPairs} new cross-account transfer pair${res.matchedPairs === 1 ? '' : 's'}.`
          : 'All eligible cross-account transfers are already matched.',
      );
      onRefresh();
    } finally {
      setMatching(false);
    }
  };

  // Group accounts by type
  const grouped = ACCOUNT_TYPES.map((t) => ({
    ...t,
    items: visibleAccounts.filter((a) => a.accountType === t.value),
  })).filter((g) => g.items.length > 0);

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-slate-900">Accounts</h1>
          <p className="text-sm text-slate-500">
            Track balances across checking, savings, credit cards, and calibrate starting anchors.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            disabled={matching}
            onClick={handleAutoMatch}
            className="flex min-h-11 items-center gap-2 rounded-xl border border-slate-200 bg-white px-4 text-sm font-medium text-slate-700 hover:bg-slate-50"
          >
            <ArrowLeftRight className="h-4 w-4" />
            {matching ? 'Matching...' : 'Auto-Match Transfers'}
          </button>
          <button
            type="button"
            onClick={openCreate}
            className="flex min-h-11 items-center gap-2 rounded-xl bg-slate-900 px-4 text-sm font-semibold text-white hover:bg-slate-800"
          >
            <Plus className="h-4 w-4" />
            Add Account
          </button>
        </div>
      </div>

      {matchBanner && (
        <div className="rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-800">
          {matchBanner}
        </div>
      )}

      {/* Summary Cards */}
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
        <div className="rounded-2xl border border-slate-200 bg-white p-4 shadow-2xs">
          <span className="text-xs font-semibold uppercase tracking-wide text-slate-500">
            Cash &amp; Assets
          </span>
          <p className="tabular-nums mt-2 text-2xl font-bold text-emerald-700">
            {formatCents(assetsCents)}
          </p>
        </div>
        <div className="rounded-2xl border border-slate-200 bg-white p-4 shadow-2xs">
          <span className="text-xs font-semibold uppercase tracking-wide text-slate-500">
            Credit Cards &amp; Loans
          </span>
          <p className="tabular-nums mt-2 text-2xl font-bold text-slate-900">
            {formatCents(liabilitiesCents)}
          </p>
        </div>
        <div className="rounded-2xl border border-slate-200 bg-white p-4 shadow-2xs">
          <span className="text-xs font-semibold uppercase tracking-wide text-slate-500">
            Net Ledger Balance
          </span>
          <p
            className={`tabular-nums mt-2 text-2xl font-bold ${
              netWorthCents >= 0 ? 'text-emerald-700' : 'text-rose-600'
            }`}
          >
            {formatCents(netWorthCents)}
          </p>
          <p className="mt-1 text-xs text-slate-400">
            Use “Calibrate” on each account to set its exact current bank balance.
          </p>
        </div>
      </div>

      {/* Show Hidden Toggle */}
      {accounts.some((a) => a.isHidden) && (
        <div className="flex justify-end">
          <button
            type="button"
            onClick={() => setShowHidden((v) => !v)}
            className="text-xs font-medium text-slate-500 hover:text-slate-900"
          >
            {showHidden ? 'Hide archived accounts' : 'Show hidden accounts'}
          </button>
        </div>
      )}

      {/* Grouped Account Lists */}
      {grouped.length === 0 ? (
        <div className="rounded-2xl border border-dashed border-slate-300 bg-white p-12 text-center text-sm text-slate-500">
          No accounts yet. Import a Simplifi CSV or click “Add Account”.
        </div>
      ) : (
        <div className="space-y-6">
          {grouped.map((group) => {
            const subtotal = group.items.reduce((s, a) => s + a.balanceCents, 0);
            return (
              <section key={group.value} className="space-y-2.5">
                <div className="flex items-center justify-between px-1">
                  <h2 className="text-xs font-semibold uppercase tracking-wider text-slate-500">
                    {group.label} ({group.items.length})
                  </h2>
                  <span className="tabular-nums text-xs font-semibold text-slate-600">
                    {formatCents(subtotal)}
                  </span>
                </div>

                <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
                  {group.items.map((acc) => (
                    <div
                      key={acc.id}
                      className={`rounded-2xl border bg-white p-4 shadow-2xs transition ${
                        acc.isHidden ? 'border-slate-200/70 opacity-60' : 'border-slate-200'
                      }`}
                    >
                      <div className="flex items-start justify-between gap-3">
                        <button
                          type="button"
                          onClick={() => onSelectAccount(acc.id)}
                          className="flex min-w-0 items-center gap-3 text-left"
                        >
                          <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-slate-50 ring-1 ring-slate-200">
                            {iconFor(acc.accountType)}
                          </div>
                          <div className="min-w-0">
                            <p className="truncate text-base font-semibold text-slate-900 hover:text-blue-600">
                              {acc.name}
                            </p>
                            <p className="text-xs text-slate-500">
                              {[acc.institution, acc.mask ? `••${acc.mask}` : null]
                                .filter(Boolean)
                                .join(' · ') || group.label}
                              {' · '}
                              {acc.transactionCount.toLocaleString()} txns
                            </p>
                          </div>
                        </button>
                        <div className="text-right">
                          <p
                            className={`tabular-nums text-lg font-bold ${
                              acc.balanceCents < 0 ? 'text-slate-900' : 'text-emerald-700'
                            }`}
                          >
                            {formatCents(acc.balanceCents)}
                          </p>
                          {acc.lastTransactionDate && (
                            <p className="text-[11px] text-slate-400">
                              Last {acc.lastTransactionDate}
                            </p>
                          )}
                        </div>
                      </div>

                      <div className="mt-4 flex flex-wrap items-center gap-2 border-t border-slate-100 pt-3">
                        <button
                          type="button"
                          onClick={() => {
                            setCalibrating(acc);
                            setCalibrateInput((acc.balanceCents / 100).toFixed(2));
                            setError(null);
                          }}
                          className="flex min-h-9 items-center gap-1.5 rounded-lg border border-slate-200 px-3 text-xs font-medium text-slate-700 hover:bg-slate-50"
                        >
                          <Scale className="h-3.5 w-3.5" />
                          Calibrate Balance
                        </button>
                        <button
                          type="button"
                          onClick={() => openEdit(acc)}
                          className="flex min-h-9 items-center gap-1.5 rounded-lg border border-slate-200 px-3 text-xs font-medium text-slate-700 hover:bg-slate-50"
                        >
                          <Pencil className="h-3.5 w-3.5" />
                          Edit
                        </button>
                        <button
                          type="button"
                          onClick={() => handleToggleHidden(acc)}
                          className="ml-auto flex min-h-9 items-center gap-1 rounded-lg px-2.5 text-xs text-slate-500 hover:bg-slate-100"
                        >
                          {acc.isHidden ? (
                            <>
                              <Eye className="h-3.5 w-3.5" /> Show
                            </>
                          ) : (
                            <>
                              <EyeOff className="h-3.5 w-3.5" /> Hide
                            </>
                          )}
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              </section>
            );
          })}
        </div>
      )}

      {/* Create / Edit Account Modal */}
      {(creating || editing) && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/45 p-4">
          <div
            className="fixed inset-0"
            onClick={() => {
              setCreating(false);
              setEditing(null);
            }}
          />
          <div className="relative z-10 w-full max-w-md rounded-2xl bg-white shadow-2xl">
            <div className="flex items-center justify-between border-b border-slate-200 px-5 py-4">
              <h2 className="text-lg font-semibold text-slate-900">
                {editing ? 'Edit Account' : 'Add Account'}
              </h2>
              <button
                type="button"
                onClick={() => {
                  setCreating(false);
                  setEditing(null);
                }}
                className="flex h-9 w-9 items-center justify-center rounded-xl text-slate-500 hover:bg-slate-100"
              >
                <X className="h-5 w-5" />
              </button>
            </div>
            <form onSubmit={handleSaveAccount} className="space-y-4 p-5">
              {error && (
                <div className="rounded-xl border border-rose-200 bg-rose-50 px-3 py-2 text-sm text-rose-700">
                  {error}
                </div>
              )}
              <div>
                <label className="mb-1 block text-xs font-medium text-slate-500">Account Name</label>
                <input
                  type="text"
                  value={formName}
                  onChange={(e) => setFormName(e.target.value)}
                  required
                  className="w-full rounded-xl border border-slate-200 px-3 py-2.5 text-sm"
                />
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="mb-1 block text-xs font-medium text-slate-500">Type</label>
                  <select
                    value={formType}
                    onChange={(e) => setFormType(e.target.value as AccountType)}
                    className="w-full rounded-xl border border-slate-200 bg-white px-3 py-2.5 text-sm"
                  >
                    {ACCOUNT_TYPES.map((t) => (
                      <option key={t.value} value={t.value}>
                        {t.label}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="mb-1 block text-xs font-medium text-slate-500">
                    Last 4 Digits
                  </label>
                  <input
                    type="text"
                    maxLength={8}
                    placeholder="e.g. 9985"
                    value={formMask}
                    onChange={(e) => setFormMask(e.target.value)}
                    className="w-full rounded-xl border border-slate-200 px-3 py-2.5 text-sm"
                  />
                </div>
              </div>
              <div>
                <label className="mb-1 block text-xs font-medium text-slate-500">Institution</label>
                <input
                  type="text"
                  placeholder="e.g. Chase, Citi, U.S. Bank"
                  value={formInstitution}
                  onChange={(e) => setFormInstitution(e.target.value)}
                  className="w-full rounded-xl border border-slate-200 px-3 py-2.5 text-sm"
                />
              </div>
              <div>
                <label className="mb-1 block text-xs font-medium text-slate-500">Notes</label>
                <textarea
                  rows={2}
                  value={formNotes}
                  onChange={(e) => setFormNotes(e.target.value)}
                  className="w-full rounded-xl border border-slate-200 px-3 py-2.5 text-sm"
                />
              </div>
              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => {
                    setCreating(false);
                    setEditing(null);
                  }}
                  className="min-h-11 rounded-xl border border-slate-200 px-4 text-sm font-medium text-slate-700"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={saving}
                  className="min-h-11 rounded-xl bg-slate-900 px-5 text-sm font-semibold text-white hover:bg-slate-800"
                >
                  {saving ? 'Saving...' : 'Save'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Calibrate Balance Modal */}
      {calibrating && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/45 p-4">
          <div className="fixed inset-0" onClick={() => setCalibrating(null)} />
          <div className="relative z-10 w-full max-w-md rounded-2xl bg-white shadow-2xl">
            <div className="flex items-center justify-between border-b border-slate-200 px-5 py-4">
              <h2 className="text-lg font-semibold text-slate-900">Calibrate Current Balance</h2>
              <button
                type="button"
                onClick={() => setCalibrating(null)}
                className="flex h-9 w-9 items-center justify-center rounded-xl text-slate-500 hover:bg-slate-100"
              >
                <X className="h-5 w-5" />
              </button>
            </div>
            <form onSubmit={handleCalibrate} className="space-y-4 p-5">
              <p className="text-sm text-slate-600">
                Enter the actual current balance shown by your bank for{' '}
                <strong>{calibrating.name}</strong>. Use a negative number for credit card balances
                owed (e.g. <code>-1250.40</code>). cmoney will automatically adjust the opening
                balance offset without altering any transactions.
              </p>
              {error && (
                <div className="rounded-xl border border-rose-200 bg-rose-50 px-3 py-2 text-sm text-rose-700">
                  {error}
                </div>
              )}
              <div>
                <label className="mb-1 block text-xs font-medium text-slate-500">
                  Current Real Balance ($)
                </label>
                <input
                  type="text"
                  inputMode="decimal"
                  value={calibrateInput}
                  onChange={(e) => setCalibrateInput(e.target.value)}
                  required
                  className="tabular-nums w-full rounded-xl border border-slate-200 px-3 py-2.5 text-base font-semibold"
                />
              </div>
              <div className="flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setCalibrating(null)}
                  className="min-h-11 rounded-xl border border-slate-200 px-4 text-sm font-medium text-slate-700"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={saving}
                  className="min-h-11 rounded-xl bg-slate-900 px-5 text-sm font-semibold text-white hover:bg-slate-800"
                >
                  {saving ? 'Updating...' : 'Set Balance'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
