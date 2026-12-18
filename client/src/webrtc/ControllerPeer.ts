import {
  classifyIceStats,
  DATA_CHANNEL_FILE,
  DATA_CHANNEL_RELIABLE,
  DATA_CHANNEL_UNRELIABLE,
  FILE_CHUNK_SIZE_BYTES,
  MAX_FILE_TRANSFER_BYTES,
  type FileTransferAgentMessage,
  type FileTransferClientMessage,
  type RemoteInputEvent,
  type SessionDescriptionData,
  type IceCandidateData,
  type TransportRoute,
} from '@anydesk/shared';
import type { Socket } from 'socket.io-client';

export interface FileSendResult {
  name: string;
  savedPath: string;
  clipboardReady: boolean;
}

export interface ControllerPeerCallbacks {
  onStream: (stream: MediaStream) => void;
  onConnectionStateChange: (state: RTCPeerConnectionState) => void;
  onDataChannelStateChange: (ready: boolean) => void;
  onFileChannelStateChange?: (ready: boolean) => void;
  onTransportRouteChange?: (route: TransportRoute) => void;
  onVideoStats?: (stats: { fps: number; bitrateKbps: number }) => void;
}

const MOUSE_MOVE_INTERVAL_MS = 8; // ~125Hz low-latency cursor batching
const WHEEL_BATCH_INTERVAL_MS = 16; // ~60Hz aligned trackpad scroll batching
const RELAY_ICE_DELAY_MS = 1500;
const MAX_UNRELIABLE_BUFFER_BYTES = 16 * 1024;
const FILE_HIGH_WATER_BYTES = 512 * 1024;
const FILE_LOW_WATER_BYTES = 128 * 1024;

function isRelayIceCandidate(candidateStr?: string | null, type?: string | null): boolean {
  return type === 'relay' || Boolean(candidateStr && candidateStr.includes(' typ relay'));
}

export class ControllerPeer {
  private readonly pc: RTCPeerConnection;
  private unreliableChannel: RTCDataChannel | null = null;
  private reliableChannel: RTCDataChannel | null = null;
  private fileChannel: RTCDataChannel | null = null;
  private readonly fileAckWaiters = new Map<
    string,
    { resolve: (res: FileSendResult) => void; reject: (err: Error) => void }
  >();
  private pendingCandidates: IceCandidateData[] = [];
  private readonly pendingTimers = new Set<number>();
  private statsInterval: number | null = null;
  private lastBytesReceived = 0;
  private lastStatsTimestamp = 0;
  private destroyed = false;
  private lastReportedRoute: TransportRoute = 'unknown';
  private lastMoveSentAt = 0;
  private queuedMove: { x: number; y: number } | null = null;
  private moveTimer: number | null = null;
  private lastWheelSentAt = 0;
  private queuedWheel: { deltaX: number; deltaY: number } | null = null;
  private wheelTimer: number | null = null;

  constructor(
    private readonly socket: Socket,
    private readonly meetId: string,
    private readonly agentSocketId: string,
    iceServers: RTCIceServer[],
    private readonly callbacks: ControllerPeerCallbacks,
  ) {
    this.pc = new RTCPeerConnection({ iceServers });

    this.pc.ontrack = (event) => {
      const [stream] = event.streams;
      if (stream) {
        this.callbacks.onStream(stream);
      } else {
        const fallback = new MediaStream([event.track]);
        this.callbacks.onStream(fallback);
      }
    };

    this.pc.onicecandidate = (event) => {
      if (!event.candidate) return;
      const json = event.candidate.toJSON();
      const emitCandidate = () => {
        this.socket.emit('webrtc-ice', {
          meetId: this.meetId,
          targetId: this.agentSocketId,
          candidate: json,
        });
      };

      // Give host/srflx direct P2P candidates a head start before advertising TURN relay
      if (isRelayIceCandidate(event.candidate.candidate, event.candidate.type)) {
        this.scheduleDeferred(RELAY_ICE_DELAY_MS, () => {
          if (this.lastReportedRoute !== 'direct') {
            emitCandidate();
          }
        });
      } else {
        emitCandidate();
      }
    };

    this.pc.onconnectionstatechange = () => {
      const state = this.pc.connectionState;
      this.callbacks.onConnectionStateChange(state);
      if (state === 'connected') {
        this.refreshTransportRoute();
        this.scheduleDeferred(1500, () => this.refreshTransportRoute());
        this.scheduleDeferred(4000, () => this.refreshTransportRoute());
        if (this.statsInterval === null) {
          this.statsInterval = window.setInterval(() => this.refreshTransportRoute(), 2000);
        }
      } else if (state === 'disconnected' || state === 'failed' || state === 'closed') {
        if (this.statsInterval !== null) {
          window.clearInterval(this.statsInterval);
          this.statsInterval = null;
        }
        this.lastReportedRoute = 'unknown';
        this.callbacks.onTransportRouteChange?.('unknown');
      }
    };

    this.pc.ondatachannel = (event) => {
      const channel = event.channel;
      if (channel.label === DATA_CHANNEL_UNRELIABLE) {
        this.unreliableChannel = channel;
        this.bindChannelState(channel);
      } else if (channel.label === DATA_CHANNEL_RELIABLE) {
        this.reliableChannel = channel;
        this.bindChannelState(channel);
      } else if (channel.label === DATA_CHANNEL_FILE) {
        this.fileChannel = channel;
        this.bindFileChannel(channel);
      }
    };
  }

