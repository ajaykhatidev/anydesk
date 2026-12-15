export type MouseButton = 'left' | 'right' | 'middle';

export type RemoteInputEvent =
  | { type: 'mouse_move'; x: number; y: number }
  | { type: 'mouse_down'; button: MouseButton; x: number; y: number }
  | { type: 'mouse_up'; button: MouseButton; x: number; y: number }
  | { type: 'mouse_wheel'; deltaX: number; deltaY: number }
  | { type: 'key_down'; code: string; key: string }
  | { type: 'key_up'; code: string; key: string }
  | { type: 'release_all_keys' }
  | { type: 'clipboard_set'; text: string };

export const DATA_CHANNEL_UNRELIABLE = 'input-unreliable';
export const DATA_CHANNEL_RELIABLE = 'input-reliable';
export const DATA_CHANNEL_FILE = 'file-transfer';

export const FILE_CHUNK_SIZE_BYTES = 32 * 1024;
export const MAX_FILE_TRANSFER_BYTES = 500 * 1024 * 1024; // 500 MB

export type FileTransferClientMessage =
  | {
      kind: 'file_start';
      transferId: string;
      name: string;
      size: number;
      mimeType: string;
    }
  | { kind: 'file_end'; transferId: string }
  | { kind: 'file_abort'; transferId: string; reason?: string };

export type FileTransferAgentMessage =
  | {
      kind: 'file_saved';
      transferId: string;
      name: string;
      savedPath: string;
      clipboardReady: boolean;
    }
  | { kind: 'file_error'; transferId: string; error: string };

export function sanitizeFileName(rawName: string): string {
  const base = rawName.split(/[\\/]/).pop() ?? '';
  const cleaned = base
    .replace(/[\x00-\x1f<>:"/\\|?*]/g, '_')
    .replace(/^\.+/, '')
    .trim()
    .slice(0, 180);
  return cleaned || 'received-file';
}

export type ParticipantRole = 'agent' | 'controller';

export type ControlState = 'idle' | 'pending' | 'granted';

export interface ParticipantInfo {
  socketId: string;
  name: string;
  role: ParticipantRole;
  platform?: string;
}

export interface RoomStateSnapshot {
  meetId: string;
  pinRequired: boolean;
  agent: ParticipantInfo | null;
  controllers: ParticipantInfo[];
  controlState: ControlState;
  activeControllerId: string | null;
  pendingControllerId: string | null;
}

export interface JoinRoomPayload {
  meetId: string;
  name: string;
  role: ParticipantRole;
  pin?: string;
  platform?: string;
}

export interface JoinRoomAck {
  ok: boolean;
  error?: string;
  selfId?: string;
  room?: RoomStateSnapshot;
}

export interface RemoteControlRequestPayload {
  meetId: string;
}

export interface RemoteControlDecisionPayload {
  meetId: string;
  controllerId: string;
}

export interface RemoteControlRevokePayload {
  meetId: string;
  reason?: string;
}

export interface SessionDescriptionData {
  type: 'offer' | 'answer' | 'pranswer' | 'rollback';
  sdp?: string;
}

export interface IceCandidateData {
  candidate?: string;
  sdpMid?: string | null;
  sdpMLineIndex?: number | null;
  usernameFragment?: string | null;
}

export interface WebRTCSignalPayload {
  meetId: string;
  targetId: string;
  sdp?: SessionDescriptionData;
  candidate?: IceCandidateData;
}

export function clamp01(value: number): number {
  if (!Number.isFinite(value)) return 0;
  if (value < 0) return 0;
  if (value > 1) return 1;
  return value;
}

function isMouseButton(value: unknown): value is MouseButton {
  return value === 'left' || value === 'right' || value === 'middle';
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

export function isValidRemoteInputEvent(data: unknown): data is RemoteInputEvent {
  if (typeof data !== 'object' || data === null) return false;
  const msg = data as Record<string, unknown>;

  switch (msg.type) {
    case 'mouse_move':
      return isFiniteNumber(msg.x) && isFiniteNumber(msg.y);
    case 'mouse_down':
    case 'mouse_up':
      return isMouseButton(msg.button) && isFiniteNumber(msg.x) && isFiniteNumber(msg.y);
    case 'mouse_wheel':
      return isFiniteNumber(msg.deltaX) && isFiniteNumber(msg.deltaY);
    case 'key_down':
    case 'key_up':
      return typeof msg.code === 'string' && msg.code.length > 0 && msg.code.length <= 64 && typeof msg.key === 'string' && msg.key.length <= 64;
    case 'release_all_keys':
      return true;
    case 'clipboard_set':
      return typeof msg.text === 'string' && msg.text.length <= 100_000;
    default:
      return false;
  }
}
