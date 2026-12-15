import React, { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  Clock,
  CloudOff,
  FolderOpen,
  Monitor,
  MoreVertical,
  Pencil,
  Shield,
  TerminalSquare,
  Trash2,
} from 'lucide-react';
import type { HistoryEntry } from '@/types';
import type { I18nKey } from '@/i18n';

export interface HistoryCardsProps {
  t: Record<I18nKey, string>;
  entries: HistoryEntry[];
  onlineStates?: Record<string, boolean>;
  onConnect: (id: string, alias?: string) => void;
  onOpenFileTransfer: (entry: HistoryEntry) => void;
  onOpenTerminal: (entry: HistoryEntry, admin: boolean) => void;
  onUpdateComment: (id: string, comment: string) => void;
  onRemove: (id: string) => void;
  onClearAll: () => void;
}

export function getHistoryComment(item: HistoryEntry): string {
  const explicit = (item.comment || '').trim();
  if (explicit) return explicit;
  const alias = (item.alias || '').trim();
  if (alias && alias !== item.id && alias !== (item.hostname || '').trim()) {
    return alias;
  }
  return '';
}

function formatTime(ts: number): string {
  try {
    return new Date(ts).toLocaleString(undefined, {
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
    });
  } catch {
    return '-';
  }
}

function formatPrimaryTitle(item: HistoryEntry): string {
  const user = (item.username || '').trim();
  const host = (item.hostname || '').trim();
  if (user && host) return `${user}@${host}`;
  if (host) return host;
  if (user) return user;
  const comment = getHistoryComment(item);
  if (comment) return comment;
  return item.id;
}

