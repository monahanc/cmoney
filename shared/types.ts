export type AccountType =
  | 'checking'
  | 'savings'
  | 'credit_card'
  | 'investment'
  | 'cash'
  | 'loan'
  | 'other';

export type CategoryKind = 'expense' | 'income' | 'transfer' | 'uncategorized';

export type RuleMatchField = 'payee' | 'original_payee' | 'account' | 'notes';
export type RuleMatchType = 'contains' | 'starts_with' | 'exact' | 'regex';

export const CATEGORY_COLORS = [
  '#2563eb',
  '#0d9488',
  '#7c3aed',
  '#d97706',
  '#e11d48',
  '#059669',
  '#ea580c',
  '#4f46e5',
  '#0891b2',
  '#db2777',
  '#65a30d',
  '#64748b',
] as const;

export function pickColorForName(name: string): string {
  const lower = name.toLowerCase();
  if (lower.includes('uncategorized')) return '#94a3b8';
  if (lower.includes('transfer') || lower.includes('credit card payment')) return '#64748b';
  if (lower.includes('income') || lower.includes('salary') || lower.includes('interest')) {
    return '#059669';
  }
  let hash = 0;
  for (let i = 0; i < lower.length; i++) {
    hash = (hash * 31 + lower.charCodeAt(i)) >>> 0;
  }
  return CATEGORY_COLORS[hash % CATEGORY_COLORS.length];
}

export interface AccountDto {
  id: number;
  name: string;
  institution: string | null;
  accountType: AccountType;
  mask: string | null;
  openingBalanceCents: number;
  balanceCents: number;
  transactionCount: number;
  lastTransactionDate: string | null;
  isHidden: boolean;
  notes: string | null;
}

export interface CategoryDto {
  id: number;
  name: string;
  parentId: number | null;
  fullName: string;
  kind: CategoryKind;
  color: string;
  transactionCount: number;
  totalSpentCents: number;
}

export interface TagDto {
  id: number;
  name: string;
  color: string;
  transactionCount?: number;
}

export interface TransferPeerDto {
  id: number;
  accountId: number;
  accountName: string;
  date: string;
  amountCents: number;
}

export interface TransactionDto {
  id: number;
  accountId: number;
  accountName: string;
  accountType: AccountType;
  date: string; // YYYY-MM-DD
  payee: string;
  originalPayee: string;
  categoryId: number | null;
  categoryName: string | null;
  categoryFullName: string | null;
  categoryColor: string | null;
  categoryKind: CategoryKind | null;
  amountCents: number;
  isReviewed: boolean;
  isExcluded: boolean;
  isTransfer: boolean;
  transferPairId: number | null;
  transferPeer: TransferPeerDto | null;
  notes: string | null;
  importBatchId: number | null;
  importSource: string | null;
  tags: TagDto[];
}

export interface TransactionsPageDto {
  transactions: TransactionDto[];
  total: number;
  limit: number;
  offset: number;
  sumCents: number;
}

export interface RuleDto {
  id: number;
  name: string;
  priority: number;
  enabled: boolean;
  matchField: RuleMatchField;
  matchType: RuleMatchType;
  matchValue: string;
  accountId: number | null;
  accountName: string | null;
  minAmountCents: number | null;
  maxAmountCents: number | null;
  setPayee: string | null;
  setCategoryId: number | null;
  setCategoryFullName: string | null;
  setExcluded: boolean | null;
  setTagId: number | null;
  setTagName: string | null;
}

export interface ImporterInfo {
  id: string;
  label: string;
  description: string;
  fileExtensions: string[];
}

export interface ImportBatch {
  id: number;
  sourceType: string;
  filename: string;
  rowsTotal: number;
  rowsImported: number;
  rowsSkipped: number;
  createdAt: string;
}

export interface ImportPreviewRow {
  date: string;
  accountName: string;
  payee: string;
  categoryFullName: string;
  amountCents: number;
  isReviewed: boolean;
  isExcluded: boolean;
  isTransfer: boolean;
  isDuplicate: boolean;
}

export interface ImportPreview {
  importerId: string;
  importerLabel: string;
  rowsTotal: number;
  rowsNew: number;
  rowsDuplicate: number;
  dateRange: { min: string | null; max: string | null };
  accountsDetected: string[];
  newAccounts: string[];
  sampleRows: ImportPreviewRow[];
  warnings: string[];
}

export interface ImportResult {
  batch: ImportBatch;
  accountsCreated: number;
  categoriesCreated: number;
  transfersMatched: number;
  rulesApplied: number;
  warnings: string[];
}

export interface MonthlyCashFlowPoint {
  month: string; // YYYY-MM
  incomeCents: number;
  expenseCents: number; // positive magnitude
  netCents: number;
}

export interface CategorySpendingItem {
  categoryId: number | null;
  name: string;
  fullName: string;
  color: string;
  amountCents: number; // positive magnitude
  transactionCount: number;
  subcategories: Array<{
    categoryId: number;
    name: string;
    fullName: string;
    amountCents: number;
    transactionCount: number;
  }>;
}

export interface OverviewData {
  period: {
    startDate: string;
    endDate: string;
  };
  totals: {
    incomeCents: number;
    expenseCents: number;
    netCents: number;
    savingsRate: number | null;
    transactionCount: number;
    unreviewedCount: number;
    uncategorizedCount: number;
  };
  cashFlow: MonthlyCashFlowPoint[];
  spendingByCategory: CategorySpendingItem[];
  accounts: AccountDto[];
  dateBounds: {
    minDate: string | null;
    maxDate: string | null;
  };
}
