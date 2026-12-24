import { decompress as zstdDecompress } from 'fzstd';
import type { ConnectTarget, ServerConfig, WindowsSessionsInfo } from '@/types';
import { buildWsUrl } from '@/services/config';
import { rwcLog } from '@/services/logger';
import { loadBrowserIdentity } from '@/services/preferences';
import {
  decodeIdPk,
  decodeMessage,
  decodeRendezvous,
  encodeMessage,
  encodeRendezvous,
} from './codec';
import {
  computeRustDeskPasswordHash,
  createSessionKeyHandshake,
  openSignedBytes,
  SodiumEncryptor,
} from './crypto';
import { BrowserWebRtcTransport } from './webrtcTransport';

export type AuxSessionMode = 'terminal' | 'file';

export interface RemoteFileEntry {
  entryType: number; // 1=Dir, 2=DirLink, 3=DirDrive, 4=File, 5=FileLink
  name: string;
  isHidden: boolean;
  size: number;
  modifiedTime: number;
}

export interface AuxSessionCallbacks {
  onStatus?: (status: string) => void;
  onAuthenticated?: () => void;
  onError?: (err: string) => void;
  onClosed?: (reason: string) => void;
  onWindowsSessions?: (info: WindowsSessionsInfo) => void;
  onSessionSwitchReconnect?: (sid: number) => void;
  // Terminal events
  onTerminalOpened?: (terminalId: number, success: boolean, message: string, pid: number) => void;
  onTerminalData?: (terminalId: number, data: Uint8Array) => void;
  onTerminalClosed?: (terminalId: number, exitCode: number) => void;
  onTerminalError?: (terminalId: number, message: string) => void;
  // File events
  onFileDir?: (id: number, path: string, entries: RemoteFileEntry[]) => void;
  onFileDigest?: (id: number, fileNum: number, fileSize: number, isUpload: boolean, isIdentical: boolean) => void;
  onFileBlock?: (id: number, fileNum: number, data: Uint8Array, blkId: number) => void;
  onFileDone?: (id: number, fileNum: number) => void;
  onFileError?: (id: number, error: string, fileNum: number) => void;
}

const WEBRTC_RACE_TIMEOUT_MS = 4000;

function generateUuid(): string {
  if (typeof crypto !== 'undefined' && crypto.randomUUID) {
    return crypto.randomUUID();
  }
  return `${Date.now()}-${Math.random().toString(16).slice(2)}-${Math.random().toString(16).slice(2)}`;
}

/**
 * Companion RustDesk session for multiplexed multi-PTY Terminal (`LoginRequest.terminal`)
 * or File Transfer (`LoginRequest.file_transfer`). Shares the exact same signaling,
 * WebRTC/WSS transport, and Sodium E2E encryption as the primary desktop session.
 */
export class RustDeskAuxSession {
  private sigWs: WebSocket | null = null;
  private relayWs: WebSocket | null = null;
  private webrtc: BrowserWebRtcTransport | null = null;
  private activeTransport: 'none' | 'webrtc' | 'ws' = 'none';
  private encryptor: SodiumEncryptor | null = null;
  private fallbackTimer: number | null = null;
  private punchHoleRetryTimer: number | null = null;
  private punchHolePayload: Uint8Array | null = null;
  private punchHoleRetryCount = 0;
  private relayHost = '';
  private relayUuid = '';
  private webrtcSessionKey = '';
  private authenticated = false;
  private relayConnecting = false;
  private closed = false;
  private mediaRxQueue: Promise<void> = Promise.resolve();
  private pendingMessages: Record<string, any>[] = [];
  private pendingWindowsSessions: WindowsSessionsInfo | null = null;
  private switchingToSid: number | null = null;
  private switchReconnectTimer: number | null = null;

  constructor(
    private readonly mode: AuxSessionMode,
    private readonly target: ConnectTarget,
    private readonly serverConfig: ServerConfig,
    private readonly authToken: string,
    private readonly clientDisplayName: string,
    private readonly password: string,
    private readonly callbacks: AuxSessionCallbacks,
    private readonly osLogin?: { username: string; password: string },
    private selectedWindowsSid?: number,
  ) {}

