import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Terminal as XTerm } from '@xterm/xterm';
import { FitAddon } from '@xterm/addon-fit';
import '@xterm/xterm/css/xterm.css';
import {
  Bookmark,
  Expand,
  Maximize2,
  Minimize2,
  Minus,
  Plus,
  Send,
  TerminalSquare,
  Trash2,
  X,
} from 'lucide-react';
import type { ConnectTarget, ServerConfig } from '@/types';
import type { I18nKey } from '@/i18n';
import { RustDeskAuxSession } from '@/protocol/auxSession';

interface TerminalSnippet {
  id: string;
  label: string;
  command: string;
}

const SNIPPETS_STORAGE_KEY = 'rwc_terminal_snippets_v1';
const DEFAULT_SNIPPETS: TerminalSnippet[] = [
  { id: 'sys', label: 'System Info', command: 'uname -a || ver' },
  { id: 'ip', label: 'Network IP', command: 'ip a || ipconfig' },
  { id: 'ps', label: 'Processes', command: 'top || tasklist' },
  { id: 'disk', label: 'Disk Usage', command: 'df -h || wmic logicaldisk get caption,freespace,size' },
];

function loadSnippets(): TerminalSnippet[] {
  try {
    const raw = window.localStorage.getItem(SNIPPETS_STORAGE_KEY);
    if (!raw) return DEFAULT_SNIPPETS;
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed) && parsed.length > 0) return parsed;
  } catch {
    // ignore
  }
  return DEFAULT_SNIPPETS;
}

function saveSnippets(list: TerminalSnippet[]): void {
  try {
    window.localStorage.setItem(SNIPPETS_STORAGE_KEY, JSON.stringify(list));
  } catch {
    // ignore
  }
}

export interface TerminalSpawnRequest {
  nonce: number;
  target: ConnectTarget;
  password: string;
  osLogin?: { username: string; password: string };
  titlePrefix?: string;
}

export interface TerminalWindowState {
  windowId: number;
  hostKey: string;
  remoteTid: number;
  peerLabel: string;
  title: string;
  x: number;
  y: number;
  w: number;
  h: number;
  z: number;
  minimized: boolean;
  maximized: boolean;
  inPageFullscreen: boolean;
  status: 'opening' | 'open' | 'closed' | 'error';
  statusDetail?: string;
}

interface HostAuxEntry {
  hostKey: string;
  aux: RustDeskAuxSession;
  target: ConnectTarget;
  password: string;
  osLogin?: { username: string; password: string };
  titlePrefix?: string;
  nextRemoteTid: number;
  status: 'connecting' | 'ready' | 'error';
  error?: string;
}

interface FloatingTerminalManagerProps {
  t: Record<I18nKey, string>;
  spawnRequest: TerminalSpawnRequest | null;
  serverConfig: ServerConfig;
  authToken: string;
  clientDisplayName: string;
}

const encoder = new TextEncoder();

function buildHostKey(target: ConnectTarget, osLogin?: { username: string; password: string }): string {
  const adminUser = osLogin?.username?.trim() || '';
  return `${target.id}|${adminUser}`;
}

/**
 * Global, persistent, multi-host-isolated floating Web Terminal manager.
 * - Mounted once at App root so exiting or switching desktop sessions NEVER closes open terminals.
 * - Each distinct `(peerId, adminUser)` gets its own isolated `RustDeskAuxSession` and `remoteTid`
 *   namespace, completely preventing stream cross-wiring when multiple hosts are open simultaneously.
 */
