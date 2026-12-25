import React, { useEffect, useRef, useState } from 'react';
import {
  Activity,
  ArrowUpDown,
  Ban,
  Check,
  CheckCircle2,
  CheckSquare,
  ChevronDown,
  ChevronRight,
  ChevronUp,
  Circle,
  Clipboard,
  Crosshair,
  Eye,
  Fingerprint,
  FolderOpen,
  Gamepad2,
  Globe,
  Hand,
  Keyboard,
  Maximize2,
  MessageSquare,
  Minimize2,
  Minus,
  Monitor,
  MousePointer2,
  Palette,
  Plus,
  Power,
  RefreshCw,
  RotateCcw,
  Send,
  ShieldAlert,
  SlidersHorizontal,
  Square,
  TerminalSquare,
  Trash2,
  Users,
  Volume2,
  VolumeX,
  X,
} from 'lucide-react';
import type {
  ActiveRouteKind,
  AudioQualityPref,
  ChatMessageItem,
  CodecPreference,
  ConnectTarget,
  GameKeyboardBackendPref,
  GameMouseBackendPref,
  HostInputBackends,
  HostVirtualDisplayInfo,
  QualityPreset,
  QualitySelection,
  RemoteClipboardPayload,
  ServerConfig,
  SessionMetrics,
  TransportPreference,
  WindowsSessionsInfo,
} from '@/types';
import type { I18nKey } from '@/i18n';
import { rwcLog } from '@/services/logger';
import {
  type CustomVideoPolicyPrefs,
  MAX_CUSTOM_BITRATE_KBPS,
  MIN_CUSTOM_BITRATE_KBPS,
  type TouchInputMode,
  type WebClientPreferences,
  computeDefaultReferenceBitrate,
  getSavedPassword,
  removeSavedPassword,
  resolveEffectiveSessionPrefs,
  savePeerPassword,
  savePreferences,
  updatePeerPrefs,
} from '@/services/preferences';
import { mapBrowserKeyEvent } from '@/protocol/keymap';
import {
  type AudioQualityStatus,
  type AuthPromptState,
  type DisplaySummary,
  type PolicyReplyInfo,
  type RemoteCursorShape,
  RustDeskWebSession,
  legacyBitratePercentForKbps,
} from '@/protocol/session';
import { KvmClipboardDialog } from './KvmClipboardDialog';
import { FileTransferPanel } from './FileTransferPanel';

function extractPointerModifiers(e: {
  ctrlKey?: boolean;
  altKey?: boolean;
  shiftKey?: boolean;
  metaKey?: boolean;
}): number[] {
  const mods: number[] = [];
  if (e.ctrlKey) mods.push(4); // ControlKey.Control
  if (e.altKey) mods.push(1); // ControlKey.Alt
  if (e.shiftKey) mods.push(29); // ControlKey.Shift
  if (e.metaKey) mods.push(23); // ControlKey.Meta
  return mods;
}

function getAudioTiers(t: Record<I18nKey, string>) {
  return [
    { key: 'follow', label: t.audioFollowHost, detail: t.audioFollowHostDetail },
    { key: 'legacy', label: t.audioLegacy, detail: '24/48 kHz · Linear · Opus LowDelay · ~64 kbps · 10 ms' },
    { key: 'opus-low', label: t.audioOpusLow, detail: '48 kHz · Sinc · Opus LowDelay · 96 kbps · 20 ms' },
    { key: 'opus-medium', label: t.audioOpusMedium, detail: '48 kHz · Sinc · Opus Audio · 192 kbps · 20 ms' },
    { key: 'opus-high', label: t.audioOpusHigh, detail: '48 kHz · Sinc · Opus Audio (High) · 384 kbps · 20 ms' },
    { key: 'opus-max', label: t.audioOpusMax, detail: '48 kHz · Sinc · Opus Audio (High) · 510 kbps · 20 ms' },
  ] as const;
}

function formatAudioStatusLine(st: AudioQualityStatus | null, t: Record<I18nKey, string>): string {
  if (!st) return '';
  const tiers = getAudioTiers(t);
  const eff = tiers.find((x) => x.key === st.effective_tier)?.label || st.effective_tier;
  const inHz = st.input_sample_rate || 0;
  const outHz = st.encode_sample_rate || 48000;
  const fmtKhz = (hz: number) => (hz % 1000 === 0 ? `${hz / 1000} kHz` : `${(hz / 1000).toFixed(1)} kHz`);
  const ratePart =
    st.running && inHz > 0
      ? inHz === outHz
        ? `${fmtKhz(outHz)}`
        : `${fmtKhz(inHz)}→${fmtKhz(outHz)} ${st.resampler === 'linear' ? 'Linear' : 'Sinc'}`
      : `${fmtKhz(outHz)} · ${st.resampler === 'linear' ? 'Linear' : 'Sinc'}`;
  const note = st.upgraded_by_host ? t.audioUpgradedByHostNote : '';
  return `${t.audioEffectivePrefix}${eff} · ${ratePart} · ${st.bitrate_kbps || 192} kbps${note}`;
}

interface RemoteSessionViewProps {
  t: Record<I18nKey, string>;
  target: ConnectTarget;
  serverConfig: ServerConfig;
  authToken: string;
  clientDisplayName: string;
  preferences: WebClientPreferences;
  onRouteResolved: (
    route: ActiveRouteKind,
    meta?: { hostname?: string; username?: string; platform?: string },
  ) => void;
  onHotSwitchTransport: (next: TransportPreference) => void;
  onOpenTerminal: (target: ConnectTarget, password: string, titlePrefix?: string) => void;
  onExit: () => void;
}