  async start(): Promise<void> {
    rwcLog.info(this.mode, `Starting ${this.mode} aux session to ${this.target.id}`);
    this.callbacks.onStatus?.('正在建立连接...');
    const sigUrl = buildWsUrl(this.serverConfig.idServer, 'id', this.serverConfig);
    const ws = new WebSocket(sigUrl);
    ws.binaryType = 'arraybuffer';
    this.sigWs = ws;

    ws.onopen = () => {
      if (this.closed) return;
      rwcLog.info(this.mode, `Aux signaling WebSocket opened: ${sigUrl}`);
      void this.sendPunchHoleRequest();
    };
    ws.onmessage = (ev) => {
      if (this.closed || !(ev.data instanceof ArrayBuffer)) return;
      const bytes = new Uint8Array(ev.data);
      if (bytes.length === 0) {
        try {
          ws.send(new Uint8Array(0));
        } catch {}
        return;
      }
      void this.handleSignalingMessage(bytes);
    };
    ws.onerror = () => {
      if (!this.closed && this.activeTransport === 'none' && !this.relayConnecting) {
        this.fail('信令连接失败');
      }
    };
    ws.onclose = (ev) => {
      rwcLog.info(
        this.mode,
        `Aux signaling WebSocket closed (code=${ev.code}, transport=${this.activeTransport}, relayConnecting=${this.relayConnecting})`,
      );
      if (!this.closed && this.activeTransport === 'none' && !this.relayConnecting) {
        this.fail('信令连接已断开');
      }
    };
  }

  private async sendPunchHoleRequest(): Promise<void> {
    let webrtcOffer = '';
    const tryWebRtc = this.target.transport !== 'ws' && typeof RTCPeerConnection !== 'undefined';

    if (tryWebRtc) {
      const rtc = new BrowserWebRtcTransport({
        onOpen: () => {
          if (this.closed || this.activeTransport !== 'none') return;
          this.clearPunchHoleRetryTimer();
          this.clearFallbackTimer();
          this.activeTransport = 'webrtc';
          rwcLog.info(this.mode, `${this.mode} aux transport selected: webrtc-p2p`);
        },
        onLocalIceCandidate: (candidate, sessionKey) => {
          const sk = sessionKey || this.webrtcSessionKey;
          if (this.closed || !sk || !this.sigWs || this.sigWs.readyState !== WebSocket.OPEN) {
            return;
          }
          const msg = encodeRendezvous({
            ice_candidate: {
              id: this.target.id,
              session_key: sk,
              candidate,
            },
          });
          this.sigWs.send(msg);
        },
        onMessage: (bytes) => {
          if (this.closed || this.activeTransport !== 'webrtc') return;
          this.enqueueMediaBytes(bytes);
        },
        onClose: (reason) => {
          if (this.closed) return;
          if (this.activeTransport === 'webrtc') {
            this.close(reason);
          } else if (this.relayHost && this.relayUuid) {
            this.triggerWssRelayFallback();
          }
        },
      });
      this.webrtc = rtc;
      try {
        const res = await rtc.createOfferEndpoint();
        webrtcOffer = res.endpoint;
        this.webrtcSessionKey = res.sessionKey;
      } catch {
        rtc.close();
        this.webrtc = null;
      }
    }

    if (!this.sigWs || this.sigWs.readyState !== WebSocket.OPEN) return;
    const req = encodeRendezvous({
      punch_hole_request: {
        id: this.target.id,
        nat_type: 2,
        licence_key: this.serverConfig.key || undefined,
        conn_type: this.mode === 'terminal' ? 4 : 1, // 1=FILE_TRANSFER, 4=TERMINAL
        token: this.authToken || undefined,
        version: '1.5.5',
        force_relay: this.target.transport === 'ws',
        webrtc_sdp_offer: webrtcOffer || undefined,
      },
    });
    this.sigWs.send(req);
    this.startPunchHoleRetry(req);
    rwcLog.info(this.mode, `Sent aux PunchHoleRequest (peer=${this.target.id}, webrtc=${Boolean(webrtcOffer)})`);
  }

