import React, { useCallback, useEffect, useRef, useState } from 'react';
import type { ControlState, MouseButton, RemoteInputEvent, TransportRoute } from '@anydesk/shared';
import type { FileSendResult } from '../webrtc/ControllerPeer';
import { clientPointToNormalized, computeRenderedVideoRect, normalizeWheelDeltas } from '../lib/videoCoords';
import { isMacClient, shouldPreventBrowserDefault, translateKeyForHost } from '../lib/keyTranslate';

interface RemoteControlStageProps {
  stream: MediaStream | null;
  controlState: ControlState;
  isControllerActive: boolean;
  dataChannelReady: boolean;
  fileChannelReady: boolean;
  connectionState: RTCPeerConnectionState | 'new';
  transportRoute?: TransportRoute;
  videoStats?: { fps: number; bitrateKbps: number };
  hasTurnConfigured: boolean;
  hostPlatform?: string;
  onRequestControl: () => void;
  onReleaseControl: () => void;
  displayBlackout: boolean;
  onToggleDisplayBlackout: (enabled: boolean) => void;
  onSendInput: (event: RemoteInputEvent) => void;
  onSendFile: (file: File, onProgress?: (percent: number) => void) => Promise<FileSendResult>;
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
  fileChannelReady,
  connectionState,
  transportRoute = 'unknown',
  videoStats,
  hasTurnConfigured,
  hostPlatform,
  onRequestControl,
  onReleaseControl,
  displayBlackout,
  onToggleDisplayBlackout,
  onSendInput,
  onSendFile,
}) => {
  const isMacHost = hostPlatform === 'darwin';
  const containerRef = useRef<HTMLDivElement | null>(null);
  const stageRef = useRef<HTMLDivElement | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [mapCmdCtrl, setMapCmdCtrl] = useState<boolean>(() =>
    isMacHost ? !isMacClient() : isMacClient(),
  );

  useEffect(() => {
    setMapCmdCtrl(isMacHost ? !isMacClient() : isMacClient());
  }, [isMacHost]);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [showFullscreenToolbar, setShowFullscreenToolbar] = useState(true);
  const [isDraggingFile, setIsDraggingFile] = useState(false);
  const [transferNotice, setTransferNotice] = useState<string | null>(null);
  const dragDepthRef = useRef(0);
  const isControllerActiveRef = useRef(isControllerActive);
  const onSendInputRef = useRef(onSendInput);

  useEffect(() => {
    isControllerActiveRef.current = isControllerActive;
    onSendInputRef.current = onSendInput;
  }, [isControllerActive, onSendInput]);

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

  // Native non-passive wheel listener so e.preventDefault() stops Mac trackpad page scroll/bounce
  useEffect(() => {
    const stage = stageRef.current;
    if (!stage) return;
    const onNativeWheel = (e: WheelEvent) => {
      if (!isControllerActiveRef.current) return;
      e.preventDefault();
      e.stopPropagation();
      const normalized = normalizeWheelDeltas(e.deltaX, e.deltaY, e.deltaMode);
      if (normalized.deltaX === 0 && normalized.deltaY === 0) return;
      onSendInputRef.current({
        type: 'mouse_wheel',
        deltaX: normalized.deltaX,
        deltaY: normalized.deltaY,
      });
    };
    stage.addEventListener('wheel', onNativeWheel, { passive: false });
    return () => stage.removeEventListener('wheel', onNativeWheel);
  }, []);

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
    const translated = translateKeyForHost(e.code, e.key, mapCmdCtrl, hostPlatform);

    // Sync browser clipboard text to Windows right before Ctrl+V / Cmd+V executes
    if (!e.repeat && (e.ctrlKey || e.metaKey) && e.code === 'KeyV' && navigator.clipboard?.readText) {
      void (async () => {
        try {
          const text = await navigator.clipboard.readText();
          if (text && text.length <= 100_000) {
            onSendInput({ type: 'clipboard_set', text });
          }
        } catch {
          // Browser clipboard permission denied — still send KeyV normally
        }
        onSendInput({ type: 'key_down', code: translated.code, key: translated.key });
      })();
      return;
    }

    onSendInput({ type: 'key_down', code: translated.code, key: translated.key });
  };

  const handleSyncClipboardText = async () => {
    if (!isControllerActive) return;
    let text = '';
    try {
      if (navigator.clipboard?.readText) {
        text = await navigator.clipboard.readText();
      }
    } catch {
      // Fallback to prompt if clipboard read permission is blocked
    }
    if (!text) {
      text = window.prompt('Paste text to copy onto the Windows clipboard:') ?? '';
    }
    if (text) {
      onSendInput({ type: 'clipboard_set', text });
      setTransferNotice('Clipboard text synced to Windows (press Ctrl+V / ⌘+V to paste).');
    }
    stageRef.current?.focus();
  };

  const transferFiles = async (files: File[]) => {
    if (!isControllerActive || files.length === 0) return;
    if (!fileChannelReady) {
      setTransferNotice('File transfer channel is still connecting.');
      return;
    }

    for (const file of files) {
      try {
        setTransferNotice(`Sending ${file.name} (0%)...`);
        const res = await onSendFile(file, (pct) => {
          setTransferNotice(`Sending ${file.name} (${pct}%)...`);
        });
        setTransferNotice(
          res.clipboardReady
            ? `Sent ${res.name} → copied to Windows clipboard (press Ctrl+V / ⌘+V to paste).`
            : `Sent ${res.name} → saved to ${res.savedPath}`,
        );
      } catch (err) {
        setTransferNotice(
          `Failed sending ${file.name}: ${err instanceof Error ? err.message : 'Unknown error'}`,
        );
      }
    }
  };

  const handleDragEnter = (e: React.DragEvent<HTMLDivElement>) => {
    if (!isControllerActive) return;
    if (!Array.from(e.dataTransfer.types).includes('Files')) return;
    e.preventDefault();
    dragDepthRef.current += 1;
    setIsDraggingFile(true);
  };

  const handleDragOver = (e: React.DragEvent<HTMLDivElement>) => {
    if (!isControllerActive) return;
    if (!Array.from(e.dataTransfer.types).includes('Files')) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'copy';
  };

  const handleDragLeave = (e: React.DragEvent<HTMLDivElement>) => {
    if (!isControllerActive) return;
    if (!Array.from(e.dataTransfer.types).includes('Files')) return;
    e.preventDefault();
    dragDepthRef.current = Math.max(0, dragDepthRef.current - 1);
    if (dragDepthRef.current === 0) {
      setIsDraggingFile(false);
    }
  };

  const handleDrop = (e: React.DragEvent<HTMLDivElement>) => {
    if (!isControllerActive) return;
    e.preventDefault();
    dragDepthRef.current = 0;
    setIsDraggingFile(false);
    const files = Array.from(e.dataTransfer.files);
    void transferFiles(files);
    stageRef.current?.focus();
  };

  const handleKeyUp = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (!isControllerActive) return;
    if (shouldPreventBrowserDefault(e.code, e.ctrlKey || e.metaKey)) {
      e.preventDefault();
    }
    const translated = translateKeyForHost(e.code, e.key, mapCmdCtrl, hostPlatform);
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
    const el = containerRef.current ?? stageRef.current;
    if (!el) return;
    if (!document.fullscreenElement) {
      await el.requestFullscreen();
      setShowFullscreenToolbar(true);
      stageRef.current?.focus();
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
    <div
      ref={containerRef}
      style={{
        display: 'flex',
        flexDirection: 'column',
        gap: isFullscreen ? 8 : 12,
        flex: 1,
        minHeight: 0,
        background: isFullscreen ? '#0b0f17' : 'transparent',
        padding: isFullscreen ? 10 : 0,
      }}
    >
      {/* Control Toolbar */}
      {(!isFullscreen || showFullscreenToolbar) && (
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
            WebRTC: {connectionState}
            {connectionState === 'connected' && transportRoute !== 'unknown'
              ? transportRoute === 'direct'
                ? ' (Direct P2P · 0 TURN)'
                : ' (TURN Relay · 60fps)'
              : ''}
            {videoStats && videoStats.fps > 0
              ? ` · ${videoStats.fps} fps (${(videoStats.bitrateKbps / 1000).toFixed(1)} Mbps)`
              : ''}{' '}
            · Input Channel: {dataChannelReady ? 'Ready' : 'Connecting'} · TURN:{' '}
            {hasTurnConfigured ? 'Configured' : 'Off'}
          </span>
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
          <label style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 12, color: '#cbd5e1', cursor: 'pointer' }}>
            <input
              type="checkbox"
              checked={mapCmdCtrl}
              onChange={(e) => setMapCmdCtrl(e.target.checked)}
            />
            {isMacHost ? 'Ctrl → Mac ⌘' : 'Mac ⌘ → Win Ctrl'}
          </label>

          {isControllerActive && (
            <>
              {isMacHost ? (
                <>
                  <button
                    type="button"
                    onClick={() => sendCombo([{ code: 'MetaLeft', key: 'Meta' }, { code: 'Tab', key: 'Tab' }])}
                    style={secondaryBtnStyle}
                  >
                    ⌘+Tab
                  </button>
                  <button
                    type="button"
                    onClick={() => sendCombo([{ code: 'MetaLeft', key: 'Meta' }, { code: 'Space', key: ' ' }])}
                    style={secondaryBtnStyle}
                  >
                    Spotlight
                  </button>
                </>
              ) : (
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
              <button
                type="button"
                onClick={() => void handleSyncClipboardText()}
                style={secondaryBtnStyle}
              >
                Paste Text
              </button>
              <button
                type="button"
                onClick={() => onToggleDisplayBlackout(!displayBlackout)}
                style={{
                  ...secondaryBtnStyle,
                  borderColor: displayBlackout ? '#16a34a' : undefined,
                  background: displayBlackout ? '#065f46' : secondaryBtnStyle.background,
                  color: displayBlackout ? '#a7f3d0' : undefined,
                  fontWeight: displayBlackout ? 600 : secondaryBtnStyle.fontWeight,
                }}
                title="Black out the host's physical display and lock local mouse/keyboard while keeping remote control active"
              >
                {displayBlackout ? 'Focus Mode: ON' : 'Focus Mode'}
              </button>
              <button
                type="button"
                disabled={!fileChannelReady}
                onClick={() => fileInputRef.current?.click()}
                style={{
                  ...secondaryBtnStyle,
                  opacity: fileChannelReady ? 1 : 0.5,
                  cursor: fileChannelReady ? 'pointer' : 'not-allowed',
                }}
              >
                Send File
              </button>
              <input
                ref={fileInputRef}
                type="file"
                multiple
                style={{ display: 'none' }}
                onChange={(e) => {
                  const files = Array.from(e.target.files ?? []);
                  e.target.value = '';
                  void transferFiles(files);
                }}
              />
            </>
          )}

          <button type="button" onClick={toggleFullscreen} style={secondaryBtnStyle}>
            {isFullscreen ? 'Exit Fullscreen' : 'Fullscreen'}
          </button>
          {isFullscreen && (
            <button type="button" onClick={() => setShowFullscreenToolbar(false)} style={secondaryBtnStyle}>
              Hide Bar
            </button>
          )}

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
      )}

      {transferNotice && (
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 10,
            padding: '8px 14px',
            borderRadius: 10,
            background: '#0f172a',
            border: '1px solid #334155',
            fontSize: 12,
            color: '#e2e8f0',
          }}
        >
          <span>{transferNotice}</span>
          <button
            type="button"
            onClick={() => setTransferNotice(null)}
            style={{
              background: 'transparent',
              border: 'none',
              color: '#94a3b8',
              cursor: 'pointer',
              fontSize: 12,
            }}
          >
            Dismiss
          </button>
        </div>
      )}

      {/* Video Stage */}
      <div
        ref={stageRef}
        tabIndex={0}
        onPointerMove={handlePointerMove}
        onPointerDown={handlePointerDown}
        onPointerUp={handlePointerUp}
        onKeyDown={handleKeyDown}
        onKeyUp={handleKeyUp}
        onDragEnter={handleDragEnter}
        onDragOver={handleDragOver}
        onDragLeave={handleDragLeave}
        onDrop={handleDrop}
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
          overscrollBehavior: 'none',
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

        {isFullscreen && !showFullscreenToolbar && (
          <div style={{ position: 'absolute', top: 12, right: 12, zIndex: 20, display: 'flex', gap: 6, alignItems: 'center' }}>
            {connectionState === 'connected' && (
              <span
                style={{
                  padding: '6px 10px',
                  borderRadius: 8,
                  border: '1px solid #374151',
                  background: 'rgba(17, 24, 39, 0.85)',
                  color: transportRoute === 'direct' ? '#6ee7b7' : '#fcd34d',
                  fontSize: 11,
                  fontWeight: 600,
                }}
              >
                {transportRoute === 'direct' ? 'P2P' : 'TURN'}
                {videoStats && videoStats.fps > 0 ? ` · ${videoStats.fps} fps` : ''}
              </span>
            )}
            <button
              type="button"
              onPointerDown={(e) => e.stopPropagation()}
              onClick={() => setShowFullscreenToolbar(true)}
              style={{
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
              Show Toolbar
            </button>
            <button
              type="button"
              onPointerDown={(e) => e.stopPropagation()}
              onClick={() => void toggleFullscreen()}
              style={{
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
          </div>
        )}

        {isDraggingFile && (
          <div
            style={{
              position: 'absolute',
              inset: 0,
              zIndex: 30,
              background: 'rgba(15, 23, 42, 0.85)',
              border: '2px dashed #38bdf8',
              borderRadius: 12,
              display: 'flex',
              flexDirection: 'column',
              alignItems: 'center',
              justifyContent: 'center',
              pointerEvents: 'none',
              gap: 8,
            }}
          >
            <div style={{ fontSize: 18, fontWeight: 700, color: '#f8fafc' }}>
              Drop file(s) to send &amp; paste on Windows
            </div>
            <div style={{ fontSize: 13, color: '#cbd5e1' }}>
              Saved to Downloads\AnyDesk-Received &amp; copied to Windows clipboard for Ctrl+V
            </div>
          </div>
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
              {hasTurnConfigured
                ? 'A TURN server was provided, but the relay connection could not be established. Check that its credentials are valid and that its UDP/TCP ports are reachable from both networks.'
                : 'Direct peer-to-peer connection was blocked by NAT/firewall, and no TURN relay is configured. Set TURN_URL with TURN_USERNAME and TURN_CREDENTIAL, or configure METERED_DOMAIN and METERED_API_KEY on the signaling server, then reconnect.'}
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
