import { useCallback, useEffect, useState } from 'react';
import { Eye, Play, Plus, Power, Sparkles, Trash2, X } from 'lucide-react';
import type {
  JournalEntryDto,
  LedgerAccountDto,
  RuleDto,
  RuleMatchField,
  RuleMatchType,
  TagDto,
} from '@shared/types';
import { LedgerAccountSelect } from '../components/LedgerAccountSelect';
import { api } from '../lib/api';

interface RulesPageProps {
  accounts: LedgerAccountDto[];
  tags: TagDto[];
  draftFromEntry: JournalEntryDto | null;
  onClearDraft: () => void;
  onDataChanged: () => void;
}

export function RulesPage({
  accounts,
  tags,
  draftFromEntry,
  onClearDraft,
  onDataChanged,
}: RulesPageProps) {
  const [rules, setRules] = useState<RuleDto[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [banner, setBanner] = useState<string | null>(null);

  const [formOpen, setFormOpen] = useState(false);
  const [name, setName] = useState('');
  const [priority, setPriority] = useState('100');
  const [matchField, setMatchField] = useState<RuleMatchField>('original_payee');
  const [matchType, setMatchType] = useState<RuleMatchType>('contains');
  const [matchValue, setMatchValue] = useState('');
  const [accountId, setAccountId] = useState<string>('');
  const [setPayee, setSetPayee] = useState('');
  const [setOffsetAccountId, setSetOffsetAccountId] = useState<number | null>(null);
  const [setTagId, setSetTagId] = useState<string>('');
  const [saving, setSaving] = useState(false);

  const [onlyUncategorized, setOnlyUncategorized] = useState(true);
  const [onlyUnreviewed, setOnlyUnreviewed] = useState(false);
  const [running, setRunning] = useState(false);
  const [previewCount, setPreviewCount] = useState<{ matchedCount: number; updatedCount: number } | null>(null);

  const balanceSheetAccounts = accounts.filter(
    (a) => a.accountClass === 'asset' || a.accountClass === 'liability',
  );

  const loadRules = useCallback(async () => {
    setLoading(true);
    try {
      const res = await api.listRules();
      setRules(res.rules);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load rules');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadRules();
  }, [loadRules]);

  useEffect(() => {
    if (!draftFromEntry) return;
    setName(`Auto: ${draftFromEntry.description}`);
    setPriority('100');
    setMatchField('original_payee');
    setMatchType('contains');
    setMatchValue(draftFromEntry.originalDescription);
    setAccountId('');
    setSetPayee(draftFromEntry.description);
    setSetOffsetAccountId(draftFromEntry.offsetAccountId);
    setSetTagId('');
    setFormOpen(true);
    onClearDraft();
  }, [draftFromEntry, onClearDraft]);

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setSaving(true);
    try {
      await api.createRule({
        name: name.trim(),
        priority: Number(priority) || 100,
        enabled: true,
        matchField,
        matchType,
        matchValue: matchValue.trim(),
        accountId: accountId ? Number(accountId) : null,
        setPayee: setPayee.trim() || null,
        setOffsetAccountId: setOffsetAccountId ?? null,
        setTagId: setTagId ? Number(setTagId) : null,
      });
      setFormOpen(false);
      setName('');
      setMatchValue('');
      setSetPayee('');
      setSetOffsetAccountId(null);
      setSetTagId('');
      await loadRules();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to create rule');
    } finally {
      setSaving(false);
    }
  };

  const toggleRule = async (rule: RuleDto) => {
    await api.updateRule(rule.id, { enabled: !rule.enabled });
    await loadRules();
  };

  const deleteRule = async (rule: RuleDto) => {
    if (!confirm(`Delete rule "${rule.name}"?`)) return;
    await api.deleteRule(rule.id);
    await loadRules();
  };

  const handleRun = async (dryRun: boolean, ruleId?: number) => {
    setRunning(true);
    setError(null);
    setBanner(null);
    try {
      const res = dryRun
        ? await api.previewRules({ ruleId, onlyUncategorized, onlyUnreviewed })
        : await api.applyRules({ ruleId, onlyUncategorized, onlyUnreviewed });
      if (dryRun) {
        setPreviewCount(res);
      } else {
        setPreviewCount(null);
        setBanner(`Applied rules: ${res.matchedCount} matched, ${res.updatedCount} updated.`);
        onDataChanged();
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to run rules');
    } finally {
      setRunning(false);
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-slate-900">Auto-Categorization Rules</h1>
          <p className="text-sm text-slate-500 mt-0.5">
            Automatically rename payees and assign offset ledger accounts on import or retroactively.
          </p>
        </div>
        <button
          type="button"
          onClick={() => setFormOpen((v) => !v)}
          className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-blue-600 text-white hover:bg-blue-700 text-sm font-semibold min-h-[44px]"
        >
          {formOpen ? <X className="w-4 h-4" /> : <Plus className="w-4 h-4" />}
          {formOpen ? 'Close Form' : 'New Rule'}
        </button>
      </div>

      {error && (
        <div className="p-3.5 rounded-2xl bg-rose-50 border border-rose-200 text-sm text-rose-700">
          {error}
        </div>
      )}
      {banner && (
        <div className="p-3.5 rounded-2xl bg-emerald-50 border border-emerald-200 text-sm text-emerald-800">
          {banner}
        </div>
      )}

      {formOpen && (
        <form
          onSubmit={handleCreate}
          className="bg-white rounded-2xl border border-slate-200 p-5 shadow-2xs space-y-4"
        >
          <div className="grid grid-cols-1 sm:grid-cols-4 gap-3">
            <div className="sm:col-span-3">
              <label className="block text-xs font-semibold uppercase tracking-wider text-slate-500 mb-1">
                Rule Name
              </label>
              <input
                type="text"
                required
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="e.g. Trader Joe's → Groceries"
                className="w-full px-3.5 py-2.5 rounded-xl border border-slate-300 text-sm min-h-[44px]"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold uppercase tracking-wider text-slate-500 mb-1">
                Priority
              </label>
              <input
                type="number"
                value={priority}
                onChange={(e) => setPriority(e.target.value)}
                className="w-full px-3.5 py-2.5 rounded-xl border border-slate-300 text-sm tabular-nums min-h-[44px]"
              />
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <select
              value={matchField}
              onChange={(e) => setMatchField(e.target.value as RuleMatchField)}
              className="px-3 py-2.5 rounded-xl border border-slate-300 bg-white text-sm min-h-[44px]"
            >
              <option value="original_payee">Raw description</option>
              <option value="payee">Description</option>
              <option value="account">Account name</option>
              <option value="notes">Notes</option>
            </select>
            <select
              value={matchType}
              onChange={(e) => setMatchType(e.target.value as RuleMatchType)}
              className="px-3 py-2.5 rounded-xl border border-slate-300 bg-white text-sm min-h-[44px]"
            >
              <option value="contains">Contains</option>
              <option value="starts_with">Starts with</option>
              <option value="exact">Exact match</option>
              <option value="regex">Regex</option>
            </select>
            <input
              type="text"
              required
              value={matchValue}
              onChange={(e) => setMatchValue(e.target.value)}
              placeholder="Match text…"
              className="px-3.5 py-2.5 rounded-xl border border-slate-300 text-sm min-h-[44px]"
            />
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
            <select
              value={accountId}
              onChange={(e) => setAccountId(e.target.value)}
              className="px-3 py-2.5 rounded-xl border border-slate-300 bg-white text-sm min-h-[44px]"
            >
              <option value="">Any account</option>
              {balanceSheetAccounts.map((a) => (
                <option key={a.id} value={a.id}>
                  {a.fullName}
                </option>
              ))}
            </select>

            <input
              type="text"
              value={setPayee}
              onChange={(e) => setSetPayee(e.target.value)}
              placeholder="Rename description (optional)"
              className="px-3.5 py-2.5 rounded-xl border border-slate-300 text-sm min-h-[44px]"
            />

            <LedgerAccountSelect
              accounts={accounts}
              value={setOffsetAccountId ?? ''}
              onChange={setSetOffsetAccountId}
              placeholder="Set offset account…"
              excludeSystem
            />

            <select
              value={setTagId}
              onChange={(e) => setSetTagId(e.target.value)}
              className="px-3 py-2.5 rounded-xl border border-slate-300 bg-white text-sm min-h-[44px]"
            >
              <option value="">Add tag (optional)</option>
              {tags.map((t) => (
                <option key={t.id} value={t.id}>
                  #{t.name}
                </option>
              ))}
            </select>
          </div>

          <div className="flex justify-end gap-2">
            <button
              type="button"
              onClick={() => setFormOpen(false)}
              className="px-4 py-2 rounded-xl border border-slate-300 text-sm font-medium min-h-[44px]"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={saving}
              className="px-5 py-2 rounded-xl bg-blue-600 text-white text-sm font-semibold min-h-[44px]"
            >
              {saving ? 'Saving…' : 'Create Rule'}
            </button>
          </div>
        </form>
      )}

      {/* Retroactive Runner */}
      <div className="bg-white rounded-2xl border border-slate-200 p-4 shadow-2xs flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-4 text-sm text-slate-700">
          <label className="inline-flex items-center gap-2">
            <input
              type="checkbox"
              checked={onlyUncategorized}
              onChange={(e) => setOnlyUncategorized(e.target.checked)}
              className="w-4 h-4 rounded"
            />
            Only imbalanced entries
          </label>
          <label className="inline-flex items-center gap-2">
            <input
              type="checkbox"
              checked={onlyUnreviewed}
              onChange={(e) => setOnlyUnreviewed(e.target.checked)}
              className="w-4 h-4 rounded"
            />
            Only unreviewed
          </label>
          {previewCount && (
            <span className="text-xs font-semibold text-blue-700 bg-blue-50 px-2.5 py-1 rounded-full">
              Preview: {previewCount.matchedCount} matched
            </span>
          )}
        </div>
        <div className="flex items-center gap-2">
          <button
            type="button"
            disabled={running}
            onClick={() => handleRun(true)}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl border border-slate-300 bg-white text-slate-700 hover:bg-slate-50 text-xs font-semibold min-h-[40px]"
          >
            <Eye className="w-4 h-4" />
            Preview All
          </button>
          <button
            type="button"
            disabled={running}
            onClick={() => handleRun(false)}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-slate-900 text-white hover:bg-slate-800 text-xs font-semibold min-h-[40px]"
          >
            <Play className="w-4 h-4" />
            Apply All Rules
          </button>
        </div>
      </div>

      {/* Rules List */}
      <div className="bg-white rounded-2xl border border-slate-200 shadow-2xs divide-y divide-slate-100">
        {loading ? (
          <div className="p-8 text-center text-sm text-slate-400">Loading rules…</div>
        ) : rules.length === 0 ? (
          <div className="p-10 text-center space-y-2">
            <Sparkles className="w-8 h-8 text-slate-300 mx-auto" />
            <p className="text-sm text-slate-500">No categorization rules yet.</p>
          </div>
        ) : (
          rules.map((r) => (
            <div key={r.id} className="p-4 flex flex-wrap items-center justify-between gap-3">
              <div className="min-w-0 space-y-1">
                <div className="flex items-center gap-2">
                  <span className="font-semibold text-sm text-slate-900">{r.name}</span>
                  <span className="text-[11px] font-mono text-slate-400">p{r.priority}</span>
                  {!r.enabled && (
                    <span className="px-2 py-0.5 rounded-full bg-slate-100 text-slate-500 text-[10px] font-semibold">
                      Paused
                    </span>
                  )}
                </div>
                <p className="text-xs text-slate-500">
                  When <strong>{r.matchField}</strong> {r.matchType}{' '}
                  <code className="px-1 py-0.5 rounded bg-slate-100 text-slate-700">
                    {r.matchValue}
                  </code>
                  {r.setOffsetAccountFullName ? (
                    <>
                      {' '}
                      → <strong>{r.setOffsetAccountFullName}</strong>
                    </>
                  ) : null}
                  {r.setPayee ? <> · rename to &ldquo;{r.setPayee}&rdquo;</> : null}
                  {r.setTagName ? <> · #{r.setTagName}</> : null}
                </p>
              </div>

              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => handleRun(false, r.id)}
                  title="Run this rule now"
                  className="p-2 rounded-lg text-slate-500 hover:text-blue-600 hover:bg-blue-50 min-w-[40px] min-h-[40px] flex items-center justify-center"
                >
                  <Play className="w-4 h-4" />
                </button>
                <button
                  type="button"
                  onClick={() => toggleRule(r)}
                  title={r.enabled ? 'Pause rule' : 'Enable rule'}
                  className={`p-2 rounded-lg min-w-[40px] min-h-[40px] flex items-center justify-center ${
                    r.enabled
                      ? 'text-emerald-600 hover:bg-emerald-50'
                      : 'text-slate-400 hover:bg-slate-100'
                  }`}
                >
                  <Power className="w-4 h-4" />
                </button>
                <button
                  type="button"
                  onClick={() => deleteRule(r)}
                  title="Delete rule"
                  className="p-2 rounded-lg text-slate-400 hover:text-rose-600 hover:bg-rose-50 min-w-[40px] min-h-[40px] flex items-center justify-center"
                >
                  <Trash2 className="w-4 h-4" />
                </button>
              </div>
            </div>
          ))
        )}
      </div>
    </div>
  );
}
