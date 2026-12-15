import React, { useEffect, useRef, useState } from 'react';
import type { ControlState, ParticipantInfo } from '@anydesk/shared';

export interface MultiScreenTileItem {
  slotId: string;
  meetId: string;
  agent: ParticipantInfo | null;
  stream: MediaStream | null;
  connectionState: RTCPeerConnectionState | 'new';
  dataChannelReady: boolean;
  controlState: ControlState;
  isControllerActive: boolean;
  heldByOtherController: boolean;
  errorMsg: string | null;
}

interface MultiScreenGridProps {
  roomName: string;
  tiles: MultiScreenTileItem[];
  onAddScreen: (meetId: string, pin: string) => void;
  onRemoveScreen: (slotId: string) => void;
  onFocusScreen: (slotId: string) => void;
  onRequestControl: (slotId: string) => void;
  onReleaseControl: (slotId: string) => void;
}

const TileVideo: React.FC<{ stream: MediaStream | null; label: string; hostOnline: boolean; errorMsg: string | null }> = ({
  stream,
  label,
  hostOnline,
  errorMsg,
}) => {
  const videoRef = useRef<HTMLVideoElement | null>(null);

  useEffect(() => {
    if (videoRef.current) {
      videoRef.current.srcObject = stream;
    }
  }, [stream]);

  if (!stream) {
    return (
      <div
        style={{
          height: 220,
          display: 'flex',
          flexDirection: 'column',
          alignItems: 'center',
          justifyContent: 'center',
          padding: 16,
          textAlign: 'center',
          gap: 6,
          color: errorMsg ? '#fca5a5' : '#94a3b8',
          fontSize: 13,
          background: '#030712',
        }}
      >
        <div>
          {errorMsg
            ? errorMsg
            : hostOnline
              ? `Connecting video from ${label}...`
              : `Waiting for ${label} host to start sharing...`}
        </div>
      </div>
    );
  }

  return (
    <video
      ref={videoRef}
      autoPlay
      playsInline
      muted
      style={{
        width: '100%',
        height: 220,
        objectFit: 'contain',
        background: '#030712',
        display: 'block',
        pointerEvents: 'none',
      }}
    />
  );
};

