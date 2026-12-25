import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  BookMarked,
  Download,
  LogIn,
  LogOut,
  Menu,
  Monitor,
  MonitorUp,
  Moon,
  RefreshCw,
  Settings,
  Sun,
  Zap,
} from 'lucide-react';
import type {
  ActiveRouteKind,
  ConnectTarget,
  HistoryEntry,
  NavTab,
  PeerItem,
  ServerConfig,
  ThemeMode,
  TransportPreference,
  UserProfile,
} from '@/types';
import {
  getDictionary,
  getSavedLocaleSetting,
  type LocaleSetting,
  resolveLocale,
  saveLocaleSetting,
} from '@/i18n';
import {
  getInitialServerConfig,
  parseLaunchParams,
  saveServerConfig,
} from '@/services/config';
import {
  getSavedPassword,
  loadPreferences,
  savePeerPassword,
  savePreferences,
  type WebClientPreferences,
} from '@/services/preferences';
import {
  fetchAddressBookPeers,
  fetchOnlinePeers,
  fetchServerConfigFromApi,
  fetchSharedPeer,
  getStoredToken,
  getStoredUser,
  logoutAccount,
  refreshCurrentUser,
} from '@/services/api';
import {
  clearLocalHistory,
  loadLocalHistory,
  recordLocalHistory,
  removeLocalHistoryItem,
  updateLocalHistoryComment,
} from '@/services/history';
import { ConnectHero } from '@/components/ConnectHero';
import { PeerGridView } from '@/components/PeerGridView';
import { ScreenShareView } from '@/components/ScreenShareView';
import { SettingsView } from '@/components/SettingsView';
import { RemoteSessionView } from '@/components/RemoteSessionView';
import { FileTransferPanel } from '@/components/FileTransferPanel';
import {
  FloatingTerminalManager,
  type TerminalSpawnRequest,
} from '@/components/FloatingTerminalManager';
import { LoginDialog } from '@/components/LoginDialog';
import { ServerConfigDialog } from '@/components/ServerConfigDialog';
import { getOnlinePollIntervalMs, queryPeerOnlineStates } from '@/protocol/onlinePoller';

const THEME_KEY = 'rwc_theme';
const TAB_ROUTES: NavTab[] = ['connect', 'share', 'online', 'addressbook', 'settings'];

