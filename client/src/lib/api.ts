import type {
  AccountDto,
  AccountType,
  AiCategorizeApplyResultDto,
  AiCategorizePreviewDto,
  AiCategorizeStatusDto,
  CategoryDto,
  CategoryKind,
  HoldingsImportPreview,
  HoldingsImportResult,
  ImportBatch,
  ImporterInfo,
  ImportPreview,
  ImportResult,
  InvestmentsOverviewDto,
  InvestmentSnapshotDto,
  OverviewData,
  RuleDto,
  RuleMatchField,
  RuleMatchType,
  TagDto,
  TaxYearSummaryDto,
  TransactionDto,
  TransactionsPageDto,
} from '@shared/types';

async function request<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, {
    headers: {
      'Content-Type': 'application/json',
      ...(init?.headers ?? {}),
    },
    ...init,
  });

  if (!res.ok) {
    let message = `Request failed (${res.status})`;
    try {
      const data = (await res.json()) as { error?: string | { formErrors?: string[] } };
      if (typeof data.error === 'string') {
        message = data.error;
      } else if (data.error) {
        message = JSON.stringify(data.error);
      }
    } catch {
      // ignore non-JSON body
    }
    throw new Error(message);
  }
  return (await res.json()) as T;
}

export interface TransactionQuery {
  q?: string;
  accountId?: number | null;
  categoryId?: number | null;
  tagId?: number | null;
  startDate?: string;
  endDate?: string;
  status?: 'all' | 'unreviewed' | 'reviewed' | 'uncategorized' | 'excluded' | 'transfers' | 'spending' | 'income';
  scope?: 'all' | 'banking' | 'investments';
  sort?: 'date_desc' | 'date_asc' | 'amount_asc' | 'amount_desc' | 'payee_asc';
  limit?: number;
  offset?: number;
}

export type TransactionQueryParams = TransactionQuery;

export interface TransferCandidate {
  id: number;
  accountId: number;
  accountName: string;
  date: string;
  payee: string;
  amountCents: number;
}

export type TransferCandidateDto = TransferCandidate;

export interface RuleRunResult {
  matchedCount: number;
  updatedCount: number;
  sampleMatches: Array<{
    transactionId: number;
    date: string;
    payee: string;
    amountCents: number;
    ruleNames: string[];
    newCategory: string | null;
    newPayee: string | null;
  }>;
}

export interface HealthInfo {
  status: string;
  service: string;
  gitSha: string;
  commitTime: string | null;
  timestamp: string;
}