  private startPunchHoleRetry(payload: Uint8Array): void {
    this.clearPunchHoleRetryTimer();
    this.punchHolePayload = payload;
    this.punchHoleRetryCount = 0;
    this.punchHoleRetryTimer = window.setInterval(() => {
      if (
        this.closed ||
        this.activeTransport !== 'none' ||
        this.relayConnecting ||
        !this.punchHolePayload ||
        !this.sigWs ||
        this.sigWs.readyState !== WebSocket.OPEN
      ) {
        this.clearPunchHoleRetryTimer();
        return;
      }
      if (this.punchHoleRetryCount >= 7) {
        this.clearPunchHoleRetryTimer();
        return;
      }
      this.punchHoleRetryCount += 1;
      try {
        this.sigWs.send(this.punchHolePayload);
        rwcLog.info(
          this.mode,
          `Retrying aux PunchHoleRequest #${this.punchHoleRetryCount + 1} (peer=${this.target.id})`,
        );
      } catch {
        this.clearPunchHoleRetryTimer();
      }
    }, 3000);
  }

  private clearPunchHoleRetryTimer(): void {
    if (this.punchHoleRetryTimer !== null) {
      window.clearInterval(this.punchHoleRetryTimer);
      this.punchHoleRetryTimer = null;
    }
    this.punchHolePayload = null;
    this.punchHoleRetryCount = 0;
  }

  private async handleSignalingMessage(bytes: Uint8Array): Promise<void> {
    let msg: Record<string, any>;
    try {
      msg = decodeRendezvous(bytes);
    } catch {
      return;
    }
    if (msg.punch_hole_response) {
      this.clearPunchHoleRetryTimer();
      const resp = msg.punch_hole_response;
      rwcLog.info(this.mode, 'Received aux PunchHoleResponse', {
        failure: resp.failure,
        other_failure: resp.other_failure || undefined,
        relay_server: resp.relay_server || undefined,
        hasWebRtcAnswer: Boolean(resp.webrtc_sdp_answer),
      });
      if (resp.other_failure) {
        this.fail(String(resp.other_failure));
        return;
      }
      if (typeof resp.failure === 'number' && resp.failure !== 0) {
        const failureMap: Record<number, string> = {
          2: '目标设备当前离线',
          3: '服务器 Key 校验失败 (LICENSE_MISMATCH)',
          4: '服务器授权超出限制',
        };
        this.fail(failureMap[resp.failure] || `节点不可达 (failure=${resp.failure})`);
        return;
      }
      if (
        resp.failure === 0 &&
        !resp.relay_server &&
        !resp.webrtc_sdp_answer &&
        !resp.socket_addr?.length
      ) {
        this.fail('目标设备 ID 不存在');
        return;
      }
      if (resp.relay_server) {
        this.relayHost = String(resp.relay_server);
      }
      if (resp.webrtc_sdp_answer && this.webrtc && this.target.transport !== 'ws') {
        try {
          const ok = await this.webrtc.applyAnswerEndpoint(String(resp.webrtc_sdp_answer));
          if (ok) {
            if (this.target.transport === 'auto') {
              this.scheduleWssFallback();
            }
            return;
          }
        } catch {
          // fall through to WSS relay
        }
      }
      const fallbackRelay = this.relayHost || this.serverConfig.relayServer || this.serverConfig.idServer;
      if (fallbackRelay) {
        this.relayHost = fallbackRelay;
        this.requestWssRelay(fallbackRelay);
      } else {
        this.fail('未获取到可用的中继服务器地址');
      }
      return;
    }
    if (msg.relay_response) {
      this.clearPunchHoleRetryTimer();
      const rr = msg.relay_response;
      rwcLog.info(this.mode, 'Received aux RelayResponse', {
        refuse_reason: rr.refuse_reason || undefined,
        relay_server: rr.relay_server || undefined,
        hasUuid: Boolean(rr.uuid),
        hasWebRtcAnswer: Boolean(rr.webrtc_sdp_answer),
      });
      if (rr.refuse_reason) {
        this.fail(`被控端拒绝: ${rr.refuse_reason}`);
        return;
      }
      const relayServer = String(rr.relay_server || this.relayHost || this.serverConfig.relayServer || this.serverConfig.idServer);
      const uuid = String(rr.uuid || '');
      if (relayServer) this.relayHost = relayServer;
      if (uuid) this.relayUuid = uuid;

      const answer = String(rr.webrtc_sdp_answer || '');
      if (answer && this.webrtc && this.activeTransport === 'none' && this.target.transport !== 'ws') {
        if (!this.webrtcSessionKey) this.webrtcSessionKey = uuid;
        try {
          const ok = await this.webrtc.applyAnswerEndpoint(answer);
          if (ok) {
            this.scheduleWssFallback();
            return;
          }
        } catch {
          // fall through to WSS relay
        }
      }
      if (this.relayHost && this.relayUuid && this.activeTransport === 'none' && !this.relayConnecting) {
        this.connectWssRelay(this.relayHost, this.relayUuid);
      }
      return;
    }
    if (msg.ice_candidate && this.webrtc) {
      const cand = String(msg.ice_candidate.candidate || '');
      if (cand) await this.webrtc.addRemoteIceCandidate(cand);
    }
  }

