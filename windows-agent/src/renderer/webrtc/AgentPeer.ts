import {
  classifyIceStats,
  DATA_CHANNEL_FILE,
  DATA_CHANNEL_RELIABLE,
  DATA_CHANNEL_UNRELIABLE,
  isValidRemoteInputEvent,
  type FileTransferAgentMessage,
  type FileTransferClientMessage,
  type IceCandidateData,
  type RemoteInputEvent,
  type SessionDescriptionData,
  type TransportRoute,
} from '@anydesk/shared';
import type { Socket } from 'socket.io-client';

export interface FileChannelHandlers {
  onStart: (senderId: string, msg: Extract<FileTransferClientMessage, { kind: 'file_start' }>) => Promise<void>;
  onChunk: (senderId: string, transferId: string, chunk: Uint8Array) => Promise<void>;
  onEnd: (senderId: string, transferId: string) => Promise<{ name: string; savedPath: string; clipboardReady: boolean }>;
  onAbort: (transferId: string) => Promise<void>;
  onStatus?: (message: string) => void;
}

export interface AgentPeerOptions {
  socket: Socket;
  meetId: string;
  controllerSocketId: string;
  stream: MediaStream;
  iceServers: RTCIceServer[];
  onInput: (senderId: string, event: RemoteInputEvent) => void;
  fileHandlers?: FileChannelHandlers;
  onConnectionStateChange?: (state: RTCPeerConnectionState) => void;
}

export class AgentPeer {
  private readonly pc: RTCPeerConnection;
  private readonly unreliableChannel: RTCDataChannel;
  private readonly reliableChannel: RTCDataChannel;
  private readonly fileChannel: RTCDataChannel;
  private pendingCandidates: IceCandidateData[] = [];
  private activeFileTransferId: string | null = null;
  private fileQueue: Promise<void> = Promise.resolve();
  private videoSender: RTCRtpSender | null = null;
  private activeRoute: TransportRoute = 'unknown';
  private readonly pendingTimers = new Set<number>();
  private destroyed = false;

