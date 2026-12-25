import type { ActiveRouteKind, ServerConfig } from '@/types';
import { buildWsUrl } from '@/services/config';
import { rwcLog } from '@/services/logger';
import {
  decodeMessage,
  decodeRendezvous,
  encodeIdPk,
  encodeMessage,
  encodeRendezvous,
} from './codec';
import {
  computeRustDeskPasswordHash,
  createHostBoxKeyPair,
  getSodium,
  signWithHostKey,
  SodiumEncryptor,
  unsealViewerSessionKey,
} from './crypto';
import { decodeWebRtcEndpoint, encodeWebRtcEndpoint } from './webrtcTransport';

export type ShareCodecKind = 'h264' | 'vp9' | 'av1';
export type ShareHostStatus = 'idle' | 'registering' | 'ready' | 'streaming' | 'error';

export interface ShareHostIdentity {
  id: string;
  uuidBase64: string;
  signPkBase64: string;
  signSkBase64: string;
}

export interface ShareViewerInfo {
  connId: string;
  peerId: string;
  peerName: string;
  platform: string;
  route: ActiveRouteKind;
  authenticated: boolean;
  connectedAt: number;
}

export interface IncomingViewerRequest {
  connId: string;
  peerId: string;
  peerName: string;
  platform: string;
  route: ActiveRouteKind;
}

export interface ShareHostMetrics {
  width: number;
  height: number;
  fps: number;
  bitrateKbps: number;
  codec: ShareCodecKind;
  audioActive: boolean;
}

export interface ShareHostOptions {
  codec: ShareCodecKind;
  bitrateKbps: number;
  fps: number;
  includeAudio: boolean;
  oneTimePassword: string;
  allowManualAccept: boolean;
  displayName: string;
}

export interface ShareHostCallbacks {
  onStatus: (status: ShareHostStatus, detail?: string) => void;
  onViewersChange: (viewers: ShareViewerInfo[]) => void;
  onIncomingRequest: (req: IncomingViewerRequest | null) => void;
  onMetrics: (metrics: ShareHostMetrics) => void;
  onStreamEnded: () => void;
}

const SHARE_IDENTITY_KEY = 'rwc_share_host_identity_v1';
const MAX_FRAGMENT_PAYLOAD = 60_000;
const FRAG_END = 0;
const FRAG_MORE = 1;
const DEFAULT_ICE_SERVERS: RTCIceServer[] = [
  { urls: 'stun:stun.cloudflare.com:3478' },
  { urls: 'stun:stun.l.google.com:19302' },
];

function bytesToBase64(bytes: Uint8Array): string {
  let bin = '';
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
  return btoa(bin);
}

function base64ToBytes(b64: string): Uint8Array {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

function randomDigits(len: number): string {
  const arr = new Uint8Array(len);
  crypto.getRandomValues(arr);
  let out = '';
  for (let i = 0; i < len; i++) {
    const d = arr[i] % 10;
    out += i === 0 && d === 0 ? String(1 + (arr[i] % 9)) : String(d);
  }
  return out;
}

export function generateOneTimePassword(len = 6): string {
  const alphabet = 'abcdefghjkmnpqrstuvwxyz23456789';
  const arr = new Uint8Array(len);
  crypto.getRandomValues(arr);
  let out = '';
  for (let i = 0; i < len; i++) {
    out += alphabet[arr[i] % alphabet.length];
  }
  return out;
}

function constantTimeEquals(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length || a.length === 0) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a[i] ^ b[i];
  return diff === 0;
}

function extractDtlsFingerprint(sdp?: string): string {
  if (!sdp) return '';
  const match = sdp.match(/a=fingerprint:([^\r\n]+)/i);
  return match ? match[1].trim() : '';
}

export async function loadOrCreateShareHostIdentity(): Promise<{
  id: string;
  uuid: Uint8Array;
  signPk: Uint8Array;
  signSk: Uint8Array;
}> {
  const sodium = await getSodium();
  try {
    const raw = localStorage.getItem(SHARE_IDENTITY_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<ShareHostIdentity>;
      if (parsed.id && parsed.uuidBase64 && parsed.signPkBase64 && parsed.signSkBase64) {
        return {
          id: parsed.id,
          uuid: base64ToBytes(parsed.uuidBase64),
          signPk: base64ToBytes(parsed.signPkBase64),
          signSk: base64ToBytes(parsed.signSkBase64),
        };
      }
    }
  } catch {
    // regenerate below
  }
  const kp = sodium.crypto_sign_keypair();
  const uuid = sodium.randombytes_buf(16);
  const id = randomDigits(9);
  const stored: ShareHostIdentity = {
    id,
    uuidBase64: bytesToBase64(uuid),
    signPkBase64: bytesToBase64(kp.publicKey),
    signSkBase64: bytesToBase64(kp.privateKey),
  };
  try {
    localStorage.setItem(SHARE_IDENTITY_KEY, JSON.stringify(stored));
  } catch {
    // ignore storage quota errors
  }
  return { id, uuid, signPk: kp.publicKey, signSk: kp.privateKey };
}

export function isBrowserScreenShareSupported(): boolean {
  return (
    typeof window !== 'undefined' &&
    typeof navigator !== 'undefined' &&
    typeof navigator.mediaDevices?.getDisplayMedia === 'function' &&
    typeof VideoEncoder !== 'undefined' &&
    typeof VideoFrame !== 'undefined'
  );
}