function parseHashRoute(): { tab?: NavTab; peerId?: string } {
  const raw = window.location.hash.replace(/^#\/?/, '').split('?')[0].replace(/^\/+|\/+$/g, '').trim();
  if (!raw) return { tab: 'connect' };
  const lower = raw.toLowerCase();
  if (lower === 'history') return { tab: 'connect' };
  if (TAB_ROUTES.includes(lower as NavTab)) {
    return { tab: lower as NavTab };
  }
  if (raw.startsWith('peer/')) {
    const peerSeg = raw.slice(5);
    if (/^[A-Za-z0-9_-]{3,64}$/.test(peerSeg)) {
      return { peerId: peerSeg };
    }
  }
  if (/^[A-Za-z0-9_-]{6,64}$/.test(raw)) {
    return { peerId: raw };
  }
  return { tab: 'connect' };
}

function pushHash(route: string): void {
  const next = `#/${route.replace(/^\/+/, '')}`;
  if (window.location.hash !== next) {
    window.location.hash = next;
  }
}

export const App: React.FC = () => {
  const [theme, setTheme] = useState<ThemeMode>(() =>
    localStorage.getItem(THEME_KEY) === 'light' ? 'light' : 'dark',
  );
  const [localeSetting, setLocaleSetting] = useState<LocaleSetting>(() => getSavedLocaleSetting());
  const resolvedLocale = useMemo(() => resolveLocale(localeSetting), [localeSetting]);
  const t = useMemo(() => getDictionary(resolvedLocale), [resolvedLocale]);

  const [preferences, setPreferences] = useState<WebClientPreferences>(() => loadPreferences());
  const [railCollapsed, setRailCollapsed] = useState(false);

  const initialRoute = useMemo(() => parseHashRoute(), []);
  const [activeTab, setActiveTab] = useState<NavTab>(initialRoute.tab || 'connect');
  const [pcSubTabIntent, setPcSubTabIntent] = useState<'recent' | 'online' | 'addressbook'>('recent');
  const lastTabRef = useRef<NavTab>(initialRoute.tab || 'connect');

  const [transport, setTransport] = useState<TransportPreference>('auto');
  const [user, setUser] = useState<UserProfile | null>(() => getStoredUser());
  const [serverConfig, setServerConfig] = useState<ServerConfig>(() => getInitialServerConfig());

  const [onlinePeers, setOnlinePeers] = useState<PeerItem[]>([]);
  const [abPeers, setAbPeers] = useState<PeerItem[]>([]);
  const [abTags, setAbTags] = useState<string[]>([]);
  const [loadingPeers, setLoadingPeers] = useState(false);

  const [history, setHistory] = useState<HistoryEntry[]>(() => loadLocalHistory());
  const [onlineStates, setOnlineStates] = useState<Record<string, boolean>>({});
  const [activeTarget, setActiveTarget] = useState<ConnectTarget | null>(null);

  // Standalone File Transfer & persistent global multi-host Terminal (never mutates URL HashLink)
  const [standaloneFile, setStandaloneFile] = useState<{ target: ConnectTarget; password: string } | null>(null);
  const [termSpawnReq, setTermSpawnReq] = useState<TerminalSpawnRequest | null>(null);
  const [auxAuthPrompt, setAuxAuthPrompt] = useState<{
    mode: 'file' | 'terminal' | 'terminal-admin';
    entry: HistoryEntry;
    devicePassword: string;
    rememberDevicePassword: boolean;
    osUsername: string;
    osPassword: string;
  } | null>(null);

  const [showLogin, setShowLogin] = useState(false);
  const [showServerCfg, setShowServerCfg] = useState(false);
  const [shareActive, setShareActive] = useState(false);
  const [installPromptEvt, setInstallPromptEvt] = useState<{
    prompt: () => Promise<void>;
    userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }>;
  } | null>(null);

  useEffect(() => {
    const onBeforeInstall = (e: Event) => {
      e.preventDefault();
      setInstallPromptEvt(e as unknown as {
        prompt: () => Promise<void>;
        userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }>;
      });
    };
    const onInstalled = () => setInstallPromptEvt(null);
    window.addEventListener('beforeinstallprompt', onBeforeInstall);
    window.addEventListener('appinstalled', onInstalled);
    return () => {
      window.removeEventListener('beforeinstallprompt', onBeforeInstall);
      window.removeEventListener('appinstalled', onInstalled);
    };
  }, []);

  useEffect(() => {
    const root = document.documentElement;
    root.setAttribute('data-theme', theme);
    root.classList.toggle('dark', theme === 'dark');
    root.setAttribute('lang', resolvedLocale);
    localStorage.setItem(THEME_KEY, theme);
  }, [theme, resolvedLocale]);

  const historyIdsKey = useMemo(() => history.map((h) => h.id).join(','), [history]);

  const pollHistoryOnline = useCallback(async () => {
    const ids = historyIdsKey ? historyIdsKey.split(',').filter(Boolean) : [];
    if (ids.length === 0) {
      setOnlineStates({});
      return;
    }
    try {
      const states = await queryPeerOnlineStates(ids, serverConfig);
      if (Object.keys(states).length > 0) {
        setOnlineStates((prev) => ({ ...prev, ...states }));
      }
    } catch {
      // Never block connecting or throw on transient HBBS online poll failures
    }
  }, [historyIdsKey, serverConfig]);

  // Port PC peers_view.dart HBBS OnlineRequest polling (6s self-hosted / 20s public), paused in background or active session
  useEffect(() => {
    if (!historyIdsKey || activeTarget !== null) return;
    let cancelled = false;
    const run = () => {
      if (cancelled || document.hidden) return;
      void pollHistoryOnline();
    };
    run();
    const intervalMs = getOnlinePollIntervalMs(serverConfig);
    const timer = window.setInterval(run, intervalMs);
    const onVis = () => {
      if (!document.hidden) run();
    };
    document.addEventListener('visibilitychange', onVis);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', onVis);
    };
  }, [historyIdsKey, serverConfig, activeTarget, pollHistoryOnline]);

  const loadAccountData = useCallback(async (activeUser: UserProfile) => {
    setLoadingPeers(true);
    try {
      const [cfgPatch, peers, ab] = await Promise.all([
        fetchServerConfigFromApi(activeUser.token),
        fetchOnlinePeers(activeUser),
        fetchAddressBookPeers(activeUser),
      ]);
      if (Object.keys(cfgPatch).length > 0) {
        setServerConfig((prev) => ({ ...prev, ...cfgPatch }));
      }
      setOnlinePeers(peers);
      setAbPeers(ab.peers);
      setAbTags(ab.tags);
    } finally {
      setLoadingPeers(false);
    }
  }, []);

  const navigateTab = useCallback((tab: NavTab) => {
    lastTabRef.current = tab;
    setActiveTab(tab);
    setActiveTarget(null);
    pushHash(tab);
  }, []);

  const startConnect = useCallback(
    (id: string, alias?: string, overrideTransport?: TransportPreference) => {
      const peerMatch =
        onlinePeers.find((p) => p.id === id) || abPeers.find((p) => p.id === id);
      const nextHistory = recordLocalHistory({
        id,
        alias: alias || peerMatch?.alias,
        hostname: peerMatch?.hostname,
        username: peerMatch?.username,
        platform: peerMatch?.os,
      });
      setHistory(nextHistory);
      setActiveTarget({
        id,
        alias: alias || peerMatch?.alias || peerMatch?.hostname,
        transport: overrideTransport || transport,
      });
      pushHash(id);
    },
    [transport, onlinePeers, abPeers],
  );

  const openGlobalTerminal = useCallback(
    (
      target: ConnectTarget,
      password: string,
      osLogin?: { username: string; password: string },
      titlePrefix?: string,
    ) => {
      setTermSpawnReq((prev) => ({
        nonce: (prev?.nonce || 0) + 1,
        target,
        password,
        osLogin,
        titlePrefix,
      }));
    },
    [],
  );

  const launchStandaloneAux = useCallback(
    (
      mode: 'file' | 'terminal' | 'terminal-admin',
      entry: HistoryEntry,
      devicePassword: string,
      osLogin?: { username: string; password: string },
    ) => {
      const target: ConnectTarget = {
        id: entry.id,
        alias: entry.alias || entry.hostname,
        transport,
      };
      if (mode === 'file') {
        setStandaloneFile({ target, password: devicePassword });
      } else {
        openGlobalTerminal(
          target,
          devicePassword,
          osLogin,
          mode === 'terminal-admin'
            ? `[Admin · ${entry.hostname || entry.id}]`
            : `[${entry.hostname || entry.id}]`,
        );
      }
    },
    [transport, openGlobalTerminal],
  );

  const handleOpenHistoryFile = useCallback(
    (entry: HistoryEntry) => {
      const savedPw = getSavedPassword(entry.id) || '';
      if (savedPw) {
        launchStandaloneAux('file', entry, savedPw);
      } else {
        setAuxAuthPrompt({
          mode: 'file',
          entry,
          devicePassword: '',
          rememberDevicePassword: true,
          osUsername: '',
          osPassword: '',
        });
      }
    },
    [launchStandaloneAux],
  );

  const handleOpenHistoryTerminal = useCallback(
    (entry: HistoryEntry, admin: boolean) => {
      const savedPw = getSavedPassword(entry.id) || '';
      if (!admin && savedPw) {
        launchStandaloneAux('terminal', entry, savedPw);
      } else {
        setAuxAuthPrompt({
          mode: admin ? 'terminal-admin' : 'terminal',
          entry,
          devicePassword: savedPw,
          rememberDevicePassword: true,
          osUsername: admin ? entry.username || 'Administrator' : '',
          osPassword: '',
        });
      }
    },
    [launchStandaloneAux],
  );

  // Sync browser Back / Forward via hashchange
  useEffect(() => {
    const onHashChange = () => {
      const parsed = parseHashRoute();
      if (parsed.peerId) {
        setActiveTarget((prev) =>
          prev?.id === parsed.peerId ? prev : { id: parsed.peerId!, transport },
        );
      } else if (parsed.tab) {
        lastTabRef.current = parsed.tab;
        setActiveTab(parsed.tab);
        setActiveTarget(null);
      }
    };
    window.addEventListener('hashchange', onHashChange);
    return () => window.removeEventListener('hashchange', onHashChange);
  }, [transport]);

  // Boot auth & deep link launch (?id=, ?share=, #/<ID>)
  useEffect(() => {
    const init = async () => {
      const token = getStoredToken();
      if (token) {
        const refreshed = await refreshCurrentUser(token);
        if (refreshed) {
          setUser(refreshed);
          void loadAccountData(refreshed);
        }
      }

      const launch = parseLaunchParams();
      if (launch.shareToken) {
        try {
          const shared = await fetchSharedPeer(launch.shareToken);
          setServerConfig((prev) => ({
            ...prev,
            idServer: shared.idServer || prev.idServer,
            relayServer: shared.relayServer || prev.relayServer,
            key: shared.key || prev.key,
          }));
          setActiveTarget({
            id: shared.id,
            password: shared.password,
            shareToken: launch.shareToken,
            transport: 'auto',
          });
          pushHash(shared.id);
        } catch {
          // ignore expired share token
        }
      } else if (launch.id) {
        setActiveTarget({
          id: launch.id,
          password: launch.password,
          transport: 'auto',
        });
        pushHash(launch.id);
      } else if (!window.location.hash) {
        pushHash('connect');
      }
    };
    void init();
  }, [loadAccountData]);

  const handleExitSession = useCallback(() => {
    setActiveTarget(null);
    // Clean URL hash back to the previous workspace tab so refresh does not auto-reconnect
    const backTab = lastTabRef.current || 'connect';
    setActiveTab(backTab);
    if (window.location.search) {
      window.history.replaceState(null, '', `${window.location.pathname}#/${backTab}`);
    } else {
      pushHash(backTab);
    }
  }, []);

  const handleRouteResolved = (
    route: ActiveRouteKind,
    meta?: { hostname?: string; username?: string; platform?: string },
  ) => {
    if (!activeTarget) return;
    const nextHistory = recordLocalHistory({
      id: activeTarget.id,
      alias: activeTarget.alias,
      hostname: meta?.hostname,
      username: meta?.username,
      platform: meta?.platform,
      route,
      bumpCount: false,
    });
    setHistory(nextHistory);
  };

  const handleLogout = async () => {
    if (user) {
      await logoutAccount(user.token);
    }
    setUser(null);
    setOnlinePeers([]);
    setAbPeers([]);
    setAbTags([]);
  };

  const clientDisplayName = useMemo(() => {
    const rawName = user?.name?.trim();
    if (!rawName) return 'RustDesk WebClient';
    return preferences.appendWebClientSuffix ? `${rawName} - RustDesk WebClient` : rawName;
  }, [user?.name, preferences.appendWebClientSuffix]);

  const isFullPcLayout = preferences.workspaceLayout === 'classic-pc-full';

  // In RustDesk PC (Full) mode, redirect online/addressbook tabs into unified Connect sub-tabs
  useEffect(() => {
    if (!isFullPcLayout) return;
    if (activeTab === 'online' || activeTab === 'addressbook') {
      setPcSubTabIntent(activeTab);
      setActiveTab('connect');
      lastTabRef.current = 'connect';
      pushHash('connect');
    }
  }, [isFullPcLayout, activeTab]);

  const navItems: Array<{ id: NavTab; label: string; icon: React.ReactNode; badge?: number; live?: boolean }> = isFullPcLayout
    ? [
        { id: 'connect', label: t.navConnect, icon: <Zap size={18} /> },
        { id: 'share', label: t.navShare, icon: <MonitorUp size={18} />, live: shareActive },
        { id: 'settings', label: t.navSettings, icon: <Settings size={18} /> },
      ]
    : [
        { id: 'connect', label: t.navConnect, icon: <Zap size={18} /> },
        { id: 'share', label: t.navShare, icon: <MonitorUp size={18} />, live: shareActive },
        {
          id: 'online',
          label: t.navOnline,
          icon: <Monitor size={18} />,
          badge: user ? onlinePeers.filter((p) => p.online).length : undefined,
        },
        {
          id: 'addressbook',
          label: t.navAddressBook,
          icon: <BookMarked size={18} />,
          badge: user ? abPeers.length : undefined,
        },
        { id: 'settings', label: t.navSettings, icon: <Settings size={18} /> },
      ];

  const pageTitleMap: Record<NavTab, string> = {
    connect: t.navConnect,
    share: t.navShare,
    online: t.navOnline,
    addressbook: t.navAddressBook,
    settings: t.navSettings,
  };

  return (
    <div className="app-shell">
      <aside className={`app-rail ${railCollapsed ? 'is-collapsed' : ''}`}>
        <div className="rail-top">
          <button
            type="button"
            className="rail-toggle-btn"
            onClick={() => setRailCollapsed((c) => !c)}
          >
            <Menu size={20} />
          </button>
          <span className="rail-brand-text">RustDesk Web</span>
        </div>

        <nav className="rail-nav">
          {navItems.map((item) => (
            <button
              key={item.id}
              type="button"
              className={`rail-nav-item ${activeTab === item.id ? 'is-active' : ''}`}
              title={item.label}
              onClick={() => navigateTab(item.id)}
            >
              {item.icon}
              <span className="rail-label">{item.label}</span>
              {item.live && (
                <span
                  style={{
                    width: 8,
                    height: 8,
                    borderRadius: '50%',
                    background: '#34d399',
                    marginLeft: 'auto',
                    flexShrink: 0,
                  }}
                />
              )}
              {typeof item.badge === 'number' && !railCollapsed && (
                <span className="rail-badge">{item.badge}</span>
              )}
            </button>
          ))}
        </nav>

        <div className="rail-footer">
          <a className="rail-nav-item" href="/_admin/" title={t.navAdmin}>
            <Monitor size={18} />
            <span className="rail-label">{t.navAdmin}</span>
          </a>
        </div>
      </aside>

      <div className="app-content">
        <header className="app-topbar">
          <div className="topbar-left">
            <span className="topbar-title">{pageTitleMap[activeTab]}</span>
          </div>

          <div className="topbar-actions">
            {installPromptEvt && (
              <button
                type="button"
                className="btn-tonal"
                style={{ height: 36, padding: '0 12px', fontSize: 13 }}
                title={t.installApp}
                onClick={() => {
                  const evt = installPromptEvt;
                  setInstallPromptEvt(null);
                  void evt.prompt().catch(() => {});
                }}
              >
                <Download size={14} />
                <span>{t.installApp}</span>
              </button>
            )}

            {(user || history.length > 0) && (
              <button
                type="button"
                className="icon-btn"
                title={t.refresh}
                onClick={() => {
                  if (user) void loadAccountData(user);
                  void pollHistoryOnline();
                }}
              >
                <RefreshCw size={18} />
              </button>
            )}

            <button
              type="button"
              className="icon-btn"
              title={theme === 'dark' ? t.themeLight : t.themeDark}
              onClick={() => setTheme((prev) => (prev === 'dark' ? 'light' : 'dark'))}
            >
              {theme === 'dark' ? <Sun size={18} /> : <Moon size={18} />}
            </button>

            {user ? (
              <button
                type="button"
                className="btn-tonal"
                style={{ height: 36, padding: '0 14px', fontSize: 13.5 }}
                onClick={() => void handleLogout()}
                title={t.logout}
              >
                <span>{user.name}</span>
                <LogOut size={14} />
              </button>
            ) : (
              <button
                type="button"
                className="btn-primary"
                style={{ height: 36, padding: '0 16px', fontSize: 13.5 }}
                onClick={() => setShowLogin(true)}
              >
                <LogIn size={14} />
                <span>{t.login}</span>
              </button>
            )}
          </div>
        </header>

        <main className="app-main">
          {activeTab === 'connect' && (
            <ConnectHero
              t={t}
              serverConfig={serverConfig}
              recentHistory={history}
              recentPillLimit={preferences.recentHistoryLimit}
              onlineStates={onlineStates}
              workspaceLayout={preferences.workspaceLayout}
              initialPcSubTab={pcSubTabIntent}
              transport={transport}
              user={user}
              onlinePeers={onlinePeers}
              abPeers={abPeers}
              abTags={abTags}
              loadingPeers={loadingPeers}
              onRefreshPeers={() => {
                if (user) void loadAccountData(user);
                void pollHistoryOnline();
              }}
              onOpenLogin={() => setShowLogin(true)}
              onTransportChange={setTransport}
              onConnect={(id, alias) => startConnect(id, alias)}
              onOpenFileTransfer={handleOpenHistoryFile}
              onOpenTerminal={handleOpenHistoryTerminal}
              onUpdateHistoryComment={(id, comment) =>
                setHistory(updateLocalHistoryComment(id, comment))
              }
              onRemoveHistory={(id) => setHistory(removeLocalHistoryItem(id))}
              onClearHistory={() => setHistory(clearLocalHistory())}
              onOpenServerConfig={() => setShowServerCfg(true)}
            />
          )}

          {(activeTab === 'share' || shareActive) && (
            <ScreenShareView
              t={t}
              serverConfig={serverConfig}
              displayName={clientDisplayName}
              visible={activeTab === 'share'}
              onActiveChange={setShareActive}
            />
          )}

          {activeTab === 'online' && (
            <PeerGridView
              t={t}
              mode="online"
              user={user}
              peers={onlinePeers}
              loading={loadingPeers}
              onRefresh={() => user && void loadAccountData(user)}
              onConnect={(id, alias) => startConnect(id, alias)}
              onOpenLogin={() => setShowLogin(true)}
            />
          )}

          {activeTab === 'addressbook' && (
            <PeerGridView
              t={t}
              mode="addressbook"
              user={user}
              peers={abPeers}
              tags={abTags}
              loading={loadingPeers}
              onRefresh={() => user && void loadAccountData(user)}
              onConnect={(id, alias) => startConnect(id, alias)}
              onOpenLogin={() => setShowLogin(true)}
            />
          )}

          {activeTab === 'settings' && (
            <SettingsView
              t={t}
              theme={theme}
              onThemeChange={setTheme}
              localeSetting={localeSetting}
              onLocaleSettingChange={(next) => {
                setLocaleSetting(next);
                saveLocaleSetting(next);
              }}
              preferences={preferences}
              onPreferencesChange={(next) => {
                setPreferences(next);
                savePreferences(next);
              }}
              serverConfig={serverConfig}
              onOpenServerConfig={() => setShowServerCfg(true)}
            />
          )}

          {(activeTab === 'share' || shareActive) && (
            <ScreenShareView
              t={t}
              serverConfig={serverConfig}
              displayName={clientDisplayName}
              visible={activeTab === 'share'}
              onActiveChange={setShareActive}
            />
          )}
        </main>
      </div>

      <nav className="mobile-bottom-nav">
        {navItems.map((item) => (
          <button
            key={item.id}
            type="button"
            className={activeTab === item.id ? 'is-active' : ''}
            onClick={() => navigateTab(item.id)}
          >
            {item.icon}
            <span>{item.label}</span>
          </button>
        ))}
      </nav>

      {activeTarget && (
        <RemoteSessionView
          t={t}
          target={activeTarget}
          serverConfig={serverConfig}
          authToken={user?.token || ''}
          clientDisplayName={clientDisplayName}
          preferences={preferences}
          onRouteResolved={handleRouteResolved}
          onHotSwitchTransport={(next) =>
            setActiveTarget((prev) => (prev ? { ...prev, transport: next } : prev))
          }
          onOpenTerminal={(termTarget, password, titlePrefix) =>
            openGlobalTerminal(termTarget, password, undefined, titlePrefix)
          }
          onExit={handleExitSession}
        />
      )}

      {standaloneFile && (
        <FileTransferPanel
          t={t}
          open={true}
          target={standaloneFile.target}
          serverConfig={serverConfig}
          authToken={user?.token || ''}
          clientDisplayName={clientDisplayName}
          password={standaloneFile.password}
          onClose={() => setStandaloneFile(null)}
        />
      )}

      <FloatingTerminalManager
        t={t}
        spawnRequest={termSpawnReq}
        serverConfig={serverConfig}
        authToken={user?.token || ''}
        clientDisplayName={clientDisplayName}
      />

      {auxAuthPrompt && (
        <div className="dialog-backdrop" onClick={() => setAuxAuthPrompt(null)}>
          <form
            className="dialog-card"
            onClick={(e) => e.stopPropagation()}
            onSubmit={(e) => {
              e.preventDefault();
              if (auxAuthPrompt.rememberDevicePassword && auxAuthPrompt.devicePassword) {
                savePeerPassword(auxAuthPrompt.entry.id, auxAuthPrompt.devicePassword);
              }
              const osLogin =
                auxAuthPrompt.mode === 'terminal-admin' && auxAuthPrompt.osUsername.trim()
                  ? {
                      username: auxAuthPrompt.osUsername.trim(),
                      password: auxAuthPrompt.osPassword,
                    }
                  : undefined;
              launchStandaloneAux(
                auxAuthPrompt.mode,
                auxAuthPrompt.entry,
                auxAuthPrompt.devicePassword,
                osLogin,
              );
              setAuxAuthPrompt(null);
            }}
          >
            <h2>
              {auxAuthPrompt.mode === 'file'
                ? t.auxConnectFileTitle
                : auxAuthPrompt.mode === 'terminal-admin'
                  ? t.auxOpenAdminTerminalTitle
                  : t.auxOpenTerminalTitle}
            </h2>
            <p className="dialog-sub">
              {t.auxTargetPeer}: {auxAuthPrompt.entry.alias || auxAuthPrompt.entry.hostname || auxAuthPrompt.entry.id} ({auxAuthPrompt.entry.id})
            </p>
            <div className="field-group">
              <label>{t.devicePassword}</label>
              <input
                type="password"
                value={auxAuthPrompt.devicePassword}
                onChange={(e) =>
                  setAuxAuthPrompt((p) => (p ? { ...p, devicePassword: e.target.value } : p))
                }
                placeholder={t.auxPasswordOptionalHint}
                autoFocus={auxAuthPrompt.mode !== 'terminal-admin' || !auxAuthPrompt.devicePassword}
              />
            </div>
            {auxAuthPrompt.mode === 'terminal-admin' && (
              <>
                <div className="field-group">
                  <label>{t.auxAdminUserLabel}</label>
                  <input
                    type="text"
                    value={auxAuthPrompt.osUsername}
                    onChange={(e) =>
                      setAuxAuthPrompt((p) => (p ? { ...p, osUsername: e.target.value } : p))
                    }
                    placeholder="Administrator"
                    autoFocus={Boolean(auxAuthPrompt.devicePassword)}
                  />
                </div>
                <div className="field-group">
                  <label>{t.auxAdminPassLabel}</label>
                  <input
                    type="password"
                    value={auxAuthPrompt.osPassword}
                    onChange={(e) =>
                      setAuxAuthPrompt((p) => (p ? { ...p, osPassword: e.target.value } : p))
                    }
                    placeholder={t.auxAdminPassPlaceholder}
                  />
                </div>
              </>
            )}
            <label
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: 8,
                fontSize: 13,
                color: 'var(--md-text-2)',
                marginBottom: 14,
                cursor: 'pointer',
              }}
            >
              <input
                type="checkbox"
                checked={auxAuthPrompt.rememberDevicePassword}
                onChange={(e) =>
                  setAuxAuthPrompt((p) =>
                    p ? { ...p, rememberDevicePassword: e.target.checked } : p,
                  )
                }
                style={{ accentColor: 'var(--md-primary)' }}
              />
              <span>{t.rememberPassword}</span>
            </label>
            <div className="dialog-actions">
              <button type="button" className="btn-ghost" onClick={() => setAuxAuthPrompt(null)}>
                {t.cancel}
              </button>
              <button
                type="submit"
                className="btn-primary"
                disabled={
                  auxAuthPrompt.mode === 'terminal-admin' && !auxAuthPrompt.osUsername.trim()
                }
              >
                {t.confirmConnect}
              </button>
            </div>
          </form>
        </div>
      )}

      {showLogin && (
        <LoginDialog
          onSuccess={(loggedIn) => {
            setUser(loggedIn);
            setShowLogin(false);
            void loadAccountData(loggedIn);
          }}
          onClose={() => setShowLogin(false)}
        />
      )}

      {showServerCfg && (
        <ServerConfigDialog
          config={serverConfig}
          onSave={(next) => {
            setServerConfig(next);
            saveServerConfig(next);
          }}
          onClose={() => setShowServerCfg(false)}
        />
      )}
    </div>
  );
};

export default App;
