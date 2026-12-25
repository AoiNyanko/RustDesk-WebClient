import React, { useEffect, useRef, useState } from 'react';
import {
  Check,
  Copy,
  Link2,
  MonitorUp,
  RefreshCw,
  ShieldCheck,
  Square,
  UserCheck,
  UserX,
  Users,
  Volume2,
} from 'lucide-react';
import type { I18nKey } from '@/i18n';
import type { ServerConfig } from '@/types';
import {
  BrowserScreenShareHost,
  generateOneTimePassword,
  isBrowserScreenShareSupported,
  loadOrCreateShareHostIdentity,
  type IncomingViewerRequest,
  type ShareCodecKind,
  type ShareHostMetrics,
  type ShareHostStatus,
  type ShareViewerInfo,
} from '@/protocol/screenShareHost';

interface ScreenShareViewProps {
  t: Record<I18nKey, string>;
  serverConfig: ServerConfig;
  displayName: string;
  visible: boolean;
  onActiveChange?: (active: boolean) => void;
  onOpenServerConfig?: () => void;
}

export const ScreenShareView: React.FC<ScreenShareViewProps> = ({
  t,
  serverConfig,
  displayName,
  visible,
  onActiveChange,
  onOpenServerConfig,
}) => {
  const supported = isBrowserScreenShareSupported();
  const hostRef = useRef<BrowserScreenShareHost | null>(null);
  const previewVideoRef = useRef<HTMLVideoElement | null>(null);

  const [shareId, setShareId] = useState<string>('');
  const [oneTimePassword, setOneTimePassword] = useState<string>(() => generateOneTimePassword(6));
  const [allowManualAccept, setAllowManualAccept] = useState(true);
  const [includeAudio, setIncludeAudio] = useState(false);
  const [codec, setCodec] = useState<ShareCodecKind>('h264');
  const [bitrateKbps, setBitrateKbps] = useState(4000);
  const [fps, setFps] = useState(30);

  const [status, setStatus] = useState<ShareHostStatus>('idle');
  const [errorText, setErrorText] = useState<string | null>(null);
  const [viewers, setViewers] = useState<ShareViewerInfo[]>([]);
  const [incomingReq, setIncomingReq] = useState<IncomingViewerRequest | null>(null);
  const [metrics, setMetrics] = useState<ShareHostMetrics | null>(null);
  const [copiedFlag, setCopiedFlag] = useState<'id' | 'pwd' | 'link' | null>(null);

  const isActive = status === 'registering' || status === 'ready' || status === 'streaming';

  useEffect(() => {
    void loadOrCreateShareHostIdentity()
      .then((id) => setShareId(id.id))
      .catch(() => {});
  }, []);

  useEffect(() => {
    onActiveChange?.(isActive);
  }, [isActive, onActiveChange]);

  useEffect(() => {
    hostRef.current?.updateServerConfig(serverConfig);
  }, [serverConfig]);

  useEffect(() => {
    hostRef.current?.updateOptions({
      oneTimePassword,
      allowManualAccept,
      bitrateKbps,
      fps,
    });
  }, [oneTimePassword, allowManualAccept, bitrateKbps, fps]);

  useEffect(() => {
    return () => {
      hostRef.current?.stop();
      hostRef.current = null;
    };
  }, []);

  const flashCopied = (kind: 'id' | 'pwd' | 'link') => {
    setCopiedFlag(kind);
    window.setTimeout(() => setCopiedFlag((prev) => (prev === kind ? null : prev)), 2000);
  };

  const handleCopy = async (text: string, kind: 'id' | 'pwd' | 'link') => {
    if (!text) return;
    try {
      await navigator.clipboard.writeText(text);
      flashCopied(kind);
    } catch {
      // ignore clipboard permission errors
    }
  };

  const handleStart = async () => {
    setErrorText(null);
    const host = new BrowserScreenShareHost(
      serverConfig,
      {
        codec,
        bitrateKbps,
        fps,
        includeAudio,
        oneTimePassword,
        allowManualAccept,
        displayName,
      },
      {
        onStatus: (next, detail) => {
          setStatus(next);
          if (detail) {
            setErrorText(detail);
          } else if (next === 'streaming') {
            setErrorText(null);
          }
        },
        onViewersChange: setViewers,
        onIncomingRequest: setIncomingReq,
        onMetrics: setMetrics,
        onStreamEnded: () => {
          setMetrics(null);
          if (previewVideoRef.current) previewVideoRef.current.srcObject = null;
          hostRef.current = null;
        },
      },
    );
    hostRef.current = host;
    try {
      const { id, stream } = await host.start();
      setShareId(id);
      if (previewVideoRef.current) {
        previewVideoRef.current.srcObject = stream;
        void previewVideoRef.current.play().catch(() => {});
      }
    } catch (err) {
      host.stop();
      hostRef.current = null;
      setStatus('idle');
      const msg = err instanceof Error ? err.message : String(err);
      if (!msg.toLowerCase().includes('cancel') && !msg.toLowerCase().includes('permission denied')) {
        setErrorText(msg);
      }
    }
  };

  const handleStop = () => {
    hostRef.current?.stop();
    hostRef.current = null;
    setMetrics(null);
    setIncomingReq(null);
    setViewers([]);
    setStatus('idle');
    if (previewVideoRef.current) {
      previewVideoRef.current.srcObject = null;
    }
  };

  const statusText =
    status === 'registering'
      ? t.shareStatusRegistering
      : status === 'ready'
        ? t.shareStatusReady
        : status === 'streaming'
          ? t.shareStatusStreaming
          : t.shareStatusIdle;

  const watchLink =
    shareId && typeof window !== 'undefined'
      ? `${window.location.origin}${window.location.pathname}#/${shareId}`
      : '';

  return (
    <div style={{ display: visible ? 'block' : 'none', maxWidth: 920, margin: '0 auto' }}>
      <div className="page-header">
        <div className="page-title-group">
          <MonitorUp size={22} color="var(--md-primary)" />
          <h2>{t.shareTitle}</h2>
          <span
            className={`status-pill ${
              status === 'streaming' ? 'is-webrtc' : isActive ? 'is-relay' : ''
            }`}
          >
            {statusText}
          </span>
        </div>
        <div className="page-tools">
          {!isActive ? (
            <button
              type="button"
              className="btn-primary"
              disabled={!supported}
              onClick={() => void handleStart()}
            >
              <MonitorUp size={15} />
              <span>{t.shareStart}</span>
            </button>
          ) : (
            <button type="button" className="btn-danger" onClick={handleStop}>
              <Square size={14} />
              <span>{t.shareStop}</span>
            </button>
          )}
        </div>
      </div>

      <p style={{ margin: '0 0 18px', fontSize: 13.5, color: 'var(--md-text-2)', lineHeight: 1.55 }}>
        {t.shareDesc}
      </p>

      {!supported && (
        <div
          className="peer-card"
          style={{
            borderColor: 'rgba(242, 139, 130, 0.4)',
            background: 'rgba(242, 139, 130, 0.08)',
            marginBottom: 16,
            fontSize: 13.5,
            color: '#f28b82',
          }}
        >
          {t.shareUnsupported}
        </div>
      )}

      {!serverConfig.key?.trim() && (
        <div
          className="peer-card"
          style={{
            borderColor: 'rgba(253, 214, 99, 0.45)',
            background: 'rgba(253, 214, 99, 0.08)',
            marginBottom: 16,
            fontSize: 13,
            color: '#fdd663',
            flexDirection: 'row',
            alignItems: 'center',
            justifyContent: 'space-between',
            flexWrap: 'wrap',
            gap: 10,
          }}
        >
          <span>
            未检测到服务器公钥 Key：若自建 hbbs/hbbr 启用了 Key 鉴权，中继配对将被拒绝。请先登录账号，或在服务器设置中填入 Key。
          </span>
          {onOpenServerConfig && (
            <button
              type="button"
              className="btn-tonal"
              style={{ height: 30, padding: '0 12px', fontSize: 12 }}
              onClick={onOpenServerConfig}
            >
              {t.serverSettings}
            </button>
          )}
        </div>
      )}

      {errorText && (
        <div
          className="peer-card"
          style={{
            borderColor: 'rgba(242, 139, 130, 0.4)',
            background: 'rgba(242, 139, 130, 0.08)',
            marginBottom: 16,
            fontSize: 13,
            color: '#f28b82',
          }}
        >
          {errorText}
        </div>
      )}

      {incomingReq && (
        <div
          className="peer-card"
          style={{
            marginBottom: 16,
            borderColor: 'var(--md-primary)',
            background: 'color-mix(in srgb, var(--md-primary) 10%, var(--md-surface))',
            flexDirection: 'row',
            alignItems: 'center',
            justifyContent: 'space-between',
            flexWrap: 'wrap',
            gap: 12,
          }}
        >
          <div>
            <div style={{ fontSize: 14, fontWeight: 600, display: 'flex', alignItems: 'center', gap: 8 }}>
              <ShieldCheck size={16} color="var(--md-primary)" />
              <span>{t.shareIncomingTitle}</span>
            </div>
            <div style={{ fontSize: 13, color: 'var(--md-text-2)', marginTop: 4 }}>
              {incomingReq.peerName} ({incomingReq.peerId})
              {incomingReq.platform ? ` · ${incomingReq.platform}` : ''}
            </div>
          </div>
          <div style={{ display: 'flex', gap: 8 }}>
            <button
              type="button"
              className="btn-primary"
              style={{ height: 34, padding: '0 14px', fontSize: 13 }}
              onClick={() => hostRef.current?.approveViewer(incomingReq.connId)}
            >
              <UserCheck size={14} />
              <span>{t.shareAccept}</span>
            </button>
            <button
              type="button"
              className="btn-danger"
              style={{ height: 34, padding: '0 14px', fontSize: 13 }}
              onClick={() => hostRef.current?.rejectViewer(incomingReq.connId)}
            >
              <UserX size={14} />
              <span>{t.shareReject}</span>
            </button>
          </div>
        </div>
      )}

      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(290px, 1fr))', gap: 16 }}>
        {/* Credentials Card */}
        <section className="peer-card">
          <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
            <div>
              <div style={{ fontSize: 12, color: 'var(--md-text-2)', marginBottom: 4 }}>{t.shareMyId}</div>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <code
                  style={{
                    fontSize: 22,
                    fontWeight: 600,
                    letterSpacing: '0.06em',
                    fontFamily: 'var(--md-font-mono)',
                  }}
                >
                  {shareId ? shareId.replace(/(\d{3})(?=\d)/g, '$1 ') : '--- --- ---'}
                </code>
                <button
                  type="button"
                  className="icon-btn"
                  title={t.copyId}
                  onClick={() => void handleCopy(shareId, 'id')}
                >
                  {copiedFlag === 'id' ? <Check size={15} /> : <Copy size={15} />}
                </button>
                <button
                  type="button"
                  className="btn-tonal"
                  style={{ height: 30, padding: '0 10px', fontSize: 12, marginLeft: 'auto' }}
                  onClick={() => void handleCopy(watchLink, 'link')}
                >
                  {copiedFlag === 'link' ? <Check size={13} /> : <Link2 size={13} />}
                  <span>{copiedFlag === 'link' ? t.shareLinkCopied : t.shareCopyLink}</span>
                </button>
              </div>
            </div>

            <div>
              <div style={{ fontSize: 12, color: 'var(--md-text-2)', marginBottom: 4 }}>{t.shareOneTimePwd}</div>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <code
                  style={{
                    fontSize: 18,
                    fontWeight: 600,
                    letterSpacing: '0.08em',
                    fontFamily: 'var(--md-font-mono)',
                    padding: '4px 10px',
                    borderRadius: 8,
                    background: 'var(--md-surface-container)',
                    border: '1px solid var(--md-card-outline)',
                  }}
                >
                  {oneTimePassword}
                </code>
                <button
                  type="button"
                  className="icon-btn"
                  title={t.copyLocal}
                  onClick={() => void handleCopy(oneTimePassword, 'pwd')}
                >
                  {copiedFlag === 'pwd' ? <Check size={15} /> : <Copy size={15} />}
                </button>
                <button
                  type="button"
                  className="icon-btn"
                  title={t.shareRegenPwd}
                  onClick={() => setOneTimePassword(generateOneTimePassword(6))}
                >
                  <RefreshCw size={15} />
                </button>
              </div>
            </div>

            <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 13, cursor: 'pointer' }}>
              <input
                type="checkbox"
                checked={allowManualAccept}
                onChange={(e) => setAllowManualAccept(e.target.checked)}
                style={{ accentColor: 'var(--md-primary)' }}
              />
              <span>{t.shareManualAccept}</span>
            </label>

            <label
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: 8,
                fontSize: 13,
                cursor: isActive ? 'not-allowed' : 'pointer',
                opacity: isActive ? 0.55 : 1,
              }}
            >
              <input
                type="checkbox"
                disabled={isActive}
                checked={includeAudio}
                onChange={(e) => setIncludeAudio(e.target.checked)}
                style={{ accentColor: 'var(--md-primary)' }}
              />
              <Volume2 size={14} />
              <span>{t.shareIncludeAudio}</span>
            </label>
          </div>
        </section>

        {/* Encoding Controls Card */}
        <section className="peer-card">
          <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
            <div>
              <div style={{ fontSize: 12, color: 'var(--md-text-2)', marginBottom: 6 }}>{t.shareCodecLabel}</div>
              <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                {(['h264', 'vp9', 'av1'] as ShareCodecKind[]).map((c) => (
                  <button
                    key={c}
                    type="button"
                    disabled={isActive}
                    className={`gem-chip ${codec === c ? 'is-active' : ''}`}
                    style={{ height: 30, padding: '0 12px', fontSize: 12.5, opacity: isActive ? 0.65 : 1 }}
                    onClick={() => setCodec(c)}
                  >
                    {c.toUpperCase()}
                  </button>
                ))}
              </div>
            </div>

            <div className="capsule-slider-row">
              <div className="capsule-slider-head">
                <span>{t.shareBitrateLabel}</span>
                <span style={{ fontFamily: 'var(--md-font-mono)', color: 'var(--md-text)' }}>
                  {(bitrateKbps / 1000).toFixed(1)} Mb/s
                </span>
              </div>
              <input
                type="range"
                className="capsule-range"
                min={1000}
                max={20000}
                step={500}
                value={bitrateKbps}
                onChange={(e) => setBitrateKbps(Number(e.target.value))}
              />
            </div>

            <div>
              <div style={{ fontSize: 12, color: 'var(--md-text-2)', marginBottom: 6 }}>{t.shareFpsLabel}</div>
              <div style={{ display: 'flex', gap: 6 }}>
                {[15, 30, 60].map((v) => (
                  <button
                    key={v}
                    type="button"
                    className={`gem-chip ${fps === v ? 'is-active' : ''}`}
                    style={{ height: 30, padding: '0 12px', fontSize: 12.5 }}
                    onClick={() => setFps(v)}
                  >
                    {v} FPS
                  </button>
                ))}
              </div>
            </div>
          </div>
        </section>
      </div>

      {/* Live Preview & Connected Viewers */}
      <div
        style={{
          display: 'grid',
          gridTemplateColumns: 'repeat(auto-fit, minmax(290px, 1fr))',
          gap: 16,
          marginTop: 16,
        }}
      >
        <section className="peer-card" style={{ padding: 12 }}>
          <video
            ref={previewVideoRef}
            muted
            playsInline
            style={{
              width: '100%',
              aspectRatio: '16 / 9',
              borderRadius: 10,
              background: '#0a0a0b',
              objectFit: 'contain',
              display: 'block',
            }}
          />
          {metrics && (
            <div
              style={{
                display: 'flex',
                gap: 10,
                flexWrap: 'wrap',
                fontSize: 12,
                color: 'var(--md-text-2)',
                fontFamily: 'var(--md-font-mono)',
              }}
            >
              <span>{metrics.codec.toUpperCase()}</span>
              <span>
                {metrics.width}×{metrics.height}
              </span>
              <span>{metrics.fps} FPS</span>
              <span>{metrics.bitrateKbps} kb/s</span>
              {metrics.audioActive && <span>Opus 48kHz</span>}
            </div>
          )}
        </section>

        <section className="peer-card">
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 14, fontWeight: 500 }}>
            <Users size={16} color="var(--md-primary)" />
            <span>
              {t.shareViewers} ({viewers.length})
            </span>
          </div>
          {viewers.length === 0 ? (
            <div style={{ fontSize: 13, color: 'var(--md-text-3)', padding: '16px 0' }}>
              {t.shareNoViewers}
            </div>
          ) : (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
              {viewers.map((v) => (
                <div
                  key={v.connId}
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    gap: 8,
                    padding: '8px 10px',
                    borderRadius: 10,
                    background: 'var(--md-surface-container)',
                    border: '1px solid var(--md-card-outline)',
                  }}
                >
                  <div style={{ minWidth: 0 }}>
                    <div style={{ fontSize: 13, fontWeight: 500, overflow: 'hidden', textOverflow: 'ellipsis' }}>
                      {v.peerName}
                    </div>
                    <div style={{ fontSize: 11.5, color: 'var(--md-text-3)' }}>
                      {v.peerId} · {v.route === 'webrtc-p2p' ? 'WebRTC P2P' : v.route === 'webrtc-relay' ? 'WebRTC TURN' : 'WSS Relay'}
                    </div>
                  </div>
                  <button
                    type="button"
                    className="btn-danger"
                    style={{ height: 28, padding: '0 10px', fontSize: 12 }}
                    onClick={() => hostRef.current?.kickViewer(v.connId)}
                  >
                    {t.disconnect}
                  </button>
                </div>
              ))}
            </div>
          )}
        </section>
      </div>
    </div>
  );
};
