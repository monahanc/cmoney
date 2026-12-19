import { useCallback, useEffect, useState } from 'react';
import {
  FolderTree,
  Landmark,
  LayoutDashboard,
  ListOrdered,
  Menu,
  PanelLeftClose,
  PanelLeftOpen,
  Sparkles,
  TrendingUp,
  Upload,
  X,
} from 'lucide-react';
import type { AccountDto, CategoryDto, TagDto, TransactionDto } from '@shared/types';
import { api, type HealthInfo, type TransactionQueryParams } from './lib/api';
import { buildUrl, navigate, useRouter, type TabKey } from './lib/router';
import { AccountsPage } from './pages/AccountsPage';
import { CategoriesPage } from './pages/CategoriesPage';
import { ImportPage } from './pages/ImportPage';
import { InvestmentsPage } from './pages/InvestmentsPage';
import { OverviewPage } from './pages/OverviewPage';
import { RulesPage } from './pages/RulesPage';
import { TransactionsPage } from './pages/TransactionsPage';

const NAV_ITEMS: Array<{ key: TabKey; label: string; shortLabel: string; icon: typeof LayoutDashboard }> = [
  { key: 'overview', label: 'Overview', shortLabel: 'Overview', icon: LayoutDashboard },
  { key: 'transactions', label: 'Transactions', shortLabel: 'Txns', icon: ListOrdered },
  { key: 'investments', label: 'Investments', shortLabel: 'Invest', icon: TrendingUp },
  { key: 'accounts', label: 'Accounts', shortLabel: 'Accounts', icon: Landmark },
  { key: 'categories', label: 'Categories & Tags', shortLabel: 'Categories', icon: FolderTree },
  { key: 'rules', label: 'Rules', shortLabel: 'Rules', icon: Sparkles },
  { key: 'import', label: 'Import CSV', shortLabel: 'Import', icon: Upload },
];

function formatBuildTime(iso: string | null): string {
  if (!iso) return '';
  const dt = new Date(iso);
  if (Number.isNaN(dt.getTime())) return '';
  return new Intl.DateTimeFormat('en-US', {
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  }).format(dt);
}

const SIDEBAR_STORAGE_KEY = 'cmoney.sidebarCollapsed';

function readInitialSidebarCollapsed(): boolean {
  try {
    return window.localStorage.getItem(SIDEBAR_STORAGE_KEY) === '1';
  } catch {
    return false;
  }
}

