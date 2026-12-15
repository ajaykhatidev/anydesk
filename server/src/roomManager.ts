import type {
  ControlState,
  ParticipantInfo,
  ParticipantRole,
  RoomStateSnapshot,
} from '@anydesk/shared';

interface RoomRecord {
  meetId: string;
  pin?: string;
  agent: ParticipantInfo | null;
  controllers: Map<string, ParticipantInfo>;
  controlState: ControlState;
  activeControllerId: string | null;
  pendingControllerId: string | null;
}

export interface JoinResult {
  ok: boolean;
  error?: string;
  room?: RoomStateSnapshot;
  replacedAgentId?: string;
}

export interface LeaveResult {
  meetId: string;
  removed: ParticipantInfo;
  controlRevokedControllerId: string | null;
  roomEmpty: boolean;
  room: RoomStateSnapshot | null;
}

export function normalizeMeetId(meetId: string): string {
  return meetId.trim().toUpperCase().replace(/[^A-Z0-9-]/g, '');
}

export class RoomManager {
  private readonly rooms = new Map<string, RoomRecord>();
  private readonly socketToMeetId = new Map<string, string>();

  joinRoom(params: {
    socketId: string;
    meetId: string;
    name: string;
    role: ParticipantRole;
    pin?: string;
    platform?: string;
  }): JoinResult {
    const meetId = normalizeMeetId(params.meetId);
    if (meetId.length < 3 || meetId.length > 32) {
      return { ok: false, error: 'Meet ID must be 3-32 alphanumeric characters.' };
    }

    const cleanName = params.name.trim().slice(0, 40) || (params.role === 'agent' ? 'Host Desktop' : 'Controller');
    const cleanPin = params.pin?.trim() || undefined;
    const cleanPlatform = params.platform?.trim().slice(0, 16) || undefined;

    // Ensure socket leaves any previous room first
    if (this.socketToMeetId.has(params.socketId)) {
      this.leaveRoom(params.socketId);
    }

    let room = this.rooms.get(meetId);
    if (!room) {
      if (params.role === 'controller') {
        // Allow controller to wait in room or join before agent arrives; no PIN enforced until agent sets one.
      }
      room = {
        meetId,
        pin: params.role === 'agent' ? cleanPin : undefined,
        agent: null,
        controllers: new Map(),
        controlState: 'idle',
        activeControllerId: null,
        pendingControllerId: null,
      };
      this.rooms.set(meetId, room);
    }

    if (params.role === 'controller') {
      if (room.pin && room.pin !== cleanPin) {
        return { ok: false, error: 'Invalid room PIN.' };
      }
      const participant: ParticipantInfo = {
        socketId: params.socketId,
        name: cleanName,
        role: 'controller',
        platform: cleanPlatform,
      };
      room.controllers.set(params.socketId, participant);
      this.socketToMeetId.set(params.socketId, meetId);
      return { ok: true, room: this.toSnapshot(room) };
    }

    // Agent joining
    let replacedAgentId: string | undefined;
    if (room.agent && room.agent.socketId !== params.socketId) {
      replacedAgentId = room.agent.socketId;
      this.socketToMeetId.delete(replacedAgentId);
      // Reset control state when a new agent takes over
      room.controlState = 'idle';
      room.activeControllerId = null;
      room.pendingControllerId = null;
    }

    room.pin = cleanPin;
    room.agent = {
      socketId: params.socketId,
      name: cleanName,
      role: 'agent',
      platform: cleanPlatform,
    };
    this.socketToMeetId.set(params.socketId, meetId);

    return { ok: true, room: this.toSnapshot(room), replacedAgentId };
  }

  leaveRoom(socketId: string): LeaveResult | null {
    const meetId = this.socketToMeetId.get(socketId);
    if (!meetId) return null;
    this.socketToMeetId.delete(socketId);

    const room = this.rooms.get(meetId);
    if (!room) return null;

    let removed: ParticipantInfo | undefined;
    let controlRevokedControllerId: string | null = null;

    if (room.agent?.socketId === socketId) {
      removed = room.agent;
      room.agent = null;
      if (room.activeControllerId) {
        controlRevokedControllerId = room.activeControllerId;
      }
      room.controlState = 'idle';
      room.activeControllerId = null;
      room.pendingControllerId = null;
    } else {
      removed = room.controllers.get(socketId);
      room.controllers.delete(socketId);
      if (room.activeControllerId === socketId) {
        controlRevokedControllerId = socketId;
        room.controlState = 'idle';
        room.activeControllerId = null;
      }
      if (room.pendingControllerId === socketId) {
        room.pendingControllerId = null;
        if (room.controlState === 'pending') {
          room.controlState = 'idle';
        }
      }
    }

    if (!removed) return null;

    const roomEmpty = !room.agent && room.controllers.size === 0;
    if (roomEmpty) {
      this.rooms.delete(meetId);
      return {
        meetId,
        removed,
        controlRevokedControllerId,
        roomEmpty: true,
        room: null,
      };
    }

    return {
      meetId,
      removed,
      controlRevokedControllerId,
      roomEmpty: false,
      room: this.toSnapshot(room),
    };
  }

