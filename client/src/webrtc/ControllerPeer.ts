import {
  DATA_CHANNEL_RELIABLE,
  DATA_CHANNEL_UNRELIABLE,
  type RemoteInputEvent,
  type SessionDescriptionData,
  type IceCandidateData,
} from '@anydesk/shared';
import type { Socket } from 'socket.io-client';

export interface ControllerPeerCallbacks {
  onStream: (stream: MediaStream) => void;
  onConnectionStateChange: (state: RTCPeerConnectionState) => void;
  onDataChannelStateChange: (ready: boolean) => void;
}

const MOUSE_MOVE_INTERVAL_MS = 16; // ~60Hz
const MAX_UNRELIABLE_BUFFER_BYTES = 16 * 1024;

export class ControllerPeer {
  private readonly pc: RTCPeerConnection;
  private unreliableChannel: RTCDataChannel | null = null;
  private reliableChannel: RTCDataChannel | null = null;
  private pendingCandidates: IceCandidateData[] = [];
  private lastMoveSentAt = 0;
  private queuedMove: { x: number; y: number } | null = null;
  private moveTimer: number | null = null;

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
      if (event.candidate) {
        this.socket.emit('webrtc-ice', {
          meetId: this.meetId,
          targetId: this.agentSocketId,
          candidate: event.candidate.toJSON(),
        });
      }
    };

    this.pc.onconnectionstatechange = () => {
      this.callbacks.onConnectionStateChange(this.pc.connectionState);
    };

    this.pc.ondatachannel = (event) => {
      const channel = event.channel;
      if (channel.label === DATA_CHANNEL_UNRELIABLE) {
        this.unreliableChannel = channel;
        this.bindChannelState(channel);
      } else if (channel.label === DATA_CHANNEL_RELIABLE) {
        this.reliableChannel = channel;
        this.bindChannelState(channel);
      }
    };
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

  async handleOffer(sdp: SessionDescriptionData): Promise<void> {
    await this.pc.setRemoteDescription(new RTCSessionDescription(sdp));
    while (this.pendingCandidates.length > 0) {
      const candidate = this.pendingCandidates.shift();
      if (candidate) {
        await this.pc.addIceCandidate(new RTCIceCandidate(candidate));
      }
    }
    const answer = await this.pc.createAnswer();
    await this.pc.setLocalDescription(answer);
    this.socket.emit('webrtc-answer', {
      meetId: this.meetId,
      targetId: this.agentSocketId,
      sdp: answer,
    });
  }

  async addIceCandidate(candidate: IceCandidateData): Promise<void> {
    if (!this.pc.remoteDescription) {
      this.pendingCandidates.push(candidate);
      return;
    }
    await this.pc.addIceCandidate(new RTCIceCandidate(candidate));
  }

  sendInput(event: RemoteInputEvent): void {
    if (event.type === 'mouse_move') {
      this.sendThrottledMove(event.x, event.y);
      return;
    }

    const channel = this.reliableChannel ?? this.unreliableChannel;
    if (!channel || channel.readyState !== 'open') return;
    channel.send(JSON.stringify(event));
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

  destroy(): void {
    if (this.moveTimer !== null) {
      window.clearTimeout(this.moveTimer);
      this.moveTimer = null;
    }
    this.unreliableChannel?.close();
    this.reliableChannel?.close();
    this.pc.close();
  }
}