export const api = {
  getHealth() {
    return request<HealthInfo>('/api/health');
  },

  // Overview
  getOverview(params?: { startDate?: string; endDate?: string }) {
    const qs = new URLSearchParams();
    if (params?.startDate) qs.set('startDate', params.startDate);
    if (params?.endDate) qs.set('endDate', params.endDate);
    const suffix = qs.toString() ? `?${qs.toString()}` : '';
    return request<OverviewData>(`/api/overview${suffix}`);
  },

  // Transactions
  listTransactions(query: TransactionQuery = {}) {
    const qs = new URLSearchParams();
    if (query.q) qs.set('q', query.q);
    if (query.accountId) qs.set('accountId', String(query.accountId));
    if (query.categoryId) qs.set('categoryId', String(query.categoryId));
    if (query.tagId) qs.set('tagId', String(query.tagId));
    if (query.startDate) qs.set('startDate', query.startDate);
    if (query.endDate) qs.set('endDate', query.endDate);
    if (query.status && query.status !== 'all') qs.set('status', query.status);
    if (query.scope && query.scope !== 'all') qs.set('scope', query.scope);
    if (query.sort) qs.set('sort', query.sort);
    if (query.limit !== undefined) qs.set('limit', String(query.limit));
    if (query.offset !== undefined) qs.set('offset', String(query.offset));
    return request<TransactionsPageDto>(`/api/transactions?${qs.toString()}`);
  },

  createTransaction(payload: {
    accountId: number;
    date: string;
    payee: string;
    categoryId?: number | null;
    amountCents: number;
    isReviewed?: boolean;
    isExcluded?: boolean;
    isTransfer?: boolean;
    notes?: string | null;
    tagIds?: number[];
  }) {
    return request<{ transaction: TransactionDto }>('/api/transactions', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  updateTransaction(
    id: number,
    payload: {
      accountId?: number;
      date?: string;
      payee?: string;
      categoryId?: number | null;
      amountCents?: number;
      isReviewed?: boolean;
      isExcluded?: boolean;
      isTransfer?: boolean;
      notes?: string | null;
      tagIds?: number[];
    },
  ) {
    return request<{ transaction: TransactionDto }>(`/api/transactions/${id}`, {
      method: 'PATCH',
      body: JSON.stringify(payload),
    });
  },

  deleteTransaction(id: number) {
    return request<{ deleted: boolean }>(`/api/transactions/${id}`, { method: 'DELETE' });
  },

  bulkUpdateTransactions(payload: {
    ids: number[];
    action:
      | 'mark_reviewed'
      | 'mark_unreviewed'
      | 'set_category'
      | 'add_tag'
      | 'remove_tag'
      | 'set_excluded'
      | 'delete';
    categoryId?: number | null;
    tagId?: number;
    isExcluded?: boolean;
  }) {
    return request<{ affected: number }>('/api/transactions/bulk', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  getTransferCandidates(txId: number) {
    return request<{ candidates: TransferCandidate[] }>(
      `/api/transactions/${txId}/transfer-candidates`,
    );
  },

  linkTransfer(txId: number, peerTransactionId: number) {
    return request<{ transaction: TransactionDto }>(`/api/transactions/${txId}/link-transfer`, {
      method: 'POST',
      body: JSON.stringify({ peerTransactionId }),
    });
  },

  unlinkTransfer(txId: number) {
    return request<{ transaction: TransactionDto }>(`/api/transactions/${txId}/unlink-transfer`, {
      method: 'POST',
    });
  },

  // Accounts
  listAccounts() {
    return request<{ accounts: AccountDto[] }>('/api/accounts');
  },

  createAccount(payload: {
    name: string;
    institution?: string | null;
    accountType: AccountType;
    mask?: string | null;
    openingBalanceCents?: number;
    notes?: string | null;
  }) {
    return request<AccountDto>('/api/accounts', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  updateAccount(
    id: number,
    payload: {
      name?: string;
      institution?: string | null;
      accountType?: AccountType;
      mask?: string | null;
      openingBalanceCents?: number;
      isHidden?: boolean;
      notes?: string | null;
    },
  ) {
    return request<AccountDto>(`/api/accounts/${id}`, {
      method: 'PATCH',
      body: JSON.stringify(payload),
    });
  },

  calibrateAccountBalance(id: number, currentBalanceCents: number) {
    return request<AccountDto>(`/api/accounts/${id}/calibrate-balance`, {
      method: 'POST',
      body: JSON.stringify({ currentBalanceCents }),
    });
  },

  autoMatchTransfers() {
    return request<{ matchedPairs: number }>('/api/accounts/match-transfers', {
      method: 'POST',
    });
  },

  // Categories
  listCategories() {
    return request<{ categories: CategoryDto[] }>('/api/categories');
  },

  createCategory(payload: {
    name: string;
    parentId?: number | null;
    kind: CategoryKind;
    color?: string;
  }) {
    return request<CategoryDto>('/api/categories', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  updateCategory(
    id: number,
    payload: {
      name?: string;
      parentId?: number | null;
      kind?: CategoryKind;
      color?: string;
    },
  ) {
    return request<CategoryDto>(`/api/categories/${id}`, {
      method: 'PATCH',
      body: JSON.stringify(payload),
    });
  },

  deleteCategory(id: number) {
    return request<{ deleted: boolean }>(`/api/categories/${id}`, { method: 'DELETE' });
  },

  // Tags
  listTags() {
    return request<{ tags: TagDto[] }>('/api/tags');
  },

  createTag(payload: { name: string; color: string }) {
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
    return request<{ deleted: boolean }>(`/api/tags/${id}`, { method: 'DELETE' });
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
    setCategoryId?: number | null;
    setExcluded?: boolean | null;
    setTagId?: number | null;
  }) {
    return request<RuleDto>('/api/rules', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  updateRule(id: number, payload: Partial<Omit<RuleDto, 'id' | 'accountName' | 'setCategoryFullName' | 'setTagName'>>) {
    return request<RuleDto>(`/api/rules/${id}`, {
      method: 'PATCH',
      body: JSON.stringify(payload),
    });
  },

  deleteRule(id: number) {
    return request<{ deleted: boolean }>(`/api/rules/${id}`, { method: 'DELETE' });
  },

  previewRules(payload: { ruleId?: number; onlyUncategorized?: boolean; onlyUnreviewed?: boolean }) {
    return request<RuleRunResult>('/api/rules/preview', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  applyRules(payload: { ruleId?: number; onlyUncategorized?: boolean; onlyUnreviewed?: boolean }) {
    return request<RuleRunResult>('/api/rules/apply', {
      method: 'POST',
      body: JSON.stringify(payload),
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
    return request<{ deleted: boolean }>(`/api/imports/batches/${id}`, { method: 'DELETE' });
  },

  // Investments
  getInvestmentsOverview() {
    return request<InvestmentsOverviewDto>('/api/investments/overview');
  },

  getTaxSummary(year?: number) {
    const suffix = year ? `?year=${year}` : '';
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
