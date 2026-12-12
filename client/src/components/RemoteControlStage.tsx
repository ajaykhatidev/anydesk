import React, { useCallback, useEffect, useRef, useState } from 'react';
import type { ControlState, MouseButton, RemoteInputEvent } from '@anydesk/shared';
import { clientPointToNormalized, computeRenderedVideoRect, normalizeWheelDeltas } from '../lib/videoCoords';
import { isMacClient, shouldPreventBrowserDefault, translateKeyForWindows } from '../lib/keyTranslate';

interface RemoteControlStageProps {
  stream: MediaStream | null;
  controlState: ControlState;
  isControllerActive: boolean;
  dataChannelReady: boolean;
  connectionState: RTCPeerConnectionState | 'new';
  hasTurnConfigured: boolean;
  onRequestControl: () => void;
  onReleaseControl: () => void;
  onSendInput: (event: RemoteInputEvent) => void;
}

function mapMouseButton(button: number): MouseButton | null {
  if (button === 0) return 'left';
  if (button === 1) return 'middle';
  if (button === 2) return 'right';
  return null;
}

export const RemoteControlStage: React.FC<RemoteControlStageProps> = ({
  stream,
  controlState,
  isControllerActive,
  dataChannelReady,
  connectionState,
  hasTurnConfigured,
  onRequestControl,
  onReleaseControl,
  onSendInput,
}) => {
  const stageRef = useRef<HTMLDivElement | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const [mapMacCmdToCtrl, setMapMacCmdToCtrl] = useState<boolean>(() => isMacClient());
  const [isFullscreen, setIsFullscreen] = useState(false);

  useEffect(() => {
    const video = videoRef.current;
    if (!video) return;
    video.srcObject = stream;
  }, [stream]);

  const releaseAllKeys = useCallback(() => {
    if (isControllerActive) {
      onSendInput({ type: 'release_all_keys' });
    }
  }, [isControllerActive, onSendInput]);

  useEffect(() => {
    const onBlur = () => releaseAllKeys();
    const onVisibilityChange = () => {
      if (document.hidden) releaseAllKeys();
    };
    window.addEventListener('blur', onBlur);
    document.addEventListener('visibilitychange', onVisibilityChange);
    return () => {
      window.removeEventListener('blur', onBlur);
      document.removeEventListener('visibilitychange', onVisibilityChange);
    };
  }, [releaseAllKeys]);

  useEffect(() => {
    const onFullscreenChange = () => {
      setIsFullscreen(Boolean(document.fullscreenElement));
    };
    document.addEventListener('fullscreenchange', onFullscreenChange);
    return () => document.removeEventListener('fullscreenchange', onFullscreenChange);
  }, []);

  const getNormalizedPoint = (clientX: number, clientY: number) => {
    const video = videoRef.current;
    if (!video) return null;
    const rawRect = video.getBoundingClientRect();
    const renderedRect = computeRenderedVideoRect(
      { left: rawRect.left, top: rawRect.top, width: rawRect.width, height: rawRect.height },
      video.videoWidth,
      video.videoHeight,
    );
    return clientPointToNormalized(clientX, clientY, renderedRect);
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!isControllerActive) return;
    const pt = getNormalizedPoint(e.clientX, e.clientY);
    if (!pt || !pt.inside) return;
    onSendInput({ type: 'mouse_move', x: pt.x, y: pt.y });
  };

  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    stageRef.current?.focus();
    if (!isControllerActive) return;
    const button = mapMouseButton(e.button);
    const pt = getNormalizedPoint(e.clientX, e.clientY);
    if (!button || !pt || !pt.inside) return;
    e.preventDefault();
    onSendInput({ type: 'mouse_down', button, x: pt.x, y: pt.y });
  };

  const handlePointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!isControllerActive) return;
    const button = mapMouseButton(e.button);
    const pt = getNormalizedPoint(e.clientX, e.clientY);
    if (!button || !pt) return;
    e.preventDefault();
    onSendInput({ type: 'mouse_up', button, x: pt.x, y: pt.y });
  };

  const handleWheel = (e: React.WheelEvent<HTMLDivElement>) => {
    if (!isControllerActive) return;
    e.preventDefault();
    const normalized = normalizeWheelDeltas(e.deltaX, e.deltaY, e.deltaMode);
    if (normalized.deltaX === 0 && normalized.deltaY === 0) return;
    onSendInput({
      type: 'mouse_wheel',
      deltaX: normalized.deltaX,
      deltaY: normalized.deltaY,
    });
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (!isControllerActive) return;
    if (shouldPreventBrowserDefault(e.code, e.ctrlKey || e.metaKey)) {
      e.preventDefault();
    }
    if (e.repeat) {
      // Allow key repeat on Windows naturally or pass through; skip excessive repeats for modifiers
      if (['ShiftLeft', 'ShiftRight', 'ControlLeft', 'ControlRight', 'AltLeft', 'AltRight', 'MetaLeft', 'MetaRight'].includes(e.code)) {
        return;
      }
    }
    const translated = translateKeyForWindows(e.code, e.key, mapMacCmdToCtrl);
    onSendInput({ type: 'key_down', code: translated.code, key: translated.key });
  };

  const handleKeyUp = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (!isControllerActive) return;
    if (shouldPreventBrowserDefault(e.code, e.ctrlKey || e.metaKey)) {
      e.preventDefault();
    }
    const translated = translateKeyForWindows(e.code, e.key, mapMacCmdToCtrl);
    onSendInput({ type: 'key_up', code: translated.code, key: translated.key });
  };

  const sendCombo = (codes: Array<{ code: string; key: string }>) => {
    if (!isControllerActive) return;
    for (const k of codes) {
      onSendInput({ type: 'key_down', code: k.code, key: k.key });
    }
    for (let i = codes.length - 1; i >= 0; i -= 1) {
      const k = codes[i];
      onSendInput({ type: 'key_up', code: k.code, key: k.key });
    }
    stageRef.current?.focus();
  };

  const toggleFullscreen = async () => {
    const el = stageRef.current;
    if (!el) return;
    if (!document.fullscreenElement) {
      await el.requestFullscreen();
      const nav = navigator as Navigator & { keyboard?: { lock?: (keys?: string[]) => Promise<void> } };
      try {
        await nav.keyboard?.lock?.(['Tab', 'AltLeft', 'AltRight']);
      } catch {
        // Keyboard lock is optional / Chromium-only
      }
    } else {
      await document.exitFullscreen();
    }
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 12, flex: 1, minHeight: 0 }}>
      {/* Control Toolbar */}
      <div
        style={{
          display: 'flex',
          flexWrap: 'wrap',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 10,
          padding: '10px 14px',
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
              background: isControllerActive ? '#065f46' : controlState === 'pending' ? '#78350f' : '#1f2937',
              color: isControllerActive ? '#a7f3d0' : controlState === 'pending' ? '#fde68a' : '#d1d5db',
            }}
          >
            {isControllerActive
              ? 'Control Active'
              : controlState === 'pending'
                ? 'Awaiting Windows Host Approval...'
                : 'View Only'}
          </span>
          <span style={{ fontSize: 12, color: '#9ca3af' }}>
            WebRTC: {connectionState} · Input Channel: {dataChannelReady ? 'Ready' : 'Connecting'} · TURN:{' '}
            {hasTurnConfigured ? 'Ready' : 'Off'}
          </span>
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
          <label style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 12, color: '#cbd5e1', cursor: 'pointer' }}>
            <input
              type="checkbox"
              checked={mapMacCmdToCtrl}
              onChange={(e) => setMapMacCmdToCtrl(e.target.checked)}
            />
            Mac ⌘ → Win Ctrl
          </label>

          {isControllerActive && (
            <>
              <button
                type="button"
                onClick={() => sendCombo([{ code: 'AltLeft', key: 'Alt' }, { code: 'Tab', key: 'Tab' }])}
                style={secondaryBtnStyle}
              >
                Alt+Tab
              </button>
              <button
                type="button"
                onClick={() => sendCombo([{ code: 'MetaLeft', key: 'Meta' }])}
                style={secondaryBtnStyle}
              >
                Win Key
              </button>
              <button
                type="button"
                onClick={() =>
                  sendCombo([
                    { code: 'ControlLeft', key: 'Control' },
                    { code: 'ShiftLeft', key: 'Shift' },
                    { code: 'Escape', key: 'Escape' },
                  ])
                }
                style={secondaryBtnStyle}
              >
                Task Mgr
              </button>
            </>
          )}

          <button type="button" onClick={toggleFullscreen} style={secondaryBtnStyle}>
            {isFullscreen ? 'Exit Fullscreen' : 'Fullscreen'}
          </button>

          {isControllerActive ? (
            <button type="button" onClick={onReleaseControl} style={dangerBtnStyle}>
              Release Control
            </button>
          ) : (
            <button
              type="button"
              disabled={!stream || controlState === 'pending'}
              onClick={onRequestControl}
              style={{
                ...primaryBtnStyle,
                opacity: !stream || controlState === 'pending' ? 0.5 : 1,
                cursor: !stream || controlState === 'pending' ? 'not-allowed' : 'pointer',
              }}
            >
              {controlState === 'pending' ? 'Requested...' : 'Request Control'}
            </button>
          )}
        </div>
      </div>

      {/* Video Stage */}
      <div
        ref={stageRef}
        tabIndex={0}
        onPointerMove={handlePointerMove}
        onPointerDown={handlePointerDown}
        onPointerUp={handlePointerUp}
        onWheel={handleWheel}
        onKeyDown={handleKeyDown}
        onKeyUp={handleKeyUp}
        onContextMenu={(e) => {
          if (isControllerActive) e.preventDefault();
        }}
        onBlur={releaseAllKeys}
        style={{
          position: 'relative',
          flex: 1,
          minHeight: 420,
          background: '#030712',
          borderRadius: 12,
          border: isControllerActive ? '2px solid #10b981' : '1px solid #1f2937',
          overflow: 'hidden',
          outline: 'none',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          userSelect: 'none',
        }}
      >
        {stream ? (
          <video
            ref={videoRef}
            autoPlay
            playsInline
            muted
            style={{
              width: '100%',
              height: '100%',
              objectFit: 'contain',
              pointerEvents: 'none',
            }}
          />
        ) : (
          <div style={{ textAlign: 'center', color: '#9ca3af', padding: 24 }}>
            <p style={{ margin: 0, fontSize: 16, fontWeight: 500 }}>Waiting for Windows Agent screen stream...</p>
            <p style={{ margin: '8px 0 0', fontSize: 13 }}>
              Start the Windows Agent and join this same Meet ID to begin sharing.
            </p>
          </div>
        )}

        {isFullscreen && (
          <button
            type="button"
            onPointerDown={(e) => e.stopPropagation()}
            onClick={() => void toggleFullscreen()}
            style={{
              position: 'absolute',
              top: 12,
              right: 12,
              zIndex: 20,
              padding: '6px 12px',
              borderRadius: 8,
              border: '1px solid #374151',
              background: 'rgba(17, 24, 39, 0.85)',
              color: '#f8fafc',
              fontSize: 12,
              fontWeight: 600,
              cursor: 'pointer',
            }}
          >
            Exit Fullscreen (Esc)
          </button>
        )}

        {connectionState === 'failed' && (
          <div
            style={{
              position: 'absolute',
              inset: 0,
              background: 'rgba(3, 7, 18, 0.86)',
              display: 'flex',
              flexDirection: 'column',
              alignItems: 'center',
              justifyContent: 'center',
              textAlign: 'center',
              padding: 24,
              gap: 10,
            }}
          >
            <div style={{ fontSize: 16, fontWeight: 600, color: '#fca5a5' }}>
              WebRTC P2P Connection Failed
            </div>
            <p style={{ margin: 0, maxWidth: 480, fontSize: 13, color: '#cbd5e1', lineHeight: 1.5 }}>
              Direct peer-to-peer connection was blocked by NAT/firewall between these two networks.
              Configure a TURN relay (TURN_URL / TURN_USERNAME / TURN_CREDENTIAL or METERED_DOMAIN / METERED_API_KEY)
              in your server environment variables, then reconnect.
            </p>
          </div>
        )}
      </div>
    </div>
  );
};

const primaryBtnStyle: React.CSSProperties = {
  padding: '7px 14px',
  borderRadius: 8,
  border: 'none',
  background: '#4f46e5',
  color: '#fff',
  fontWeight: 600,
  fontSize: 13,
  cursor: 'pointer',
};

const secondaryBtnStyle: React.CSSProperties = {
  padding: '6px 10px',
  borderRadius: 8,
  border: '1px solid #374151',
  background: '#1f2937',
  color: '#e5e7eb',
  fontWeight: 500,
  fontSize: 12,
  cursor: 'pointer',
};

const dangerBtnStyle: React.CSSProperties = {
  padding: '7px 14px',
  borderRadius: 8,
  border: 'none',
  background: '#dc2626',
  color: '#fff',
  fontWeight: 600,
  fontSize: 13,
  cursor: 'pointer',
};
