import React, { useEffect, useState } from 'react';
import { ArrowRight, Globe, Radio, Server, Zap } from 'lucide-react';
import type {
  HistoryEntry,
  PeerItem,
  ServerConfig,
  TransportPreference,
  UserProfile,
  WorkspaceLayout,
} from '@/types';
import type { I18nKey } from '@/i18n';
import { getHistoryComment, HistoryView } from './HistoryView';
import { PeerGridView } from './PeerGridView';

interface ConnectHeroProps {
  t: Record<I18nKey, string>;
  serverConfig: ServerConfig;
  recentHistory: HistoryEntry[];
  recentPillLimit: number;
  onlineStates: Record<string, boolean>;
  workspaceLayout: WorkspaceLayout;
  initialPcSubTab?: 'recent' | 'online' | 'addressbook';
  transport: TransportPreference;
  user: UserProfile | null;
  onlinePeers: PeerItem[];
  abPeers: PeerItem[];
  abTags: string[];
  loadingPeers: boolean;
  onRefreshPeers: () => void;
  onOpenLogin: () => void;
  onTransportChange: (t: TransportPreference) => void;
  onConnect: (id: string, alias?: string) => void;
  onOpenFileTransfer: (entry: HistoryEntry) => void;
  onOpenTerminal: (entry: HistoryEntry, admin: boolean) => void;
  onUpdateHistoryComment: (id: string, comment: string) => void;
  onRemoveHistory: (id: string) => void;
  onClearHistory: () => void;
  onOpenServerConfig: () => void;
}

