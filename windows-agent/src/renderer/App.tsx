import React, { useEffect, useRef, useState } from 'react';
import { io, type Socket } from 'socket.io-client';
import type {
  IceCandidateData,
  JoinRoomAck,
  RoomStateSnapshot,
  SessionDescriptionData,
} from '@anydesk/shared';
import type { ScreenSourceInfo } from './global';
import { AgentPeer } from './webrtc/AgentPeer';

const DEFAULT_ICE_SERVERS: RTCIceServer[] = [
  { urls: 'stun:stun.l.google.com:19302' },
  { urls: 'stun:stun1.l.google.com:19302' },
];

async function captureDesktopStream(sourceId: string, platform?: string): Promise<MediaStream> {
  if (platform === 'win32' && typeof navigator.mediaDevices?.getDisplayMedia === 'function') {
    try {
      await window.agentApi.prepareDisplayCapture(sourceId);
      return await navigator.mediaDevices.getDisplayMedia({
        audio: false,
        video: {
          frameRate: { ideal: 60, max: 60 },
        },
      });
    } catch {
      // Fall back to chromeMediaSource desktop capture if getDisplayMedia fails
    }
  }

  const constraints = {
    audio: false,
    video: {
      mandatory: {
        chromeMediaSource: 'desktop',
        chromeMediaSourceId: sourceId,
        maxFrameRate: 60,
      },
    },
  } as unknown as MediaStreamConstraints;

  return navigator.mediaDevices.getUserMedia(constraints);
}

async function fetchIceServers(serverUrl: string): Promise<RTCIceServer[]> {
  try {
    const base = serverUrl.trim().replace(/\/$/, '');
    const res = await fetch(`${base}/api/ice-config`);
    if (!res.ok) return DEFAULT_ICE_SERVERS;
    const json = (await res.json()) as { iceServers?: RTCIceServer[] };
    return Array.isArray(json.iceServers) && json.iceServers.length > 0 ? json.iceServers : DEFAULT_ICE_SERVERS;
  } catch {
    return DEFAULT_ICE_SERVERS;
  }
}

function generateMeetId(): string {
  const n = Math.floor(100000 + Math.random() * 900000);
  return `WIN-${n}`;
}

function generatePin(): string {
  return String(Math.floor(100000 + Math.random() * 900000));
}

function getDefaultAgentServerUrl(): string {
  const envUrl = import.meta.env.VITE_SIGNALING_URL?.trim();
  if (envUrl) return envUrl;
  return import.meta.env.DEV ? 'http://localhost:4000' : 'https://anydesk-ymyo.onrender.com';
}