export function App() {
  const route = useRouter();
  const activeTab = route.tab;

  const [accounts, setAccounts] = useState<AccountDto[]>([]);
  const [categories, setCategories] = useState<CategoryDto[]>([]);
  const [tags, setTags] = useState<TagDto[]>([]);
  const [refreshKey, setRefreshKey] = useState(0);
  const [ruleDraftTx, setRuleDraftTx] = useState<TransactionDto | null>(null);
  const [buildInfo, setBuildInfo] = useState<HealthInfo | null>(null);
  const [sidebarCollapsed, setSidebarCollapsed] = useState<boolean>(readInitialSidebarCollapsed);
  const [mobileNavOpen, setMobileNavOpen] = useState(false);

  const toggleSidebar = useCallback(() => {
    setSidebarCollapsed((prev) => {
      const next = !prev;
      try {
        window.localStorage.setItem(SIDEBAR_STORAGE_KEY, next ? '1' : '0');
      } catch {
        // Ignore storage errors (e.g. private browsing)
      }
      return next;
    });
  }, []);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'b') {
        e.preventDefault();
        toggleSidebar();
      } else if (e.key === 'Escape' && mobileNavOpen) {
        setMobileNavOpen(false);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [toggleSidebar, mobileNavOpen]);

  useEffect(() => {
    api
      .getHealth()
      .then(setBuildInfo)
      .catch(() => {});
  }, []);

  useEffect(() => {
    const nav = NAV_ITEMS.find((n) => n.key === activeTab);
    document.title = nav ? `${nav.label} — cmoney` : 'cmoney — Personal Finance';
  }, [activeTab]);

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

  const handleNavClick = useCallback((e: React.MouseEvent<HTMLAnchorElement>, tab: TabKey) => {
    if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) {
      return;
    }
    e.preventDefault();
    setMobileNavOpen(false);
    navigate(buildUrl(tab));
    window.scrollTo({ top: 0, behavior: 'instant' as ScrollBehavior });
  }, []);

  const navigateToTransactions = useCallback((filters: TransactionQueryParams) => {
    const url = buildUrl('transactions', {
      q: filters.q,
      accountId: filters.accountId,
      categoryId: filters.categoryId,
      tagId: filters.tagId,
      startDate: filters.startDate,
      endDate: filters.endDate,
      status: filters.status && filters.status !== 'all' ? filters.status : undefined,
      scope: filters.scope && filters.scope !== 'banking' ? filters.scope : undefined,
      sort: filters.sort && filters.sort !== 'date_desc' ? filters.sort : undefined,
    });
    navigate(url);
    window.scrollTo({ top: 0, behavior: 'instant' as ScrollBehavior });
  }, []);

  const handleCreateRuleFromTx = useCallback((tx: TransactionDto) => {
    setRuleDraftTx(tx);
    const fromDrawer = Boolean(
      window.history.state && (window.history.state as { drawer?: boolean }).drawer,
    );
    navigate(buildUrl('rules'), { replace: fromDrawer });
    window.scrollTo({ top: 0, behavior: 'instant' as ScrollBehavior });
  }, []);

  return (
    <div className="min-h-dvh bg-slate-50 text-slate-900 flex flex-col lg:flex-row">
      {/* Desktop & iPad Landscape Collapsible Sidebar */}
      <aside
        className={`hidden lg:flex lg:flex-col lg:shrink-0 bg-slate-950 text-slate-100 border-r border-slate-800 sticky top-0 h-dvh transition-[width] duration-200 ease-out safe-left ${
          sidebarCollapsed ? 'lg:w-[76px]' : 'lg:w-64'
        }`}
      >
        <div
          className={`py-4 flex items-center border-b border-slate-800/80 ${
            sidebarCollapsed ? 'px-2 flex-col gap-2 justify-center' : 'px-4 justify-between gap-2'
          }`}
        >
          <a
            href={buildUrl('overview')}
            onClick={(e) => handleNavClick(e, 'overview')}
            title="cmoney — Overview"
            className={`flex items-center gap-3 min-w-0 ${sidebarCollapsed ? 'justify-center' : 'pl-2'}`}
          >
            <img src="/icon.svg" alt="cmoney" className="w-8 h-8 rounded-lg shrink-0" />
            {!sidebarCollapsed && (
              <div className="min-w-0">
                <div className="font-bold text-lg tracking-tight leading-none">cmoney</div>
                <div className="text-[11px] text-slate-400 mt-0.5 truncate">Personal Finance</div>
              </div>
            )}
          </a>

          <button
            type="button"
            onClick={toggleSidebar}
            aria-label={sidebarCollapsed ? 'Expand sidebar' : 'Collapse sidebar'}
            aria-expanded={!sidebarCollapsed}
            title={sidebarCollapsed ? 'Expand sidebar (⌘B)' : 'Collapse sidebar (⌘B)'}
            className="min-w-[44px] min-h-[44px] flex items-center justify-center rounded-xl text-slate-400 hover:bg-slate-800/80 hover:text-white transition-colors shrink-0"
          >
            {sidebarCollapsed ? (
              <PanelLeftOpen className="w-5 h-5" />
            ) : (
              <PanelLeftClose className="w-5 h-5" />
            )}
          </button>
        </div>

        <nav className="flex-1 p-2.5 space-y-1 overflow-y-auto">
          {NAV_ITEMS.map((item) => {
            const Icon = item.icon;
            const active = activeTab === item.key;
            return (
              <a
                key={item.key}
                href={buildUrl(item.key)}
                onClick={(e) => handleNavClick(e, item.key)}
                aria-current={active ? 'page' : undefined}
                title={sidebarCollapsed ? item.label : undefined}
                className={`w-full flex items-center rounded-xl text-sm font-medium transition-colors min-h-[44px] ${
                  sidebarCollapsed ? 'justify-center px-2 py-2.5' : 'gap-3 px-3.5 py-2.5'
                } ${
                  active
                    ? 'bg-blue-600 text-white shadow-xs'
                    : 'text-slate-300 hover:bg-slate-800/80 hover:text-white'
                }`}
              >
                <Icon className="w-5 h-5 shrink-0" />
                {!sidebarCollapsed && <span className="truncate">{item.label}</span>}
              </a>
            );
          })}
        </nav>

        <div
          className={`border-t border-slate-800/80 text-[11px] text-slate-500 safe-bottom ${
            sidebarCollapsed ? 'p-2.5 text-center' : 'p-4 space-y-0.5'
          }`}
        >
          {sidebarCollapsed ? (
            buildInfo && (
              <div
                className="font-mono text-[10px] text-slate-400 truncate"
                title={
                  buildInfo.commitTime
                    ? `Commit ${buildInfo.gitSha} (${buildInfo.commitTime})`
                    : `Commit ${buildInfo.gitSha}`
                }
              >
                {buildInfo.gitSha.slice(0, 7)}
              </div>
            )
          ) : (
            <>
              <div>Self-hosted · SQLite · AGPLv3</div>
              {buildInfo && (
                <div
                  className="font-mono text-[10px] text-slate-400 truncate"
                  title={
                    buildInfo.commitTime
                      ? `Commit ${buildInfo.gitSha} (${buildInfo.commitTime})`
                      : `Commit ${buildInfo.gitSha}`
                  }
                >
                  {buildInfo.gitSha}
                  {buildInfo.commitTime ? ` · ${formatBuildTime(buildInfo.commitTime)}` : ''}
                </div>
              )}
            </>
          )}
        </div>
      </aside>

      {/* Compact / iPad Portrait Top Bar */}
      <header className="lg:hidden sticky top-0 z-30 bg-slate-950 text-white px-3 pb-2.5 safe-top flex items-center justify-between gap-2 shadow-xs">
        <div className="flex items-center gap-1.5 min-w-0">
          <button
            type="button"
            onClick={() => setMobileNavOpen(true)}
            aria-label="Open navigation menu"
            aria-expanded={mobileNavOpen}
            className="min-w-[44px] min-h-[44px] -ml-1 flex items-center justify-center rounded-xl text-slate-300 hover:bg-slate-800/80 hover:text-white"
          >
            <Menu className="w-5 h-5" />
          </button>
          <a
            href={buildUrl('overview')}
            onClick={(e) => handleNavClick(e, 'overview')}
            className="flex items-center gap-2 min-w-0"
          >
            <img src="/icon.svg" alt="cmoney" className="w-7 h-7 rounded-lg shrink-0" />
            <span className="font-bold text-base tracking-tight">cmoney</span>
          </a>
        </div>
        <span className="text-xs font-medium text-slate-300 truncate pr-1">
          {NAV_ITEMS.find((n) => n.key === activeTab)?.label}
        </span>
      </header>

      {/* Compact / iPad Portrait Slide-Over Navigation Drawer */}
      {mobileNavOpen && (
        <div className="lg:hidden fixed inset-0 z-50 flex">
          <div
            className="fixed inset-0 bg-slate-950/50 backdrop-blur-[1px]"
            onClick={() => setMobileNavOpen(false)}
          />
          <aside className="relative z-10 w-72 max-w-[82vw] h-dvh bg-slate-950 text-slate-100 border-r border-slate-800 flex flex-col shadow-2xl">
            <div className="px-4 pb-3 safe-top flex items-center justify-between border-b border-slate-800/80">
              <div className="flex items-center gap-3 pl-1">
                <img src="/icon.svg" alt="cmoney" className="w-8 h-8 rounded-lg" />
                <div>
                  <div className="font-bold text-base tracking-tight leading-none">cmoney</div>
                  <div className="text-[11px] text-slate-400 mt-0.5">Personal Finance</div>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setMobileNavOpen(false)}
                aria-label="Close navigation menu"
                className="min-w-[44px] min-h-[44px] flex items-center justify-center rounded-xl text-slate-400 hover:bg-slate-800/80 hover:text-white"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <nav className="flex-1 p-3 space-y-1 overflow-y-auto">
              {NAV_ITEMS.map((item) => {
                const Icon = item.icon;
                const active = activeTab === item.key;
                return (
                  <a
                    key={item.key}
                    href={buildUrl(item.key)}
                    onClick={(e) => handleNavClick(e, item.key)}
                    aria-current={active ? 'page' : undefined}
                    className={`w-full flex items-center gap-3 px-3.5 py-3 rounded-xl text-sm font-medium transition-colors min-h-[48px] ${
                      active
                        ? 'bg-blue-600 text-white shadow-xs'
                        : 'text-slate-300 hover:bg-slate-800/80 hover:text-white'
                    }`}
                  >
                    <Icon className="w-5 h-5 shrink-0" />
                    <span>{item.label}</span>
                  </a>
                );
              })}
            </nav>

            <div className="p-4 border-t border-slate-800/80 text-[11px] text-slate-500 space-y-0.5 safe-bottom">
              <div>Self-hosted · SQLite · AGPLv3</div>
              {buildInfo && (
                <div className="font-mono text-[10px] text-slate-400 truncate">
                  {buildInfo.gitSha}
                  {buildInfo.commitTime ? ` · ${formatBuildTime(buildInfo.commitTime)}` : ''}
                </div>
              )}
            </div>
          </aside>
        </div>
      )}

      {/* Main Content */}
      <main className="flex-1 min-w-0 px-4 sm:px-6 lg:px-8 py-6 pb-24 lg:pb-10 max-w-7xl w-full mx-auto">
        {activeTab === 'overview' && (
          <OverviewPage
            search={route.search}
            refreshKey={refreshKey}
            onJumpToTransactions={navigateToTransactions}
            onNavigateAccounts={() => navigate(buildUrl('accounts'))}
            onNavigateInvestments={() => navigate(buildUrl('investments'))}
          />
        )}

        {activeTab === 'transactions' && (
          <TransactionsPage
            search={route.search}
            accounts={accounts}
            categories={categories}
            tags={tags}
            onCreateRuleFromTx={handleCreateRuleFromTx}
            onDataChanged={bumpRefresh}
          />
        )}

        {activeTab === 'investments' && (
          <InvestmentsPage
            refreshKey={refreshKey}
            onGoToHoldingsImport={() =>
              navigate(buildUrl('import', { mode: 'holdings' }))
            }
            onViewInvestmentActivity={(accountId) =>
              navigateToTransactions({
                scope: 'investments',
                accountId: accountId ?? undefined,
                status: 'all',
              })
            }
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

        {activeTab === 'import' && (
          <ImportPage
            search={route.search}
            accounts={accounts}
            onImportCommitted={bumpRefresh}
          />
        )}
      </main>

      {/* Compact / iPad Portrait Bottom Tab Bar */}
      <nav className="lg:hidden fixed bottom-0 inset-x-0 z-30 bg-white/95 backdrop-blur-md border-t border-slate-200 safe-bottom">
        <div className="grid grid-cols-7 max-w-2xl mx-auto">
          {NAV_ITEMS.map((item) => {
            const Icon = item.icon;
            const active = activeTab === item.key;
            return (
              <a
                key={item.key}
                href={buildUrl(item.key)}
                onClick={(e) => handleNavClick(e, item.key)}
                aria-current={active ? 'page' : undefined}
                className={`flex flex-col items-center justify-center py-2 px-1 text-[10px] font-semibold gap-0.5 min-h-[54px] ${
                  active ? 'text-blue-600' : 'text-slate-500'
                }`}
              >
                <Icon className="w-5 h-5" />
                <span className="truncate">{item.shortLabel}</span>
              </a>
            );
          })}
        </div>
      </nav>
    </div>
  );
}