export function OsPlatformBadge({
  platform,
  online,
  onlineText = 'Online',
  offlineText = 'Offline',
}: {
  platform?: string;
  online?: boolean;
  onlineText?: string;
  offlineText?: string;
}) {
  const p = (platform || '').toLowerCase();
  let bg = 'rgba(148, 163, 184, 0.16)';
  let fg = '#94a3b8';
  let title = platform || 'Unknown OS';
  let icon: React.ReactNode = <Monitor size={18} />;

  if (p.includes('win')) {
    bg = 'rgba(56, 189, 248, 0.16)';
    fg = '#0284c7';
    title = platform || 'Windows';
    icon = (
      <svg width="17" height="17" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
        <path d="M3 5.55 10.35 4.5v7.05H3V5.55zm8.25-1.18L21 3v8.55h-9.75V4.37zM3 12.45h7.35v7.05L3 18.45v-6zm8.25 0H21V21l-9.75-1.37v-7.18z" />
      </svg>
    );
  } else if (p.includes('mac') || p.includes('darwin') || p.includes('ios')) {
    bg = 'rgba(148, 163, 184, 0.18)';
    fg = 'var(--md-text)';
    title = platform || 'macOS';
    icon = (
      <svg width="17" height="17" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
        <path d="M18.71 19.5c-.83 1.24-1.71 2.45-3.05 2.47-1.34.03-1.77-.79-3.29-.79-1.53 0-2 .77-3.27.82-1.31.05-2.3-1.32-3.14-2.53C4.25 17 2.94 12.45 4.7 9.39c.87-1.52 2.43-2.48 4.12-2.51 1.28-.02 2.5.87 3.29.87.78 0 2.26-1.07 3.81-.91.65.03 2.47.26 3.64 1.98-.09.06-2.17 1.28-2.15 3.81.03 3.02 2.65 4.03 2.68 4.04-.03.07-.42 1.44-1.38 2.83M13 3.5c.73-.83 1.94-1.46 2.94-1.5.13 1.17-.34 2.35-1.04 3.19-.69.85-1.83 1.51-2.95 1.42-.15-1.15.41-2.35 1.05-3.11z" />
      </svg>
    );
  } else if (p.includes('android')) {
    bg = 'rgba(74, 222, 128, 0.16)';
    fg = '#16a34a';
    title = platform || 'Android';
    icon = (
      <svg width="17" height="17" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
        <path d="M17.6 9.48l1.84-3.18c.16-.31.04-.69-.26-.85-.29-.15-.65-.06-.83.22l-1.88 3.24a11.43 11.43 0 0 0-8.94 0L5.65 5.67c-.19-.28-.54-.37-.83-.22-.3.16-.42.54-.26.85l1.84 3.18C4.08 10.97 2.5 13.45 2.5 16.3h19c0-2.85-1.58-5.33-3.9-6.82zM8.5 14a1 1 0 1 1 0-2 1 1 0 0 1 0 2zm7 0a1 1 0 1 1 0-2 1 1 0 0 1 0 2z" />
      </svg>
    );
  } else if (
    p.includes('linux') ||
    p.includes('ubuntu') ||
    p.includes('debian') ||
    p.includes('arch')
  ) {
    bg = 'rgba(251, 191, 36, 0.18)';
    fg = '#d97706';
    title = platform || 'Linux';
    icon = (
      <svg width="17" height="17" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
        <path d="M12 2c-2.2 0-3.8 1.9-3.8 4.6 0 1.4.4 2.7.9 3.6-1.9 1.6-3.1 4-3.1 6.3 0 1.7.7 3 1.9 3.6-.3.4-.4.9-.2 1.3.3.5 1 .7 2 .6 1.1-.1 1.7-.5 2.3-.5s1.2.4 2.3.5c1 .1 1.7-.1 2-.6.2-.4.1-.9-.2-1.3 1.2-.6 1.9-1.9 1.9-3.6 0-2.3-1.2-4.7-3.1-6.3.5-.9.9-2.2.9-3.6C15.8 3.9 14.2 2 12 2zm-1.4 4.2a.8.8 0 1 1 0 1.6.8.8 0 0 1 0-1.6zm2.8 0a.8.8 0 1 1 0 1.6.8.8 0 0 1 0-1.6zM12 10.2c-.9 0-1.6-.4-1.6-.9s.7-.6 1.6-.6 1.6.1 1.6.6-.7.9-1.6.9z" />
      </svg>
    );
  }

  return (
    <div
      title={
        online === true
          ? `${title} · ${onlineText}`
          : online === false
            ? `${title} · ${offlineText}`
            : title
      }
      style={{
        position: 'relative',
        width: 38,
        height: 38,
        borderRadius: 10,
        background: bg,
        color: fg,
        display: 'inline-flex',
        alignItems: 'center',
        justifyContent: 'center',
        flexShrink: 0,
      }}
    >
      {icon}
      {typeof online === 'boolean' && (
        <span
          style={{
            position: 'absolute',
            right: -2,
            bottom: -2,
            width: 10,
            height: 10,
            borderRadius: '50%',
            background: online ? '#22c55e' : '#94a3b8',
            border: '2px solid var(--md-surface)',
            boxSizing: 'border-box',
          }}
        />
      )}
    </div>
  );
}

interface PortalMenuState {
  entry: HistoryEntry;
  top: number;
  left: number;
}

