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
  prepareDisplayCapture: (sourceId: string) => Promise<{ ok: boolean }>;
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
  syncControlRevoked: () => Promise<{ ok: boolean }>;
  sendInput: (senderId: string, event: RemoteInputEvent) => void;
  fileStart: (payload: { senderId: string; transferId: string; name: string; size: number }) => Promise<{ ok: boolean }>;
  fileChunk: (payload: { senderId: string; transferId: string; chunk: Uint8Array }) => Promise<{ ok: boolean }>;
  fileEnd: (payload: {
    senderId: string;
    transferId: string;
  }) => Promise<{ transferId: string; name: string; savedPath: string; clipboardReady: boolean }>;
  fileAbort: (payload: { transferId: string }) => Promise<{ ok: boolean }>;
  getPlatformInfo: () => Promise<{
    platform: string;
    nativeInputActive: boolean;
    panicShortcut: string;
    displayPowerAvailable: boolean;
    virtualDisplay: {
      available: boolean;
      lastError: string | null;
      devices: Array<{ name: string; desc: string; attached: boolean; primary: boolean; isVirtual: boolean }>;
    };
  }>;
  installVirtualDisplayDriver: () => Promise<{
    ok: boolean;
    error?: string;
    virtualDisplay?: {
      available: boolean;
      lastError: string | null;
      devices: Array<{ name: string; desc: string; attached: boolean; primary: boolean; isVirtual: boolean }>;
    };
  }>;
  getMacPermissions: () => Promise<{
    accessibility: boolean;
    screenRecording: string;
    inputMonitoring: boolean;
  }>;
  requestMacPermissions: () => Promise<{
    accessibility: boolean;
    screenRecording: string;
    inputMonitoring: boolean;
  }>;
  restartAgent: () => Promise<void>;
  setDisplayBlackout: (enabled: boolean) => Promise<{ ok: boolean; error?: string; mode?: 'virtual' | 'overlay'; vddError?: string }>;
  setDisplayBlackoutFromRemote: (
    enabled: boolean,
    controllerId: string,
  ) => Promise<{ ok: boolean; error?: string; mode?: 'virtual' | 'overlay'; vddError?: string }>;
  onHostRevoked: (
    cb: (payload: { revokedControllerId: string | null; reason: string }) => void,
  ) => () => void;
  onCaptureSwitch: (
    cb: (payload: {
      sourceId: string;
      displayId: string;
      bounds: { x: number; y: number; width: number; height: number };
      scaleFactor: number;
    }) => void,
  ) => () => void;
}

declare global {
  interface Window {
    agentApi: AgentBridgeApi;
  }
}