export const App: React.FC = () => {
  const [serverUrl, setServerUrl] = useState(getDefaultAgentServerUrl);
  const [meetId, setMeetId] = useState(generateMeetId);
  const [deviceName, setDeviceName] = useState('Windows Desktop');
  const [pin, setPin] = useState(generatePin);
  const [copiedInvite, setCopiedInvite] = useState(false);

  const [sources, setSources] = useState<ScreenSourceInfo[]>([]);
  const [selectedSourceId, setSelectedSourceId] = useState<string>('');
  const [platformInfo, setPlatformInfo] = useState<{
    platform: string;
    nativeInputActive: boolean;
    panicShortcut: string;
    displayPowerAvailable: boolean;
    virtualDisplay: {
      available: boolean;
      lastError: string | null;
      devices: Array<{ name: string; desc: string; attached: boolean; primary: boolean; isVirtual: boolean }>;
    };
  } | null>(null);
  const [installingVdd, setInstallingVdd] = useState(false);
  const [macPerms, setMacPerms] = useState<{
    accessibility: boolean;
    screenRecording: string;
    inputMonitoring: boolean;
  } | null>(null);
  const [macRestartNeeded, setMacRestartNeeded] = useState(false);

  const [online, setOnline] = useState(false);
  const [room, setRoom] = useState<RoomStateSnapshot | null>(null);
  const [statusLog, setStatusLog] = useState<string>('Ready to host.');

  const socketRef = useRef<Socket | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const peersRef = useRef<Map<string, AgentPeer>>(new Map());
  const iceServersRef = useRef<RTCIceServer[]>(DEFAULT_ICE_SERVERS);
  const meetIdRef = useRef<string>(meetId);
  const platformRef = useRef<string | undefined>(undefined);

  const refreshSources = async () => {
    const list = await window.agentApi.listScreenSources();
    setSources(list);
    if (list.length > 0 && !list.some((s) => s.id === selectedSourceId)) {
      setSelectedSourceId(list[0].id);
      await window.agentApi.selectDisplay({
        displayId: list[0].displayId,
        bounds: list[0].bounds,
        scaleFactor: list[0].scaleFactor,
      });
    }
  };

  const recheckMacPermissions = async () => {
    // Refresh the screen-capture subsystem first so macOS can apply any
    // permission change made in System Settings before we read its status.
    try {
      await refreshSources();
    } finally {
      const permissions = await window.agentApi.getMacPermissions();
      setMacPerms(permissions);
      if (permissions.accessibility && permissions.screenRecording === 'granted' && permissions.inputMonitoring) {
        setMacRestartNeeded(true);
      }
    }
  };

  useEffect(() => {
    void window.agentApi.getPlatformInfo().then((info) => {
      platformRef.current = info.platform;
      setPlatformInfo(info);
      if (info.platform === 'darwin') {
        setDeviceName((prev) => (prev === 'Windows Desktop' ? 'Mac Desktop' : prev));
        setMeetId((prev) => (prev.startsWith('WIN-') ? prev.replace(/^WIN-/, 'MAC-') : prev));
        void window.agentApi.getMacPermissions().then(setMacPerms);
      }
    });
    void refreshSources();

    const unsubRevoked = window.agentApi.onHostRevoked(({ reason }) => {
      if (socketRef.current && meetIdRef.current) {
        socketRef.current.emit('remote-control-revoke', {
          meetId: meetIdRef.current,
          reason,
        });
      }
      setStatusLog(`Control revoked locally (${reason}).`);
    });

    const unsubCaptureSwitch = window.agentApi.onCaptureSwitch((payload) => {
      setSelectedSourceId(payload.sourceId);
      const currentStream = streamRef.current;
      if (!currentStream) return;

      void (async () => {
        try {
          const nextStream = await captureDesktopStream(payload.sourceId, platformRef.current);
          const nextVideoTrack = nextStream.getVideoTracks()[0];
          if (!nextVideoTrack) {
            nextStream.getTracks().forEach((t) => t.stop());
            return;
          }
          for (const peer of peersRef.current.values()) {
            await peer.replaceVideoTrack(nextVideoTrack);
          }
          currentStream.getTracks().forEach((t) => t.stop());
          streamRef.current = nextStream;
        } catch (err) {
          setStatusLog(`Display stream switch failed: ${err instanceof Error ? err.message : 'unknown error'}`);
        }
      })();
    });

    return () => {
      unsubRevoked();
      unsubCaptureSwitch();
      stopHosting();
    };
  }, []);

  const stopHosting = () => {
    for (const peer of peersRef.current.values()) {
      peer.destroy();
    }
    peersRef.current.clear();

    streamRef.current?.getTracks().forEach((t) => t.stop());
    streamRef.current = null;

    socketRef.current?.disconnect();
    socketRef.current = null;
    void window.agentApi.syncControlRevoked();

    setOnline(false);
    setRoom(null);
    setStatusLog('Hosting stopped.');
  };

  const syncPeersForRoom = async (snapshot: RoomStateSnapshot) => {
    const stream = streamRef.current;
    const socket = socketRef.current;
    if (!stream || !socket) return;

    const currentControllerIds = new Set(snapshot.controllers.map((c) => c.socketId));

    // Clean up departed controllers
    for (const [id, peer] of peersRef.current.entries()) {
      if (!currentControllerIds.has(id)) {
        peer.destroy();
        peersRef.current.delete(id);
      }
    }

    // Create WebRTC offer for newly joined controllers (refresh ICE config in case server TURN updated)
    const cleanUrl = serverUrl.trim().replace(/\/$/, '');
    const hasNewController = snapshot.controllers.some((c) => !peersRef.current.has(c.socketId));
    if (hasNewController && cleanUrl) {
      iceServersRef.current = await fetchIceServers(cleanUrl);
    }

    for (const ctrl of snapshot.controllers) {
      if (!peersRef.current.has(ctrl.socketId)) {
        const peer = new AgentPeer({
          socket,
          meetId: snapshot.meetId,
          controllerSocketId: ctrl.socketId,
          stream,
          iceServers: iceServersRef.current,
          onInput: (senderId, event) => window.agentApi.sendInput(senderId, event),
          fileHandlers: {
            onStart: (senderId, msg) =>
              window.agentApi
                .fileStart({
                  senderId,
                  transferId: msg.transferId,
                  name: msg.name,
                  size: msg.size,
                })
                .then(() => undefined),
            onChunk: (senderId, transferId, chunk) =>
              window.agentApi.fileChunk({ senderId, transferId, chunk }).then(() => undefined),
            onEnd: (senderId, transferId) => window.agentApi.fileEnd({ senderId, transferId }),
            onAbort: (transferId) => window.agentApi.fileAbort({ transferId }).then(() => undefined),
            onStatus: (msg) => setStatusLog(msg),
          },
          onConnectionStateChange: (state) => {
            setStatusLog(`WebRTC state (${ctrl.name}): ${state}`);
          },
        });
        peersRef.current.set(ctrl.socketId, peer);
        await peer.createAndSendOffer();
      }
    }
  };

  const handleSelectSource = async (src: ScreenSourceInfo) => {
    setSelectedSourceId(src.id);
    await window.agentApi.selectDisplay({
      displayId: src.displayId,
      bounds: src.bounds,
      scaleFactor: src.scaleFactor,
    });
  };

  const handleStartHosting = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedSourceId) {
      setStatusLog('Select a display first.');
      return;
    }

    stopHosting();
    setStatusLog('Starting screen capture & connecting...');

    const selected = sources.find((s) => s.id === selectedSourceId);
    if (selected) {
      await window.agentApi.selectDisplay({
        displayId: selected.displayId,
        bounds: selected.bounds,
        scaleFactor: selected.scaleFactor,
      });
    }

    const stream = await captureDesktopStream(selectedSourceId, platformInfo?.platform);
    streamRef.current = stream;

    const cleanUrl = serverUrl.trim().replace(/\/$/, '');
    iceServersRef.current = await fetchIceServers(cleanUrl);

    const socket = io(cleanUrl, { transports: ['websocket', 'polling'] });
    socketRef.current = socket;

    socket.on('connect', () => {
      socket.emit(
        'join-room',
        {
          meetId,
          name: deviceName,
          role: 'agent',
          pin: pin.trim() || undefined,
          platform: platformInfo?.platform,
        },
        (ack: JoinRoomAck) => {
          if (!ack.ok || !ack.room) {
            setStatusLog(ack.error ?? 'Failed to join room.');
            stopHosting();
            return;
          }
          meetIdRef.current = ack.room.meetId;
          setOnline(true);
          setRoom(ack.room);
          setStatusLog(`Hosting room ${ack.room.meetId}. Waiting for browser controller...`);
          void syncPeersForRoom(ack.room);
        },
      );
    });

    socket.on('room-state', (snapshot: RoomStateSnapshot) => {
      setRoom(snapshot);
      void syncPeersForRoom(snapshot);
    });

    socket.on('webrtc-answer', async (payload: { fromId: string; sdp: SessionDescriptionData }) => {
      await peersRef.current.get(payload.fromId)?.handleAnswer(payload.sdp);
    });

    socket.on('webrtc-ice', async (payload: { fromId: string; candidate: IceCandidateData }) => {
      await peersRef.current.get(payload.fromId)?.addIceCandidate(payload.candidate);
    });

    socket.on('remote-control-request', async (payload: { meetId: string; controller: { socketId: string; name: string } }) => {
      setStatusLog(`Incoming control request from ${payload.controller.name}...`);
      const res = await window.agentApi.promptControlConsent(payload.controller.socketId, payload.controller.name);
      if (res.decision === 'granted') {
        socket.emit(
          'remote-control-grant',
          {
            meetId: payload.meetId,
            controllerId: payload.controller.socketId,
          },
          (ack?: { ok: boolean; error?: string }) => {
            if (ack && !ack.ok) {
              void window.agentApi.syncControlRevoked();
              setStatusLog(ack.error ?? 'Failed to grant remote control.');
            } else {
              setStatusLog(`Control granted to ${payload.controller.name}.`);
            }
          },
        );
      } else {
        socket.emit('remote-control-deny', {
          meetId: payload.meetId,
          controllerId: payload.controller.socketId,
        });
        setStatusLog(
          res.decision === 'busy'
            ? 'Another consent prompt is already open.'
            : `Denied control request from ${payload.controller.name}.`,
        );
      }
    });

    socket.on('remote-control-revoked', (payload: { reason?: string }) => {
      void window.agentApi.syncControlRevoked();
      setStatusLog(`Remote control ended (${payload.reason ?? 'revoked'}).`);
    });

    socket.on(
      'display-blackout-request',
      async (payload: { meetId: string; controllerId: string; enabled: boolean }) => {
        const result = await window.agentApi.setDisplayBlackoutFromRemote(payload.enabled, payload.controllerId);
        if (result.ok) {
          setStatusLog(
            payload.enabled
              ? result.mode === 'virtual'
                ? 'Focus Mode enabled (Virtual Display active — physical screen isolated).'
                : `Focus Mode enabled (Overlay fallback${result.vddError ? `: ${result.vddError}` : ''}).`
              : 'Focus Mode disabled by remote controller.',
          );
        } else {
          setStatusLog(result.error ?? 'Could not change Focus Mode.');
        }
        socket.emit('display-blackout-result', {
          meetId: payload.meetId,
          controllerId: payload.controllerId,
          enabled: payload.enabled,
          ok: result.ok,
          error: result.error,
          mode: result.mode,
          vddError: result.vddError,
        });
      },
    );

    socket.on('disconnect', () => {
      void window.agentApi.setDisplayBlackout(false);
    });

    socket.on('connect_error', (err) => {
      setStatusLog(`Signaling error: ${err.message}`);
    });
  };

  return (
    <div style={{ padding: 20, maxWidth: 860, margin: '0 auto', display: 'flex', flexDirection: 'column', gap: 16 }}>
      <header style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 10 }}>
        <div>
          <h1 style={{ margin: 0, fontSize: 20 }}>
            {platformInfo?.platform === 'darwin' ? 'AnyDesk Mac Agent' : 'AnyDesk Windows Agent'}
          </h1>
          <p style={{ margin: '4px 0 0', fontSize: 12, color: '#94a3b8' }}>
            Platform: {platformInfo?.platform ?? '...'} ·{' '}
            {platformInfo?.platform === 'darwin' ? 'Quartz CGEvent' : 'Win32 SendInput'}:{' '}
            {platformInfo?.nativeInputActive ? 'Active' : 'Dry-Run'} · Kill Switch:{' '}
            {platformInfo?.panicShortcut ?? 'Ctrl+Alt+Shift+X'}
            {(platformInfo?.platform === 'win32' || platformInfo?.platform === 'darwin') && (
              <>
                {' · '}Virtual Display:{' '}
                <strong style={{ color: platformInfo.virtualDisplay.available ? '#4ade80' : '#fbbf24' }}>
                  {platformInfo.virtualDisplay.available ? 'Ready' : 'Not Installed'}
                </strong>
              </>
            )}
          </p>
        </div>
        {online && (
          <button
            type="button"
            onClick={stopHosting}
            style={{
              padding: '8px 14px',
              borderRadius: 8,
              border: 'none',
              background: '#dc2626',
              color: '#fff',
              fontWeight: 600,
              cursor: 'pointer',
            }}
          >
            Stop Hosting
          </button>
        )}
      </header>

      <div style={{ padding: '10px 14px', borderRadius: 10, background: '#111827', border: '1px solid #1f2937', fontSize: 13 }}>
        {statusLog}
      </div>

      {platformInfo?.platform === 'win32' && !platformInfo.virtualDisplay.available && (
        <div
          style={{
            padding: '12px 14px',
            borderRadius: 10,
            background: '#422006',
            border: '1px solid #f59e0b',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            flexWrap: 'wrap',
            gap: 10,
          }}
        >
          <div style={{ fontSize: 12, color: '#fef3c7', lineHeight: 1.5 }}>
            <strong>Virtual Display Driver not installed:</strong> Focus Mode will fall back to black overlay (slower, Windows popups can still appear). Install via <strong>Setup.exe</strong> or click Install Driver below.
          </div>
          <div style={{ display: 'flex', gap: 8 }}>
            <button
              type="button"
              disabled={installingVdd}
              onClick={() => {
                setInstallingVdd(true);
                setStatusLog('Installing Virtual Display Driver (approve Windows Admin prompt)...');
                void window.agentApi
                  .installVirtualDisplayDriver()
                  .then((res) => {
                    if (res.virtualDisplay) {
                      setPlatformInfo((prev) => (prev ? { ...prev, virtualDisplay: res.virtualDisplay! } : prev));
                    }
                    setStatusLog(
                      res.ok
                        ? 'Virtual Display Driver installed and ready!'
                        : res.error ?? 'Could not install Virtual Display Driver.',
                    );
                  })
                  .finally(() => setInstallingVdd(false));
              }}
              style={{
                padding: '6px 10px',
                borderRadius: 8,
                border: 'none',
                background: '#d97706',
                color: '#fff',
                fontSize: 12,
                fontWeight: 600,
                cursor: installingVdd ? 'not-allowed' : 'pointer',
              }}
            >
              {installingVdd ? 'Installing...' : 'Install Virtual Driver'}
            </button>
            <button
              type="button"
              onClick={() => void window.agentApi.getPlatformInfo().then(setPlatformInfo)}
              style={{
                padding: '6px 10px',
                borderRadius: 8,
                border: '1px solid #78350f',
                background: '#1f2937',
                color: '#fef3c7',
                fontSize: 12,
                cursor: 'pointer',
              }}
            >
              Re-check
            </button>
          </div>
        </div>
      )}

      {platformInfo?.platform === 'darwin' && macPerms && (
        (!macPerms.accessibility || macPerms.screenRecording !== 'granted' || !macPerms.inputMonitoring || macRestartNeeded) && (
        <div
          style={{
            padding: '12px 14px',
            borderRadius: 10,
            background: '#422006',
            border: '1px solid #f59e0b',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            flexWrap: 'wrap',
            gap: 10,
          }}
        >
          <div style={{ fontSize: 12, color: '#fef3c7', lineHeight: 1.5 }}>
            {macRestartNeeded && macPerms.accessibility && macPerms.screenRecording === 'granted' && macPerms.inputMonitoring ? (
              <><strong>Permissions granted.</strong> Restart the agent to apply them.</>
            ) : (
              <>
                <strong>macOS Permissions Required:</strong>{' '}
                Screen Recording: <strong>{macPerms.screenRecording}</strong> · Accessibility:{' '}
                <strong>{macPerms.accessibility ? 'granted' : 'missing'}</strong> · Input Monitoring:{' '}
                <strong>{macPerms.inputMonitoring ? 'granted' : 'missing'}</strong>
                <div>After changing permissions in System Settings, restart the agent to apply them.</div>
              </>
            )}
          </div>
          <div style={{ display: 'flex', gap: 8 }}>
            {macRestartNeeded && <button
              type="button"
              onClick={() => void window.agentApi.restartAgent()}
              style={{
                padding: '6px 10px',
                borderRadius: 8,
                border: '1px solid #78350f',
                background: '#1f2937',
                color: '#fef3c7',
                fontSize: 12,
                cursor: 'pointer',
              }}
            >
              Restart Agent
            </button>}
            <button
              type="button"
              onClick={async () => {
                await window.agentApi.requestMacPermissions();
                setMacRestartNeeded(true);
                await recheckMacPermissions();
              }}
              style={{
                padding: '6px 12px',
                borderRadius: 8,
                border: 'none',
                background: '#d97706',
                color: '#fff',
                fontWeight: 600,
                fontSize: 12,
                cursor: 'pointer',
              }}
            >
              Grant Permissions
            </button>
            <button
              type="button"
              onClick={() => void recheckMacPermissions()}
              style={{
                padding: '6px 10px',
                borderRadius: 8,
                border: '1px solid #78350f',
                background: '#1f2937',
                color: '#fef3c7',
                fontSize: 12,
                cursor: 'pointer',
              }}
            >
              Re-check
            </button>
          </div>
        </div>
      ))}

      {room?.controlState === 'granted' && (
        <div
          style={{
            padding: '12px 14px',
            borderRadius: 10,
            background: '#450a0a',
            border: '1px solid #ef4444',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
          }}
        >
          <span style={{ fontSize: 13, fontWeight: 600, color: '#fecaca' }}>
            Remote Control is currently ACTIVE!
          </span>
          <button
            type="button"
            onClick={() => void window.agentApi.revokeControl()}
            style={{
              padding: '6px 12px',
              borderRadius: 8,
              border: 'none',
              background: '#ef4444',
              color: '#fff',
              fontWeight: 600,
              cursor: 'pointer',
            }}
          >
            Revoke Now
          </button>
        </div>
      )}

      <form
        onSubmit={handleStartHosting}
        style={{
          display: 'grid',
          gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))',
          gap: 12,
          padding: 16,
          borderRadius: 12,
          background: '#111827',
          border: '1px solid #1f2937',
        }}
      >
        <label style={labelStyle}>
          Signaling URL
          <input value={serverUrl} onChange={(e) => setServerUrl(e.target.value)} disabled={online} style={inputStyle} />
        </label>
        <label style={labelStyle}>
          Meet ID
          <input value={meetId} onChange={(e) => setMeetId(e.target.value)} disabled={online} required style={inputStyle} />
        </label>
        <label style={labelStyle}>
          Device Name
          <input value={deviceName} onChange={(e) => setDeviceName(e.target.value)} disabled={online} required style={inputStyle} />
        </label>
        <label style={labelStyle}>
          6-Digit PIN (Auto-generated)
          <div style={{ display: 'flex', gap: 6 }}>
            <input
              value={pin}
              onChange={(e) => setPin(e.target.value)}
              disabled={online}
              placeholder="6-digit PIN"
              style={{ ...inputStyle, flex: 1 }}
            />
            <button
              type="button"
              disabled={online}
              onClick={() => setPin(generatePin())}
              style={{
                padding: '0 10px',
                borderRadius: 8,
                border: '1px solid #374151',
                background: '#1f2937',
                color: '#e5e7eb',
                fontSize: 12,
                cursor: online ? 'not-allowed' : 'pointer',
              }}
            >
              New
            </button>
          </div>
        </label>

        <div style={{ gridColumn: '1 / -1', display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginTop: 4, flexWrap: 'wrap', gap: 8 }}>
          <div style={{ display: 'flex', gap: 8 }}>
            <button
              type="button"
              onClick={() => void refreshSources()}
              disabled={online}
              style={{
                padding: '8px 12px',
                borderRadius: 8,
                border: '1px solid #374151',
                background: '#1f2937',
                color: '#e5e7eb',
                cursor: online ? 'not-allowed' : 'pointer',
              }}
            >
              Refresh Displays
            </button>
            <button
              type="button"
              onClick={() => {
                const text = `Meet ID: ${meetId}\nPIN: ${pin || '(none)'}`;
                void navigator.clipboard.writeText(text);
                setCopiedInvite(true);
                window.setTimeout(() => setCopiedInvite(false), 2000);
              }}
              style={{
                padding: '8px 12px',
                borderRadius: 8,
                border: '1px solid #374151',
                background: '#1f2937',
                color: '#e5e7eb',
                cursor: 'pointer',
              }}
            >
              {copiedInvite ? 'Copied!' : 'Copy ID & PIN'}
            </button>
          </div>

          {!online && (
            <button
              type="submit"
              style={{
                padding: '9px 18px',
                borderRadius: 8,
                border: 'none',
                background: '#4f46e5',
                color: '#fff',
                fontWeight: 600,
                cursor: 'pointer',
              }}
            >
              Start Sharing Desktop
            </button>
          )}
        </div>
      </form>

      <div>
        <h3 style={{ margin: '0 0 10px', fontSize: 14, color: '#cbd5e1' }}>Select Display to Share</h3>
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(220px, 1fr))', gap: 12 }}>
          {sources.map((src) => {
            const active = src.id === selectedSourceId;
            return (
              <button
                key={src.id}
                type="button"
                disabled={online}
                onClick={() => void handleSelectSource(src)}
                style={{
                  textAlign: 'left',
                  padding: 10,
                  borderRadius: 10,
                  border: active ? '2px solid #6366f1' : '1px solid #1f2937',
                  background: '#111827',
                  color: '#f8fafc',
                  cursor: online ? 'not-allowed' : 'pointer',
                }}
              >
                <img
                  src={src.thumbnailDataUrl}
                  alt={src.name}
                  style={{ width: '100%', height: 110, objectFit: 'cover', borderRadius: 6, marginBottom: 8 }}
                />
                <div style={{ fontSize: 13, fontWeight: 600 }}>{src.name}</div>
                <div style={{ fontSize: 11, color: '#94a3b8' }}>
                  {src.bounds.width}×{src.bounds.height} @ {Math.round(src.scaleFactor * 100)}% DPI
                </div>
              </button>
            );
          })}
        </div>
      </div>
    </div>
  );
};

const labelStyle: React.CSSProperties = {
  display: 'flex',
  flexDirection: 'column',
  gap: 6,
  fontSize: 12,
  color: '#cbd5e1',
};

const inputStyle: React.CSSProperties = {
  padding: '8px 10px',
  borderRadius: 8,
  border: '1px solid #374151',
  background: '#0b0f17',
  color: '#f8fafc',
};