  private bindFileChannel(channel: RTCDataChannel): void {
    channel.binaryType = 'arraybuffer';
    channel.bufferedAmountLowThreshold = FILE_LOW_WATER_BYTES;

    const notify = () => {
      this.callbacks.onFileChannelStateChange?.(channel.readyState === 'open');
    };
    channel.onopen = notify;
    channel.onclose = () => {
      notify();
      for (const [, waiter] of this.fileAckWaiters) {
        waiter.reject(new Error('File channel closed.'));
      }
      this.fileAckWaiters.clear();
    };
    channel.onmessage = (event) => {
      if (typeof event.data !== 'string') return;
      try {
        const msg = JSON.parse(event.data) as FileTransferAgentMessage;
        const waiter = this.fileAckWaiters.get(msg.transferId);
        if (!waiter) return;
        this.fileAckWaiters.delete(msg.transferId);
        if (msg.kind === 'file_saved') {
          waiter.resolve({
            name: msg.name,
            savedPath: msg.savedPath,
            clipboardReady: msg.clipboardReady,
          });
        } else if (msg.kind === 'file_error') {
          waiter.reject(new Error(msg.error));
        }
      } catch {
        // ignore malformed message
      }
    };
    notify();
  }

  private bindChannelState(channel: RTCDataChannel): void {
    const updateReady = () => {
      const ready =
        this.unreliableChannel?.readyState === 'open' ||
        this.reliableChannel?.readyState === 'open';
      this.callbacks.onDataChannelStateChange(Boolean(ready));
    };
    channel.onopen = updateReady;
    channel.onclose = updateReady;
    updateReady();
  }

  private scheduleDeferred(delayMs: number, fn: () => void): void {
    const timer = window.setTimeout(() => {
      this.pendingTimers.delete(timer);
      if (!this.destroyed) {
        fn();
      }
    }, delayMs);
    this.pendingTimers.add(timer);
  }

  private refreshTransportRoute(): void {
    if (this.destroyed || this.pc.connectionState !== 'connected') return;
    void this.pc
      .getStats()
      .then((stats) => {
        if (this.destroyed) return;
        const route = classifyIceStats(stats.values());
        this.lastReportedRoute = route;
        this.callbacks.onTransportRouteChange?.(route);

        for (const report of stats.values()) {
          if (report.type === 'inbound-rtp' && (report as { kind?: string }).kind === 'video') {
            const inbound = report as {
              framesPerSecond?: number;
              bytesReceived?: number;
              timestamp?: number;
            };
            const fps = Math.round(inbound.framesPerSecond ?? 0);
            let bitrateKbps = 0;
            if (typeof inbound.bytesReceived === 'number' && typeof inbound.timestamp === 'number') {
              if (this.lastStatsTimestamp > 0 && inbound.timestamp > this.lastStatsTimestamp) {
                const deltaBytes = inbound.bytesReceived - this.lastBytesReceived;
                const deltaSec = (inbound.timestamp - this.lastStatsTimestamp) / 1000;
                if (deltaBytes >= 0 && deltaSec > 0) {
                  bitrateKbps = Math.round((deltaBytes * 8) / 1000 / deltaSec);
                }
              }
              this.lastBytesReceived = inbound.bytesReceived;
              this.lastStatsTimestamp = inbound.timestamp;
            }
            this.callbacks.onVideoStats?.({ fps, bitrateKbps });
            break;
          }
        }
      })
      .catch(() => undefined);
  }