function generateRelayUuid(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  return Array.from(bytes)
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

interface ViewerConn {
  connId: string;
  transport: 'webrtc' | 'ws';
  route: ActiveRouteKind;
  relayUuid?: string;
  ws?: WebSocket;
  pc?: RTCPeerConnection;
  dc?: RTCDataChannel;
  remoteSessionKey?: string;
  viewerSocketAddr?: Uint8Array;
  recvChunks: Uint8Array[];
  recvTotalLen: number;
  boxPrivateKey: Uint8Array;
  encryptor: SodiumEncryptor | null;
  hashSent: boolean;
  salt: string;
  challenge: string;
  authenticated: boolean;
  awaitingApproval: boolean;
  peerId: string;
  peerName: string;
  platform: string;
  connectedAt: number;
  rxQueue: Promise<void>;
  closed: boolean;
}

/**
 * Plan A Browser View-Only Screen Sharing Host:
 * - Registers with hbbs `/ws/id` via `RegisterPk` (exact native protocol)
 * - Accepts incoming viewers over WebRTC DataChannel (preferred) or hbbr WSS `/ws/relay`
 * - Performs full Ed25519 SignedId + X25519/XSalsa20-Poly1305 handshake so both native
 *   RustDesk clients and WebClient2 can connect directly by ID
 * - Captures via `getDisplayMedia` + encodes via WebCodecs `VideoEncoder` (H.264/VP9/AV1)
 *   + optional Opus `AudioEncoder`
 * - Strictly view-only: declares keyboard/clipboard/file disabled and drops all input frames
 */
export class BrowserScreenShareHost {
  private identity: { id: string; uuid: Uint8Array; signPk: Uint8Array; signSk: Uint8Array } | null = null;
  private sigWs: WebSocket | null = null;
  private keepAliveTimer: number | null = null;
  private metricsTimer: number | null = null;
  private stream: MediaStream | null = null;
  private videoEncoder: VideoEncoder | null = null;
  private audioEncoder: AudioEncoder | null = null;
  private captureRunning = false;
  private hiddenVideoEl: HTMLVideoElement | null = null;
  private captureRafId: number | null = null;
  private forceNextKeyFrame = true;
  private encodedWidth = 0;
  private encodedHeight = 0;
  private activeCodec: ShareCodecKind = 'h264';
  private audioActive = false;
  private framesInWindow = 0;
  private bytesInWindow = 0;
  private stopped = false;

  private viewers = new Map<string, ViewerConn>();
  private pendingWebRtcBySessionKey = new Map<string, ViewerConn>();

  constructor(
    private serverConfig: ServerConfig,
    private options: ShareHostOptions,
    private readonly callbacks: ShareHostCallbacks,
  ) {}

  updateServerConfig(next: ServerConfig): void {
    this.serverConfig = next;
  }

  updateOptions(patch: Partial<ShareHostOptions>): void {
    const prevBitrate = this.options.bitrateKbps;
    const prevFps = this.options.fps;
    this.options = { ...this.options, ...patch };
    if (
      this.videoEncoder &&
      this.videoEncoder.state === 'configured' &&
      this.encodedWidth > 0 &&
      this.encodedHeight > 0 &&
      (prevBitrate !== this.options.bitrateKbps || prevFps !== this.options.fps)
    ) {
      void this.configureVideoEncoder(this.encodedWidth, this.encodedHeight);
    }
  }

  getMediaStream(): MediaStream | null {
    return this.stream;
  }

  getShareId(): string {
    return this.identity?.id || '';
  }

  async start(): Promise<{ id: string; stream: MediaStream }> {
    if (!isBrowserScreenShareSupported()) {
      throw new Error('Browser lacks getDisplayMedia or WebCodecs VideoEncoder');
    }
    this.stopped = false;
    this.identity = await loadOrCreateShareHostIdentity();

    const stream = await navigator.mediaDevices.getDisplayMedia({
      video: {
        frameRate: { ideal: this.options.fps, max: this.options.fps },
      },
      audio: this.options.includeAudio,
    });
    this.stream = stream;

    const videoTrack = stream.getVideoTracks()[0];
    if (!videoTrack) {
      this.stop();
      throw new Error('No video track captured');
    }
    videoTrack.addEventListener('ended', () => {
      if (!this.stopped) {
        this.stop();
        this.callbacks.onStreamEnded();
      }
    });

    const settings = videoTrack.getSettings();
    const initW = Math.max(320, Math.floor((settings.width || 1280) / 2) * 2);
    const initH = Math.max(240, Math.floor((settings.height || 720) / 2) * 2);
    this.encodedWidth = initW;
    this.encodedHeight = initH;

    await this.initVideoEncoder(initW, initH);
    this.startVideoPump(videoTrack);

    const audioTrack = stream.getAudioTracks()[0];
    if (this.options.includeAudio && audioTrack && typeof AudioEncoder !== 'undefined') {
      void this.initAndPumpAudio(audioTrack);
    }

    this.callbacks.onStatus('registering');
    await this.connectSignaling();

    this.metricsTimer = window.setInterval(() => {
      const bitrateKbps = Math.round((this.bytesInWindow * 8) / 1000);
      const fps = this.framesInWindow;
      this.bytesInWindow = 0;
      this.framesInWindow = 0;
      this.callbacks.onMetrics({
        width: this.encodedWidth,
        height: this.encodedHeight,
        fps,
        bitrateKbps,
        codec: this.activeCodec,
        audioActive: this.audioActive,
      });
    }, 1000);

    return { id: this.identity.id, stream };
  }

  stop(): void {
    if (this.stopped) return;
    this.stopped = true;
    this.captureRunning = false;

    if (this.captureRafId !== null) {
      cancelAnimationFrame(this.captureRafId);
      this.captureRafId = null;
    }
    if (this.keepAliveTimer !== null) {
      window.clearInterval(this.keepAliveTimer);
      this.keepAliveTimer = null;
    }
    if (this.metricsTimer !== null) {
      window.clearInterval(this.metricsTimer);
      this.metricsTimer = null;
    }
    if (this.hiddenVideoEl) {
      this.hiddenVideoEl.pause();
      this.hiddenVideoEl.srcObject = null;
      this.hiddenVideoEl = null;
    }
    for (const v of this.viewers.values()) {
      this.closeViewer(v, 'Host stopped screen sharing');
    }
    this.viewers.clear();
    this.pendingWebRtcBySessionKey.clear();

    try {
      if (this.videoEncoder && this.videoEncoder.state !== 'closed') {
        this.videoEncoder.close();
      }
    } catch {}
    this.videoEncoder = null;

    try {
      if (this.audioEncoder && this.audioEncoder.state !== 'closed') {
        this.audioEncoder.close();
      }
    } catch {}
    this.audioEncoder = null;
    this.audioActive = false;

    if (this.stream) {
      for (const track of this.stream.getTracks()) {
        try {
          track.stop();
        } catch {}
      }
      this.stream = null;
    }

    if (this.sigWs) {
      try {
        this.sigWs.close();
      } catch {}
      this.sigWs = null;
    }

    this.callbacks.onIncomingRequest(null);
    this.emitViewers();
    this.callbacks.onStatus('idle');
  }

  approveViewer(connId: string): void {
    const v = this.viewers.get(connId);
    if (!v || v.closed || !v.awaitingApproval) return;
    v.awaitingApproval = false;
    this.callbacks.onIncomingRequest(null);
    this.completeViewerAuth(v);
  }

  rejectViewer(connId: string): void {
    const v = this.viewers.get(connId);
    if (!v || v.closed) return;
    v.awaitingApproval = false;
    this.callbacks.onIncomingRequest(null);
    this.sendViewerMessage(v, {
      login_response: {
        error: 'Rejected by host',
      },
    });
    this.closeViewer(v, 'Rejected by host');
  }

  kickViewer(connId: string): void {
    const v = this.viewers.get(connId);
    if (!v) return;
    this.sendViewerMessage(v, {
      misc: {
        close_reason: 'Disconnected by host',
      },
    });
    this.closeViewer(v, 'Kicked by host');
  }

  private async connectSignaling(): Promise<void> {
    if (!this.identity) return;
    const idUrl = buildWsUrl(this.serverConfig.idServer, 'id', this.serverConfig);
    rwcLog.info('share-host', `Connecting hbbs signaling: ${idUrl}`);

    await new Promise<void>((resolve, reject) => {
      const ws = new WebSocket(idUrl);
      ws.binaryType = 'arraybuffer';
      this.sigWs = ws;
      let settled = false;

      ws.onopen = () => {
        if (this.stopped || !this.identity) return;
        const reg = encodeRendezvous({
          register_pk: {
            id: this.identity.id,
            uuid: this.identity.uuid,
            pk: this.identity.signPk,
            no_register_device: true,
          },
        });
        ws.send(reg);
      };

      ws.onmessage = (evt) => {
        if (this.stopped || !(evt.data instanceof ArrayBuffer)) return;
        let msg: Record<string, any>;
        try {
          msg = decodeRendezvous(new Uint8Array(evt.data));
        } catch {
          return;
        }
        if (msg.register_pk_response) {
          const result = Number(msg.register_pk_response.result ?? 0);
          if (result === 0) {
            rwcLog.info('share-host', `Registered share ID ${this.identity?.id} on hbbs`);
            this.callbacks.onStatus(this.hasAuthenticatedViewer() ? 'streaming' : 'ready');
            this.startKeepAlive();
            if (!settled) {
              settled = true;
              resolve();
            }
          } else {
            const errMsg = `RegisterPk failed (code=${result})`;
            this.callbacks.onStatus('error', errMsg);
            if (!settled) {
              settled = true;
              reject(new Error(errMsg));
            }
          }
          return;
        }
        void this.handleSignalingMessage(msg);
      };

      ws.onerror = () => {
        if (!settled) {
          settled = true;
          reject(new Error(`Unable to reach signaling server ${idUrl}`));
        }
      };

      ws.onclose = (ev) => {
        if (this.keepAliveTimer !== null) {
          window.clearInterval(this.keepAliveTimer);
          this.keepAliveTimer = null;
        }
        if (!this.stopped) {
          rwcLog.warn(
            'share-host',
            `Signaling WS closed (code=${ev.code}${ev.reason ? `, reason=${ev.reason}` : ''}); reconnecting in 3s`,
          );
          this.callbacks.onStatus('registering');
          window.setTimeout(() => {
            if (!this.stopped) {
              void this.connectSignaling().catch(() => {});
            }
          }, 3000);
        }
      };
    });
  }

  /**
   * Sends a single RendezvousMessage (`PunchHoleSent` or `RelayResponse`) over a short-lived
   * `/ws/id` connection, matching RustDesk's `rendezvous_mediator` behavior.
   * `hbbs` closes the socket right after handling `PunchHoleSent`/`RelayResponse` (`handle_tcp`
   * returns `false`), so sending them on the main `RegisterPk` WS would tear down registration
   * and drop incoming `IceCandidate` / `RequestRelay` messages.
   */
  private sendOneShotSignaling(payload: Uint8Array, label: string): void {
    const idUrl = buildWsUrl(this.serverConfig.idServer, 'id', this.serverConfig);
    try {
      const ws = new WebSocket(idUrl);
      ws.binaryType = 'arraybuffer';
      const closeTimer = window.setTimeout(() => {
        try {
          ws.close();
        } catch {}
      }, 5000);
      ws.onopen = () => {
        try {
          ws.send(payload);
        } catch (err) {
          rwcLog.warn('share-host', `Failed to send ${label}`, err);
        }
      };
      ws.onclose = () => window.clearTimeout(closeTimer);
      ws.onerror = () => {
        window.clearTimeout(closeTimer);
        rwcLog.warn('share-host', `One-shot signaling WS error for ${label}`);
      };
    } catch (err) {
      rwcLog.warn('share-host', `Failed to open one-shot WS for ${label}`, err);
    }
  }

  private startKeepAlive(): void {
    if (this.keepAliveTimer !== null) window.clearInterval(this.keepAliveTimer);
    // `hbbs` treats an empty binary WS frame as the official keepalive that refreshes
    // `peer.last_reg_time` and `last_activity` without closing the socket (unlike `RegisterPeer`,
    // which causes `handle_tcp` to return `false` and disconnect).
    this.keepAliveTimer = window.setInterval(() => {
      if (this.stopped || !this.identity || !this.sigWs || this.sigWs.readyState !== WebSocket.OPEN) {
        return;
      }
      this.sigWs.send(new Uint8Array(0));
    }, 12000);
  }

  private async handleSignalingMessage(msg: Record<string, any>): Promise<void> {
    if (!this.identity) return;

    if (msg.punch_hole) {
      const ph = msg.punch_hole;
      const viewerAddr: Uint8Array =
        ph.socket_addr instanceof Uint8Array ? ph.socket_addr : new Uint8Array(0);
      const relayServer = String(ph.relay_server || this.serverConfig.relayServer || this.serverConfig.idServer);
      const offerEndpoint = String(ph.webrtc_sdp_offer || '');
      rwcLog.info('share-host', `Received PunchHole (hasWebRtcOffer=${Boolean(offerEndpoint)}, relay=${relayServer})`);

      let answerEndpoint = '';
      if (offerEndpoint && typeof RTCPeerConnection !== 'undefined') {
        try {
          answerEndpoint = await this.acceptWebRtcOffer(offerEndpoint, viewerAddr);
        } catch (err) {
          rwcLog.warn('share-host', 'Failed to create WebRTC answer, falling back to relay', err);
        }
      }

      // Browsers cannot listen on raw TCP/UDP sockets for direct hole punching.
      // Match native RustDesk's `use_ws()` branch (`rendezvous_mediator.rs`): immediately
      // initiate a relay UUID + open hbbr WSS relay, then reply with `RelayResponse` (carrying
      // both `uuid`/`relay_server`/`id` and optional `webrtc_sdp_answer`) so native clients skip
      // the 12s TCP/UDP punch timeout and connect straight away.
      const uuid = generateRelayUuid();
      await this.acceptWssRelay(uuid, relayServer);
      const reply = encodeRendezvous({
        relay_response: {
          socket_addr: viewerAddr,
          uuid,
          relay_server: relayServer,
          id: this.identity.id,
          version: '1.5.5',
          webrtc_sdp_answer: answerEndpoint || undefined,
        },
      });
      this.sendOneShotSignaling(reply, 'RelayResponse(PunchHole)');
      return;
    }

    if (msg.ice_candidate) {
      const ic = msg.ice_candidate;
      const sk = String(ic.session_key || '');
      const cand = String(ic.candidate || '');
      const viewer = this.pendingWebRtcBySessionKey.get(sk);
      if (viewer?.pc && cand) {
        try {
          await viewer.pc.addIceCandidate(JSON.parse(cand));
        } catch {
          // ignore late/invalid ICE candidate
        }
      }
      return;
    }

    if (msg.request_relay) {
      const rr = msg.request_relay;
      const uuid = String(rr.uuid || '');
      const viewerAddr: Uint8Array =
        rr.socket_addr instanceof Uint8Array ? rr.socket_addr : new Uint8Array(0);
      const relayHost = String(
        rr.relay_server || this.serverConfig.relayServer || this.serverConfig.idServer,
      );
      if (!uuid) return;
      for (const existing of this.viewers.values()) {
        if (!existing.closed && existing.relayUuid === uuid) {
          return;
        }
      }
      rwcLog.info('share-host', `Received RequestRelay (uuid=${uuid.slice(0, 8)}…, relay=${relayHost})`);

      // Open hbbr WSS relay and send pair RequestRelay BEFORE returning RelayResponse so the
      // host is already parked on hbbr when the viewer dials hbbr.
      await this.acceptWssRelay(uuid, relayHost);
      const reply = encodeRendezvous({
        relay_response: {
          socket_addr: viewerAddr,
          uuid,
          relay_server: relayHost,
          id: this.identity.id,
          version: '1.5.5',
        },
      });
      this.sendOneShotSignaling(reply, 'RelayResponse');
    }
  }

  private async acceptWebRtcOffer(
    offerEndpoint: string,
    viewerSocketAddr: Uint8Array,
  ): Promise<string> {
    const offerDesc = decodeWebRtcEndpoint(offerEndpoint);
    if (!offerDesc) throw new Error('Malformed WebRTC SDP offer');

    const remoteSessionKey = extractDtlsFingerprint(offerDesc.sdp);
    const boxKp = await createHostBoxKeyPair();
    const pc = new RTCPeerConnection({ iceServers: DEFAULT_ICE_SERVERS });

    const connId = `rtc-${Date.now()}-${Math.random().toString(16).slice(2, 7)}`;
    const viewer: ViewerConn = {
      connId,
      transport: 'webrtc',
      route: 'webrtc-p2p',
      pc,
      remoteSessionKey,
      viewerSocketAddr,
      recvChunks: [],
      recvTotalLen: 0,
      boxPrivateKey: boxKp.privateKey,
      encryptor: null,
      hashSent: false,
      salt: generateOneTimePassword(8),
      challenge: generateOneTimePassword(12),
      authenticated: false,
      awaitingApproval: false,
      peerId: 'viewer',
      peerName: 'Viewer',
      platform: '',
      connectedAt: Date.now(),
      rxQueue: Promise.resolve(),
      closed: false,
    };
    this.viewers.set(connId, viewer);
    if (remoteSessionKey) {
      this.pendingWebRtcBySessionKey.set(remoteSessionKey, viewer);
    }

    pc.onicecandidate = (evt) => {
      if (this.stopped || viewer.closed || !evt.candidate || !this.sigWs || this.sigWs.readyState !== WebSocket.OPEN) {
        return;
      }
      const iceMsg = encodeRendezvous({
        ice_candidate: {
          socket_addr: viewerSocketAddr,
          session_key: remoteSessionKey,
          candidate: JSON.stringify(evt.candidate.toJSON()),
        },
      });
      this.sigWs.send(iceMsg);
    };

    pc.onconnectionstatechange = () => {
      if (pc.connectionState === 'failed' || pc.connectionState === 'closed' || pc.connectionState === 'disconnected') {
        this.closeViewer(viewer, `WebRTC ${pc.connectionState}`);
      }
    };

    pc.ondatachannel = (evt) => {
      const dc = evt.channel;
      dc.binaryType = 'arraybuffer';
      viewer.dc = dc;

      const onOpen = () => {
        if (viewer.closed || this.stopped) return;
        const localFp = extractDtlsFingerprint(pc.localDescription?.sdp);
        void this.sendSignedId(viewer, boxKp.publicKey, localFp);
        this.detectViewerWebRtcRoute(viewer);
      };
      if (dc.readyState === 'open') {
        onOpen();
      } else {
        dc.onopen = onOpen;
      }

      dc.onmessage = (m) => {
        if (viewer.closed || !(m.data instanceof ArrayBuffer)) return;
        this.handleWebRtcFragment(viewer, new Uint8Array(m.data));
      };
      dc.onclose = () => {
        this.closeViewer(viewer, 'DataChannel closed');
      };
    };

    await pc.setRemoteDescription(offerDesc);
    const answer = await pc.createAnswer();
    await pc.setLocalDescription(answer);
    return encodeWebRtcEndpoint(pc.localDescription || answer);
  }

  private detectViewerWebRtcRoute(viewer: ViewerConn): void {
    if (!viewer.pc) return;
    void viewer.pc
      .getStats()
      .then((stats) => {
        stats.forEach((r: any) => {
          if (r.type === 'candidate-pair' && r.state === 'succeeded' && r.nominated) {
            const local = stats.get(r.localCandidateId) as any;
            const remote = stats.get(r.remoteCandidateId) as any;
            viewer.route =
              local?.candidateType === 'relay' || remote?.candidateType === 'relay'
                ? 'webrtc-relay'
                : 'webrtc-p2p';
            this.emitViewers();
          }
        });
      })
      .catch(() => {});
  }

  private handleWebRtcFragment(viewer: ViewerConn, data: Uint8Array): void {
    if (data.length === 0) return;
    const flag = data[0];
    const body = data.subarray(1);
    if (flag === FRAG_END && viewer.recvChunks.length === 0) {
      this.enqueueViewerBytes(viewer, body);
      return;
    }
    viewer.recvChunks.push(body);
    viewer.recvTotalLen += body.length;
    if (flag === FRAG_END) {
      const merged = new Uint8Array(viewer.recvTotalLen);
      let pos = 0;
      for (const c of viewer.recvChunks) {
        merged.set(c, pos);
        pos += c.length;
      }
      viewer.recvChunks = [];
      viewer.recvTotalLen = 0;
      this.enqueueViewerBytes(viewer, merged);
    }
  }

  private async acceptWssRelay(uuid: string, relayHost: string): Promise<boolean> {
    const relayUrl = buildWsUrl(relayHost, 'relay', this.serverConfig);
    const key = (this.serverConfig.key || '').trim();
    const boxKp = await createHostBoxKeyPair();
    rwcLog.info(
      'share-host',
      `Connecting WSS relay: ${relayUrl} (uuid=${uuid.slice(0, 8)}…, hasKey=${Boolean(key)})`,
    );
    const ws = new WebSocket(relayUrl);
    ws.binaryType = 'arraybuffer';

    const connId = `ws-${Date.now()}-${Math.random().toString(16).slice(2, 7)}`;
    const viewer: ViewerConn = {
      connId,
      transport: 'ws',
      route: 'wss-relay',
      relayUuid: uuid,
      ws,
      recvChunks: [],
      recvTotalLen: 0,
      boxPrivateKey: boxKp.privateKey,
      encryptor: null,
      hashSent: false,
      salt: generateOneTimePassword(8),
      challenge: generateOneTimePassword(12),
      authenticated: false,
      awaitingApproval: false,
      peerId: 'viewer',
      peerName: 'Viewer',
      platform: '',
      connectedAt: Date.now(),
      rxQueue: Promise.resolve(),
      closed: false,
    };
    this.viewers.set(connId, viewer);

    let wsOpened = false;
    let openedAt = 0;
    let rxFrames = 0;

    return await new Promise<boolean>((resolve) => {
      let settled = false;
      const finish = (ok: boolean) => {
        if (!settled) {
          settled = true;
          window.clearTimeout(openTimer);
          resolve(ok);
        }
      };
      const openTimer = window.setTimeout(() => finish(false), 3000);

      ws.onopen = () => {
        wsOpened = true;
        openedAt = Date.now();
        if (this.stopped || viewer.closed) {
          finish(false);
          return;
        }
        const pairReq = encodeRendezvous({
          request_relay: {
            uuid,
            licence_key: key || undefined,
          },
        });
        ws.send(pairReq);
        rwcLog.info(
          'share-host',
          `WSS relay opened (${connId}); sent RequestRelay + SignedId (hasKey=${Boolean(key)})`,
        );
        void this.sendSignedId(viewer, boxKp.publicKey, '').finally(() => finish(true));
      };

      ws.onmessage = (evt) => {
        if (viewer.closed || !(evt.data instanceof ArrayBuffer)) return;
        rxFrames += 1;
        this.enqueueViewerBytes(viewer, new Uint8Array(evt.data));
      };

      ws.onerror = () => {
        finish(false);
        this.closeViewer(viewer, `WSS relay error (url=${relayUrl})`);
      };

      ws.onclose = (ev) => {
        finish(false);
        const ageMs = openedAt ? Date.now() - openedAt : 0;
        const reason = `WSS relay closed (code=${ev.code}${ev.reason ? `, reason=${ev.reason}` : ''}, opened=${wsOpened}, rxFrames=${rxFrames}, ageMs=${ageMs})`;
        if (wsOpened && rxFrames === 0 && ageMs < 5000) {
          rwcLog.warn(
            'share-host',
            `hbbr closed relay immediately after RequestRelay (hasKey=${Boolean(key)}) — check server public Key in Settings`,
          );
          if (!key) {
            this.callbacks.onStatus(
              this.hasAuthenticatedViewer() ? 'streaming' : 'ready',
              '中继服务器拒绝了无 Key 的配对请求：请先登录账号，或在「服务器配置」中填写与 hbbs/hbbr 一致的公钥 Key。',
            );
          }
        }
        this.closeViewer(viewer, reason);
      };
    });
  }

  private async sendSignedId(
    viewer: ViewerConn,
    boxPublicKey: Uint8Array,
    dtlsFingerprint: string,
  ): Promise<void> {
    if (!this.identity || viewer.closed) return;
    const idPkBytes = encodeIdPk({
      id: this.identity.id,
      pk: boxPublicKey,
      dtls_fingerprint: dtlsFingerprint || undefined,
      kx_version: 0,
    });
    const signed = await signWithHostKey(idPkBytes, this.identity.signSk);
    this.sendViewerRaw(viewer, encodeMessage({ signed_id: { id: signed } }), false);
  }

  private enqueueViewerBytes(viewer: ViewerConn, raw: Uint8Array): void {
    viewer.rxQueue = viewer.rxQueue
      .then(() => {
        if (!viewer.closed && !this.stopped) {
          return this.handleViewerBytes(viewer, raw);
        }
      })
      .catch((err) => {
        rwcLog.warn('share-host', `Viewer ${viewer.connId} rx error`, err);
      });
  }

  private async handleViewerBytes(viewer: ViewerConn, raw: Uint8Array): Promise<void> {
    // Key-less clients send an empty Message::new() (0 bytes) as the first handshake reply
    // when no signed server PK was verified (see rustdesk client.rs secure_connection).
    if (raw.length === 0 && !viewer.hashSent) {
      viewer.hashSent = true;
      this.sendViewerMessage(viewer, {
        hash: {
          salt: viewer.salt,
          challenge: viewer.challenge,
        },
      });
      return;
    }
    if (raw.length <= 1) return;
    let plain = raw;
    if (viewer.transport === 'ws' && viewer.encryptor) {
      try {
        plain = viewer.encryptor.decrypt(raw);
      } catch {
        this.closeViewer(viewer, 'Decrypt failed');
        return;
      }
    }

    let msg: Record<string, any>;
    try {
      msg = decodeMessage(plain);
    } catch {
      return;
    }

    if (msg.public_key) {
      const pk = msg.public_key;
      const asym = pk.asymmetric_value instanceof Uint8Array ? pk.asymmetric_value : new Uint8Array(0);
      const sym = pk.symmetric_value instanceof Uint8Array ? pk.symmetric_value : new Uint8Array(0);
      if (viewer.transport === 'ws' && asym.length === 32 && sym.length > 0) {
        try {
          viewer.encryptor = await unsealViewerSessionKey(asym, sym, viewer.boxPrivateKey);
        } catch {
          this.closeViewer(viewer, 'Key exchange failed');
          return;
        }
      }
      // Send Hash auth challenge
      viewer.hashSent = true;
      this.sendViewerMessage(viewer, {
        hash: {
          salt: viewer.salt,
          challenge: viewer.challenge,
        },
      });
      return;
    }

    if (msg.login_request) {
      const lr = msg.login_request;
      if (lr.file_transfer || lr.port_forward || lr.terminal || lr.view_camera) {
        this.sendViewerMessage(viewer, {
          login_response: {
            error: 'View-only browser screen share does not support this session type',
          },
        });
        this.closeViewer(viewer, 'Unsupported non-desktop session type');
        return;
      }
      viewer.peerId = String(lr.my_id || viewer.peerId);
      viewer.peerName = String(lr.my_name || viewer.peerId || 'Viewer');
      viewer.platform = String(lr.my_platform || '');

      const pwdBytes: Uint8Array =
        lr.password instanceof Uint8Array ? lr.password : new Uint8Array(0);
      const expectedHash = await computeRustDeskPasswordHash(
        this.options.oneTimePassword,
        viewer.salt,
        viewer.challenge,
      );

      if (pwdBytes.length > 0 && constantTimeEquals(pwdBytes, expectedHash)) {
        this.completeViewerAuth(viewer);
        return;
      }

      if (pwdBytes.length === 0) {
        if (this.options.allowManualAccept) {
          viewer.awaitingApproval = true;
          this.callbacks.onIncomingRequest({
            connId: viewer.connId,
            peerId: viewer.peerId,
            peerName: viewer.peerName,
            platform: viewer.platform,
            route: viewer.route,
          });
        }
        return;
      }

      // Wrong password: allow retry
      this.sendViewerMessage(viewer, {
        login_response: {
          error: 'Wrong Password',
        },
      });
      return;
    }

    if (!viewer.authenticated) return;

    if (msg.test_delay) {
      this.sendViewerMessage(viewer, {
        test_delay: {
          time: msg.test_delay.time,
          from_client: true,
        },
      });
      return;
    }

    if (msg.misc) {
      if (msg.misc.refresh_video) {
        this.forceNextKeyFrame = true;
      } else if (msg.misc.close_reason) {
        this.closeViewer(viewer, String(msg.misc.close_reason));
      }
      return;
    }

    // Strict view-only enforcement: silently ignore mouse_event, key_event, pointer_device_event,
    // clipboard, multi_clipboards, file_action, terminal_action, gamepad_event, etc.
  }

  private completeViewerAuth(viewer: ViewerConn): void {
    if (viewer.closed || viewer.authenticated) return;
    viewer.authenticated = true;
    viewer.awaitingApproval = false;

    const w = this.encodedWidth || 1280;
    const h = this.encodedHeight || 720;

    this.sendViewerMessage(viewer, {
      login_response: {
        peer_info: {
          username: this.options.displayName || 'Browser Share',
          hostname: `${this.options.displayName || 'Browser'} (Screen Share)`,
          platform: 'Web',
          displays: [
            {
              x: 0,
              y: 0,
              width: w,
              height: h,
              name: 'Shared Screen',
              online: true,
              cursor_embedded: true,
              scale: 1.0,
            },
          ],
          current_display: 0,
          sas_enabled: false,
          version: '1.5.5',
          encoding: {
            h264: this.activeCodec === 'h264',
            h265: false,
            vp8: false,
            av1: this.activeCodec === 'av1',
          },
        },
      },
    });

    // Explicitly notify the viewer that all control/transfer permissions are disabled (view-only):
    // 0=Keyboard, 2=Clipboard, 4=File, 5=Restart, 7=BlockInput, 8=PrivacyMode
    for (const perm of [0, 2, 4, 5, 7, 8]) {
      this.sendViewerMessage(viewer, {
        misc: {
          permission_info: {
            permission: perm,
            enabled: false,
          },
        },
      });
    }

    if (this.audioActive) {
      this.sendViewerMessage(viewer, {
        misc: {
          audio_format: {
            sample_rate: 48000,
            channels: 2,
          },
        },
      });
    }

    // Immediately force an IDR/keyframe so the new viewer renders instantaneously
    this.forceNextKeyFrame = true;
    this.emitViewers();
    this.callbacks.onStatus('streaming');
  }

  private sendViewerMessage(viewer: ViewerConn, payload: Record<string, any>): void {
    const plain = encodeMessage(payload);
    this.sendViewerRaw(viewer, plain, true);
  }

  private sendViewerRaw(viewer: ViewerConn, plain: Uint8Array, allowEncrypt: boolean): void {
    if (viewer.closed) return;
    if (viewer.transport === 'webrtc') {
      const dc = viewer.dc;
      if (!dc || dc.readyState !== 'open') return;
      // Drop video bursts gracefully if viewer DataChannel backlogs > 2 MB
      if (dc.bufferedAmount > 2 * 1024 * 1024) return;
      let offset = 0;
      while (offset < plain.length) {
        const end = Math.min(offset + MAX_FRAGMENT_PAYLOAD, plain.length);
        const isLast = end >= plain.length;
        const chunk = new Uint8Array(1 + (end - offset));
        chunk[0] = isLast ? FRAG_END : FRAG_MORE;
        chunk.set(plain.subarray(offset, end), 1);
        dc.send(chunk);
        offset = end;
      }
      return;
    }
    if (viewer.transport === 'ws' && viewer.ws && viewer.ws.readyState === WebSocket.OPEN) {
      if (viewer.ws.bufferedAmount > 2 * 1024 * 1024) return;
      const wire = allowEncrypt && viewer.encryptor ? viewer.encryptor.encrypt(plain) : plain;
      viewer.ws.send(wire);
    }
  }

  private broadcastToAuthenticated(payload: Record<string, any>, byteCount = 0): void {
    let sentAny = false;
    const plain = encodeMessage(payload);
    for (const v of this.viewers.values()) {
      if (!v.authenticated || v.closed) continue;
      this.sendViewerRaw(v, plain, true);
      sentAny = true;
    }
    if (sentAny) {
      this.bytesInWindow += byteCount || plain.length;
    }
  }

  private closeViewer(viewer: ViewerConn, reason: string): void {
    if (viewer.closed) return;
    viewer.closed = true;
    rwcLog.info('share-host', `Viewer ${viewer.connId} closed: ${reason}`);
    if (viewer.remoteSessionKey) {
      this.pendingWebRtcBySessionKey.delete(viewer.remoteSessionKey);
    }
    try {
      viewer.dc?.close();
    } catch {}
    try {
      viewer.pc?.close();
    } catch {}
    try {
      viewer.ws?.close();
    } catch {}
    this.viewers.delete(viewer.connId);
    if (viewer.awaitingApproval) {
      this.callbacks.onIncomingRequest(null);
    }
    this.emitViewers();
    if (!this.stopped) {
      this.callbacks.onStatus(this.hasAuthenticatedViewer() ? 'streaming' : 'ready');
    }
  }

  private hasAuthenticatedViewer(): boolean {
    for (const v of this.viewers.values()) {
      if (v.authenticated && !v.closed) return true;
    }
    return false;
  }

  private emitViewers(): void {
    const list: ShareViewerInfo[] = [];
    for (const v of this.viewers.values()) {
      if (!v.closed && v.authenticated) {
        list.push({
          connId: v.connId,
          peerId: v.peerId,
          peerName: v.peerName,
          platform: v.platform,
          route: v.route,
          authenticated: v.authenticated,
          connectedAt: v.connectedAt,
        });
      }
    }
    this.callbacks.onViewersChange(list);
  }

  private async pickSupportedVideoConfig(
    width: number,
    height: number,
  ): Promise<{ codecKind: ShareCodecKind; config: VideoEncoderConfig }> {
    const bitrate = Math.max(500_000, Math.min(30_000_000, this.options.bitrateKbps * 1000));
    const fps = Math.max(5, Math.min(60, this.options.fps));

    const highRes = width * height > 2_073_600;
    const candidates: Array<{ codecKind: ShareCodecKind; config: VideoEncoderConfig }> = [];
    const buildVariants = (kind: ShareCodecKind): VideoEncoderConfig[] => {
      if (kind === 'av1') {
        const codecs = highRes ? ['av01.0.12M.08', 'av01.0.08M.08', 'av01.0.04M.08'] : ['av01.0.08M.08', 'av01.0.04M.08'];
        return codecs.map((codec) => ({
          codec,
          width,
          height,
          bitrate,
          framerate: fps,
          latencyMode: 'realtime',
        }));
      }
      if (kind === 'vp9') {
        const codecs = highRes ? ['vp09.00.50.08', 'vp09.00.40.08', 'vp09.00.10.08'] : ['vp09.00.40.08', 'vp09.00.10.08'];
        return codecs.map((codec) => ({
          codec,
          width,
          height,
          bitrate,
          framerate: fps,
          latencyMode: 'realtime',
        }));
      }
      // H.264 Level 5.1 (0x33) supports 2560x1440 / 4K, Level 4.2 (0x2a) covers up to 1080p60
      const codecs = highRes
        ? ['avc1.420033', 'avc1.640033', 'avc1.42002a']
        : ['avc1.42002a', 'avc1.64002a'];
      return codecs.map(
        (codec) =>
          ({
            codec,
            width,
            height,
            bitrate,
            framerate: fps,
            latencyMode: 'realtime',
            avc: { format: 'annexb' },
          }) as VideoEncoderConfig,
      );
    };

    const order: ShareCodecKind[] =
      this.options.codec === 'av1'
        ? ['av1', 'vp9', 'h264']
        : this.options.codec === 'vp9'
          ? ['vp9', 'h264']
          : ['h264', 'vp9'];

    for (const kind of order) {
      for (const config of buildVariants(kind)) {
        candidates.push({ codecKind: kind, config });
      }
    }

    for (const cand of candidates) {
      try {
        const res = await VideoEncoder.isConfigSupported(cand.config);
        if (res.supported) return cand;
      } catch {
        // try next codec
      }
    }
    return candidates[candidates.length - 1];
  }

  private async initVideoEncoder(width: number, height: number): Promise<void> {
    if (this.videoEncoder && this.videoEncoder.state !== 'closed') {
      try {
        this.videoEncoder.close();
      } catch {}
    }

    this.videoEncoder = new VideoEncoder({
      output: (chunk) => {
        if (this.stopped || !this.hasAuthenticatedViewer()) return;
        const data = new Uint8Array(chunk.byteLength);
        chunk.copyTo(data);
        const frameObj = {
          frames: [
            {
              data,
              key: chunk.type === 'key',
              pts: Math.round(chunk.timestamp / 1000),
            },
          ],
        };
        const videoFrame: Record<string, any> = {
          display: 0,
          encoded_width: this.encodedWidth,
          encoded_height: this.encodedHeight,
        };
        if (this.activeCodec === 'av1') {
          videoFrame.av1s = frameObj;
        } else if (this.activeCodec === 'vp9') {
          videoFrame.vp9s = frameObj;
        } else {
          videoFrame.h264s = frameObj;
        }
        this.framesInWindow += 1;
        this.broadcastToAuthenticated({ video_frame: videoFrame }, data.length);
      },
      error: (err) => {
        rwcLog.error('share-host', 'VideoEncoder error', err);
      },
    });

    await this.configureVideoEncoder(width, height);
  }

  private async configureVideoEncoder(width: number, height: number): Promise<void> {
    if (!this.videoEncoder || this.videoEncoder.state === 'closed') return;
    const evenW = Math.max(320, Math.floor(width / 2) * 2);
    const evenH = Math.max(240, Math.floor(height / 2) * 2);
    const picked = await this.pickSupportedVideoConfig(evenW, evenH);
    this.activeCodec = picked.codecKind;
    this.encodedWidth = evenW;
    this.encodedHeight = evenH;
    this.videoEncoder.configure(picked.config);
    this.forceNextKeyFrame = true;
    rwcLog.info(
      'share-host',
      `Configured VideoEncoder: ${picked.codecKind} ${evenW}x${evenH} @ ${this.options.fps}fps ${this.options.bitrateKbps}kbps`,
    );
  }

  private startVideoPump(videoTrack: MediaStreamTrack): void {
    this.captureRunning = true;
    const TrackProcessorCtor = (window as unknown as { MediaStreamTrackProcessor?: any })
      .MediaStreamTrackProcessor;

    if (typeof TrackProcessorCtor === 'function') {
      const processor = new TrackProcessorCtor({ track: videoTrack });
      const reader = processor.readable.getReader();
      let frameCounter = 0;

      const loop = async () => {
        try {
          while (this.captureRunning && !this.stopped) {
            const { value: frame, done } = await reader.read();
            if (done || !frame) break;
            try {
              await this.encodeCapturedFrame(frame, frameCounter++);
            } finally {
              frame.close();
            }
          }
        } catch {
          // track ended or reader closed
        } finally {
          try {
            reader.releaseLock();
          } catch {}
        }
      };
      void loop();
      return;
    }

    // Fallback for browsers without MediaStreamTrackProcessor: hidden <video> + rAF -> VideoFrame
    const video = document.createElement('video');
    video.srcObject = new MediaStream([videoTrack]);
    video.muted = true;
    video.playsInline = true;
    this.hiddenVideoEl = video;
    void video.play().catch(() => {});

    let frameCounter = 0;
    let lastPushAt = 0;
    const tick = () => {
      if (!this.captureRunning || this.stopped) return;
      const now = performance.now();
      const minInterval = 1000 / Math.max(5, Math.min(60, this.options.fps));
      if (video.readyState >= 2 && now - lastPushAt >= minInterval * 0.85) {
        lastPushAt = now;
        try {
          const vf = new VideoFrame(video, { timestamp: Math.round(now * 1000) });
          void this.encodeCapturedFrame(vf, frameCounter++).finally(() => vf.close());
        } catch {
          // ignore transient frame error
        }
      }
      this.captureRafId = requestAnimationFrame(tick);
    };
    this.captureRafId = requestAnimationFrame(tick);
  }

  private async encodeCapturedFrame(frame: VideoFrame, frameCounter: number): Promise<void> {
    if (!this.videoEncoder || this.videoEncoder.state !== 'configured') return;
    if (!this.hasAuthenticatedViewer()) return;
    if (this.videoEncoder.encodeQueueSize > 3) return;

    const fw = Math.max(320, Math.floor(frame.displayWidth / 2) * 2);
    const fh = Math.max(240, Math.floor(frame.displayHeight / 2) * 2);
    if (fw !== this.encodedWidth || fh !== this.encodedHeight) {
      await this.configureVideoEncoder(fw, fh);
    }

    const keyInterval = Math.max(30, this.options.fps * 2);
    const keyFrame = this.forceNextKeyFrame || frameCounter % keyInterval === 0;
    if (keyFrame) this.forceNextKeyFrame = false;

    try {
      this.videoEncoder.encode(frame, { keyFrame });
    } catch (err) {
      rwcLog.warn('share-host', 'encode() skipped frame', err);
    }
  }

  private async initAndPumpAudio(audioTrack: MediaStreamTrack): Promise<void> {
    const TrackProcessorCtor = (window as unknown as { MediaStreamTrackProcessor?: any })
      .MediaStreamTrackProcessor;
    if (typeof TrackProcessorCtor !== 'function') return;

    try {
      const cfg: AudioEncoderConfig = {
        codec: 'opus',
        sampleRate: 48000,
        numberOfChannels: 2,
        bitrate: 128_000,
      };
      const support = await AudioEncoder.isConfigSupported(cfg);
      if (!support.supported) return;

      this.audioEncoder = new AudioEncoder({
        output: (chunk) => {
          if (this.stopped || !this.hasAuthenticatedViewer()) return;
          const data = new Uint8Array(chunk.byteLength);
          chunk.copyTo(data);
          this.broadcastToAuthenticated({ audio_frame: { data } }, data.length);
        },
        error: () => {},
      });
      this.audioEncoder.configure(cfg);
      this.audioActive = true;

      const processor = new TrackProcessorCtor({ track: audioTrack });
      const reader = processor.readable.getReader();
      while (this.captureRunning && !this.stopped) {
        const { value: audioData, done } = await reader.read();
        if (done || !audioData) break;
        try {
          if (this.audioEncoder && this.audioEncoder.state === 'configured' && this.hasAuthenticatedViewer()) {
            this.audioEncoder.encode(audioData);
          }
        } finally {
          audioData.close();
        }
      }
    } catch {
      this.audioActive = false;
    }
  }
}
