export type AccountType =
  | 'checking'
  | 'savings'
  | 'credit_card'
  | 'investment'
  | 'cash'
  | 'receivable'
  | 'loan'
  | 'other';

export type LedgerAccountClass = 'asset' | 'liability' | 'income' | 'expense' | 'equity';

export type LedgerAccountSubtype =
  | 'checking'
  | 'savings'
  | 'credit_card'
  | 'investment'
  | 'cash'
  | 'receivable'
  | 'loan'
  | 'income'
  | 'expense'
  | 'opening_balances'
  | 'imbalance'
  | 'investment_trade'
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

export interface LedgerAccountDto {
  id: number;
  name: string;
  parentId: number | null;
  fullName: string;
  accountClass: LedgerAccountClass;
  subtype: LedgerAccountSubtype;
  institution: string | null;
  mask: string | null;
  color: string;
  isHidden: boolean;
  isSystem: boolean;
  notes: string | null;
  balanceCents: number;
  splitCount: number;
  lastEntryDate: string | null;
}

export interface AccountDto {
  id: number;
  name: string;
  fullName: string;
  parentId: number | null;
  accountClass: LedgerAccountClass;
  subtype: LedgerAccountSubtype;
  institution: string | null;
  accountType: AccountType;
  mask: string | null;
  color: string;
  balanceCents: number;
  transactionCount: number;
  lastTransactionDate: string | null;
  isHidden: boolean;
  isSystem: boolean;
  notes: string | null;
}

export interface TagDto {
  id: number;
  name: string;
  color: string;
  transactionCount?: number;
}

export interface SplitDto {
  id: number;
  entryId: number;
  accountId: number;
  accountName: string;
  accountFullName: string;
  accountClass: LedgerAccountClass;
  accountSubtype: LedgerAccountSubtype;
  accountColor: string;
  amountCents: number; // Debit = positive, Credit = negative
  memo: string | null;
  importBatchId: number | null;
  importSource: string | null;
  activityType: InvestmentActivityType | null;
  symbol: string | null;
  quantity: number | null;
  unitPrice: number | null;
  feesCents: number | null;
  settlementDate: string | null;
}

export interface SplitInputDto {
  accountId: number;
  amountCents: number; // Debit = positive, Credit = negative
  memo?: string | null;
}

export type InvestmentActivityType =
  | 'buy'
  | 'sell'
  | 'dividend'
  | 'qualified_dividend'
  | 'reinvest'
  | 'interest'
  | 'foreign_tax'
  | 'contribution_employee'
  | 'contribution_employer'
  | 'fee'
  | 'deposit'
  | 'withdrawal'
  | 'transfer'
  | 'tax_withholding'
  | 'other';

export interface JournalEntryDto {
  id: number;
  date: string; // YYYY-MM-DD
  description: string;
  originalDescription: string;
  notes: string | null;
  isReviewed: boolean;
  tags: TagDto[];
  splits: SplitDto[];
  // Register projection fields (from focused account or primary balance-sheet split)
  primaryAccountId: number;
  primaryAccountName: string;
  primaryAccountClass: LedgerAccountClass;
  primaryAccountSubtype: LedgerAccountSubtype;
  amountCents: number; // Signed from primary/focused account perspective (+ Debit, - Credit)
  debitCents: number;
  creditCents: number;
  offsetAccountId: number | null;
  offsetAccountName: string;
  offsetAccountClass: LedgerAccountClass | null;
  offsetAccountColor: string | null;
  isSplit: boolean;
  isImbalanced: boolean;
  isTransfer: boolean;
  runningBalanceCents?: number | null;
  activityType: InvestmentActivityType | null;
  symbol: string | null;
  quantity: number | null;
  unitPrice: number | null;
  feesCents: number | null;
  settlementDate: string | null;
}

