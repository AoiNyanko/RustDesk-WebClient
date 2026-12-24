import type {
  AudioQualityPref,
  BrowserIdentity,
  CodecPreference,
  GameKeyboardBackendPref,
  GameMouseBackendPref,
  HudStyle,
  PcSessionMenuStyle,
  QualitySelection,
  WorkspaceLayout,
} from '@/types';

export type TouchInputMode = 'direct' | 'native' | 'trackpad';

export const MIN_CUSTOM_BITRATE_KBPS = 200;
export const MAX_CUSTOM_BITRATE_KBPS = 150000;

/**
 * Computes the default reference bitrate (60% of target, snapped to 50/100 kb/s steps),
 * matching the native Flutter client's `defaultReferenceBitrate` logic.
 */
export function computeDefaultReferenceBitrate(targetKbps: number): number {
  const clamped = Math.max(
    MIN_CUSTOM_BITRATE_KBPS,
    Math.min(MAX_CUSTOM_BITRATE_KBPS, Math.round(targetKbps)),
  );
  const raw = Math.round(clamped * 0.6);
  const step = raw < 1000 ? 50 : 100;
  const snapped = Math.round(raw / step) * step;
  return Math.max(MIN_CUSTOM_BITRATE_KBPS, Math.min(clamped, snapped));
}

export interface CustomVideoPolicyPrefs {
  targetBitrateKbps: number;
  referenceBitrateKbps: number;
  followTargetBitrate: boolean;
  minFps: number;
  maxFps: number;
  unlockHighFps: boolean;
}

export interface ToolbarPinPrefs {
  fileTransfer: boolean;
  terminal: boolean;
  chat: boolean;
  pointerLock: boolean;
  gameMouse: boolean;
  blockInput: boolean;
  refresh: boolean;
  touchMode: boolean;
  keyboard: boolean;
}

export interface PeerSessionPrefs {
  preferI444?: boolean;
  showRemoteCursor?: boolean;
  showMyCursor?: boolean;
  viewOnly?: boolean;
  reverseMouseWheel?: boolean;
  audioQuality?: AudioQualityPref;
  quality?: QualitySelection;
  customVideoPolicy?: CustomVideoPolicyPrefs;
  codecPreference?: CodecPreference;
  gameMouseBackend?: GameMouseBackendPref;
  gameKeyboardBackend?: GameKeyboardBackendPref;
}

export interface WebClientPreferences {
  appendWebClientSuffix: boolean;
  autoClipboardSync: boolean;
  defaultTouchMode: TouchInputMode;
  defaultQuality: QualitySelection;
  customVideoPolicy: CustomVideoPolicyPrefs;
  defaultPreferI444: boolean;
  defaultShowRemoteCursor: boolean;
  defaultShowMyCursor: boolean;
  defaultViewOnly: boolean;
  defaultReverseMouseWheel: boolean;
  defaultAudioQuality: AudioQualityPref;
  defaultGameMouseBackend: GameMouseBackendPref;
  defaultGameKeyboardBackend: GameKeyboardBackendPref;
  toolbarPins: ToolbarPinPrefs;
  /** 0 = hidden, 5..18 = cap quick-connect recent pills count on Connect page (default 5). Does not hide history cards below. */
  recentHistoryLimit: number;
  workspaceLayout: WorkspaceLayout;
  pcSessionMenuStyle: PcSessionMenuStyle;
  hudStyle: HudStyle;
}

const PREFS_KEY = 'rwc_preferences_v1';
const SAVED_PW_KEY = 'rwc_saved_passwords_v1';
const IDENTITY_KEY = 'rwc_browser_identity_v1';
const PEER_PREFS_KEY = 'rwc_peer_prefs_v1';

const DEFAULT_CUSTOM_POLICY: CustomVideoPolicyPrefs = {
  targetBitrateKbps: 6000,
  referenceBitrateKbps: 3600,
  followTargetBitrate: true,
  minFps: 15,
  maxFps: 60,
  unlockHighFps: false,
};