export const FloatingTerminalManager: React.FC<FloatingTerminalManagerProps> = ({
  t,
  spawnRequest,
  serverConfig,
  authToken,
  clientDisplayName,
}) => {
  const hostsRef = useRef<Map<string, HostAuxEntry>>(new Map());
  const termsRef = useRef<
    Map<number, { hostKey: string; remoteTid: number; term: XTerm; fit: FitAddon; openedSent: boolean }>
  >(new Map());
  const containersRef = useRef<Map<number, HTMLDivElement>>(new Map());
  const nextWindowIdRef = useRef(1);
  const nextZRef = useRef(100);
  const lastSpawnNonceRef = useRef(0);

  const [hostStatuses, setHostStatuses] = useState<
    Record<string, { status: 'connecting' | 'ready' | 'error'; error?: string }>
  >({});
  const [windows, setWindows] = useState<TerminalWindowState[]>([]);
  const [focusedId, setFocusedId] = useState<number | null>(null);
  const [showSnippets, setShowSnippets] = useState(false);
  const [snippets, setSnippets] = useState<TerminalSnippet[]>(() => loadSnippets());
  const [newLabel, setNewLabel] = useState('');
  const [newCmd, setNewCmd] = useState('');

  // Clean up all sessions on full app unmount only
  useEffect(() => {
    return () => {
      for (const [, host] of hostsRef.current) {
        host.aux.close();
      }
      hostsRef.current.clear();
      for (const [, entry] of termsRef.current) {
        entry.term.dispose();
      }
      termsRef.current.clear();
      containersRef.current.clear();
    };
  }, []);

  const focusWindow = useCallback((windowId: number) => {
    const z = ++nextZRef.current;
    setFocusedId(windowId);
    setWindows((prev) =>
      prev.map((w) => (w.windowId === windowId ? { ...w, z, minimized: false } : w)),
    );
    window.setTimeout(() => {
      termsRef.current.get(windowId)?.term.focus();
    }, 20);
  }, []);

  const syncTerminalSize = useCallback((windowId: number) => {
    const entry = termsRef.current.get(windowId);
    if (!entry) return;
    const host = hostsRef.current.get(entry.hostKey);
    try {
      entry.fit.fit();
      const rows = entry.term.rows || 24;
      const cols = entry.term.cols || 80;
      if (host && host.status === 'ready' && entry.openedSent) {
        host.aux.resizeTerminal(entry.remoteTid, rows, cols);
      }
    } catch {
      // ignore fit error on hidden container
    }
  }, []);

  const findWindowIdForHostTid = useCallback((hostKey: string, remoteTid: number): number | null => {
    for (const [wid, entry] of termsRef.current.entries()) {
      if (entry.hostKey === hostKey && entry.remoteTid === remoteTid) {
        return wid;
      }
    }
    return null;
  }, []);

  const ensureHostSession = useCallback(
    (req: Omit<TerminalSpawnRequest, 'nonce'>): HostAuxEntry => {
      const hostKey = buildHostKey(req.target, req.osLogin);
      const existing = hostsRef.current.get(hostKey);
      if (existing && existing.status !== 'error') {
        return existing;
      }
      if (existing) {
        existing.aux.close();
        hostsRef.current.delete(hostKey);
      }

      const entry: HostAuxEntry = {
        hostKey,
        aux: null as unknown as RustDeskAuxSession,
        target: req.target,
        password: req.password,
        osLogin: req.osLogin,
        titlePrefix: req.titlePrefix,
        nextRemoteTid: 0,
        status: 'connecting',
      };

      const aux = new RustDeskAuxSession(
        'terminal',
        req.target,
        serverConfig,
        authToken,
        clientDisplayName,
        req.password,
        {
          onAuthenticated: () => {
            entry.status = 'ready';
            entry.error = undefined;
            setHostStatuses((prev) => ({ ...prev, [hostKey]: { status: 'ready' } }));
            // Open any already-mounted terminal windows belonging to THIS hostKey only
            for (const [, termEntry] of termsRef.current.entries()) {
              if (termEntry.hostKey === hostKey && !termEntry.openedSent) {
                termEntry.openedSent = true;
                try {
                  termEntry.fit.fit();
                } catch {}
                aux.openTerminal(
                  termEntry.remoteTid,
                  termEntry.term.rows || 24,
                  termEntry.term.cols || 80,
                );
              }
            }
          },
          onError: (err) => {
            entry.status = 'error';
            entry.error = err;
            setHostStatuses((prev) => ({ ...prev, [hostKey]: { status: 'error', error: err } }));
          },
          onClosed: (reason) => {
            entry.status = 'error';
            entry.error = reason;
            setHostStatuses((prev) => ({ ...prev, [hostKey]: { status: 'error', error: reason } }));
          },
          onTerminalOpened: (remoteTid, success, message) => {
            setWindows((prev) =>
              prev.map((w) =>
                w.hostKey === hostKey && w.remoteTid === remoteTid
                  ? {
                      ...w,
                      status: success ? 'open' : 'error',
                      statusDetail: success ? undefined : message || 'Open failed',
                    }
                  : w,
              ),
            );
            const wid = findWindowIdForHostTid(hostKey, remoteTid);
            if (wid !== null) {
              if (success) {
                window.setTimeout(() => syncTerminalSize(wid), 60);
              } else {
                termsRef.current.get(wid)?.term.writeln(`\r\n\x1b[31m[Error] ${message}\x1b[0m`);
              }
            }
          },
          onTerminalData: (remoteTid, data) => {
            const wid = findWindowIdForHostTid(hostKey, remoteTid);
            if (wid !== null) {
              termsRef.current.get(wid)?.term.write(data);
            }
          },
          onTerminalClosed: (remoteTid, exitCode) => {
            setWindows((prev) =>
              prev.map((w) =>
                w.hostKey === hostKey && w.remoteTid === remoteTid
                  ? { ...w, status: 'closed', statusDetail: `exit ${exitCode}` }
                  : w,
              ),
            );
            const wid = findWindowIdForHostTid(hostKey, remoteTid);
            if (wid !== null) {
              termsRef.current
                .get(wid)
                ?.term.writeln(`\r\n\x1b[33m[Terminal exited, exitCode=${exitCode}]\x1b[0m`);
            }
          },
          onTerminalError: (remoteTid, message) => {
            setWindows((prev) =>
              prev.map((w) =>
                w.hostKey === hostKey && w.remoteTid === remoteTid
                  ? { ...w, status: 'error', statusDetail: message }
                  : w,
              ),
            );
            const wid = findWindowIdForHostTid(hostKey, remoteTid);
            if (wid !== null) {
              termsRef.current.get(wid)?.term.writeln(`\r\n\x1b[31m[Error] ${message}\x1b[0m`);
            }
          },
        },
        req.osLogin,
      );

      entry.aux = aux;
      hostsRef.current.set(hostKey, entry);
      setHostStatuses((prev) => ({ ...prev, [hostKey]: { status: 'connecting' } }));
      void aux.start();
      return entry;
    },
    [serverConfig, authToken, clientDisplayName, findWindowIdForHostTid, syncTerminalSize],
  );

  const spawnWindowForHost = useCallback(
    (req: Omit<TerminalSpawnRequest, 'nonce'>) => {
      const host = ensureHostSession(req);
      const windowId = nextWindowIdRef.current++;
      const remoteTid = host.nextRemoteTid++;
      const offset = ((windowId - 1) % 6) * 26;
      const vw = window.innerWidth;
      const vh = window.innerHeight;
      const w = Math.min(760, Math.max(420, vw - 80));
      const h = Math.min(460, Math.max(280, vh - 160));
      const x = Math.max(16, Math.min(vw - w - 16, 48 + offset));
      const y = Math.max(64, Math.min(vh - h - 52, 76 + offset));
      const z = ++nextZRef.current;
      const peerLabel = req.target.alias || req.target.id;
      const prefix = req.titlePrefix || `[${peerLabel}]`;

      setWindows((prev) => [
        ...prev,
        {
          windowId,
          hostKey: host.hostKey,
          remoteTid,
          peerLabel,
          title: `${prefix} ${t.termTitle} #${remoteTid + 1}`,
          x,
          y,
          w,
          h,
          z,
          minimized: false,
          maximized: false,
          inPageFullscreen: false,
          status: 'opening',
        },
      ]);
      setFocusedId(windowId);
    },
    [ensureHostSession, t.termTitle],
  );

  // Handle incoming terminal spawn requests from App / RemoteSessionView / History cards
  useEffect(() => {
    if (!spawnRequest || spawnRequest.nonce === lastSpawnNonceRef.current) return;
    lastSpawnNonceRef.current = spawnRequest.nonce;
    spawnWindowForHost({
      target: spawnRequest.target,
      password: spawnRequest.password,
      osLogin: spawnRequest.osLogin,
      titlePrefix: spawnRequest.titlePrefix,
    });
  }, [spawnRequest, spawnWindowForHost]);

  // Mount xterm instances onto newly rendered containers
  useEffect(() => {
    for (const win of windows) {
      if (termsRef.current.has(win.windowId)) continue;
      const el = containersRef.current.get(win.windowId);
      if (!el) continue;
      const term = new XTerm({
        cursorBlink: true,
        fontSize: 13,
        fontFamily: "'Cascadia Mono', 'JetBrains Mono', 'Fira Code', Consolas, monospace",
        scrollback: 5000,
        theme: {
          background: '#11131a',
          foreground: '#e6eaf2',
          cursor: '#8ab4f8',
          selectionBackground: 'rgba(138, 180, 248, 0.3)',
        },
      });
      const fit = new FitAddon();
      term.loadAddon(fit);
      term.open(el);
      try {
        fit.fit();
      } catch {}
      const hostKey = win.hostKey;
      const remoteTid = win.remoteTid;
      term.onData((data) => {
        hostsRef.current.get(hostKey)?.aux.sendTerminalData(remoteTid, encoder.encode(data));
      });
      const host = hostsRef.current.get(hostKey);
      const openedSent = Boolean(host && host.status === 'ready');
      termsRef.current.set(win.windowId, { hostKey, remoteTid, term, fit, openedSent });
      if (openedSent && host) {
        host.aux.openTerminal(remoteTid, term.rows || 24, term.cols || 80);
      }
      term.focus();
    }
  }, [windows]);

  // Re-fit terminals on browser resize
  useEffect(() => {
    if (windows.length === 0) return;
    const onResize = () => {
      for (const w of windows) {
        if (!w.minimized) syncTerminalSize(w.windowId);
      }
    };
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, [windows, syncTerminalSize]);

  const closeWindow = useCallback((windowId: number) => {
    const entry = termsRef.current.get(windowId);
    if (entry) {
      hostsRef.current.get(entry.hostKey)?.aux.closeTerminal(entry.remoteTid);
      entry.term.dispose();
      termsRef.current.delete(windowId);
    }
    containersRef.current.delete(windowId);
    setWindows((prev) => {
      const targetWin = prev.find((w) => w.windowId === windowId);
      const next = prev.filter((w) => w.windowId !== windowId);
      if (targetWin && !next.some((w) => w.hostKey === targetWin.hostKey)) {
        // No remaining windows for this hostKey -> cleanly tear down ONLY this host's aux session
        const host = hostsRef.current.get(targetWin.hostKey);
        if (host) {
          host.aux.close();
          hostsRef.current.delete(targetWin.hostKey);
        }
        setHostStatuses((hs) => {
          const copy = { ...hs };
          delete copy[targetWin.hostKey];
          return copy;
        });
      }
      return next;
    });
  }, []);

  const startDrag = (windowId: number, e: React.PointerEvent) => {
    const win = windows.find((w) => w.windowId === windowId);
    if (!win || win.maximized || win.inPageFullscreen) return;
    e.preventDefault();
    focusWindow(windowId);
    const startX = e.clientX;
    const startY = e.clientY;
    const origX = win.x;
    const origY = win.y;
    const onMove = (ev: PointerEvent) => {
      const nx = Math.max(0, Math.min(window.innerWidth - 160, origX + (ev.clientX - startX)));
      const ny = Math.max(4, Math.min(window.innerHeight - 60, origY + (ev.clientY - startY)));
      setWindows((prev) =>
        prev.map((w) => (w.windowId === windowId ? { ...w, x: nx, y: ny } : w)),
      );
    };
    const onUp = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
  };

  const startResize = (windowId: number, e: React.PointerEvent) => {
    const win = windows.find((w) => w.windowId === windowId);
    if (!win || win.maximized || win.inPageFullscreen) return;
    e.preventDefault();
    e.stopPropagation();
    focusWindow(windowId);
    const startX = e.clientX;
    const startY = e.clientY;
    const origW = win.w;
    const origH = win.h;
    const onMove = (ev: PointerEvent) => {
      const nw = Math.max(360, Math.min(window.innerWidth - win.x - 8, origW + (ev.clientX - startX)));
      const nh = Math.max(220, Math.min(window.innerHeight - win.y - 8, origH + (ev.clientY - startY)));
      setWindows((prev) =>
        prev.map((w) => (w.windowId === windowId ? { ...w, w: nw, h: nh } : w)),
      );
    };
    const onUp = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.setTimeout(() => syncTerminalSize(windowId), 30);
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
  };

  const toggleMaximize = (windowId: number) => {
    setWindows((prev) =>
      prev.map((w) =>
        w.windowId === windowId
          ? { ...w, maximized: !w.maximized, inPageFullscreen: false, minimized: false }
          : w,
      ),
    );
    window.setTimeout(() => syncTerminalSize(windowId), 40);
  };

  const toggleInPageFullscreen = (windowId: number) => {
    setWindows((prev) =>
      prev.map((w) =>
        w.windowId === windowId
          ? { ...w, inPageFullscreen: !w.inPageFullscreen, maximized: false, minimized: false }
          : w,
      ),
    );
    window.setTimeout(() => syncTerminalSize(windowId), 40);
  };

  const minimizeWindow = (windowId: number) => {
    setWindows((prev) =>
      prev.map((w) => (w.windowId === windowId ? { ...w, minimized: true } : w)),
    );
  };

  const runSnippet = (cmd: string, targetWindowId?: number) => {
    const active =
      (targetWindowId !== undefined ? windows.find((w) => w.windowId === targetWindowId) : undefined) ||
      windows.find((w) => w.windowId === focusedId && !w.minimized) ||
      windows.find((w) => !w.minimized) ||
      windows[0];
    if (!active) return;
    if (active.minimized) focusWindow(active.windowId);
    hostsRef.current
      .get(active.hostKey)
      ?.aux.sendTerminalData(active.remoteTid, encoder.encode(`${cmd}\r`));
    termsRef.current.get(active.windowId)?.term.focus();
  };

  const addSnippet = () => {
    const command = newCmd.trim();
    if (!command) return;
    const label = newLabel.trim() || command.slice(0, 18);
    const next = [...snippets, { id: String(Date.now()), label, command }];
    setSnippets(next);
    saveSnippets(next);
    setNewLabel('');
    setNewCmd('');
  };

  const deleteSnippet = (sid: string) => {
    const next = snippets.filter((s) => s.id !== sid);
    setSnippets(next);
    saveSnippets(next);
  };

  if (windows.length === 0) return null;

  const minimizedWindows = windows.filter((w) => w.minimized);

  return (
    <>
      {windows.map((win) => {
        const isFs = win.inPageFullscreen;
        const isMax = win.maximized;
        const hState = hostStatuses[win.hostKey];
        const connStatus = hState?.status || 'connecting';
        const connError = hState?.error;
        const style: React.CSSProperties = isFs
          ? {
              position: 'fixed',
              inset: 0,
              zIndex: win.z + 400,
              borderRadius: 0,
            }
          : isMax
            ? {
                position: 'fixed',
                top: 64,
                left: 16,
                right: 16,
                bottom: 52,
                zIndex: win.z + 200,
                borderRadius: 14,
              }
            : {
                position: 'fixed',
                left: win.x,
                top: win.y,
                width: win.w,
                height: win.h,
                zIndex: win.z + 200,
                borderRadius: 14,
              };

        return (
          <div
            key={win.windowId}
            className="remote-terminal-frame"
            onPointerDown={() => focusWindow(win.windowId)}
            style={{
              ...style,
              display: win.minimized ? 'none' : 'flex',
              flexDirection: 'column',
              background: '#11131a',
              border:
                focusedId === win.windowId
                  ? '1px solid var(--md-primary)'
                  : '1px solid var(--md-card-outline)',
              boxShadow: 'var(--md-elev-2)',
              overflow: 'hidden',
              color: 'var(--md-text)',
            }}
          >
            {/* Title bar (adapts to light/dark theme; terminal canvas below stays dark) */}
            <div
              onPointerDown={(e) => startDrag(win.windowId, e)}
              onDoubleClick={() => toggleMaximize(win.windowId)}
              style={{
                height: 36,
                padding: '0 10px',
                display: 'flex',
                alignItems: 'center',
                gap: 8,
                background: 'var(--md-surface-container)',
                borderBottom: '1px solid var(--md-line)',
                cursor: isFs || isMax ? 'default' : 'grab',
                userSelect: 'none',
                flexShrink: 0,
              }}
            >
              <TerminalSquare size={14} color="var(--md-primary)" />
              <span style={{ fontSize: 12.5, fontWeight: 600 }}>{win.title}</span>
              <span style={{ fontSize: 11, color: 'var(--md-text-3)' }}>
                {connStatus === 'connecting'
                  ? `${t.connecting}...`
                  : connStatus === 'error'
                    ? connError || t.peerDisconnected
                    : win.status === 'opening'
                      ? t.termStartingPty
                      : win.statusDetail || win.peerLabel}
              </span>
              <div style={{ flex: 1 }} />
              <button
                type="button"
                title={t.termNewWindow}
                onClick={(e) => {
                  e.stopPropagation();
                  const host = hostsRef.current.get(win.hostKey);
                  if (host) {
                    spawnWindowForHost({
                      target: host.target,
                      password: host.password,
                      osLogin: host.osLogin,
                      titlePrefix: host.titlePrefix,
                    });
                  }
                }}
                style={titleBtnStyle}
              >
                <Plus size={13} />
              </button>
              <button
                type="button"
                title={t.termSnippets}
                onClick={(e) => {
                  e.stopPropagation();
                  setShowSnippets((v) => !v);
                }}
                style={{
                  ...titleBtnStyle,
                  background: showSnippets ? 'var(--md-selected)' : 'transparent',
                  color: showSnippets ? 'var(--md-on-selected)' : 'var(--md-text-2)',
                }}
              >
                <Bookmark size={13} />
              </button>
              <button
                type="button"
                title={t.termMinimize}
                onClick={(e) => {
                  e.stopPropagation();
                  minimizeWindow(win.windowId);
                }}
                style={titleBtnStyle}
              >
                <Minus size={13} />
              </button>
              <button
                type="button"
                title={isMax ? t.termRestore : t.termMaximize}
                onClick={(e) => {
                  e.stopPropagation();
                  toggleMaximize(win.windowId);
                }}
                style={titleBtnStyle}
              >
                {isMax ? <Minimize2 size={13} /> : <Maximize2 size={13} />}
              </button>
              <button
                type="button"
                title={isFs ? t.termExitInPageFs : t.termInPageFs}
                onClick={(e) => {
                  e.stopPropagation();
                  toggleInPageFullscreen(win.windowId);
                }}
                style={titleBtnStyle}
              >
                <Expand size={13} />
              </button>
              <button
                type="button"
                title={t.termClose}
                onClick={(e) => {
                  e.stopPropagation();
                  closeWindow(win.windowId);
                }}
                style={{ ...titleBtnStyle, color: 'var(--md-red)' }}
              >
                <X size={14} />
              </button>
            </div>

            {/* Optional browser-local quick command bar */}
            {showSnippets && (
              <div
                style={{
                  padding: '6px 10px',
                  background: 'var(--md-surface)',
                  borderBottom: '1px solid var(--md-line)',
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 6,
                  flexShrink: 0,
                }}
              >
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                  {snippets.map((s) => (
                    <div
                      key={s.id}
                      style={{
                        display: 'inline-flex',
                        alignItems: 'center',
                        background: 'var(--md-accent-container)',
                        color: 'var(--md-on-accent-container)',
                        borderRadius: 8,
                        padding: '2px 6px',
                        gap: 4,
                        fontSize: 11.5,
                      }}
                    >
                      <button
                        type="button"
                        onClick={() => runSnippet(s.command, win.windowId)}
                        title={s.command}
                        style={{
                          background: 'none',
                          border: 'none',
                          color: 'inherit',
                          cursor: 'pointer',
                          padding: '1px 2px',
                          display: 'inline-flex',
                          alignItems: 'center',
                          gap: 4,
                          fontSize: 11.5,
                        }}
                      >
                        <Send size={10} />
                        <span>{s.label}</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => deleteSnippet(s.id)}
                        title={t.fileDelete}
                        style={{
                          background: 'none',
                          border: 'none',
                          color: 'var(--md-text-3)',
                          cursor: 'pointer',
                          padding: 0,
                          display: 'inline-flex',
                        }}
                      >
                        <Trash2 size={10} />
                      </button>
                    </div>
                  ))}
                </div>
                <div style={{ display: 'flex', gap: 6 }}>
                  <input
                    type="text"
                    placeholder={t.termSnippetName}
                    value={newLabel}
                    onChange={(e) => setNewLabel(e.target.value)}
                    style={snippetInputStyle}
                  />
                  <input
                    type="text"
                    placeholder={t.termSnippetCmdPlaceholder}
                    value={newCmd}
                    onChange={(e) => setNewCmd(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') addSnippet();
                    }}
                    style={{ ...snippetInputStyle, flex: 1 }}
                  />
                  <button
                    type="button"
                    onClick={addSnippet}
                    className="btn-primary"
                    style={{
                      height: 26,
                      padding: '0 10px',
                      borderRadius: 7,
                      fontSize: 11.5,
                    }}
                  >
                    {t.termAdd}
                  </button>
                </div>
              </div>
            )}

            {/* xterm canvas mount (always dark interior) */}
            <div
              ref={(el) => {
                if (el) containersRef.current.set(win.windowId, el);
              }}
              style={{
                flex: 1,
                padding: '6px 8px',
                overflow: 'hidden',
                minHeight: 0,
                background: '#11131a',
              }}
            />

            {/* Bottom-right resize grip */}
            {!isFs && !isMax && (
              <div
                onPointerDown={(e) => startResize(win.windowId, e)}
                style={{
                  position: 'absolute',
                  right: 0,
                  bottom: 0,
                  width: 16,
                  height: 16,
                  cursor: 'nwse-resize',
                  background:
                    'linear-gradient(135deg, transparent 50%, rgba(138, 180, 248, 0.45) 50%)',
                }}
              />
            )}
          </div>
        );
      })}

      {/* Minimized terminal dock pills */}
      {minimizedWindows.length > 0 && (
        <div
          style={{
            position: 'fixed',
            left: 16,
            bottom: 14,
            zIndex: 620,
            display: 'flex',
            gap: 8,
            flexWrap: 'wrap',
          }}
        >
          {minimizedWindows.map((w) => (
            <button
              key={w.windowId}
              type="button"
              onClick={() => focusWindow(w.windowId)}
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: 6,
                padding: '6px 12px',
                borderRadius: 999,
                border: '1px solid var(--md-primary)',
                background: 'var(--md-surface)',
                color: 'var(--md-text)',
                fontSize: 12,
                cursor: 'pointer',
                boxShadow: 'var(--md-elev-2)',
              }}
            >
              <TerminalSquare size={13} color="var(--md-primary)" />
              <span>{w.title}</span>
            </button>
          ))}
        </div>
      )}
    </>
  );
};

const titleBtnStyle: React.CSSProperties = {
  width: 24,
  height: 24,
  borderRadius: 6,
  border: 'none',
  background: 'transparent',
  color: 'var(--md-text-2)',
  display: 'inline-flex',
  alignItems: 'center',
  justifyContent: 'center',
  cursor: 'pointer',
};

const snippetInputStyle: React.CSSProperties = {
  height: 26,
  width: 96,
  padding: '0 8px',
  borderRadius: 7,
  border: '1px solid var(--md-card-outline)',
  background: 'var(--md-field)',
  color: 'var(--md-text)',
  fontSize: 11.5,
  outline: 'none',
};
