import {
  DATA_CHANNEL_RELIABLE,
  DATA_CHANNEL_UNRELIABLE,
  isValidRemoteInputEvent,
  type IceCandidateData,
  type RemoteInputEvent,
  type SessionDescriptionData,
} from '@anydesk/shared';
import type { Socket } from 'socket.io-client';

export interface AgentPeerOptions {
  socket: Socket;
  meetId: string;
  controllerSocketId: string;
  stream: MediaStream;
  iceServers: RTCIceServer[];
  onInput: (senderId: string, event: RemoteInputEvent) => void;
  onConnectionStateChange?: (state: RTCPeerConnectionState) => void;
}

export class AgentPeer {
  private readonly pc: RTCPeerConnection;
  private readonly unreliableChannel: RTCDataChannel;
  private readonly reliableChannel: RTCDataChannel;
  private pendingCandidates: IceCandidateData[] = [];

  constructor(private readonly opts: AgentPeerOptions) {
    this.pc = new RTCPeerConnection({ iceServers: opts.iceServers });

    for (const track of opts.stream.getTracks()) {
      if (track.kind === 'video') {
        track.contentHint = 'detail';
      }
      this.pc.addTrack(track, opts.stream);
    }

    this.unreliableChannel = this.pc.createDataChannel(DATA_CHANNEL_UNRELIABLE, {
      ordered: false,
      maxRetransmits: 0,
    });
    this.reliableChannel = this.pc.createDataChannel(DATA_CHANNEL_RELIABLE, {
      ordered: true,
    });

    this.bindChannel(this.unreliableChannel);
    this.bindChannel(this.reliableChannel);

    this.pc.onicecandidate = (event) => {
      if (event.candidate) {
        this.opts.socket.emit('webrtc-ice', {
          meetId: this.opts.meetId,
          targetId: this.opts.controllerSocketId,
          candidate: event.candidate.toJSON(),
        });
      }
    };

    this.pc.onconnectionstatechange = () => {
      this.opts.onConnectionStateChange?.(this.pc.connectionState);
    };
  }

  private bindChannel(channel: RTCDataChannel): void {
    channel.onmessage = (event) => {
      try {
        const parsed: unknown = JSON.parse(String(event.data));
        if (isValidRemoteInputEvent(parsed)) {
          this.opts.onInput(this.opts.controllerSocketId, parsed);
        }
      } catch {
        // Ignore malformed DataChannel payload
      }
    };

    channel.onclose = () => {
      this.opts.onInput(this.opts.controllerSocketId, { type: 'release_all_keys' });
    };
  }

  async createAndSendOffer(): Promise<void> {
    const offer = await this.pc.createOffer();
    await this.pc.setLocalDescription(offer);
    this.opts.socket.emit('webrtc-offer', {
      meetId: this.opts.meetId,
      targetId: this.opts.controllerSocketId,
      sdp: offer,
    });
  }

  async handleAnswer(sdp: SessionDescriptionData): Promise<void> {
    await this.pc.setRemoteDescription(new RTCSessionDescription(sdp));
    while (this.pendingCandidates.length > 0) {
      const candidate = this.pendingCandidates.shift();
      if (candidate) {
        await this.pc.addIceCandidate(new RTCIceCandidate(candidate));
      }
    }
  }

  async addIceCandidate(candidate: IceCandidateData): Promise<void> {
    if (!this.pc.remoteDescription) {
      this.pendingCandidates.push(candidate);
      return;
    }
    await this.pc.addIceCandidate(new RTCIceCandidate(candidate));
  }

  destroy(): void {
    this.opts.onInput(this.opts.controllerSocketId, { type: 'release_all_keys' });
    this.unreliableChannel.close();
    this.reliableChannel.close();
    this.pc.close();
  }
}
