import type {
  AiCategorizeApplyResultDto,
  AiCategorizePreviewDto,
  AiCategorizeStatusDto,
  HoldingsImportPreview,
  HoldingsImportResult,
  ImportBatch,
  ImporterInfo,
  ImportPreview,
  ImportResult,
  InvestmentSnapshotDto,
  InvestmentsOverviewDto,
  JournalEntriesPageDto,
  JournalEntryDto,
  LedgerAccountClass,
  LedgerAccountDto,
  LedgerAccountSubtype,
  OverviewData,
  QuoteApplyItemDto,
  QuoteApplyResultDto,
  QuoteRefreshPreviewDto,
  RuleDto,
  RuleMatchField,
  RuleMatchType,
  SplitInputDto,
  TagDto,
  TaxYearSummaryDto,
} from '@shared/types';

export interface HealthInfo {
  status: string;
  service: string;
  gitSha: string;
  commitTime: string | null;
  timestamp: string;
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(path, {
    ...init,
    headers: {
      'Content-Type': 'application/json',
      ...(init?.headers ?? {}),
    },
  });
  const text = await res.text();
  const data = text ? JSON.parse(text) : null;
  if (!res.ok) {
    const message =
      (data && typeof data === 'object' && 'error' in data && typeof data.error === 'string'
        ? data.error
        : null) || `Request failed (${res.status})`;
    throw new Error(message);
  }
  return data as T;
}

export interface TransactionQueryParams {
  q?: string;
  accountId?: number | string | null;
  offsetAccountId?: number | string | null;
  categoryId?: number | string | null;
  tagId?: number | string | null;
  startDate?: string;
  endDate?: string;
  status?:
    | 'all'
    | 'unreviewed'
    | 'reviewed'
    | 'imbalanced'
    | 'uncategorized'
    | 'splits'
    | 'spending'
    | 'income'
    | 'transfers';
  scope?: 'banking' | 'investments' | 'all';
  sort?: 'date_desc' | 'date_asc' | 'amount_asc' | 'amount_desc' | 'payee_asc';
  limit?: number;
  offset?: number;
}

