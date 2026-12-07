import React, { Suspense, lazy, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity,
  AlertOctagon,
  CalendarClock,
  Container,
  Cpu,
  DatabaseBackup,
  FileCode2,
  Globe,
  Key,
  KeyRound,
  LayoutDashboard,
  Lock,
  LogOut,
  Menu,
  Moon,
  Package,
  Rows3,
  ScrollText,
  Search,
  Settings,
  Shield,
  ShieldCheck,
  Sun,
  Terminal,
  Users,
  Webhook,
} from 'lucide-react';
import { apiRequest, issueSseTicket, onUnauthorized, setAuthTokens } from './lib/api';
import { I18nProvider, useI18n } from './i18n/translations';
import type { AuthUser, JobItem, NavPageId, RunItem, SecuritySectionId } from './types';
import { ErrorBoundary } from './components/ui/ErrorBoundary';
import { PinnableSidebar, type SidebarGroup } from './components/ui/PinnableSidebar';
import { TableDensityProvider, useTableDensity } from './components/ui/TableDensityContext';
import { ThemeProvider, useTheme, type ThemeMode } from './components/ui/ThemeContext';
import { ToastProvider, useToast } from './components/ui/ToastContext';
import { LoginScreen } from './components/LoginScreen';

function isDynamicImportError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err ?? '');
  return (
    msg.includes('Failed to fetch dynamically imported module') ||
    msg.includes('Importing a module script failed') ||
    msg.includes('error loading dynamically imported module') ||
    msg.includes('ChunkLoadError')
  );
}

function lazyWithRetry<T extends React.ComponentType<any>>(
  loader: () => Promise<{ default: T }>
): React.LazyExoticComponent<T> {
  return lazy(async () => {
    const delays = [350, 900, 1800];
    let lastError: unknown;

    for (let attempt = 0; attempt <= delays.length; attempt += 1) {
      try {
        return await loader();
      } catch (err) {
        lastError = err;
        if (!isDynamicImportError(err) || attempt === delays.length) {
          break;
        }
        await new Promise((resolve) => window.setTimeout(resolve, delays[attempt]));
      }
    }

    if (isDynamicImportError(lastError) && typeof window !== 'undefined') {
      const key = 'cronforge_chunk_reload_ts';
      const last = Number(window.sessionStorage.getItem(key) || '0');
      if (Date.now() - last > 10_000) {
        window.sessionStorage.setItem(key, String(Date.now()));
        window.location.reload();
        // Keep Suspense fallback mounted while the page reloads instead of throwing into ErrorBoundary
        return await new Promise<{ default: T }>(() => {});
      }
    }

    throw lastError;
  });
}

const CommandPalette = lazyWithRetry(() =>
  import('./components/ui/CommandPalette').then((m) => ({ default: m.CommandPalette }))
);
const LiveLogDrawer = lazyWithRetry(() =>
  import('./components/LiveLogDrawer').then((m) => ({ default: m.LiveLogDrawer }))
);
const DashboardPage = lazyWithRetry(() =>
  import('./pages/DashboardPage').then((m) => ({ default: m.DashboardPage }))
);
const JobsPage = lazyWithRetry(() =>
  import('./pages/JobsPage').then((m) => ({ default: m.JobsPage }))
);
const SchedulerPage = lazyWithRetry(() =>
  import('./pages/SchedulerPage').then((m) => ({ default: m.SchedulerPage }))
);
const RunsPage = lazyWithRetry(() =>
  import('./pages/RunsPage').then((m) => ({ default: m.RunsPage }))
);
const DlqPage = lazyWithRetry(() =>
  import('./pages/DlqPage').then((m) => ({ default: m.DlqPage }))
);
const SecretsPage = lazyWithRetry(() =>
  import('./pages/SecretsPage').then((m) => ({ default: m.SecretsPage }))
);
const WebhooksPage = lazyWithRetry(() =>
  import('./pages/WebhooksPage').then((m) => ({ default: m.WebhooksPage }))
);
const ApiKeysPage = lazyWithRetry(() =>
  import('./pages/ApiKeysPage').then((m) => ({ default: m.ApiKeysPage }))
);
const UsersRbacPage = lazyWithRetry(() =>
  import('./pages/UsersRbacPage').then((m) => ({ default: m.UsersRbacPage }))
);
const RolesMatrixPage = lazyWithRetry(() =>
  import('./pages/RolesMatrixPage').then((m) => ({ default: m.RolesMatrixPage }))
);
const SecurityPage = lazyWithRetry(() =>
  import('./pages/SecurityPage').then((m) => ({ default: m.SecurityPage }))
);
const AuditLogPage = lazyWithRetry(() =>
  import('./pages/AuditLogPage').then((m) => ({ default: m.AuditLogPage }))
);

