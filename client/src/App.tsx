import React, { useEffect, useRef, useState } from 'react';
import { io, type Socket } from 'socket.io-client';
import type {
  IceCandidateData,
  JoinRoomAck,
  RemoteInputEvent,
  RoomStateSnapshot,
  SessionDescriptionData,
  TransportRoute,
} from '@anydesk/shared';
import { fetchIceServers } from './lib/ice';
import { detectMacArch, detectVisitorOs, type VisitorOs } from './lib/platform';
import { ControllerPeer, type FileSendResult } from './webrtc/ControllerPeer';
import { MultiScreenGrid, type MultiScreenTileItem } from './components/MultiScreenGrid';
import { RemoteControlStage } from './components/RemoteControlStage';

const AGENT_PORTABLE_URL =
  import.meta.env.VITE_AGENT_PORTABLE_URL?.trim() ||
  'https://github.com/ajaykhatidev/anydesk/releases/latest/download/AnyDesk-Windows-Agent-Portable.exe';

const AGENT_SETUP_URL =
  import.meta.env.VITE_AGENT_SETUP_URL?.trim() ||
  'https://github.com/ajaykhatidev/anydesk/releases/latest/download/AnyDesk-Windows-Agent-Setup.exe';

const AGENT_MAC_ARM64_URL =
  import.meta.env.VITE_AGENT_MAC_ARM64_URL?.trim() ||
  'https://github.com/ajaykhatidev/anydesk/releases/latest/download/AnyDesk-Mac-Agent-arm64.dmg';

const AGENT_MAC_X64_URL =
  import.meta.env.VITE_AGENT_MAC_X64_URL?.trim() ||
  'https://github.com/ajaykhatidev/anydesk/releases/latest/download/AnyDesk-Mac-Agent-x64.dmg';

interface ScreenSlotState {
  slotId: string;
  meetId: string;
  selfId: string | null;
  room: RoomStateSnapshot | null;
  stream: MediaStream | null;
  connectionState: RTCPeerConnectionState | 'new';
  transportRoute: TransportRoute;
  videoStats?: { fps: number; bitrateKbps: number };
  dataChannelReady: boolean;
  fileChannelReady: boolean;
  displayBlackout: boolean;
  errorMsg: string | null;
}

interface SlotConnection {
  socket: Socket;
  peer: ControllerPeer | null;
  earlyIceCandidates: Map<string, IceCandidateData[]>;
}

function getDefaultServerUrl(): string {
  const envUrl = import.meta.env.VITE_SIGNALING_URL?.trim();
  if (envUrl) return envUrl;
  if (import.meta.env.DEV) return 'http://localhost:4000';
  return typeof window !== 'undefined' ? window.location.origin : 'http://localhost:4000';
}

function hasTurnServer(servers: RTCIceServer[]): boolean {
  return servers.some((s) =>
    Array.isArray(s.urls) ? s.urls.some((u) => u.startsWith('turn')) : s.urls.startsWith('turn'),
  );
}