export interface JournalEntriesPageDto {
  entries: JournalEntryDto[];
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
  setOffsetAccountId: number | null;
  setOffsetAccountFullName: string | null;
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

export interface NetWorthSummary {
  netWorthCents: number;
  totalAssetsCents: number;
  cashCents: number;
  investmentsCents: number;
  otherAssetsCents: number;
  liabilitiesCents: number; // negative for debt/credit balances owed
}

export interface OverviewData {
  period: {
    startDate: string;
    endDate: string;
  };
  netWorth: NetWorthSummary;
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

export type AssetClass =
  | 'equity'
  | 'etf'
  | 'mutual_fund'
  | 'cash'
  | 'fixed_income'
  | 'crypto'
  | 'other';

export type HoldingLotType = 'position' | 'espp' | 'rsu';

export interface InvestmentHoldingDto {
  id: number;
  snapshotId: number;
  accountId: number;
  accountName: string;
  institution: string | null;
  asOfDate: string;
  symbol: string;
  description: string;
  assetClass: AssetClass;
  quantity: number;
  unitPrice: number | null;
  marketValueCents: number;
  costBasisCents: number | null;
  gainLossCents: number | null;
  dayChangeCents: number | null;
  lotType: HoldingLotType | null;
  acquiredDate: string | null;
  grantNumber: string | null;
  grantedQty: number | null;
  vestedQty: number | null;
  unvestedQty: number | null;
}

export interface ConsolidatedPositionDto {
  symbol: string;
  description: string;
  assetClass: AssetClass;
  quantity: number;
  unitPrice: number | null;
  priceSource?: 'snapshot' | 'live';
  priceUpdatedAt?: string | null;
  marketValueCents: number;
  costBasisCents: number | null;
  gainLossCents: number | null;
  gainLossPercent: number | null;
  dayChangeCents: number | null;
  weightPercent: number;
  accountCount: number;
  accounts: Array<{
    accountId: number;
    accountName: string;
    institution: string | null;
    quantity: number;
    marketValueCents: number;
    costBasisCents: number | null;
    gainLossCents: number | null;
    lotCount: number;
  }>;
}

export interface InvestmentAccountSummaryDto {
  accountId: number;
  accountName: string;
  institution: string | null;
  mask: string | null;
  snapshotId: number;
  asOfDate: string;
  sourceType: string;
  totalValueCents: number;
  totalCostBasisCents: number | null;
  totalGainLossCents: number | null;
  gainLossPercent: number | null;
  dayChangeCents: number | null;
  holdingsCount: number;
  weightPercent: number;
}

export interface InvestmentSnapshotDto {
  id: number;
  accountId: number;
  accountName: string;
  institution: string | null;
  asOfDate: string;
  sourceType: string;
  filename: string;
  totalValueCents: number;
  totalCostBasisCents: number | null;
  totalGainLossCents: number | null;
  dayChangeCents: number | null;
  holdingsCount: number;
  createdAt: string;
}

export interface AssetAllocationItem {
  assetClass: AssetClass;
  label: string;
  color: string;
  valueCents: number;
  percent: number;
  holdingsCount: number;
}

export interface PortfolioHistoryPoint {
  date: string;
  totalValueCents: number;
  accountsCount: number;
}

export interface InvestmentsOverviewDto {
  totals: {
    totalValueCents: number;
    totalCostBasisCents: number | null;
    costBasisCoverageCents: number;
    totalGainLossCents: number | null;
    gainLossPercent: number | null;
    dayChangeCents: number | null;
    accountsCount: number;
    uniqueSymbolsCount: number;
    latestAsOfDate: string | null;
    quotesUpdatedAt: string | null;
    quotedSymbolCount: number;
  };
  accounts: InvestmentAccountSummaryDto[];
  allocation: AssetAllocationItem[];
  positions: ConsolidatedPositionDto[];
  holdings: InvestmentHoldingDto[];
  history: PortfolioHistoryPoint[];
}

export interface HoldingsImportPreviewAccount {
  accountName: string;
  institution: string | null;
  mask: string | null;
  asOfDate: string;
  holdingsCount: number;
  totalValueCents: number;
  totalCostBasisCents: number | null;
  totalGainLossCents: number | null;
  replacesExistingSnapshot: boolean;
  sampleHoldings: Array<{
    symbol: string;
    description: string;
    assetClass: AssetClass;
    quantity: number;
    marketValueCents: number;
    costBasisCents: number | null;
    gainLossCents: number | null;
    lotType: HoldingLotType | null;
  }>;
}

export interface HoldingsImportPreview {
  importerId: string;
  importerLabel: string;
  accounts: HoldingsImportPreviewAccount[];
  totalValueCents: number;
  totalHoldings: number;
  warnings: string[];
}

export interface HoldingsImportResult {
  importerId: string;
  snapshots: InvestmentSnapshotDto[];
  accountsCreated: number;
  snapshotsReplaced: number;
  totalHoldingsImported: number;
  totalValueCents: number;
  warnings: string[];
}

export interface TaxSummaryDividendItem {
  accountName: string;
  symbol: string;
  qualifiedCents: number;
  ordinaryCents: number;
  foreignTaxCents: number;
  totalCents: number;
}

export interface TaxSummarySaleItem {
  id: number;
  date: string;
  settlementDate: string | null;
  accountName: string;
  symbol: string;
  description: string;
  quantity: number;
  unitPrice: number | null;
  feesCents: number;
  proceedsCents: number;
}

export interface TaxYearSummaryDto {
  year: number;
  availableYears: number[];
  taxableDividends: {
    qualifiedCents: number;
    ordinaryCents: number;
    totalCents: number;
    foreignTaxPaidCents: number;
    byHolding: TaxSummaryDividendItem[];
  };
  taxableInterest: {
    brokerageCents: number;
    bankingCents: number;
    totalCents: number;
    byAccount: Array<{ accountName: string; amountCents: number }>;
  };
  taxableSales: {
    count: number;
    totalProceedsCents: number;
    totalFeesCents: number;
    items: TaxSummarySaleItem[];
  };
  retirement401k: {
    employeeDeferralCents: number;
    employerMatchCents: number;
    dividendsCents: number;
    feesCents: number;
    byPlan: Array<{
      accountName: string;
      employeeDeferralCents: number;
      employerMatchCents: number;
      dividendsCents: number;
      feesCents: number;
    }>;
  };
  equityComp: {
    taxWithholdingCents: number;
    salesProceedsCents: number;
    salesCount: number;
  };
}

export type AiConfidence = 'high' | 'medium' | 'low';

export interface AiModelOptionDto {
  id: string;
  displayName: string;
}

export interface AiCategorizeStatusDto {
  configured: boolean;
  model: string;
  availableModels: AiModelOptionDto[];
  uncategorizedCount: number;
}

export interface AiCategorizeSuggestionDto {
  transactionId: number;
  date: string;
  accountId: number;
  accountName: string;
  payee: string;
  amountCents: number;
  categoryId: number;
  categoryFullName: string;
  categoryColor: string;
  categoryKind: CategoryKind;
  confidence: AiConfidence;
  reason: string;
}

export interface AiCategorizePreviewDto {
  model: string;
  totalUncategorized: number;
  categorizedHistoryCount: number;
  suggestions: AiCategorizeSuggestionDto[];
  skippedCount: number;
  warnings: string[];
}

export interface AiCategorizeApplyResultDto {
  updatedCount: number;
  remainingUncategorizedCount: number;
}

export interface QuotePreviewItemDto {
  symbol: string;
  description: string;
  yahooName: string | null;
  assetClass: AssetClass;
  totalQuantity: number;
  previousPrice: number | null;
  newPrice: number;
  dayChange: number | null;
  previousClose: number | null;
  deltaPercent: number | null;
  valueImpactCents: number | null;
  marketTime: string | null;
  flagged: boolean;
  flagReason: string | null;
}

export interface QuoteRefreshPreviewDto {
  fetchedAt: string;
  items: QuotePreviewItemDto[];
  skippedSymbols: Array<{ symbol: string; reason: string }>;
  warnings: string[];
}

export interface QuoteApplyItemDto {
  symbol: string;
  price: number;
  dayChange?: number | null;
  previousClose?: number | null;
  marketTime?: string | null;
  shortName?: string | null;
}

export interface QuoteApplyResultDto {
  appliedCount: number;
  updatedAt: string;
}