export const RemoteSessionView: React.FC<RemoteSessionViewProps> = ({
  t,
  target,
  serverConfig,
  authToken,
  clientDisplayName,
  preferences,
  onRouteResolved,
  onHotSwitchTransport,
  onOpenTerminal,
  onExit,
}) => {
  const viewportRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const imeInputRef = useRef<HTMLInputElement | null>(null);
  const imeComposingRef = useRef(false);
  const sessionRef = useRef<RustDeskWebSession | null>(null);

  const [statusText, setStatusText] = useState(t.connecting);
  const [route, setRoute] = useState<ActiveRouteKind>('connecting');
  const [connected, setConnected] = useState(false);
  const [errorText, setErrorText] = useState<string | null>(null);
  const [remoteClosedReason, setRemoteClosedReason] = useState<string | null>(null);
  const [authState, setAuthState] = useState<AuthPromptState | null>(null);
  const [passwordInput, setPasswordInput] = useState('');
  const [rememberPassword, setRememberPassword] = useState(true);
  const pendingPasswordRef = useRef<string>('');

  const [showHud, setShowHud] = useState(true);
  const [showMenu, setShowMenu] = useState(false);
  const [menuTab, setMenuTab] = useState<'video' | 'control'>('video');
  const [showAudioDropdown, setShowAudioDropdown] = useState(false);
  const [capsuleCollapsed, setCapsuleCollapsed] = useState(false);
  const [showAdvancedVideo, setShowAdvancedVideo] = useState(false);
  const [pcBarCollapsed, setPcBarCollapsed] = useState(false);
  const [pcDropdown, setPcDropdown] = useState<'none' | 'display' | 'input'>('none');
  const [pcSubmenu, setPcSubmenu] = useState<
    'none' | 'quality' | 'codec' | 'audio' | 'displays' | 'virtualDisplay' | 'transport' | 'touch' | 'gameInput'
  >('none');
  const [windowsSessions, setWindowsSessions] = useState<WindowsSessionsInfo | null>(null);
  const selectedWindowsSidRef = useRef<number | undefined>(undefined);
  const isPcSessionBar =
    preferences.workspaceLayout === 'classic-pc' ||
    preferences.workspaceLayout === 'classic-pc-full';
  const isPcListMenu = isPcSessionBar && preferences.pcSessionMenuStyle === 'pc-list';
  const audioTiers = getAudioTiers(t);
  const [isTouchDevice] = useState<boolean>(() =>
    typeof window !== 'undefined' &&
    Boolean(window.matchMedia?.('(pointer: coarse)').matches || navigator.maxTouchPoints > 0),
  );
  const [showClipboard, setShowClipboard] = useState(false);
  const [unreadClip, setUnreadClip] = useState(false);
  const [remoteClip, setRemoteClip] = useState<RemoteClipboardPayload | null>(null);

  const [isFullscreen, setIsFullscreen] = useState(false);
  const [muted, setMuted] = useState(false);
  const [scaleMode, setScaleMode] = useState<'fit' | 'original'>('fit');
  const [canvasZoom, setCanvasZoom] = useState(1);
  const [canvasPan, setCanvasPan] = useState<{ x: number; y: number }>({ x: 0, y: 0 });
  const [touchMode, setTouchMode] = useState<TouchInputMode>(preferences.defaultTouchMode);
  const initialPeerPrefs = useRef(resolveEffectiveSessionPrefs(target.id, preferences)).current;
  const [codecPref, setCodecPref] = useState<CodecPreference>(initialPeerPrefs.codecPreference);
  const [qualityPref, setQualityPref] = useState<QualitySelection>(initialPeerPrefs.quality);
  const [customPolicy, setCustomPolicy] = useState<CustomVideoPolicyPrefs>(
    initialPeerPrefs.customVideoPolicy,
  );
  const [appliedCustomPolicy, setAppliedCustomPolicy] = useState<CustomVideoPolicyPrefs>(
    initialPeerPrefs.customVideoPolicy,
  );
  const customPolicyDirty =
    customPolicy.targetBitrateKbps !== appliedCustomPolicy.targetBitrateKbps ||
    customPolicy.referenceBitrateKbps !== appliedCustomPolicy.referenceBitrateKbps ||
    customPolicy.minFps !== appliedCustomPolicy.minFps ||
    customPolicy.maxFps !== appliedCustomPolicy.maxFps ||
    customPolicy.followTargetBitrate !== appliedCustomPolicy.followTargetBitrate;
  const [policyStatus, setPolicyStatus] = useState<PolicyReplyInfo | null>(null);
  const [sessionAttempt, setSessionAttempt] = useState(0);
  const [peerSupportsMultiTouch, setPeerSupportsMultiTouch] = useState(false);
  const [peerSupportsPen, setPeerSupportsPen] = useState(false);
  const [peerSupportsCustomPolicy, setPeerSupportsCustomPolicy] = useState(false);
  const [peerSupportsAudioQuality, setPeerSupportsAudioQuality] = useState(false);
  const [peerSupportsTerminal, setPeerSupportsTerminal] = useState(false);
  const [peerSupportsI444, setPeerSupportsI444] = useState(false);
  const [keyboardAllowed, setKeyboardAllowed] = useState(true);
  const [remoteCursor, setRemoteCursor] = useState<string>('default');
  const [remoteCursorShape, setRemoteCursorShape] = useState<RemoteCursorShape | null>(null);
  const remoteCursorShapeRef = useRef<RemoteCursorShape | null>(null);
  const remoteCursorPosRef = useRef<{ x: number; y: number } | null>(null);
  const pointerInsideCanvasRef = useRef<boolean>(false);
  const cursorOverlayRef = useRef<HTMLDivElement | null>(null);
  const showRemoteCursorRef = useRef<boolean>(initialPeerPrefs.showRemoteCursor);
  const pointerLockedRef = useRef<boolean>(false);
  const pointerLockEnteredAtRef = useRef<number>(0);
  const relFracRef = useRef<{ x: number; y: number }>({ x: 0, y: 0 });
  const pointerLockModeRef = useRef<'relative' | 'game'>('relative');
  const activeDisplayRef = useRef<DisplaySummary | undefined>(undefined);
  const logicalSizeRef = useRef<{ w: number; h: number }>({ w: 1280, h: 720 });
  const [showRemoteCursor, setShowRemoteCursor] = useState(initialPeerPrefs.showRemoteCursor);
  const [showMyCursor, setShowMyCursor] = useState(initialPeerPrefs.showMyCursor);
  const [viewOnly, setViewOnly] = useState(initialPeerPrefs.viewOnly);
  const [reverseMouseWheel, setReverseMouseWheel] = useState(initialPeerPrefs.reverseMouseWheel);
  const [blockInput, setBlockInput] = useState(false);
  const [chroma444, setChroma444] = useState(initialPeerPrefs.preferI444);
  const [audioTier, setAudioTier] = useState<AudioQualityPref>(initialPeerPrefs.audioQuality);
  const [audioQualityStatus, setAudioQualityStatus] = useState<AudioQualityStatus | null>(null);
  const [gameMouseBackend, setGameMouseBackend] = useState<GameMouseBackendPref>(
    initialPeerPrefs.gameMouseBackend,
  );
  const [gameKeyboardBackend, setGameKeyboardBackend] = useState<GameKeyboardBackendPref>(
    initialPeerPrefs.gameKeyboardBackend,
  );
  const [hostInputBackends, setHostInputBackends] = useState<HostInputBackends | null>(null);
  const [virtualDisplays, setVirtualDisplays] = useState<HostVirtualDisplayInfo | null>(null);
  const [pointerRawMode, setPointerRawMode] = useState<'none' | 'raw' | 'standard'>('none');
  const [gameModeActive, setGameModeActive] = useState(false);
  const [showGameMouseDialog, setShowGameMouseDialog] = useState(false);
  const [showChat, setShowChat] = useState(false);
  const [chatMinimized, setChatMinimized] = useState(false);
  const [chatPos, setChatPos] = useState<{ x: number; y: number } | null>(null);
  const [chatMessages, setChatMessages] = useState<ChatMessageItem[]>([]);
  const [chatDraft, setChatDraft] = useState('');
  const [unreadChat, setUnreadChat] = useState(0);
  const showChatRef = useRef(false);
  const chatMinimizedRef = useRef(false);
  const chatScrollRef = useRef<HTMLDivElement | null>(null);
  const viewOnlyRef = useRef(viewOnly);
  const showMyCursorRef = useRef(showMyCursor);
  const reverseMouseWheelRef = useRef(reverseMouseWheel);
  const gameMouseBackendRef = useRef(gameMouseBackend);
  const gameKeyboardBackendRef = useRef(gameKeyboardBackend);
  const frameReadyRef = useRef(false);
  const [showFiles, setShowFiles] = useState(false);
  const [sessionPassword, setSessionPassword] = useState<string>(
    () => target.password || getSavedPassword(target.id) || '',
  );
  const [pointerLocked, setPointerLocked] = useState(false);
  const [touchNotice, setTouchNotice] = useState<string | null>(null);

  const [displays, setDisplays] = useState<DisplaySummary[]>([]);
  const [currentDisplay, setCurrentDisplay] = useState(0);
  const routeRef = useRef<ActiveRouteKind>('connecting');
  const [peerHostname, setPeerHostname] = useState(target.alias || target.id);
  const [frameSize, setFrameSize] = useState<{ w: number; h: number }>({ w: 0, h: 0 });
  const [viewportSize, setViewportSize] = useState<{ w: number; h: number }>({
    w: window.innerWidth,
    h: window.innerHeight,
  });

  const [metrics, setMetrics] = useState<SessionMetrics>({
    route: 'connecting',
    codec: '-',
    width: 0,
    height: 0,
    fps: 0,
    bitrateKbps: 0,
    rttMs: 0,
  });

  // Track active touch pointers for native multi-touch, canvas pinch-zoom/pan, two-finger scroll & long-press
  const activeTouchesRef = useRef<
    Map<
      number,
      { x: number; y: number; startX: number; startY: number; startTime: number; pressure: number }
    >
  >(new Map());
  const pinchRef = useRef<{
    lastDist: number;
    lastMidX: number;
    lastMidY: number;
    wasPinching: boolean;
  } | null>(null);
  const canvasZoomRef = useRef(1);
  const longPressTimerRef = useRef<number | null>(null);

  useEffect(() => {
    canvasZoomRef.current = canvasZoom;
  }, [canvasZoom]);

  useEffect(() => {
    routeRef.current = route;
  }, [route]);

  useEffect(() => {
    viewOnlyRef.current = viewOnly;
  }, [viewOnly]);

  useEffect(() => {
    showMyCursorRef.current = showMyCursor;
  }, [showMyCursor]);

  useEffect(() => {
    reverseMouseWheelRef.current = reverseMouseWheel;
  }, [reverseMouseWheel]);

  useEffect(() => {
    gameMouseBackendRef.current = gameMouseBackend;
  }, [gameMouseBackend]);

  useEffect(() => {
    gameKeyboardBackendRef.current = gameKeyboardBackend;
  }, [gameKeyboardBackend]);

  useEffect(() => {
    showRemoteCursorRef.current = showRemoteCursor;
  }, [showRemoteCursor]);

  useEffect(() => {
    remoteCursorShapeRef.current = remoteCursorShape;
  }, [remoteCursorShape]);

  useEffect(() => {
    showChatRef.current = showChat;
    chatMinimizedRef.current = chatMinimized;
    if (showChat && !chatMinimized) {
      setUnreadChat(0);
      window.setTimeout(() => {
        chatScrollRef.current?.scrollTo({ top: chatScrollRef.current.scrollHeight });
      }, 30);
    }
  }, [showChat, chatMinimized, chatMessages.length]);

  // Direct DOM cursor overlay update: 0 React re-renders per mouse move so hardware cursor
  // stays buttery-smooth with zero blocking feel while Web drives the cursor, and the overlay
  // smoothly takes over when pointer leaves canvas, host moves mouse, or PointerLock is active.
  const syncCursorOverlayDom = (forceShowFromHost = false) => {
    const el = cursorOverlayRef.current;
    if (!el) return;
    const pos = remoteCursorPosRef.current;
    const locked = pointerLockedRef.current;
    const show = showRemoteCursorRef.current;
    const inside = pointerInsideCanvasRef.current;
    const shape = remoteCursorShapeRef.current;
    const canUseHwCssCursor =
      !locked &&
      !viewOnlyRef.current &&
      inside &&
      !forceShowFromHost &&
      (!shape || (shape.width <= 128 && shape.height <= 128));
    if (!show || !pos || !canvasRef.current || canUseHwCssCursor) {
      el.style.opacity = '0';
      return;
    }
    const rect = canvasRef.current.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) {
      el.style.opacity = '0';
      return;
    }
    const dispX = activeDisplayRef.current?.x || 0;
    const dispY = activeDisplayRef.current?.y || 0;
    const lw = Math.max(1, logicalSizeRef.current.w);
    const lh = Math.max(1, logicalSizeRef.current.h);
    const relX = (pos.x - dispX) / lw;
    const relY = (pos.y - dispY) / lh;
    if (relX < -0.05 || relX > 1.05 || relY < -0.05 || relY > 1.05) {
      el.style.opacity = '0';
      return;
    }
    const px = rect.left + relX * rect.width;
    const py = rect.top + relY * rect.height;
    const hx = shape ? shape.hotx : 6;
    const hy = shape ? shape.hoty : 6;
    el.style.transform = `translate3d(${Math.round(px - hx)}px, ${Math.round(py - hy)}px, 0)`;
    el.style.opacity = '1';
  };

  const showToastNotice = (msg: string, ms = 4000) => {
    setTouchNotice(msg);
    window.setTimeout(() => {
      setTouchNotice((prev) => (prev === msg ? null : prev));
    }, ms);
  };

  const togglePointerLock = (mode: 'relative' | 'game' = 'relative') => {
    if (viewOnlyRef.current) return;
    if (pointerLockedRef.current) {
      document.exitPointerLock?.();
      return;
    }
    const canvas = canvasRef.current as any;
    if (!canvas?.requestPointerLock) return;
    pointerLockModeRef.current = mode;
    canvas.focus();
    // Try raw unadjusted OS deltas first; gracefully fall back to standard PointerLock
    // WITHOUT disabling host game input backend negotiation when mode === 'game'.
    try {
      const res = canvas.requestPointerLock({ unadjustedMovement: true });
      if (res && typeof res.then === 'function') {
        res
          .then(() => {
            setPointerRawMode('raw');
          })
          .catch(() => {
            setPointerRawMode('standard');
            try {
              const fb = canvas.requestPointerLock();
              if (fb && typeof fb.catch === 'function') fb.catch(() => {});
            } catch {}
          });
      } else {
        setPointerRawMode('standard');
      }
    } catch {
      setPointerRawMode('standard');
      try {
        canvas.requestPointerLock();
      } catch {}
    }
  };

  const handleOpenGameMouse = () => {
    if (viewOnlyRef.current) return;
    if (pointerLockedRef.current && gameModeActive) {
      document.exitPointerLock?.();
      return;
    }
    if (pointerLockedRef.current) {
      document.exitPointerLock?.();
    }
    setShowGameMouseDialog(true);
  };

  const startChatDrag = (e: React.PointerEvent<HTMLDivElement>) => {
    if ((e.target as HTMLElement)?.closest('button')) return;
    e.preventDefault();
    const box = (e.currentTarget.parentElement as HTMLElement | null)?.getBoundingClientRect();
    const startX = e.clientX;
    const startY = e.clientY;
    const origX = box ? box.left : window.innerWidth - 358;
    const origY = box ? box.top : window.innerHeight - 438;
    const boxW = box ? box.width : 340;
    const boxH = box ? box.height : 420;
    const onMove = (ev: PointerEvent) => {
      const nx = Math.max(8, Math.min(window.innerWidth - boxW - 8, origX + (ev.clientX - startX)));
      const ny = Math.max(8, Math.min(window.innerHeight - boxH - 8, origY + (ev.clientY - startY)));
      setChatPos({ x: Math.round(nx), y: Math.round(ny) });
    };
    const onUp = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
  };

  // Release stuck touch contacts / mouse buttons / modifier keys whenever browser window loses focus or hides
  useEffect(() => {
    const releaseLocalAndRemote = (reason: string) => {
      if (activeTouchesRef.current.size > 0) {
        rwcLog.debug('input', `Clearing ${activeTouchesRef.current.size} local touch(es) on ${reason}`);
        activeTouchesRef.current.clear();
      }
      pinchRef.current = null;
      if (longPressTimerRef.current !== null) {
        window.clearTimeout(longPressTimerRef.current);
        longPressTimerRef.current = null;
      }
      sessionRef.current?.releaseAllInputs();
    };
    const onBlur = () => {
      pointerInsideCanvasRef.current = false;
      syncCursorOverlayDom();
      releaseLocalAndRemote('window blur');
    };
    const onVisibility = () => {
      if (document.hidden) {
        pointerInsideCanvasRef.current = false;
        syncCursorOverlayDom();
        releaseLocalAndRemote('visibility hidden');
      }
    };
    const onPointerLockChange = () => {
      const locked = document.pointerLockElement === canvasRef.current;
      pointerLockedRef.current = locked;
      setPointerLocked(locked);
      if (locked) {
        pointerLockEnteredAtRef.current = performance.now();
        relFracRef.current = { x: 0, y: 0 };
        const isGame = pointerLockModeRef.current === 'game';
        setGameModeActive(isGame);
        if (isGame) {
          // Game Mouse mode: always negotiate host input backends even if browser fell back from unadjustedMovement.
          sessionRef.current?.startGameInputMode(
            gameMouseBackendRef.current,
            gameKeyboardBackendRef.current,
          );
        }
        syncCursorOverlayDom();
      } else {
        setGameModeActive(false);
        setPointerRawMode('none');
        sessionRef.current?.stopRelativeMouseMode();
        syncCursorOverlayDom();
        releaseLocalAndRemote('pointerlock exit');
      }
    };
    window.addEventListener('blur', onBlur);
    document.addEventListener('visibilitychange', onVisibility);
    document.addEventListener('pointerlockchange', onPointerLockChange);
    return () => {
      window.removeEventListener('blur', onBlur);
      document.removeEventListener('visibilitychange', onVisibility);
      document.removeEventListener('pointerlockchange', onPointerLockChange);
    };
  }, []);

  // Block native browser pinch-zoom and overscroll on the remote viewport (Chrome Android & iOS Safari)
  useEffect(() => {
    const el = viewportRef.current;
    if (!el) return;
    const preventNativeZoom = (ev: Event) => {
      const targetEl = ev.target as Node | null;
      if (targetEl === el || targetEl === canvasRef.current) {
        ev.preventDefault();
      }
    };
    el.addEventListener('touchmove', preventNativeZoom, { passive: false });
    el.addEventListener('gesturestart', preventNativeZoom, { passive: false });
    el.addEventListener('gesturechange', preventNativeZoom, { passive: false });
    const canvasEl = canvasRef.current;
    const handleNativeWheel = (ev: WheelEvent) => {
      ev.preventDefault();
      if (viewOnlyRef.current || !frameReadyRef.current) return;
      sessionRef.current?.sendMouseWheel(
        ev.deltaX,
        ev.deltaY,
        extractPointerModifiers(ev),
        reverseMouseWheelRef.current,
      );
    };
    canvasEl?.addEventListener('wheel', handleNativeWheel, { passive: false });
    return () => {
      el.removeEventListener('touchmove', preventNativeZoom);
      el.removeEventListener('gesturestart', preventNativeZoom);
      el.removeEventListener('gesturechange', preventNativeZoom);
      canvasEl?.removeEventListener('wheel', handleNativeWheel);
    };
  }, []);

  useEffect(() => {
    const el = viewportRef.current;
    if (!el) return;
    const ro = new ResizeObserver((entries) => {
      for (const entry of entries) {
        setViewportSize({
          w: Math.max(1, Math.floor(entry.contentRect.width)),
          h: Math.max(1, Math.floor(entry.contentRect.height)),
        });
      }
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    setConnected(false);
    setErrorText(null);
    setRemoteClosedReason(null);
    setAuthState(null);
    setRoute('connecting');
    setKeyboardAllowed(true);
    setPolicyStatus(null);
    setRemoteCursor('default');
    remoteCursorPosRef.current = null;
    pointerInsideCanvasRef.current = false;
    syncCursorOverlayDom();
    setWindowsSessions(null);
    setHostInputBackends(null);
    setVirtualDisplays(null);
    frameReadyRef.current = false;
    activeTouchesRef.current.clear();

    const effectiveTarget: ConnectTarget = {
      ...target,
      password: target.password || getSavedPassword(target.id),
    };
    const session = new RustDeskWebSession(
      effectiveTarget,
      serverConfig,
      authToken,
      clientDisplayName,
      canvas,
      {
        onStatus: (status, nextRoute) => {
          setStatusText(status);
          setRoute(nextRoute);
        },
        onPeerInfo: (info) => {
          if (pendingPasswordRef.current) {
            setSessionPassword(pendingPasswordRef.current);
            if (rememberPassword) {
              savePeerPassword(target.id, pendingPasswordRef.current);
            }
            pendingPasswordRef.current = '';
          }
          setConnected(true);
          setAuthState(null);
          setErrorText(null);
          setRemoteClosedReason(null);
          setPeerHostname(info.hostname || target.alias || target.id);
          setDisplays(info.displays);
          setCurrentDisplay(info.currentDisplay);
          setPeerSupportsMultiTouch(info.supportsMultiTouch);
          setPeerSupportsPen(info.supportsPen);
          setPeerSupportsCustomPolicy(info.supportsCustomVideoPolicy);
          setPeerSupportsAudioQuality(info.supportsAudioQuality);
          setPeerSupportsTerminal(info.supportsTerminal);
          setPeerSupportsI444(info.supportsI444);
          if (info.audioQualityStatus) {
            setAudioQualityStatus(info.audioQualityStatus);
          }
          if (info.inputBackends) {
            setHostInputBackends(info.inputBackends);
          }
          if (info.virtualDisplays) {
            setVirtualDisplays(info.virtualDisplays);
          }
          if (!info.supportsMultiTouch) {
            setTouchMode((prev) => {
              if (prev === 'native') {
                rwcLog.info('input', 'Peer does not advertise multi_touch; falling back to direct mode');
                setTouchNotice(t.nativeTouchUnsupported);
                window.setTimeout(() => setTouchNotice(null), 4000);
                return 'direct';
              }
              return prev;
            });
          }
          onRouteResolved(routeRef.current, {
            hostname: info.hostname,
            username: info.username,
            platform: info.platform,
          });
        },
        onAuthState: (state) => {
          if (state?.error) {
            removeSavedPassword(target.id);
            pendingPasswordRef.current = '';
          }
          setAuthState(state);
        },
        onFrameSize: (w, h) => {
          setFrameSize({ w, h });
          if (w > 0 && h > 0) {
            frameReadyRef.current = true;
          }
        },
        onMetrics: (m) => {
          setMetrics(m);
          setRoute(m.route);
        },
        onClipboard: (payload) => {
          setRemoteClip((prev) => {
            if (prev?.imageUrl) URL.revokeObjectURL(prev.imageUrl);
            return payload;
          });
          setUnreadClip(true);
          if (preferences.autoClipboardSync && payload.kind === 'text' && payload.text) {
            void navigator.clipboard?.writeText(payload.text).catch(() => {});
          }
        },
        onDisplaysChanged: (nextDisplays, nextCurrent) => {
          setDisplays(nextDisplays);
          setCurrentDisplay(nextCurrent);
        },
        onPermissionChanged: (perm, enabled) => {
          if (perm === 'keyboard') {
            setKeyboardAllowed(enabled);
          }
        },
        onPolicyReply: (reply) => {
          setPolicyStatus(reply);
        },
        onCursorChange: (cssCursor) => {
          setRemoteCursor(cssCursor);
        },
        onCursorShape: (shape) => {
          remoteCursorShapeRef.current = shape;
          setRemoteCursorShape(shape);
          syncCursorOverlayDom();
        },
        onCursorPosition: (x, y) => {
          remoteCursorPosRef.current = { x, y };
          syncCursorOverlayDom(true);
        },
        onAudioQualityStatus: (status) => {
          setAudioQualityStatus(status);
        },
        onBlockInputChanged: (blocked) => {
          setBlockInput(blocked);
        },
        onWindowsSessions: (info) => {
          setWindowsSessions(info);
        },
        onChatMessage: (text) => {
          setChatMessages((prev) => [
            ...prev,
            {
              id: `peer-${Date.now()}-${Math.random().toString(16).slice(2)}`,
              from: 'peer',
              text,
              timestamp: Date.now(),
            },
          ]);
          if (!showChatRef.current || chatMinimizedRef.current) {
            setUnreadChat((n) => n + 1);
          }
        },
        onVirtualDisplayInfo: (vd) => {
          setVirtualDisplays(vd);
        },
        onHostMessageBox: (title, text) => {
          const msg = title ? `${title}: ${text}` : text;
          showToastNotice(msg, 5000);
        },
        onSessionSwitchReconnect: (sid) => {
          selectedWindowsSidRef.current = sid;
          setWindowsSessions(null);
          setConnected(false);
          setErrorText(null);
          setRemoteClosedReason(null);
          setStatusText(t.winSessionSwitching);
          window.setTimeout(() => {
            setSessionAttempt((n) => n + 1);
          }, 450);
        },
        onError: (msg) => {
          setErrorText(msg);
        },
        onClosed: (reason, remoteInitiated) => {
          activeTouchesRef.current.clear();
          setConnected(false);
          setStatusText(reason);
          if (remoteInitiated) {
            setRemoteClosedReason(reason);
          }
        },
      },
      {
        quality: qualityPref,
        customPolicy,
        selectedWindowsSid: selectedWindowsSidRef.current,
        preferI444: chroma444,
        showRemoteCursor,
        showMyCursor,
        viewOnly,
        audioQuality: audioTier,
        codecPreference: codecPref,
      },
    );
    sessionRef.current = session;
    void session.start();

    return () => {
      activeTouchesRef.current.clear();
      session.close();
      sessionRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [target.id, target.transport, sessionAttempt]);

  useEffect(() => {
    const onFsChange = () => setIsFullscreen(Boolean(document.fullscreenElement));
    document.addEventListener('fullscreenchange', onFsChange);
    return () => document.removeEventListener('fullscreenchange', onFsChange);
  }, []);

  // Compute exact aspect-ratio CSS box so the canvas never crops or introduces hidden letterbox drift.
  const activeDisplay = displays[currentDisplay];
  const logicalW = activeDisplay?.width || frameSize.w || 1280;
  const logicalH = activeDisplay?.height || frameSize.h || 720;
  activeDisplayRef.current = activeDisplay;
  logicalSizeRef.current = { w: logicalW, h: logicalH };

  let canvasStyle: React.CSSProperties;
  if (scaleMode === 'original') {
    const dpr = window.devicePixelRatio || 1;
    canvasStyle = {
      width: `${Math.round(logicalW / dpr)}px`,
      height: `${Math.round(logicalH / dpr)}px`,
    };
  } else {
    const scale = Math.min(viewportSize.w / logicalW, viewportSize.h / logicalH);
    canvasStyle = {
      width: `${Math.max(1, Math.floor(logicalW * scale))}px`,
      height: `${Math.max(1, Math.floor(logicalH * scale))}px`,
    };
  }

  const toNormalizedCanvasCoords = (clientX: number, clientY: number): { nx: number; ny: number } => {
    const canvas = canvasRef.current;
    if (!canvas) return { nx: 0, ny: 0 };
    const rect = canvas.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return { nx: 0, ny: 0 };
    return {
      nx: Math.min(1, Math.max(0, (clientX - rect.left) / rect.width)),
      ny: Math.min(1, Math.max(0, (clientY - rect.top) / rect.height)),
    };
  };

  const toRemoteDesktopCoords = (clientX: number, clientY: number): { x: number; y: number } => {
    const { nx, ny } = toNormalizedCanvasCoords(clientX, clientY);
    const baseX = activeDisplay?.x || 0;
    const baseY = activeDisplay?.y || 0;
    return {
      x: baseX + nx * logicalW,
      y: baseY + ny * logicalH,
    };
  };

  const emitNativeTouchFrame = (changedId: number, changedPhase: 1 | 2 | 3 | 4) => {
    const contacts: Array<{
      id: number;
      phase: 1 | 2 | 3 | 4;
      x: number;
      y: number;
      pressure: number;
    }> = [];
    for (const [pid, pt] of activeTouchesRef.current.entries()) {
      const { nx, ny } = toNormalizedCanvasCoords(pt.x, pt.y);
      contacts.push({
        id: pid,
        phase: pid === changedId ? changedPhase : 2,
        x: nx,
        y: ny,
        pressure: pt.pressure,
      });
    }
    if (contacts.length > 0) {
      sessionRef.current?.sendMultiTouchFrame(currentDisplay, contacts, false);
    }
  };

  const clearLongPress = () => {
    if (longPressTimerRef.current !== null) {
      window.clearTimeout(longPressTimerRef.current);
      longPressTimerRef.current = null;
    }
  };

  const extractPenButtons = (e: React.PointerEvent<HTMLCanvasElement>): number => {
    let bits = 0;
    if ((e.buttons & 2) !== 0) bits |= 0x01; // barrel button
    if ((e.buttons & 32) !== 0) bits |= 0x02 | 0x04; // eraser + inverted
    return bits;
  };

  const handlePointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    sessionRef.current?.unlockAudio();
    if (!connected || !frameReadyRef.current) return;
    canvasRef.current?.focus();
    if (viewOnlyRef.current) return;
    if (!pointerLockedRef.current) {
      try {
        canvasRef.current?.setPointerCapture(e.pointerId);
      } catch {}
    }

    if (e.pointerType === 'pen' && peerSupportsPen) {
      const { nx, ny } = toNormalizedCanvasCoords(e.clientX, e.clientY);
      sessionRef.current?.sendPenEvent({
        display: currentDisplay,
        phase: 1,
        x: nx,
        y: ny,
        pressure: e.pressure,
        tiltX: e.tiltX,
        tiltY: e.tiltY,
        rotation: e.twist || -1,
        buttons: extractPenButtons(e),
        inRange: true,
      });
      return;
    }

    if (e.pointerType !== 'touch') {
      if (e.ctrlKey || e.shiftKey || e.altKey || e.metaKey) {
        e.preventDefault();
      }
      const mods = extractPointerModifiers(e);
      if (pointerLockedRef.current) {
        sessionRef.current?.sendMouseButtonRelative(e.button, true, mods);
        return;
      }
      const canvas = canvasRef.current;
      if (canvas) {
        const rect = canvas.getBoundingClientRect();
        if (
          rect.width <= 0 ||
          rect.height <= 0 ||
          e.clientX < rect.left ||
          e.clientX > rect.right ||
          e.clientY < rect.top ||
          e.clientY > rect.bottom
        ) {
          return;
        }
      }
      const { x, y } = toRemoteDesktopCoords(e.clientX, e.clientY);
      remoteCursorPosRef.current = { x, y };
      sessionRef.current?.sendMouseButton(e.button, true, x, y, mods);
      return;
    }

    activeTouchesRef.current.set(e.pointerId, {
      x: e.clientX,
      y: e.clientY,
      startX: e.clientX,
      startY: e.clientY,
      startTime: Date.now(),
      pressure: e.pressure > 0 ? e.pressure : 0.5,
    });

    if (touchMode === 'native') {
      clearLongPress();
      emitNativeTouchFrame(e.pointerId, 1);
      return;
    }

    if (activeTouchesRef.current.size === 2) {
      clearLongPress();
      const pts = Array.from(activeTouchesRef.current.values());
      pinchRef.current = {
        lastDist: Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y),
        lastMidX: (pts[0].x + pts[1].x) / 2,
        lastMidY: (pts[0].y + pts[1].y) / 2,
        wasPinching: false,
      };
      return;
    }

    if (activeTouchesRef.current.size === 1 && touchMode === 'direct') {
      const { x, y } = toRemoteDesktopCoords(e.clientX, e.clientY);
      sessionRef.current?.sendMouseMove(x, y);
      clearLongPress();
      longPressTimerRef.current = window.setTimeout(() => {
        // Long press triggers right-click in direct touch mouse mode
        sessionRef.current?.sendMouseButton(2, true, x, y);
        sessionRef.current?.sendMouseButton(2, false, x, y);
        longPressTimerRef.current = null;
      }, 520);
    }
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (!connected || !frameReadyRef.current) return;
    if (viewOnly && (!showMyCursor || e.pointerType === 'touch' || e.pointerType === 'pen')) {
      return;
    }
    if (e.pointerType === 'pen' && peerSupportsPen) {
      const { nx, ny } = toNormalizedCanvasCoords(e.clientX, e.clientY);
      const inContact = e.buttons !== 0 || e.pressure > 0;
      sessionRef.current?.sendPenEvent({
        display: currentDisplay,
        phase: inContact ? 2 : 5, // MOVE or HOVER
        x: nx,
        y: ny,
        pressure: e.pressure,
        tiltX: e.tiltX,
        tiltY: e.tiltY,
        rotation: e.twist || -1,
        buttons: extractPenButtons(e),
        inRange: true,
      });
      return;
    }

    if (e.pointerType !== 'touch') {
      const mods = extractPointerModifiers(e);
      if (pointerLockedRef.current) {
        // Use nativeEvent.movementX/Y directly (NOT getCoalescedEvents, which has a known
        // Chromium/Windows PointerLock bug that leaks OS cursor re-centering warps as huge
        // opposite-direction snap-back deltas). Also discard any initial lock-entry warp spike.
        const rawDx = e.nativeEvent.movementX || 0;
        const rawDy = e.nativeEvent.movementY || 0;
        if (
          performance.now() - pointerLockEnteredAtRef.current < 80 &&
          (Math.abs(rawDx) > 250 || Math.abs(rawDy) > 250)
        ) {
          return;
        }
        const accX = relFracRef.current.x + rawDx;
        const accY = relFracRef.current.y + rawDy;
        const sendDx = Math.trunc(accX);
        const sendDy = Math.trunc(accY);
        relFracRef.current.x = accX - sendDx;
        relFracRef.current.y = accY - sendDy;
        if (sendDx !== 0 || sendDy !== 0) {
          sessionRef.current?.sendMouseMoveRelative(sendDx, sendDy, mods);
        }
        // Do NOT locally predict remoteCursorPosRef during PointerLock: the host streams
        // authoritative CursorPosition updates via NAME_POS, avoiding RTT snap-back jitter.
        return;
      }

      const canvas = canvasRef.current;
      if (!canvas) return;
      const rect = canvas.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return;

      // Ignore synthesized (0, 0) hover events and out-of-bounds non-drag hovers
      // so leaving the remote viewport never snaps the remote cursor to the taskbar or screen edges.
      if (e.buttons === 0) {
        if (e.clientX === 0 && e.clientY === 0 && (rect.left > 1 || rect.top > 1)) {
          return;
        }
        if (
          e.clientX < rect.left ||
          e.clientX > rect.right ||
          e.clientY < rect.top ||
          e.clientY > rect.bottom
        ) {
          return;
        }
      }

      pointerInsideCanvasRef.current = true;
      const { x, y } = toRemoteDesktopCoords(e.clientX, e.clientY);
      // Only update local remoteCursorPosRef when Web actually drives the host cursor;
      // in viewOnly + showMyCursor mode, remoteCursorPosRef stays on the host's real cursor.
      if (!viewOnlyRef.current) {
        remoteCursorPosRef.current = { x, y };
      }
      syncCursorOverlayDom();
      sessionRef.current?.sendMouseMove(x, y, mods);
      return;
    }

    const prev = activeTouchesRef.current.get(e.pointerId);
    if (!prev) return;
    const dx = e.clientX - prev.x;
    const dy = e.clientY - prev.y;
    prev.x = e.clientX;
    prev.y = e.clientY;
    prev.pressure = e.pressure > 0 ? e.pressure : prev.pressure;

    if (touchMode === 'native') {
      emitNativeTouchFrame(e.pointerId, 2);
      return;
    }

    if (Math.hypot(e.clientX - prev.startX, e.clientY - prev.startY) > 8) {
      clearLongPress();
    }

    if (activeTouchesRef.current.size === 2) {
      const pts = Array.from(activeTouchesRef.current.values());
      const dist = Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y);
      const midX = (pts[0].x + pts[1].x) / 2;
      const midY = (pts[0].y + pts[1].y) / 2;
      const pinch = pinchRef.current;
      if (pinch && pinch.lastDist > 0) {
        const distDelta = Math.abs(dist - pinch.lastDist);
        const panDx = midX - pinch.lastMidX;
        const panDy = midY - pinch.lastMidY;

        if (distDelta > 1.8 || canvasZoomRef.current > 1.02 || pinch.wasPinching) {
          const ratio = dist / pinch.lastDist;
          const nextZoom = Math.min(4, Math.max(1, canvasZoomRef.current * ratio));
          pinch.wasPinching = true;
          canvasZoomRef.current = nextZoom;
          setCanvasZoom(nextZoom);
          if (nextZoom <= 1.02) {
            setCanvasPan({ x: 0, y: 0 });
          } else {
            setCanvasPan((p) => ({
              x: Math.max(-viewportSize.w * 1.5, Math.min(viewportSize.w * 1.5, p.x + panDx)),
              y: Math.max(-viewportSize.h * 1.5, Math.min(viewportSize.h * 1.5, p.y + panDy)),
            }));
          }
        } else {
          // Parallel two-finger swipe at 1.0x zoom -> remote scroll wheel
          sessionRef.current?.sendMouseWheel(-panDx * 2, -panDy * 2);
        }
        pinch.lastDist = dist;
        pinch.lastMidX = midX;
        pinch.lastMidY = midY;
      }
      return;
    }

    if (activeTouchesRef.current.size === 1) {
      if (touchMode === 'trackpad') {
        sessionRef.current?.sendMouseMoveRelative(dx * 1.4, dy * 1.4);
      } else {
        const { x, y } = toRemoteDesktopCoords(e.clientX, e.clientY);
        sessionRef.current?.sendMouseMove(x, y);
      }
    }
  };

  const handlePointerUp = (e: React.PointerEvent<HTMLCanvasElement>) => {
    clearLongPress();
    if (!connected) return;
    if (e.pointerType === 'pen' && peerSupportsPen) {
      const { nx, ny } = toNormalizedCanvasCoords(e.clientX, e.clientY);
      const canceled = e.type === 'pointercancel';
      sessionRef.current?.sendPenEvent({
        display: currentDisplay,
        phase: canceled ? 4 : 3,
        x: nx,
        y: ny,
        pressure: 0,
        tiltX: e.tiltX,
        tiltY: e.tiltY,
        rotation: e.twist || -1,
        buttons: extractPenButtons(e),
        inRange: !canceled,
      });
      return;
    }

    if (e.pointerType !== 'touch') {
      if (viewOnlyRef.current || !frameReadyRef.current) return;
      const mods = extractPointerModifiers(e);
      if (pointerLockedRef.current) {
        sessionRef.current?.sendMouseButtonRelative(e.button, false, mods);
        return;
      }
      const { x, y } = toRemoteDesktopCoords(e.clientX, e.clientY);
      remoteCursorPosRef.current = { x, y };
      sessionRef.current?.sendMouseButton(e.button, false, x, y, mods);
      return;
    }

    const prev = activeTouchesRef.current.get(e.pointerId);
    if (!prev) return;
    prev.x = e.clientX;
    prev.y = e.clientY;

    if (touchMode === 'native') {
      const phase: 3 | 4 = e.type === 'pointercancel' ? 4 : 3;
      emitNativeTouchFrame(e.pointerId, phase);
      activeTouchesRef.current.delete(e.pointerId);
      return;
    }

    const touchCountBefore = activeTouchesRef.current.size;
    const wasPinching = Boolean(pinchRef.current?.wasPinching);
    activeTouchesRef.current.delete(e.pointerId);
    if (activeTouchesRef.current.size < 2) {
      pinchRef.current = null;
    }
    if (wasPinching) return;

    const moved = Math.hypot(e.clientX - prev.startX, e.clientY - prev.startY);
    const elapsed = Date.now() - prev.startTime;

    if (moved < 10 && elapsed < 420) {
      const { x, y } = toRemoteDesktopCoords(e.clientX, e.clientY);
      if (touchCountBefore === 2) {
        // Two-finger tap -> right click
        sessionRef.current?.sendMouseButton(2, true, x, y);
        sessionRef.current?.sendMouseButton(2, false, x, y);
      } else if (touchCountBefore === 1) {
        // Single tap -> left click
        sessionRef.current?.sendMouseButton(0, true, x, y);
        sessionRef.current?.sendMouseButton(0, false, x, y);
      }
    }
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLCanvasElement>) => {
    if (!connected || viewOnly) return;
    if (e.nativeEvent.isComposing || e.key === 'Process' || e.keyCode === 229) return;
    e.preventDefault();
    // Ignore OS key-repeat floods on held modifier keys (Ctrl/Shift/Alt/Meta) so long-press + mouse click stays clean
    if (
      e.repeat &&
      (e.key === 'Control' || e.key === 'Shift' || e.key === 'Alt' || e.key === 'Meta')
    ) {
      return;
    }
    const mapped = mapBrowserKeyEvent(e);
    if (mapped) sessionRef.current?.sendKeyPayload(mapped, true);
  };

  const handleKeyUp = (e: React.KeyboardEvent<HTMLCanvasElement>) => {
    if (!connected || viewOnly) return;
    if (e.nativeEvent.isComposing || e.key === 'Process' || e.keyCode === 229) return;
    e.preventDefault();
    const mapped = mapBrowserKeyEvent(e);
    if (mapped) sessionRef.current?.sendKeyPayload(mapped, false);
  };

  const handlePasswordSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!passwordInput) return;
    pendingPasswordRef.current = passwordInput;
    setStatusText('正在验证密码...');
    void sessionRef.current?.submitPassword(passwordInput);
    setPasswordInput('');
  };

  const handleToggleFullscreen = () => {
    const navKb = (navigator as unknown as {
      keyboard?: { lock?: (keys?: string[]) => Promise<void>; unlock?: () => void };
    }).keyboard;
    if (!document.fullscreenElement && document.documentElement.requestFullscreen) {
      void document.documentElement
        .requestFullscreen()
        .then(() => {
          // Best-effort system key capture (Alt+Tab / Meta) in Chromium fullscreen / PWA standalone mode
          if (navKb?.lock) {
            void navKb.lock(['AltLeft', 'AltRight', 'Tab', 'MetaLeft', 'MetaRight']).catch(() => {});
          }
        })
        .catch(() => {});
    } else if (document.fullscreenElement) {
      navKb?.unlock?.();
      void document.exitFullscreen().catch(() => {});
    }
  };

  const routeLabel =
    route === 'webrtc-p2p'
      ? 'WebRTC P2P'
      : route === 'webrtc-relay'
        ? 'WebRTC TURN'
        : route === 'wss-relay'
          ? 'WSS Relay'
          : t.connecting;

  return (
    <div
      ref={viewportRef}
      className="remote-viewport"
      style={{
        overflow: scaleMode === 'original' ? 'auto' : 'hidden',
        alignItems: scaleMode === 'original' ? 'flex-start' : 'center',
        justifyContent: scaleMode === 'original' ? 'flex-start' : 'center',
      }}
    >
      {isPcSessionBar ? (
        <div className={`pc-remote-toolbar-wrap ${pcBarCollapsed ? 'is-collapsed' : ''}`}>
          {!pcBarCollapsed && (
            <div className="pc-remote-toolbar">
              {connected && (!keyboardAllowed || viewOnly) && (
                <span className="status-pill is-relay" style={{ whiteSpace: 'nowrap', height: 24, fontSize: 11.5 }}>
                  {t.viewOnlyMode}
                </span>
              )}

              <button
                type="button"
                className={`pc-tb-btn ${pcDropdown === 'display' ? 'is-active' : ''}`}
                title={t.menuDisplay}
                onClick={() => {
                  setPcDropdown((d) => (d === 'display' ? 'none' : 'display'));
                  setPcSubmenu('none');
                  setShowAudioDropdown(false);
                }}
              >
                <Monitor size={16} />
              </button>

              <button
                type="button"
                className={`pc-tb-btn ${pcDropdown === 'input' ? 'is-active' : ''}`}
                title={t.menuControl}
                style={{ position: 'relative' }}
                onClick={() => {
                  setPcDropdown((d) => (d === 'input' ? 'none' : 'input'));
                  setPcSubmenu('none');
                }}
              >
                <Keyboard size={16} />
                {unreadClip && (
                  <span
                    style={{
                      position: 'absolute',
                      top: 3,
                      right: 3,
                      width: 6,
                      height: 6,
                      borderRadius: '50%',
                      background: '#fbbf24',
                    }}
                  />
                )}
              </button>

              <button
                type="button"
                className={`pc-tb-btn ${showFiles ? 'is-active' : ''}`}
                title={t.pinFileTransfer}
                onClick={() => {
                  setShowFiles((v) => !v);
                  setPcDropdown('none');
                }}
              >
                <FolderOpen size={15} />
              </button>

              {peerSupportsTerminal && (
                <button
                  type="button"
                  className="pc-tb-btn"
                  title={t.pinTerminal}
                  onClick={() => {
                    onOpenTerminal(target, sessionPassword, `[${peerHostname}]`);
                    setPcDropdown('none');
                  }}
                >
                  <TerminalSquare size={15} />
                </button>
              )}

              <button
                type="button"
                className={`pc-tb-btn ${showChat ? 'is-active' : ''}`}
                title={t.chatTitle}
                style={{ position: 'relative' }}
                onClick={() => {
                  if (showChat && chatMinimized) {
                    setChatMinimized(false);
                  } else {
                    setShowChat((v) => !v);
                    setChatMinimized(false);
                  }
                  setPcDropdown('none');
                }}
              >
                <MessageSquare size={15} />
                {unreadChat > 0 && !showChat && (
                  <span
                    style={{
                      position: 'absolute',
                      top: 3,
                      right: 3,
                      width: 6,
                      height: 6,
                      borderRadius: '50%',
                      background: '#f28b82',
                    }}
                  />
                )}
              </button>

              <button
                type="button"
                className="pc-tb-btn"
                title={isFullscreen ? t.exitFullscreen : t.fullscreen}
                onClick={handleToggleFullscreen}
              >
                {isFullscreen ? <Minimize2 size={15} /> : <Maximize2 size={15} />}
              </button>

              <button
                type="button"
                className="pc-tb-btn pc-tb-btn-danger"
                title={t.disconnect}
                onClick={() => {
                  sessionRef.current?.close('Disconnected by user', false);
                  onExit();
                }}
              >
                <X size={16} />
              </button>
            </div>
          )}
          <button
            type="button"
            className="pc-tb-handle"
            title={pcBarCollapsed ? t.expandToolbar : t.collapseToolbar}
            onClick={() => {
              setPcBarCollapsed((v) => !v);
              setPcDropdown('none');
              setPcSubmenu('none');
            }}
          >
            {pcBarCollapsed ? <ChevronDown size={13} /> : <ChevronUp size={13} />}
          </button>
        </div>
      ) : (
        <div className={`remote-floating-bar-wrap ${capsuleCollapsed ? 'is-collapsed' : ''}`}>
          {!capsuleCollapsed && (
        <div className="remote-floating-bar" style={{ gap: 6, flexWrap: 'nowrap' }}>
        <span
          className="remote-bar-peer"
          style={{ whiteSpace: 'nowrap', maxWidth: 160, overflow: 'hidden', textOverflow: 'ellipsis' }}
        >
          {peerHostname}
        </span>
        <button
          type="button"
          className={`status-pill ${
            route === 'webrtc-p2p'
              ? 'is-webrtc'
              : route === 'wss-relay' || route === 'webrtc-relay'
                ? 'is-relay'
                : ''
          }`}
          style={{
            whiteSpace: 'nowrap',
            border: 'none',
            cursor: connected ? 'pointer' : 'default',
            flexShrink: 0,
          }}
          disabled={!connected}
          title={
            connected
              ? route === 'wss-relay'
                ? `${routeLabel} · ${t.hotSwitchWebRtc}`
                : `${routeLabel} · ${t.hotSwitchWss}`
              : routeLabel
          }
          onClick={() => {
            if (connected) {
              onHotSwitchTransport(route === 'wss-relay' ? 'webrtc' : 'ws');
            }
          }}
        >
          {routeLabel}
        </button>

        {connected && !keyboardAllowed && (
          <span className="status-pill is-relay" style={{ whiteSpace: 'nowrap' }} title={t.viewOnly}>
            {t.viewOnly}
          </span>
        )}

        {displays.length > 1 && (
          <div className="capsule-display-pills" role="group" aria-label={t.menuDisplays}>
            {displays.slice(0, 6).map((d, idx) => (
              <button
                key={idx}
                type="button"
                className={`capsule-display-pill ${currentDisplay === idx ? 'is-active' : ''}`}
                title={`#${idx + 1} (${d.width}×${d.height})`}
                onClick={() => {
                  setCurrentDisplay(idx);
                  sessionRef.current?.switchDisplay(idx);
                }}
              >
                #{idx + 1}
              </button>
            ))}
          </div>
        )}

        <button
          type="button"
          className="icon-btn"
          title={t.clipboardTitle}
          style={{ position: 'relative' }}
          onClick={() => {
            setShowClipboard(true);
            setUnreadClip(false);
          }}
        >
          <Clipboard size={16} />
          {unreadClip && (
            <span
              style={{
                position: 'absolute',
                top: 7,
                right: 7,
                width: 7,
                height: 7,
                borderRadius: '50%',
                background: 'var(--md-primary)',
              }}
            />
          )}
        </button>

        {(isTouchDevice || preferences.toolbarPins.touchMode) && (
          <button
            type="button"
            className="icon-btn"
            style={
              touchMode === 'native'
                ? { background: 'var(--md-selected)', color: 'var(--md-on-selected)' }
                : undefined
            }
            title={
              touchMode === 'direct'
                ? t.touchDirect
                : touchMode === 'native'
                  ? t.touchNative
                  : t.touchTrackpad
            }
            onClick={() => {
              setTouchMode((m) => {
                if (m === 'native') {
                  activeTouchesRef.current.clear();
                  sessionRef.current?.releaseAllInputs(currentDisplay);
                  return 'trackpad';
                }
                if (m === 'direct') {
                  if (!peerSupportsMultiTouch) {
                    setTouchNotice(t.nativeTouchUnsupported);
                    window.setTimeout(() => setTouchNotice(null), 3500);
                    return 'trackpad';
                  }
                  return 'native';
                }
                return 'direct';
              });
            }}
          >
            {touchMode === 'direct' ? (
              <Hand size={16} />
            ) : touchMode === 'native' ? (
              <Fingerprint size={16} />
            ) : (
              <MousePointer2 size={16} />
            )}
          </button>
        )}

        {canvasZoom > 1.02 && (
          <button
            type="button"
            className="gem-chip is-active"
            style={{ height: 26, padding: '0 9px', fontSize: 11.5, whiteSpace: 'nowrap' }}
            title={t.resetZoom}
            onClick={() => {
              setCanvasZoom(1);
              setCanvasPan({ x: 0, y: 0 });
            }}
          >
            {canvasZoom.toFixed(1)}×
          </button>
        )}

        {(preferences.toolbarPins.chat || showChat || unreadChat > 0) && (
          <button
            type="button"
            className="icon-btn"
            style={{
              position: 'relative',
              ...(showChat && !chatMinimized
                ? { background: 'var(--md-selected)', color: 'var(--md-on-selected)' }
                : {}),
            }}
            title={t.chatTitle}
            onClick={() => {
              if (showChat && chatMinimized) {
                setChatMinimized(false);
              } else {
                setShowChat((v) => !v);
                setChatMinimized(false);
              }
            }}
          >
            <MessageSquare size={16} />
            {unreadChat > 0 && (!showChat || chatMinimized) && (
              <span
                style={{
                  position: 'absolute',
                  top: 7,
                  right: 7,
                  width: 7,
                  height: 7,
                  borderRadius: '50%',
                  background: '#f28b82',
                }}
              />
            )}
          </button>
        )}

        {(preferences.toolbarPins.pointerLock || (pointerLocked && !gameModeActive)) && (
          <button
            type="button"
            className="icon-btn"
            style={
              pointerLocked && !gameModeActive
                ? { background: 'var(--md-selected)', color: 'var(--md-on-selected)' }
                : undefined
            }
            title={pointerLocked && !gameModeActive ? t.pointerLockActive : t.pointerLock}
            onClick={() => togglePointerLock('relative')}
          >
            <Crosshair size={16} />
          </button>
        )}

        {(preferences.toolbarPins.gameMouse || (pointerLocked && gameModeActive)) && (
          <button
            type="button"
            className="icon-btn"
            style={
              pointerLocked && gameModeActive
                ? { background: 'var(--md-selected)', color: 'var(--md-on-selected)' }
                : undefined
            }
            title={pointerLocked && gameModeActive ? t.gameModeActiveLabel : t.gameMouseMode}
            onClick={handleOpenGameMouse}
          >
            <Gamepad2 size={16} />
          </button>
        )}

        {(isTouchDevice || preferences.toolbarPins.keyboard) && (
          <button
            type="button"
            className="icon-btn"
            title={t.softKeyboard}
            onClick={() => imeInputRef.current?.focus()}
          >
            <Keyboard size={16} />
          </button>
        )}

        <button
          type="button"
          className="icon-btn"
          title={muted ? t.unmuteAudio : t.muteAudio}
          onClick={() => {
            sessionRef.current?.unlockAudio();
            setMuted((m) => {
              const next = !m;
              sessionRef.current?.setAudioMuted(next);
              sessionRef.current?.setHostAudioDisabled(next);
              return next;
            });
          }}
        >
          {muted ? <VolumeX size={16} /> : <Volume2 size={16} />}
        </button>

        {(preferences.toolbarPins.blockInput || blockInput) && (
          <button
            type="button"
            className={`icon-btn ${blockInput ? 'is-active' : ''}`}
            style={
              blockInput
                ? { background: 'rgba(242, 139, 130, 0.25)', color: '#f28b82' }
                : undefined
            }
            title={blockInput ? t.unblockInput : t.blockInput}
            onClick={() => {
              const next = !blockInput;
              setBlockInput(next);
              sessionRef.current?.setBlockInput(next);
            }}
          >
            <Ban size={15} />
          </button>
        )}

        {preferences.toolbarPins.fileTransfer && (
          <button
            type="button"
            className={`icon-btn ${showFiles ? 'is-active' : ''}`}
            style={
              showFiles
                ? { background: 'var(--md-selected)', color: 'var(--md-on-selected)' }
                : undefined
            }
            title={t.pinFileTransfer}
            onClick={() => setShowFiles((v) => !v)}
          >
            <FolderOpen size={15} />
          </button>
        )}

        {preferences.toolbarPins.terminal && peerSupportsTerminal && (
          <button
            type="button"
            className="icon-btn"
            title={t.pinTerminal}
            onClick={() => {
              onOpenTerminal(target, sessionPassword, `[${peerHostname}]`);
            }}
          >
            <TerminalSquare size={15} />
          </button>
        )}

        <button
          type="button"
          className="icon-btn"
          style={
            showMenu
              ? { background: 'var(--md-selected)', color: 'var(--md-on-selected)' }
              : undefined
          }
          title={t.menuDisplay}
          onClick={() => {
            setShowMenu((v) => !v);
            setShowAudioDropdown(false);
          }}
        >
          <SlidersHorizontal size={16} />
        </button>

        {preferences.toolbarPins.refresh && (
          <button
            type="button"
            className="icon-btn"
            title={t.refresh}
            onClick={() => sessionRef.current?.requestRefresh()}
          >
            <RefreshCw size={16} />
          </button>
        )}

        <button
          type="button"
          className="icon-btn"
          title="HUD"
          onClick={() => setShowHud((v) => !v)}
        >
          <Activity size={16} />
        </button>

        <button
          type="button"
          className="icon-btn"
          title="Fullscreen"
          onClick={handleToggleFullscreen}
        >
          {isFullscreen ? <Minimize2 size={16} /> : <Maximize2 size={16} />}
        </button>

        <button
          type="button"
          className="btn-danger"
          style={{ height: 32, padding: '0 12px', fontSize: 12.5, whiteSpace: 'nowrap', flexShrink: 0 }}
          onClick={() => {
            sessionRef.current?.close('Disconnected by user', false);
            onExit();
          }}
        >
          <Power size={14} />
          <span>{t.disconnect}</span>
        </button>
      </div>
          )}
          <button
            type="button"
            className="capsule-collapse-handle"
            title={capsuleCollapsed ? t.expandCapsule : t.collapseCapsule}
            onClick={() => {
              setCapsuleCollapsed((v) => !v);
              setShowMenu(false);
            }}
          >
            {capsuleCollapsed ? (
              <>
                <ChevronDown size={12} />
                <span>{peerHostname}</span>
              </>
            ) : (
              <ChevronUp size={12} />
            )}
          </button>
        </div>
      )}

      {/* RustDesk PC Vertical List Menus (when PC toolbar + pc-list style is active) */}
      {isPcListMenu && pcDropdown === 'display' && (
        <div className="pc-vmenu">
          <button
            type="button"
            className="pc-vmenu-item"
            onClick={() => setScaleMode('original')}
          >
            {scaleMode === 'original' ? (
              <CheckCircle2 size={15} color="var(--md-primary)" />
            ) : (
              <Circle size={15} color="var(--md-text-3)" />
            )}
            <span className="pc-vmenu-label">{t.scaleOriginal}</span>
          </button>
          <button
            type="button"
            className="pc-vmenu-item"
            onClick={() => setScaleMode('fit')}
          >
            {scaleMode === 'fit' ? (
              <CheckCircle2 size={15} color="var(--md-primary)" />
            ) : (
              <Circle size={15} color="var(--md-text-3)" />
            )}
            <span className="pc-vmenu-label">{t.scaleFit}</span>
          </button>

          <div className="pc-vmenu-divider" />

          {/* Quality submenu */}
          <button
            type="button"
            className={`pc-vmenu-item ${pcSubmenu === 'quality' ? 'is-active' : ''}`}
            onClick={() => setPcSubmenu((s) => (s === 'quality' ? 'none' : 'quality'))}
          >
            <SlidersHorizontal size={14} />
            <span className="pc-vmenu-label">{t.menuQuality}</span>
            <span className="pc-vmenu-trailing">
              <ChevronRight
                size={14}
                style={{
                  transform: pcSubmenu === 'quality' ? 'rotate(90deg)' : undefined,
                  transition: 'transform 0.14s ease',
                }}
              />
            </span>
          </button>
          {pcSubmenu === 'quality' && (
            <div className="pc-vmenu-sub">
              {(['balanced', 'best', 'low'] as QualityPreset[]).map((q) => (
                <button
                  key={q}
                  type="button"
                  className={`pc-vmenu-item ${qualityPref === q ? 'is-active' : ''}`}
                  onClick={() => {
                    setQualityPref(q);
                    updatePeerPrefs(target.id, { quality: q });
                    savePreferences({
                      ...preferences,
                      defaultQuality: q,
                      customVideoPolicy: customPolicy,
                    });
                    sessionRef.current?.setQualityPreset(q);
                  }}
                >
                  {qualityPref === q ? <Check size={13} /> : <span style={{ width: 13 }} />}
                  <span className="pc-vmenu-label">
                    {q === 'balanced'
                      ? t.qualityBalanced
                      : q === 'best'
                        ? t.qualityBest
                        : t.qualityLow}
                  </span>
                </button>
              ))}
              <button
                type="button"
                className={`pc-vmenu-item ${qualityPref === 'custom' ? 'is-active' : ''}`}
                onClick={() => setQualityPref('custom')}
              >
                {qualityPref === 'custom' ? <Check size={13} /> : <span style={{ width: 13 }} />}
                <span className="pc-vmenu-label">{t.qualityCustom}</span>
              </button>
              {qualityPref === 'custom' && (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 6, padding: '6px 4px', fontSize: 11.5 }}>
                  <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 6 }}>
                    <label style={{ display: 'flex', flexDirection: 'column', gap: 3, opacity: peerSupportsCustomPolicy ? 1 : 0.45 }}>
                      <span style={{ color: 'var(--md-text-2)' }}>{t.minFps}</span>
                      <input
                        type="number"
                        disabled={!peerSupportsCustomPolicy}
                        min={5}
                        max={customPolicy.unlockHighFps ? 240 : 120}
                        value={customPolicy.minFps}
                        onChange={(e) =>
                          setCustomPolicy((p) => ({
                            ...p,
                            minFps: Math.max(5, Math.min(p.maxFps, Number(e.target.value) || 5)),
                          }))
                        }
                        style={{ height: 26, padding: '0 6px', borderRadius: 7, border: '1px solid var(--md-card-outline)', background: 'var(--md-field)', color: 'var(--md-text)', fontSize: 12 }}
                      />
                    </label>
                    <label style={{ display: 'flex', flexDirection: 'column', gap: 3 }}>
                      <span style={{ color: 'var(--md-text-2)' }}>{t.maxFps}</span>
                      <input
                        type="number"
                        min={customPolicy.minFps}
                        max={customPolicy.unlockHighFps ? 240 : 120}
                        value={customPolicy.maxFps}
                        onChange={(e) => {
                          const cap = customPolicy.unlockHighFps ? 240 : 120;
                          setCustomPolicy((p) => ({
                            ...p,
                            maxFps: Math.max(p.minFps, Math.min(cap, Number(e.target.value) || 60)),
                          }));
                        }}
                        style={{ height: 26, padding: '0 6px', borderRadius: 7, border: '1px solid var(--md-card-outline)', background: 'var(--md-field)', color: 'var(--md-text)', fontSize: 12 }}
                      />
                    </label>
                  </div>
                  <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 6 }}>
                    <label style={{ display: 'flex', flexDirection: 'column', gap: 3 }}>
                      <span style={{ color: 'var(--md-text-2)' }}>
                        {t.targetBitrate}
                        {!peerSupportsCustomPolicy
                          ? ` [${t.legacyClientBitrateBadge} ${legacyBitratePercentForKbps(customPolicy.targetBitrateKbps, activeDisplay?.width || 1920, activeDisplay?.height || 1080)}%]`
                          : ''}
                      </span>
                      <input
                        type="number"
                        min={MIN_CUSTOM_BITRATE_KBPS}
                        max={MAX_CUSTOM_BITRATE_KBPS}
                        step={500}
                        value={customPolicy.targetBitrateKbps}
                        onChange={(e) => {
                          const v = Math.max(MIN_CUSTOM_BITRATE_KBPS, Math.min(MAX_CUSTOM_BITRATE_KBPS, Number(e.target.value) || MIN_CUSTOM_BITRATE_KBPS));
                          setCustomPolicy((p) => ({
                            ...p,
                            targetBitrateKbps: v,
                            referenceBitrateKbps: p.followTargetBitrate ? computeDefaultReferenceBitrate(v) : Math.min(v, p.referenceBitrateKbps),
                          }));
                        }}
                        style={{ height: 26, padding: '0 6px', borderRadius: 7, border: '1px solid var(--md-card-outline)', background: 'var(--md-field)', color: 'var(--md-text)', fontSize: 12 }}
                      />
                    </label>
                    <label style={{ display: 'flex', flexDirection: 'column', gap: 3, opacity: peerSupportsCustomPolicy ? 1 : 0.45 }}>
                      <span style={{ color: 'var(--md-text-2)' }}>{t.referenceBitrate}</span>
                      <input
                        type="number"
                        disabled={!peerSupportsCustomPolicy}
                        min={200}
                        max={customPolicy.targetBitrateKbps}
                        step={500}
                        value={customPolicy.referenceBitrateKbps}
                        onChange={(e) => {
                          const v = Math.max(200, Math.min(customPolicy.targetBitrateKbps, Number(e.target.value) || 200));
                          setCustomPolicy((p) => ({ ...p, referenceBitrateKbps: v, followTargetBitrate: false }));
                        }}
                        style={{ height: 26, padding: '0 6px', borderRadius: 7, border: '1px solid var(--md-card-outline)', background: 'var(--md-field)', color: 'var(--md-text)', fontSize: 12 }}
                      />
                    </label>
                  </div>
                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6 }}>
                    <label style={{ display: 'flex', alignItems: 'center', gap: 5, cursor: 'pointer' }}>
                      <input
                        type="checkbox"
                        checked={customPolicy.unlockHighFps}
                        onChange={(e) => {
                          const unlock = e.target.checked;
                          setCustomPolicy((p) => ({
                            ...p,
                            unlockHighFps: unlock,
                            maxFps: unlock ? p.maxFps : Math.min(120, p.maxFps),
                            minFps: unlock ? p.minFps : Math.min(120, p.minFps),
                          }));
                        }}
                        style={{ accentColor: 'var(--md-primary)' }}
                      />
                      <span>{t.unlock240Fps}</span>
                    </label>
                    <button
                      type="button"
                      className="btn-primary"
                      style={{ height: 26, padding: '0 10px', fontSize: 11.5 }}
                      onClick={() => {
                        const effectiveRef = customPolicy.followTargetBitrate
                          ? computeDefaultReferenceBitrate(customPolicy.targetBitrateKbps)
                          : Math.min(customPolicy.targetBitrateKbps, customPolicy.referenceBitrateKbps);
                        const normalizedPolicy: CustomVideoPolicyPrefs = {
                          ...customPolicy,
                          referenceBitrateKbps: effectiveRef,
                        };
                        setCustomPolicy(normalizedPolicy);
                        updatePeerPrefs(target.id, {
                          quality: 'custom',
                          customVideoPolicy: normalizedPolicy,
                        });
                        savePreferences({
                          ...preferences,
                          defaultQuality: 'custom',
                          customVideoPolicy: normalizedPolicy,
                        });
                        sessionRef.current?.setCustomVideoPolicy({
                          targetBitrateKbps: normalizedPolicy.targetBitrateKbps,
                          referenceBitrateKbps: normalizedPolicy.referenceBitrateKbps,
                          minFps: normalizedPolicy.minFps,
                          maxFps: normalizedPolicy.maxFps,
                        });
                      }}
                    >
                      {t.applyPolicy}
                    </button>
                  </div>
                </div>
              )}
            </div>
          )}

          {/* Codec submenu */}
          <button
            type="button"
            className={`pc-vmenu-item ${pcSubmenu === 'codec' ? 'is-active' : ''}`}
            onClick={() => setPcSubmenu((s) => (s === 'codec' ? 'none' : 'codec'))}
          >
            <Palette size={14} />
            <span className="pc-vmenu-label">{t.menuCodec}</span>
            <span className="pc-vmenu-trailing">
              <span>{codecPref === 'auto' ? 'Auto' : codecPref.toUpperCase()}</span>
              <ChevronRight
                size={14}
                style={{
                  transform: pcSubmenu === 'codec' ? 'rotate(90deg)' : undefined,
                  transition: 'transform 0.14s ease',
                }}
              />
            </span>
          </button>
          {pcSubmenu === 'codec' && (
            <div className="pc-vmenu-sub">
              {(['auto', 'av1', 'h265', 'h264', 'vp9'] as CodecPreference[]).map((c) => (
                <button
                  key={c}
                  type="button"
                  className={`pc-vmenu-item ${codecPref === c ? 'is-active' : ''}`}
                  onClick={() => {
                    setCodecPref(c);
                    updatePeerPrefs(target.id, { codecPreference: c });
                    sessionRef.current?.setCodecPreference(c);
                  }}
                >
                  {codecPref === c ? <Check size={13} /> : <span style={{ width: 13 }} />}
                  <span className="pc-vmenu-label">{c === 'auto' ? t.codecAuto : c.toUpperCase()}</span>
                </button>
              ))}
              {peerSupportsI444 && (
                <button
                  type="button"
                  className={`pc-vmenu-item ${chroma444 ? 'is-active' : ''}`}
                  onClick={() => {
                    const next = !chroma444;
                    setChroma444(next);
                    updatePeerPrefs(target.id, { preferI444: next });
                    sessionRef.current?.setChroma444(next);
                  }}
                >
                  {chroma444 ? <CheckSquare size={14} color="var(--md-primary)" /> : <Square size={14} color="var(--md-text-3)" />}
                  <span className="pc-vmenu-label">I444 (4:4:4)</span>
                </button>
              )}
            </div>
          )}

          {/* Audio quality submenu */}
          {peerSupportsAudioQuality && (
            <>
              <button
                type="button"
                className={`pc-vmenu-item ${pcSubmenu === 'audio' ? 'is-active' : ''}`}
                onClick={() => setPcSubmenu((s) => (s === 'audio' ? 'none' : 'audio'))}
              >
                <Volume2 size={14} />
                <span className="pc-vmenu-label">{t.menuAudioQuality}</span>
                <span className="pc-vmenu-trailing">
                  <ChevronRight
                    size={14}
                    style={{
                      transform: pcSubmenu === 'audio' ? 'rotate(90deg)' : undefined,
                      transition: 'transform 0.14s ease',
                    }}
                  />
                </span>
              </button>
              {pcSubmenu === 'audio' && (
                <div className="pc-vmenu-sub">
                  {audioTiers.map((tier) => {
                    const active = tier.key === audioTier;
                    return (
                      <button
                        key={tier.key}
                        type="button"
                        className={`pc-vmenu-item ${active ? 'is-active' : ''}`}
                        style={{ flexDirection: 'column', alignItems: 'flex-start', gap: 2, padding: '6px 8px' }}
                        onClick={() => {
                          const nextTier = tier.key as AudioQualityPref;
                          setAudioTier(nextTier);
                          updatePeerPrefs(target.id, { audioQuality: nextTier });
                          try {
                            window.localStorage.setItem(`rwc_audio_tier_${target.id}`, nextTier);
                          } catch {}
                          sessionRef.current?.setAudioQuality(nextTier);
                        }}
                      >
                        <span style={{ fontSize: 12.5, fontWeight: active ? 600 : 500 }}>{tier.label}</span>
                        <span style={{ fontSize: 10.5, color: 'var(--md-text-3)', lineHeight: 1.25 }}>{tier.detail}</span>
                      </button>
                    );
                  })}
                  {audioQualityStatus && (
                    <div style={{ fontSize: 10.5, color: 'var(--md-text-2)', padding: '4px 6px 2px', lineHeight: 1.3 }}>
                      {formatAudioStatusLine(audioQualityStatus, t)}
                    </div>
                  )}
                </div>
              )}
            </>
          )}

          {/* Multi-display submenu */}
          {displays.length > 1 && (
            <>
              <button
                type="button"
                className={`pc-vmenu-item ${pcSubmenu === 'displays' ? 'is-active' : ''}`}
                onClick={() => setPcSubmenu((s) => (s === 'displays' ? 'none' : 'displays'))}
              >
                <Monitor size={14} />
                <span className="pc-vmenu-label">{t.menuDisplays}</span>
                <span className="pc-vmenu-trailing">
                  <span>{`#${currentDisplay + 1}/${displays.length}`}</span>
                  <ChevronRight
                    size={14}
                    style={{
                      transform: pcSubmenu === 'displays' ? 'rotate(90deg)' : undefined,
                      transition: 'transform 0.14s ease',
                    }}
                  />
                </span>
              </button>
              {pcSubmenu === 'displays' && (
                <div className="pc-vmenu-sub">
                  {displays.map((d, idx) => (
                    <button
                      key={idx}
                      type="button"
                      className={`pc-vmenu-item ${currentDisplay === idx ? 'is-active' : ''}`}
                      onClick={() => {
                        setCurrentDisplay(idx);
                        sessionRef.current?.switchDisplay(idx);
                      }}
                    >
                      {currentDisplay === idx ? <Check size={13} /> : <span style={{ width: 13 }} />}
                      <span className="pc-vmenu-label">{`#${idx + 1} (${d.width}×${d.height})`}</span>
                    </button>
                  ))}
                </div>
              )}
            </>
          )}

          {/* Virtual display submenu */}
          {virtualDisplays?.supported && (
            <>
              <button
                type="button"
                className={`pc-vmenu-item ${pcSubmenu === 'virtualDisplay' ? 'is-active' : ''}`}
                onClick={() =>
                  setPcSubmenu((s) => (s === 'virtualDisplay' ? 'none' : 'virtualDisplay'))
                }
              >
                <Monitor size={14} />
                <span className="pc-vmenu-label">{t.virtualDisplay}</span>
                <span className="pc-vmenu-trailing">
                  <span>
                    {virtualDisplays.iddImpl === 'amyuni_idd'
                      ? `${virtualDisplays.amyuniCount}`
                      : `${virtualDisplays.rustdeskIndices.length}`}
                  </span>
                  <ChevronRight
                    size={14}
                    style={{
                      transform: pcSubmenu === 'virtualDisplay' ? 'rotate(90deg)' : undefined,
                      transition: 'transform 0.14s ease',
                    }}
                  />
                </span>
              </button>
              {pcSubmenu === 'virtualDisplay' && (
                <div className="pc-vmenu-sub">
                  <button
                    type="button"
                    className="pc-vmenu-item"
                    onClick={() => {
                      const nextIdx =
                        virtualDisplays.iddImpl === 'rustdesk_idd'
                          ? [1, 2, 3, 4, 5].find(
                              (i) => !virtualDisplays.rustdeskIndices.includes(i),
                            ) ?? 1
                          : 0;
                      sessionRef.current?.toggleVirtualDisplay(nextIdx, true);
                    }}
                  >
                    <Plus size={13} />
                    <span className="pc-vmenu-label">{t.virtualDisplayAdd}</span>
                  </button>
                  {virtualDisplays.iddImpl === 'rustdesk_idd'
                    ? virtualDisplays.rustdeskIndices.map((vIdx) => (
                        <button
                          key={vIdx}
                          type="button"
                          className="pc-vmenu-item"
                          onClick={() => sessionRef.current?.toggleVirtualDisplay(vIdx, false)}
                        >
                          <Trash2 size={13} />
                          <span className="pc-vmenu-label">{`${t.virtualDisplayRemove} #${vIdx}`}</span>
                        </button>
                      ))
                    : virtualDisplays.amyuniCount > 0 && (
                        <button
                          type="button"
                          className="pc-vmenu-item"
                          onClick={() => sessionRef.current?.toggleVirtualDisplay(0, false)}
                        >
                          <Trash2 size={13} />
                          <span className="pc-vmenu-label">{t.virtualDisplayRemove}</span>
                        </button>
                      )}
                  {(virtualDisplays.amyuniCount > 0 ||
                    virtualDisplays.rustdeskIndices.length > 0) && (
                    <button
                      type="button"
                      className="pc-vmenu-item"
                      onClick={() => sessionRef.current?.toggleVirtualDisplay(-1, false)}
                    >
                      <Trash2 size={13} color="var(--md-red)" />
                      <span className="pc-vmenu-label">{t.virtualDisplayRemoveAll}</span>
                    </button>
                  )}
                </div>
              )}
            </>
          )}

          {/* Transport hot-switch submenu */}
          <button
            type="button"
            className={`pc-vmenu-item ${pcSubmenu === 'transport' ? 'is-active' : ''}`}
            onClick={() => setPcSubmenu((s) => (s === 'transport' ? 'none' : 'transport'))}
          >
            <Globe size={14} />
            <span className="pc-vmenu-label">{t.menuTransport}</span>
            <span className="pc-vmenu-trailing">
              <span>{routeLabel}</span>
              <ChevronRight
                size={14}
                style={{
                  transform: pcSubmenu === 'transport' ? 'rotate(90deg)' : undefined,
                  transition: 'transform 0.14s ease',
                }}
              />
            </span>
          </button>
          {pcSubmenu === 'transport' && (
            <div className="pc-vmenu-sub">
              <button
                type="button"
                className={`pc-vmenu-item ${route === 'webrtc-p2p' ? 'is-active' : ''}`}
                disabled={!connected}
                onClick={() => {
                  onHotSwitchTransport('webrtc');
                  setPcDropdown('none');
                }}
              >
                {route === 'webrtc-p2p' ? <Check size={13} /> : <span style={{ width: 13 }} />}
                <span className="pc-vmenu-label">{t.hotSwitchWebRtc}</span>
              </button>
              <button
                type="button"
                className={`pc-vmenu-item ${route === 'wss-relay' ? 'is-active' : ''}`}
                disabled={!connected}
                onClick={() => {
                  onHotSwitchTransport('ws');
                  setPcDropdown('none');
                }}
              >
                {route === 'wss-relay' ? <Check size={13} /> : <span style={{ width: 13 }} />}
                <span className="pc-vmenu-label">{t.hotSwitchWss}</span>
              </button>
            </div>
          )}

          <div className="pc-vmenu-divider" />

          <button
            type="button"
            className="pc-vmenu-item"
            title={t.remoteCursorTitle}
            onClick={() => {
              const next = !showRemoteCursor;
              setShowRemoteCursor(next);
              updatePeerPrefs(target.id, { showRemoteCursor: next });
              sessionRef.current?.setShowRemoteCursor(next);
            }}
          >
            {showRemoteCursor ? (
              <CheckSquare size={15} color="var(--md-primary)" />
            ) : (
              <Square size={15} color="var(--md-text-3)" />
            )}
            <span className="pc-vmenu-label">{t.remoteCursor}</span>
          </button>

          <button
            type="button"
            className="pc-vmenu-item"
            onClick={() => {
              const next = !showMyCursor;
              setShowMyCursor(next);
              updatePeerPrefs(target.id, { showMyCursor: next });
              sessionRef.current?.setShowMyCursor(next);
            }}
          >
            {showMyCursor ? (
              <CheckSquare size={15} color="var(--md-primary)" />
            ) : (
              <Square size={15} color="var(--md-text-3)" />
            )}
            <span className="pc-vmenu-label">{t.showMyCursor}</span>
          </button>

          <button
            type="button"
            className="pc-vmenu-item"
            onClick={() => {
              const next = !viewOnly;
              setViewOnly(next);
              updatePeerPrefs(target.id, { viewOnly: next });
              if (next) {
                if (pointerLockedRef.current) document.exitPointerLock?.();
                sessionRef.current?.releaseAllInputs();
              }
              sessionRef.current?.setViewOnly(next, showRemoteCursor, showMyCursor);
            }}
          >
            {viewOnly ? (
              <CheckSquare size={15} color="var(--md-primary)" />
            ) : (
              <Square size={15} color="var(--md-text-3)" />
            )}
            <span className="pc-vmenu-label">{t.viewOnlyMode}</span>
          </button>

          <button
            type="button"
            className="pc-vmenu-item"
            onClick={() => setShowHud((v) => !v)}
          >
            {showHud ? (
              <CheckSquare size={15} color="var(--md-primary)" />
            ) : (
              <Square size={15} color="var(--md-text-3)" />
            )}
            <span className="pc-vmenu-label">{t.qualityMonitorHud}</span>
          </button>

          <button
            type="button"
            className="pc-vmenu-item"
            onClick={() => {
              sessionRef.current?.unlockAudio();
              setMuted((m) => {
                const next = !m;
                sessionRef.current?.setAudioMuted(next);
                sessionRef.current?.setHostAudioDisabled(next);
                return next;
              });
            }}
          >
            {muted ? (
              <CheckSquare size={15} color="var(--md-primary)" />
            ) : (
              <Square size={15} color="var(--md-text-3)" />
            )}
            <span className="pc-vmenu-label">{t.muteAudio}</span>
          </button>

          <div className="pc-vmenu-divider" />

          <button
            type="button"
            className="pc-vmenu-item"
            onClick={() => {
              sessionRef.current?.requestRefresh();
              setPcDropdown('none');
            }}
          >
            <RefreshCw size={14} />
            <span className="pc-vmenu-label">{t.refreshVideo}</span>
          </button>
        </div>
      )}

      {isPcListMenu && pcDropdown === 'input' && (
        <div className="pc-vmenu">
          <button
            type="button"
            className="pc-vmenu-item"
            onClick={() => {
              setShowClipboard(true);
              setUnreadClip(false);
              setPcDropdown('none');
            }}
          >
            <Clipboard size={14} />
            <span className="pc-vmenu-label">{t.clipboardTitle}</span>
            {unreadClip && (
              <span
                style={{
                  width: 7,
                  height: 7,
                  borderRadius: '50%',
                  background: 'var(--md-primary)',
                }}
              />
            )}
          </button>

          <button
            type="button"
            className="pc-vmenu-item"
            onClick={() => {
              setPcDropdown('none');
              togglePointerLock('relative');
            }}
          >
            {pointerLocked && !gameModeActive ? (
              <CheckSquare size={15} color="var(--md-primary)" />
            ) : (
              <Square size={15} color="var(--md-text-3)" />
            )}
            <span className="pc-vmenu-label">{t.relativeMouse}</span>
          </button>

          <button
            type="button"
            className="pc-vmenu-item"
            onClick={() => {
              setPcDropdown('none');
              handleOpenGameMouse();
            }}
          >
            {pointerLocked && gameModeActive ? (
              <CheckSquare size={15} color="var(--md-primary)" />
            ) : (
              <Gamepad2 size={15} color="var(--md-text-2)" />
            )}
            <span className="pc-vmenu-label">{t.gameMouseMode}</span>
          </button>

          <button
            type="button"
            className="pc-vmenu-item"
            onClick={() => {
              const next = !reverseMouseWheel;
              setReverseMouseWheel(next);
              updatePeerPrefs(target.id, { reverseMouseWheel: next });
            }}
          >
            {reverseMouseWheel ? (
              <CheckSquare size={15} color="var(--md-primary)" />
            ) : (
              <Square size={15} color="var(--md-text-3)" />
            )}
            <span className="pc-vmenu-label">{t.reverseMouseWheel}</span>
          </button>

          <button
            type="button"
            className="pc-vmenu-item"
            onClick={() => {
              const next = !blockInput;
              setBlockInput(next);
              sessionRef.current?.setBlockInput(next);
            }}
          >
            {blockInput ? (
              <CheckSquare size={15} color="var(--md-red)" />
            ) : (
              <Square size={15} color="var(--md-text-3)" />
            )}
            <span className="pc-vmenu-label">{blockInput ? t.unblockInput : t.blockInput}</span>
          </button>

          <button
            type="button"
            className={`pc-vmenu-item ${pcSubmenu === 'touch' ? 'is-active' : ''}`}
            onClick={() => setPcSubmenu((s) => (s === 'touch' ? 'none' : 'touch'))}
          >
            <Hand size={14} />
            <span className="pc-vmenu-label">{t.menuTouchMode}</span>
            <span className="pc-vmenu-trailing">
              <ChevronRight
                size={14}
                style={{
                  transform: pcSubmenu === 'touch' ? 'rotate(90deg)' : undefined,
                  transition: 'transform 0.14s ease',
                }}
              />
            </span>
          </button>
          {pcSubmenu === 'touch' && (
            <div className="pc-vmenu-sub">
              {(['direct', 'native', 'trackpad'] as TouchInputMode[]).map((m) => (
                <button
                  key={m}
                  type="button"
                  className={`pc-vmenu-item ${touchMode === m ? 'is-active' : ''}`}
                  disabled={m === 'native' && !peerSupportsMultiTouch}
                  onClick={() => {
                    if (touchMode === 'native' && m !== 'native') {
                      activeTouchesRef.current.clear();
                      sessionRef.current?.releaseAllInputs(currentDisplay);
                    }
                    setTouchMode(m);
                  }}
                >
                  {touchMode === m ? <Check size={13} /> : <span style={{ width: 13 }} />}
                  <span className="pc-vmenu-label">
                    {m === 'direct' ? t.touchDirect : m === 'native' ? t.touchNative : t.touchTrackpad}
                  </span>
                </button>
              ))}
            </div>
          )}

          <button
            type="button"
            className="pc-vmenu-item"
            onClick={() => {
              setPcDropdown('none');
              imeInputRef.current?.focus();
            }}
          >
            <Keyboard size={14} />
            <span className="pc-vmenu-label">{t.softKeyboard}</span>
          </button>

          <div className="pc-vmenu-divider" />

          <button
            type="button"
            className="pc-vmenu-item"
            onClick={() => {
              sessionRef.current?.sendCtrlAltDel();
              setPcDropdown('none');
            }}
          >
            <ShieldAlert size={14} />
            <span className="pc-vmenu-label">{t.sendCad}</span>
          </button>
        </div>
      )}

      {isPcSessionBar && !isPcListMenu && pcDropdown === 'input' && (
        <div
          className="remote-menu-popover"
          style={{
            top: 52,
            left: '50%',
            right: 'auto',
            transform: 'translateX(-50%)',
            width: 280,
            minWidth: 280,
          }}
        >
          <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
            <div style={{ fontSize: 12, fontWeight: 600, color: 'var(--md-text-2)' }}>{t.menuControl}</div>
            <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
              <button
                type="button"
                className="gem-chip"
                style={{ height: 28, padding: '0 10px', fontSize: 12 }}
                onClick={() => {
                  setShowClipboard(true);
                  setUnreadClip(false);
                  setPcDropdown('none');
                }}
              >
                <Clipboard size={12} />
                <span>{t.clipboardTitle}</span>
              </button>
              <button
                type="button"
                className={`gem-chip ${pointerLocked && !gameModeActive ? 'is-active' : ''}`}
                style={{ height: 28, padding: '0 10px', fontSize: 12 }}
                onClick={() => {
                  setPcDropdown('none');
                  togglePointerLock('relative');
                }}
              >
                <Crosshair size={12} />
                <span>{t.relativeMouse}</span>
              </button>
              <button
                type="button"
                className={`gem-chip ${pointerLocked && gameModeActive ? 'is-active' : ''}`}
                style={{ height: 28, padding: '0 10px', fontSize: 12 }}
                onClick={() => {
                  setPcDropdown('none');
                  handleOpenGameMouse();
                }}
              >
                <Gamepad2 size={12} />
                <span>{t.gameMouseMode}</span>
              </button>
              <button
                type="button"
                className={`gem-chip ${blockInput ? 'is-active' : ''}`}
                style={{
                  height: 28,
                  padding: '0 10px',
                  fontSize: 12,
                  ...(blockInput ? { background: 'rgba(242,139,130,0.22)', color: '#f28b82' } : {}),
                }}
                onClick={() => {
                  const next = !blockInput;
                  setBlockInput(next);
                  sessionRef.current?.setBlockInput(next);
                }}
              >
                <Ban size={12} />
                <span>{blockInput ? t.unblockInput : t.blockInput}</span>
              </button>
              <button
                type="button"
                className="gem-chip"
                style={{ height: 28, padding: '0 10px', fontSize: 12 }}
                onClick={() => {
                  sessionRef.current?.sendCtrlAltDel();
                  setPcDropdown('none');
                }}
              >
                <ShieldAlert size={12} />
                <span>Ctrl+Alt+Del</span>
              </button>
              <button
                type="button"
                className={`gem-chip ${touchMode === 'native' ? 'is-active' : ''}`}
                style={{ height: 28, padding: '0 10px', fontSize: 12 }}
                onClick={() => {
                  setTouchMode((m) =>
                    m === 'native'
                      ? 'trackpad'
                      : m === 'direct' && peerSupportsMultiTouch
                        ? 'native'
                        : 'direct',
                  );
                }}
              >
                <Hand size={12} />
                <span>
                  {touchMode === 'native' ? t.touchNative : touchMode === 'direct' ? t.touchDirect : t.touchTrackpad}
                </span>
              </button>
              <button
                type="button"
                className="gem-chip"
                style={{ height: 28, padding: '0 10px', fontSize: 12 }}
                onClick={() => {
                  setPcDropdown('none');
                  imeInputRef.current?.focus();
                }}
              >
                <Keyboard size={12} />
                <span>{t.softKeyboard}</span>
              </button>
            </div>
          </div>
        </div>
      )}

      {((!isPcSessionBar && showMenu) || (isPcSessionBar && !isPcListMenu && pcDropdown === 'display')) && (
        <div
          className={isPcSessionBar ? 'remote-menu-popover' : 'capsule-menu-sheet'}
          style={
            isPcSessionBar
              ? {
                  top: 52,
                  left: '50%',
                  right: 'auto',
                  transform: 'translateX(-50%)',
                  maxHeight: 'calc(100vh - 96px)',
                  overflowY: 'auto',
                }
              : undefined
          }
        >
          <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
            {!isPcSessionBar && (
              <div
                style={{
                  display: 'grid',
                  gridTemplateColumns: '1fr 1fr',
                  gap: 6,
                  padding: 3,
                  borderRadius: 10,
                  background: 'var(--md-surface-container)',
                }}
              >
                <button
                  type="button"
                  className={`gem-chip ${menuTab === 'video' ? 'is-active' : ''}`}
                  style={{
                    height: 28,
                    justifyContent: 'center',
                    fontSize: 12,
                    border: 'none',
                  }}
                  onClick={() => setMenuTab('video')}
                >
                  {t.menuTabVideo}
                </button>
                <button
                  type="button"
                  className={`gem-chip ${menuTab === 'control' ? 'is-active' : ''}`}
                  style={{
                    height: 28,
                    justifyContent: 'center',
                    fontSize: 12,
                    border: 'none',
                  }}
                  onClick={() => setMenuTab('control')}
                >
                  {t.menuTabControl}
                </button>
              </div>
            )}

            {(isPcSessionBar || menuTab === 'video') && (
              <>
            {isPcSessionBar && displays.length > 1 && (
              <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
                <span style={{ fontSize: 11.5, color: 'var(--md-text-2)' }}>{`${t.menuDisplays}:`}</span>
                {displays.map((d, idx) => (
                  <button
                    key={idx}
                    type="button"
                    className={`gem-chip ${currentDisplay === idx ? 'is-active' : ''}`}
                    style={{ height: 26, padding: '0 9px', fontSize: 11.5 }}
                    onClick={() => {
                      setCurrentDisplay(idx);
                      sessionRef.current?.switchDisplay(idx);
                    }}
                  >
                    #{idx + 1} ({d.width}×{d.height})
                  </button>
                ))}
              </div>
            )}
            <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
              {(['auto', 'av1', 'h265', 'h264', 'vp9'] as CodecPreference[]).map((c) => (
                <button
                  key={c}
                  type="button"
                  className={`gem-chip ${codecPref === c ? 'is-active' : ''}`}
                  style={{ height: 28, padding: '0 10px', fontSize: 12 }}
                  onClick={() => {
                    setCodecPref(c);
                    updatePeerPrefs(target.id, { codecPreference: c });
                    sessionRef.current?.setCodecPreference(c);
                  }}
                >
                  {c === 'auto' ? t.codecAuto : c.toUpperCase()}
                </button>
              ))}
              {peerSupportsI444 && (
                <button
                  type="button"
                  className={`gem-chip ${chroma444 ? 'is-active' : ''}`}
                  style={{ height: 28, padding: '0 10px', fontSize: 12 }}
                  title="请求 4:4:4 真彩编码"
                  onClick={() => {
                    const next = !chroma444;
                    setChroma444(next);
                    updatePeerPrefs(target.id, { preferI444: next });
                    sessionRef.current?.setChroma444(next);
                  }}
                >
                  <Palette size={12} />
                  <span>4:4:4</span>
                </button>
              )}
            </div>

            <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
              {(['balanced', 'best', 'low'] as QualityPreset[]).map((q) => (
                <button
                  key={q}
                  type="button"
                  className={`gem-chip ${qualityPref === q ? 'is-active' : ''}`}
                  style={{ height: 28, padding: '0 10px', fontSize: 12 }}
                  onClick={() => {
                    setQualityPref(q);
                    updatePeerPrefs(target.id, { quality: q });
                    savePreferences({
                      ...preferences,
                      defaultQuality: q,
                      customVideoPolicy: customPolicy,
                    });
                    sessionRef.current?.setQualityPreset(q);
                  }}
                >
                  {q === 'balanced'
                    ? t.qualityBalanced
                    : q === 'best'
                      ? t.qualityBest
                      : t.qualityLow}
                </button>
              ))}
              <button
                type="button"
                className={`gem-chip ${qualityPref === 'custom' ? 'is-active' : ''}`}
                style={{ height: 28, padding: '0 10px', fontSize: 12 }}
                onClick={() => setQualityPref('custom')}
              >
                {t.qualityCustom}
              </button>
            </div>

            {qualityPref === 'custom' && (
              <div
                style={{
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 10,
                  padding: '10px 12px',
                  borderRadius: 14,
                  background: 'var(--md-surface-container)',
                  border: '1px solid var(--md-card-outline)',
                  fontSize: 12,
                }}
              >
                {/* Primary slider 1: Target bitrate */}
                <div className="capsule-slider-row">
                  <div className="capsule-slider-head">
                    <span style={{ display: 'flex', alignItems: 'center', gap: 5, flexWrap: 'wrap' }}>
                      <span>{t.targetBitrate}</span>
                      {!peerSupportsCustomPolicy && (
                        <span style={{ fontSize: 10.5, opacity: 0.78 }}>
                          [{t.legacyClientBitrateBadge}{' '}
                          {legacyBitratePercentForKbps(
                            customPolicy.targetBitrateKbps,
                            activeDisplay?.width || 1920,
                            activeDisplay?.height || 1080,
                          )}
                          %]
                        </span>
                      )}
                    </span>
                    <span className="capsule-num-wrap">
                      <input
                        type="number"
                        className="capsule-num-input"
                        min={MIN_CUSTOM_BITRATE_KBPS}
                        max={MAX_CUSTOM_BITRATE_KBPS}
                        step={500}
                        value={customPolicy.targetBitrateKbps}
                        onChange={(e) => {
                          const v = Math.max(
                            MIN_CUSTOM_BITRATE_KBPS,
                            Math.min(MAX_CUSTOM_BITRATE_KBPS, Number(e.target.value) || MIN_CUSTOM_BITRATE_KBPS),
                          );
                          setCustomPolicy((p) => ({
                            ...p,
                            targetBitrateKbps: v,
                            referenceBitrateKbps: p.followTargetBitrate
                              ? computeDefaultReferenceBitrate(v)
                              : Math.min(v, p.referenceBitrateKbps),
                          }));
                        }}
                      />
                      <span style={{ color: 'var(--md-text-3)', fontSize: 11 }}>kb/s</span>
                    </span>
                  </div>
                  <input
                    type="range"
                    className="capsule-range"
                    min={MIN_CUSTOM_BITRATE_KBPS}
                    max={Math.min(MAX_CUSTOM_BITRATE_KBPS, 85000)}
                    step={500}
                    value={Math.min(85000, customPolicy.targetBitrateKbps)}
                    onChange={(e) => {
                      const v = Number(e.target.value);
                      setCustomPolicy((p) => ({
                        ...p,
                        targetBitrateKbps: v,
                        referenceBitrateKbps: p.followTargetBitrate
                          ? computeDefaultReferenceBitrate(v)
                          : Math.min(v, p.referenceBitrateKbps),
                      }));
                    }}
                  />
                </div>

                {/* Primary slider 2: Max FPS */}
                <div className="capsule-slider-row">
                  <div className="capsule-slider-head">
                    <span>{t.maxFps}</span>
                    <span className="capsule-num-wrap">
                      <input
                        type="number"
                        className="capsule-num-input"
                        style={{ width: 46 }}
                        min={customPolicy.minFps}
                        max={customPolicy.unlockHighFps ? 240 : 120}
                        step={customPolicy.unlockHighFps ? 5 : 1}
                        value={customPolicy.maxFps}
                        onChange={(e) => {
                          const cap = customPolicy.unlockHighFps ? 240 : 120;
                          setCustomPolicy((p) => ({
                            ...p,
                            maxFps: Math.max(p.minFps, Math.min(cap, Number(e.target.value) || 60)),
                          }));
                        }}
                      />
                      <span style={{ color: 'var(--md-text-3)', fontSize: 11 }}>FPS</span>
                    </span>
                  </div>
                  <input
                    type="range"
                    className="capsule-range"
                    min={Math.max(5, customPolicy.minFps)}
                    max={customPolicy.unlockHighFps ? 240 : 120}
                    step={customPolicy.unlockHighFps ? 5 : 1}
                    value={customPolicy.maxFps}
                    onChange={(e) => {
                      const v = Number(e.target.value);
                      setCustomPolicy((p) => ({
                        ...p,
                        maxFps: Math.max(p.minFps, v),
                      }));
                    }}
                  />
                </div>

                {/* Collapsible Advanced Options (Min FPS / Reference bitrate / Unlock 240 FPS) */}
                <button
                  type="button"
                  onClick={() => setShowAdvancedVideo((v) => !v)}
                  style={{
                    border: 'none',
                    background: 'transparent',
                    color: 'var(--md-text-2)',
                    padding: '2px 0',
                    fontSize: 11.5,
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    cursor: 'pointer',
                  }}
                >
                  <span>
                    {t.advancedOptions} ({(customPolicy.referenceBitrateKbps / 1000).toFixed(1)} Mb/s · ≥{customPolicy.minFps} FPS)
                  </span>
                  {showAdvancedVideo ? <ChevronUp size={13} /> : <ChevronDown size={13} />}
                </button>

                {showAdvancedVideo && (
                  <div
                    style={{
                      display: 'flex',
                      flexDirection: 'column',
                      gap: 8,
                      paddingTop: 6,
                      borderTop: '1px solid var(--md-line)',
                    }}
                  >
                    <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
                      <label
                        style={{
                          display: 'flex',
                          flexDirection: 'column',
                          gap: 4,
                          opacity: peerSupportsCustomPolicy ? 1 : 0.42,
                        }}
                      >
                        <span style={{ color: 'var(--md-text-2)', fontSize: 11.5 }}>{t.minFps}</span>
                        <span className="capsule-num-wrap" style={{ justifyContent: 'space-between', height: 28 }}>
                          <input
                            type="number"
                            className="capsule-num-input"
                            style={{ width: '100%', textAlign: 'left' }}
                            disabled={!peerSupportsCustomPolicy}
                            min={5}
                            max={customPolicy.unlockHighFps ? 240 : 120}
                            value={customPolicy.minFps}
                            onChange={(e) =>
                              setCustomPolicy((p) => ({
                                ...p,
                                minFps: Math.max(5, Math.min(p.maxFps, Number(e.target.value) || 5)),
                              }))
                            }
                          />
                          <span style={{ color: 'var(--md-text-3)', fontSize: 11 }}>FPS</span>
                        </span>
                      </label>
                      <label
                        style={{
                          display: 'flex',
                          flexDirection: 'column',
                          gap: 4,
                          opacity: peerSupportsCustomPolicy ? 1 : 0.42,
                        }}
                      >
                        <span style={{ color: 'var(--md-text-2)', fontSize: 11.5 }}>{t.referenceBitrate}</span>
                        <span className="capsule-num-wrap" style={{ justifyContent: 'space-between', height: 28 }}>
                          <input
                            type="number"
                            className="capsule-num-input"
                            style={{ width: '100%', textAlign: 'left' }}
                            disabled={!peerSupportsCustomPolicy}
                            min={200}
                            max={customPolicy.targetBitrateKbps}
                            step={500}
                            value={customPolicy.referenceBitrateKbps}
                            onChange={(e) => {
                              const v = Math.max(
                                200,
                                Math.min(customPolicy.targetBitrateKbps, Number(e.target.value) || 200),
                              );
                              setCustomPolicy((p) => ({
                                ...p,
                                referenceBitrateKbps: v,
                                followTargetBitrate: false,
                              }));
                            }}
                          />
                          <span style={{ color: 'var(--md-text-3)', fontSize: 11 }}>kb/s</span>
                        </span>
                      </label>
                    </div>
                    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap' }}>
                      <label
                        style={{
                          display: 'flex',
                          alignItems: 'center',
                          gap: 6,
                          cursor: peerSupportsCustomPolicy ? 'pointer' : 'not-allowed',
                          opacity: peerSupportsCustomPolicy ? 1 : 0.42,
                          fontSize: 11.5,
                        }}
                      >
                        <input
                          type="checkbox"
                          disabled={!peerSupportsCustomPolicy}
                          checked={customPolicy.followTargetBitrate}
                          onChange={(e) => {
                            const follow = e.target.checked;
                            setCustomPolicy((p) => ({
                              ...p,
                              followTargetBitrate: follow,
                              referenceBitrateKbps: follow
                                ? computeDefaultReferenceBitrate(p.targetBitrateKbps)
                                : p.referenceBitrateKbps,
                            }));
                          }}
                          style={{ accentColor: 'var(--md-primary)' }}
                        />
                        <span>{t.followTarget}</span>
                      </label>
                      <label style={{ display: 'flex', alignItems: 'center', gap: 6, cursor: 'pointer', fontSize: 11.5 }}>
                        <input
                          type="checkbox"
                          checked={customPolicy.unlockHighFps}
                          onChange={(e) => {
                            const unlock = e.target.checked;
                            setCustomPolicy((p) => ({
                              ...p,
                              unlockHighFps: unlock,
                              maxFps: unlock ? p.maxFps : Math.min(120, p.maxFps),
                              minFps: unlock ? p.minFps : Math.min(120, p.minFps),
                            }));
                          }}
                          style={{ accentColor: 'var(--md-primary)' }}
                        />
                        <span>{t.unlock240Fps}</span>
                      </label>
                    </div>
                  </div>
                )}

                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                  <span
                    style={{
                      fontSize: 11,
                      color: customPolicyDirty
                        ? '#fbbf24'
                        : policyStatus
                          ? policyStatus.accepted
                            ? 'var(--md-primary)'
                            : '#f28b82'
                          : 'var(--md-text-3)',
                    }}
                  >
                    {customPolicyDirty
                      ? t.policyDirtyHint
                      : policyStatus
                        ? policyStatus.accepted
                          ? `${t.policyApplied}: ${policyStatus.appliedBitrateKbps || policyStatus.targetBitrateKbps} kb/s · ${policyStatus.appliedFps || policyStatus.maxFps} FPS`
                          : policyStatus.reason || 'Rejected'
                        : `${(customPolicy.targetBitrateKbps / 1000).toFixed(1)} Mb/s · ${customPolicy.maxFps} FPS`}
                  </span>
                  <button
                    type="button"
                    className={`btn-primary ${customPolicyDirty ? 'btn-apply-dirty' : ''}`}
                    style={{ height: 28, padding: '0 13px', fontSize: 12, flexShrink: 0 }}
                    onClick={() => {
                      const effectiveRef = customPolicy.followTargetBitrate
                        ? computeDefaultReferenceBitrate(customPolicy.targetBitrateKbps)
                        : Math.min(customPolicy.targetBitrateKbps, customPolicy.referenceBitrateKbps);
                      const normalizedPolicy: CustomVideoPolicyPrefs = {
                        ...customPolicy,
                        referenceBitrateKbps: effectiveRef,
                      };
                      setCustomPolicy(normalizedPolicy);
                      setAppliedCustomPolicy(normalizedPolicy);
                      const nextPrefs: WebClientPreferences = {
                        ...preferences,
                        defaultQuality: 'custom',
                        customVideoPolicy: normalizedPolicy,
                      };
                      savePreferences(nextPrefs);
                      updatePeerPrefs(target.id, {
                        quality: 'custom',
                        customVideoPolicy: normalizedPolicy,
                      });
                      sessionRef.current?.setCustomVideoPolicy({
                        targetBitrateKbps: normalizedPolicy.targetBitrateKbps,
                        referenceBitrateKbps: normalizedPolicy.referenceBitrateKbps,
                        minFps: normalizedPolicy.minFps,
                        maxFps: normalizedPolicy.maxFps,
                      });
                    }}
                  >
                    {t.applyPolicy}
                  </button>
                </div>
              </div>
            )}

            {/* Audio quality tier selector: collapsed shows tier name only; expanded shows grey technical details */}
            {peerSupportsAudioQuality && (
              <div
                style={{
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 6,
                  padding: '8px 10px',
                  borderRadius: 12,
                  background: 'var(--md-surface-container)',
                  border: '1px solid var(--md-card-outline)',
                  fontSize: 12,
                  width: '100%',
                  boxSizing: 'border-box',
                }}
              >
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                  <span style={{ color: 'var(--md-text-2)' }}>{t.menuAudioQuality}</span>
                  <button
                    type="button"
                    onClick={() => setShowAudioDropdown((v) => !v)}
                    style={{
                      height: 28,
                      padding: '0 10px',
                      borderRadius: 8,
                      border: '1px solid var(--md-card-outline)',
                      background: 'var(--md-field)',
                      color: 'var(--md-text)',
                      fontSize: 12,
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: 6,
                      cursor: 'pointer',
                      flexShrink: 0,
                    }}
                  >
                    <span>{audioTiers.find((x) => x.key === audioTier)?.label || audioTier}</span>
                    <ChevronDown size={13} />
                  </button>
                </div>
                {showAudioDropdown && (
                  <div
                    style={{
                      display: 'flex',
                      flexDirection: 'column',
                      gap: 2,
                      padding: 4,
                      borderRadius: 10,
                      background: 'var(--md-surface)',
                      border: '1px solid var(--md-card-outline)',
                      width: '100%',
                      boxSizing: 'border-box',
                    }}
                  >
                    {audioTiers.map((tier) => {
                      const active = tier.key === audioTier;
                      return (
                        <button
                          key={tier.key}
                          type="button"
                          onClick={() => {
                            const nextTier = tier.key as AudioQualityPref;
                            setAudioTier(nextTier);
                            setShowAudioDropdown(false);
                            updatePeerPrefs(target.id, { audioQuality: nextTier });
                            try {
                              window.localStorage.setItem(`rwc_audio_tier_${target.id}`, nextTier);
                            } catch {}
                            sessionRef.current?.setAudioQuality(nextTier);
                          }}
                          style={{
                            width: '100%',
                            border: 'none',
                            borderRadius: 7,
                            padding: '6px 8px',
                            background: active ? 'var(--md-selected)' : 'transparent',
                            color: active ? 'var(--md-on-selected)' : 'var(--md-text)',
                            textAlign: 'left',
                            cursor: 'pointer',
                            display: 'flex',
                            flexDirection: 'column',
                            gap: 2,
                            whiteSpace: 'normal',
                          }}
                        >
                          <span style={{ fontSize: 12, fontWeight: active ? 600 : 500 }}>
                            {tier.label}
                          </span>
                          <span style={{ fontSize: 10.5, color: 'var(--md-text-3)', lineHeight: 1.3 }}>
                            {tier.detail}
                          </span>
                        </button>
                      );
                    })}
                  </div>
                )}
                {audioQualityStatus && (
                  <div style={{ fontSize: 11, color: 'var(--md-text-2)', lineHeight: 1.35 }}>
                    {formatAudioStatusLine(audioQualityStatus, t)}
                  </div>
                )}
              </div>
            )}

            {virtualDisplays?.supported && (
              <div
                style={{
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 6,
                  padding: '8px 10px',
                  borderRadius: 10,
                  background: 'var(--md-surface-container)',
                  border: '1px solid var(--md-card-outline)',
                }}
              >
                <div style={{ fontSize: 11.5, fontWeight: 500, color: 'var(--md-text-2)' }}>
                  {`${t.virtualDisplay} (${t.virtualDisplayCount}: ${
                    virtualDisplays.iddImpl === 'amyuni_idd'
                      ? virtualDisplays.amyuniCount
                      : virtualDisplays.rustdeskIndices.length
                  })`}
                </div>
                <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                  <button
                    type="button"
                    className="gem-chip"
                    style={{ height: 26, padding: '0 9px', fontSize: 11.5 }}
                    onClick={() => {
                      const nextIdx =
                        virtualDisplays.iddImpl === 'rustdesk_idd'
                          ? [1, 2, 3, 4, 5].find(
                              (i) => !virtualDisplays.rustdeskIndices.includes(i),
                            ) ?? 1
                          : 0;
                      sessionRef.current?.toggleVirtualDisplay(nextIdx, true);
                    }}
                  >
                    <Plus size={12} />
                    <span>{t.virtualDisplayAdd}</span>
                  </button>
                  {(virtualDisplays.amyuniCount > 0 ||
                    virtualDisplays.rustdeskIndices.length > 0) && (
                    <button
                      type="button"
                      className="gem-chip"
                      style={{ height: 26, padding: '0 9px', fontSize: 11.5 }}
                      onClick={() => {
                        const rmIdx =
                          virtualDisplays.iddImpl === 'rustdesk_idd'
                            ? virtualDisplays.rustdeskIndices[
                                virtualDisplays.rustdeskIndices.length - 1
                              ]
                            : 0;
                        sessionRef.current?.toggleVirtualDisplay(rmIdx, false);
                      }}
                    >
                      <Trash2 size={12} />
                      <span>{t.virtualDisplayRemove}</span>
                    </button>
                  )}
                  {(virtualDisplays.amyuniCount > 1 ||
                    virtualDisplays.rustdeskIndices.length > 1) && (
                    <button
                      type="button"
                      className="gem-chip"
                      style={{ height: 26, padding: '0 9px', fontSize: 11.5 }}
                      onClick={() => sessionRef.current?.toggleVirtualDisplay(-1, false)}
                    >
                      <Trash2 size={12} color="var(--md-red)" />
                      <span>{t.virtualDisplayRemoveAll}</span>
                    </button>
                  )}
                </div>
              </div>
            )}

            <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
              <button
                type="button"
                className={`gem-chip ${scaleMode === 'fit' ? 'is-active' : ''}`}
                style={{ height: 28, padding: '0 10px', fontSize: 12 }}
                onClick={() => setScaleMode('fit')}
              >
                {t.scaleFit}
              </button>
              <button
                type="button"
                className={`gem-chip ${scaleMode === 'original' ? 'is-active' : ''}`}
                style={{ height: 28, padding: '0 10px', fontSize: 12 }}
                onClick={() => setScaleMode('original')}
              >
                {t.scaleOriginal}
              </button>
            </div>
              </>
            )}

            {(isPcSessionBar || menuTab === 'control') && (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                <div>
                  <div className="capsule-section-label">{t.controlTogglesSection}</div>
                  <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                    <button
                      type="button"
                      className={`gem-chip ${showRemoteCursor ? 'is-active' : ''}`}
                      style={{ height: 28, padding: '0 10px', fontSize: 12 }}
                      title={t.remoteCursorTitle}
                      onClick={() => {
                        const next = !showRemoteCursor;
                        setShowRemoteCursor(next);
                        updatePeerPrefs(target.id, { showRemoteCursor: next });
                        sessionRef.current?.setShowRemoteCursor(next);
                      }}
                    >
                      <MousePointer2 size={12} />
                      <span>{t.remoteCursor}</span>
                    </button>
                    <button
                      type="button"
                      className={`gem-chip ${showMyCursor ? 'is-active' : ''}`}
                      style={{ height: 28, padding: '0 10px', fontSize: 12 }}
                      onClick={() => {
                        const next = !showMyCursor;
                        setShowMyCursor(next);
                        updatePeerPrefs(target.id, { showMyCursor: next });
                        sessionRef.current?.setShowMyCursor(next);
                      }}
                    >
                      <MousePointer2 size={12} />
                      <span>{t.showMyCursor}</span>
                    </button>
                    <button
                      type="button"
                      className={`gem-chip ${viewOnly ? 'is-active' : ''}`}
                      style={{ height: 28, padding: '0 10px', fontSize: 12 }}
                      onClick={() => {
                        const next = !viewOnly;
                        setViewOnly(next);
                        updatePeerPrefs(target.id, { viewOnly: next });
                        if (next) {
                          if (pointerLockedRef.current) document.exitPointerLock?.();
                          sessionRef.current?.releaseAllInputs();
                        }
                        sessionRef.current?.setViewOnly(next, showRemoteCursor, showMyCursor);
                      }}
                    >
                      <Eye size={12} />
                      <span>{t.viewOnlyMode}</span>
                    </button>
                    <button
                      type="button"
                      className={`gem-chip ${reverseMouseWheel ? 'is-active' : ''}`}
                      style={{ height: 28, padding: '0 10px', fontSize: 12 }}
                      onClick={() => {
                        const next = !reverseMouseWheel;
                        setReverseMouseWheel(next);
                        updatePeerPrefs(target.id, { reverseMouseWheel: next });
                      }}
                    >
                      <ArrowUpDown size={12} />
                      <span>{t.reverseMouseWheel}</span>
                    </button>
                    {!isPcSessionBar && (
                      <>
                        <button
                          type="button"
                          className={`gem-chip ${pointerLocked && !gameModeActive ? 'is-active' : ''}`}
                          style={{ height: 28, padding: '0 10px', fontSize: 12 }}
                          onClick={() => {
                            setShowMenu(false);
                            togglePointerLock('relative');
                          }}
                        >
                          <Crosshair size={12} />
                          <span>{t.relativeMouse}</span>
                        </button>
                        <button
                          type="button"
                          className={`gem-chip ${pointerLocked && gameModeActive ? 'is-active' : ''}`}
                          style={{ height: 28, padding: '0 10px', fontSize: 12 }}
                          onClick={() => {
                            setShowMenu(false);
                            handleOpenGameMouse();
                          }}
                        >
                          <Gamepad2 size={12} />
                          <span>{t.gameMouseMode}</span>
                        </button>
                        <button
                          type="button"
                          className={`gem-chip ${blockInput ? 'is-active' : ''}`}
                          style={{
                            height: 28,
                            padding: '0 10px',
                            fontSize: 12,
                            ...(blockInput ? { background: 'rgba(242,139,130,0.22)', color: '#f28b82' } : {}),
                          }}
                          onClick={() => {
                            const next = !blockInput;
                            setBlockInput(next);
                            sessionRef.current?.setBlockInput(next);
                          }}
                        >
                          <Ban size={12} />
                          <span>{blockInput ? t.unblockInput : t.blockInput}</span>
                        </button>
                        {!isTouchDevice && (
                          <button
                            type="button"
                            className={`gem-chip ${touchMode === 'native' ? 'is-active' : ''}`}
                            style={{ height: 28, padding: '0 10px', fontSize: 12 }}
                            onClick={() => {
                              setTouchMode((m) =>
                                m === 'native'
                                  ? 'trackpad'
                                  : m === 'direct' && peerSupportsMultiTouch
                                    ? 'native'
                                    : 'direct',
                              );
                            }}
                          >
                            <Hand size={12} />
                            <span>
                              {touchMode === 'native' ? t.touchNative : touchMode === 'direct' ? t.touchDirect : t.touchTrackpad}
                            </span>
                          </button>
                        )}
                      </>
                    )}
                    {isPcSessionBar && (
                      <>
                        <button
                          type="button"
                          className={`gem-chip ${showHud ? 'is-active' : ''}`}
                          style={{ height: 28, padding: '0 10px', fontSize: 12 }}
                          onClick={() => setShowHud((v) => !v)}
                        >
                          <Activity size={12} />
                          <span>{t.qualityMonitorHud}</span>
                        </button>
                        <button
                          type="button"
                          className={`gem-chip ${muted ? 'is-active' : ''}`}
                          style={{ height: 28, padding: '0 10px', fontSize: 12 }}
                          onClick={() => {
                            sessionRef.current?.unlockAudio();
                            setMuted((m) => {
                              const next = !m;
                              sessionRef.current?.setAudioMuted(next);
                              sessionRef.current?.setHostAudioDisabled(next);
                              return next;
                            });
                          }}
                        >
                          {muted ? <VolumeX size={12} /> : <Volume2 size={12} />}
                          <span>{muted ? t.mutedLabel : t.muteAudio}</span>
                        </button>
                      </>
                    )}
                  </div>
                </div>

                <div style={{ borderTop: '1px solid var(--md-line)', paddingTop: 8 }}>
                  <div className="capsule-section-label">{t.controlToolsSection}</div>
                  <div className="capsule-action-grid">
                    <button
                      type="button"
                      className={`capsule-action-tile ${showChat && !chatMinimized ? 'is-active' : ''}`}
                      onClick={() => {
                        if (showChat && chatMinimized) {
                          setChatMinimized(false);
                        } else {
                          setShowChat((v) => !v);
                          setChatMinimized(false);
                        }
                        setShowMenu(false);
                      }}
                    >
                      <MessageSquare size={13} />
                      <span>{unreadChat > 0 ? `${t.chat} (${unreadChat})` : t.chat}</span>
                    </button>
                    {!isPcSessionBar && (
                      <button
                        type="button"
                        className={`capsule-action-tile ${showFiles ? 'is-active' : ''}`}
                        onClick={() => {
                          setShowFiles((v) => !v);
                          setShowMenu(false);
                        }}
                      >
                        <FolderOpen size={13} />
                        <span>{t.pinFileTransfer}</span>
                      </button>
                    )}
                    {!isPcSessionBar && peerSupportsTerminal && (
                      <button
                        type="button"
                        className="capsule-action-tile"
                        onClick={() => {
                          onOpenTerminal(target, sessionPassword, `[${peerHostname}]`);
                          setShowMenu(false);
                        }}
                      >
                        <TerminalSquare size={13} />
                        <span>{t.pinTerminal}</span>
                      </button>
                    )}
                    {!isPcSessionBar && (
                      <button
                        type="button"
                        className="capsule-action-tile"
                        onClick={() => {
                          sessionRef.current?.sendCtrlAltDel();
                          setShowMenu(false);
                        }}
                      >
                        <ShieldAlert size={13} />
                        <span>Ctrl+Alt+Del</span>
                      </button>
                    )}
                    <button
                      type="button"
                      className="capsule-action-tile"
                      onClick={() => {
                        sessionRef.current?.requestRefresh();
                        setShowMenu(false);
                      }}
                    >
                      <RefreshCw size={13} />
                      <span>{t.refreshVideo}</span>
                    </button>
                    {!isPcSessionBar && !isTouchDevice && (
                      <button
                        type="button"
                        className="capsule-action-tile"
                        onClick={() => {
                          setShowMenu(false);
                          imeInputRef.current?.focus();
                        }}
                      >
                        <Keyboard size={13} />
                        <span>{t.softKeyboard}</span>
                      </button>
                    )}
                  </div>
                </div>
              </div>
            )}
          </div>
        </div>
      )}

      {showHud && (
        <aside
          className={`remote-hud ${preferences.hudStyle === 'pc-passthrough' ? 'is-passthrough' : ''}`}
        >
          <div className="hud-row">
            <span>Route</span>
            <span>{routeLabel}</span>
          </div>
          <div className="hud-row">
            <span>Codec</span>
            <span>{metrics.codec}</span>
          </div>
          <div className="hud-row">
            <span>Size</span>
            <span>
              {activeDisplay?.width && metrics.width
                ? `${activeDisplay.width}×${activeDisplay.height} → ${metrics.width}×${metrics.height}`
                : metrics.width > 0
                  ? `${metrics.width}×${metrics.height}`
                  : '-'}
            </span>
          </div>
          <div className="hud-row">
            <span>FPS</span>
            <span>
              {metrics.encoderFps !== undefined
                ? `${metrics.fps} / ${metrics.encoderFps} enc`
                : metrics.fps}
            </span>
          </div>
          <div className="hud-row">
            <span>Bitrate</span>
            <span>{metrics.bitrateKbps} kb/s</span>
          </div>
          {metrics.targetBitrateKbps !== undefined && metrics.targetBitrateKbps > 0 && (
            <div className="hud-row">
              <span>Budget</span>
              <span>
                {metrics.targetBitrateKbps}
                {metrics.referenceBitrateKbps ? ` / ${metrics.referenceBitrateKbps}` : ''} kb/s
              </span>
            </div>
          )}
          <div className="hud-row">
            <span>RTT</span>
            <span>{metrics.rttMs > 0 ? `${metrics.rttMs} ms` : '-'}</span>
          </div>
          {typeof metrics.decodeQueueSize === 'number' && metrics.decodeQueueSize > 0 && (
            <div className="hud-row">
              <span>Queue</span>
              <span>{metrics.decodeQueueSize}</span>
            </div>
          )}
          {typeof metrics.lossPercent === 'number' && metrics.lossPercent > 0 && (
            <div className="hud-row">
              <span>Loss</span>
              <span>{metrics.lossPercent}%</span>
            </div>
          )}
          {metrics.relayHost && route === 'wss-relay' && (
            <div className="hud-row">
              <span>Relay</span>
              <span>{metrics.relayHost}</span>
            </div>
          )}
        </aside>
      )}

      {/* Hidden IME input for mobile virtual keyboard + CJK composition */}
      <input
        ref={imeInputRef}
        type="text"
        tabIndex={-1}
        style={{
          position: 'fixed',
          opacity: 0,
          pointerEvents: 'none',
          width: 1,
          height: 1,
          bottom: 0,
          left: 0,
        }}
        onCompositionStart={() => {
          imeComposingRef.current = true;
        }}
        onCompositionEnd={(e) => {
          imeComposingRef.current = false;
          const text = e.currentTarget.value;
          e.currentTarget.value = '';
          if (text) sessionRef.current?.typeUnicodeText(text);
        }}
        onInput={(e) => {
          const native = e.nativeEvent as InputEvent;
          if (
            imeComposingRef.current ||
            native.isComposing ||
            native.inputType === 'insertCompositionText'
          ) {
            return;
          }
          const text = e.currentTarget.value;
          e.currentTarget.value = '';
          if (text) {
            sessionRef.current?.typeUnicodeText(text);
          }
        }}
      />

      {touchNotice && (
        <div
          className="remote-hud"
          style={{
            top: 68,
            left: '50%',
            right: 'auto',
            transform: 'translateX(-50%)',
            padding: '8px 14px',
            fontSize: 12.5,
          }}
        >
          {touchNotice}
        </div>
      )}

      <canvas
        ref={canvasRef}
        className="remote-canvas"
        style={{
          ...canvasStyle,
          // Hardware OS cursor when Web drives pointer inside canvas (0ms latency, zero blocking feel);
          // supports up to 128x128 HiDPI cursors natively. Hide native cursor only in PointerLock
          // or for oversized (>128px) custom cursors; keep local default cursor in view-only mode.
          cursor: pointerLocked
            ? 'none'
            : !viewOnly && showRemoteCursor && remoteCursorShape
              ? remoteCursorShape.width <= 128 && remoteCursorShape.height <= 128
                ? `url("${remoteCursorShape.dataUrl}") ${Math.max(0, Math.min(remoteCursorShape.width - 1, remoteCursorShape.hotx))} ${Math.max(0, Math.min(remoteCursorShape.height - 1, remoteCursorShape.hoty))}, ${remoteCursor}`
                : 'none'
              : viewOnly
                ? 'default'
                : remoteCursor,
          touchAction: 'none',
          transform:
            canvasZoom > 1.01
              ? `translate(${Math.round(canvasPan.x)}px, ${Math.round(canvasPan.y)}px) scale(${canvasZoom})`
              : undefined,
          transformOrigin: 'center center',
        }}
        tabIndex={0}
        onContextMenu={(e) => e.preventDefault()}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerLeave={() => {
          pointerInsideCanvasRef.current = false;
          syncCursorOverlayDom();
        }}
        onPointerUp={handlePointerUp}
        onPointerCancel={handlePointerUp}
        onKeyDown={handleKeyDown}
        onKeyUp={handleKeyUp}
      />

      {!connected && !authState && (
        <div className="remote-status-overlay">
          <div className="status-box">
            <h3 style={{ margin: 0, fontWeight: 500 }}>
              {errorText
                ? t.connectFailed
                : remoteClosedReason
                  ? t.peerDisconnected
                  : `${t.connectingTo} ${target.alias || target.id}`}
            </h3>
            <p style={{ margin: 0, fontSize: 13.5, color: 'var(--md-text-2)' }}>
              {errorText || remoteClosedReason || statusText}
            </p>
            <div style={{ display: 'flex', gap: 10, justifyContent: 'center' }}>
              {(errorText || remoteClosedReason) && (
                <button
                  type="button"
                  className="btn-primary"
                  onClick={() => {
                    rwcLog.info('session', 'User triggered manual reconnect');
                    setSessionAttempt((n) => n + 1);
                  }}
                >
                  <RotateCcw size={14} />
                  <span>{t.reconnect}</span>
                </button>
              )}
              <button
                type="button"
                className="btn-tonal"
                onClick={() => {
                  sessionRef.current?.close('', false);
                  onExit();
                }}
              >
                {t.backToList}
              </button>
            </div>
          </div>
        </div>
      )}

      {authState && !connected && (
        <div className="dialog-backdrop">
          <form className="dialog-card" onSubmit={handlePasswordSubmit}>
            <h2>{t.authTitle}</h2>
            <p className="dialog-sub">
              {authState.mode === 'click-only'
                ? t.authNoPassword
                : authState.error || t.authBothHint}
            </p>

            {authState.mode === 'both' && (
              <>
                <div className="field-group">
                  <label>{t.devicePassword}</label>
                  <input
                    type="password"
                    value={passwordInput}
                    onChange={(e) => setPasswordInput(e.target.value)}
                    placeholder={t.enterPasswordPlaceholder}
                    autoFocus
                  />
                </div>
                <label
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    gap: 8,
                    fontSize: 13,
                    color: 'var(--md-text-2)',
                    marginBottom: 14,
                    cursor: 'pointer',
                  }}
                >
                  <input
                    type="checkbox"
                    checked={rememberPassword}
                    onChange={(e) => setRememberPassword(e.target.checked)}
                    style={{ accentColor: 'var(--md-primary)' }}
                  />
                  <span>{t.rememberPassword}</span>
                </label>
              </>
            )}

            <div className="dialog-actions">
              <button
                type="button"
                className="btn-ghost"
                onClick={() => {
                  sessionRef.current?.close('', false);
                  onExit();
                }}
              >
                {t.cancel}
              </button>
              {authState.mode === 'both' && (
                <button type="submit" className="btn-primary" disabled={!passwordInput}>
                  {t.confirmConnect}
                </button>
              )}
            </div>
          </form>
        </div>
      )}

      {windowsSessions && (
        <div className="dialog-backdrop" style={{ zIndex: 550 }}>
          <div className="dialog-card" style={{ maxWidth: 420 }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 4 }}>
              <Users size={18} color="var(--md-primary)" />
              <h2 style={{ margin: 0 }}>{t.winSessionTitle}</h2>
            </div>
            <p className="dialog-sub">
              {t.winSessionDesc}
            </p>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 8, marginBottom: 16 }}>
              {windowsSessions.sessions.map((s) => {
                const isCur = s.sid === windowsSessions.currentSid;
                return (
                  <button
                    key={s.sid}
                    type="button"
                    className="gem-chip"
                    style={{
                      width: '100%',
                      height: 44,
                      padding: '0 14px',
                      justifyContent: 'space-between',
                      borderRadius: 12,
                      fontSize: 13.5,
                    }}
                    onClick={() => {
                      selectedWindowsSidRef.current = s.sid;
                      setWindowsSessions(null);
                      sessionRef.current?.selectWindowsSession(s.sid);
                    }}
                  >
                    <span style={{ fontWeight: 500 }}>{s.name || `Session ${s.sid}`}</span>
                    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 12, color: 'var(--md-text-3)' }}>
                      {isCur && (
                        <span className="status-pill is-webrtc" style={{ height: 20, fontSize: 11 }}>
                          {t.winSessionCurrent}
                        </span>
                      )}
                      <span>SID {s.sid}</span>
                    </span>
                  </button>
                );
              })}
            </div>
            <div className="dialog-actions">
              <button
                type="button"
                className="btn-ghost"
                onClick={() => {
                  setWindowsSessions(null);
                  sessionRef.current?.close('', false);
                  onExit();
                }}
              >
                {t.cancel}
              </button>
            </div>
          </div>
        </div>
      )}

      {showClipboard && (
        <KvmClipboardDialog
          t={t}
          remoteClipboard={remoteClip}
          onSendText={(text) => sessionRef.current?.sendClipboardText(text)}
          onTypeText={(text) => sessionRef.current?.typeUnicodeText(text)}
          onSendImagePng={(png) => sessionRef.current?.sendClipboardImagePng(png)}
          onClose={() => setShowClipboard(false)}
        />
      )}

      {/* Zero-re-render DOM-driven remote cursor overlay (shown on pointerLeave, host warp, or PointerLock) */}
      {connected && showRemoteCursor && (
        <div
          ref={cursorOverlayRef}
          style={{
            position: 'fixed',
            left: 0,
            top: 0,
            opacity: 0,
            willChange: 'transform',
            pointerEvents: 'none',
            zIndex: 75,
          }}
        >
          {remoteCursorShape ? (
            <img
              src={remoteCursorShape.dataUrl}
              alt=""
              style={{
                display: 'block',
                width: remoteCursorShape.width,
                height: remoteCursorShape.height,
              }}
            />
          ) : (
            <div
              style={{
                width: 12,
                height: 12,
                borderRadius: '50%',
                border: '2px solid #fff',
                boxShadow: '0 0 4px rgba(0,0,0,0.8)',
              }}
            />
          )}
        </div>
      )}

      {showGameMouseDialog && (
        <div className="dialog-backdrop" style={{ zIndex: 560 }} onClick={() => setShowGameMouseDialog(false)}>
          <div
            className="dialog-card"
            style={{ maxWidth: 440 }}
            onClick={(e) => e.stopPropagation()}
          >
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 4 }}>
              <Gamepad2 size={18} color="var(--md-primary)" />
              <h2 style={{ margin: 0 }}>{t.gameMouseDialogTitle}</h2>
            </div>
            <p className="dialog-sub">{t.gameMouseDialogDesc}</p>

            <div className="field-group">
              <label>{t.gameMouseBackend}</label>
              <select
                value={gameMouseBackend}
                onChange={(e) => {
                  const next = e.target.value as GameMouseBackendPref;
                  setGameMouseBackend(next);
                  updatePeerPrefs(target.id, { gameMouseBackend: next });
                }}
                style={{
                  width: '100%',
                  height: 38,
                  padding: '0 12px',
                  borderRadius: 10,
                  border: '1px solid var(--md-card-outline)',
                  background: 'var(--md-surface-container-high)',
                  color: 'var(--md-text)',
                  fontSize: 13.5,
                }}
              >
                <option value="auto">{t.backendAuto}</option>
                <option value="zako">
                  {`${t.backendZako}${hostInputBackends ? ` (${hostInputBackends.zako === 'ready' ? t.backendReady : t.backendUnavailable})` : ''}`}
                </option>
                <option value="gvinput">
                  {`${t.backendGvInput}${hostInputBackends ? ` (${hostInputBackends.gvinput === 'ready' ? t.backendReady : t.backendUnavailable})` : ''}`}
                </option>
                <option value="uuycinput">
                  {`${t.backendUuycInput}${hostInputBackends ? ` (${hostInputBackends.uuycinput === 'ready' ? t.backendReady : t.backendUnavailable})` : ''}`}
                </option>
                <option value="sendinput">{t.backendSendInput}</option>
              </select>
            </div>

            <div className="field-group">
              <label>{t.gameKeyboardBackend}</label>
              <select
                value={gameKeyboardBackend}
                onChange={(e) => {
                  const next = e.target.value as GameKeyboardBackendPref;
                  setGameKeyboardBackend(next);
                  updatePeerPrefs(target.id, { gameKeyboardBackend: next });
                }}
                style={{
                  width: '100%',
                  height: 38,
                  padding: '0 12px',
                  borderRadius: 10,
                  border: '1px solid var(--md-card-outline)',
                  background: 'var(--md-surface-container-high)',
                  color: 'var(--md-text)',
                  fontSize: 13.5,
                }}
              >
                <option value="auto">{t.backendAuto}</option>
                <option value="gvinput">
                  {`${t.backendGvInput}${hostInputBackends ? ` (${hostInputBackends.gvinput === 'ready' ? t.backendReady : t.backendUnavailable})` : ''}`}
                </option>
                <option value="uuycinput">
                  {`${t.backendUuycInput}${hostInputBackends ? ` (${hostInputBackends.uuycinput === 'ready' ? t.backendReady : t.backendUnavailable})` : ''}`}
                </option>
                <option value="sendinput">{t.backendSendInput}</option>
              </select>
            </div>

            <div className="dialog-actions">
              <button
                type="button"
                className="btn-ghost"
                onClick={() => setShowGameMouseDialog(false)}
              >
                {t.cancel}
              </button>
              <button
                type="button"
                className="btn-primary"
                onClick={() => {
                  setShowGameMouseDialog(false);
                  togglePointerLock('game');
                }}
              >
                {t.gameMouseEnter}
              </button>
            </div>
          </div>
        </div>
      )}

      {showChat &&
        (chatMinimized ? (
          <button
            type="button"
            onClick={() => setChatMinimized(false)}
            style={{
              position: 'fixed',
              right: 18,
              bottom: 18,
              zIndex: 220,
              display: 'inline-flex',
              alignItems: 'center',
              gap: 8,
              height: 38,
              padding: '0 14px',
              borderRadius: 9999,
              border: '1px solid var(--md-card-outline)',
              background: 'var(--md-surface-container-high)',
              color: 'var(--md-text)',
              boxShadow: '0 8px 24px rgba(0, 0, 0, 0.35)',
              cursor: 'pointer',
              fontSize: 13,
              fontWeight: 500,
            }}
          >
            <MessageSquare size={15} color="var(--md-primary)" />
            <span>{`${t.chatTitle} · ${peerHostname}`}</span>
            {unreadChat > 0 && (
              <span
                style={{
                  minWidth: 18,
                  height: 18,
                  padding: '0 5px',
                  borderRadius: 9999,
                  background: '#f28b82',
                  color: '#1b1b1f',
                  fontSize: 11,
                  fontWeight: 700,
                  display: 'inline-flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                }}
              >
                {unreadChat}
              </span>
            )}
          </button>
        ) : (
          <aside
            style={{
              position: 'fixed',
              ...(chatPos
                ? { left: chatPos.x, top: chatPos.y }
                : { right: 18, bottom: 18 }),
              width: 'min(340px, calc(100vw - 24px))',
              height: 'min(420px, calc(100vh - 96px))',
              zIndex: 220,
              display: 'flex',
              flexDirection: 'column',
              borderRadius: 16,
              background: 'var(--md-surface-container-high)',
              border: '1px solid var(--md-card-outline)',
              boxShadow: '0 14px 36px rgba(0, 0, 0, 0.35)',
              overflow: 'hidden',
            }}
          >
            <div
              onPointerDown={startChatDrag}
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                padding: '10px 14px',
                borderBottom: '1px solid var(--md-card-outline)',
                cursor: 'grab',
                userSelect: 'none',
              }}
            >
              <div style={{ display: 'flex', alignItems: 'center', gap: 8, fontWeight: 600, fontSize: 13.5 }}>
                <MessageSquare size={15} color="var(--md-primary)" />
                <span>{`${t.chatTitle} · ${peerHostname}`}</span>
              </div>
              <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
                <button
                  type="button"
                  className="icon-btn"
                  style={{ width: 28, height: 28 }}
                  title={t.chatMinimize}
                  onClick={() => setChatMinimized(true)}
                >
                  <Minus size={15} />
                </button>
                <button
                  type="button"
                  className="icon-btn"
                  style={{ width: 28, height: 28 }}
                  title={t.close}
                  onClick={() => setShowChat(false)}
                >
                  <X size={15} />
                </button>
              </div>
            </div>
            <div
              ref={chatScrollRef}
              style={{
                flex: 1,
                overflowY: 'auto',
                padding: 12,
                display: 'flex',
                flexDirection: 'column',
                gap: 8,
              }}
            >
              {chatMessages.length === 0 ? (
                <div
                  style={{
                    margin: 'auto',
                    fontSize: 12.5,
                    color: 'var(--md-text-3)',
                  }}
                >
                  {t.chatEmpty}
                </div>
              ) : (
                chatMessages.map((m) => (
                  <div
                    key={m.id}
                    style={{
                      alignSelf: m.from === 'me' ? 'flex-end' : 'flex-start',
                      maxWidth: '84%',
                      padding: '7px 11px',
                      borderRadius: 12,
                      fontSize: 13,
                      lineHeight: 1.4,
                      whiteSpace: 'pre-wrap',
                      wordBreak: 'break-word',
                      background:
                        m.from === 'me' ? 'var(--md-primary)' : 'var(--md-surface-container)',
                      color: m.from === 'me' ? 'var(--md-on-primary, #fff)' : 'var(--md-text)',
                    }}
                  >
                    {m.text}
                  </div>
                ))
              )}
            </div>
            <form
              onSubmit={(e) => {
                e.preventDefault();
                const text = chatDraft.trim();
                if (!text || !connected) return;
                sessionRef.current?.sendChatMessage(text);
                setChatMessages((prev) => [
                  ...prev,
                  {
                    id: `me-${Date.now()}-${Math.random().toString(16).slice(2)}`,
                    from: 'me',
                    text,
                    timestamp: Date.now(),
                  },
                ]);
                setChatDraft('');
              }}
              style={{
                display: 'flex',
                gap: 6,
                padding: '8px 10px',
                borderTop: '1px solid var(--md-card-outline)',
              }}
            >
              <input
                type="text"
                value={chatDraft}
                onChange={(e) => setChatDraft(e.target.value)}
                placeholder={t.chatPlaceholder}
                style={{
                  flex: 1,
                  height: 34,
                  padding: '0 10px',
                  borderRadius: 10,
                  border: '1px solid var(--md-card-outline)',
                  background: 'var(--md-surface-container)',
                  color: 'var(--md-text)',
                  fontSize: 13,
                  outline: 'none',
                }}
              />
              <button
                type="submit"
                className="btn-primary"
                disabled={!connected || !chatDraft.trim()}
                style={{ height: 34, padding: '0 12px', borderRadius: 10 }}
              >
                <Send size={14} />
              </button>
            </form>
          </aside>
        ))}

      <FileTransferPanel
        t={t}
        open={showFiles}
        target={target}
        serverConfig={serverConfig}
        authToken={authToken}
        clientDisplayName={clientDisplayName}
        password={sessionPassword}
        selectedWindowsSid={selectedWindowsSidRef.current}
        onClose={() => setShowFiles(false)}
      />
    </div>
  );
};