export const MultiScreenGrid: React.FC<MultiScreenGridProps> = ({
  roomName,
  tiles,
  onAddScreen,
  onRemoveScreen,
  onFocusScreen,
  onRequestControl,
  onReleaseControl,
}) => {
  const [newMeetId, setNewMeetId] = useState('');
  const [newPin, setNewPin] = useState('');

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const cleaned = newMeetId.trim();
    if (!cleaned) return;
    onAddScreen(cleaned, newPin.trim());
    setNewMeetId('');
    setNewPin('');
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
      {/* Room Bar + Inline Add Screen Form */}
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          flexWrap: 'wrap',
          gap: 12,
          padding: '12px 16px',
          borderRadius: 12,
          background: '#111827',
          border: '1px solid #1f2937',
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
          <span
            style={{
              padding: '4px 10px',
              borderRadius: 999,
              fontSize: 12,
              fontWeight: 600,
              background: '#312e81',
              color: '#c7d2fe',
            }}
          >
            {roomName}
          </span>
          <span style={{ fontSize: 13, color: '#94a3b8' }}>
            Screens: <strong style={{ color: '#f8fafc' }}>{tiles.length}</strong>
          </span>
        </div>

        <form
          onSubmit={handleSubmit}
          style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}
        >
          <input
            value={newMeetId}
            onChange={(e) => setNewMeetId(e.target.value)}
            placeholder="Laptop Meet ID (e.g. WIN-1001)"
            required
            style={inlineInputStyle}
          />
          <input
            value={newPin}
            onChange={(e) => setNewPin(e.target.value)}
            placeholder="PIN (if set)"
            style={{ ...inlineInputStyle, width: 130 }}
          />
          <button
            type="submit"
            style={{
              padding: '8px 14px',
              borderRadius: 8,
              border: 'none',
              background: '#4f46e5',
              color: '#fff',
              fontSize: 13,
              fontWeight: 600,
              cursor: 'pointer',
            }}
          >
            + Add Screen
          </button>
        </form>
      </div>

      {tiles.length === 0 ? (
        <div
          style={{
            padding: 36,
            borderRadius: 14,
            border: '1px dashed #334155',
            background: '#0f172a',
            textAlign: 'center',
            display: 'flex',
            flexDirection: 'column',
            gap: 10,
            alignItems: 'center',
          }}
        >
          <div style={{ fontSize: 17, fontWeight: 600, color: '#f8fafc' }}>
            Add Laptops to Watch Together
          </div>
          <p style={{ margin: 0, maxWidth: 540, fontSize: 13, color: '#94a3b8', lineHeight: 1.6 }}>
            Har laptop par normally <strong>AnyDesk Desktop Agent</strong> start karne dein. Upar uska{' '}
            <strong>Meet ID</strong> aur <strong>PIN</strong> daal kar <strong>+ Add Screen</strong> par click karein —
            sabki live screens yahin ek saath show hongi, aur aap kisi par bhi <strong>Request Control</strong> le
            sakte hain.
          </p>
        </div>
      ) : (
        <div
          style={{
            display: 'grid',
            gridTemplateColumns: 'repeat(auto-fill, minmax(340px, 1fr))',
            gap: 16,
          }}
        >
          {tiles.map((tile) => {
            const title = tile.agent?.name ?? tile.meetId;
            const osLabel = tile.agent ? (tile.agent.platform === 'darwin' ? 'Mac' : 'Windows') : 'Connecting';
            const badgeBg = tile.errorMsg
              ? '#7f1d1d'
              : tile.isControllerActive
                ? '#065f46'
                : tile.controlState === 'pending'
                  ? '#78350f'
                  : '#1f2937';
            const badgeColor = tile.errorMsg
              ? '#fecaca'
              : tile.isControllerActive
                ? '#a7f3d0'
                : tile.controlState === 'pending'
                  ? '#fde68a'
                  : '#cbd5e1';
            const statusText = tile.errorMsg
              ? 'Error'
              : tile.isControllerActive
                ? 'Control Active'
                : tile.controlState === 'pending'
                  ? 'Requested...'
                  : tile.heldByOtherController
                    ? 'In Use'
                    : tile.agent
                      ? 'View Only'
                      : 'Offline';

            return (
              <div
                key={tile.slotId}
                style={{
                  borderRadius: 12,
                  overflow: 'hidden',
                  background: '#111827',
                  border: tile.isControllerActive ? '2px solid #10b981' : '1px solid #1f2937',
                  display: 'flex',
                  flexDirection: 'column',
                }}
              >
                <div
                  style={{
                    padding: '10px 12px',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    gap: 8,
                    borderBottom: '1px solid #1f2937',
                  }}
                >
                  <div style={{ minWidth: 0 }}>
                    <div
                      style={{
                        fontSize: 14,
                        fontWeight: 600,
                        color: '#f8fafc',
                        overflow: 'hidden',
                        textOverflow: 'ellipsis',
                        whiteSpace: 'nowrap',
                      }}
                    >
                      {title}
                    </div>
                    <div style={{ fontSize: 11, color: '#94a3b8' }}>
                      {tile.meetId} · {osLabel} · WebRTC: {tile.connectionState}
                      {tile.dataChannelReady ? ' · Ready' : ''}
                    </div>
                  </div>
                  <span
                    style={{
                      padding: '3px 9px',
                      borderRadius: 999,
                      fontSize: 11,
                      fontWeight: 600,
                      background: badgeBg,
                      color: badgeColor,
                      flexShrink: 0,
                    }}
                  >
                    {statusText}
                  </span>
                </div>

                <div
                  role="button"
                  tabIndex={0}
                  onClick={() => onFocusScreen(tile.slotId)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault();
                      onFocusScreen(tile.slotId);
                    }
                  }}
                  style={{ cursor: 'pointer', position: 'relative' }}
                  title="Click to open full view"
                >
                  <TileVideo
                    stream={tile.stream}
                    label={title}
                    hostOnline={Boolean(tile.agent)}
                    errorMsg={tile.errorMsg}
                  />
                </div>

                <div
                  style={{
                    padding: '10px 12px',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    gap: 8,
                    borderTop: '1px solid #1f2937',
                  }}
                >
                  <button
                    type="button"
                    onClick={() => onFocusScreen(tile.slotId)}
                    style={{
                      flex: 1,
                      padding: '7px 10px',
                      borderRadius: 8,
                      border: '1px solid #374151',
                      background: '#1f2937',
                      color: '#f8fafc',
                      fontSize: 12,
                      fontWeight: 600,
                      cursor: 'pointer',
                    }}
                  >
                    {tile.isControllerActive ? 'Open Control View' : 'Full View'}
                  </button>

                  {tile.isControllerActive ? (
                    <button
                      type="button"
                      onClick={() => onReleaseControl(tile.slotId)}
                      style={{
                        padding: '7px 12px',
                        borderRadius: 8,
                        border: 'none',
                        background: '#dc2626',
                        color: '#fff',
                        fontSize: 12,
                        fontWeight: 600,
                        cursor: 'pointer',
                      }}
                    >
                      Release
                    </button>
                  ) : (
                    <button
                      type="button"
                      disabled={!tile.stream || tile.controlState === 'pending' || tile.heldByOtherController}
                      onClick={() => onRequestControl(tile.slotId)}
                      style={{
                        padding: '7px 12px',
                        borderRadius: 8,
                        border: 'none',
                        background: '#4f46e5',
                        color: '#fff',
                        fontSize: 12,
                        fontWeight: 600,
                        opacity: !tile.stream || tile.controlState === 'pending' || tile.heldByOtherController ? 0.5 : 1,
                        cursor:
                          !tile.stream || tile.controlState === 'pending' || tile.heldByOtherController
                            ? 'not-allowed'
                            : 'pointer',
                      }}
                    >
                      {tile.controlState === 'pending' ? 'Requested...' : 'Request Control'}
                    </button>
                  )}

                  <button
                    type="button"
                    onClick={() => onRemoveScreen(tile.slotId)}
                    title="Remove screen from room"
                    style={{
                      padding: '7px 10px',
                      borderRadius: 8,
                      border: '1px solid #374151',
                      background: '#0b0f17',
                      color: '#94a3b8',
                      fontSize: 12,
                      cursor: 'pointer',
                    }}
                  >
                    ✕
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
};

const inlineInputStyle: React.CSSProperties = {
  padding: '8px 10px',
  borderRadius: 8,
  border: '1px solid #374151',
  background: '#0b0f17',
  color: '#f8fafc',
  fontSize: 13,
  width: 210,
};
