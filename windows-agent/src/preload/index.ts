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
  selectDisplay: (display: {
    displayId: string;
    bounds: { x: number; y: number; width: number; height: number };
    scaleFactor: number;
  }): Promise<{ ok: boolean }> => ipcRenderer.invoke('screen:select-display', display),
  promptControlConsent: (controllerId: string, controllerName: string): Promise<{ decision: 'granted' | 'denied' | 'busy' }> =>
    ipcRenderer.invoke('control:request-received', { controllerId, controllerName }),
  revokeControl: (): Promise<{ ok: boolean }> => ipcRenderer.invoke('control:revoke'),
  sendInput: (senderId: string, event: RemoteInputEvent): void => {
    ipcRenderer.send('control:input', { senderId, event });
  },
  getPlatformInfo: (): Promise<{ platform: string; nativeInputActive: boolean; panicShortcut: string }> =>
    ipcRenderer.invoke('agent:platform-info'),
  onHostRevoked: (cb: (payload: { revokedControllerId: string | null; reason: string }) => void): (() => void) => {
    const listener = (_e: Electron.IpcRendererEvent, payload: { revokedControllerId: string | null; reason: string }) => cb(payload);
    ipcRenderer.on('control:revoked-by-host', listener);
    return () => ipcRenderer.removeListener('control:revoked-by-host', listener);
  },
});