  constructor(private readonly opts: AgentPeerOptions) {
    this.pc = new RTCPeerConnection({ iceServers: opts.iceServers });

    for (const track of opts.stream.getTracks()) {
      if (track.kind === 'video') {
        track.contentHint = 'motion';
      }
      const sender = this.pc.addTrack(track, opts.stream);
      if (track.kind === 'video') {
        this.videoSender = sender;
      }
    }

    this.preferHardwareVideoCodec();

    this.unreliableChannel = this.pc.createDataChannel(DATA_CHANNEL_UNRELIABLE, {
      ordered: false,
      maxRetransmits: 0,
    });
    this.reliableChannel = this.pc.createDataChannel(DATA_CHANNEL_RELIABLE, {
      ordered: true,
    });
    this.fileChannel = this.pc.createDataChannel(DATA_CHANNEL_FILE, {
      ordered: true,
    });
    this.fileChannel.binaryType = 'arraybuffer';

    this.bindChannel(this.unreliableChannel);
    this.bindChannel(this.reliableChannel);
    this.bindFileChannel(this.fileChannel);

    this.pc.onicecandidate = (event) => {
      if (!event.candidate) return;
      const json = event.candidate.toJSON();
      const emitCandidate = () => {
        if (this.destroyed) return;
        this.opts.socket.emit('webrtc-ice', {
          meetId: this.opts.meetId,
          targetId: this.opts.controllerSocketId,
          candidate: json,
        });
      };

      // Give local Wi-Fi / direct P2P candidates 450ms head start before sending TURN relay candidates
      const isRelay = event.candidate.type === 'relay' || Boolean(event.candidate.candidate?.includes(' typ relay'));
      if (isRelay) {
        const timer = window.setTimeout(() => {
          this.pendingTimers.delete(timer);
          if (!this.destroyed && this.activeRoute !== 'direct') {
            emitCandidate();
          }
        }, 450);
        this.pendingTimers.add(timer);
      } else {
        emitCandidate();
      }
    };

    this.pc.onconnectionstatechange = () => {
      if (this.pc.connectionState === 'connected') {
        void this.adaptBitrateForRoute();
      }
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

  private sendFileAck(msg: FileTransferAgentMessage): void {
    if (this.fileChannel.readyState === 'open') {
      this.fileChannel.send(JSON.stringify(msg));
    }
  }

  private bindFileChannel(channel: RTCDataChannel): void {
    channel.onmessage = (event) => {
      const handlers = this.opts.fileHandlers;
      if (!handlers) return;

      this.fileQueue = this.fileQueue.then(async () => {
        if (typeof event.data === 'string') {
          let parsed: FileTransferClientMessage;
          try {
            parsed = JSON.parse(event.data) as FileTransferClientMessage;
          } catch {
            return;
          }

          if (parsed.kind === 'file_start') {
            try {
              this.activeFileTransferId = parsed.transferId;
              await handlers.onStart(this.opts.controllerSocketId, parsed);
              handlers.onStatus?.(`Receiving file: ${parsed.name}...`);
            } catch (err) {
              this.activeFileTransferId = null;
              this.sendFileAck({
                kind: 'file_error',
                transferId: parsed.transferId,
                error: err instanceof Error ? err.message : 'Failed to start file transfer.',
              });
            }
          } else if (parsed.kind === 'file_end') {
            try {
              const saved = await handlers.onEnd(this.opts.controllerSocketId, parsed.transferId);
              if (this.activeFileTransferId === parsed.transferId) {
                this.activeFileTransferId = null;
              }
              this.sendFileAck({
                kind: 'file_saved',
                transferId: parsed.transferId,
                name: saved.name,
                savedPath: saved.savedPath,
                clipboardReady: saved.clipboardReady,
              });
              handlers.onStatus?.(
                `Saved ${saved.name} (${saved.clipboardReady ? 'copied to clipboard for Ctrl+V' : saved.savedPath})`,
              );
            } catch (err) {
              this.activeFileTransferId = null;
              this.sendFileAck({
                kind: 'file_error',
                transferId: parsed.transferId,
                error: err instanceof Error ? err.message : 'Failed to finalize file.',
              });
            }
          } else if (parsed.kind === 'file_abort') {
            if (this.activeFileTransferId === parsed.transferId) {
              this.activeFileTransferId = null;
            }
            await handlers.onAbort(parsed.transferId);
          }
          return;
        }

        if (event.data instanceof ArrayBuffer && this.activeFileTransferId) {
          const transferId = this.activeFileTransferId;
          try {
            await handlers.onChunk(this.opts.controllerSocketId, transferId, new Uint8Array(event.data));
          } catch (err) {
            this.activeFileTransferId = null;
            await handlers.onAbort(transferId);
            this.sendFileAck({
              kind: 'file_error',
              transferId,
              error: err instanceof Error ? err.message : 'Chunk write failed.',
            });
          }
        }
      });
    };

    channel.onclose = () => {
      if (this.activeFileTransferId) {
        const id = this.activeFileTransferId;
        this.activeFileTransferId = null;
        void this.opts.fileHandlers?.onAbort(id);
      }
    };
  }

  private preferHardwareVideoCodec(): void {
    try {
      const capabilities = RTCRtpSender.getCapabilities?.('video');
      if (!capabilities?.codecs?.length) return;
      const h264Codecs = capabilities.codecs.filter((c) => c.mimeType.toLowerCase() === 'video/h264');
      if (h264Codecs.length === 0) return;
      const otherCodecs = capabilities.codecs.filter((c) => c.mimeType.toLowerCase() !== 'video/h264');
      const transceiver = this.pc.getTransceivers().find((t) => t.sender === this.videoSender);
      transceiver?.setCodecPreferences?.([...h264Codecs, ...otherCodecs]);
    } catch {
      // Ignore if Chromium version does not support setCodecPreferences
    }
  }

  private async adaptBitrateForRoute(): Promise<void> {
    try {
      const stats = await this.pc.getStats();
      this.activeRoute = classifyIceStats(stats.values());
    } catch {
      this.activeRoute = 'unknown';
    }
    await this.tuneVideoSender();
  }

  private async tuneVideoSender(): Promise<void> {
    if (!this.videoSender) return;
    const isRelay = this.activeRoute === 'relay';
    try {
      const params = this.videoSender.getParameters();
      params.degradationPreference = 'maintain-framerate';
      if (Array.isArray(params.encodings) && params.encodings.length > 0) {
        params.encodings[0] = {
          ...params.encodings[0],
          maxFramerate: 60,
          maxBitrate: isRelay ? 5_000_000 : 8_000_000,
        };
      }
      await this.videoSender.setParameters(params);
    } catch {
      // Ignore if Chromium version rejects optional encoding parameters
    }
  }

  async createAndSendOffer(): Promise<void> {
    const offer = await this.pc.createOffer();
    this.opts.socket.emit('webrtc-offer', {
      meetId: this.opts.meetId,
      targetId: this.opts.controllerSocketId,
      sdp: offer,
    });
    await this.pc.setLocalDescription(offer);
    await this.tuneVideoSender();
  }

  async replaceVideoTrack(track: MediaStreamTrack): Promise<void> {
    track.contentHint = 'motion';
    if (this.videoSender) {
      await this.videoSender.replaceTrack(track);
      await this.tuneVideoSender();
    }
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
    const isRelay = Boolean(candidate.candidate?.includes(' typ relay'));
    if (isRelay) {
      const timer = window.setTimeout(() => {
        this.pendingTimers.delete(timer);
        if (this.destroyed || this.activeRoute === 'direct') return;
        if (!this.pc.remoteDescription) {
          this.pendingCandidates.push(candidate);
          return;
        }
        void this.pc.addIceCandidate(new RTCIceCandidate(candidate)).catch(() => undefined);
      }, 450);
      this.pendingTimers.add(timer);
      return;
    }
    if (!this.pc.remoteDescription) {
      this.pendingCandidates.push(candidate);
      return;
    }
    await this.pc.addIceCandidate(new RTCIceCandidate(candidate));
  }

  destroy(): void {
    this.destroyed = true;
    for (const timer of this.pendingTimers) {
      window.clearTimeout(timer);
    }
    this.pendingTimers.clear();
    this.opts.onInput(this.opts.controllerSocketId, { type: 'release_all_keys' });
    this.unreliableChannel.close();
    this.reliableChannel.close();
    this.fileChannel.close();
    this.pc.close();
  }
}
