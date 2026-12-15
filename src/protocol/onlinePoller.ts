import type { ServerConfig } from '@/types';
import { buildWsUrl } from '@/services/config';
import { decodeRendezvous, encodeRendezvous } from './codec';

const PUBLIC_SERVER_RE = /(^|\.)rustdesk\.com$/i;
const QUERY_TIMEOUT_MS = 4500;

export function isPublicRendezvousServer(idServer: string): boolean {
  const host = idServer
    .trim()
    .replace(/^wss?:\/\//i, '')
    .replace(/\/.*$/, '')
    .replace(/:\d+$/, '');
  return !host || PUBLIC_SERVER_RE.test(host);
}

/**
 * Matches desktop RustDesk (`peers_view.dart`): 6 s for self-hosted servers, 20 s for public servers.
 */
export function getOnlinePollIntervalMs(serverConfig: ServerConfig): number {
  return isPublicRendezvousServer(serverConfig.idServer) ? 20_000 : 6_000;
}

/**
 * Queries real-time peer online states directly from hbbs via WebSocket (`OnlineRequest` -> `OnlineResponse`),
 * supporting both HTTPS 443 reverse proxy (`/ws/id`) and direct `:21118` endpoints.
 * Purely informational: never prevents the user from attempting to connect to a peer.
 */
export function queryPeerOnlineStates(
  peerIds: string[],
  serverConfig: ServerConfig,
): Promise<Record<string, boolean>> {
  const uniqueIds = Array.from(new Set(peerIds.map((id) => id.trim()).filter(Boolean)));
  if (uniqueIds.length === 0) {
    return Promise.resolve({});
  }

  return new Promise((resolve) => {
    let settled = false;
    let ws: WebSocket | null = null;
    const finish = (result: Record<string, boolean>) => {
      if (settled) return;
      settled = true;
      window.clearTimeout(timer);
      try {
        ws?.close();
      } catch {}
      resolve(result);
    };

    const timer = window.setTimeout(() => finish({}), QUERY_TIMEOUT_MS);

    try {
      const url = buildWsUrl(serverConfig.idServer, 'id', serverConfig);
      ws = new WebSocket(url);
      ws.binaryType = 'arraybuffer';

      ws.onopen = () => {
        if (settled || !ws || ws.readyState !== WebSocket.OPEN) return;
        const payload = encodeRendezvous({
          online_request: {
            id: 'webclient2',
            peers: uniqueIds,
          },
        });
        ws.send(payload);
      };

      ws.onmessage = (ev) => {
        if (settled || !(ev.data instanceof ArrayBuffer)) return;
        try {
          const msg = decodeRendezvous(new Uint8Array(ev.data));
          const states = msg.online_response?.states;
          if (states instanceof Uint8Array) {
            const map: Record<string, boolean> = {};
            for (let i = 0; i < uniqueIds.length; i++) {
              const byteIdx = i >> 3;
              const bitIdx = 7 - (i & 7);
              const online =
                byteIdx < states.length && (states[byteIdx] & (1 << bitIdx)) !== 0;
              map[uniqueIds[i]] = online;
            }
            finish(map);
          }
        } catch {
          // ignore non-OnlineResponse frames
        }
      };

      ws.onerror = () => finish({});
      ws.onclose = () => finish({});
    } catch {
      finish({});
    }
  });
}