  private scheduleWssFallback(): void {
    this.clearFallbackTimer();
    this.fallbackTimer = window.setTimeout(() => {
      if (!this.closed && this.activeTransport === 'none') {
        this.triggerWssRelayFallback();
      }
    }, WEBRTC_RACE_TIMEOUT_MS);
  }

  private clearFallbackTimer(): void {
    if (this.fallbackTimer !== null) {
      window.clearTimeout(this.fallbackTimer);
      this.fallbackTimer = null;
    }
  }

  private triggerWssRelayFallback(): void {
    this.clearPunchHoleRetryTimer();
    this.clearFallbackTimer();
    this.webrtc?.close();
    this.webrtc = null;
    const host = this.relayHost || this.serverConfig.relayServer || this.serverConfig.idServer;
    if (host && !this.relayConnecting) {
      // Match session.ts: generate a fresh UUID for WSS relay fallback (never reuse the WebRTC session UUID)
      const freshUuid = generateUuid();
      this.relayHost = host;
      this.relayUuid = freshUuid;
      rwcLog.warn(this.mode, `WebRTC timed out/failed; falling back to WSS relay (host=${host})`);
      this.requestWssRelay(host, freshUuid);
      this.connectWssRelay(host, freshUuid);
    }
  }

  private requestWssRelay(relayServer: string, uuid = generateUuid()): void {
    if (!this.sigWs || this.sigWs.readyState !== WebSocket.OPEN) return;
    this.relayUuid = uuid;
    const req = encodeRendezvous({
      request_relay: {
        id: this.target.id,
        uuid,
        relay_server: relayServer,
        secure: true,
        licence_key: this.serverConfig.key || undefined,
        conn_type: this.mode === 'terminal' ? 4 : 1,
        token: this.authToken || undefined,
      },
    });
    this.sigWs.send(req);
    rwcLog.info(this.mode, `Requested aux WSS relay (host=${relayServer})`);
    if (!this.relayConnecting) {
      this.connectWssRelay(relayServer, uuid);
    }
  }

  private connectWssRelay(relayServer: string, uuid: string): void {
    if (this.closed || this.relayWs) return;
    this.relayConnecting = true;
    const wsUrl = buildWsUrl(relayServer, 'relay', this.serverConfig);
    rwcLog.info(this.mode, `Connecting aux WSS relay: ${wsUrl}`);
    const ws = new WebSocket(wsUrl);
    ws.binaryType = 'arraybuffer';
    this.relayWs = ws;
    ws.onopen = () => {
      if (this.closed) return;
      if (this.activeTransport === 'webrtc') {
        ws.close();
        return;
      }
      this.webrtc?.close();
      this.webrtc = null;
      this.activeTransport = 'ws';
      // Exact hbbr relay pairing packet matching session.ts (only uuid + licence_key)
      ws.send(
        encodeRendezvous({
          request_relay: {
            uuid,
            licence_key: this.serverConfig.key || undefined,
          },
        }),
      );
      rwcLog.info(this.mode, 'Aux WSS relay paired; waiting for SignedId handshake');
    };
    ws.onmessage = (ev) => {
      if (this.closed || this.activeTransport !== 'ws') return;
      this.enqueueMediaBytes(new Uint8Array(ev.data as ArrayBuffer));
    };
    ws.onerror = () => {
      if (!this.closed && (this.activeTransport === 'ws' || this.relayConnecting)) {
        this.fail('中继通道错误');
      }
    };
    ws.onclose = () => {
      if (!this.closed && (this.activeTransport === 'ws' || this.relayConnecting)) {
        this.close('连接已断开');
      }
    };
  }

  private enqueueMediaBytes(raw: Uint8Array): void {
    this.mediaRxQueue = this.mediaRxQueue
      .then(() => this.handleMediaBytes(raw))
      .catch((err) => {
        rwcLog.error(this.mode, 'Unhandled aux rx error', err);
      });
  }