const DEFAULT_TOOLBAR_PINS: ToolbarPinPrefs = {
  fileTransfer: false,
  terminal: false,
  chat: true,
  pointerLock: false,
  gameMouse: false,
  blockInput: false,
  refresh: false,
  touchMode: false,
  keyboard: false,
};

const DEFAULT_PREFS: WebClientPreferences = {
  appendWebClientSuffix: true,
  autoClipboardSync: false,
  defaultTouchMode: 'direct',
  defaultQuality: 'balanced',
  customVideoPolicy: { ...DEFAULT_CUSTOM_POLICY },
  defaultPreferI444: false,
  defaultShowRemoteCursor: true,
  defaultShowMyCursor: false,
  defaultViewOnly: false,
  defaultReverseMouseWheel: false,
  defaultAudioQuality: 'follow',
  defaultGameMouseBackend: 'auto',
  defaultGameKeyboardBackend: 'auto',
  toolbarPins: { ...DEFAULT_TOOLBAR_PINS },
  recentHistoryLimit: 5,
  workspaceLayout: 'modern',
  pcSessionMenuStyle: 'pc-list',
  hudStyle: 'glass',
};

function parseAudioQualityPref(v: unknown, fallback: AudioQualityPref): AudioQualityPref {
  return v === 'follow' ||
    v === 'legacy' ||
    v === 'opus-low' ||
    v === 'opus-medium' ||
    v === 'opus-high' ||
    v === 'opus-max'
    ? v
    : fallback;
}

function parseGameMouseBackend(v: unknown, fallback: GameMouseBackendPref): GameMouseBackendPref {
  return v === 'auto' || v === 'zako' || v === 'gvinput' || v === 'uuycinput' || v === 'sendinput'
    ? v
    : fallback;
}

function parseGameKeyboardBackend(
  v: unknown,
  fallback: GameKeyboardBackendPref,
): GameKeyboardBackendPref {
  return v === 'auto' || v === 'gvinput' || v === 'uuycinput' || v === 'sendinput' ? v : fallback;
}

function normalizeCustomPolicy(cp: any): CustomVideoPolicyPrefs {
  const rawTarget = Number(cp?.targetBitrateKbps) || DEFAULT_CUSTOM_POLICY.targetBitrateKbps;
  const target = Math.max(
    MIN_CUSTOM_BITRATE_KBPS,
    Math.min(MAX_CUSTOM_BITRATE_KBPS, Math.round(rawTarget)),
  );
  const follow = typeof cp?.followTargetBitrate === 'boolean' ? cp.followTargetBitrate : true;
  const ref = follow
    ? computeDefaultReferenceBitrate(target)
    : Math.max(
        MIN_CUSTOM_BITRATE_KBPS,
        Math.min(
          target,
          Math.round(Number(cp?.referenceBitrateKbps) || computeDefaultReferenceBitrate(target)),
        ),
      );
  const minFps = Math.max(
    5,
    Math.min(240, Math.round(Number(cp?.minFps) || DEFAULT_CUSTOM_POLICY.minFps)),
  );
  const maxFps = Math.max(
    minFps,
    Math.min(240, Math.round(Number(cp?.maxFps) || DEFAULT_CUSTOM_POLICY.maxFps)),
  );
  return {
    targetBitrateKbps: target,
    referenceBitrateKbps: ref,
    followTargetBitrate: follow,
    minFps,
    maxFps,
    unlockHighFps: Boolean(cp?.unlockHighFps),
  };
}

