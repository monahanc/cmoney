import { useCallback, useEffect, useState } from 'react';
import {
  FolderTree,
  Landmark,
  LayoutDashboard,
  ListOrdered,
  Sparkles,
  Upload,
} from 'lucide-react';
import type { AccountDto, CategoryDto, TagDto, TransactionDto } from '@shared/types';
import { api, type TransactionQueryParams } from './lib/api';
import { AccountsPage } from './pages/AccountsPage';
import { CategoriesPage } from './pages/CategoriesPage';
import { ImportPage } from './pages/ImportPage';
import { OverviewPage } from './pages/OverviewPage';
import { RulesPage } from './pages/RulesPage';
import { TransactionsPage } from './pages/TransactionsPage';

type TabKey = 'overview' | 'transactions' | 'accounts' | 'categories' | 'rules' | 'import';

const NAV_ITEMS: Array<{ key: TabKey; label: string; shortLabel: string; icon: typeof LayoutDashboard }> = [
  { key: 'overview', label: 'Overview', shortLabel: 'Overview', icon: LayoutDashboard },
  { key: 'transactions', label: 'Transactions', shortLabel: 'Txns', icon: ListOrdered },
  { key: 'accounts', label: 'Accounts', shortLabel: 'Accounts', icon: Landmark },
  { key: 'categories', label: 'Categories & Tags', shortLabel: 'Categories', icon: FolderTree },
  { key: 'rules', label: 'Rules', shortLabel: 'Rules', icon: Sparkles },
  { key: 'import', label: 'Import CSV', shortLabel: 'Import', icon: Upload },
];

