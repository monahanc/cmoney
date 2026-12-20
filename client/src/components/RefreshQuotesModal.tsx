import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  Loader2,
  RefreshCw,
  X,
} from 'lucide-react';
import { formatCents } from '@shared/format';
import type { QuotePreviewItemDto, QuoteRefreshPreviewDto } from '@shared/types';
import { api } from '../lib/api';

interface RefreshQuotesModalProps {
  open: boolean;
  onClose: () => void;
  onApplied: () => void;
}

function formatPrice(price: number | null): string {
  if (price === null) return '—';
  return `$${price.toLocaleString('en-US', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 4,
  })}`;
}

function formatDateTime(iso: string | null): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return new Intl.DateTimeFormat('en-US', {
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  }).format(d);
}

export function RefreshQuotesModal({ open, onClose, onApplied }: RefreshQuotesModalProps) {
  const [preview, setPreview] = useState<QuoteRefreshPreviewDto | null>(null);
  const [loading, setLoading] = useState(false);
  const [applying, setApplying] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [selectedSymbols, setSelectedSymbols] = useState<Set<string>>(new Set());
  const [showSkipped, setShowSkipped] = useState(false);

  const fetchPreview = useCallback(async () => {
    setLoading(true);
    setError(null);
    setPreview(null);
    try {
      const res = await api.previewQuoteRefresh();
      setPreview(res.preview);
      // Pre-select all non-flagged quotes; leave flagged/suspicious quotes unchecked for manual review
      setSelectedSymbols(
        new Set(res.preview.items.filter((i) => !i.flagged).map((i) => i.symbol)),
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to fetch live quotes');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!open) return;
    fetchPreview();
  }, [open, fetchPreview]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, onClose]);

  const netImpactCents = useMemo(() => {
    if (!preview) return 0;
    let sum = 0;
    for (const item of preview.items) {
      if (selectedSymbols.has(item.symbol) && item.valueImpactCents !== null) {
        sum += item.valueImpactCents;
      }
    }
    return sum;
  }, [preview, selectedSymbols]);

  if (!open) return null;

  const toggleSymbol = (sym: string) => {
    setSelectedSymbols((prev) => {
      const next = new Set(prev);
      if (next.has(sym)) next.delete(sym);
      else next.add(sym);
      return next;
    });
  };

  const selectSafeOnly = () => {
    if (!preview) return;
    setSelectedSymbols(new Set(preview.items.filter((i) => !i.flagged).map((i) => i.symbol)));
  };

  const selectAll = () => {
    if (!preview) return;
    setSelectedSymbols(new Set(preview.items.map((i) => i.symbol)));
  };

  const clearSelection = () => {
    setSelectedSymbols(new Set());
  };

  const handleApply = async () => {
    if (!preview || selectedSymbols.size === 0) return;
    setApplying(true);
    setError(null);
    try {
      const chosen: QuotePreviewItemDto[] = preview.items.filter((i) =>
        selectedSymbols.has(i.symbol),
      );
      await api.applyQuotes(
        chosen.map((c) => ({
          symbol: c.symbol,
          price: c.newPrice,
          dayChange: c.dayChange,
          previousClose: c.previousClose,
          marketTime: c.marketTime,
          shortName: c.yahooName,
        })),
      );
      onApplied();
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save quotes');
    } finally {
      setApplying(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/50 backdrop-blur-[1px] p-3 sm:p-6">
      <div className="fixed inset-0" onClick={onClose} />
      <div className="relative z-10 w-full max-w-4xl max-h-[90dvh] bg-white rounded-2xl shadow-2xl flex flex-col overflow-hidden">
        {/* Header */}
        <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between gap-3 bg-slate-50/80">
          <div className="min-w-0">
            <h2 className="text-lg font-semibold text-slate-900 flex items-center gap-2">
              <RefreshCw className={`w-4 h-4 text-blue-600 ${loading ? 'animate-spin' : ''}`} />
              Review Live Quotes
            </h2>
            <p className="text-xs text-slate-500 mt-0.5">
              Sorted by largest % swing so you can sanity-check and uncheck any unexpected quotes
              before applying.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close modal"
            className="min-w-[44px] min-h-[44px] flex items-center justify-center rounded-xl text-slate-500 hover:bg-slate-200/70 shrink-0"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto p-5 space-y-4">
          {error && (
            <div className="p-3.5 rounded-xl bg-rose-50 border border-rose-200 text-sm text-rose-700 flex items-center justify-between gap-3">
              <span>{error}</span>
              <button
                type="button"
                onClick={fetchPreview}
                className="px-3 py-1.5 rounded-lg bg-rose-600 text-white text-xs font-semibold min-h-[36px]"
              >
                Retry
              </button>
            </div>
          )}

          {loading ? (
            <div className="py-16 flex flex-col items-center justify-center gap-3 text-slate-500">
              <Loader2 className="w-7 h-7 animate-spin text-blue-600" />
              <p className="text-sm font-medium">Fetching quotes from Yahoo Finance…</p>
            </div>
          ) : preview ? (
            <>
              {/* Summary Strip */}
              <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl bg-slate-50 border border-slate-200 px-4 py-3 text-xs">
                <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-slate-600">
                  <span>
                    Fetched: <strong className="text-slate-900">{formatDateTime(preview.fetchedAt)}</strong>
                  </span>
                  <span className="tabular-nums">
                    Selected:{' '}
                    <strong className="text-slate-900">
                      {selectedSymbols.size} / {preview.items.length}
                    </strong>
                  </span>
                  <span className="tabular-nums">
                    Est. Portfolio Impact:{' '}
                    <strong className={netImpactCents >= 0 ? 'text-emerald-700' : 'text-rose-700'}>
                      {formatCents(netImpactCents, { showPlus: true })}
                    </strong>
                  </span>
                </div>

                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={selectSafeOnly}
                    className="px-2.5 py-1.5 rounded-lg bg-white border border-slate-300 text-slate-700 hover:bg-slate-100 font-semibold min-h-[34px]"
                  >
                    Safe Only
                  </button>
                  <button
                    type="button"
                    onClick={selectAll}
                    className="px-2.5 py-1.5 rounded-lg bg-white border border-slate-300 text-slate-700 hover:bg-slate-100 font-semibold min-h-[34px]"
                  >
                    All
                  </button>
                  <button
                    type="button"
                    onClick={clearSelection}
                    className="px-2.5 py-1.5 rounded-lg bg-white border border-slate-300 text-slate-700 hover:bg-slate-100 font-semibold min-h-[34px]"
                  >
                    None
                  </button>
                </div>
              </div>

              {preview.warnings.length > 0 && (
                <div className="p-3 rounded-xl bg-amber-50 border border-amber-200 text-xs text-amber-900 flex items-start gap-2">
                  <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
                  <div className="space-y-0.5">
                    {preview.warnings.map((w, idx) => (
                      <p key={idx}>{w}</p>
                    ))}
                  </div>
                </div>
              )}

              {preview.items.length === 0 ? (
                <div className="py-10 text-center text-sm text-slate-500">
                  No quotable symbols returned by Yahoo Finance.
                </div>
              ) : (
                <div className="rounded-xl border border-slate-200 overflow-hidden">
                  <div className="overflow-x-auto">
                    <table className="w-full text-left border-collapse text-xs sm:text-sm">
                      <thead>
                        <tr className="bg-slate-50 border-b border-slate-200 text-[11px] uppercase tracking-wider text-slate-500 font-semibold">
                          <th className="py-2.5 pl-3 pr-2 w-10">Apply</th>
                          <th className="py-2.5 px-2">Symbol / Yahoo Match</th>
                          <th className="py-2.5 px-2 text-right whitespace-nowrap">Prior</th>
                          <th className="py-2.5 px-2 text-right whitespace-nowrap">New Quote</th>
                          <th className="py-2.5 px-2 text-right whitespace-nowrap">Swing %</th>
                          <th className="py-2.5 px-2 text-right whitespace-nowrap">Impact</th>
                          <th className="py-2.5 pl-2 pr-3 text-right whitespace-nowrap hidden md:table-cell">
                            Market Time
                          </th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100">
                        {preview.items.map((item) => {
                          const checked = selectedSymbols.has(item.symbol);
                          const absPct = item.deltaPercent !== null ? Math.abs(item.deltaPercent) : 0;
                          return (
                            <tr
                              key={item.symbol}
                              onClick={() => toggleSymbol(item.symbol)}
                              className={`cursor-pointer transition-colors ${
                                item.flagged
                                  ? 'bg-amber-50/60 hover:bg-amber-50'
                                  : checked
                                    ? 'hover:bg-blue-50/40'
                                    : 'opacity-55 hover:bg-slate-50'
                              }`}
                            >
                              <td className="py-2.5 pl-3 pr-2 align-top">
                                <input
                                  type="checkbox"
                                  checked={checked}
                                  onChange={() => toggleSymbol(item.symbol)}
                                  onClick={(e) => e.stopPropagation()}
                                  aria-label={`Apply quote for ${item.symbol}`}
                                  className="w-4 h-4 rounded border-slate-300 mt-0.5"
                                />
                              </td>
                              <td className="py-2.5 px-2 align-top min-w-[160px]">
                                <div className="flex items-center gap-1.5 flex-wrap">
                                  <span className="font-bold text-slate-900">{item.symbol}</span>
                                  {item.flagged && (
                                    <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-amber-200/80 text-amber-950 text-[10px] font-semibold">
                                      <AlertTriangle className="w-3 h-3" />
                                      {item.flagReason}
                                    </span>
                                  )}
                                </div>
                                <div className="text-[11px] text-slate-500 truncate max-w-[240px]">
                                  {item.yahooName || item.description}
                                </div>
                              </td>
                              <td className="py-2.5 px-2 text-right tabular-nums text-slate-500 whitespace-nowrap align-top">
                                {formatPrice(item.previousPrice)}
                              </td>
                              <td className="py-2.5 px-2 text-right tabular-nums font-semibold text-slate-900 whitespace-nowrap align-top">
                                {formatPrice(item.newPrice)}
                              </td>
                              <td
                                className={`py-2.5 px-2 text-right tabular-nums whitespace-nowrap align-top ${
                                  absPct >= 10 ? 'font-bold' : 'font-medium'
                                } ${
                                  item.deltaPercent === null
                                    ? 'text-slate-400'
                                    : item.deltaPercent >= 0
                                      ? 'text-emerald-700'
                                      : 'text-rose-700'
                                }`}
                              >
                                {item.deltaPercent !== null
                                  ? `${item.deltaPercent >= 0 ? '+' : ''}${item.deltaPercent.toFixed(2)}%`
                                  : 'New'}
                              </td>
                              <td
                                className={`py-2.5 px-2 text-right tabular-nums whitespace-nowrap align-top font-medium ${
                                  item.valueImpactCents === null
                                    ? 'text-slate-400'
                                    : item.valueImpactCents >= 0
                                      ? 'text-emerald-700'
                                      : 'text-rose-700'
                                }`}
                              >
                                {item.valueImpactCents !== null
                                  ? formatCents(item.valueImpactCents, { showPlus: true })
                                  : '—'}
                              </td>
                              <td className="py-2.5 pl-2 pr-3 text-right tabular-nums text-[11px] text-slate-500 whitespace-nowrap align-top hidden md:table-cell">
                                {formatDateTime(item.marketTime)}
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}

              {/* Skipped Symbols Collapsible */}
              {preview.skippedSymbols.length > 0 && (
                <div className="rounded-xl border border-slate-200 bg-slate-50/70">
                  <button
                    type="button"
                    onClick={() => setShowSkipped((v) => !v)}
                    className="w-full px-4 py-2.5 flex items-center justify-between text-xs font-semibold text-slate-600 min-h-[40px]"
                  >
                    <span>
                      Skipped symbols ({preview.skippedSymbols.length} — cash, private 401(k) funds,
                      or unquoted)
                    </span>
                    <ChevronDown
                      className={`w-4 h-4 transition-transform ${showSkipped ? 'rotate-180' : ''}`}
                    />
                  </button>
                  {showSkipped && (
                    <div className="px-4 pb-3 pt-1 border-t border-slate-200 grid grid-cols-1 sm:grid-cols-2 gap-1.5 text-xs text-slate-600">
                      {preview.skippedSymbols.map((s) => (
                        <div key={s.symbol} className="flex items-center justify-between gap-2">
                          <span className="font-mono font-semibold text-slate-800">{s.symbol}</span>
                          <span className="text-slate-500 truncate">{s.reason}</span>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              )}
            </>
          ) : null}
        </div>

        {/* Footer */}
        <div className="px-5 py-3.5 safe-bottom border-t border-slate-200 bg-slate-50/80 flex flex-wrap items-center justify-between gap-3">
          <button
            type="button"
            disabled={loading || applying}
            onClick={fetchPreview}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl border border-slate-300 bg-white text-slate-700 hover:bg-slate-50 text-xs font-semibold min-h-[42px]"
          >
            <RefreshCw className="w-3.5 h-3.5" />
            Re-fetch
          </button>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onClose}
              className="px-4 py-2 rounded-xl border border-slate-300 bg-white text-slate-700 text-sm font-medium hover:bg-slate-50 min-h-[44px]"
            >
              Cancel
            </button>
            <button
              type="button"
              disabled={loading || applying || selectedSymbols.size === 0}
              onClick={handleApply}
              className="inline-flex items-center gap-1.5 px-5 py-2 rounded-xl bg-blue-600 text-white hover:bg-blue-700 disabled:opacity-40 text-sm font-semibold min-h-[44px]"
            >
              <CheckCircle2 className="w-4 h-4" />
              {applying
                ? 'Applying…'
                : `Apply ${selectedSymbols.size} ${selectedSymbols.size === 1 ? 'Quote' : 'Quotes'}`}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