export function loadPreferences(): WebClientPreferences {
  try {
    const raw = localStorage.getItem(PREFS_KEY);
    if (!raw) {
      return {
        ...DEFAULT_PREFS,
        customVideoPolicy: { ...DEFAULT_CUSTOM_POLICY },
        toolbarPins: { ...DEFAULT_TOOLBAR_PINS },
      };
    }
    const parsed = JSON.parse(raw);
    const cp = parsed.customVideoPolicy || {};
    const tp = parsed.toolbarPins || {};
    const rawTarget = Number(cp.targetBitrateKbps) || DEFAULT_CUSTOM_POLICY.targetBitrateKbps;
    const target = Math.max(
      MIN_CUSTOM_BITRATE_KBPS,
      Math.min(MAX_CUSTOM_BITRATE_KBPS, Math.round(rawTarget)),
    );
    const follow = typeof cp.followTargetBitrate === 'boolean' ? cp.followTargetBitrate : true;
    const ref = follow
      ? computeDefaultReferenceBitrate(target)
      : Math.max(
          MIN_CUSTOM_BITRATE_KBPS,
          Math.min(target, Math.round(Number(cp.referenceBitrateKbps) || computeDefaultReferenceBitrate(target))),
        );
    const minFps = Math.max(5, Math.min(240, Math.round(Number(cp.minFps) || DEFAULT_CUSTOM_POLICY.minFps)));
    const maxFps = Math.max(minFps, Math.min(240, Math.round(Number(cp.maxFps) || DEFAULT_CUSTOM_POLICY.maxFps)));
    const defaultQuality: QualitySelection =
      parsed.defaultQuality === 'best' ||
      parsed.defaultQuality === 'low' ||
      parsed.defaultQuality === 'custom' ||
      parsed.defaultQuality === 'balanced'
        ? parsed.defaultQuality
        : DEFAULT_PREFS.defaultQuality;
    return {
      appendWebClientSuffix:
        typeof parsed.appendWebClientSuffix === 'boolean'
          ? parsed.appendWebClientSuffix
          : DEFAULT_PREFS.appendWebClientSuffix,
      autoClipboardSync:
        typeof parsed.autoClipboardSync === 'boolean'
          ? parsed.autoClipboardSync
          : DEFAULT_PREFS.autoClipboardSync,
      defaultTouchMode:
        parsed.defaultTouchMode === 'trackpad' || parsed.defaultTouchMode === 'native'
          ? parsed.defaultTouchMode
          : DEFAULT_PREFS.defaultTouchMode,
      defaultQuality,
      customVideoPolicy: normalizeCustomPolicy(cp),
      defaultPreferI444:
        typeof parsed.defaultPreferI444 === 'boolean'
          ? parsed.defaultPreferI444
          : DEFAULT_PREFS.defaultPreferI444,
      defaultShowRemoteCursor:
        typeof parsed.defaultShowRemoteCursor === 'boolean'
          ? parsed.defaultShowRemoteCursor
          : DEFAULT_PREFS.defaultShowRemoteCursor,
      defaultShowMyCursor:
        typeof parsed.defaultShowMyCursor === 'boolean'
          ? parsed.defaultShowMyCursor
          : DEFAULT_PREFS.defaultShowMyCursor,
      defaultViewOnly:
        typeof parsed.defaultViewOnly === 'boolean'
          ? parsed.defaultViewOnly
          : DEFAULT_PREFS.defaultViewOnly,
      defaultReverseMouseWheel:
        typeof parsed.defaultReverseMouseWheel === 'boolean'
          ? parsed.defaultReverseMouseWheel
          : DEFAULT_PREFS.defaultReverseMouseWheel,
      defaultAudioQuality: parseAudioQualityPref(
        parsed.defaultAudioQuality,
        DEFAULT_PREFS.defaultAudioQuality,
      ),
      defaultGameMouseBackend: parseGameMouseBackend(
        parsed.defaultGameMouseBackend,
        DEFAULT_PREFS.defaultGameMouseBackend,
      ),
      defaultGameKeyboardBackend: parseGameKeyboardBackend(
        parsed.defaultGameKeyboardBackend,
        DEFAULT_PREFS.defaultGameKeyboardBackend,
      ),
      toolbarPins: {
        fileTransfer: Boolean(tp.fileTransfer),
        terminal: Boolean(tp.terminal),
        chat: typeof tp.chat === 'boolean' ? tp.chat : DEFAULT_TOOLBAR_PINS.chat,
        pointerLock: Boolean(tp.pointerLock),
        gameMouse: Boolean(tp.gameMouse),
        blockInput: Boolean(tp.blockInput),
        refresh: Boolean(tp.refresh),
        touchMode: Boolean(tp.touchMode),
        keyboard: Boolean(tp.keyboard),
      },
      recentHistoryLimit:
        typeof parsed.recentHistoryLimit === 'number' &&
        (parsed.recentHistoryLimit === 0 ||
          (parsed.recentHistoryLimit >= 5 && parsed.recentHistoryLimit <= 18))
          ? Math.round(parsed.recentHistoryLimit)
          : DEFAULT_PREFS.recentHistoryLimit,
      workspaceLayout:
        parsed.workspaceLayout === 'classic-pc' || parsed.workspaceLayout === 'classic-pc-full'
          ? parsed.workspaceLayout
          : DEFAULT_PREFS.workspaceLayout,
      pcSessionMenuStyle:
        parsed.pcSessionMenuStyle === 'web-chips' ? 'web-chips' : DEFAULT_PREFS.pcSessionMenuStyle,
      hudStyle:
        parsed.hudStyle === 'pc-passthrough' ? 'pc-passthrough' : DEFAULT_PREFS.hudStyle,
    };
  } catch {
    return {
      ...DEFAULT_PREFS,
      customVideoPolicy: { ...DEFAULT_CUSTOM_POLICY },
      toolbarPins: { ...DEFAULT_TOOLBAR_PINS },
    };
  }
}