export function App() {
  const [activeTab, setActiveTab] = useState<TabKey>('overview');
  const [accounts, setAccounts] = useState<AccountDto[]>([]);
  const [categories, setCategories] = useState<CategoryDto[]>([]);
  const [tags, setTags] = useState<TagDto[]>([]);
  const [refreshKey, setRefreshKey] = useState(0);

  const [txInitialFilters, setTxInitialFilters] = useState<TransactionQueryParams | null>(null);
  const [ruleDraftTx, setRuleDraftTx] = useState<TransactionDto | null>(null);

  const loadReferenceData = useCallback(async () => {
    try {
      const [accRes, catRes, tagRes] = await Promise.all([
        api.listAccounts(),
        api.listCategories(),
        api.listTags(),
      ]);
      setAccounts(accRes.accounts);
      setCategories(catRes.categories);
      setTags(tagRes.tags);
    } catch (err) {
      console.error('Failed to load reference data:', err);
    }
  }, []);

  useEffect(() => {
    loadReferenceData();
  }, [loadReferenceData, refreshKey]);

  const bumpRefresh = useCallback(() => {
    setRefreshKey((k) => k + 1);
  }, []);

  const navigateToTransactions = useCallback((filters: TransactionQueryParams) => {
    setTxInitialFilters(filters);
    setActiveTab('transactions');
  }, []);

  const handleCreateRuleFromTx = useCallback((tx: TransactionDto) => {
    setRuleDraftTx(tx);
    setActiveTab('rules');
  }, []);

  return (
    <div className="min-h-screen bg-slate-50 text-slate-900 flex flex-col lg:flex-row">
      {/* Desktop & iPad Landscape Sidebar */}
      <aside className="hidden lg:flex lg:flex-col lg:w-64 lg:shrink-0 bg-slate-950 text-slate-100 border-r border-slate-800 sticky top-0 h-screen">
        <div className="px-6 py-5 flex items-center gap-3 border-b border-slate-800/80">
          <img src="/icon.svg" alt="cmoney" className="w-8 h-8 rounded-lg" />
          <div>
            <div className="font-bold text-lg tracking-tight leading-none">cmoney</div>
            <div className="text-[11px] text-slate-400 mt-0.5">Personal Banking</div>
          </div>
        </div>

        <nav className="flex-1 p-3 space-y-1">
          {NAV_ITEMS.map((item) => {
            const Icon = item.icon;
            const active = activeTab === item.key;
            return (
              <button
                key={item.key}
                type="button"
                onClick={() => setActiveTab(item.key)}
                className={`w-full flex items-center gap-3 px-3.5 py-2.5 rounded-xl text-sm font-medium transition-colors min-h-[44px] ${
                  active
                    ? 'bg-blue-600 text-white shadow-xs'
                    : 'text-slate-300 hover:bg-slate-800/80 hover:text-white'
                }`}
              >
                <Icon className="w-4 h-4 shrink-0" />
                <span>{item.label}</span>
              </button>
            );
          })}
        </nav>

        <div className="p-4 border-t border-slate-800/80 text-[11px] text-slate-500">
          Self-hosted · SQLite · AGPLv3
        </div>
      </aside>

      {/* Compact / iPad Portrait Top Bar */}
      <header className="lg:hidden sticky top-0 z-30 bg-slate-950 text-white px-4 py-3 flex items-center justify-between shadow-xs">
        <div className="flex items-center gap-2.5">
          <img src="/icon.svg" alt="cmoney" className="w-7 h-7 rounded-lg" />
          <span className="font-bold text-base tracking-tight">cmoney</span>
        </div>
        <span className="text-xs font-medium text-slate-400">
          {NAV_ITEMS.find((n) => n.key === activeTab)?.label}
        </span>
      </header>

      {/* Main Content */}
      <main className="flex-1 min-w-0 px-4 sm:px-6 lg:px-8 py-6 pb-24 lg:pb-10 max-w-7xl w-full mx-auto">
        {activeTab === 'overview' && (
          <OverviewPage
            refreshKey={refreshKey}
            onJumpToTransactions={navigateToTransactions}
            onNavigateAccounts={() => setActiveTab('accounts')}
          />
        )}

        {activeTab === 'transactions' && (
          <TransactionsPage
            accounts={accounts}
            categories={categories}
            tags={tags}
            initialFilters={txInitialFilters}
            onClearInitialFilters={() => setTxInitialFilters(null)}
            onCreateRuleFromTx={handleCreateRuleFromTx}
            onDataChanged={bumpRefresh}
          />
        )}

        {activeTab === 'accounts' && (
          <AccountsPage
            accounts={accounts}
            onRefresh={bumpRefresh}
            onSelectAccount={(accountId) =>
              navigateToTransactions({ accountId, status: 'all' })
            }
          />
        )}

        {activeTab === 'categories' && (
          <CategoriesPage
            categories={categories}
            tags={tags}
            onRefresh={bumpRefresh}
            onViewCategoryTransactions={(categoryId) =>
              navigateToTransactions({ categoryId, status: 'all' })
            }
            onViewTagTransactions={(tagId) => navigateToTransactions({ tagId, status: 'all' })}
          />
        )}

        {activeTab === 'rules' && (
          <RulesPage
            accounts={accounts}
            categories={categories}
            tags={tags}
            draftFromTx={ruleDraftTx}
            onClearDraft={() => setRuleDraftTx(null)}
            onDataChanged={bumpRefresh}
          />
        )}

        {activeTab === 'import' && <ImportPage onImportCommitted={bumpRefresh} />}
      </main>

      {/* Compact / iPad Portrait Bottom Tab Bar */}
      <nav className="lg:hidden fixed bottom-0 inset-x-0 z-30 bg-white/95 backdrop-blur-md border-t border-slate-200 safe-bottom">
        <div className="grid grid-cols-6 max-w-2xl mx-auto">
          {NAV_ITEMS.map((item) => {
            const Icon = item.icon;
            const active = activeTab === item.key;
            return (
              <button
                key={item.key}
                type="button"
                onClick={() => setActiveTab(item.key)}
                className={`flex flex-col items-center justify-center py-2 px-1 text-[10px] font-semibold gap-0.5 min-h-[54px] ${
                  active ? 'text-blue-600' : 'text-slate-500'
                }`}
              >
                <Icon className="w-5 h-5" />
                <span className="truncate">{item.shortLabel}</span>
              </button>
            );
          })}
        </div>
      </nav>
    </div>
  );
}