  private async enqueueIceCandidate(candidate: IceCandidateData): Promise<void> {
    if (isRelayIceCandidate(candidate.candidate)) {
      this.scheduleDeferred(RELAY_ICE_DELAY_MS, () => {
        if (this.lastReportedRoute === 'direct') return;
        void this.pc.addIceCandidate(new RTCIceCandidate(candidate)).catch(() => undefined);
      });
      return;
    }
    await this.pc.addIceCandidate(new RTCIceCandidate(candidate));
  }

  async handleOffer(sdp: SessionDescriptionData): Promise<void> {
    await this.pc.setRemoteDescription(new RTCSessionDescription(sdp));
    while (this.pendingCandidates.length > 0) {
      const candidate = this.pendingCandidates.shift();
      if (candidate) {
        await this.enqueueIceCandidate(candidate);
      }
    }
    const answer = await this.pc.createAnswer();
    this.socket.emit('webrtc-answer', {
      meetId: this.meetId,
      targetId: this.agentSocketId,
      sdp: answer,
    });
    await this.pc.setLocalDescription(answer);
  }

  async addIceCandidate(candidate: IceCandidateData): Promise<void> {
    if (!this.pc.remoteDescription) {
      this.pendingCandidates.push(candidate);
      return;
    }
    await this.enqueueIceCandidate(candidate);
  }

  sendInput(event: RemoteInputEvent): void {
    if (event.type === 'mouse_move') {
      this.sendThrottledMove(event.x, event.y);
      return;
    }
    if (event.type === 'mouse_wheel') {
      this.sendBatchedWheel(event.deltaX, event.deltaY);
      return;
    }

    const channel = this.reliableChannel ?? this.unreliableChannel;
    if (!channel || channel.readyState !== 'open') return;
    channel.send(JSON.stringify(event));
  }

  private sendBatchedWheel(deltaX: number, deltaY: number): void {
    const now = performance.now();
    const elapsed = now - this.lastWheelSentAt;

    if (elapsed >= WHEEL_BATCH_INTERVAL_MS && !this.queuedWheel) {
      this.flushWheel(deltaX, deltaY, now);
      return;
    }

    if (this.queuedWheel) {
      this.queuedWheel.deltaX += deltaX;
      this.queuedWheel.deltaY += deltaY;
    } else {
      this.queuedWheel = { deltaX, deltaY };
    }

    if (this.wheelTimer === null) {
      this.wheelTimer = window.setTimeout(() => {
        this.wheelTimer = null;
        if (this.queuedWheel) {
          const next = this.queuedWheel;
          this.queuedWheel = null;
          this.flushWheel(next.deltaX, next.deltaY, performance.now());
        }
      }, Math.max(0, WHEEL_BATCH_INTERVAL_MS - elapsed));
    }
  }

  private flushWheel(deltaX: number, deltaY: number, now: number): void {
    const channel =
      this.reliableChannel?.readyState === 'open' ? this.reliableChannel : this.unreliableChannel;
    if (!channel || channel.readyState !== 'open') return;
    if (deltaX === 0 && deltaY === 0) return;
    this.lastWheelSentAt = now;
    channel.send(JSON.stringify({ type: 'mouse_wheel', deltaX, deltaY } satisfies RemoteInputEvent));
  }

  private sendThrottledMove(x: number, y: number): void {
    const now = performance.now();
    const elapsed = now - this.lastMoveSentAt;

    if (elapsed >= MOUSE_MOVE_INTERVAL_MS) {
      this.flushMove(x, y, now);
      return;
    }

    this.queuedMove = { x, y };
    if (this.moveTimer === null) {
      this.moveTimer = window.setTimeout(() => {
        this.moveTimer = null;
        if (this.queuedMove) {
          const next = this.queuedMove;
          this.queuedMove = null;
          this.flushMove(next.x, next.y, performance.now());
        }
      }, MOUSE_MOVE_INTERVAL_MS - elapsed);
    }
  }