export function savePreferences(prefs: WebClientPreferences): void {
  localStorage.setItem(PREFS_KEY, JSON.stringify(prefs));
}

function loadSavedPasswordsMap(): Record<string, string> {
  try {
    const raw = localStorage.getItem(SAVED_PW_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

export function getSavedPassword(peerId: string): string | undefined {
  const map = loadSavedPasswordsMap();
  return map[peerId.replace(/\s+/g, '')];
}

export function savePeerPassword(peerId: string, password: string): void {
  const key = peerId.replace(/\s+/g, '');
  if (!key || !password) return;
  const map = loadSavedPasswordsMap();
  map[key] = password;
  localStorage.setItem(SAVED_PW_KEY, JSON.stringify(map));
}

export function removeSavedPassword(peerId: string): void {
  const key = peerId.replace(/\s+/g, '');
  const map = loadSavedPasswordsMap();
  if (key in map) {
    delete map[key];
    localStorage.setItem(SAVED_PW_KEY, JSON.stringify(map));
  }
}

export function clearAllSavedPasswords(): void {
  localStorage.removeItem(SAVED_PW_KEY);
}

export function getSavedPasswordCount(): number {
  return Object.keys(loadSavedPasswordsMap()).length;
}

// ---------- Persistent Browser Device Identity (RustDesk-compatible 9-digit numeric ID) ----------

export function generateRandomDeviceId(): string {
  // Matches RustDesk's random 9-digit numeric device ID range [100_000_000, 999_999_999]
  const buf = new Uint32Array(1);
  if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
    crypto.getRandomValues(buf);
  } else {
    buf[0] = Math.floor(Math.random() * 0xffffffff);
  }
  const num = 100_000_000 + (buf[0] % 900_000_000);
  return String(num);
}

export function isValidDeviceId(raw: string): boolean {
  const s = raw.trim();
  return /^[A-Za-z0-9_-]{6,32}$/.test(s);
}

export function loadBrowserIdentity(): BrowserIdentity {
  try {
    const raw = localStorage.getItem(IDENTITY_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed.id === 'string' && isValidDeviceId(parsed.id)) {
        return {
          id: parsed.id.trim(),
          createdAt: typeof parsed.createdAt === 'number' ? parsed.createdAt : Date.now(),
        };
      }
    }
  } catch {
    // fall through to generate new identity
  }
  const fresh: BrowserIdentity = {
    id: generateRandomDeviceId(),
    createdAt: Date.now(),
  };
  saveBrowserIdentity(fresh);
  return fresh;
}

export function saveBrowserIdentity(identity: BrowserIdentity): void {
  localStorage.setItem(IDENTITY_KEY, JSON.stringify(identity));
}

export function regenerateBrowserIdentity(): BrowserIdentity {
  const fresh: BrowserIdentity = {
    id: generateRandomDeviceId(),
    createdAt: Date.now(),
  };
  saveBrowserIdentity(fresh);
  return fresh;
}

// ---------- Per-Peer Session Preferences (remembered per controlled device ID) ----------

function normalizePeerKey(peerId: string): string {
  return peerId.replace(/\s+/g, '');
}

function loadPeerPrefsMap(): Record<string, PeerSessionPrefs> {
  try {
    const raw = localStorage.getItem(PEER_PREFS_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

export function getPeerPrefs(peerId: string): PeerSessionPrefs {
  const key = normalizePeerKey(peerId);
  if (!key) return {};
  const map = loadPeerPrefsMap();
  const raw = map[key];
  if (!raw || typeof raw !== 'object') return {};
  const out: PeerSessionPrefs = {};
  if (typeof raw.preferI444 === 'boolean') out.preferI444 = raw.preferI444;
  if (typeof raw.showRemoteCursor === 'boolean') out.showRemoteCursor = raw.showRemoteCursor;
  if (typeof raw.showMyCursor === 'boolean') out.showMyCursor = raw.showMyCursor;
  if (typeof raw.viewOnly === 'boolean') out.viewOnly = raw.viewOnly;
  if (typeof raw.reverseMouseWheel === 'boolean') out.reverseMouseWheel = raw.reverseMouseWheel;
  if (raw.audioQuality !== undefined) {
    out.audioQuality = parseAudioQualityPref(raw.audioQuality, 'follow');
  }
  if (
    raw.quality === 'balanced' ||
    raw.quality === 'best' ||
    raw.quality === 'low' ||
    raw.quality === 'custom'
  ) {
    out.quality = raw.quality;
  }
  if (raw.customVideoPolicy && typeof raw.customVideoPolicy === 'object') {
    out.customVideoPolicy = normalizeCustomPolicy(raw.customVideoPolicy);
  }
  if (
    raw.codecPreference === 'auto' ||
    raw.codecPreference === 'av1' ||
    raw.codecPreference === 'h265' ||
    raw.codecPreference === 'h264' ||
    raw.codecPreference === 'vp9'
  ) {
    out.codecPreference = raw.codecPreference;
  }
  if (raw.gameMouseBackend !== undefined) {
    out.gameMouseBackend = parseGameMouseBackend(raw.gameMouseBackend, 'auto');
  }
  if (raw.gameKeyboardBackend !== undefined) {
    out.gameKeyboardBackend = parseGameKeyboardBackend(raw.gameKeyboardBackend, 'auto');
  }
  return out;
}

export function updatePeerPrefs(peerId: string, patch: Partial<PeerSessionPrefs>): PeerSessionPrefs {
  const key = normalizePeerKey(peerId);
  if (!key) return {};
  const map = loadPeerPrefsMap();
  const next: PeerSessionPrefs = {
    ...(map[key] || {}),
    ...patch,
  };
  map[key] = next;
  localStorage.setItem(PEER_PREFS_KEY, JSON.stringify(map));
  return next;
}

export interface EffectiveSessionPrefs {
  preferI444: boolean;
  showRemoteCursor: boolean;
  showMyCursor: boolean;
  viewOnly: boolean;
  reverseMouseWheel: boolean;
  audioQuality: AudioQualityPref;
  quality: QualitySelection;
  customVideoPolicy: CustomVideoPolicyPrefs;
  codecPreference: CodecPreference;
  gameMouseBackend: GameMouseBackendPref;
  gameKeyboardBackend: GameKeyboardBackendPref;
}

export function resolveEffectiveSessionPrefs(
  peerId: string,
  globalPrefs: WebClientPreferences,
): EffectiveSessionPrefs {
  const peer = getPeerPrefs(peerId);
  return {
    preferI444: peer.preferI444 ?? globalPrefs.defaultPreferI444,
    showRemoteCursor: peer.showRemoteCursor ?? globalPrefs.defaultShowRemoteCursor,
    showMyCursor: peer.showMyCursor ?? globalPrefs.defaultShowMyCursor,
    viewOnly: peer.viewOnly ?? globalPrefs.defaultViewOnly,
    reverseMouseWheel: peer.reverseMouseWheel ?? globalPrefs.defaultReverseMouseWheel,
    audioQuality: peer.audioQuality ?? globalPrefs.defaultAudioQuality,
    quality: peer.quality ?? globalPrefs.defaultQuality,
    customVideoPolicy: peer.customVideoPolicy
      ? normalizeCustomPolicy(peer.customVideoPolicy)
      : { ...globalPrefs.customVideoPolicy },
    codecPreference: peer.codecPreference ?? 'auto',
    gameMouseBackend: peer.gameMouseBackend ?? globalPrefs.defaultGameMouseBackend,
    gameKeyboardBackend: peer.gameKeyboardBackend ?? globalPrefs.defaultGameKeyboardBackend,
  };
}

// ---------- Browser Identity & Preferences Import / Export ----------

export interface BrowserIdentityExportBundle {
  schema: 'rustdesk-webclient-identity-v1';
  exportedAt: number;
  identity: BrowserIdentity;
  preferences?: WebClientPreferences;
  peerPrefs?: Record<string, PeerSessionPrefs>;
}

export function exportBrowserIdentityBundle(includePrefs = true): string {
  const bundle: BrowserIdentityExportBundle = {
    schema: 'rustdesk-webclient-identity-v1',
    exportedAt: Date.now(),
    identity: loadBrowserIdentity(),
    ...(includePrefs
      ? {
          preferences: loadPreferences(),
          peerPrefs: loadPeerPrefsMap(),
        }
      : {}),
  };
  return JSON.stringify(bundle, null, 2);
}

export function importBrowserIdentityBundle(rawJson: string): {
  identity: BrowserIdentity;
  preferences?: WebClientPreferences;
  importedPeerCount: number;
} {
  const parsed = JSON.parse(rawJson);
  if (!parsed || typeof parsed !== 'object') {
    throw new Error('Invalid JSON object');
  }
  const rawId =
    typeof parsed.identity?.id === 'string'
      ? parsed.identity.id
      : typeof parsed.id === 'string'
        ? parsed.id
        : '';
  if (!isValidDeviceId(rawId)) {
    throw new Error('Invalid or missing device ID (6-32 alphanumeric characters)');
  }
  const identity: BrowserIdentity = {
    id: rawId.trim(),
    createdAt:
      typeof parsed.identity?.createdAt === 'number' ? parsed.identity.createdAt : Date.now(),
  };
  saveBrowserIdentity(identity);

  let nextPrefs: WebClientPreferences | undefined;
  if (parsed.preferences && typeof parsed.preferences === 'object') {
    localStorage.setItem(PREFS_KEY, JSON.stringify(parsed.preferences));
    nextPrefs = loadPreferences();
  }

  let importedPeerCount = 0;
  if (parsed.peerPrefs && typeof parsed.peerPrefs === 'object') {
    const existing = loadPeerPrefsMap();
    for (const [k, v] of Object.entries(parsed.peerPrefs)) {
      const cleanKey = normalizePeerKey(k);
      if (cleanKey && v && typeof v === 'object') {
        existing[cleanKey] = { ...(existing[cleanKey] || {}), ...(v as PeerSessionPrefs) };
        importedPeerCount += 1;
      }
    }
    localStorage.setItem(PEER_PREFS_KEY, JSON.stringify(existing));
  }

  return { identity, preferences: nextPrefs, importedPeerCount };
}
