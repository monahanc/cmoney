import { useCallback, useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  FileSpreadsheet,
  History,
  Trash2,
  Upload,
} from 'lucide-react';
import { formatCents, formatIsoDateShort } from '@shared/format';
import type { ImportBatch, ImporterInfo, ImportPreview, ImportResult } from '@shared/types';
import { api } from '../lib/api';

interface ImportPageProps {
  onImportCommitted: () => void;
}

export function ImportPage({ onImportCommitted }: ImportPageProps) {
  const [importers, setImporters] = useState<ImporterInfo[]>([]);
  const [selectedImporter, setSelectedImporter] = useState<string>('simplifi_csv');
  const [batches, setBatches] = useState<ImportBatch[]>([]);
  const [applyRules, setApplyRules] = useState(true);

  const [fileContent, setFileContent] = useState<string | null>(null);
  const [filename, setFilename] = useState<string>('');
  const [preview, setPreview] = useState<ImportPreview | null>(null);
  const [commitResult, setCommitResult] = useState<ImportResult | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const loadMeta = useCallback(async () => {
    try {
      const [impRes, batchRes] = await Promise.all([
        api.listImporters(),
        api.listImportBatches(),
      ]);
      setImporters(impRes.importers);
      setBatches(batchRes.batches);
      if (impRes.importers.length > 0 && !selectedImporter) {
        setSelectedImporter(impRes.importers[0].id);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load importer settings');
    }
  }, [selectedImporter]);

  useEffect(() => {
    loadMeta();
  }, [loadMeta]);

  const handleFileSelected = async (file: File) => {
    setError(null);
    setCommitResult(null);
    setBusy(true);
    try {
      const text = await file.text();
      setFileContent(text);
      setFilename(file.name);
      const res = await api.previewImport({
        content: text,
        filename: file.name,
        importerId: selectedImporter || undefined,
      });
      setPreview(res.preview);
    } catch (err) {
      setPreview(null);
      setError(err instanceof Error ? err.message : 'Failed to preview CSV file');
    } finally {
      setBusy(false);
    }
  };

  const handleCommit = async () => {
    if (!fileContent) return;
    setBusy(true);
    setError(null);
    try {
      const res = await api.commitImport({
        content: fileContent,
        filename: filename || 'upload.csv',
        importerId: selectedImporter || undefined,
        applyRules,
      });
      setCommitResult(res.result);
      setPreview(null);
      setFileContent(null);
      setFilename('');
      await loadMeta();
      onImportCommitted();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Import failed');
    } finally {
      setBusy(false);
    }
  };

  const handleDeleteBatch = async (batch: ImportBatch) => {
    if (
      !window.confirm(
        `Undo import "${batch.filename}"? This will delete all ${batch.rowsImported} transactions imported in batch #${batch.id}.`,
      )
    ) {
      return;
    }
    try {
      await api.deleteImportBatch(batch.id);
      await loadMeta();
      onImportCommitted();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to delete batch');
    }
  };

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold tracking-tight text-slate-900">Import Transactions</h1>
        <p className="text-xs text-slate-500 mt-0.5">
          Upload CSV exports from Quicken Simplifi today — extensible for bank-specific adapters
          later
        </p>
      </div>

      {error && (
        <div className="p-4 rounded-xl bg-rose-50 border border-rose-200 text-sm text-rose-700">
          {error}
        </div>
      )}

      {commitResult && (
        <div className="p-5 rounded-2xl bg-emerald-50 border border-emerald-200 space-y-2">
          <div className="flex items-center gap-2 text-emerald-900 font-semibold">
            <CheckCircle2 className="w-5 h-5 text-emerald-600" />
            Import Complete — {commitResult.batch.filename}
          </div>
          <div className="grid grid-cols-2 sm:grid-cols-5 gap-3 pt-1 text-xs">
            <div className="bg-white/80 rounded-xl p-2.5 border border-emerald-200/70">
              <div className="text-slate-500">Imported</div>
              <div className="text-lg font-bold text-emerald-700 tabular-nums">
                {commitResult.batch.rowsImported.toLocaleString()}
              </div>
            </div>
            <div className="bg-white/80 rounded-xl p-2.5 border border-emerald-200/70">
              <div className="text-slate-500">Duplicates Skipped</div>
              <div className="text-lg font-bold text-slate-700 tabular-nums">
                {commitResult.batch.rowsSkipped.toLocaleString()}
              </div>
            </div>
            <div className="bg-white/80 rounded-xl p-2.5 border border-emerald-200/70">
              <div className="text-slate-500">Accounts Created</div>
              <div className="text-lg font-bold text-slate-900 tabular-nums">
                {commitResult.accountsCreated}
              </div>
            </div>
            <div className="bg-white/80 rounded-xl p-2.5 border border-emerald-200/70">
              <div className="text-slate-500">Categories Created</div>
              <div className="text-lg font-bold text-slate-900 tabular-nums">
                {commitResult.categoriesCreated}
              </div>
            </div>
            <div className="bg-white/80 rounded-xl p-2.5 border border-emerald-200/70">
              <div className="text-slate-500">Transfers Paired</div>
              <div className="text-lg font-bold text-blue-700 tabular-nums">
                {commitResult.transfersMatched}
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Upload Box */}
      <div className="bg-white rounded-2xl border border-slate-200 p-5 shadow-xs space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div>
            <label className="block text-xs font-semibold uppercase tracking-wider text-slate-500 mb-1">
              Importer Format
            </label>
            <select
              value={selectedImporter}
              onChange={(e) => setSelectedImporter(e.target.value)}
              className="px-3.5 py-2.5 rounded-xl border border-slate-300 bg-white text-sm font-medium min-h-[44px]"
            >
              {importers.map((imp) => (
                <option key={imp.id} value={imp.id}>
                  {imp.label}
                </option>
              ))}
            </select>
          </div>

          <label className="inline-flex items-center gap-2 text-sm text-slate-700 cursor-pointer">
            <input
              type="checkbox"
              checked={applyRules}
              onChange={(e) => setApplyRules(e.target.checked)}
              className="w-4 h-4 rounded border-slate-300 text-blue-600"
            />
            Apply enabled categorization rules on import
          </label>
        </div>

        <div
          onDragOver={(e) => e.preventDefault()}
          onDrop={(e) => {
            e.preventDefault();
            const f = e.dataTransfer.files?.[0];
            if (f) handleFileSelected(f);
          }}
          onClick={() => fileInputRef.current?.click()}
          className="cursor-pointer rounded-2xl border-2 border-dashed border-slate-300 hover:border-blue-400 hover:bg-blue-50/30 transition-colors p-8 text-center space-y-2"
        >
          <Upload className="w-8 h-8 text-blue-600 mx-auto" />
          <p className="text-sm font-semibold text-slate-800">
            {busy ? 'Parsing CSV...' : 'Tap to choose a CSV file or drag & drop here'}
          </p>
          <p className="text-xs text-slate-500">
            Works from iPad Files app or desktop · Re-imports safely deduplicate existing rows
          </p>
          <input
            ref={fileInputRef}
            type="file"
            accept=".csv,text/csv"
            className="hidden"
            onChange={(e) => {
              const f = e.target.files?.[0];
              if (f) handleFileSelected(f);
              e.target.value = '';
            }}
          />
        </div>
      </div>

      {/* Preview Table */}
      {preview && (
        <div className="bg-white rounded-2xl border border-blue-200 p-5 shadow-sm space-y-4">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div>
              <h2 className="text-base font-semibold text-slate-900 flex items-center gap-2">
                <FileSpreadsheet className="w-5 h-5 text-blue-600" />
                Preview: {filename}
              </h2>
              <p className="text-xs text-slate-500 mt-0.5">
                {preview.importerLabel} ·{' '}
                {preview.dateRange.min && preview.dateRange.max
                  ? `${preview.dateRange.min} to ${preview.dateRange.max}`
                  : 'No dates detected'}
              </p>
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => {
                  setPreview(null);
                  setFileContent(null);
                }}
                className="px-4 py-2 rounded-xl border border-slate-300 text-sm font-medium text-slate-700 min-h-[44px]"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={busy || preview.rowsNew === 0}
                onClick={handleCommit}
                className="px-5 py-2 rounded-xl bg-blue-600 text-white text-sm font-semibold hover:bg-blue-700 disabled:opacity-40 min-h-[44px]"
              >
                {busy
                  ? 'Importing...'
                  : `Import ${preview.rowsNew.toLocaleString()} New Row${preview.rowsNew === 1 ? '' : 's'}`}
              </button>
            </div>
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-xs">
            <div className="rounded-xl bg-slate-50 p-3 border border-slate-200">
              <div className="text-slate-500">Total Rows</div>
              <div className="text-lg font-bold text-slate-900 tabular-nums">
                {preview.rowsTotal.toLocaleString()}
              </div>
            </div>
            <div className="rounded-xl bg-emerald-50 p-3 border border-emerald-200">
              <div className="text-emerald-700">New Rows</div>
              <div className="text-lg font-bold text-emerald-700 tabular-nums">
                {preview.rowsNew.toLocaleString()}
              </div>
            </div>
            <div className="rounded-xl bg-slate-50 p-3 border border-slate-200">
              <div className="text-slate-500">Duplicates (Skipped)</div>
              <div className="text-lg font-bold text-slate-600 tabular-nums">
                {preview.rowsDuplicate.toLocaleString()}
              </div>
            </div>
            <div className="rounded-xl bg-slate-50 p-3 border border-slate-200">
              <div className="text-slate-500">Accounts Detected</div>
              <div className="text-lg font-bold text-slate-900 tabular-nums">
                {preview.accountsDetected.length}
                {preview.newAccounts.length > 0 && (
                  <span className="text-xs font-medium text-blue-600 ml-1">
                    (+{preview.newAccounts.length} new)
                  </span>
                )}
              </div>
            </div>
          </div>

          {preview.warnings.length > 0 && (
            <div className="p-3 rounded-xl bg-amber-50 border border-amber-200 text-xs text-amber-800 space-y-1">
              <div className="font-semibold flex items-center gap-1.5">
                <AlertTriangle className="w-4 h-4" />
                Warnings ({preview.warnings.length})
              </div>
              {preview.warnings.slice(0, 5).map((w, i) => (
                <div key={i}>• {w}</div>
              ))}
            </div>
          )}

          <div className="overflow-x-auto border border-slate-200 rounded-xl">
            <table className="w-full text-left text-xs">
              <thead className="bg-slate-50 border-b border-slate-200 text-slate-500 uppercase">
                <tr>
                  <th className="py-2.5 px-3">Status</th>
                  <th className="py-2.5 px-3">Date</th>
                  <th className="py-2.5 px-3">Account</th>
                  <th className="py-2.5 px-3">Payee</th>
                  <th className="py-2.5 px-3">Category</th>
                  <th className="py-2.5 px-3 text-right">Amount</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {preview.sampleRows.map((r, idx) => (
                  <tr key={idx} className={r.isDuplicate ? 'bg-slate-50/80 text-slate-400' : ''}>
                    <td className="py-2 px-3">
                      {r.isDuplicate ? (
                        <span className="px-2 py-0.5 rounded bg-slate-200 text-slate-600 font-semibold">
                          Dup
                        </span>
                      ) : (
                        <span className="px-2 py-0.5 rounded bg-emerald-100 text-emerald-700 font-semibold">
                          New
                        </span>
                      )}
                    </td>
                    <td className="py-2 px-3 tabular-nums whitespace-nowrap">
                      {formatIsoDateShort(r.date)}
                    </td>
                    <td className="py-2 px-3 whitespace-nowrap">{r.accountName}</td>
                    <td className="py-2 px-3 font-medium">{r.payee}</td>
                    <td className="py-2 px-3">{r.categoryFullName}</td>
                    <td className="py-2 px-3 text-right tabular-nums font-semibold">
                      {formatCents(r.amountCents)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* Import History */}
      <section className="bg-white rounded-2xl border border-slate-200 p-5 shadow-xs space-y-3">
        <h2 className="text-base font-semibold text-slate-900 flex items-center gap-2">
          <History className="w-4 h-4 text-slate-500" />
          Import History
        </h2>

        {batches.length === 0 ? (
          <p className="text-sm text-slate-400 py-4">No imports recorded yet.</p>
        ) : (
          <div className="divide-y divide-slate-100">
            {batches.map((b) => (
              <div key={b.id} className="py-3 flex items-center justify-between gap-3 text-sm">
                <div className="min-w-0">
                  <div className="font-medium text-slate-900 truncate">
                    #{b.id} · {b.filename}
                  </div>
                  <div className="text-xs text-slate-500">
                    {b.sourceType} · {b.rowsImported.toLocaleString()} imported ·{' '}
                    {b.rowsSkipped.toLocaleString()} skipped · {b.createdAt}
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => handleDeleteBatch(b)}
                  title="Undo this import batch"
                  className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg border border-slate-200 text-xs font-medium text-rose-600 hover:bg-rose-50 min-h-[38px] shrink-0"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                  Undo
                </button>
              </div>
            ))}
          </div>
        )}
      </section>
    </div>
  );
}