function WorkspacePageSkeleton() {
  return (
    <div className="space-y-5 animate-pulse" aria-busy="true">
      <div className="h-7 w-52 rounded-md bg-[var(--bg-subtle)]" />
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3.5">
        {Array.from({ length: 4 }).map((_, i) => (
          <div
            key={i}
            className="h-24 rounded-xl border border-[var(--border-default)] bg-[var(--bg-surface)]"
          />
        ))}
      </div>
      <div className="h-64 rounded-xl border border-[var(--border-default)] bg-[var(--bg-surface)]" />
    </div>
  );
}

const SECURITY_SECTION_BY_PAGE: Partial<Record<NavPageId, SecuritySectionId>> = {
  'security-sandbox': 'sandbox',
  'security-agents': 'workers',
  'security-cluster': 'cluster',
  'security-releases': 'distribution',
  'security-sso': 'oidc',
  'security-kms': 'kms',
  'security-backups': 'backups',
};

function ControlPlaneShell() {
  const { t, lang, setLang } = useI18n();
  const { mode, resolved, setMode } = useTheme();
  const { density, setDensity } = useTableDensity();
  const { pushToast } = useToast();

  const [user, setUser] = useState<AuthUser | null>(null);
  const [authChecking, setAuthChecking] = useState(true);
  const [activePage, setActivePage] = useState<NavPageId>('dashboard');
  const [sidebarPinned, setSidebarPinned] = useState(true);
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [cmdOpen, setCmdOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [activeLogRunId, setActiveLogRunId] = useState<string | null>(null);
  const [jobsForPalette, setJobsForPalette] = useState<JobItem[]>([]);
  const [refreshTick, setRefreshTick] = useState(0);
  const settingsRef = useRef<HTMLDivElement>(null);
  const userRef = useRef<AuthUser | null>(null);
  userRef.current = user;

  useEffect(() => {
    if (!settingsOpen) return;
    const onDocMouseDown = (e: MouseEvent) => {
      if (settingsRef.current && !settingsRef.current.contains(e.target as Node)) {
        setSettingsOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setSettingsOpen(false);
    };
    document.addEventListener('mousedown', onDocMouseDown);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('mousedown', onDocMouseDown);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [settingsOpen]);

  // Restore cookie session on load if present
  useEffect(() => {
    const checkSession = async () => {
      try {
        const res = await apiRequest<{ user: AuthUser; csrfToken: string | null }>('/api/v1/auth/me');
        if (res.csrfToken) {
          setAuthTokens(null, res.csrfToken);
        }
        setUser(res.user);
      } catch {
        setUser(null);
      } finally {
        setAuthChecking(false);
      }
    };
    void checkSession();
  }, []);

  // Automatically recover to LoginScreen when any API call receives 401 (expired/revoked session)
  useEffect(() => {
    return onUnauthorized(() => {
      const wasLoggedIn = userRef.current !== null;
      userRef.current = null;
      setUser(null);
      setActiveLogRunId(null);
      setCmdOpen(false);
      if (wasLoggedIn) {
        pushToast(
          'error',
          lang === 'it'
            ? 'Sessione scaduta o revocata. Effettua nuovamente l’accesso.'
            : 'Session expired or revoked. Please sign in again.'
        );
      }
    });
  }, [lang, pushToast]);

  // Global Cmd/Ctrl + K Command Palette shortcut
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setCmdOpen((v) => !v);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  const loadJobsForPalette = useCallback(async () => {
    if (!user) return;
    try {
      const list = await apiRequest<JobItem[]>('/api/v1/jobs');
      setJobsForPalette(list);
    } catch {
      // ignore if user lacks jobs:read
    }
  }, [user]);

  // Defer fetching jobs list for Command Palette until user opens Cmd+K
  useEffect(() => {
    if (!cmdOpen || !user) return;
    void loadJobsForPalette();
  }, [cmdOpen, user, loadJobsForPalette]);

  // Global SSE subscription for live dashboard & runs refresh (single-use 30s ticket)
  useEffect(() => {
    if (!user || !user.permissions.includes('runs:read')) return;
    let cancelled = false;
    let source: EventSource | null = null;

    const connect = async () => {
      const ticket = await issueSseTicket('events');
      if (cancelled) return;
      const url = ticket
        ? `/api/v1/events/stream?ticket=${encodeURIComponent(ticket)}`
        : '/api/v1/events/stream';
      source = new EventSource(url, { withCredentials: true });
      source.addEventListener('run_status', () => {
        setRefreshTick((n) => n + 1);
      });
    };

    void connect();
    return () => {
      cancelled = true;
      source?.close();
    };
  }, [user]);

  const hasPerm = useCallback(
    (perm: string) => Boolean(user?.permissions.includes(perm)),
    [user]
  );

  const sidebarGroups = useMemo<SidebarGroup[]>(() => {
    const rawGroups: Array<{
      id: string;
      title: string;
      items: Array<SidebarGroup['items'][number] & { requiredPerm?: string }>;
    }> = [
      {
        id: 'operations',
        title: t.groups.operations,
        items: [
          { id: 'dashboard', label: t.nav.dashboard, icon: LayoutDashboard, requiredPerm: 'jobs:read' },
          { id: 'jobs', label: t.nav.jobs, icon: FileCode2, requiredPerm: 'jobs:read' },
          { id: 'scheduler', label: t.nav.scheduler, icon: CalendarClock, requiredPerm: 'jobs:read' },
          { id: 'runs', label: t.nav.runs, icon: Terminal, requiredPerm: 'runs:read' },
          { id: 'dlq', label: t.nav.dlq, icon: AlertOctagon, requiredPerm: 'dlq:read' },
          { id: 'webhooks', label: t.nav.webhooks, icon: Webhook, requiredPerm: 'webhooks:read' },
        ],
      },
      {
        id: 'governance',
        title: t.groups.governance,
        items: [
          { id: 'api-keys', label: t.nav.apiKeys, icon: Key, requiredPerm: 'apikeys:read' },
          { id: 'users-rbac', label: t.nav.usersRbac, icon: Users, requiredPerm: 'users:read' },
          { id: 'roles-matrix', label: t.nav.rolesMatrix, icon: Shield, requiredPerm: 'users:read' },
          { id: 'audit', label: t.nav.audit, icon: ScrollText, requiredPerm: 'audit:read' },
        ],
      },
      {
        id: 'security',
        title: t.groups.security,
        items: [
          { id: 'secrets', label: t.nav.secrets, icon: KeyRound, requiredPerm: 'secrets:read' },
          { id: 'security-sandbox', label: t.nav.securitySandbox, icon: Container, requiredPerm: 'security:read' },
          { id: 'security-agents', label: t.nav.securityAgents, icon: Cpu, requiredPerm: 'security:read' },
          { id: 'security-cluster', label: t.nav.securityCluster, icon: ShieldCheck, requiredPerm: 'security:read' },
          { id: 'security-releases', label: t.nav.securityReleases, icon: Package, requiredPerm: 'security:read' },
          { id: 'security-sso', label: t.nav.securitySso, icon: Lock, requiredPerm: 'security:read' },
          { id: 'security-kms', label: t.nav.securityKms, icon: Key, requiredPerm: 'security:read' },
          { id: 'security-backups', label: t.nav.securityBackups, icon: DatabaseBackup, requiredPerm: 'security:read' },
        ],
      },
    ];

    return rawGroups
      .map((group) => ({
        id: group.id,
        title: group.title,
        items: group.items
          .filter((item) => !item.requiredPerm || hasPerm(item.requiredPerm))
          .map(({ requiredPerm: _perm, ...rest }) => rest),
      }))
      .filter((group) => group.items.length > 0);
  }, [t, hasPerm]);

  const flatNavItems = useMemo(
    () =>
      sidebarGroups.flatMap((g) =>
        g.items.map((item) => ({ id: item.id, label: item.label, group: g.title }))
      ),
    [sidebarGroups]
  );

  useEffect(() => {
    if (!user || flatNavItems.length === 0) return;
    if (!flatNavItems.some((item) => item.id === activePage)) {
      setActivePage(flatNavItems[0].id);
    }
  }, [user, flatNavItems, activePage]);

  const handleLogout = async () => {
    try {
      await apiRequest('/api/v1/auth/logout', { method: 'POST' });
    } catch {
      // ignore
    }
    setAuthTokens(null, null);
    setUser(null);
  };

  const handleRunFromPalette = async (job: JobItem) => {
    try {
      const run = await apiRequest<RunItem>(`/api/v1/jobs/${job.id}/run`, { method: 'POST', body: {} });
      pushToast('success', `${job.name} → ${run.id}`);
      setActiveLogRunId(run.id);
    } catch (err) {
      pushToast('error', err instanceof Error ? err.message : 'Run failed');
    }
  };

  if (authChecking) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-[var(--bg-canvas)] text-xs text-[var(--text-muted)]">
        <Activity className="w-4 h-4 mr-2 animate-spin" />
        {t.common.loading}
      </div>
    );
  }

  if (!user) {
    return <LoginScreen onAuthenticated={setUser} />;
  }

  const currentPageLabel =
    flatNavItems.find((item) => item.id === activePage)?.label ?? t.nav.dashboard;
  const activeSecuritySection = SECURITY_SECTION_BY_PAGE[activePage];

  const toggleLightDark = () => {
    setMode(resolved === 'dark' ? 'light' : 'dark');
  };

  return (
    <div className="min-h-screen flex bg-[var(--bg-canvas)] text-[var(--text-primary)]">
      <PinnableSidebar
        groups={sidebarGroups}
        activeId={activePage}
        onSelect={setActivePage}
        pinned={sidebarPinned}
        onTogglePin={() => setSidebarPinned((p) => !p)}
        mobileOpen={mobileMenuOpen}
        onCloseMobile={() => setMobileMenuOpen(false)}
        pinLabel={t.sidebar.pin}
        unpinLabel={t.sidebar.unpin}
        userSummary={{ fullName: user.fullName, roleName: user.roleName }}
      />

      <div className="flex-1 min-w-0 flex flex-col">
        {/* 56px Topbar */}
        <header className="h-14 shrink-0 sticky top-0 z-20 px-3 sm:px-4 lg:px-6 bg-[var(--bg-surface)] border-b border-[var(--border-default)] flex items-center justify-between gap-3">
          {/* Left Zone: Mobile Hamburger + Page Title | Desktop Command Palette */}
          <div className="flex items-center gap-3 min-w-0">
            <button
              type="button"
              onClick={() => setMobileMenuOpen(true)}
              aria-label="Open navigation menu"
              className="lg:hidden w-9 h-9 inline-flex items-center justify-center rounded-lg border border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-primary)] hover:bg-[var(--bg-subtle)] transition-colors cursor-pointer shrink-0"
            >
              <Menu className="w-4 h-4" />
            </button>

            <span className="sm:hidden font-display text-sm font-semibold text-[var(--text-primary)] truncate">
              {currentPageLabel}
            </span>

            <button
              type="button"
              onClick={() => setCmdOpen(true)}
              className="hidden sm:inline-flex items-center gap-2.5 px-3 py-1.5 rounded-lg border border-[var(--border-default)] bg-[var(--bg-canvas)] text-xs text-[var(--text-muted)] hover:border-[var(--accent-primary)] hover:text-[var(--text-primary)] transition-colors cursor-pointer min-w-[220px] lg:min-w-[280px] justify-between"
            >
              <span className="inline-flex items-center gap-2 truncate">
                <Search className="w-3.5 h-3.5 shrink-0" />
                <span className="truncate">{t.topbar.commandPlaceholder}</span>
              </span>
              <kbd className="font-mono text-[10px] px-1.5 py-0.5 rounded border border-[var(--border-default)] text-[var(--text-muted)]">
                ⌘K
              </kbd>
            </button>
          </div>

          {/* Right Zone: Search (mobile), Theme (Moon/Sun), Settings (Gear), User + Logout */}
          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => setCmdOpen(true)}
              aria-label={t.topbar.commandPlaceholder}
              className="sm:hidden w-9 h-9 inline-flex items-center justify-center rounded-lg border border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-subtle)] transition-colors cursor-pointer"
            >
              <Search className="w-4 h-4" />
            </button>

            {/* Theme Quick Toggle (Moon / Sun) */}
            <button
              type="button"
              onClick={toggleLightDark}
              title={resolved === 'dark' ? t.topbar.themeLight : t.topbar.themeDark}
              aria-label="Switch theme"
              className="w-9 h-9 inline-flex items-center justify-center rounded-lg border border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-subtle)] transition-colors cursor-pointer"
            >
              {resolved === 'dark' ? <Sun className="w-4 h-4" /> : <Moon className="w-4 h-4" />}
            </button>

            {/* Settings Gear Popover (between Theme and Logout) */}
            <div ref={settingsRef} className="relative">
              <button
                type="button"
                onClick={() => setSettingsOpen((v) => !v)}
                aria-expanded={settingsOpen}
                aria-haspopup="dialog"
                aria-label={lang === 'it' ? 'Impostazioni interfaccia' : 'Interface settings'}
                title={lang === 'it' ? 'Impostazioni interfaccia' : 'Interface settings'}
                className={`w-9 h-9 inline-flex items-center justify-center rounded-lg border transition-colors cursor-pointer ${
                  settingsOpen
                    ? 'border-[var(--accent-primary)] bg-[var(--accent-soft)] text-[var(--accent-primary)]'
                    : 'border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-subtle)]'
                }`}
              >
                <Settings className="w-4 h-4" />
              </button>

              {settingsOpen && (
                <div
                  role="dialog"
                  aria-label={lang === 'it' ? 'Impostazioni interfaccia' : 'Interface settings'}
                  className="absolute right-0 mt-2 w-72 rounded-xl border border-[var(--border-default)] bg-[var(--bg-elevated)] shadow-xl p-4 z-40 space-y-4"
                >
                  <div className="pb-3 border-b border-[var(--border-divider)]">
                    <div className="text-xs font-semibold text-[var(--text-primary)]">
                      {lang === 'it' ? 'Preferenze interfaccia' : 'Interface preferences'}
                    </div>
                    <div className="mt-1 text-[11px] text-[var(--text-muted)] truncate">
                      {user.fullName} · {user.roleName}
                    </div>
                  </div>

                  {/* Language Switcher */}
                  <div className="space-y-1.5">
                    <div className="flex items-center gap-1.5 text-[11px] font-medium text-[var(--text-secondary)]">
                      <Globe className="w-3.5 h-3.5" />
                      <span>{lang === 'it' ? 'Lingua' : 'Language'}</span>
                    </div>
                    <div className="grid grid-cols-2 gap-1 p-1 rounded-lg bg-[var(--bg-subtle)]">
                      <button
                        type="button"
                        onClick={() => setLang('it')}
                        className={`py-1.5 text-xs font-medium rounded-md transition-colors cursor-pointer ${
                          lang === 'it'
                            ? 'bg-[var(--bg-surface)] text-[var(--accent-primary)] shadow-xs'
                            : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                        }`}
                      >
                        Italiano (IT)
                      </button>
                      <button
                        type="button"
                        onClick={() => setLang('en')}
                        className={`py-1.5 text-xs font-medium rounded-md transition-colors cursor-pointer ${
                          lang === 'en'
                            ? 'bg-[var(--bg-surface)] text-[var(--accent-primary)] shadow-xs'
                            : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                        }`}
                      >
                        English (EN)
                      </button>
                    </div>
                  </div>

                  {/* Theme Mode */}
                  <div className="space-y-1.5">
                    <div className="flex items-center gap-1.5 text-[11px] font-medium text-[var(--text-secondary)]">
                      {resolved === 'dark' ? <Moon className="w-3.5 h-3.5" /> : <Sun className="w-3.5 h-3.5" />}
                      <span>{lang === 'it' ? 'Tema' : 'Theme'}</span>
                    </div>
                    <div className="grid grid-cols-2 gap-1 p-1 rounded-lg bg-[var(--bg-subtle)]">
                      {(
                        [
                          { id: 'light', label: t.topbar.themeLight, Icon: Sun },
                          { id: 'dark', label: t.topbar.themeDark, Icon: Moon },
                        ] as Array<{ id: ThemeMode; label: string; Icon: React.ComponentType<{ className?: string }> }>
                      ).map(({ id, label, Icon }) => (
                        <button
                          key={id}
                          type="button"
                          onClick={() => setMode(id)}
                          className={`py-1.5 px-2 inline-flex items-center justify-center gap-1.5 text-xs font-medium rounded-md transition-colors cursor-pointer ${
                            mode === id
                              ? 'bg-[var(--bg-surface)] text-[var(--accent-primary)] shadow-xs'
                              : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                          }`}
                        >
                          <Icon className="w-3.5 h-3.5 shrink-0" />
                          <span className="truncate">{label}</span>
                        </button>
                      ))}
                    </div>
                  </div>

                  {/* Table Density */}
                  <div className="space-y-1.5">
                    <div className="flex items-center gap-1.5 text-[11px] font-medium text-[var(--text-secondary)]">
                      <Rows3 className="w-3.5 h-3.5" />
                      <span>{lang === 'it' ? 'Densità tabelle' : 'Table density'}</span>
                    </div>
                    <div className="grid grid-cols-2 gap-1 p-1 rounded-lg bg-[var(--bg-subtle)]">
                      <button
                        type="button"
                        onClick={() => setDensity('comfortable')}
                        className={`py-1.5 text-xs font-medium rounded-md transition-colors cursor-pointer ${
                          density === 'comfortable'
                            ? 'bg-[var(--bg-surface)] text-[var(--accent-primary)] shadow-xs'
                            : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                        }`}
                      >
                        {t.topbar.densityComfortable}
                      </button>
                      <button
                        type="button"
                        onClick={() => setDensity('compact')}
                        className={`py-1.5 text-xs font-medium rounded-md transition-colors cursor-pointer ${
                          density === 'compact'
                            ? 'bg-[var(--bg-surface)] text-[var(--accent-primary)] shadow-xs'
                            : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                        }`}
                      >
                        {t.topbar.densityCompact}
                      </button>
                    </div>
                  </div>

                  {/* Interactive API Reference (Scalar) & Zensical Documentation */}
                  <div className="pt-2 border-t border-[var(--border-divider)] space-y-1">
                    <a
                      href={lang === 'it' ? '/api/docs?lang=it' : '/api/docs?lang=en'}
                      target="_blank"
                      rel="noopener noreferrer"
                      onClick={() => setSettingsOpen(false)}
                      className="w-full inline-flex items-center justify-between px-2.5 py-2 rounded-md text-xs font-medium text-[var(--text-primary)] hover:bg-[var(--bg-subtle)] transition-colors"
                    >
                      <span className="inline-flex items-center gap-2">
                        <FileCode2 className="w-3.5 h-3.5 text-[var(--accent-primary)]" />
                        <span>{lang === 'it' ? 'Documentazione API' : 'API reference'}</span>
                      </span>
                      <span className="font-mono text-[10px] text-[var(--text-muted)]">/api/docs ↗</span>
                    </a>
                    <a
                      href={lang === 'it' ? '/docs/it/' : '/docs/'}
                      target="_blank"
                      rel="noopener noreferrer"
                      onClick={() => setSettingsOpen(false)}
                      className="w-full inline-flex items-center justify-between px-2.5 py-2 rounded-md text-xs font-medium text-[var(--text-primary)] hover:bg-[var(--bg-subtle)] transition-colors"
                    >
                      <span className="inline-flex items-center gap-2">
                        <FileCode2 className="w-3.5 h-3.5 text-[var(--accent-primary)]" />
                        <span>{lang === 'it' ? 'Documentazione' : 'Documentation'}</span>
                      </span>
                      <span className="font-mono text-[10px] text-[var(--text-muted)]">/docs ↗</span>
                    </a>
                  </div>
                </div>
              )}
            </div>

            {/* User Profile (desktop) + Logout */}
            <div className="hidden lg:block pl-2 ml-1 border-l border-[var(--border-divider)] text-right leading-tight">
              <div className="text-xs font-medium text-[var(--text-primary)]">{user.fullName}</div>
              <div className="text-[11px] text-[var(--text-muted)]">{user.roleName}</div>
            </div>

            <button
              type="button"
              onClick={() => void handleLogout()}
              title={t.topbar.logout}
              aria-label={t.topbar.logout}
              className="w-9 h-9 inline-flex items-center justify-center rounded-lg border border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:text-rose-600 dark:hover:text-rose-400 hover:bg-[var(--bg-subtle)] transition-colors cursor-pointer"
            >
              <LogOut className="w-4 h-4" />
            </button>
          </div>
        </header>

        {/* Main Workspace Content */}
        <main className="flex-1 p-4 sm:p-6 max-w-[1440px] w-full mx-auto">
          <Suspense fallback={<WorkspacePageSkeleton />}>
            {activePage === 'dashboard' && (
              <DashboardPage
                canRun={hasPerm('jobs:run')}
                onOpenLogs={setActiveLogRunId}
                refreshTick={refreshTick}
              />
            )}
            {activePage === 'jobs' && (
              <JobsPage
                canWrite={hasPerm('jobs:write')}
                canRun={hasPerm('jobs:run')}
                canDelete={hasPerm('jobs:delete')}
                onOpenLogs={setActiveLogRunId}
                onJobsChanged={() => {
                  if (cmdOpen) void loadJobsForPalette();
                }}
              />
            )}
            {activePage === 'scheduler' && <SchedulerPage canWrite={hasPerm('jobs:write')} />}
            {activePage === 'runs' && (
              <RunsPage
                canKill={hasPerm('runs:kill')}
                onOpenLogs={setActiveLogRunId}
                refreshTick={refreshTick}
              />
            )}
            {activePage === 'dlq' && (
              <DlqPage canReplay={hasPerm('dlq:replay')} onOpenLogs={setActiveLogRunId} />
            )}
            {activePage === 'secrets' && <SecretsPage canWrite={hasPerm('secrets:write')} />}
            {activePage === 'webhooks' && <WebhooksPage canWrite={hasPerm('webhooks:write')} />}
            {activePage === 'api-keys' && <ApiKeysPage canWrite={hasPerm('apikeys:write')} />}
            {activePage === 'users-rbac' && (
              <UsersRbacPage
                canWrite={hasPerm('users:write')}
                onOpenRolesMatrix={() => setActivePage('roles-matrix')}
              />
            )}
            {activePage === 'roles-matrix' && (
              <RolesMatrixPage canWrite={hasPerm('users:write')} />
            )}
            {activeSecuritySection && (
              <SecurityPage section={activeSecuritySection} canWrite={hasPerm('security:write')} />
            )}
            {activePage === 'audit' && <AuditLogPage />}
          </Suspense>
        </main>
      </div>

      {/* Live SSE Log Drawer (lazy-mounted only when open) */}
      {activeLogRunId && (
        <Suspense fallback={null}>
          <LiveLogDrawer
            runId={activeLogRunId}
            onClose={() => setActiveLogRunId(null)}
            canKill={hasPerm('runs:kill')}
            canRun={hasPerm('jobs:run')}
            onRunTriggered={(newId) => setActiveLogRunId(newId)}
          />
        </Suspense>
      )}

      {/* Command Palette (Cmd/Ctrl + K, lazy-mounted only when open) */}
      {cmdOpen && (
        <Suspense fallback={null}>
          <CommandPalette
            open={cmdOpen}
            onClose={() => setCmdOpen(false)}
            navItems={flatNavItems}
            jobs={jobsForPalette}
            onNavigate={setActivePage}
            onRunJob={(job) => void handleRunFromPalette(job)}
            placeholder={t.topbar.commandPlaceholder}
          />
        </Suspense>
      )}
    </div>
  );
}

export default function App() {
  return (
    <ThemeProvider>
      <TableDensityProvider>
        <I18nProvider>
          <ToastProvider>
            <ErrorBoundary>
              <ControlPlaneShell />
            </ErrorBoundary>
          </ToastProvider>
        </I18nProvider>
      </TableDensityProvider>
    </ThemeProvider>
  );
}