  private async handleMediaBytes(raw: Uint8Array): Promise<void> {
    if (this.closed || raw.length <= 1) return;
    let payload = raw;
    if (this.activeTransport === 'ws' && this.encryptor) {
      try {
        payload = this.encryptor.decrypt(raw);
      } catch {
        this.fail('端到端加密解密失败');
        return;
      }
    }
    let msg: Record<string, any>;
    try {
      msg = decodeMessage(payload);
    } catch {
      return;
    }

    if (msg.signed_id?.id instanceof Uint8Array) {
      const opened = await openSignedBytes(msg.signed_id.id, this.serverConfig.key);
      const idPk = decodeIdPk(opened);
      if (this.activeTransport === 'ws' && idPk.pk.length > 0) {
        const { asymmetricValue, symmetricValue, encryptor } = await createSessionKeyHandshake(idPk.pk);
        this.relayWs?.send(
          encodeMessage({
            public_key: {
              asymmetric_value: asymmetricValue,
              symmetric_value: symmetricValue,
            },
          }),
        );
        this.encryptor = encryptor;
      } else if (this.activeTransport === 'webrtc') {
        this.sendRaw({
          public_key: {
            asymmetric_value: new Uint8Array(0),
            symmetric_value: new Uint8Array(0),
          },
        });
      }
      return;
    }

    if (msg.hash) {
      const salt = String(msg.hash.salt || '');
      const challenge = String(msg.hash.challenge || '');
      const pwdBytes = this.password
        ? await computeRustDeskPasswordHash(this.password, salt, challenge)
        : new Uint8Array(0);
      const lr: Record<string, any> = {
        username: this.target.id,
        password: pwdBytes,
        my_id: loadBrowserIdentity().id,
        my_name: this.clientDisplayName,
        my_platform: 'Web',
        version: '1.5.5',
      };
      if (this.mode === 'terminal') {
        lr.terminal = { service_id: '' };
        if (this.osLogin && this.osLogin.username.trim()) {
          lr.os_login = {
            username: this.osLogin.username.trim(),
            password: this.osLogin.password,
          };
        }
      } else {
        lr.file_transfer = { dir: '' };
      }
      this.sendRaw({ login_request: lr });
      return;
    }

    if (msg.test_delay) {
      // Echo host TestDelay keepalive immediately so host 30s SESSION_TIMEOUT never
      // disconnects idle file-transfer or terminal sessions.
      const td = msg.test_delay;
      if (!td.from_client) {
        this.sendRaw({
          test_delay: {
            time: td.time || 0,
            from_client: false,
            last_delay: td.last_delay || 0,
            target_bitrate: td.target_bitrate || 0,
          },
        });
      }
      return;
    }

    if (msg.login_response) {
      const lr = msg.login_response;
      if (lr.error) {
        this.fail(String(lr.error));
        return;
      }
      if (lr.peer_info) {
        const pi = lr.peer_info;
        this.authenticated = true;
        const rawWinSessions = Array.isArray(pi.windows_sessions?.sessions)
          ? pi.windows_sessions.sessions
              .map((s: any) => ({
                sid: Number(s?.sid ?? 0),
                name: String(s?.name || `Session ${s?.sid ?? 0}`),
              }))
              .filter((s: { sid: number; name: string }) => Number.isFinite(s.sid))
          : [];
        const currentWinSid = Number(pi.windows_sessions?.current_sid ?? 0);
        if (rawWinSessions.length > 0) {
          this.pendingWindowsSessions = {
            sessions: rawWinSessions,
            currentSid: currentWinSid,
          };
          if (this.selectedWindowsSid !== undefined && this.selectedWindowsSid === currentWinSid) {
            this.pendingWindowsSessions = null;
            this.sendRaw({ misc: { selected_sid: currentWinSid } });
          } else if (this.callbacks.onWindowsSessions) {
            this.callbacks.onStatus?.('等待选择 Windows 会话...');
            this.callbacks.onWindowsSessions(this.pendingWindowsSessions);
            return;
          } else {
            // Default to current session if caller does not present a picker (e.g. terminal)
            this.pendingWindowsSessions = null;
            this.sendRaw({ misc: { selected_sid: currentWinSid } });
          }
        }
        this.callbacks.onStatus?.('已连接');
        this.callbacks.onAuthenticated?.();
        const queued = this.pendingMessages.splice(0);
        for (const q of queued) {
          this.sendRaw(q);
        }
      }
      return;
    }

    if (msg.misc?.close_reason) {
      this.close(String(msg.misc.close_reason));
      return;
    }

    if (msg.terminal_response) {
      const tr = msg.terminal_response;
      if (tr.opened) {
        this.callbacks.onTerminalOpened?.(
          Number(tr.opened.terminal_id || 0),
          Boolean(tr.opened.success),
          String(tr.opened.message || ''),
          Number(tr.opened.pid || 0),
        );
      } else if (tr.data && tr.data.data instanceof Uint8Array) {
        let bytes = tr.data.data as Uint8Array;
        if (tr.data.compressed) {
          try {
            bytes = zstdDecompress(bytes);
          } catch {
            // fallback raw
          }
        }
        this.callbacks.onTerminalData?.(Number(tr.data.terminal_id || 0), bytes);
      } else if (tr.closed) {
        this.callbacks.onTerminalClosed?.(
          Number(tr.closed.terminal_id || 0),
          Number(tr.closed.exit_code || 0),
        );
      } else if (tr.error) {
        this.callbacks.onTerminalError?.(
          Number(tr.error.terminal_id || 0),
          String(tr.error.message || 'Terminal error'),
        );
      }
      return;
    }

    if (msg.file_response) {
      const fr = msg.file_response;
      if (fr.dir) {
        const entries: RemoteFileEntry[] = Array.isArray(fr.dir.entries)
          ? fr.dir.entries.map((e: any) => ({
              entryType: Number(e.entry_type || 0),
              name: String(e.name || ''),
              isHidden: Boolean(e.is_hidden),
              size: Number(e.size || 0),
              modifiedTime: Number(e.modified_time || 0),
            }))
          : [];
        this.callbacks.onFileDir?.(Number(fr.dir.id || 0), String(fr.dir.path || ''), entries);
      } else if (fr.digest) {
        this.callbacks.onFileDigest?.(
          Number(fr.digest.id || 0),
          Number(fr.digest.file_num || 0),
          Number(fr.digest.file_size || 0),
          Boolean(fr.digest.is_upload),
          Boolean(fr.digest.is_identical),
        );
      } else if (fr.block && fr.block.data instanceof Uint8Array) {
        let bytes = fr.block.data as Uint8Array;
        if (fr.block.compressed) {
          try {
            bytes = zstdDecompress(bytes);
          } catch {
            // fallback raw
          }
        }
        this.callbacks.onFileBlock?.(
          Number(fr.block.id || 0),
          Number(fr.block.file_num || 0),
          bytes,
          Number(fr.block.blk_id || 0),
        );
      } else if (fr.done) {
        this.callbacks.onFileDone?.(Number(fr.done.id || 0), Number(fr.done.file_num || 0));
      } else if (fr.error) {
        this.callbacks.onFileError?.(
          Number(fr.error.id || 0),
          String(fr.error.error || 'File error'),
          Number(fr.error.file_num || 0),
        );
      }
    }
  }

