/// <reference types="vite/client" />
import type { RemoteInputEvent } from '@anydesk/shared';

export interface ScreenSourceInfo {
  id: string;
  name: string;
  displayId: string;
  bounds: { x: number; y: number; width: number; height: number };
  scaleFactor: number;
  thumbnailDataUrl: string;
}

export interface AgentBridgeApi {
  listScreenSources: () => Promise<ScreenSourceInfo[]>;
  selectDisplay: (display: {
    displayId: string;
    bounds: { x: number; y: number; width: number; height: number };
    scaleFactor: number;
  }) => Promise<{ ok: boolean }>;
  promptControlConsent: (
    controllerId: string,
    controllerName: string,
  ) => Promise<{ decision: 'granted' | 'denied' | 'busy' }>;
  revokeControl: () => Promise<{ ok: boolean }>;
  sendInput: (senderId: string, event: RemoteInputEvent) => void;
  getPlatformInfo: () => Promise<{
    platform: string;
    nativeInputActive: boolean;
    panicShortcut: string;
  }>;
  onHostRevoked: (
    cb: (payload: { revokedControllerId: string | null; reason: string }) => void,
  ) => () => void;
}

declare global {
  interface Window {
    agentApi: AgentBridgeApi;
  }
}
