import { useEffect, useState } from 'react';

export type TabKey =
  | 'overview'
  | 'transactions'
  | 'investments'
  | 'accounts'
  | 'categories'
  | 'rules'
  | 'import';

export const TAB_PATHS: Record<TabKey, string> = {
  overview: '/',
  transactions: '/transactions',
  investments: '/investments',
  accounts: '/accounts',
  categories: '/categories',
  rules: '/rules',
  import: '/import',
};

export interface RouteState {
  tab: TabKey;
  pathname: string;
  search: string;
}

const listeners = new Set<() => void>();

export function pathnameToTab(pathname: string): TabKey {
  const normalized = pathname.replace(/\/+$/, '') || '/';
  switch (normalized) {
    case '/':
    case '/overview':
      return 'overview';
    case '/transactions':
      return 'transactions';
    case '/investments':
      return 'investments';
    case '/accounts':
      return 'accounts';
    case '/categories':
      return 'categories';
    case '/rules':
      return 'rules';
    case '/import':
      return 'import';
    default:
      return 'overview';
  }
}

export function getRouteState(): RouteState {
  const pathname = window.location.pathname || '/';
  const search = window.location.search || '';
  return {
    tab: pathnameToTab(pathname),
    pathname,
    search,
  };
}

export function buildUrl(
  tab: TabKey,
  params?: Record<string, string | number | null | undefined>,
): string {
  const base = TAB_PATHS[tab];
  if (!params) return base;
  const sp = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) {
    if (v === undefined || v === null || v === '') continue;
    sp.set(k, String(v));
  }
  const qs = sp.toString();
  return qs ? `${base}?${qs}` : base;
}

export function navigate(
  url: string,
  options?: { replace?: boolean; state?: Record<string, unknown> },
): void {
  const current = `${window.location.pathname}${window.location.search}`;
  const state = options?.state ?? {};
  if (options?.replace) {
    if (url === current && JSON.stringify(window.history.state) === JSON.stringify(state)) {
      return;
    }
    window.history.replaceState(state, '', url);
  } else {
    if (url === current) {
      return;
    }
    window.history.pushState(state, '', url);
  }
  for (const fn of listeners) fn();
}

export function useRouter(): RouteState {
  const [route, setRoute] = useState<RouteState>(() => getRouteState());

  useEffect(() => {
    const sync = () => setRoute(getRouteState());
    listeners.add(sync);
    window.addEventListener('popstate', sync);
    return () => {
      listeners.delete(sync);
      window.removeEventListener('popstate', sync);
    };
  }, []);

  return route;
}