  requestControl(controllerSocketId: string, meetIdInput: string): {
    ok: boolean;
    error?: string;
    agentSocketId?: string;
    controller?: ParticipantInfo;
    room?: RoomStateSnapshot;
  } {
    const room = this.getValidatedRoomForSocket(controllerSocketId, meetIdInput);
    if (!room) return { ok: false, error: 'Not in this room.' };

    const controller = room.controllers.get(controllerSocketId);
    if (!controller) return { ok: false, error: 'Only controllers can request control.' };
    if (!room.agent) return { ok: false, error: 'No Windows agent is currently in this room.' };

    if (room.activeControllerId && room.activeControllerId !== controllerSocketId) {
      return { ok: false, error: 'Another controller currently holds remote control.' };
    }
    if (room.activeControllerId === controllerSocketId) {
      return { ok: false, error: 'You already have remote control.' };
    }
    if (room.pendingControllerId && room.pendingControllerId !== controllerSocketId) {
      return { ok: false, error: 'Another control request is already pending.' };
    }

    room.controlState = 'pending';
    room.pendingControllerId = controllerSocketId;

    return {
      ok: true,
      agentSocketId: room.agent.socketId,
      controller,
      room: this.toSnapshot(room),
    };
  }

  grantControl(agentSocketId: string, meetIdInput: string, controllerId: string): {
    ok: boolean;
    error?: string;
    room?: RoomStateSnapshot;
  } {
    const room = this.getValidatedRoomForSocket(agentSocketId, meetIdInput);
    if (!room || room.agent?.socketId !== agentSocketId) {
      return { ok: false, error: 'Only the host agent can grant control.' };
    }
    if (!room.controllers.has(controllerId)) {
      return { ok: false, error: 'Controller is no longer in the room.' };
    }
    if (room.pendingControllerId !== controllerId) {
      return { ok: false, error: 'No matching pending control request.' };
    }

    room.controlState = 'granted';
    room.activeControllerId = controllerId;
    room.pendingControllerId = null;

    return { ok: true, room: this.toSnapshot(room) };
  }

  denyControl(agentSocketId: string, meetIdInput: string, controllerId: string): {
    ok: boolean;
    error?: string;
    room?: RoomStateSnapshot;
  } {
    const room = this.getValidatedRoomForSocket(agentSocketId, meetIdInput);
    if (!room || room.agent?.socketId !== agentSocketId) {
      return { ok: false, error: 'Only the host agent can deny control.' };
    }
    if (room.pendingControllerId === controllerId) {
      room.pendingControllerId = null;
      room.controlState = room.activeControllerId ? 'granted' : 'idle';
    }
    return { ok: true, room: this.toSnapshot(room) };
  }

  revokeControl(actorSocketId: string, meetIdInput: string): {
    ok: boolean;
    error?: string;
    revokedControllerId?: string | null;
    room?: RoomStateSnapshot;
  } {
    const room = this.getValidatedRoomForSocket(actorSocketId, meetIdInput);
    if (!room) return { ok: false, error: 'Not in this room.' };

    const isAgent = room.agent?.socketId === actorSocketId;
    const isActiveOrPendingController =
      room.activeControllerId === actorSocketId || room.pendingControllerId === actorSocketId;

    if (!isAgent && !isActiveOrPendingController) {
      return { ok: false, error: 'Not authorized to revoke control.' };
    }

    const revokedControllerId = room.activeControllerId ?? room.pendingControllerId;
    room.controlState = 'idle';
    room.activeControllerId = null;
    room.pendingControllerId = null;

    return { ok: true, revokedControllerId, room: this.toSnapshot(room) };
  }

  canRelaySignal(fromSocketId: string, targetSocketId: string, meetIdInput: string): boolean {
    const meetId = normalizeMeetId(meetIdInput);
    const senderRoom = this.socketToMeetId.get(fromSocketId);
    const targetRoom = this.socketToMeetId.get(targetSocketId);
    return Boolean(meetId && senderRoom === meetId && targetRoom === meetId && fromSocketId !== targetSocketId);
  }

  getDisplayBlackoutTarget(controllerSocketId: string, meetIdInput: string): {
    ok: boolean;
    error?: string;
    agentSocketId?: string;
  } {
    const room = this.getValidatedRoomForSocket(controllerSocketId, meetIdInput);
    if (!room || room.activeControllerId !== controllerSocketId || room.controlState !== 'granted') {
      return { ok: false, error: 'Active remote control is required.' };
    }
    if (!room.agent) return { ok: false, error: 'The host agent is offline.' };
    return { ok: true, agentSocketId: room.agent.socketId };
  }

  canSetDisplayBlackout(agentSocketId: string, controllerSocketId: string, meetIdInput: string): boolean {
    const room = this.getValidatedRoomForSocket(agentSocketId, meetIdInput);
    return Boolean(
      room &&
        room.agent?.socketId === agentSocketId &&
        room.activeControllerId === controllerSocketId &&
        room.controlState === 'granted',
    );
  }

  getRoomSnapshot(meetIdInput: string): RoomStateSnapshot | null {
    const room = this.rooms.get(normalizeMeetId(meetIdInput));
    return room ? this.toSnapshot(room) : null;
  }

  private getValidatedRoomForSocket(socketId: string, meetIdInput: string): RoomRecord | null {
    const meetId = normalizeMeetId(meetIdInput);
    if (this.socketToMeetId.get(socketId) !== meetId) return null;
    return this.rooms.get(meetId) ?? null;
  }

  private toSnapshot(room: RoomRecord): RoomStateSnapshot {
    return {
      meetId: room.meetId,
      pinRequired: Boolean(room.pin),
      agent: room.agent,
      controllers: Array.from(room.controllers.values()),
      controlState: room.controlState,
      activeControllerId: room.activeControllerId,
      pendingControllerId: room.pendingControllerId,
    };
  }
}
