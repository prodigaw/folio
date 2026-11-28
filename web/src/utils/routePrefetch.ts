// Route-level chunk loaders shared between React.lazy and eager/hover prefetching.

export const loadCockpitPage = () => import('../pages/CockpitPage');
export const loadPortfolioPage = () => import('../pages/PortfolioPage');
export const loadResearchPage = () => import('../pages/ResearchPage');
export const loadLedgerPage = () => import('../pages/LedgerPage');
export const loadRadarPage = () => import('../pages/RadarPage');
export const loadLabPage = () => import('../pages/LabPage');
export const loadSettingsPage = () => import('../pages/SettingsPage');
export const loadLoginPage = () => import('../pages/LoginPage');

const prefetched = new Set<string>();

function runOnce(key: string, loader: () => Promise<unknown>) {
  if (prefetched.has(key)) return;
  prefetched.add(key);
  void loader().catch(() => {
    prefetched.delete(key);
  });
}

export function prefetchRoute(path: string): void {
  if (!path) return;
  const p = path.split('?')[0].toLowerCase();
  if (p === '/' || p === '/overview' || p.startsWith('/cockpit')) {
    runOnce('cockpit', loadCockpitPage);
  } else if (p === '/positions' || p === '/holdings' || p.startsWith('/portfolio')) {
    runOnce('portfolio', loadPortfolioPage);
  } else if (p.startsWith('/research') || p.startsWith('/s/')) {
    runOnce('research', loadResearchPage);
  } else if (p.startsWith('/ledger')) {
    runOnce('ledger', loadLedgerPage);
  } else if (p.startsWith('/radar') || p.startsWith('/insight')) {
    runOnce('radar', loadRadarPage);
  } else if (p.startsWith('/lab')) {
    runOnce('lab', loadLabPage);
  } else if (p.startsWith('/settings')) {
    runOnce('settings', loadSettingsPage);
  } else if (p === '/login') {
    runOnce('login', loadLoginPage);
  }
}