export const api = {
  getHealth() {
    return request<HealthInfo>('/api/health');
  },

  // Overview
  getOverview(params?: { startDate?: string; endDate?: string }) {
    const sp = new URLSearchParams();
    if (params?.startDate) sp.set('startDate', params.startDate);
    if (params?.endDate) sp.set('endDate', params.endDate);
    const qs = sp.toString();
    return request<OverviewData>(`/api/overview${qs ? `?${qs}` : ''}`);
  },

  // Journal Entries / Register
  listTransactions(params: TransactionQueryParams = {}) {
    const sp = new URLSearchParams();
    for (const [k, v] of Object.entries(params)) {
      if (v !== undefined && v !== null && v !== '') {
        sp.set(k, String(v));
      }
    }
    const qs = sp.toString();
    return request<JournalEntriesPageDto>(`/api/transactions${qs ? `?${qs}` : ''}`);
  },

  getTransaction(id: number) {
    return request<JournalEntryDto>(`/api/transactions/${id}`);
  },

  createTransaction(payload: {
    date: string;
    description: string;
    notes?: string | null;
    isReviewed?: boolean;
    splits: SplitInputDto[];
    tagIds?: number[];
  }) {
    return request<JournalEntryDto>('/api/transactions', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  updateTransaction(
    id: number,
    payload: {
      date?: string;
      description?: string;
      notes?: string | null;
      isReviewed?: boolean;
      splits?: SplitInputDto[];
      tagIds?: number[];
    },
  ) {
    return request<JournalEntryDto>(`/api/transactions/${id}`, {
      method: 'PATCH',
      body: JSON.stringify(payload),
    });
  },

  deleteTransaction(id: number) {
    return request<{ deleted: boolean }>(`/api/transactions/${id}`, {
      method: 'DELETE',
    });
  },

  bulkUpdateTransactions(payload: {
    ids: number[];
    action:
      | 'mark_reviewed'
      | 'mark_unreviewed'
      | 'set_offset_account'
      | 'add_tag'
      | 'remove_tag'
      | 'delete';
    offsetAccountId?: number;
    tagId?: number;
  }) {
    return request<{ affected: number }>('/api/transactions/bulk', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  // Unified Chart of Accounts
  listAccounts() {
    return request<{ accounts: LedgerAccountDto[] }>('/api/accounts');
  },

  createAccount(payload: {
    name: string;
    parentId?: number | null;
    accountClass: LedgerAccountClass;
    subtype?: LedgerAccountSubtype;
    institution?: string | null;
    mask?: string | null;
    color?: string;
    openingBalanceCents?: number;
    notes?: string | null;
  }) {
    return request<LedgerAccountDto>('/api/accounts', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  updateAccount(
    id: number,
    payload: {
      name?: string;
      parentId?: number | null;
      accountClass?: LedgerAccountClass;
      subtype?: LedgerAccountSubtype;
      institution?: string | null;
      mask?: string | null;
      color?: string;
      isHidden?: boolean;
      notes?: string | null;
    },
  ) {
    return request<LedgerAccountDto>(`/api/accounts/${id}`, {
      method: 'PATCH',
      body: JSON.stringify(payload),
    });
  },

  calibrateAccountBalance(id: number, currentBalanceCents: number) {
    return request<LedgerAccountDto>(`/api/accounts/${id}/calibrate-balance`, {
      method: 'POST',
      body: JSON.stringify({ currentBalanceCents }),
    });
  },

  autoMatchTransfers() {
    return request<{ matchedPairs: number }>('/api/accounts/match-transfers', {
      method: 'POST',
    });
  },

  deleteAccount(id: number) {
    return request<{ deleted: boolean }>(`/api/accounts/${id}`, {
      method: 'DELETE',
    });
  },

  // Tags
  listTags() {
    return request<{ tags: TagDto[] }>('/api/tags');
  },

  createTag(payload: { name: string; color?: string }) {
    return request<TagDto>('/api/tags', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  updateTag(id: number, payload: { name?: string; color?: string }) {
    return request<TagDto>(`/api/tags/${id}`, {
      method: 'PATCH',
      body: JSON.stringify(payload),
    });
  },

  deleteTag(id: number) {
    return request<{ deleted: boolean }>(`/api/tags/${id}`, {
      method: 'DELETE',
    });
  },

  // Rules
  listRules() {
    return request<{ rules: RuleDto[] }>('/api/rules');
  },

  createRule(payload: {
    name: string;
    priority?: number;
    enabled?: boolean;
    matchField: RuleMatchField;
    matchType: RuleMatchType;
    matchValue: string;
    accountId?: number | null;
    minAmountCents?: number | null;
    maxAmountCents?: number | null;
    setPayee?: string | null;
    setOffsetAccountId?: number | null;
    setTagId?: number | null;
  }) {
    return request<RuleDto>('/api/rules', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  updateRule(
    id: number,
    payload: Partial<{
      name: string;
      priority: number;
      enabled: boolean;
      matchField: RuleMatchField;
      matchType: RuleMatchType;
      matchValue: string;
      accountId: number | null;
      minAmountCents: number | null;
      maxAmountCents: number | null;
      setPayee: string | null;
      setOffsetAccountId: number | null;
      setTagId: number | null;
    }>,
  ) {
    return request<RuleDto>(`/api/rules/${id}`, {
      method: 'PATCH',
      body: JSON.stringify(payload),
    });
  },

  deleteRule(id: number) {
    return request<{ deleted: boolean }>(`/api/rules/${id}`, {
      method: 'DELETE',
    });
  },

  previewRules(payload?: {
    ruleId?: number;
    onlyUncategorized?: boolean;
    onlyUnreviewed?: boolean;
  }) {
    return request<{ matchedCount: number; updatedCount: number }>('/api/rules/preview', {
      method: 'POST',
      body: JSON.stringify(payload ?? {}),
    });
  },

  applyRules(payload?: {
    ruleId?: number;
    onlyUncategorized?: boolean;
    onlyUnreviewed?: boolean;
  }) {
    return request<{ matchedCount: number; updatedCount: number }>('/api/rules/apply', {
      method: 'POST',
      body: JSON.stringify(payload ?? {}),
    });
  },

  // Imports
  listImporters() {
    return request<{ importers: ImporterInfo[] }>('/api/imports/importers');
  },

  listImportBatches() {
    return request<{ batches: ImportBatch[] }>('/api/imports/batches');
  },

  previewImport(payload: {
    content: string;
    filename: string;
    importerId?: string;
    accountId?: number;
  }) {
    return request<{ preview: ImportPreview }>('/api/imports/preview', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  commitImport(payload: {
    content: string;
    filename: string;
    importerId?: string;
    applyRules?: boolean;
    accountId?: number;
  }) {
    return request<{ result: ImportResult }>('/api/imports/commit', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  deleteImportBatch(id: number) {
    return request<{ deleted: boolean }>(`/api/imports/batches/${id}`, {
      method: 'DELETE',
    });
  },

  // Investments & Holdings
  getInvestmentsOverview() {
    return request<InvestmentsOverviewDto>('/api/investments/overview');
  },

  getTaxSummary(year?: number) {
    const suffix = year ? `?year=${encodeURIComponent(String(year))}` : '';
    return request<TaxYearSummaryDto>(`/api/investments/tax-summary${suffix}`);
  },

  listHoldingsImporters() {
    return request<{ importers: ImporterInfo[] }>('/api/investments/importers');
  },

  listInvestmentSnapshots() {
    return request<{ snapshots: InvestmentSnapshotDto[] }>('/api/investments/snapshots');
  },

  previewHoldingsImport(payload: {
    content: string;
    filename: string;
    importerId?: string;
    asOfDate?: string;
    encoding?: 'utf8' | 'base64';
  }) {
    return request<{ preview: HoldingsImportPreview }>('/api/investments/import/preview', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  commitHoldingsImport(payload: {
    content: string;
    filename: string;
    importerId?: string;
    asOfDate?: string;
    encoding?: 'utf8' | 'base64';
  }) {
    return request<{ result: HoldingsImportResult }>('/api/investments/import/commit', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  deleteInvestmentSnapshot(id: number) {
    return request<{ deleted: boolean }>(`/api/investments/snapshots/${id}`, {
      method: 'DELETE',
    });
  },

  previewQuoteRefresh() {
    return request<{ preview: QuoteRefreshPreviewDto }>('/api/investments/quotes/preview', {
      method: 'POST',
    });
  },

  applyQuotes(quotes: QuoteApplyItemDto[]) {
    return request<{ result: QuoteApplyResultDto }>('/api/investments/quotes/apply', {
      method: 'POST',
      body: JSON.stringify({ quotes }),
    });
  },

  // AI Categorization (Gemini)
  getAiCategorizeStatus() {
    return request<AiCategorizeStatusDto>('/api/ai/categorize/status');
  },

  previewAiCategorize(payload?: {
    accountId?: number;
    transactionIds?: number[];
    limit?: number;
    model?: string;
  }) {
    return request<AiCategorizePreviewDto>('/api/ai/categorize/preview', {
      method: 'POST',
      body: JSON.stringify(payload ?? {}),
    });
  },

  applyAiCategorize(payload: {
    assignments: Array<{ transactionId: number; categoryId: number }>;
    markReviewed?: boolean;
  }) {
    return request<AiCategorizeApplyResultDto>('/api/ai/categorize/apply', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },
};