  private sendRaw(payload: Record<string, any>): void {
    if (this.closed) return;
    const encoded = encodeMessage(payload);
    if (this.activeTransport === 'webrtc' && this.webrtc) {
      this.webrtc.send(encoded);
    } else if (this.activeTransport === 'ws' && this.relayWs && this.relayWs.readyState === WebSocket.OPEN) {
      const out = this.encryptor ? this.encryptor.encrypt(encoded) : encoded;
      this.relayWs.send(out);
    }
  }

  private sendAuthed(payload: Record<string, any>): void {
    if (this.closed) return;
    if (!this.authenticated) {
      this.pendingMessages.push(payload);
      return;
    }
    this.sendRaw(payload);
  }

  // ---- Terminal API ----
  openTerminal(terminalId: number, rows: number, cols: number): void {
    this.sendAuthed({
      terminal_action: {
        open: { terminal_id: terminalId, rows: Math.max(8, rows), cols: Math.max(20, cols) },
      },
    });
  }

  sendTerminalData(terminalId: number, data: Uint8Array): void {
    this.sendAuthed({
      terminal_action: {
        data: { terminal_id: terminalId, data, compressed: false },
      },
    });
  }

  resizeTerminal(terminalId: number, rows: number, cols: number): void {
    this.sendAuthed({
      terminal_action: {
        resize: { terminal_id: terminalId, rows: Math.max(8, rows), cols: Math.max(20, cols) },
      },
    });
  }