export const ConnectHero: React.FC<ConnectHeroProps> = ({
  t,
  serverConfig,
  recentHistory,
  recentPillLimit,
  onlineStates,
  workspaceLayout,
  initialPcSubTab = 'recent',
  transport,
  user,
  onlinePeers,
  abPeers,
  abTags,
  loadingPeers,
  onRefreshPeers,
  onOpenLogin,
  onTransportChange,
  onConnect,
  onOpenFileTransfer,
  onOpenTerminal,
  onUpdateHistoryComment,
  onRemoveHistory,
  onClearHistory,
  onOpenServerConfig,
}) => {
  const [peerId, setPeerId] = useState('');
  const [pcSubTab, setPcSubTab] = useState<'recent' | 'online' | 'addressbook'>(initialPcSubTab);

  useEffect(() => {
    setPcSubTab(initialPcSubTab);
  }, [initialPcSubTab]);

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const cleaned = peerId.replace(/\s+/g, '').trim();
    if (!cleaned) return;
    onConnect(cleaned);
  };

  if (workspaceLayout === 'classic-pc' || workspaceLayout === 'classic-pc-full') {
    const isFullPc = workspaceLayout === 'classic-pc-full';
    return (
      <section className="pc-workspace">
        <div className="pc-connect-banner">
          <div className="pc-connect-head">
            <span className="pc-connect-title">{t.controlRemoteDesktop}</span>
            <div className="pc-connect-meta">
              <button
                type="button"
                className={`gem-chip ${transport === 'auto' ? 'is-active' : ''}`}
                style={{ height: 28, padding: '0 10px', fontSize: 12 }}
                onClick={() => onTransportChange('auto')}
              >
                <Zap size={12} />
                <span>{t.transportAuto}</span>
              </button>
              <button
                type="button"
                className={`gem-chip ${transport === 'webrtc' ? 'is-active' : ''}`}
                style={{ height: 28, padding: '0 10px', fontSize: 12 }}
                onClick={() => onTransportChange('webrtc')}
              >
                <Radio size={12} />
                <span>{t.transportWebRtc}</span>
              </button>
              <button
                type="button"
                className={`gem-chip ${transport === 'ws' ? 'is-active' : ''}`}
                style={{ height: 28, padding: '0 10px', fontSize: 12 }}
                onClick={() => onTransportChange('ws')}
              >
                <Globe size={12} />
                <span>{t.transportWss}</span>
              </button>
              <button
                type="button"
                className="gem-chip"
                style={{ height: 28, padding: '0 10px', fontSize: 12 }}
                onClick={onOpenServerConfig}
              >
                <Server size={12} />
                <span>{serverConfig.idServer || t.serverSettings}</span>
              </button>
            </div>
          </div>

          <form className="pc-id-form" onSubmit={handleSubmit}>
            <input
              type="text"
              value={peerId}
              onChange={(e) => setPeerId(e.target.value)}
              placeholder={t.inputPeerPlaceholder}
              autoFocus
            />
            <button type="submit" className="btn-primary" disabled={!peerId.trim()}>
              <span>{t.connect}</span>
              <ArrowRight size={15} />
            </button>
          </form>
        </div>

        {isFullPc && (
          <div className="pc-subtabs">
            <button
              type="button"
              className={`pc-subtab ${pcSubTab === 'recent' ? 'is-active' : ''}`}
              onClick={() => setPcSubTab('recent')}
            >
              {`${t.recentSessions} (${recentHistory.length})`}
            </button>
            <button
              type="button"
              className={`pc-subtab ${pcSubTab === 'online' ? 'is-active' : ''}`}
              onClick={() => setPcSubTab('online')}
            >
              {t.navOnline}
              {user ? ` (${onlinePeers.filter((p) => p.online).length})` : ''}
            </button>
            <button
              type="button"
              className={`pc-subtab ${pcSubTab === 'addressbook' ? 'is-active' : ''}`}
              onClick={() => setPcSubTab('addressbook')}
            >
              {t.navAddressBook}
              {user ? ` (${abPeers.length})` : ''}
            </button>
          </div>
        )}

        {(!isFullPc || pcSubTab === 'recent') && (
          <HistoryView
            t={t}
            entries={recentHistory}
            onlineStates={onlineStates}
            onConnect={onConnect}
            onOpenFileTransfer={onOpenFileTransfer}
            onOpenTerminal={onOpenTerminal}
            onUpdateComment={onUpdateHistoryComment}
            onRemove={onRemoveHistory}
            onClearAll={onClearHistory}
          />
        )}

        {isFullPc && pcSubTab === 'online' && (
          <PeerGridView
            t={t}
            mode="online"
            user={user}
            peers={onlinePeers}
            loading={loadingPeers}
            onRefresh={onRefreshPeers}
            onConnect={onConnect}
            onOpenLogin={onOpenLogin}
          />
        )}

        {isFullPc && pcSubTab === 'addressbook' && (
          <PeerGridView
            t={t}
            mode="addressbook"
            user={user}
            peers={abPeers}
            tags={abTags}
            loading={loadingPeers}
            onRefresh={onRefreshPeers}
            onConnect={onConnect}
            onOpenLogin={onOpenLogin}
          />
        )}
      </section>
    );
  }

  const quickPills = recentPillLimit > 0 ? recentHistory.slice(0, recentPillLimit) : [];

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 28 }}>
      <section className="connect-hero" style={{ marginBottom: 0 }}>
        <div className="hero-greeting">
          <h1>RustDesk Web</h1>
        </div>

        <form className="connect-pill-form" onSubmit={handleSubmit}>
          <input
            type="text"
            value={peerId}
            onChange={(e) => setPeerId(e.target.value)}
            placeholder={t.inputPeerPlaceholder}
            autoFocus
          />
          <button type="submit" className="btn-primary" disabled={!peerId.trim()}>
            <span>{t.connect}</span>
            <ArrowRight size={16} />
          </button>
        </form>

        <div className="transport-chips">
          <button
            type="button"
            className={`gem-chip ${transport === 'auto' ? 'is-active' : ''}`}
            onClick={() => onTransportChange('auto')}
          >
            <Zap size={14} />
            <span>{t.transportAuto}</span>
          </button>
          <button
            type="button"
            className={`gem-chip ${transport === 'webrtc' ? 'is-active' : ''}`}
            onClick={() => onTransportChange('webrtc')}
          >
            <Radio size={14} />
            <span>{t.transportWebRtc}</span>
          </button>
          <button
            type="button"
            className={`gem-chip ${transport === 'ws' ? 'is-active' : ''}`}
            onClick={() => onTransportChange('ws')}
          >
            <Globe size={14} />
            <span>{t.transportWss}</span>
          </button>
          <button type="button" className="gem-chip" onClick={onOpenServerConfig}>
            <Server size={14} />
            <span>{serverConfig.idServer || t.serverSettings}</span>
          </button>
        </div>

        {quickPills.length > 0 && (
          <div className="hero-quick-pills">
            {quickPills.map((item) => {
              const comment = getHistoryComment(item);
              const pillLabel = comment || item.hostname || item.id;
              const online = item.id in onlineStates ? onlineStates[item.id] : undefined;
              const tooltipParts = [
                comment,
                item.username && item.hostname
                  ? `${item.username}@${item.hostname}`
                  : item.hostname,
                item.id,
              ].filter(Boolean);
              return (
                <button
                  key={item.id}
                  type="button"
                  className="gem-chip"
                  style={{ height: 30, padding: '0 12px', fontSize: 12.5, maxWidth: 200 }}
                  title={tooltipParts.join(' · ')}
                  onClick={() => onConnect(item.id, comment || item.hostname)}
                >
                  {typeof online === 'boolean' && (
                    <span
                      style={{
                        width: 7,
                        height: 7,
                        borderRadius: '50%',
                        background: online ? '#22c55e' : '#94a3b8',
                        flexShrink: 0,
                      }}
                    />
                  )}
                  <span
                    style={{
                      overflow: 'hidden',
                      textOverflow: 'ellipsis',
                      whiteSpace: 'nowrap',
                    }}
                  >
                    {pillLabel}
                  </span>
                </button>
              );
            })}
          </div>
        )}
      </section>

      <div style={{ maxWidth: 1120, width: '100%', margin: '0 auto' }}>
        <HistoryView
          t={t}
          entries={recentHistory}
          onlineStates={onlineStates}
          onConnect={onConnect}
          onOpenFileTransfer={onOpenFileTransfer}
          onOpenTerminal={onOpenTerminal}
          onUpdateComment={onUpdateHistoryComment}
          onRemove={onRemoveHistory}
          onClearAll={onClearHistory}
        />
      </div>
    </div>
  );
};