  private flushMove(x: number, y: number, now: number): void {
    const channel = this.unreliableChannel ?? this.reliableChannel;
    if (!channel || channel.readyState !== 'open') return;
    if (channel.bufferedAmount > MAX_UNRELIABLE_BUFFER_BYTES) return;
    this.lastMoveSentAt = now;
    channel.send(JSON.stringify({ type: 'mouse_move', x, y } satisfies RemoteInputEvent));
  }

  async sendFile(file: File, onProgress?: (percent: number) => void): Promise<FileSendResult> {
    const channel = this.fileChannel;
    if (!channel || channel.readyState !== 'open') {
      throw new Error('File transfer channel is not connected yet.');
    }
    if (file.size > MAX_FILE_TRANSFER_BYTES) {
      throw new Error(`File "${file.name}" exceeds 500 MB limit.`);
    }

    const transferId = `${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
    const ackPromise = new Promise<FileSendResult>((resolve, reject) => {
      const timer = window.setTimeout(() => {
        if (this.fileAckWaiters.delete(transferId)) {
          reject(new Error('Timed out waiting for Windows host to save file.'));
        }
      }, 30_000);
      this.fileAckWaiters.set(transferId, {
        resolve: (res) => {
          window.clearTimeout(timer);
          resolve(res);
        },
        reject: (err) => {
          window.clearTimeout(timer);
          reject(err);
        },
      });
    });

    const startMsg: FileTransferClientMessage = {
      kind: 'file_start',
      transferId,
      name: file.name,
      size: file.size,
      mimeType: file.type || 'application/octet-stream',
    };
    channel.send(JSON.stringify(startMsg));

    try {
      let offset = 0;
      while (offset < file.size) {
        if (channel.readyState !== 'open') {
          throw new Error('File channel closed mid-transfer.');
        }
        if (channel.bufferedAmount > FILE_HIGH_WATER_BYTES) {
          await new Promise<void>((resolve) => {
            const onLow = () => {
              channel.removeEventListener('bufferedamountlow', onLow);
              resolve();
            };
            channel.addEventListener('bufferedamountlow', onLow);
          });
        }
        const slice = file.slice(offset, offset + FILE_CHUNK_SIZE_BYTES);
        const buf = await slice.arrayBuffer();
        channel.send(buf);
        offset += buf.byteLength;
        onProgress?.(Math.min(100, Math.round((offset / Math.max(1, file.size)) * 100)));
      }

      if (file.size === 0) {
        onProgress?.(100);
      }

      const endMsg: FileTransferClientMessage = { kind: 'file_end', transferId };
      channel.send(JSON.stringify(endMsg));
      return await ackPromise;
    } catch (err) {
      if (channel.readyState === 'open') {
        const abortMsg: FileTransferClientMessage = {
          kind: 'file_abort',
          transferId,
          reason: err instanceof Error ? err.message : 'aborted',
        };
        channel.send(JSON.stringify(abortMsg));
      }
      this.fileAckWaiters.delete(transferId);
      throw err;
    }
  }

  destroy(): void {
    this.destroyed = true;
    if (this.statsInterval !== null) {
      window.clearInterval(this.statsInterval);
      this.statsInterval = null;
    }
    for (const timer of this.pendingTimers) {
      window.clearTimeout(timer);
    }
    this.pendingTimers.clear();
    if (this.moveTimer !== null) {
      window.clearTimeout(this.moveTimer);
      this.moveTimer = null;
    }
    if (this.wheelTimer !== null) {
      window.clearTimeout(this.wheelTimer);
      this.wheelTimer = null;
    }
    for (const [, waiter] of this.fileAckWaiters) {
      waiter.reject(new Error('Peer connection closed.'));
    }
    this.fileAckWaiters.clear();
    this.unreliableChannel?.close();
    this.reliableChannel?.close();
    this.fileChannel?.close();
    this.pc.close();
  }
}
