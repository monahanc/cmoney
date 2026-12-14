import { useCallback, useEffect, useState } from 'react';
import { Eye, Play, Plus, Power, Sparkles, Trash2, X } from 'lucide-react';
import { formatCents, formatIsoDateShort } from '@shared/format';
import type {
  AccountDto,
  CategoryDto,
  RuleDto,
  RuleMatchField,
  RuleMatchType,
  TagDto,
  TransactionDto,
} from '@shared/types';
import { CategorySelect } from '../components/CategorySelect';
import { api, type RuleRunResult } from '../lib/api';

interface RulesPageProps {
  accounts: AccountDto[];
  categories: CategoryDto[];
  tags: TagDto[];
  draftFromTx: TransactionDto | null;
  onClearDraft: () => void;
  onDataChanged: () => void;
}

export function RulesPage({
  accounts,
  categories,
  tags,
  draftFromTx,
  onClearDraft,
  onDataChanged,
}: RulesPageProps) {
  const [rules, setRules] = useState<RuleDto[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [banner, setBanner] = useState<string | null>(null);

  // Rule form state
  const [formOpen, setFormOpen] = useState(false);
  const [name, setName] = useState('');
  const [priority, setPriority] = useState('100');
  const [matchField, setMatchField] = useState<RuleMatchField>('original_payee');
  const [matchType, setMatchType] = useState<RuleMatchType>('contains');
  const [matchValue, setMatchValue] = useState('');
  const [accountId, setAccountId] = useState<string>('');
  const [setPayee, setSetPayee] = useState('');
  const [setCategoryId, setSetCategoryId] = useState<number | null>(null);
  const [setTagId, setSetTagId] = useState<string>('');
  const [setExcluded, setSetExcluded] = useState<'unchanged' | 'yes' | 'no'>('unchanged');
  const [saving, setSaving] = useState(false);

  // Run / preview state
  const [onlyUncategorized, setOnlyUncategorized] = useState(true);
  const [onlyUnreviewed, setOnlyUnreviewed] = useState(false);
  const [running, setRunning] = useState(false);
  const [previewResult, setPreviewResult] = useState<RuleRunResult | null>(null);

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

  // Pre-populate form when launched from a transaction drawer
  useEffect(() => {
    if (!draftFromTx) return;
    setName(`Auto: ${draftFromTx.payee}`);
    setPriority('100');
    setMatchField('original_payee');
    setMatchType('contains');
    setMatchValue(draftFromTx.originalPayee);
    setAccountId('');
    setSetPayee(draftFromTx.payee);
    setSetCategoryId(draftFromTx.categoryId);
    setSetTagId('');
    setSetExcluded('unchanged');
    setFormOpen(true);
    onClearDraft();
  }, [draftFromTx, onClearDraft]);

  const handleCreateRule = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setError(null);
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
        setCategoryId,
        setTagId: setTagId ? Number(setTagId) : null,
        setExcluded: setExcluded === 'unchanged' ? null : setExcluded === 'yes',
      });
      setFormOpen(false);
      setName('');
      setMatchValue('');
      setSetPayee('');
      setSetCategoryId(null);
      setSetTagId('');
      setSetExcluded('unchanged');
      await loadRules();
      setBanner('Rule created. Click "Apply Rules" to run it against existing transactions.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to create rule');
    } finally {
      setSaving(false);
    }
  };

  const handleToggleRule = async (rule: RuleDto) => {
    await api.updateRule(rule.id, { enabled: !rule.enabled });
    loadRules();
  };

  const handleDeleteRule = async (rule: RuleDto) => {
    if (!window.confirm(`Delete rule "${rule.name}"?`)) return;
    await api.deleteRule(rule.id);
    loadRules();
  };

  const handlePreview = async (ruleId?: number) => {
    setRunning(true);
    setError(null);
    try {
      const res = await api.previewRules({ ruleId, onlyUncategorized, onlyUnreviewed });
      setPreviewResult(res);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Preview failed');
    } finally {
      setRunning(false);
    }
  };

  const handleApply = async (ruleId?: number) => {
    setRunning(true);
    setError(null);
    try {
      const res = await api.applyRules({ ruleId, onlyUncategorized, onlyUnreviewed });
      setPreviewResult(null);
      setBanner(
        `Matched ${res.matchedCount} transaction${res.matchedCount === 1 ? '' : 's'} and updated ${res.updatedCount}.`,
      );
      onDataChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Apply failed');
    } finally {
      setRunning(false);
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-slate-900">
            Auto-Categorization Rules
          </h1>
          <p className="text-xs text-slate-500 mt-0.5">
            Automatically clean payee names, assign categories, and apply tags on import or on
            demand
          </p>
        </div>

        <button
          type="button"
          onClick={() => setFormOpen((v) => !v)}
          className="inline-flex items-center gap-2 px-4 py-2.5 rounded-xl bg-blue-600 text-white text-sm font-semibold hover:bg-blue-700 min-h-[44px]"
        >
          <Plus className="w-4 h-4" />
          New Rule
        </button>
      </div>

      {banner && (
        <div className="p-3.5 rounded-xl bg-emerald-50 border border-emerald-200 text-sm text-emerald-800 flex items-center justify-between">
          <span>{banner}</span>
          <button type="button" onClick={() => setBanner(null)}>
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      {error && (
        <div className="p-3.5 rounded-xl bg-rose-50 border border-rose-200 text-sm text-rose-700">
          {error}
        </div>
      )}

      {/* Batch Run Bar */}
      <div className="bg-white rounded-2xl border border-slate-200 p-4 shadow-xs flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-4 text-sm text-slate-700">
          <label className="inline-flex items-center gap-2 cursor-pointer">
            <input
              type="checkbox"
              checked={onlyUncategorized}
              onChange={(e) => setOnlyUncategorized(e.target.checked)}
              className="w-4 h-4 rounded border-slate-300 text-blue-600"
            />
            <span>Uncategorized only</span>
          </label>
          <label className="inline-flex items-center gap-2 cursor-pointer">
            <input
              type="checkbox"
              checked={onlyUnreviewed}
              onChange={(e) => setOnlyUnreviewed(e.target.checked)}
              className="w-4 h-4 rounded border-slate-300 text-blue-600"
            />
            <span>Unreviewed only</span>
          </label>
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            disabled={running || rules.length === 0}
            onClick={() => handlePreview()}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl border border-slate-300 bg-white text-slate-700 text-xs font-semibold hover:bg-slate-50 disabled:opacity-40 min-h-[40px]"
          >
            <Eye className="w-4 h-4" />
            Preview Matches
          </button>
          <button
            type="button"
            disabled={running || rules.length === 0}
            onClick={() => handleApply()}
            className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-slate-900 text-white text-xs font-semibold hover:bg-slate-800 disabled:opacity-40 min-h-[40px]"
          >
            <Play className="w-3.5 h-3.5" />
            Apply All Rules
          </button>
        </div>
      </div>

      {/* Preview Results Panel */}
      {previewResult && (
        <div className="bg-blue-50/70 border border-blue-200 rounded-2xl p-4 space-y-3">
          <div className="flex items-center justify-between">
            <div className="text-sm font-semibold text-blue-950">
              Dry-Run Preview: {previewResult.matchedCount} matching transaction
              {previewResult.matchedCount === 1 ? '' : 's'}
            </div>
            <button
              type="button"
              onClick={() => setPreviewResult(null)}
              className="p-1 rounded-lg text-blue-700 hover:bg-blue-100"
            >
              <X className="w-4 h-4" />
            </button>
          </div>

          {previewResult.sampleMatches.length === 0 ? (
            <p className="text-xs text-blue-800">
              No transactions matched with the current filter checkboxes.
            </p>
          ) : (
            <div className="bg-white rounded-xl border border-blue-200/70 divide-y divide-slate-100 max-h-64 overflow-y-auto">
              {previewResult.sampleMatches.map((m) => (
                <div
                  key={m.transactionId}
                  className="px-3.5 py-2.5 flex items-center justify-between gap-3 text-xs"
                >
                  <div className="min-w-0">
                    <div className="font-medium text-slate-900 truncate">
                      {m.payee}
                      {m.newPayee && m.newPayee !== m.payee && (
                        <span className="text-blue-600"> → {m.newPayee}</span>
                      )}
                    </div>
                    <div className="text-slate-500">
                      {formatIsoDateShort(m.date)} · Rules: {m.ruleNames.join(', ')}
                      {m.newCategory ? ` · Set category: ${m.newCategory}` : ''}
                    </div>
                  </div>
                  <span className="tabular-nums font-semibold text-slate-800 shrink-0">
                    {formatCents(m.amountCents)}
                  </span>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* New Rule Form */}
      {formOpen && (
        <form
          onSubmit={handleCreateRule}
          className="bg-white rounded-2xl border border-blue-200 p-5 shadow-sm space-y-4"
        >
          <div className="flex items-center justify-between">
            <h2 className="text-base font-semibold text-slate-900 flex items-center gap-2">
              <Sparkles className="w-4 h-4 text-blue-600" />
              Create Categorization Rule
            </h2>
            <button
              type="button"
              onClick={() => setFormOpen(false)}
              className="p-1.5 rounded-lg text-slate-400 hover:bg-slate-100"
            >
              <X className="w-5 h-5" />
            </button>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <div className="sm:col-span-2">
              <label className="block text-xs font-semibold uppercase tracking-wider text-slate-500 mb-1">
                Rule Name
              </label>
              <input
                type="text"
                required
                placeholder="e.g. Clean Crunchyroll subscription"
                value={name}
                onChange={(e) => setName(e.target.value)}
                className="w-full px-3.5 py-2.5 rounded-xl border border-slate-300 text-sm min-h-[44px]"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold uppercase tracking-wider text-slate-500 mb-1">
                Priority (lower runs first)
              </label>
              <input
                type="number"
                value={priority}
                onChange={(e) => setPriority(e.target.value)}
                className="w-full px-3.5 py-2.5 rounded-xl border border-slate-300 text-sm min-h-[44px]"
              />
            </div>
          </div>

          {/* Match Condition */}
          <div className="p-4 rounded-xl bg-slate-50 border border-slate-200 space-y-3">
            <div className="text-xs font-bold uppercase tracking-wider text-slate-500">
              When transaction matches
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <select
                value={matchField}
                onChange={(e) => setMatchField(e.target.value as RuleMatchField)}
                className="px-3 py-2.5 rounded-xl border border-slate-300 bg-white text-sm min-h-[44px]"
              >
                <option value="original_payee">Original Bank Payee</option>
                <option value="payee">Current Payee</option>
                <option value="account">Account Name</option>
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
                placeholder="Match text..."
                value={matchValue}
                onChange={(e) => setMatchValue(e.target.value)}
                className="px-3.5 py-2.5 rounded-xl border border-slate-300 bg-white text-sm min-h-[44px]"
              />
            </div>
            <div>
              <select
                value={accountId}
                onChange={(e) => setAccountId(e.target.value)}
                className="px-3 py-2 rounded-xl border border-slate-300 bg-white text-xs text-slate-700 min-h-[38px]"
              >
                <option value="">Any account</option>
                {accounts.map((a) => (
                  <option key={a.id} value={a.id}>
                    Only in: {a.name}
                  </option>
                ))}
              </select>
            </div>
          </div>

          {/* Actions */}
          <div className="p-4 rounded-xl bg-slate-50 border border-slate-200 space-y-3">
            <div className="text-xs font-bold uppercase tracking-wider text-slate-500">
              Then apply actions
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-medium text-slate-500 mb-1">
                  Set Category
                </label>
                <CategorySelect
                  categories={categories}
                  value={setCategoryId}
                  onChange={setSetCategoryId}
                  allowEmpty
                  emptyLabel="Leave category unchanged"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-500 mb-1">
                  Rename Payee (optional)
                </label>
                <input
                  type="text"
                  placeholder="e.g. Crunchyroll"
                  value={setPayee}
                  onChange={(e) => setSetPayee(e.target.value)}
                  className="w-full px-3.5 py-2.5 rounded-xl border border-slate-300 bg-white text-sm min-h-[44px]"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-500 mb-1">
                  Add Tag (optional)
                </label>
                <select
                  value={setTagId}
                  onChange={(e) => setSetTagId(e.target.value)}
                  className="w-full px-3 py-2.5 rounded-xl border border-slate-300 bg-white text-sm min-h-[44px]"
                >
                  <option value="">No tag</option>
                  {tags.map((t) => (
                    <option key={t.id} value={t.id}>
                      #{t.name}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-500 mb-1">
                  Report Exclusion
                </label>
                <select
                  value={setExcluded}
                  onChange={(e) =>
                    setSetExcluded(e.target.value as 'unchanged' | 'yes' | 'no')
                  }
                  className="w-full px-3 py-2.5 rounded-xl border border-slate-300 bg-white text-sm min-h-[44px]"
                >
                  <option value="unchanged">Leave unchanged</option>
                  <option value="yes">Exclude from reports</option>
                  <option value="no">Include in reports</option>
                </select>
              </div>
            </div>
          </div>

          <div className="flex justify-end gap-2">
            <button
              type="button"
              onClick={() => setFormOpen(false)}
              className="px-4 py-2 rounded-xl border border-slate-300 text-sm font-medium text-slate-700 min-h-[44px]"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={saving}
              className="px-5 py-2 rounded-xl bg-blue-600 text-white text-sm font-semibold hover:bg-blue-700 min-h-[44px]"
            >
              {saving ? 'Saving...' : 'Save Rule'}
            </button>
          </div>
        </form>
      )}

      {/* Rules List */}
      <div className="bg-white rounded-2xl border border-slate-200 shadow-xs divide-y divide-slate-100">
        {loading ? (
          <div className="p-8 text-center text-sm text-slate-400">Loading rules...</div>
        ) : rules.length === 0 ? (
          <div className="p-10 text-center space-y-2">
            <Sparkles className="w-8 h-8 text-slate-300 mx-auto" />
            <p className="text-sm font-medium text-slate-600">No categorization rules yet</p>
            <p className="text-xs text-slate-400">
              Create a rule above or open any transaction and tap &ldquo;Create Auto-Categorization
              Rule&rdquo;.
            </p>
          </div>
        ) : (
          rules.map((rule) => (
            <div
              key={rule.id}
              className={`p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3 ${
                rule.enabled ? '' : 'opacity-55 bg-slate-50/60'
              }`}
            >
              <div className="space-y-1 min-w-0">
                <div className="flex items-center gap-2">
                  <span className="px-2 py-0.5 rounded bg-slate-100 text-[11px] font-mono text-slate-500">
                    #{rule.priority}
                  </span>
                  <span className="font-semibold text-sm text-slate-900">{rule.name}</span>
                </div>
                <p className="text-xs text-slate-600">
                  If <span className="font-mono">{rule.matchField}</span>{' '}
                  <span className="font-semibold">{rule.matchType}</span>{' '}
                  <span className="px-1.5 py-0.5 rounded bg-slate-100 font-mono text-slate-800">
                    {rule.matchValue}
                  </span>
                  {rule.accountName && <> in {rule.accountName}</>}
                </p>
                <div className="flex flex-wrap gap-1.5 pt-0.5 text-[11px]">
                  {rule.setCategoryFullName && (
                    <span className="px-2 py-0.5 rounded-full bg-blue-50 text-blue-700 font-medium">
                      Category: {rule.setCategoryFullName}
                    </span>
                  )}
                  {rule.setPayee && (
                    <span className="px-2 py-0.5 rounded-full bg-emerald-50 text-emerald-700 font-medium">
                      Payee: {rule.setPayee}
                    </span>
                  )}
                  {rule.setTagName && (
                    <span className="px-2 py-0.5 rounded-full bg-violet-50 text-violet-700 font-medium">
                      Tag: #{rule.setTagName}
                    </span>
                  )}
                  {rule.setExcluded !== null && (
                    <span className="px-2 py-0.5 rounded-full bg-amber-50 text-amber-800 font-medium">
                      {rule.setExcluded ? 'Exclude' : 'Include'}
                    </span>
                  )}
                </div>
              </div>

              <div className="flex items-center gap-1.5 shrink-0">
                <button
                  type="button"
                  onClick={() => handlePreview(rule.id)}
                  title="Preview matches for this rule"
                  className="p-2.5 rounded-xl border border-slate-200 text-slate-600 hover:bg-slate-50"
                >
                  <Eye className="w-4 h-4" />
                </button>
                <button
                  type="button"
                  onClick={() => handleToggleRule(rule)}
                  title={rule.enabled ? 'Disable rule' : 'Enable rule'}
                  className={`p-2.5 rounded-xl border ${
                    rule.enabled
                      ? 'border-emerald-200 bg-emerald-50 text-emerald-700'
                      : 'border-slate-200 text-slate-400'
                  }`}
                >
                  <Power className="w-4 h-4" />
                </button>
                <button
                  type="button"
                  onClick={() => handleDeleteRule(rule)}
                  title="Delete rule"
                  className="p-2.5 rounded-xl border border-slate-200 text-slate-400 hover:bg-rose-50 hover:text-rose-600 hover:border-rose-200"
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