export const HistoryView: React.FC<HistoryCardsProps> = ({
  t,
  entries,
  onlineStates = {},
  onConnect,
  onOpenFileTransfer,
  onOpenTerminal,
  onUpdateComment,
  onRemove,
  onClearAll,
}) => {
  const [menuState, setMenuState] = useState<PortalMenuState | null>(null);
  const [editingEntry, setEditingEntry] = useState<HistoryEntry | null>(null);
  const [commentDraft, setCommentDraft] = useState('');

  useEffect(() => {
    if (!menuState) return;
    const close = () => setMenuState(null);
    window.addEventListener('click', close);
    window.addEventListener('scroll', close, true);
    window.addEventListener('resize', close);
    return () => {
      window.removeEventListener('click', close);
      window.removeEventListener('scroll', close, true);
      window.removeEventListener('resize', close);
    };
  }, [menuState]);

  const openMenuAt = (entry: HistoryEntry, button: HTMLElement) => {
    const rect = button.getBoundingClientRect();
    const menuW = 176;
    const menuH = 248;
    const left = Math.max(8, Math.min(window.innerWidth - menuW - 8, rect.right - menuW));
    const openUp = rect.bottom + menuH + 12 > window.innerHeight;
    const top = openUp ? Math.max(8, rect.top - menuH - 4) : rect.bottom + 4;
    setMenuState((prev) => (prev?.entry.id === entry.id ? null : { entry, top, left }));
  };

  return (
    <section className="history-section">
      <div className="page-header" style={{ marginBottom: 12 }}>
        <div className="page-title-group" style={{ flexWrap: 'wrap' }}>
          <h3 style={{ margin: 0, fontSize: 16, fontWeight: 520 }}>{t.recentLocal}</h3>
          <span className="status-pill">
            <CloudOff size={12} />
            {t.historyLocalTag}
          </span>
        </div>

        <div className="page-tools">
          {entries.length > 0 && (
            <button
              type="button"
              className="btn-danger"
              style={{ height: 30, padding: '0 10px', fontSize: 12 }}
              onClick={onClearAll}
            >
              <Trash2 size={13} />
              <span>{t.clearHistory}</span>
            </button>
          )}
        </div>
      </div>

      {entries.length === 0 ? (
        <div className="empty-state" style={{ padding: '28px 16px' }}>
          <Clock size={26} />
          <h3 style={{ fontSize: 15 }}>{t.noHistory}</h3>
          <p style={{ fontSize: 13 }}>{t.noHistoryHint}</p>
        </div>
      ) : (
        <div className="peer-grid">
          {entries.map((item) => {
            const primaryTitle = formatPrimaryTitle(item);
            const comment = getHistoryComment(item);
            const online = item.id in onlineStates ? onlineStates[item.id] : undefined;

            return (
              <div
                key={item.id}
                className="peer-card"
                style={{ cursor: 'pointer' }}
                onDoubleClick={() => onConnect(item.id, comment || item.hostname)}
              >
                <div className="peer-card-top" style={{ alignItems: 'center', gap: 10 }}>
                  <OsPlatformBadge
                    platform={item.platform}
                    online={online}
                    onlineText={t.online}
                    offlineText={t.offlineStillConnectable}
                  />
                  <div className="peer-card-title" style={{ minWidth: 0, flex: 1 }}>
                    <div
                      className="peer-name"
                      title={primaryTitle}
                      style={{
                        overflow: 'hidden',
                        textOverflow: 'ellipsis',
                        whiteSpace: 'nowrap',
                      }}
                    >
                      {primaryTitle}
                    </div>
                    <div
                      className="peer-id"
                      title={comment ? `${comment} · ${item.id}` : item.id}
                      style={{
                        overflow: 'hidden',
                        textOverflow: 'ellipsis',
                        whiteSpace: 'nowrap',
                      }}
                    >
                      {comment ? (
                        <>
                          <span
                            style={{
                              fontFamily: 'var(--md-font-sans)',
                              fontWeight: 500,
                              color: 'var(--md-text-2)',
                            }}
                          >
                            {comment}
                          </span>
                          <span style={{ opacity: 0.6 }}>{' · '}</span>
                          <span>{item.id}</span>
                        </>
                      ) : (
                        item.id
                      )}
                    </div>
                  </div>
                  <button
                    type="button"
                    className="icon-btn"
                    title={t.moreActions}
                    style={{ flexShrink: 0 }}
                    onClick={(e) => {
                      e.stopPropagation();
                      openMenuAt(item, e.currentTarget);
                    }}
                  >
                    <MoreVertical size={16} />
                  </button>
                </div>

                <div className="peer-meta" style={{ alignItems: 'center' }}>
                  <span>{`${t.lastConnected} ${formatTime(item.lastConnectedAt)}`}</span>
                  <span>{`${item.connectCount} ${t.connectCount}`}</span>
                </div>

                <div
                  className="peer-card-actions"
                  style={{ justifyContent: 'space-between', alignItems: 'center' }}
                >
                  <div>
                    {item.lastRoute && (
                      <span
                        className={`status-pill ${
                          item.lastRoute === 'webrtc-p2p'
                            ? 'is-webrtc'
                            : item.lastRoute === 'wss-relay'
                              ? 'is-relay'
                              : ''
                        }`}
                      >
                        {item.lastRoute === 'webrtc-p2p'
                          ? 'WebRTC P2P'
                          : item.lastRoute === 'wss-relay'
                            ? 'WSS Relay'
                            : item.lastRoute}
                      </span>
                    )}
                  </div>
                  <button
                    type="button"
                    className="btn-primary"
                    style={{ height: 30, padding: '0 13px', fontSize: 12.5 }}
                    onClick={() => onConnect(item.id, comment || item.hostname)}
                  >
                    {t.reconnect}
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {menuState &&
        createPortal(
          <div
            className="peer-action-portal-menu"
            onClick={(e) => e.stopPropagation()}
            style={{
              position: 'fixed',
              top: menuState.top,
              left: menuState.left,
              width: 176,
              padding: 6,
              borderRadius: 12,
              background: 'var(--md-surface)',
              color: 'var(--md-text)',
              border: '1px solid var(--md-card-outline)',
              boxShadow: 'var(--md-elev-2)',
              zIndex: 9999,
              display: 'flex',
              flexDirection: 'column',
              gap: 2,
            }}
          >
            <button
              type="button"
              onClick={() => {
                const entry = menuState.entry;
                setMenuState(null);
                onConnect(entry.id, entry.alias || entry.hostname);
              }}
              style={menuItemStyle}
            >
              <Monitor size={14} />
              <span>{t.actionConnect}</span>
            </button>
            <button
              type="button"
              onClick={() => {
                const entry = menuState.entry;
                setMenuState(null);
                onOpenFileTransfer(entry);
              }}
              style={menuItemStyle}
            >
              <FolderOpen size={14} />
              <span>{t.actionFileTransfer}</span>
            </button>
            <button
              type="button"
              onClick={() => {
                const entry = menuState.entry;
                setMenuState(null);
                onOpenTerminal(entry, false);
              }}
              style={menuItemStyle}
            >
              <TerminalSquare size={14} />
              <span>{t.actionTerminal}</span>
            </button>
            <button
              type="button"
              onClick={() => {
                const entry = menuState.entry;
                setMenuState(null);
                onOpenTerminal(entry, true);
              }}
              style={menuItemStyle}
            >
              <Shield size={14} />
              <span>{t.actionTerminalAdmin}</span>
            </button>
            <button
              type="button"
              onClick={() => {
                const entry = menuState.entry;
                setMenuState(null);
                setEditingEntry(entry);
                setCommentDraft(getHistoryComment(entry));
              }}
              style={menuItemStyle}
            >
              <Pencil size={14} />
              <span>{t.actionEditRemark}</span>
            </button>
            <div
              style={{
                height: 1,
                background: 'var(--md-line)',
                margin: '4px 6px',
              }}
            />
            <button
              type="button"
              onClick={() => {
                const entry = menuState.entry;
                setMenuState(null);
                onRemove(entry.id);
              }}
              style={{ ...menuItemStyle, color: 'var(--md-red)' }}
            >
              <Trash2 size={14} />
              <span>{t.actionRemoveRecord}</span>
            </button>
          </div>,
          document.body,
        )}

      {editingEntry && (
        <div className="dialog-backdrop" onClick={() => setEditingEntry(null)}>
          <form
            className="dialog-card"
            onClick={(e) => e.stopPropagation()}
            onSubmit={(e) => {
              e.preventDefault();
              onUpdateComment(editingEntry.id, commentDraft);
              setEditingEntry(null);
            }}
          >
            <h2>{t.editRemarkTitle}</h2>
            <p className="dialog-sub">
              {formatPrimaryTitle(editingEntry)} ({editingEntry.id})
            </p>
            <div className="field-group">
              <label>{t.remarkInputLabel}</label>
              <input
                type="text"
                value={commentDraft}
                onChange={(e) => setCommentDraft(e.target.value)}
                placeholder={t.remarkInputPlaceholder}
                autoFocus
              />
            </div>
            <div className="dialog-actions">
              <button
                type="button"
                className="btn-ghost"
                onClick={() => setEditingEntry(null)}
              >
                {t.cancel}
              </button>
              <button type="submit" className="btn-primary">
                {t.saveRemark}
              </button>
            </div>
          </form>
        </div>
      )}
    </section>
  );
};

const menuItemStyle: React.CSSProperties = {
  display: 'flex',
  alignItems: 'center',
  gap: 8,
  width: '100%',
  padding: '7px 10px',
  border: 'none',
  borderRadius: 8,
  background: 'transparent',
  color: 'inherit',
  fontSize: 13,
  textAlign: 'left',
  cursor: 'pointer',
};
