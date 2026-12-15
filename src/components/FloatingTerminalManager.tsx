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
  { id: 'sys', label: '系统信息', command: 'uname -a || ver' },
  { id: 'ip', label: '网络地址', command: 'ip a || ipconfig' },
  { id: 'ps', label: '进程监控', command: 'top || tasklist' },
  { id: 'disk', label: '磁盘空间', command: 'df -h || wmic logicaldisk get caption,freespace,size' },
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

export interface TerminalWindowState {
  id: number;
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

interface FloatingTerminalManagerProps {
  t: Record<I18nKey, string>;
  open: boolean;
  spawnNonce: number;
  target: ConnectTarget;
  serverConfig: ServerConfig;
  authToken: string;
  clientDisplayName: string;
  password: string;
  osLogin?: { username: string; password: string };
  titlePrefix?: string;
  onAllClosed: () => void;
}

const encoder = new TextEncoder();

export const FloatingTerminalManager: React.FC<FloatingTerminalManagerProps> = ({
  t,
  open,
  spawnNonce,
  target,
  serverConfig,
  authToken,
  clientDisplayName,
  password,
  osLogin,
  titlePrefix,
  onAllClosed,
}) => {
  const auxRef = useRef<RustDeskAuxSession | null>(null);
  const termsRef = useRef<Map<number, { term: XTerm; fit: FitAddon; openedSent: boolean }>>(new Map());
  const containersRef = useRef<Map<number, HTMLDivElement>>(new Map());
  const nextIdRef = useRef(0);
  const nextZRef = useRef(100);
  const prevSpawnNonceRef = useRef(0);

  const [connStatus, setConnStatus] = useState<'idle' | 'connecting' | 'ready' | 'error'>('idle');
  const [connError, setConnError] = useState<string | null>(null);
  const [windows, setWindows] = useState<TerminalWindowState[]>([]);
  const [focusedId, setFocusedId] = useState<number | null>(null);
  const [showSnippets, setShowSnippets] = useState(false);
  const [snippets, setSnippets] = useState<TerminalSnippet[]>(() => loadSnippets());
  const [newLabel, setNewLabel] = useState('');
  const [newCmd, setNewCmd] = useState('');

  const focusWindow = useCallback((id: number) => {
    const z = ++nextZRef.current;
    setFocusedId(id);
    setWindows((prev) =>
      prev.map((w) => (w.id === id ? { ...w, z, minimized: false } : w)),
    );
    window.setTimeout(() => {
      termsRef.current.get(id)?.term.focus();
    }, 20);
  }, []);

  const syncTerminalSize = useCallback((id: number) => {
    const entry = termsRef.current.get(id);
    if (!entry) return;
    try {
      entry.fit.fit();
      const rows = entry.term.rows || 24;
      const cols = entry.term.cols || 80;
      if (auxRef.current && entry.openedSent) {
        auxRef.current.resizeTerminal(id, rows, cols);
      }
    } catch {
      // ignore fit error on hidden container
    }
  }, []);

  const spawnWindow = useCallback(() => {
    const id = nextIdRef.current++;
    const offset = (id % 6) * 26;
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const w = Math.min(760, Math.max(420, vw - 80));
    const h = Math.min(460, Math.max(280, vh - 160));
    const x = Math.max(16, Math.min(vw - w - 16, 48 + offset));
    const y = Math.max(64, Math.min(vh - h - 52, 76 + offset));
    const z = ++nextZRef.current;
    setWindows((prev) => [
      ...prev,
      {
        id,
        title: `${titlePrefix ? `${titlePrefix} ` : ''}${t.termTitle} #${id + 1}`,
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
    setFocusedId(id);
  }, [titlePrefix]);

  // Connect companion terminal session when opened
  useEffect(() => {
    if (!open) {
      if (auxRef.current) {
        auxRef.current.close();
        auxRef.current = null;
      }
      for (const [, entry] of termsRef.current) {
        entry.term.dispose();
      }
      termsRef.current.clear();
      containersRef.current.clear();
      setWindows([]);
      setConnStatus('idle');
      setConnError(null);
      return;
    }

    if (!auxRef.current) {
      setConnStatus('connecting');
      setConnError(null);
      const aux = new RustDeskAuxSession(
        'terminal',
        target,
        serverConfig,
        authToken,
        clientDisplayName,
        password,
        {
          onAuthenticated: () => {
            setConnStatus('ready');
            // Open any already-mounted windows
            for (const [tid, entry] of termsRef.current) {
              if (!entry.openedSent) {
                entry.openedSent = true;
                try {
                  entry.fit.fit();
                } catch {}
                aux.openTerminal(tid, entry.term.rows || 24, entry.term.cols || 80);
              }
            }
          },
          onError: (err) => {
            setConnStatus('error');
            setConnError(err);
          },
          onClosed: (reason) => {
            setConnStatus('error');
            setConnError(reason);
          },
          onTerminalOpened: (tid, success, message) => {
            setWindows((prev) =>
              prev.map((w) =>
                w.id === tid
                  ? {
                      ...w,
                      status: success ? 'open' : 'error',
                      statusDetail: success ? undefined : message || '打开失败',
                    }
                  : w,
              ),
            );
            if (success) {
              window.setTimeout(() => syncTerminalSize(tid), 60);
            } else {
              termsRef.current.get(tid)?.term.writeln(`\r\n\x1b[31m[打开失败] ${message}\x1b[0m`);
            }
          },
          onTerminalData: (tid, data) => {
            termsRef.current.get(tid)?.term.write(data);
          },
          onTerminalClosed: (tid, exitCode) => {
            setWindows((prev) =>
              prev.map((w) =>
                w.id === tid ? { ...w, status: 'closed', statusDetail: `退出码 ${exitCode}` } : w,
              ),
            );
            termsRef.current
              .get(tid)
              ?.term.writeln(`\r\n\x1b[33m[终端已退出，exitCode=${exitCode}]\x1b[0m`);
          },
          onTerminalError: (tid, message) => {
            setWindows((prev) =>
              prev.map((w) =>
                w.id === tid ? { ...w, status: 'error', statusDetail: message } : w,
              ),
            );
            termsRef.current.get(tid)?.term.writeln(`\r\n\x1b[31m[错误] ${message}\x1b[0m`);
          },
        },
        osLogin,
      );
      auxRef.current = aux;
      void aux.start();
    }
  }, [open, target, serverConfig, authToken, clientDisplayName, password, syncTerminalSize]);

  // Spawn a new terminal window when toolbar requests one
  useEffect(() => {
    if (!open) return;
    if (spawnNonce !== prevSpawnNonceRef.current) {
      prevSpawnNonceRef.current = spawnNonce;
      spawnWindow();
    } else if (windows.length === 0) {
      spawnWindow();
    }
  }, [open, spawnNonce, spawnWindow, windows.length]);

  // Mount xterm instances onto newly rendered containers
  useEffect(() => {
    if (!open) return;
    for (const win of windows) {
      if (termsRef.current.has(win.id)) continue;
      const el = containersRef.current.get(win.id);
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
      const tid = win.id;
      term.onData((data) => {
        auxRef.current?.sendTerminalData(tid, encoder.encode(data));
      });
      const openedSent = connStatus === 'ready';
      termsRef.current.set(tid, { term, fit, openedSent });
      if (openedSent && auxRef.current) {
        auxRef.current.openTerminal(tid, term.rows || 24, term.cols || 80);
      }
      term.focus();
    }
  }, [open, windows, connStatus]);

  // Re-fit terminals on browser resize
  useEffect(() => {
    if (!open) return;
    const onResize = () => {
      for (const w of windows) {
        if (!w.minimized) syncTerminalSize(w.id);
      }
    };
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, [open, windows, syncTerminalSize]);

  const closeWindow = useCallback(
    (id: number) => {
      auxRef.current?.closeTerminal(id);
      const entry = termsRef.current.get(id);
      if (entry) {
        entry.term.dispose();
        termsRef.current.delete(id);
      }
      containersRef.current.delete(id);
      setWindows((prev) => {
        const next = prev.filter((w) => w.id !== id);
        if (next.length === 0) {
          window.setTimeout(onAllClosed, 0);
        }
        return next;
      });
    },
    [onAllClosed],
  );

  const startDrag = (id: number, e: React.PointerEvent) => {
    const win = windows.find((w) => w.id === id);
    if (!win || win.maximized || win.inPageFullscreen) return;
    e.preventDefault();
    focusWindow(id);
    const startX = e.clientX;
    const startY = e.clientY;
    const origX = win.x;
    const origY = win.y;
    const onMove = (ev: PointerEvent) => {
      const nx = Math.max(0, Math.min(window.innerWidth - 160, origX + (ev.clientX - startX)));
      const ny = Math.max(4, Math.min(window.innerHeight - 60, origY + (ev.clientY - startY)));
      setWindows((prev) => prev.map((w) => (w.id === id ? { ...w, x: nx, y: ny } : w)));
    };
    const onUp = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
  };

  const startResize = (id: number, e: React.PointerEvent) => {
    const win = windows.find((w) => w.id === id);
    if (!win || win.maximized || win.inPageFullscreen) return;
    e.preventDefault();
    e.stopPropagation();
    focusWindow(id);
    const startX = e.clientX;
    const startY = e.clientY;
    const origW = win.w;
    const origH = win.h;
    const onMove = (ev: PointerEvent) => {
      const nw = Math.max(360, Math.min(window.innerWidth - win.x - 8, origW + (ev.clientX - startX)));
      const nh = Math.max(220, Math.min(window.innerHeight - win.y - 8, origH + (ev.clientY - startY)));
      setWindows((prev) => prev.map((w) => (w.id === id ? { ...w, w: nw, h: nh } : w)));
    };
    const onUp = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.setTimeout(() => syncTerminalSize(id), 30);
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
  };

  const toggleMaximize = (id: number) => {
    setWindows((prev) =>
      prev.map((w) =>
        w.id === id ? { ...w, maximized: !w.maximized, inPageFullscreen: false, minimized: false } : w,
      ),
    );
    window.setTimeout(() => syncTerminalSize(id), 40);
  };

  const toggleInPageFullscreen = (id: number) => {
    setWindows((prev) =>
      prev.map((w) =>
        w.id === id ? { ...w, inPageFullscreen: !w.inPageFullscreen, maximized: false, minimized: false } : w,
      ),
    );
    window.setTimeout(() => syncTerminalSize(id), 40);
  };

  const minimizeWindow = (id: number) => {
    setWindows((prev) => prev.map((w) => (w.id === id ? { ...w, minimized: true } : w)));
  };

  const runSnippet = (cmd: string) => {
    const active =
      windows.find((w) => w.id === focusedId && !w.minimized) ||
      windows.find((w) => !w.minimized) ||
      windows[0];
    if (!active) return;
    if (active.minimized) focusWindow(active.id);
    auxRef.current?.sendTerminalData(active.id, encoder.encode(`${cmd}\r`));
    termsRef.current.get(active.id)?.term.focus();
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

  if (!open) return null;

  const minimizedWindows = windows.filter((w) => w.minimized);

  return (
    <>
      {windows.map((win) => {
        const isFs = win.inPageFullscreen;
        const isMax = win.maximized;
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
            key={win.id}
            className="remote-terminal-frame"
            onPointerDown={() => focusWindow(win.id)}
            style={{
              ...style,
              display: win.minimized ? 'none' : 'flex',
              flexDirection: 'column',
              background: '#11131a',
              border:
                focusedId === win.id
                  ? '1px solid var(--md-primary)'
                  : '1px solid var(--md-card-outline)',
              boxShadow: 'var(--md-elev-2)',
              overflow: 'hidden',
              color: 'var(--md-text)',
            }}
          >
            {/* Title bar (adapts to light/dark theme; terminal canvas below stays dark) */}
            <div
              onPointerDown={(e) => startDrag(win.id, e)}
              onDoubleClick={() => toggleMaximize(win.id)}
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
                      : win.statusDetail || `${target.alias || target.id}`}
              </span>
              <div style={{ flex: 1 }} />
              <button
                type="button"
                title={t.termNewWindow}
                onClick={(e) => {
                  e.stopPropagation();
                  spawnWindow();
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
                  minimizeWindow(win.id);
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
                  toggleMaximize(win.id);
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
                  toggleInPageFullscreen(win.id);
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
                  closeWindow(win.id);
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
                        onClick={() => runSnippet(s.command)}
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
                        title="删除"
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
                if (el) containersRef.current.set(win.id, el);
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
                onPointerDown={(e) => startResize(win.id, e)}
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
              key={w.id}
              type="button"
              onClick={() => focusWindow(w.id)}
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
