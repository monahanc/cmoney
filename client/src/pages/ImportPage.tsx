import { useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  Briefcase,
  CheckCircle2,
  ClipboardPaste,
  FileSpreadsheet,
  History,
  Landmark,
  Trash2,
  Upload,
} from 'lucide-react';
import { formatCents } from '@shared/format';
import type {
  HoldingsImportPreview,
  HoldingsImportResult,
  ImportBatch,
  ImporterInfo,
  ImportPreview,
  ImportResult,
  InvestmentSnapshotDto,
  LedgerAccountDto,
} from '@shared/types';
import { api } from '../lib/api';
import { buildUrl, navigate } from '../lib/router';

type ImportMode = 'banking' | 'holdings';

interface ImportPageProps {
  search: string;
  accounts: LedgerAccountDto[];
  onImportCommitted: () => void;
}

export function ImportPage({ search, accounts, onImportCommitted }: ImportPageProps) {
  const initialMode: ImportMode =
    new URLSearchParams(search).get('mode') === 'holdings' ? 'holdings' : 'banking';
  const [mode, setModeState] = useState<ImportMode>(initialMode);

  useEffect(() => {
    const next: ImportMode =
      new URLSearchParams(search).get('mode') === 'holdings' ? 'holdings' : 'banking';
    setModeState(next);
  }, [search]);

  const setMode = (next: ImportMode) => {
    setModeState(next);
    navigate(buildUrl('import', { mode: next === 'holdings' ? 'holdings' : undefined }), {
      replace: true,
    });
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-slate-900">Import Data</h1>
          <p className="text-sm text-slate-500">
            Import banking transaction exports or brokerage holdings snapshots.
          </p>
        </div>

        <div className="inline-flex rounded-xl border border-slate-200 bg-white p-1 shadow-2xs">
          <button
            type="button"
            onClick={() => setMode('banking')}
            className={`flex min-h-10 items-center gap-2 rounded-lg px-4 text-xs font-semibold transition ${
              mode === 'banking'
                ? 'bg-slate-900 text-white'
                : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            <Landmark className="h-3.5 w-3.5" />
            Transactions (Bank &amp; Brokerage)
          </button>
          <button
            type="button"
            onClick={() => setMode('holdings')}
            className={`flex min-h-10 items-center gap-2 rounded-lg px-4 text-xs font-semibold transition ${
              mode === 'holdings'
                ? 'bg-slate-900 text-white'
                : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            <Briefcase className="h-3.5 w-3.5" />
            Holdings Checkpoint
          </button>
        </div>
      </div>

      {mode === 'banking' ? (
        <BankingImportSection accounts={accounts} onImportCommitted={onImportCommitted} />
      ) : (
        <HoldingsImportSection onImportCommitted={onImportCommitted} />
      )}
    </div>
  );
}

function BankingImportSection({
  accounts,
  onImportCommitted,
}: {
  accounts: LedgerAccountDto[];
  onImportCommitted: () => void;
}) {
  const balanceSheetAccounts = accounts.filter(
    (a) => a.accountClass === 'asset' || a.accountClass === 'liability',
  );
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [importers, setImporters] = useState<ImporterInfo[]>([]);
  const [selectedImporter, setSelectedImporter] = useState<string>('');
  const [targetAccountId, setTargetAccountId] = useState<number | null>(null);
  const [batches, setBatches] = useState<ImportBatch[]>([]);
  const [applyRules, setApplyRules] = useState(true);

  const [filename, setFilename] = useState<string | null>(null);
  const [fileContent, setFileContent] = useState<string | null>(null);
  const [pasteMode, setPasteMode] = useState(false);
  const [pasteText, setPasteText] = useState('');
  const [preview, setPreview] = useState<ImportPreview | null>(null);
  const [commitResult, setCommitResult] = useState<ImportResult | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [isDragging, setIsDragging] = useState(false);

  const loadMetadata = async () => {
    const [impRes, batchRes] = await Promise.all([api.listImporters(), api.listImportBatches()]);
    setImporters(impRes.importers);
    setBatches(batchRes.batches);
  };

  useEffect(() => {
    loadMetadata();
  }, []);

  const runPreview = async (
    name: string,
    content: string,
    importerId?: string,
    acctId?: number | null,
  ) => {
    setLoading(true);
    setError(null);
    setCommitResult(null);
    try {
      const res = await api.previewImport({
        filename: name,
        content,
        importerId: importerId || undefined,
        accountId: acctId ?? undefined,
      });
      setPreview(res.preview);
    } catch (err) {
      setPreview(null);
      setError(err instanceof Error ? err.message : 'Failed to parse CSV');
    } finally {
      setLoading(false);
    }
  };

  const handleFile = async (file: File) => {
    const text = await file.text();
    setFilename(file.name);
    setFileContent(text);
    await runPreview(file.name, text, selectedImporter, targetAccountId);
  };

  const handleCommit = async () => {
    if (!filename || !fileContent) return;
    setLoading(true);
    setError(null);
    try {
      const res = await api.commitImport({
        filename,
        content: fileContent,
        importerId: selectedImporter || undefined,
        applyRules,
        accountId: targetAccountId ?? undefined,
      });
      setCommitResult(res.result);
      setPreview(null);
      setFilename(null);
      setFileContent(null);
      await loadMetadata();
      onImportCommitted();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Import failed');
    } finally {
      setLoading(false);
    }
  };

  const handleDeleteBatch = async (batch: ImportBatch) => {
    if (
      !confirm(
        `Undo import batch #${batch.id} (${batch.filename}) and delete its ${batch.rowsImported} imported transactions?`,
      )
    ) {
      return;
    }
    await api.deleteImportBatch(batch.id);
    await loadMetadata();
    onImportCommitted();
  };

  return (
    <div className="space-y-6">
      {commitResult && (
        <div className="rounded-2xl border border-emerald-200 bg-emerald-50 p-4 text-emerald-900">
          <div className="flex items-center gap-2 font-semibold">
            <CheckCircle2 className="h-5 w-5 text-emerald-600" />
            Import complete: {commitResult.batch.filename}
          </div>
          <div className="mt-2 grid grid-cols-2 gap-2 text-xs sm:grid-cols-5">
            <div>
              Imported: <strong>{commitResult.batch.rowsImported.toLocaleString()}</strong>
            </div>
            <div>
              Skipped dupes: <strong>{commitResult.batch.rowsSkipped.toLocaleString()}</strong>
            </div>
            <div>
              New accounts: <strong>{commitResult.accountsCreated}</strong>
            </div>
            <div>
              New categories: <strong>{commitResult.categoriesCreated}</strong>
            </div>
            <div>
              Transfers paired: <strong>{commitResult.transfersMatched}</strong>
            </div>
          </div>
        </div>
      )}

      {error && (
        <div className="rounded-2xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-700">
          {error}
        </div>
      )}

      <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-2xs space-y-4">
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <div>
            <label className="mb-1.5 block text-xs font-semibold uppercase tracking-wide text-slate-500">
              Importer Format
            </label>
            <select
              value={selectedImporter}
              onChange={(e) => {
                const next = e.target.value;
                setSelectedImporter(next);
                if (filename && fileContent) {
                  runPreview(filename, fileContent, next, targetAccountId);
                }
              }}
              className="w-full rounded-xl border border-slate-200 bg-white px-3 py-2.5 text-sm font-medium text-slate-900"
            >
              <option value="">
                Auto-detect (Simplifi, Chase, U.S. Bank, Schwab, US Bank Advisors, Fidelity 401k, E*TRADE)
              </option>
              {importers.map((imp) => (
                <option key={imp.id} value={imp.id}>
                  {imp.label}
                </option>
              ))}
            </select>
            {importers.find((i) => i.id === selectedImporter) && (
              <p className="mt-1.5 text-xs text-slate-500">
                {importers.find((i) => i.id === selectedImporter)?.description}
              </p>
            )}
          </div>

          <div>
            <label className="mb-1.5 block text-xs font-semibold uppercase tracking-wide text-slate-500">
              Target Account (optional)
            </label>
            <select
              value={targetAccountId ?? ''}
              onChange={(e) => {
                const next = e.target.value ? Number(e.target.value) : null;
                setTargetAccountId(next);
                if (filename && fileContent) {
                  runPreview(filename, fileContent, selectedImporter, next);
                }
              }}
              className="w-full rounded-xl border border-slate-200 bg-white px-3 py-2.5 text-sm font-medium text-slate-900"
            >
              <option value="">Auto-detect from file / account mask</option>
              {balanceSheetAccounts.map((acc) => (
                <option key={acc.id} value={acc.id}>
                  {acc.name}
                  {acc.mask ? ` (••${acc.mask})` : ''}
                </option>
              ))}
            </select>
            <p className="mt-1.5 text-xs text-slate-500">
              Pick a specific account for single-account bank exports (e.g. Chase, U.S. Bank).
            </p>
          </div>
        </div>

        <label className="inline-flex min-h-10 cursor-pointer items-center gap-2.5 rounded-xl border border-slate-200 bg-slate-50/70 px-3.5 text-xs font-medium text-slate-700">
          <input
            type="checkbox"
            checked={applyRules}
            onChange={(e) => setApplyRules(e.target.checked)}
            className="h-4 w-4 rounded border-slate-300 text-blue-600"
          />
          Apply enabled categorization rules on import
        </label>

        <div className="flex items-center justify-between">
          <p className="text-xs text-slate-500">
            Supports Simplifi, Chase, U.S. Bank (Checking/Savings/Card), Schwab, U.S. Bancorp Advisors, Fidelity 401(k), and E*TRADE
            activity CSVs. Duplicates are automatically skipped and transfers auto-linked.
          </p>
          <button
            type="button"
            onClick={() => setPasteMode((v) => !v)}
            className="inline-flex shrink-0 items-center gap-1.5 text-xs font-semibold text-blue-600 hover:text-blue-700"
          >
            <ClipboardPaste className="h-3.5 w-3.5" />
            {pasteMode ? 'Switch to File Upload' : 'Paste CSV Text Instead'}
          </button>
        </div>

        {pasteMode ? (
          <div className="space-y-3">
            <textarea
              rows={8}
              value={pasteText}
              onChange={(e) => setPasteText(e.target.value)}
              placeholder="Paste transaction/activity CSV contents here (e.g. E*TRADE / Morgan Stanley activity)..."
              className="w-full rounded-xl border border-slate-200 bg-slate-50/70 p-3 font-mono text-xs text-slate-900 focus:border-blue-500 focus:bg-white focus:outline-none"
            />
            <div className="flex justify-end">
              <button
                type="button"
                disabled={loading || !pasteText.trim()}
                onClick={async () => {
                  const name = 'pasted-activity.csv';
                  setFilename(name);
                  setFileContent(pasteText);
                  await runPreview(name, pasteText, selectedImporter, targetAccountId);
                }}
                className="min-h-10 rounded-xl bg-slate-900 px-4 text-xs font-semibold text-white hover:bg-slate-800 disabled:opacity-40"
              >
                {loading ? 'Parsing...' : 'Preview Pasted CSV'}
              </button>
            </div>
          </div>
        ) : (
          <div
            onDragOver={(e) => {
              e.preventDefault();
              setIsDragging(true);
            }}
            onDragLeave={() => setIsDragging(false)}
            onDrop={(e) => {
              e.preventDefault();
              setIsDragging(false);
              const dropped = e.dataTransfer.files[0];
              if (dropped) handleFile(dropped);
            }}
            onClick={() => fileInputRef.current?.click()}
            className={`flex cursor-pointer flex-col items-center justify-center rounded-2xl border-2 border-dashed px-6 py-10 text-center transition ${
              isDragging
                ? 'border-blue-500 bg-blue-50/60'
                : 'border-slate-300 bg-slate-50/50 hover:border-slate-400 hover:bg-slate-50'
            }`}
          >
            <input
              ref={fileInputRef}
              type="file"
              accept=".csv,text/csv"
              className="hidden"
              onChange={(e) => {
                const f = e.target.files?.[0];
                if (f) handleFile(f);
                e.target.value = '';
              }}
            />
            <div className="flex h-12 w-12 items-center justify-center rounded-2xl bg-white text-blue-600 shadow-xs ring-1 ring-slate-200">
              <Upload className="h-6 w-6" />
            </div>
            <p className="mt-3 text-sm font-semibold text-slate-900">
              {filename ? filename : 'Drop a transaction CSV file here, or tap to choose from Files'}
            </p>
            <p className="mt-1 text-xs text-slate-500">
              Works for both banking (Simplifi, Chase, U.S. Bank) and brokerage activity exports.
            </p>
          </div>
        )}
      </div>

      {preview && (
        <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-2xs space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 className="flex items-center gap-2 text-base font-semibold text-slate-900">
                <FileSpreadsheet className="h-4 w-4 text-blue-600" />
                Import Preview ({preview.importerLabel})
              </h2>
              <p className="text-xs text-slate-500">
                Date range: {preview.dateRange.min ?? '—'} to {preview.dateRange.max ?? '—'} ·{' '}
                {preview.accountsDetected.length} accounts detected
              </p>
            </div>
            <button
              type="button"
              disabled={loading || preview.rowsNew === 0}
              onClick={handleCommit}
              className="min-h-11 rounded-xl bg-blue-600 px-5 text-sm font-semibold text-white hover:bg-blue-700 disabled:opacity-40"
            >
              {loading
                ? 'Importing...'
                : preview.rowsNew === 0
                  ? 'All Rows Already Imported'
                  : `Import ${preview.rowsNew.toLocaleString()} New Transactions`}
            </button>
          </div>

          <div className="grid grid-cols-3 gap-3">
            <div className="rounded-xl bg-slate-50 p-3">
              <p className="text-xs text-slate-500">Total Rows</p>
              <p className="tabular-nums text-lg font-bold text-slate-900">
                {preview.rowsTotal.toLocaleString()}
              </p>
            </div>
            <div className="rounded-xl bg-emerald-50 p-3">
              <p className="text-xs text-emerald-700">New to Import</p>
              <p className="tabular-nums text-lg font-bold text-emerald-800">
                {preview.rowsNew.toLocaleString()}
              </p>
            </div>
            <div className="rounded-xl bg-amber-50 p-3">
              <p className="text-xs text-amber-700">Duplicates Skipped</p>
              <p className="tabular-nums text-lg font-bold text-amber-800">
                {preview.rowsDuplicate.toLocaleString()}
              </p>
            </div>
          </div>

          {preview.warnings.length > 0 && (
            <div className="rounded-xl border border-amber-200 bg-amber-50 p-3 text-xs text-amber-900">
              <div className="flex items-center gap-1.5 font-semibold">
                <AlertTriangle className="h-4 w-4" />
                Warnings ({preview.warnings.length})
              </div>
              <ul className="mt-1 list-disc pl-5 space-y-0.5">
                {preview.warnings.slice(0, 8).map((w, i) => (
                  <li key={i}>{w}</li>
                ))}
              </ul>
            </div>
          )}

          <div className="overflow-x-auto rounded-xl border border-slate-200">
            <table className="w-full text-left text-xs">
              <thead className="bg-slate-50 text-slate-500">
                <tr>
                  <th className="px-3 py-2 font-semibold">Status</th>
                  <th className="px-3 py-2 font-semibold">Date</th>
                  <th className="px-3 py-2 font-semibold">Account</th>
                  <th className="px-3 py-2 font-semibold">Payee</th>
                  <th className="px-3 py-2 font-semibold">Category</th>
                  <th className="px-3 py-2 text-right font-semibold">Amount</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {preview.sampleRows.map((row, idx) => (
                  <tr key={idx} className={row.isDuplicate ? 'bg-slate-50/70 opacity-60' : ''}>
                    <td className="px-3 py-2">
                      {row.isDuplicate ? (
                        <span className="rounded bg-slate-200 px-1.5 py-0.5 text-[10px] font-medium text-slate-700">
                          Duplicate
                        </span>
                      ) : (
                        <span className="rounded bg-emerald-100 px-1.5 py-0.5 text-[10px] font-medium text-emerald-800">
                          New
                        </span>
                      )}
                    </td>
                    <td className="tabular-nums px-3 py-2 text-slate-600">{row.date}</td>
                    <td className="px-3 py-2 text-slate-700">{row.accountName}</td>
                    <td className="px-3 py-2 font-medium text-slate-900">{row.payee}</td>
                    <td className="px-3 py-2 text-slate-600">{row.categoryFullName}</td>
                    <td className="tabular-nums px-3 py-2 text-right font-medium text-slate-900">
                      {formatCents(row.amountCents, { showPlus: row.amountCents > 0 })}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-2xs">
        <div className="mb-3 flex items-center gap-2">
          <History className="h-4 w-4 text-slate-500" />
          <h2 className="text-base font-semibold text-slate-900">Banking Import History</h2>
        </div>

        {batches.length === 0 ? (
          <p className="py-6 text-center text-sm text-slate-400">No banking imports recorded yet.</p>
        ) : (
          <div className="divide-y divide-slate-100">
            {batches.map((b) => (
              <div
                key={b.id}
                className="flex flex-wrap items-center justify-between gap-3 py-3 text-sm"
              >
                <div className="min-w-0">
                  <p className="truncate font-medium text-slate-900">
                    #{b.id} · {b.filename}
                  </p>
                  <p className="text-xs text-slate-500">
                    {b.sourceType} · {b.rowsImported.toLocaleString()} imported,{' '}
                    {b.rowsSkipped.toLocaleString()} skipped · {b.createdAt}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => handleDeleteBatch(b)}
                  className="flex min-h-9 items-center gap-1.5 rounded-lg border border-slate-200 px-3 text-xs font-medium text-rose-600 hover:bg-rose-50"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                  Undo Batch
                </button>
              </div>
            ))}
          </div>
        )}
      </section>
    </div>
  );
}

function arrayBufferToBase64(buf: ArrayBuffer): string {
  const bytes = new Uint8Array(buf);
  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary);
}

function HoldingsImportSection({ onImportCommitted }: { onImportCommitted: () => void }) {
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [importers, setImporters] = useState<ImporterInfo[]>([]);
  const [selectedImporter, setSelectedImporter] = useState<string>('');
  const [asOfDate, setAsOfDate] = useState<string>('');
  const [snapshots, setSnapshots] = useState<InvestmentSnapshotDto[]>([]);

  const [filename, setFilename] = useState<string | null>(null);
  const [fileContent, setFileContent] = useState<string | null>(null);
  const [fileEncoding, setFileEncoding] = useState<'utf8' | 'base64'>('utf8');
  const [pasteMode, setPasteMode] = useState(false);
  const [pasteText, setPasteText] = useState('');
  const [preview, setPreview] = useState<HoldingsImportPreview | null>(null);
  const [commitResult, setCommitResult] = useState<HoldingsImportResult | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [isDragging, setIsDragging] = useState(false);

  const loadMetadata = async () => {
    const [impRes, snapRes] = await Promise.all([
      api.listHoldingsImporters(),
      api.listInvestmentSnapshots(),
    ]);
    setImporters(impRes.importers);
    setSnapshots(snapRes.snapshots);
  };

  useEffect(() => {
    loadMetadata();
  }, []);

  const runPreview = async (
    name: string,
    content: string,
    importerId?: string,
    dateOverride?: string,
    encoding: 'utf8' | 'base64' = 'utf8',
  ) => {
    setLoading(true);
    setError(null);
    setCommitResult(null);
    try {
      const res = await api.previewHoldingsImport({
        filename: name,
        content,
        encoding,
        importerId: importerId || undefined,
        asOfDate: dateOverride || undefined,
      });
      setPreview(res.preview);
    } catch (err) {
      setPreview(null);
      setError(err instanceof Error ? err.message : 'Failed to parse holdings file');
    } finally {
      setLoading(false);
    }
  };

  const handleFile = async (file: File) => {
    const isXlsx = file.name.toLowerCase().endsWith('.xlsx');
    const encoding: 'utf8' | 'base64' = isXlsx ? 'base64' : 'utf8';
    const content = isXlsx ? arrayBufferToBase64(await file.arrayBuffer()) : await file.text();
    setFilename(file.name);
    setFileContent(content);
    setFileEncoding(encoding);
    setPasteMode(false);
    await runPreview(file.name, content, selectedImporter, asOfDate, encoding);
  };

  const handlePreviewPaste = async () => {
    if (!pasteText.trim()) return;
    const name = 'pasted-holdings.csv';
    setFilename(name);
    setFileContent(pasteText);
    setFileEncoding('utf8');
    await runPreview(name, pasteText, selectedImporter, asOfDate, 'utf8');
  };

  const handleCommit = async () => {
    if (!filename || !fileContent) return;
    setLoading(true);
    setError(null);
    try {
      const res = await api.commitHoldingsImport({
        filename,
        content: fileContent,
        encoding: fileEncoding,
        importerId: selectedImporter || undefined,
        asOfDate: asOfDate || undefined,
      });
      setCommitResult(res.result);
      setPreview(null);
      setFilename(null);
      setFileContent(null);
      setFileEncoding('utf8');
      setPasteText('');
      await loadMetadata();
      onImportCommitted();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Holdings import failed');
    } finally {
      setLoading(false);
    }
  };

  const handleDeleteSnapshot = async (snap: InvestmentSnapshotDto) => {
    if (
      !confirm(
        `Delete snapshot #${snap.id} for "${snap.accountName}" (${snap.asOfDate}, ${formatCents(snap.totalValueCents)})?`,
      )
    ) {
      return;
    }
    await api.deleteInvestmentSnapshot(snap.id);
    await loadMetadata();
    onImportCommitted();
  };

  return (
    <div className="space-y-6">
      {commitResult && (
        <div className="rounded-2xl border border-emerald-200 bg-emerald-50 p-4 text-emerald-900">
          <div className="flex items-center gap-2 font-semibold">
            <CheckCircle2 className="h-5 w-5 text-emerald-600" />
            Holdings snapshot saved ({commitResult.snapshots.length}{' '}
            {commitResult.snapshots.length === 1 ? 'account' : 'accounts'})
          </div>
          <div className="mt-2 grid grid-cols-2 gap-2 text-xs sm:grid-cols-4">
            <div>
              Total value: <strong>{formatCents(commitResult.totalValueCents)}</strong>
            </div>
            <div>
              Holdings imported: <strong>{commitResult.totalHoldingsImported}</strong>
            </div>
            <div>
              New accounts: <strong>{commitResult.accountsCreated}</strong>
            </div>
            <div>
              Replaced same-day: <strong>{commitResult.snapshotsReplaced}</strong>
            </div>
          </div>
        </div>
      )}

      {error && (
        <div className="rounded-2xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-700">
          {error}
        </div>
      )}

      <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-2xs space-y-4">
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <div>
            <label className="mb-1.5 block text-xs font-semibold uppercase tracking-wide text-slate-500">
              Brokerage Format
            </label>
            <select
              value={selectedImporter}
              onChange={(e) => {
                const next = e.target.value;
                setSelectedImporter(next);
                if (filename && fileContent) {
                  runPreview(filename, fileContent, next, asOfDate, fileEncoding);
                }
              }}
              className="w-full rounded-xl border border-slate-200 bg-white px-3 py-2.5 text-sm font-medium text-slate-900"
            >
              <option value="">Auto-detect (Schwab, US Bank Advisors, Fidelity, Stock Plan)</option>
              {importers.map((imp) => (
                <option key={imp.id} value={imp.id}>
                  {imp.label}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label className="mb-1.5 block text-xs font-semibold uppercase tracking-wide text-slate-500">
              As-Of Date Override (optional)
            </label>
            <input
              type="date"
              value={asOfDate}
              onChange={(e) => {
                const next = e.target.value;
                setAsOfDate(next);
                if (filename && fileContent) {
                  runPreview(filename, fileContent, selectedImporter, next, fileEncoding);
                }
              }}
              className="w-full rounded-xl border border-slate-200 bg-white px-3 py-2.5 text-sm text-slate-900"
            />
          </div>
        </div>

        {/* Upload vs Paste toggle */}
        <div className="flex items-center justify-between">
          <p className="text-xs text-slate-500">
            Supports Schwab Positions, U.S. Bancorp Advisors, Fidelity 401(k), and ESPP/RSU Stock
            Plan CSV or Excel (.xlsx) exports.
          </p>
          <button
            type="button"
            onClick={() => setPasteMode((v) => !v)}
            className="inline-flex items-center gap-1.5 text-xs font-semibold text-blue-600 hover:text-blue-700"
          >
            <ClipboardPaste className="h-3.5 w-3.5" />
            {pasteMode ? 'Switch to File Upload' : 'Paste CSV Text Instead'}
          </button>
        </div>

        {pasteMode ? (
          <div className="space-y-3">
            <textarea
              rows={8}
              value={pasteText}
              onChange={(e) => setPasteText(e.target.value)}
              placeholder="Paste CSV contents here (e.g., ESPP & RSU Stock Plan export)..."
              className="w-full rounded-xl border border-slate-200 bg-slate-50/70 p-3 font-mono text-xs text-slate-900 focus:border-blue-500 focus:bg-white focus:outline-none"
            />
            <div className="flex justify-end">
              <button
                type="button"
                disabled={loading || !pasteText.trim()}
                onClick={handlePreviewPaste}
                className="min-h-10 rounded-xl bg-slate-900 px-4 text-xs font-semibold text-white hover:bg-slate-800 disabled:opacity-40"
              >
                {loading ? 'Parsing...' : 'Preview Pasted CSV'}
              </button>
            </div>
          </div>
        ) : (
          <div
            onDragOver={(e) => {
              e.preventDefault();
              setIsDragging(true);
            }}
            onDragLeave={() => setIsDragging(false)}
            onDrop={(e) => {
              e.preventDefault();
              setIsDragging(false);
              const dropped = e.dataTransfer.files[0];
              if (dropped) handleFile(dropped);
            }}
            onClick={() => fileInputRef.current?.click()}
            className={`flex cursor-pointer flex-col items-center justify-center rounded-2xl border-2 border-dashed px-6 py-10 text-center transition ${
              isDragging
                ? 'border-blue-500 bg-blue-50/60'
                : 'border-slate-300 bg-slate-50/50 hover:border-slate-400 hover:bg-slate-50'
            }`}
          >
            <input
              ref={fileInputRef}
              type="file"
              accept=".csv,.xlsx,text/csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
              className="hidden"
              onChange={(e) => {
                const f = e.target.files?.[0];
                if (f) handleFile(f);
                e.target.value = '';
              }}
            />
            <div className="flex h-12 w-12 items-center justify-center rounded-2xl bg-white text-blue-600 shadow-xs ring-1 ring-slate-200">
              <Upload className="h-6 w-6" />
            </div>
            <p className="mt-3 text-sm font-semibold text-slate-900">
              {filename ? filename : 'Drop a brokerage holdings CSV or .xlsx file here, or tap to browse'}
            </p>
            <p className="mt-1 text-xs text-slate-500">
              Re-importing on the same date updates that day&apos;s snapshot cleanly.
            </p>
          </div>
        )}
      </div>

      {/* Preview Panel */}
      {preview && (
        <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-2xs space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 className="flex items-center gap-2 text-base font-semibold text-slate-900">
                <FileSpreadsheet className="h-4 w-4 text-blue-600" />
                Holdings Preview ({preview.importerLabel})
              </h2>
              <p className="tabular-nums text-xs text-slate-500">
                {preview.accounts.length}{' '}
                {preview.accounts.length === 1 ? 'account' : 'accounts'} · {preview.totalHoldings}{' '}
                holdings · {formatCents(preview.totalValueCents)} total
              </p>
            </div>
            <button
              type="button"
              disabled={loading}
              onClick={handleCommit}
              className="min-h-11 rounded-xl bg-blue-600 px-5 text-sm font-semibold text-white hover:bg-blue-700 disabled:opacity-40"
            >
              {loading ? 'Saving...' : 'Save Holdings Snapshot'}
            </button>
          </div>

          <div className="space-y-4">
            {preview.accounts.map((acc) => (
              <div
                key={`${acc.accountName}-${acc.asOfDate}`}
                className="rounded-xl border border-slate-200 overflow-hidden"
              >
                <div className="flex flex-wrap items-center justify-between gap-2 bg-slate-50 px-4 py-3 text-xs">
                  <div>
                    <span className="font-semibold text-slate-900">{acc.accountName}</span>
                    <span className="ml-2 text-slate-500">
                      as of {acc.asOfDate} · {acc.holdingsCount} holdings
                    </span>
                    {acc.replacesExistingSnapshot && (
                      <span className="ml-2 rounded bg-amber-100 px-1.5 py-0.5 font-medium text-amber-800">
                        Replaces existing {acc.asOfDate} snapshot
                      </span>
                    )}
                  </div>
                  <span className="tabular-nums font-bold text-slate-900">
                    {formatCents(acc.totalValueCents)}
                  </span>
                </div>
                <div className="overflow-x-auto">
                  <table className="w-full text-left text-xs">
                    <thead className="border-y border-slate-100 text-slate-500">
                      <tr>
                        <th className="px-3 py-2 font-semibold">Symbol</th>
                        <th className="px-3 py-2 font-semibold">Description</th>
                        <th className="px-3 py-2 text-right font-semibold">Qty</th>
                        <th className="px-3 py-2 text-right font-semibold">Value</th>
                        <th className="px-3 py-2 text-right font-semibold">Gain/Loss</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {acc.sampleHoldings.map((h, i) => (
                        <tr key={i}>
                          <td className="px-3 py-1.5 font-bold text-slate-900">{h.symbol}</td>
                          <td className="max-w-xs truncate px-3 py-1.5 text-slate-600">
                            {h.description}
                          </td>
                          <td className="tabular-nums px-3 py-1.5 text-right text-slate-700">
                            {h.quantity}
                          </td>
                          <td className="tabular-nums px-3 py-1.5 text-right font-medium text-slate-900">
                            {formatCents(h.marketValueCents)}
                          </td>
                          <td className="tabular-nums px-3 py-1.5 text-right text-slate-600">
                            {h.gainLossCents !== null
                              ? formatCents(h.gainLossCents, { showPlus: true })
                              : '—'}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Snapshot History */}
      <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-2xs">
        <div className="mb-3 flex items-center gap-2">
          <History className="h-4 w-4 text-slate-500" />
          <h2 className="text-base font-semibold text-slate-900">Holdings Snapshot History</h2>
        </div>

        {snapshots.length === 0 ? (
          <p className="py-6 text-center text-sm text-slate-400">
            No investment snapshots imported yet.
          </p>
        ) : (
          <div className="divide-y divide-slate-100">
            {snapshots.map((s) => (
              <div
                key={s.id}
                className="flex flex-wrap items-center justify-between gap-3 py-3 text-sm"
              >
                <div className="min-w-0">
                  <p className="truncate font-medium text-slate-900">
                    {s.accountName}{' '}
                    <span className="tabular-nums font-bold">
                      · {formatCents(s.totalValueCents)}
                    </span>
                  </p>
                  <p className="text-xs text-slate-500">
                    As of {s.asOfDate} · {s.holdingsCount} holdings · {s.filename} ({s.sourceType})
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => handleDeleteSnapshot(s)}
                  className="flex min-h-9 items-center gap-1.5 rounded-lg border border-slate-200 px-3 text-xs font-medium text-rose-600 hover:bg-rose-50"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                  Delete
                </button>
              </div>
            ))}
          </div>
        )}
      </section>
    </div>
  );
}
