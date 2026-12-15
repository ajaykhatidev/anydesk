import React, { useEffect, useRef, useState } from 'react';
import { io, type Socket } from 'socket.io-client';
import type {
  IceCandidateData,
  JoinRoomAck,
  RemoteInputEvent,
  RoomStateSnapshot,
  SessionDescriptionData,
} from '@anydesk/shared';
import { fetchIceServers } from './lib/ice';
import { detectMacArch, detectVisitorOs, type VisitorOs } from './lib/platform';
import { ControllerPeer, type FileSendResult } from './webrtc/ControllerPeer';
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

function getDefaultServerUrl(): string {
  const envUrl = import.meta.env.VITE_SIGNALING_URL?.trim();
  if (envUrl) return envUrl;
  if (import.meta.env.DEV) return 'http://localhost:4000';
  return typeof window !== 'undefined' ? window.location.origin : 'http://localhost:4000';
}

export const App: React.FC = () => {
  const [serverUrl, setServerUrl] = useState(getDefaultServerUrl);
  const [meetId, setMeetId] = useState('WIN-1001');
  const [name, setName] = useState('Web Controller');
  const [pin, setPin] = useState('');

  const [joined, setJoined] = useState(false);
  const [selfId, setSelfId] = useState<string | null>(null);
  const [room, setRoom] = useState<RoomStateSnapshot | null>(null);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);

  const [stream, setStream] = useState<MediaStream | null>(null);
  const [connectionState, setConnectionState] = useState<RTCPeerConnectionState | 'new'>('new');
  const [dataChannelReady, setDataChannelReady] = useState(false);
  const [fileChannelReady, setFileChannelReady] = useState(false);
  const [displayBlackout, setDisplayBlackout] = useState(false);

  const socketRef = useRef<Socket | null>(null);
  const peerRef = useRef<ControllerPeer | null>(null);
  const iceServersRef = useRef<RTCIceServer[]>([]);
  const earlyIceCandidatesRef = useRef<Map<string, IceCandidateData[]>>(new Map());
  const [hasTurnConfigured, setHasTurnConfigured] = useState(false);
  const [visitorOs] = useState<VisitorOs>(() => detectVisitorOs());
  const [macArch, setMacArch] = useState<'arm64' | 'x64'>('arm64');
  const [showAllOsDownloads, setShowAllOsDownloads] = useState(false);

  useEffect(() => {
    if (visitorOs === 'mac') {
      void detectMacArch().then(setMacArch);
    }
  }, [visitorOs]);

  const cleanupSession = () => {
    peerRef.current?.destroy();
    peerRef.current = null;
    socketRef.current?.disconnect();
    socketRef.current = null;
    setJoined(false);
    setSelfId(null);
    setRoom(null);
    setStream(null);
    setConnectionState('new');
    setDataChannelReady(false);
    setFileChannelReady(false);
    setDisplayBlackout(false);
  };

  useEffect(() => {
    return () => cleanupSession();
  }, []);

  const handleJoin = async (e: React.FormEvent) => {
    e.preventDefault();
    cleanupSession();
    setStatusMsg('Connecting to signaling server...');

    const cleanServerUrl = serverUrl.trim() || window.location.origin;
    iceServersRef.current = await fetchIceServers(cleanServerUrl);
    setHasTurnConfigured(
      iceServersRef.current.some((s) =>
        Array.isArray(s.urls) ? s.urls.some((u) => u.startsWith('turn')) : s.urls.startsWith('turn'),
      ),
    );
    earlyIceCandidatesRef.current.clear();

    const socket = io(cleanServerUrl, { transports: ['websocket', 'polling'] });
    socketRef.current = socket;

    socket.on('connect', () => {
      socket.emit(
        'join-room',
        { meetId, name, role: 'controller', pin: pin.trim() || undefined },
        (ack: JoinRoomAck) => {
          if (!ack.ok || !ack.room || !ack.selfId) {
            setStatusMsg(ack.error ?? 'Failed to join room.');
            cleanupSession();
            return;
          }
          setJoined(true);
          setSelfId(ack.selfId);
          setRoom(ack.room);
          setStatusMsg(null);
        },
      );
    });

    socket.on('room-state', (snapshot: RoomStateSnapshot) => {
      setRoom(snapshot);
      if (!snapshot.agent) {
        peerRef.current?.destroy();
        peerRef.current = null;
        setStream(null);
        setConnectionState('new');
        setDataChannelReady(false);
        setFileChannelReady(false);
      }
    });

    socket.on('webrtc-offer', async (payload: { meetId: string; fromId: string; sdp: SessionDescriptionData }) => {
      peerRef.current?.destroy();
      const freshIce = await fetchIceServers(cleanServerUrl);
      iceServersRef.current = freshIce;
      setHasTurnConfigured(
        freshIce.some((s) =>
          Array.isArray(s.urls) ? s.urls.some((u) => u.startsWith('turn')) : s.urls.startsWith('turn'),
        ),
      );
      const peer = new ControllerPeer(socket, payload.meetId, payload.fromId, freshIce, {
        onStream: (incoming) => setStream(incoming),
        onConnectionStateChange: (state) => setConnectionState(state),
        onDataChannelStateChange: (ready) => setDataChannelReady(ready),
        onFileChannelStateChange: (ready) => setFileChannelReady(ready),
      });
      peerRef.current = peer;
      await peer.handleOffer(payload.sdp);
      const buffered = earlyIceCandidatesRef.current.get(payload.fromId) ?? [];
      earlyIceCandidatesRef.current.delete(payload.fromId);
      for (const cand of buffered) {
        await peer.addIceCandidate(cand);
      }
    });

    socket.on('webrtc-ice', async (payload: { fromId?: string; candidate: IceCandidateData }) => {
      if (!peerRef.current) {
        if (payload.fromId) {
          const list = earlyIceCandidatesRef.current.get(payload.fromId) ?? [];
          list.push(payload.candidate);
          earlyIceCandidatesRef.current.set(payload.fromId, list);
        }
        return;
      }
      await peerRef.current.addIceCandidate(payload.candidate);
    });

    socket.on('remote-control-granted', () => {
      setStatusMsg('Remote control granted by Windows host.');
    });

    socket.on('remote-control-denied', () => {
      setStatusMsg('Remote control request was denied by Windows host.');
    });

    socket.on('remote-control-revoked', (payload: { reason?: string }) => {
      setStatusMsg(`Remote control stopped (${payload.reason ?? 'revoked'}).`);
    });

    socket.on('display-blackout-result', (payload: { enabled: boolean; ok: boolean; error?: string }) => {
      if (!payload.ok) {
        setStatusMsg(payload.error ?? 'Could not change the host display.');
        return;
      }
      setDisplayBlackout(payload.enabled);
      setStatusMsg(payload.enabled ? 'Host display turned off. Remote desktop remains available.' : 'Host display turned on.');
    });
    socket.on('remote-control-revoked', () => setDisplayBlackout(false));

    socket.on('connect_error', (err) => {
      setStatusMsg(`Signaling connection error: ${err.message}`);
    });
  };

  const handleRequestControl = () => {
    if (!socketRef.current || !room) return;
    socketRef.current.emit(
      'remote-control-request',
      { meetId: room.meetId },
      (res: { ok: boolean; error?: string }) => {
        if (!res.ok) {
          setStatusMsg(res.error ?? 'Could not request control.');
        } else {
          setStatusMsg('Control request sent — waiting for Windows user to click Allow.');
        }
      },
    );
  };

  const handleReleaseControl = () => {
    if (!socketRef.current || !room) return;
    peerRef.current?.sendInput({ type: 'release_all_keys' });
    socketRef.current.emit('remote-control-revoke', {
      meetId: room.meetId,
      reason: 'controller_released',
    });
  };

  const handleSendInput = (event: RemoteInputEvent) => {
    peerRef.current?.sendInput(event);
  };

  const handleSendFile = async (file: File, onProgress?: (percent: number) => void): Promise<FileSendResult> => {
    if (!peerRef.current) {
      throw new Error('No active peer connection.');
    }
    return peerRef.current.sendFile(file, onProgress);
  };

  const isControllerActive = Boolean(joined && selfId && room?.activeControllerId === selfId && room.controlState === 'granted');

  const handleToggleDisplayBlackout = (enabled: boolean) => {
    if (!socketRef.current || !room || !isControllerActive) return;
    socketRef.current.emit(
      'display-blackout-request',
      { meetId: room.meetId, enabled },
      (res: { ok: boolean; error?: string }) => {
        if (!res.ok) setStatusMsg(res.error ?? 'Could not change the host display.');
      },
    );
  };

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

        {joined && room ? (
          <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            <span style={{ fontSize: 13, color: '#cbd5e1' }}>
              Room: <strong>{room.meetId}</strong> · Host:{' '}
              <strong>{room.agent ? room.agent.name : 'Offline'}</strong>
            </span>
            <button
              type="button"
              onClick={cleanupSession}
              style={{
                padding: '6px 12px',
                borderRadius: 8,
                border: '1px solid #374151',
                background: '#1f2937',
                color: '#f8fafc',
                cursor: 'pointer',
              }}
            >
              Disconnect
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

      {!joined ? (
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
            onSubmit={handleJoin}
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
            <h2 style={{ margin: 0, fontSize: 17 }}>Connect to Windows Agent</h2>

            <label style={labelStyle}>
              Signaling Server URL
              <input
                value={serverUrl}
                onChange={(e) => setServerUrl(e.target.value)}
                placeholder="http://localhost:4000"
                style={inputStyle}
              />
            </label>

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
              Join Session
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
                  href={AGENT_PORTABLE_URL}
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
                  Windows Portable (.exe)
                </a>
                <a
                  href={AGENT_SETUP_URL}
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
                  Win Installer (.exe)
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
      ) : (
        <RemoteControlStage
          stream={stream}
          controlState={room?.controlState ?? 'idle'}
          isControllerActive={isControllerActive}
          dataChannelReady={dataChannelReady}
          fileChannelReady={fileChannelReady}
          connectionState={connectionState}
          hasTurnConfigured={hasTurnConfigured}
          hostPlatform={room?.agent?.platform}
          onRequestControl={handleRequestControl}
          onReleaseControl={handleReleaseControl}
          displayBlackout={displayBlackout}
          onToggleDisplayBlackout={handleToggleDisplayBlackout}
          onSendInput={handleSendInput}
          onSendFile={handleSendFile}
        />
      )}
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