  closeTerminal(terminalId: number): void {
    this.sendAuthed({
      terminal_action: {
        close: { terminal_id: terminalId },
      },
    });
  }

  // ---- File Transfer API ----
  readDir(path: string, includeHidden = true): void {
    this.sendAuthed({
      file_action: {
        read_dir: { path, include_hidden: includeHidden },
      },
    });
  }

  createDir(id: number, path: string): void {
    this.sendAuthed({
      file_action: {
        create: { id, path },
      },
    });
  }

  removeFile(id: number, path: string, isDir: boolean): void {
    if (isDir) {
      this.sendAuthed({
        file_action: {
          remove_dir: { id, path, recursive: true },
        },
      });
    } else {
      this.sendAuthed({
        file_action: {
          remove_file: { id, path, file_num: 0 },
        },
      });
    }
  }

  requestDownload(id: number, path: string): void {
    this.sendAuthed({
      file_action: {
        send: { id, path, include_hidden: true, file_num: 0, file_type: 0 },
      },
    });
  }

  confirmDownload(id: number, fileNum: number, offsetBlk = 0): void {
    this.sendAuthed({
      file_action: {
        send_confirm: { id, file_num: fileNum, offset_blk: offsetBlk },
      },
    });
  }

  startUpload(id: number, remotePath: string, fileName: string, size: number, modifiedSec: number): void {
    this.sendAuthed({
      file_action: {
        receive: {
          id,
          path: remotePath,
          files: [
            {
              entry_type: 4, // FileType.File
              name: fileName,
              is_hidden: false,
              size,
              modified_time: modifiedSec,
            },
          ],
          file_num: 0,
          total_size: size,
        },
      },
    });
  }

  sendFileBlock(id: number, fileNum: number, data: Uint8Array, blkId: number): void {
    this.sendAuthed({
      file_response: {
        block: { id, file_num: fileNum, data, compressed: false, blk_id: blkId },
      },
    });
  }

  sendFileDone(id: number, fileNum: number): void {
    this.sendAuthed({
      file_response: {
        done: { id, file_num: fileNum },
      },
    });
  }

  selectWindowsSession(sid: number): void {
    if (!this.authenticated || this.closed) return;
    this.selectedWindowsSid = sid;
    const currentSid = this.pendingWindowsSessions?.currentSid;
    this.sendRaw({ misc: { selected_sid: sid } });
    this.pendingWindowsSessions = null;
    if (currentSid === undefined || sid === currentSid) {
      this.callbacks.onStatus?.('已连接');
      this.callbacks.onAuthenticated?.();
      const queued = this.pendingMessages.splice(0);
      for (const q of queued) {
        this.sendRaw(q);
      }
      return;
    }
    this.switchingToSid = sid;
    this.callbacks.onStatus?.(`正在切换到 Windows 会话 #${sid}...`);
    if (this.switchReconnectTimer !== null) {
      window.clearTimeout(this.switchReconnectTimer);
    }
    this.switchReconnectTimer = window.setTimeout(() => {
      if (!this.closed && this.switchingToSid === sid) {
        this.close(`切换到 Windows 会话 #${sid}`);
      }
    }, 2500);
  }

  private fail(message: string): void {
    rwcLog.error(this.mode, `Aux session failed: ${message}`);
    this.callbacks.onError?.(message);
    this.close(message);
  }

  close(reason = '会话已关闭'): void {
    if (this.closed) return;
    this.closed = true;
    const switchTargetSid = this.switchingToSid;
    this.switchingToSid = null;
    if (this.switchReconnectTimer !== null) {
      window.clearTimeout(this.switchReconnectTimer);
      this.switchReconnectTimer = null;
    }
    this.clearPunchHoleRetryTimer();
    this.clearFallbackTimer();
    this.webrtc?.close();
    try {
      this.sigWs?.close();
    } catch {}
    try {
      this.relayWs?.close();
    } catch {}
    if (switchTargetSid !== null && this.callbacks.onSessionSwitchReconnect) {
      this.callbacks.onSessionSwitchReconnect(switchTargetSid);
      return;
    }
    this.callbacks.onClosed?.(reason);
  }
}
