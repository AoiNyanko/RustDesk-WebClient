import React, { useState } from 'react';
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
import { HistoryView } from './HistoryView';
import { PeerGridView } from './PeerGridView';

interface ConnectHeroProps {
  t: Record<I18nKey, string>;
  serverConfig: ServerConfig;
  recentHistory: HistoryEntry[];
  recentHistoryLimit: number;
  onlineStates: Record<string, boolean>;
  workspaceLayout: WorkspaceLayout;
  transport: TransportPreference;
  user: UserProfile | null;
  onlinePeers: PeerItem[];
  abPeers: PeerItem[];
  abTags: string[];
  loadingPeers: boolean;
  onRefreshPeers: () => void;
  onOpenLogin: () => void;
  onTransportChange: (t: TransportPreference) => void;
  onRecentLimitChange: (next: number) => void;
  onConnect: (id: string, alias?: string) => void;
  onOpenFileTransfer: (entry: HistoryEntry) => void;
  onOpenTerminal: (entry: HistoryEntry, admin: boolean) => void;
  onRemoveHistory: (id: string) => void;
  onClearHistory: () => void;
  onOpenServerConfig: () => void;
}

export const ConnectHero: React.FC<ConnectHeroProps> = ({
  t,
  serverConfig,
  recentHistory,
  recentHistoryLimit,
  onlineStates,
  workspaceLayout,
  transport,
  user,
  onlinePeers,
  abPeers,
  abTags,
  loadingPeers,
  onRefreshPeers,
  onOpenLogin,
  onTransportChange,
  onRecentLimitChange,
  onConnect,
  onOpenFileTransfer,
  onOpenTerminal,
  onRemoveHistory,
  onClearHistory,
  onOpenServerConfig,
}) => {
  const [peerId, setPeerId] = useState('');
  const [pcSubTab, setPcSubTab] = useState<'recent' | 'online' | 'addressbook'>('recent');

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const cleaned = peerId.replace(/\s+/g, '').trim();
    if (!cleaned) return;
    onConnect(cleaned);
  };

  if (workspaceLayout === 'classic-pc') {
    return (
      <section className="pc-workspace">
        <div className="pc-connect-banner">
          <div className="pc-connect-head">
            <span className="pc-connect-title">控制远程桌面</span>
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

        <div className="pc-subtabs">
          <button
            type="button"
            className={`pc-subtab ${pcSubTab === 'recent' ? 'is-active' : ''}`}
            onClick={() => setPcSubTab('recent')}
          >
            最近会话 ({recentHistory.length})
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

        {pcSubTab === 'recent' && (
          <HistoryView
            t={t}
            entries={recentHistory}
            limit={recentHistoryLimit === 0 ? -1 : recentHistoryLimit}
            onlineStates={onlineStates}
            compact={true}
            onLimitChange={onRecentLimitChange}
            onConnect={onConnect}
            onOpenFileTransfer={onOpenFileTransfer}
            onOpenTerminal={onOpenTerminal}
            onRemove={onRemoveHistory}
            onClearAll={onClearHistory}
          />
        )}

        {pcSubTab === 'online' && (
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

        {pcSubTab === 'addressbook' && (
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
      </section>

      {recentHistoryLimit !== 0 && (
        <div style={{ maxWidth: 1120, width: '100%', margin: '0 auto' }}>
          <HistoryView
            t={t}
            entries={recentHistory}
            limit={recentHistoryLimit}
            onlineStates={onlineStates}
            onLimitChange={onRecentLimitChange}
            onConnect={onConnect}
            onOpenFileTransfer={onOpenFileTransfer}
            onOpenTerminal={onOpenTerminal}
            onRemove={onRemoveHistory}
            onClearAll={onClearHistory}
          />
        </div>
      )}
    </div>
  );
};
