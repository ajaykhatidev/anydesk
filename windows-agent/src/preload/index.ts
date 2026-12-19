import { contextBridge, ipcRenderer } from 'electron';
import type { RemoteInputEvent } from '@anydesk/shared';

export interface ScreenSourceInfo {
  id: string;
  name: string;
  displayId: string;
  bounds: { x: number; y: number; width: number; height: number };
  scaleFactor: number;
  thumbnailDataUrl: string;
}

contextBridge.exposeInMainWorld('agentApi', {
  listScreenSources: (): Promise<ScreenSourceInfo[]> => ipcRenderer.invoke('screen:list-sources'),
  prepareDisplayCapture: (sourceId: string): Promise<{ ok: boolean }> =>
    ipcRenderer.invoke('screen:prepare-capture', sourceId),
  selectDisplay: (display: {
    displayId: string;
    bounds: { x: number; y: number; width: number; height: number };
    scaleFactor: number;
  }): Promise<{ ok: boolean }> => ipcRenderer.invoke('screen:select-display', display),
  promptControlConsent: (controllerId: string, controllerName: string): Promise<{ decision: 'granted' | 'denied' | 'busy' }> =>
    ipcRenderer.invoke('control:request-received', { controllerId, controllerName }),
  revokeControl: (): Promise<{ ok: boolean }> => ipcRenderer.invoke('control:revoke'),
  syncControlRevoked: (): Promise<{ ok: boolean }> => ipcRenderer.invoke('control:sync-revoked'),
  sendInput: (senderId: string, event: RemoteInputEvent): void => {
    ipcRenderer.send('control:input', { senderId, event });
  },
  fileStart: (payload: { senderId: string; transferId: string; name: string; size: number }): Promise<{ ok: boolean }> =>
    ipcRenderer.invoke('file:start', payload),
  fileChunk: (payload: { senderId: string; transferId: string; chunk: Uint8Array }): Promise<{ ok: boolean }> =>
    ipcRenderer.invoke('file:chunk', payload),
  fileEnd: (payload: {
    senderId: string;
    transferId: string;
  }): Promise<{ transferId: string; name: string; savedPath: string; clipboardReady: boolean }> =>
    ipcRenderer.invoke('file:end', payload),
  fileAbort: (payload: { transferId: string }): Promise<{ ok: boolean }> => ipcRenderer.invoke('file:abort', payload),
  getPlatformInfo: (): Promise<{
    platform: string;
    nativeInputActive: boolean;
    panicShortcut: string;
    displayPowerAvailable: boolean;
    virtualDisplay: {
      available: boolean;
      lastError: string | null;
      devices: Array<{ name: string; desc: string; attached: boolean; primary: boolean; isVirtual: boolean }>;
    };
  }> => ipcRenderer.invoke('agent:platform-info'),
  installVirtualDisplayDriver: (): Promise<{
    ok: boolean;
    error?: string;
    virtualDisplay?: {
      available: boolean;
      lastError: string | null;
      devices: Array<{ name: string; desc: string; attached: boolean; primary: boolean; isVirtual: boolean }>;
    };
  }> => ipcRenderer.invoke('agent:install-vdd'),
  getMacPermissions: (): Promise<{
    accessibility: boolean;
    screenRecording: string;
    inputMonitoring: boolean;
  }> => ipcRenderer.invoke('agent:mac-permissions'),
  requestMacPermissions: (): Promise<{
    accessibility: boolean;
    screenRecording: string;
    inputMonitoring: boolean;
  }> => ipcRenderer.invoke('agent:request-mac-permissions'),
  restartAgent: (): Promise<void> => ipcRenderer.invoke('agent:restart'),
  setDisplayBlackout: (enabled: boolean): Promise<{ ok: boolean; error?: string; mode?: 'virtual' | 'overlay'; vddError?: string }> =>
    ipcRenderer.invoke('display:set-blackout', enabled),
  setDisplayBlackoutFromRemote: (
    enabled: boolean,
    controllerId: string,
  ): Promise<{ ok: boolean; error?: string; mode?: 'virtual' | 'overlay'; vddError?: string }> =>
    ipcRenderer.invoke('display:set-blackout-remote', { enabled, controllerId }),
  onHostRevoked: (cb: (payload: { revokedControllerId: string | null; reason: string }) => void): (() => void) => {
    const listener = (_e: Electron.IpcRendererEvent, payload: { revokedControllerId: string | null; reason: string }) => cb(payload);
    ipcRenderer.on('control:revoked-by-host', listener);
    return () => ipcRenderer.removeListener('control:revoked-by-host', listener);
  },
  onCaptureSwitch: (
    cb: (payload: {
      sourceId: string;
      displayId: string;
      bounds: { x: number; y: number; width: number; height: number };
      scaleFactor: number;
    }) => void,
  ): (() => void) => {
    const listener = (
      _e: Electron.IpcRendererEvent,
      payload: {
        sourceId: string;
        displayId: string;
        bounds: { x: number; y: number; width: number; height: number };
        scaleFactor: number;
      },
    ) => cb(payload);
    ipcRenderer.on('screen:capture-switch', listener);
    return () => ipcRenderer.removeListener('screen:capture-switch', listener);
  },
});
