import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import express from 'express';
import cors from 'cors';
import { Server as SocketIOServer } from 'socket.io';
import type {
  JoinRoomAck,
  JoinRoomPayload,
  RemoteControlDecisionPayload,
  RemoteControlRequestPayload,
  RemoteControlRevokePayload,
  WebRTCSignalPayload,
} from '@anydesk/shared';
import { loadConfig, type IceServerConfig, type ServerConfig } from './config.js';
import { RoomManager } from './roomManager.js';

export interface SignalingApp {
  app: express.Express;
  httpServer: http.Server;
  io: SocketIOServer;
  roomManager: RoomManager;
  config: ServerConfig;
}

export function createSignalingApp(customConfig?: Partial<ServerConfig>): SignalingApp {
  const baseConfig = loadConfig();
  const config: ServerConfig = {
    ...baseConfig,
    ...customConfig,
  };

  const app = express();
  app.use(cors({ origin: config.corsOrigins }));
  app.use(express.json());

  const roomManager = new RoomManager();

  app.get('/health', (_req, res) => {
    res.json({ ok: true, timestamp: Date.now() });
  });

  let meteredCache: { expiresAt: number; servers: IceServerConfig[] } | null = null;
  let cloudflareCache: { expiresAt: number; servers: IceServerConfig[] } | null = null;

  app.get('/api/ice-config', async (_req, res) => {
    const now = Date.now();
    const collected: IceServerConfig[] = [...config.iceServers];

    if (config.cloudflareTurnKeyId && config.cloudflareTurnApiToken) {
      if (cloudflareCache && cloudflareCache.expiresAt > now) {
        collected.push(...cloudflareCache.servers);
      } else {
        try {
          const cfUrl = `https://rtc.live.cloudflare.com/v1/turn/keys/${encodeURIComponent(config.cloudflareTurnKeyId)}/credentials/generate-ice-servers`;
          const upstream = await fetch(cfUrl, {
            method: 'POST',
            headers: {
              Authorization: `Bearer ${config.cloudflareTurnApiToken}`,
              'Content-Type': 'application/json',
            },
            body: JSON.stringify({ ttl: 86400 }),
          });
          if (upstream.ok) {
            const payload = (await upstream.json()) as { iceServers?: IceServerConfig | IceServerConfig[] };
            const dynamicServers = Array.isArray(payload.iceServers)
              ? payload.iceServers
              : payload.iceServers
                ? [payload.iceServers]
                : [];
            if (dynamicServers.length > 0) {
              cloudflareCache = { expiresAt: now + 5 * 60_000, servers: dynamicServers };
              collected.push(...dynamicServers);
            }
          }
        } catch {
          // Fall back to remaining configured STUN/TURN servers
        }
      }
    }

    if (config.meteredDomain && config.meteredApiKey) {
      if (meteredCache && meteredCache.expiresAt > now) {
        collected.push(...meteredCache.servers);
      } else {
        try {
          const domain = config.meteredDomain.replace(/^https?:\/\//, '').replace(/\/$/, '');
          const url = `https://${domain}/api/v1/turn/credentials?apiKey=${encodeURIComponent(config.meteredApiKey)}`;
          const upstream = await fetch(url);
          if (upstream.ok) {
            const dynamicServers = (await upstream.json()) as IceServerConfig[];
            if (Array.isArray(dynamicServers) && dynamicServers.length > 0) {
              meteredCache = { expiresAt: now + 5 * 60_000, servers: dynamicServers };
              collected.push(...dynamicServers);
            }
          }
        } catch {
          // Fall back to static STUN/TURN config
        }
      }
    }

    res.json({ iceServers: collected });
  });

  const __dirname = path.dirname(fileURLToPath(import.meta.url));
  const clientDistDir = process.env.CLIENT_DIST_DIR
    ? path.resolve(process.env.CLIENT_DIST_DIR)
    : path.resolve(__dirname, '../../client/dist');
  const clientIndexHtml = path.join(clientDistDir, 'index.html');

  if (fs.existsSync(clientIndexHtml)) {
    app.use(express.static(clientDistDir));
    app.get('*', (req, res, next) => {
      if (req.path.startsWith('/api') || req.path.startsWith('/socket.io') || req.path === '/health') {
        return next();
      }
      res.sendFile(clientIndexHtml);
    });
  }

  const httpServer = http.createServer(app);
  const io = new SocketIOServer(httpServer, {
    cors: {
      origin: config.corsOrigins,
      methods: ['GET', 'POST'],
    },
  });

  io.on('connection', (socket) => {
    socket.on('join-room', (payload: JoinRoomPayload, ack?: (res: JoinRoomAck) => void) => {
      if (!payload || typeof payload.meetId !== 'string' || (payload.role !== 'agent' && payload.role !== 'controller')) {
        ack?.({ ok: false, error: 'Invalid join-room payload.' });
        return;
      }

      const result = roomManager.joinRoom({
        socketId: socket.id,
        meetId: payload.meetId,
        name: typeof payload.name === 'string' ? payload.name : '',
        role: payload.role,
        pin: typeof payload.pin === 'string' ? payload.pin : undefined,
        platform: typeof payload.platform === 'string' ? payload.platform : undefined,
      });

      if (!result.ok || !result.room) {
        ack?.({ ok: false, error: result.error ?? 'Failed to join room.' });
        return;
      }

      if (result.replacedAgentId) {
        const oldSocket = io.sockets.sockets.get(result.replacedAgentId);
        oldSocket?.leave(result.room.meetId);
        oldSocket?.emit('agent-replaced', { meetId: result.room.meetId });
      }

      socket.join(result.room.meetId);
      ack?.({ ok: true, selfId: socket.id, room: result.room });
      socket.to(result.room.meetId).emit('room-state', result.room);
    });

    socket.on('webrtc-offer', (payload: WebRTCSignalPayload) => {
      if (!payload?.targetId || !payload?.meetId || !payload.sdp) return;
      if (!roomManager.canRelaySignal(socket.id, payload.targetId, payload.meetId)) return;
      io.to(payload.targetId).emit('webrtc-offer', {
        meetId: payload.meetId,
        fromId: socket.id,
        sdp: payload.sdp,
      });
    });

    socket.on('webrtc-answer', (payload: WebRTCSignalPayload) => {
      if (!payload?.targetId || !payload?.meetId || !payload.sdp) return;
      if (!roomManager.canRelaySignal(socket.id, payload.targetId, payload.meetId)) return;
      io.to(payload.targetId).emit('webrtc-answer', {
        meetId: payload.meetId,
        fromId: socket.id,
        sdp: payload.sdp,
      });
    });

    socket.on('webrtc-ice', (payload: WebRTCSignalPayload) => {
      if (!payload?.targetId || !payload?.meetId || !payload.candidate) return;
      if (!roomManager.canRelaySignal(socket.id, payload.targetId, payload.meetId)) return;
      io.to(payload.targetId).emit('webrtc-ice', {
        meetId: payload.meetId,
        fromId: socket.id,
        candidate: payload.candidate,
      });
    });

    socket.on('remote-control-request', (payload: RemoteControlRequestPayload, ack?: (res: { ok: boolean; error?: string }) => void) => {
      if (!payload?.meetId) {
        ack?.({ ok: false, error: 'Missing meetId.' });
        return;
      }
      const result = roomManager.requestControl(socket.id, payload.meetId);
      if (!result.ok || !result.agentSocketId || !result.controller || !result.room) {
        ack?.({ ok: false, error: result.error });
        return;
      }

      ack?.({ ok: true });
      io.to(result.agentSocketId).emit('remote-control-request', {
        meetId: result.room.meetId,
        controller: result.controller,
      });
      io.to(result.room.meetId).emit('room-state', result.room);
    });

    socket.on('remote-control-grant', (payload: RemoteControlDecisionPayload, ack?: (res: { ok: boolean; error?: string }) => void) => {
      if (!payload?.meetId || !payload?.controllerId) {
        ack?.({ ok: false, error: 'Missing meetId or controllerId.' });
        return;
      }
      const result = roomManager.grantControl(socket.id, payload.meetId, payload.controllerId);
      if (!result.ok || !result.room) {
        ack?.({ ok: false, error: result.error });
        return;
      }

      ack?.({ ok: true });
      io.to(payload.controllerId).emit('remote-control-granted', {
        meetId: result.room.meetId,
        controllerId: payload.controllerId,
      });
      io.to(result.room.meetId).emit('room-state', result.room);
    });

    socket.on('remote-control-deny', (payload: RemoteControlDecisionPayload, ack?: (res: { ok: boolean; error?: string }) => void) => {
      if (!payload?.meetId || !payload?.controllerId) {
        ack?.({ ok: false, error: 'Missing meetId or controllerId.' });
        return;
      }
      const result = roomManager.denyControl(socket.id, payload.meetId, payload.controllerId);
      if (!result.ok || !result.room) {
        ack?.({ ok: false, error: result.error });
        return;
      }

      ack?.({ ok: true });
      io.to(payload.controllerId).emit('remote-control-denied', {
        meetId: result.room.meetId,
        controllerId: payload.controllerId,
      });
      io.to(result.room.meetId).emit('room-state', result.room);
    });

    socket.on('remote-control-revoke', (payload: RemoteControlRevokePayload, ack?: (res: { ok: boolean; error?: string }) => void) => {
      if (!payload?.meetId) {
        ack?.({ ok: false, error: 'Missing meetId.' });
        return;
      }
      const result = roomManager.revokeControl(socket.id, payload.meetId);
      if (!result.ok || !result.room) {
        ack?.({ ok: false, error: result.error });
        return;
      }

      ack?.({ ok: true });
      io.to(result.room.meetId).emit('remote-control-revoked', {
        meetId: result.room.meetId,
        revokedControllerId: result.revokedControllerId,
        reason: payload.reason ?? 'revoked',
      });
      io.to(result.room.meetId).emit('room-state', result.room);
    });

    socket.on(
      'display-blackout-request',
      (payload: { meetId: string; enabled: boolean }, ack?: (res: { ok: boolean; error?: string }) => void) => {
        if (!payload?.meetId || typeof payload.enabled !== 'boolean') {
          ack?.({ ok: false, error: 'Invalid display setting.' });
          return;
        }
        const result = roomManager.getDisplayBlackoutTarget(socket.id, payload.meetId);
        if (!result.ok || !result.agentSocketId) {
          ack?.({ ok: false, error: result.error ?? 'Could not change display setting.' });
          return;
        }
        io.to(result.agentSocketId).emit('display-blackout-request', {
          meetId: payload.meetId,
          controllerId: socket.id,
          enabled: payload.enabled,
        });
        ack?.({ ok: true });
      },
    );

    socket.on(
      'display-blackout-result',
      (payload: {
        meetId: string;
        controllerId: string;
        enabled: boolean;
        ok: boolean;
        error?: string;
        mode?: 'virtual' | 'overlay';
        vddError?: string;
      }) => {
        if (
          !payload?.meetId ||
          !payload.controllerId ||
          typeof payload.enabled !== 'boolean' ||
          typeof payload.ok !== 'boolean' ||
          !roomManager.canSetDisplayBlackout(socket.id, payload.controllerId, payload.meetId)
        ) {
          return;
        }
        io.to(payload.controllerId).emit('display-blackout-result', {
          meetId: payload.meetId,
          enabled: payload.enabled,
          ok: payload.ok,
          error: payload.error,
          mode: payload.mode,
          vddError: payload.vddError,
        });
      },
    );

    socket.on('disconnect', () => {
      const left = roomManager.leaveRoom(socket.id);
      if (!left || !left.room) return;

      if (left.controlRevokedControllerId) {
        io.to(left.meetId).emit('remote-control-revoked', {
          meetId: left.meetId,
          revokedControllerId: left.controlRevokedControllerId,
          reason: 'participant_disconnected',
        });
      }
      io.to(left.meetId).emit('room-state', left.room);
    });
  });

  return { app, httpServer, io, roomManager, config };
}

const isEntryPoint =
  typeof process.argv[1] === 'string' &&
  import.meta.url === pathToFileURL(process.argv[1]).href;

if (isEntryPoint) {
  const { httpServer, config } = createSignalingApp();
  httpServer.listen(config.port, '0.0.0.0', () => {
    console.log(`[signaling] listening on http://0.0.0.0:${config.port}`);
  });
}
