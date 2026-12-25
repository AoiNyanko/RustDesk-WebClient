export type ThemeMode = 'dark' | 'light';

export type NavTab = 'connect' | 'share' | 'online' | 'addressbook' | 'settings';

export type WorkspaceLayout = 'modern' | 'classic-pc' | 'classic-pc-full';

export type PcSessionMenuStyle = 'pc-list' | 'web-chips';

export type HudStyle = 'glass' | 'pc-passthrough';

export type AudioQualityPref =
  | 'follow'
  | 'legacy'
  | 'opus-low'
  | 'opus-medium'
  | 'opus-high'
  | 'opus-max';

export type GameMouseBackendPref = 'auto' | 'zako' | 'gvinput' | 'uuycinput' | 'sendinput';

export type GameKeyboardBackendPref = 'auto' | 'gvinput' | 'uuycinput' | 'sendinput';

export interface BrowserIdentity {
  id: string;
  createdAt: number;
}

export interface HostInputBackends {
  zako: string;
  gvinput: string;
  uuycinput: string;
  sendinput: string;
  host_mouse_pref: string;
  host_keyboard_pref: string;
  active_mouse_backend: string;
  active_keyboard_backend: string;
  vhid_status: string;
}

export interface HostVirtualDisplayInfo {
  iddImpl: 'amyuni_idd' | 'rustdesk_idd' | '';
  amyuniCount: number;
  rustdeskIndices: number[];
  supported: boolean;
}

export interface ChatMessageItem {
  id: string;
  from: 'me' | 'peer';
  text: string;
  timestamp: number;
}

export interface WindowsSessionItem {
  sid: number;
  name: string;
}

export interface WindowsSessionsInfo {
  sessions: WindowsSessionItem[];
  currentSid: number;
}

export type TransportPreference = 'auto' | 'webrtc' | 'ws';

export type CodecPreference = 'auto' | 'av1' | 'h265' | 'h264' | 'vp9';

export type QualityPreset = 'balanced' | 'best' | 'low';

export type QualitySelection = QualityPreset | 'custom';

export type ActiveRouteKind =
  | 'connecting'
  | 'webrtc-p2p'
  | 'webrtc-relay'
  | 'wss-relay'
  | 'disconnected';

export interface UserProfile {
  name: string;
  email?: string;
  isAdmin: boolean;
  token: string;
  avatar?: string;
}

export interface ServerConfig {
  idServer: string;
  relayServer: string;
  apiServer: string;
  key: string;
  wsHost: string;
}

export interface PeerItem {
  id: string;
  hostname?: string;
  username?: string;
  os?: string;
  alias?: string;
  ip?: string;
  version?: string;
  online: boolean;
  lastOnline?: string;
  groupName?: string;
  tags?: string[];
  source: 'admin-all' | 'user-peers' | 'addressbook';
}

export interface HistoryEntry {
  id: string;
  alias?: string;
  comment?: string;
  hostname?: string;
  username?: string;
  platform?: string;
  lastConnectedAt: number;
  lastRoute?: ActiveRouteKind;
  connectCount: number;
}

export interface SessionMetrics {
  route: ActiveRouteKind;
  codec: string;
  width: number;
  height: number;
  fps: number;
  bitrateKbps: number;
  rttMs: number;
  relayHost?: string;
  encoderFps?: number;
  targetBitrateKbps?: number;
  referenceBitrateKbps?: number;
  hostCodec?: string;
  lossPercent?: number;
  decodeQueueSize?: number;
}

export interface RemoteClipboardPayload {
  kind: 'text' | 'image';
  text?: string;
  imageUrl?: string;
  imageBytes?: Uint8Array;
  updatedAt: number;
}

export interface ConnectTarget {
  id: string;
  alias?: string;
  password?: string;
  rememberPassword?: boolean;
  shareToken?: string;
  transport: TransportPreference;
}
