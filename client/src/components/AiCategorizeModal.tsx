import { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Loader2,
  RefreshCw,
  Sparkles,
  X,
} from 'lucide-react';
import { formatCents, formatIsoDateShort } from '@shared/format';
import type {
  AiCategorizeApplyResultDto,
  AiCategorizePreviewDto,
  AiCategorizeStatusDto,
  AiConfidence,
  LedgerAccountDto,
} from '@shared/types';
import { api } from '../lib/api';

interface AiCategorizeModalProps {
  open: boolean;
  accounts: LedgerAccountDto[];
  accountId?: number;
  defaultAccountId?: string;
  onClose: () => void;
  onApplied: () => void;
}

const CONFIDENCE_STYLES: Record<AiConfidence, { label: string; className: string }> = {
  high: {
    label: 'High',
    className: 'bg-emerald-50 text-emerald-700 border-emerald-200',
  },
  medium: {
    label: 'Medium',
    className: 'bg-amber-50 text-amber-800 border-amber-200',
  },
  low: {
    label: 'Low',
    className: 'bg-rose-50 text-rose-700 border-rose-200',
  },
};

export function AiCategorizeModal({
  open,
  accounts,
  accountId,
  defaultAccountId,
  onClose,
  onApplied,
}: AiCategorizeModalProps) {
  const bankingAccounts = useMemo(
    () =>
      accounts.filter(
        (a) =>
          (a.accountClass === 'asset' || a.accountClass === 'liability') &&
          a.subtype !== 'investment',
      ),
    [accounts],
  );
  const selectableCategories = useMemo(
    () => accounts.filter((a) => !a.isSystem),
    [accounts],
  );
  const effectiveDefaultAccountId = defaultAccountId ?? (accountId ? String(accountId) : '');

  const [statusInfo, setStatusInfo] = useState<AiCategorizeStatusDto | null>(null);
  const [statusLoading, setStatusLoading] = useState(false);
  const [targetAccountId, setTargetAccountId] = useState<string>('');
  const [selectedModel, setSelectedModel] = useState<string>('');

  const [preview, setPreview] = useState<AiCategorizePreviewDto | null>(null);
  const [previewBusy, setPreviewBusy] = useState(false);
  const [applyBusy, setApplyBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [applyResult, setApplyResult] = useState<AiCategorizeApplyResultDto | null>(null);

  const [selectedIds, setSelectedIds] = useState<Set<number>>(new Set());
  const [categoryOverrides, setCategoryOverrides] = useState<Record<number, number>>({});
  const [confidenceFilter, setConfidenceFilter] = useState<'all' | AiConfidence>('all');
  const [markReviewed, setMarkReviewed] = useState(false);

  useEffect(() => {
    if (!open) return;
    setPreview(null);
    setApplyResult(null);
    setError(null);
    setSelectedIds(new Set());
    setCategoryOverrides({});
    setConfidenceFilter('all');

    const defaultIsBanking =
      effectiveDefaultAccountId &&
      bankingAccounts.some((a) => String(a.id) === String(effectiveDefaultAccountId));
    setTargetAccountId(defaultIsBanking ? String(effectiveDefaultAccountId) : '');

    let cancelled = false;
    setStatusLoading(true);
    api
      .getAiCategorizeStatus()
      .then((res) => {
        if (!cancelled) {
          setStatusInfo(res);
          setSelectedModel(res.model);
        }
      })
      .catch((err) => {
        if (!cancelled) {
          setError(err instanceof Error ? err.message : 'Failed to load AI status');
        }
      })
      .finally(() => {
        if (!cancelled) setStatusLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [open, effectiveDefaultAccountId, bankingAccounts]);

  const confidenceCounts = useMemo(() => {
    const counts = { high: 0, medium: 0, low: 0 };
    if (!preview) return counts;
    for (const s of preview.suggestions) {
      counts[s.confidence] += 1;
    }
    return counts;
  }, [preview]);

  const visibleSuggestions = useMemo(() => {
    if (!preview) return [];
    if (confidenceFilter === 'all') return preview.suggestions;
    return preview.suggestions.filter((s) => s.confidence === confidenceFilter);
  }, [preview, confidenceFilter]);

  if (!open) return null;

  const handleRunPreview = async () => {
    setPreviewBusy(true);
    setError(null);
    setApplyResult(null);
    try {
      const res = await api.previewAiCategorize({
        accountId: targetAccountId ? Number(targetAccountId) : undefined,
        model: selectedModel || undefined,
      });
      setPreview(res);
      setSelectedIds(new Set(res.suggestions.map((s) => s.transactionId)));
      setCategoryOverrides({});
      setConfidenceFilter('all');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Gemini categorization failed');
    } finally {
      setPreviewBusy(false);
    }
  };

  const handleApply = async () => {
    if (!preview) return;
    const assignments = preview.suggestions
      .filter((s) => selectedIds.has(s.transactionId))
      .map((s) => ({
        transactionId: s.transactionId,
        categoryId: categoryOverrides[s.transactionId] ?? s.categoryId,
      }));
    if (assignments.length === 0) return;

    setApplyBusy(true);
    setError(null);
    try {
      const res = await api.applyAiCategorize({
        assignments,
        markReviewed,
      });
      setApplyResult(res);
      setPreview(null);
      setStatusInfo((prev) =>
        prev ? { ...prev, uncategorizedCount: res.remainingUncategorizedCount } : prev,
      );
      onApplied();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to apply categories');
    } finally {
      setApplyBusy(false);
    }
  };

  const toggleRow = (txId: number) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(txId)) next.delete(txId);
      else next.add(txId);
      return next;
    });
  };

  const selectAll = () => {
    if (!preview) return;
    setSelectedIds(new Set(preview.suggestions.map((s) => s.transactionId)));
  };

  const selectHighOnly = () => {
    if (!preview) return;
    setSelectedIds(
      new Set(preview.suggestions.filter((s) => s.confidence === 'high').map((s) => s.transactionId)),
    );
  };

  const deselectAll = () => {
    setSelectedIds(new Set());
  };

  return (
    <div
      className="fixed inset-0 z-50 bg-slate-900/50 backdrop-blur-[1px] flex items-center justify-center p-3 sm:p-5"
      onClick={onClose}
    >
      <div
        className="bg-white rounded-2xl border border-slate-200 shadow-2xl w-full max-w-4xl max-h-[90vh] flex flex-col overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between gap-3 shrink-0">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="w-9 h-9 rounded-xl bg-indigo-50 text-indigo-600 flex items-center justify-center shrink-0">
              <Sparkles className="w-5 h-5" />
            </div>
            <div className="min-w-0">
              <h2 className="text-base font-bold text-slate-900 truncate">
                Auto-Categorize with Gemini
              </h2>
              <p className="text-xs text-slate-500 truncate">
                Uses your categorized transaction history and rules as context
                {selectedModel || statusInfo?.model
                  ? ` · Model: ${selectedModel || statusInfo?.model}`
                  : ''}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close"
            className="p-2 rounded-lg text-slate-400 hover:text-slate-700 hover:bg-slate-100 min-h-[40px] min-w-[40px] flex items-center justify-center"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto p-5 space-y-4">
          {error && (
            <div className="p-3.5 rounded-xl bg-rose-50 border border-rose-200 text-sm text-rose-700 flex items-start gap-2.5">
              <AlertTriangle className="w-4 h-4 mt-0.5 shrink-0" />
              <span>{error}</span>
            </div>
          )}

          {applyResult && (
            <div className="p-4 rounded-xl bg-emerald-50 border border-emerald-200 text-sm text-emerald-800 flex items-start gap-3">
              <CheckCircle2 className="w-5 h-5 text-emerald-600 shrink-0 mt-0.5" />
              <div>
                <p className="font-semibold">
                  Categorized {applyResult.updatedCount.toLocaleString()} transaction
                  {applyResult.updatedCount === 1 ? '' : 's'}.
                </p>
                <p className="text-xs text-emerald-700 mt-0.5">
                  {applyResult.remainingUncategorizedCount === 0
                    ? 'All banking transactions are now categorized.'
                    : `${applyResult.remainingUncategorizedCount.toLocaleString()} uncategorized banking transaction(s) remaining.`}
                </p>
              </div>
            </div>
          )}

          {statusLoading ? (
            <div className="py-12 flex flex-col items-center justify-center gap-2 text-slate-500 text-sm">
              <Loader2 className="w-6 h-6 animate-spin text-indigo-600" />
              <span>Checking uncategorized transactions...</span>
            </div>
          ) : statusInfo && !statusInfo.configured ? (
            <div className="p-4 rounded-xl bg-amber-50 border border-amber-200 text-sm text-amber-900 space-y-2">
              <div className="font-semibold flex items-center gap-2">
                <AlertTriangle className="w-4 h-4 text-amber-600" />
                Gemini API Key Not Configured
              </div>
              <p className="text-xs leading-relaxed text-amber-800">
                Set <code className="px-1.5 py-0.5 rounded bg-amber-100 font-mono">GEMINI_API_KEY</code>{' '}
                in your server environment (for example in <code className="font-mono">/opt/stacks/cmoney/.env</code>{' '}
                on the NAS or local <code className="font-mono">.env</code>) and restart the server.
                You can optionally set <code className="px-1.5 py-0.5 rounded bg-amber-100 font-mono">GEMINI_MODEL</code>{' '}
                (defaults to <code className="font-mono">{statusInfo.model}</code>).
              </p>
            </div>
          ) : !preview ? (
            <div className="space-y-4">
              {statusInfo && statusInfo.uncategorizedCount === 0 && !applyResult ? (
                <div className="py-10 text-center space-y-2">
                  <CheckCircle2 className="w-10 h-10 text-emerald-500 mx-auto" />
                  <p className="text-base font-semibold text-slate-900">
                    All bank transactions are categorized
                  </p>
                  <p className="text-xs text-slate-500">
                    There are currently 0 uncategorized banking transactions.
                  </p>
                </div>
              ) : (
                <div className="bg-slate-50 rounded-xl border border-slate-200 p-4 space-y-4">
                  <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                    <div>
                      <p className="text-sm font-semibold text-slate-900">
                        {statusInfo
                          ? `${statusInfo.uncategorizedCount.toLocaleString()} uncategorized banking transaction${statusInfo.uncategorizedCount === 1 ? '' : 's'}`
                          : 'Ready to analyze uncategorized banking transactions'}
                      </p>
                      <p className="text-xs text-slate-500 mt-0.5">
                        Gemini will preview suggested categories before saving anything to your
                        database so you can review or tweak any row.
                      </p>
                    </div>
                  </div>

                  <div className="flex flex-col sm:flex-row sm:items-end gap-3">
                    <div className="flex-1">
                      <label className="block text-xs font-semibold text-slate-600 mb-1">
                        Account Scope
                      </label>
                      <select
                        value={targetAccountId}
                        onChange={(e) => setTargetAccountId(e.target.value)}
                        disabled={previewBusy}
                        className="w-full px-3 py-2.5 rounded-xl border border-slate-300 bg-white text-sm min-h-[44px]"
                      >
                        <option value="">All banking accounts</option>
                        {bankingAccounts.map((acc) => (
                          <option key={acc.id} value={acc.id}>
                            {acc.name}
                          </option>
                        ))}
                      </select>
                    </div>

                    {statusInfo && statusInfo.availableModels.length > 0 && (
                      <div className="sm:w-56">
                        <label className="block text-xs font-semibold text-slate-600 mb-1">
                          Gemini Model
                        </label>
                        <select
                          value={selectedModel}
                          onChange={(e) => setSelectedModel(e.target.value)}
                          disabled={previewBusy}
                          className="w-full px-3 py-2.5 rounded-xl border border-slate-300 bg-white text-sm min-h-[44px]"
                        >
                          {statusInfo.availableModels.map((m) => (
                            <option key={m.id} value={m.id}>
                              {m.id}
                            </option>
                          ))}
                        </select>
                      </div>
                    )}

                    <button
                      type="button"
                      disabled={previewBusy || statusInfo?.uncategorizedCount === 0}
                      onClick={handleRunPreview}
                      className="inline-flex items-center justify-center gap-2 px-5 py-2.5 rounded-xl bg-indigo-600 text-white text-sm font-semibold hover:bg-indigo-700 disabled:opacity-50 min-h-[44px] shadow-xs"
                    >
                      {previewBusy ? (
                        <>
                          <Loader2 className="w-4 h-4 animate-spin" />
                          Analyzing with Gemini...
                        </>
                      ) : (
                        <>
                          <Sparkles className="w-4 h-4" />
                          Analyze with Gemini
                        </>
                      )}
                    </button>
                  </div>
                </div>
              )}
            </div>
          ) : (
            <div className="space-y-3">
              {/* Preview summary & controls */}
              <div className="flex flex-wrap items-center justify-between gap-2 bg-slate-50 rounded-xl border border-slate-200 px-3.5 py-2.5">
                <div className="text-xs text-slate-600">
                  <span className="font-semibold text-slate-900">
                    {preview.suggestions.length}
                  </span>{' '}
                  of {preview.totalUncategorized} categorized using{' '}
                  <span className="font-semibold text-slate-900">
                    {preview.categorizedHistoryCount.toLocaleString()}
                  </span>{' '}
                  past transactions
                </div>

                <div className="flex flex-wrap items-center gap-1.5">
                  <button
                    type="button"
                    onClick={selectAll}
                    className="px-2.5 py-1 rounded-lg border border-slate-300 bg-white text-xs font-medium text-slate-700 hover:bg-slate-100"
                  >
                    Select all
                  </button>
                  <button
                    type="button"
                    onClick={selectHighOnly}
                    className="px-2.5 py-1 rounded-lg border border-emerald-200 bg-emerald-50 text-xs font-medium text-emerald-700 hover:bg-emerald-100"
                  >
                    High only ({confidenceCounts.high})
                  </button>
                  <button
                    type="button"
                    onClick={deselectAll}
                    className="px-2.5 py-1 rounded-lg border border-slate-300 bg-white text-xs font-medium text-slate-600 hover:bg-slate-100"
                  >
                    None
                  </button>
                </div>
              </div>

              {/* Confidence filter pills */}
              <div className="flex items-center gap-1.5 overflow-x-auto pb-0.5">
                {(
                  [
                    ['all', `All (${preview.suggestions.length})`],
                    ['high', `High (${confidenceCounts.high})`],
                    ['medium', `Medium (${confidenceCounts.medium})`],
                    ['low', `Low (${confidenceCounts.low})`],
                  ] as const
                ).map(([key, label]) => (
                  <button
                    key={key}
                    type="button"
                    onClick={() => setConfidenceFilter(key)}
                    className={`px-3 py-1.5 rounded-full text-xs font-semibold whitespace-nowrap ${
                      confidenceFilter === key
                        ? 'bg-slate-900 text-white'
                        : 'bg-slate-100 text-slate-600 hover:bg-slate-200'
                    }`}
                  >
                    {label}
                  </button>
                ))}
              </div>

              {preview.warnings.length > 0 && (
                <div className="p-3 rounded-xl bg-amber-50 border border-amber-200 text-xs text-amber-800 space-y-1">
                  {preview.warnings.map((w, i) => (
                    <p key={i}>{w}</p>
                  ))}
                </div>
              )}

              {visibleSuggestions.length === 0 ? (
                <div className="py-10 text-center text-sm text-slate-500">
                  No suggestions match this confidence filter.
                </div>
              ) : (
                <div className="border border-slate-200 rounded-xl divide-y divide-slate-100 overflow-hidden">
                  {visibleSuggestions.map((s) => {
                    const checked = selectedIds.has(s.transactionId);
                    const currentCatId = categoryOverrides[s.transactionId] ?? s.categoryId;
                    const badge = CONFIDENCE_STYLES[s.confidence];
                    return (
                      <div
                        key={s.transactionId}
                        className={`p-3 sm:px-4 flex flex-col sm:flex-row sm:items-center gap-2.5 transition-colors ${
                          checked ? 'bg-white' : 'bg-slate-50/70 opacity-65'
                        }`}
                      >
                        <div className="flex items-start gap-3 flex-1 min-w-0">
                          <input
                            type="checkbox"
                            checked={checked}
                            onChange={() => toggleRow(s.transactionId)}
                            aria-label={`Select ${s.payee}`}
                            className="mt-1 w-4 h-4 rounded border-slate-300 text-indigo-600 shrink-0"
                          />
                          <div className="min-w-0 flex-1">
                            <div className="flex items-center gap-2 flex-wrap">
                              <span className="text-sm font-semibold text-slate-900 truncate">
                                {s.payee}
                              </span>
                              <span
                                className={`inline-flex items-center px-1.5 py-0.5 rounded border text-[10px] font-semibold ${badge.className}`}
                              >
                                {badge.label}
                              </span>
                            </div>
                            <div className="text-xs text-slate-500 flex flex-wrap items-center gap-x-2 gap-y-0.5 mt-0.5">
                              <span className="tabular-nums">{formatIsoDateShort(s.date)}</span>
                              <span>·</span>
                              <span className="truncate max-w-[180px]">{s.accountName}</span>
                              <span>·</span>
                              <span
                                className={`font-semibold tabular-nums ${
                                  s.amountCents > 0 ? 'text-emerald-600' : 'text-slate-700'
                                }`}
                              >
                                {formatCents(s.amountCents, { showPlus: s.amountCents > 0 })}
                              </span>
                            </div>
                            <p className="text-[11px] text-slate-500 mt-1">{s.reason}</p>
                          </div>
                        </div>

                        <div className="pl-7 sm:pl-0 sm:w-[230px] shrink-0">
                          <select
                            value={currentCatId}
                            onChange={(e) => {
                              const nextId = Number(e.target.value);
                              setCategoryOverrides((prev) => ({
                                ...prev,
                                [s.transactionId]: nextId,
                              }));
                              if (!checked) {
                                setSelectedIds((prev) => new Set(prev).add(s.transactionId));
                              }
                            }}
                            aria-label={`Suggested category for ${s.payee}`}
                            className="w-full px-2.5 py-2 rounded-lg border border-slate-300 bg-white text-xs font-medium text-slate-800 min-h-[38px]"
                          >
                            {selectableCategories.map((cat) => (
                              <option key={cat.id} value={cat.id}>
                                {cat.fullName}
                              </option>
                            ))}
                          </select>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          )}
        </div>

        {/* Footer */}
        {preview && (
          <div className="px-5 py-3.5 border-t border-slate-200 bg-slate-50 flex flex-col sm:flex-row sm:items-center justify-between gap-3 shrink-0">
            <label className="inline-flex items-center gap-2 text-xs font-medium text-slate-700 cursor-pointer select-none">
              <input
                type="checkbox"
                checked={markReviewed}
                onChange={(e) => setMarkReviewed(e.target.checked)}
                className="w-4 h-4 rounded border-slate-300 text-indigo-600"
              />
              Also mark applied transactions as reviewed
            </label>

            <div className="flex items-center gap-2 justify-end">
              <button
                type="button"
                disabled={previewBusy || applyBusy}
                onClick={handleRunPreview}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl border border-slate-300 bg-white text-xs font-semibold text-slate-700 hover:bg-slate-100 disabled:opacity-50 min-h-[42px]"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${previewBusy ? 'animate-spin' : ''}`} />
                Re-run
              </button>

              <button
                type="button"
                disabled={applyBusy || selectedIds.size === 0}
                onClick={handleApply}
                className="inline-flex items-center gap-2 px-4 py-2 rounded-xl bg-indigo-600 text-white text-sm font-semibold hover:bg-indigo-700 disabled:opacity-50 min-h-[42px] shadow-xs"
              >
                {applyBusy ? (
                  <>
                    <Loader2 className="w-4 h-4 animate-spin" />
                    Applying...
                  </>
                ) : (
                  <>
                    <CheckCircle2 className="w-4 h-4" />
                    Apply {selectedIds.size} {selectedIds.size === 1 ? 'Category' : 'Categories'}
                  </>
                )}
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