export const App: React.FC = () => {
  const [entryMode, setEntryMode] = useState<'join' | 'create'>('join');
  const [serverUrl, setServerUrl] = useState(getDefaultServerUrl);
  const [meetId, setMeetId] = useState('WIN-1001');
  const [roomName, setRoomName] = useState('Multi-Screen Room');
  const [firstMeetId, setFirstMeetId] = useState('');
  const [name, setName] = useState('Web Controller');
  const [pin, setPin] = useState('');

  const [inSession, setInSession] = useState(false);
  const [sessionMode, setSessionMode] = useState<'single' | 'multi'>('single');
  const [slots, setSlots] = useState<ScreenSlotState[]>([]);
  const [focusedSlotId, setFocusedSlotId] = useState<string | null>(null);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);

  const connectionsRef = useRef<Map<string, SlotConnection>>(new Map());
  const sessionModeRef = useRef<'single' | 'multi'>('single');
  const [hasTurnConfigured, setHasTurnConfigured] = useState(false);
  const [visitorOs] = useState<VisitorOs>(() => detectVisitorOs());
  const [macArch, setMacArch] = useState<'arm64' | 'x64'>('arm64');
  const [showAllOsDownloads, setShowAllOsDownloads] = useState(false);

  useEffect(() => {
    sessionModeRef.current = sessionMode;
  }, [sessionMode]);

  useEffect(() => {
    if (visitorOs === 'mac') {
      void detectMacArch().then(setMacArch);
    }
  }, [visitorOs]);

  const updateSlot = (slotId: string, updater: (prev: ScreenSlotState) => ScreenSlotState) => {
    setSlots((prev) => prev.map((s) => (s.slotId === slotId ? updater(s) : s)));
  };

  const destroySlotConnection = (slotId: string) => {
    const conn = connectionsRef.current.get(slotId);
    if (!conn) return;
    conn.peer?.destroy();
    conn.socket.disconnect();
    conn.earlyIceCandidates.clear();
    connectionsRef.current.delete(slotId);
  };

  const cleanupAllSessions = () => {
    for (const slotId of Array.from(connectionsRef.current.keys())) {
      destroySlotConnection(slotId);
    }
    setInSession(false);
    setSlots([]);
    setFocusedSlotId(null);
  };

  useEffect(() => {
    return () => cleanupAllSessions();
  }, []);

  const connectScreenSlot = async (
    rawMeetId: string,
    slotPin: string,
    mode: 'single' | 'multi',
  ) => {
    const cleanMeetId = rawMeetId.trim().toUpperCase();
    if (!cleanMeetId) return;

    if (mode === 'multi' && connectionsRef.current.has(cleanMeetId)) {
      setStatusMsg(`${cleanMeetId} is already added to this room.`);
      return;
    }

    const slotId = mode === 'single' ? 'primary' : cleanMeetId;
    const cleanServerUrl = serverUrl.trim() || window.location.origin;

    setSlots((prev) => [
      ...prev.filter((s) => s.slotId !== slotId),
      {
        slotId,
        meetId: cleanMeetId,
        selfId: null,
        room: null,
        stream: null,
        connectionState: 'new',
        transportRoute: 'unknown',
        dataChannelReady: false,
        fileChannelReady: false,
        displayBlackout: false,
        errorMsg: null,
      },
    ]);

    const initialIce = await fetchIceServers(cleanServerUrl);
    setHasTurnConfigured(hasTurnServer(initialIce));

    // forceNew: true ensures every screen slot gets an independent Socket.io connection & socket.id
    const socket = io(cleanServerUrl, {
      transports: ['websocket', 'polling'],
      forceNew: true,
    });

    const conn: SlotConnection = {
      socket,
      peer: null,
      earlyIceCandidates: new Map(),
    };
    connectionsRef.current.set(slotId, conn);

    socket.on('connect', () => {
      socket.emit(
        'join-room',
        {
          meetId: cleanMeetId,
          name,
          role: 'controller',
          pin: slotPin.trim() || undefined,
        },
        (ack: JoinRoomAck) => {
          if (!ack.ok || !ack.room || !ack.selfId) {
            const errText = ack.error ?? 'Failed to join room.';
            if (mode === 'single') {
              setStatusMsg(errText);
              cleanupAllSessions();
              return;
            }
            updateSlot(slotId, (s) => ({ ...s, errorMsg: errText }));
            destroySlotConnection(slotId);
            return;
          }

          if (mode === 'single') {
            setInSession(true);
            setStatusMsg(null);
          }

          updateSlot(slotId, (s) => ({
            ...s,
            meetId: ack.room!.meetId,
            selfId: ack.selfId!,
            room: ack.room!,
            errorMsg: null,
          }));
        },
      );
    });

    socket.on('room-state', (snapshot: RoomStateSnapshot) => {
      updateSlot(slotId, (s) => {
        if (!snapshot.agent) {
          conn.peer?.destroy();
          conn.peer = null;
          return {
            ...s,
            room: snapshot,
            stream: null,
            connectionState: 'new',
            transportRoute: 'unknown',
            dataChannelReady: false,
            fileChannelReady: false,
            displayBlackout: false,
          };
        }
        return { ...s, room: snapshot };
      });
    });

    socket.on('webrtc-offer', async (payload: { meetId: string; fromId: string; sdp: SessionDescriptionData }) => {
      conn.peer?.destroy();
      const freshIce = await fetchIceServers(cleanServerUrl);
      setHasTurnConfigured(hasTurnServer(freshIce));

      const peer = new ControllerPeer(socket, payload.meetId, payload.fromId, freshIce, {
        onStream: (incoming) => updateSlot(slotId, (s) => ({ ...s, stream: incoming })),
        onConnectionStateChange: (state) => updateSlot(slotId, (s) => ({ ...s, connectionState: state })),
        onDataChannelStateChange: (ready) => updateSlot(slotId, (s) => ({ ...s, dataChannelReady: ready })),
        onFileChannelStateChange: (ready) => updateSlot(slotId, (s) => ({ ...s, fileChannelReady: ready })),
        onTransportRouteChange: (route) => updateSlot(slotId, (s) => ({ ...s, transportRoute: route })),
        onVideoStats: (videoStats) => updateSlot(slotId, (s) => ({ ...s, videoStats })),
      });
      conn.peer = peer;

      await peer.handleOffer(payload.sdp);
      const buffered = conn.earlyIceCandidates.get(payload.fromId) ?? [];
      conn.earlyIceCandidates.delete(payload.fromId);
      for (const cand of buffered) {
        await peer.addIceCandidate(cand);
      }
    });

    socket.on('webrtc-ice', async (payload: { fromId?: string; candidate: IceCandidateData }) => {
      if (!conn.peer) {
        if (payload.fromId) {
          const list = conn.earlyIceCandidates.get(payload.fromId) ?? [];
          list.push(payload.candidate);
          conn.earlyIceCandidates.set(payload.fromId, list);
        }
        return;
      }
      await conn.peer.addIceCandidate(payload.candidate);
    });

    socket.on('remote-control-granted', () => {
      setStatusMsg(`Remote control granted on ${cleanMeetId}.`);
      if (sessionModeRef.current === 'multi') {
        setFocusedSlotId(slotId);
      }
    });

    socket.on('remote-control-denied', () => {
      setStatusMsg(`Remote control request was denied on ${cleanMeetId}.`);
    });

    socket.on('remote-control-revoked', (payload: { reason?: string }) => {
      setStatusMsg(`Remote control stopped on ${cleanMeetId} (${payload.reason ?? 'revoked'}).`);
      updateSlot(slotId, (s) => ({ ...s, displayBlackout: false }));
    });

    socket.on(
      'display-blackout-result',
      (payload: {
        enabled: boolean;
        ok: boolean;
        error?: string;
        mode?: 'virtual' | 'overlay';
        vddError?: string;
      }) => {
        if (!payload.ok) {
          setStatusMsg(payload.error ?? 'Could not change the host display.');
          return;
        }
        updateSlot(slotId, (s) => ({ ...s, displayBlackout: payload.enabled }));
        if (!payload.enabled) {
          setStatusMsg(`Focus Mode OFF on ${cleanMeetId}.`);
          return;
        }
        if (payload.mode === 'virtual') {
          setStatusMsg(`Focus Mode ON on ${cleanMeetId} (Virtual Display — full isolation).`);
        } else if (payload.mode === 'overlay') {
          setStatusMsg(
            `Focus Mode ON on ${cleanMeetId} (Overlay fallback${payload.vddError ? `: ${payload.vddError}` : ''}).`,
          );
        } else {
          setStatusMsg(`Focus Mode ON on ${cleanMeetId} — host screen blacked out & local input locked.`);
        }
      },
    );

    socket.on('connect_error', (err) => {
      const msg = `Signaling connection error: ${err.message}`;
      if (mode === 'single') {
        setStatusMsg(msg);
      } else {
        updateSlot(slotId, (s) => ({ ...s, errorMsg: msg }));
      }
    });
  };

  const handleEntrySubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    cleanupAllSessions();

    if (entryMode === 'create') {
      setSessionMode('multi');
      setInSession(true);
      setStatusMsg(null);
      if (firstMeetId.trim()) {
        await connectScreenSlot(firstMeetId, pin, 'multi');
      }
      return;
    }

    setSessionMode('single');
    setStatusMsg('Connecting to signaling server...');
    await connectScreenSlot(meetId, pin, 'single');
  };

  const handleRemoveScreen = (slotId: string) => {
    destroySlotConnection(slotId);
    setSlots((prev) => prev.filter((s) => s.slotId !== slotId));
    setFocusedSlotId((prev) => (prev === slotId ? null : prev));
  };

  const handleRequestControl = (slotId: string) => {
    const conn = connectionsRef.current.get(slotId);
    const slot = slots.find((s) => s.slotId === slotId);
    if (!conn || !slot?.room) return;
    conn.socket.emit(
      'remote-control-request',
      { meetId: slot.room.meetId },
      (res: { ok: boolean; error?: string }) => {
        if (!res.ok) {
          setStatusMsg(res.error ?? 'Could not request control.');
        } else {
          setStatusMsg(`Control request sent to ${slot.room?.agent?.name ?? slot.meetId} — waiting for Allow.`);
        }
      },
    );
  };

  const handleReleaseControl = (slotId: string) => {
    const conn = connectionsRef.current.get(slotId);
    const slot = slots.find((s) => s.slotId === slotId);
    if (!conn || !slot?.room) return;
    conn.peer?.sendInput({ type: 'release_all_keys' });
    conn.socket.emit('remote-control-revoke', {
      meetId: slot.room.meetId,
      reason: 'controller_released',
    });
  };

  const handleSendInput = (slotId: string, event: RemoteInputEvent) => {
    connectionsRef.current.get(slotId)?.peer?.sendInput(event);
  };

  const handleSendFile = async (
    slotId: string,
    file: File,
    onProgress?: (percent: number) => void,
  ): Promise<FileSendResult> => {
    const peer = connectionsRef.current.get(slotId)?.peer;
    if (!peer) {
      throw new Error('No active peer connection.');
    }
    return peer.sendFile(file, onProgress);
  };

  const handleToggleDisplayBlackout = (slotId: string, enabled: boolean) => {
    const conn = connectionsRef.current.get(slotId);
    const slot = slots.find((s) => s.slotId === slotId);
    if (!conn || !slot?.room) return;
    const isActive = Boolean(
      slot.selfId && slot.room.activeControllerId === slot.selfId && slot.room.controlState === 'granted',
    );
    if (!isActive) return;
    conn.socket.emit(
      'display-blackout-request',
      { meetId: slot.room.meetId, enabled },
      (res: { ok: boolean; error?: string }) => {
        if (!res.ok) setStatusMsg(res.error ?? 'Could not change the host display.');
      },
    );
  };

  const activeStageSlot =
    sessionMode === 'multi'
      ? (slots.find((s) => s.slotId === focusedSlotId) ?? null)
      : (slots[0] ?? null);

  const isStageControllerActive = Boolean(
    activeStageSlot?.selfId &&
      activeStageSlot.room?.activeControllerId === activeStageSlot.selfId &&
      activeStageSlot.room.controlState === 'granted',
  );

  const multiTiles: MultiScreenTileItem[] = slots.map((slot) => {
    const controlState = slot.room?.controlState ?? 'idle';
    const isControllerActive = Boolean(
      slot.selfId && slot.room?.activeControllerId === slot.selfId && controlState === 'granted',
    );
    const heldByOtherController = Boolean(
      controlState === 'granted' && slot.room?.activeControllerId && slot.room.activeControllerId !== slot.selfId,
    );
    return {
      slotId: slot.slotId,
      meetId: slot.room?.meetId ?? slot.meetId,
      agent: slot.room?.agent ?? null,
      stream: slot.stream,
      connectionState: slot.connectionState,
      dataChannelReady: slot.dataChannelReady,
      controlState,
      isControllerActive,
      heldByOtherController,
      errorMsg: slot.errorMsg,
    };
  });

  return (
    <div style={{ minHeight: '100vh', display: 'flex', flexDirection: 'column', padding: 20, gap: 16, maxWidth: 1400, margin: '0 auto' }}>
      <header style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 12 }}>
        <div>
          <h1 style={{ margin: 0, fontSize: 20, fontWeight: 700, color: '#f8fafc' }}>
            AnyDesk Web Controller
          </h1>
          <p style={{ margin: '4px 0 0', fontSize: 13, color: '#94a3b8' }}>
            Control a Windows or Mac desktop directly from your browser over WebRTC
          </p>
        </div>

        {inSession ? (
          <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            <span style={{ fontSize: 13, color: '#cbd5e1' }}>
              {sessionMode === 'multi' ? (
                <>
                  Room: <strong>{roomName.trim() || 'Multi-Screen Room'}</strong> · Screens:{' '}
                  <strong>{slots.length}</strong>
                </>
              ) : (
                <>
                  Room: <strong>{activeStageSlot?.room?.meetId ?? meetId}</strong> · Host:{' '}
                  <strong>{activeStageSlot?.room?.agent ? activeStageSlot.room.agent.name : 'Offline'}</strong>
                </>
              )}
            </span>
            <button
              type="button"
              onClick={cleanupAllSessions}
              style={{
                padding: '6px 12px',
                borderRadius: 8,
                border: '1px solid #374151',
                background: '#1f2937',
                color: '#f8fafc',
                cursor: 'pointer',
              }}
            >
              {sessionMode === 'multi' ? 'Leave Room' : 'Disconnect'}
            </button>
          </div>
        ) : (
          <a
            href={
              visitorOs === 'mac'
                ? macArch === 'x64'
                  ? AGENT_MAC_X64_URL
                  : AGENT_MAC_ARM64_URL
                : AGENT_PORTABLE_URL
            }
            style={{
              padding: '8px 14px',
              borderRadius: 8,
              border: '1px solid #374151',
              background: '#111827',
              color: '#f8fafc',
              fontSize: 13,
              fontWeight: 600,
              textDecoration: 'none',
            }}
          >
            {visitorOs === 'mac' ? 'Download Mac Agent (.dmg)' : 'Download Windows Agent (.exe)'}
          </a>
        )}
      </header>

      {statusMsg && (
        <div
          style={{
            padding: '10px 14px',
            borderRadius: 10,
            background: '#1e293b',
            border: '1px solid #334155',
            fontSize: 13,
            color: '#e2e8f0',
          }}
        >
          {statusMsg}
        </div>
      )}

      {!inSession ? (
        <div
          style={{
            maxWidth: 460,
            width: '100%',
            margin: '24px auto',
            display: 'flex',
            flexDirection: 'column',
            gap: 16,
          }}
        >
          <form
            onSubmit={(e) => void handleEntrySubmit(e)}
            style={{
              width: '100%',
              padding: 24,
              borderRadius: 16,
              background: '#111827',
              border: '1px solid #1f2937',
              display: 'flex',
              flexDirection: 'column',
              gap: 14,
            }}
          >
            <div
              style={{
                display: 'grid',
                gridTemplateColumns: '1fr 1fr',
                gap: 6,
                padding: 4,
                borderRadius: 10,
                background: '#0b0f17',
                border: '1px solid #1f2937',
              }}
            >
              <button
                type="button"
                onClick={() => setEntryMode('join')}
                style={{
                  padding: '8px 10px',
                  borderRadius: 8,
                  border: 'none',
                  background: entryMode === 'join' ? '#4f46e5' : 'transparent',
                  color: entryMode === 'join' ? '#fff' : '#94a3b8',
                  fontSize: 13,
                  fontWeight: 600,
                  cursor: 'pointer',
                }}
              >
                Join Session
              </button>
              <button
                type="button"
                onClick={() => setEntryMode('create')}
                style={{
                  padding: '8px 10px',
                  borderRadius: 8,
                  border: 'none',
                  background: entryMode === 'create' ? '#4f46e5' : 'transparent',
                  color: entryMode === 'create' ? '#fff' : '#94a3b8',
                  fontSize: 13,
                  fontWeight: 600,
                  cursor: 'pointer',
                }}
              >
                Create Room
              </button>
            </div>

            <h2 style={{ margin: 0, fontSize: 17 }}>
              {entryMode === 'create' ? 'Create Multi-Screen Room' : 'Connect to Windows Agent'}
            </h2>
            {entryMode === 'create' && (
              <p style={{ margin: 0, fontSize: 12, color: '#94a3b8', lineHeight: 1.5 }}>
                View multiple laptops together in one grid using their normal Meet IDs and PINs, and request control on any screen.
              </p>
            )}

            <label style={labelStyle}>
              Signaling Server URL
              <input
                value={serverUrl}
                onChange={(e) => setServerUrl(e.target.value)}
                placeholder="http://localhost:4000"
                style={inputStyle}
              />
            </label>

            {entryMode === 'create' ? (
              <>
                <label style={labelStyle}>
                  Room Name
                  <input
                    value={roomName}
                    onChange={(e) => setRoomName(e.target.value)}
                    placeholder="Multi-Screen Room"
                    required
                    style={inputStyle}
                  />
                </label>

                <label style={labelStyle}>
                  Your Name
                  <input
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                    placeholder="Web Controller"
                    required
                    style={inputStyle}
                  />
                </label>

                <label style={labelStyle}>
                  First Laptop Meet ID (optional)
                  <input
                    value={firstMeetId}
                    onChange={(e) => setFirstMeetId(e.target.value)}
                    placeholder="Leave blank to add inside room"
                    style={inputStyle}
                  />
                </label>

                {firstMeetId.trim() && (
                  <label style={labelStyle}>
                    First Laptop PIN (optional)
                    <input
                      value={pin}
                      onChange={(e) => setPin(e.target.value)}
                      placeholder="6-digit PIN if set by host"
                      style={inputStyle}
                    />
                  </label>
                )}
              </>
            ) : (
              <>
                <label style={labelStyle}>
                  Meet ID
                  <input
                    value={meetId}
                    onChange={(e) => setMeetId(e.target.value)}
                    placeholder="WIN-1001"
                    required
                    style={inputStyle}
                  />
                </label>

                <label style={labelStyle}>
                  Your Name
                  <input
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                    placeholder="MacBook Pro"
                    required
                    style={inputStyle}
                  />
                </label>

                <label style={labelStyle}>
                  Room PIN (optional)
                  <input
                    value={pin}
                    onChange={(e) => setPin(e.target.value)}
                    placeholder="6-digit PIN if set by host"
                    style={inputStyle}
                  />
                </label>
              </>
            )}

            <button
              type="submit"
              style={{
                marginTop: 6,
                padding: '10px 16px',
                borderRadius: 10,
                border: 'none',
                background: '#4f46e5',
                color: '#fff',
                fontWeight: 600,
                cursor: 'pointer',
              }}
            >
              {entryMode === 'create' ? 'Create Room' : 'Join Session'}
            </button>
          </form>

          <div
            style={{
              padding: 18,
              borderRadius: 16,
              background: '#111827',
              border: '1px solid #1f2937',
              display: 'flex',
              flexDirection: 'column',
              gap: 10,
            }}
          >
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
              <div style={{ fontSize: 14, fontWeight: 600, color: '#f8fafc' }}>
                {visitorOs === 'mac' && !showAllOsDownloads
                  ? 'Share this Mac screen?'
                  : visitorOs === 'windows' && !showAllOsDownloads
                    ? 'Share this Windows 10/11 PC?'
                    : 'Download Desktop Agent'}
              </div>
              {visitorOs !== 'other' && (
                <button
                  type="button"
                  onClick={() => setShowAllOsDownloads((prev) => !prev)}
                  style={{
                    background: 'transparent',
                    border: 'none',
                    color: '#94a3b8',
                    fontSize: 11,
                    cursor: 'pointer',
                    textDecoration: 'underline',
                  }}
                >
                  {showAllOsDownloads
                    ? `Show ${visitorOs === 'mac' ? 'Mac' : 'Windows'} only`
                    : visitorOs === 'mac'
                      ? 'Need Windows (.exe)?'
                      : 'Need Mac (.dmg)?'}
                </button>
              )}
            </div>
            <p style={{ margin: 0, fontSize: 12, color: '#94a3b8', lineHeight: 1.5 }}>
              Download and open the Agent on the computer you want to control, then enter its Meet ID and PIN above.
            </p>
            {(visitorOs === 'windows' || visitorOs === 'other' || showAllOsDownloads) && (
              <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                <a
                  href={AGENT_SETUP_URL}
                  style={{
                    flex: 1,
                    textAlign: 'center',
                    padding: '9px 12px',
                    borderRadius: 8,
                    background: '#059669',
                    color: '#fff',
                    fontSize: 13,
                    fontWeight: 600,
                    textDecoration: 'none',
                  }}
                >
                  Windows Installer (.exe)
                </a>
                <a
                  href={AGENT_PORTABLE_URL}
                  style={{
                    padding: '9px 12px',
                    borderRadius: 8,
                    border: '1px solid #374151',
                    background: '#1f2937',
                    color: '#e5e7eb',
                    fontSize: 13,
                    fontWeight: 500,
                    textDecoration: 'none',
                  }}
                >
                  Portable (.exe)
                </a>
              </div>
            )}
            {(visitorOs === 'mac' || visitorOs === 'other' || showAllOsDownloads) && (
              <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                <a
                  href={AGENT_MAC_ARM64_URL}
                  style={{
                    flex: 1,
                    textAlign: 'center',
                    padding: '9px 12px',
                    borderRadius: 8,
                    background: macArch === 'arm64' ? '#059669' : '#1e293b',
                    border: macArch === 'arm64' ? 'none' : '1px solid #374151',
                    color: '#fff',
                    fontSize: 13,
                    fontWeight: 600,
                    textDecoration: 'none',
                  }}
                >
                  Mac Apple Silicon (.dmg)
                </a>
                <a
                  href={AGENT_MAC_X64_URL}
                  style={{
                    padding: '9px 12px',
                    borderRadius: 8,
                    border: macArch === 'x64' ? 'none' : '1px solid #374151',
                    background: macArch === 'x64' ? '#059669' : '#1f2937',
                    color: '#fff',
                    fontSize: 13,
                    fontWeight: macArch === 'x64' ? 600 : 500,
                    textDecoration: 'none',
                  }}
                >
                  Mac Intel (.dmg)
                </a>
              </div>
            )}
          </div>
        </div>
      ) : sessionMode === 'multi' && !activeStageSlot ? (
        <MultiScreenGrid
          roomName={roomName.trim() || 'Multi-Screen Room'}
          tiles={multiTiles}
          onAddScreen={(addMeetId, addPin) => void connectScreenSlot(addMeetId, addPin, 'multi')}
          onRemoveScreen={handleRemoveScreen}
          onFocusScreen={(slotId) => setFocusedSlotId(slotId)}
          onRequestControl={handleRequestControl}
          onReleaseControl={handleReleaseControl}
        />
      ) : activeStageSlot ? (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 12, flex: 1 }}>
          {sessionMode === 'multi' && (
            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                flexWrap: 'wrap',
                gap: 10,
                padding: '8px 12px',
                borderRadius: 10,
                background: '#111827',
                border: '1px solid #1f2937',
              }}
            >
              <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                <button
                  type="button"
                  onClick={() => setFocusedSlotId(null)}
                  style={{
                    padding: '6px 12px',
                    borderRadius: 8,
                    border: '1px solid #374151',
                    background: '#1f2937',
                    color: '#f8fafc',
                    fontSize: 12,
                    fontWeight: 600,
                    cursor: 'pointer',
                  }}
                >
                  ← All Screens ({slots.length})
                </button>
                {slots.map((s) => {
                  const selected = s.slotId === activeStageSlot.slotId;
                  const ctrlActive = Boolean(
                    s.selfId && s.room?.activeControllerId === s.selfId && s.room.controlState === 'granted',
                  );
                  return (
                    <button
                      key={s.slotId}
                      type="button"
                      onClick={() => setFocusedSlotId(s.slotId)}
                      style={{
                        padding: '5px 10px',
                        borderRadius: 8,
                        border: selected ? '1px solid #6366f1' : '1px solid #374151',
                        background: selected ? '#312e81' : '#0b0f17',
                        color: '#f8fafc',
                        fontSize: 12,
                        cursor: 'pointer',
                      }}
                    >
                      {s.room?.agent?.name ?? s.meetId}
                      {ctrlActive ? ' ●' : ''}
                    </button>
                  );
                })}
              </div>
              <span style={{ fontSize: 12, color: '#94a3b8' }}>
                Viewing: <strong style={{ color: '#e2e8f0' }}>{activeStageSlot.room?.agent?.name ?? activeStageSlot.meetId}</strong>
              </span>
            </div>
          )}

          <RemoteControlStage
            stream={activeStageSlot.stream}
            controlState={activeStageSlot.room?.controlState ?? 'idle'}
            isControllerActive={isStageControllerActive}
            dataChannelReady={activeStageSlot.dataChannelReady}
            fileChannelReady={activeStageSlot.fileChannelReady}
            connectionState={activeStageSlot.connectionState}
            transportRoute={activeStageSlot.transportRoute}
            videoStats={activeStageSlot.videoStats}
            hasTurnConfigured={hasTurnConfigured}
            hostPlatform={activeStageSlot.room?.agent?.platform}
            onRequestControl={() => handleRequestControl(activeStageSlot.slotId)}
            onReleaseControl={() => handleReleaseControl(activeStageSlot.slotId)}
            displayBlackout={activeStageSlot.displayBlackout}
            onToggleDisplayBlackout={(enabled) => handleToggleDisplayBlackout(activeStageSlot.slotId, enabled)}
            onSendInput={(event) => handleSendInput(activeStageSlot.slotId, event)}
            onSendFile={(file, onProgress) => handleSendFile(activeStageSlot.slotId, file, onProgress)}
          />
        </div>
      ) : null}
    </div>
  );
};

const labelStyle: React.CSSProperties = {
  display: 'flex',
  flexDirection: 'column',
  gap: 6,
  fontSize: 13,
  color: '#cbd5e1',
};

const inputStyle: React.CSSProperties = {
  padding: '9px 12px',
  borderRadius: 8,
  border: '1px solid #374151',
  background: '#0b0f17',
  color: '#f8fafc',
};
