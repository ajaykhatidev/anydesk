import path from 'node:path';
import { app, clipboard, desktopCapturer, dialog, globalShortcut, ipcMain, screen, session, shell, systemPreferences } from 'electron';
import type { InputDriver } from './input/InputDriver';
import { MacInputDriver } from './input/MacInputDriver';
import { WindowsInputDriver } from './input/WindowsInputDriver';
import { ControlGuard } from './security/controlGuard';
import { FileReceiver } from './files/fileReceiver';
import { setOsFileClipboard } from './files/winClipboard';
import { FocusModeManager } from './focusMode';
import { WindowManager } from './windowManager';

const PANIC_SHORTCUT = 'CommandOrControl+Alt+Shift+X';

if (process.platform === 'win32') {
  // Windows.Graphics.Capture omits WDA_EXCLUDEFROMCAPTURE overlay windows instead of capturing them black
  app.commandLine.appendSwitch('enable-features', 'AllowWgcScreenCapturer');
}

let windowManager: WindowManager;
let inputDriver: InputDriver;
let controlGuard: ControlGuard;
let fileReceiver: FileReceiver;
let focusMode: FocusModeManager;
interface QueuedInputItem {
  senderId: string;
  event: unknown;
}

const pendingInputs: QueuedInputItem[] = [];
let drainingInputs = false;

function canRaiseWindowOrder(event: unknown): boolean {
  if (!event || typeof event !== 'object') return false;
  const type = (event as { type?: unknown }).type;
  return type === 'mouse_down' || type === 'mouse_up' || type === 'key_down';
}

async function drainInputQueue(): Promise<void> {
  if (drainingInputs) return;
  drainingInputs = true;
  try {
    while (pendingInputs.length > 0) {
      const next = pendingInputs.shift()!;
      try {
        const handled = await controlGuard.handleInput(next.senderId, next.event);
        if (handled && focusMode.isEnabled && canRaiseWindowOrder(next.event)) {
          focusMode.raiseOverlays();
        }
      } catch {
        // Ignore transient input injection failures
      }
    }
  } finally {
    drainingInputs = false;
  }
}
let isConsentPromptOpen = false;
let activeCaptureSourceId: string | null = null;

function getMacPermissions() {
  if (process.platform !== 'darwin') {
    return { accessibility: true, screenRecording: 'granted' as const };
  }
  return {
    accessibility: systemPreferences.isTrustedAccessibilityClient(false),
    screenRecording: systemPreferences.getMediaAccessStatus('screen'),
  };
}

async function listScreenSources() {
  const sources = await desktopCapturer.getSources({
    types: ['screen'],
    thumbnailSize: { width: 320, height: 180 },
  });
  const displays = screen.getAllDisplays();

  return sources.map((src, index) => {
    const matched =
      displays.find((d) => String(d.id) === src.display_id) ?? displays[index] ?? screen.getPrimaryDisplay();

    return {
      id: src.id,
      name: src.name,
      displayId: String(matched.id),
      bounds: matched.bounds,
      scaleFactor: matched.scaleFactor,
      thumbnailDataUrl: src.thumbnail.toDataURL(),
    };
  });
}

async function syncLocalRevokeOnly(): Promise<void> {
  focusMode?.restore();
  await controlGuard.revoke();
  await fileReceiver?.abortAll();
  windowManager.hideKillSwitchPill();
  windowManager.updateTrayMenu(false);
}

async function triggerPanicRevoke(reason: string): Promise<void> {
  focusMode?.restore();
  const revokedControllerId = await controlGuard.revoke();
  await fileReceiver?.abortAll();
  windowManager.hideKillSwitchPill();
  windowManager.updateTrayMenu(false);
  const win = windowManager.getMainWindow();
  win?.webContents.send('control:revoked-by-host', {
    revokedControllerId,
    reason,
  });
}

app.whenReady().then(() => {
  inputDriver =
    process.platform === 'darwin'
      ? new MacInputDriver()
      : new WindowsInputDriver((pt) => screen.dipToScreenPoint(pt));
  focusMode = new FocusModeManager(() => {
    void triggerPanicRevoke('panic_shortcut');
  });

  windowManager = new WindowManager(() => {
    void triggerPanicRevoke('tray_or_pill');
  });

  controlGuard = new ControlGuard(
    inputDriver,
    (session) => {
      const active = session.state === 'granted';
      windowManager.updateTrayMenu(active);
      windowManager.getMainWindow()?.webContents.send('control:state-changed', session);
    },
    (text) => {
      clipboard.writeText(text);
    },
  );

  const receivedDir = path.join(app.getPath('downloads'), 'AnyDesk-Received');
  fileReceiver = new FileReceiver(receivedDir, controlGuard, setOsFileClipboard);

  windowManager.createMainWindow();
  windowManager.createTray();

  session.defaultSession.setDisplayMediaRequestHandler((_request, callback) => {
    void desktopCapturer
      .getSources({ types: ['screen'] })
      .then((sources) => {
        const matched = sources.find((s) => s.id === activeCaptureSourceId) ?? sources[0];
        callback(matched ? { video: matched } : {});
      })
      .catch(() => callback({}));
  });

  globalShortcut.register(PANIC_SHORTCUT, () => {
    void triggerPanicRevoke('panic_shortcut');
  });

  ipcMain.handle('screen:list-sources', async () => {
    return listScreenSources();
  });

  ipcMain.handle('screen:prepare-capture', (_event, sourceId: string) => {
    activeCaptureSourceId = sourceId;
    return { ok: true };
  });

  ipcMain.handle('screen:select-display', (_event, display: { displayId: string; bounds: { x: number; y: number; width: number; height: number }; scaleFactor: number }) => {
    inputDriver.setTargetDisplay(display);
    return { ok: true };
  });

  ipcMain.handle('control:request-received', async (_event, payload: { controllerId: string; controllerName: string }) => {
    if (isConsentPromptOpen) {
      return { decision: 'busy' as const };
    }
    const accepted = controlGuard.registerIncomingRequest(payload.controllerId, payload.controllerName);
    if (!accepted) {
      return { decision: 'busy' as const };
    }

    isConsentPromptOpen = true;
    try {
      const win = windowManager.getMainWindow();
      if (process.platform === 'darwin') {
        app.focus({ steal: true });
      }
      if (win) {
        if (win.isMinimized()) win.restore();
        win.show();
        win.moveTop();
        win.focus();
      }

      // Native OS consent prompt ensures user explicitly approves control in main process
      const res = await dialog.showMessageBox(win ?? undefined!, {
        type: 'question',
        buttons: ['Allow Control', 'Deny'],
        defaultId: 1,
        cancelId: 1,
        title: 'Remote Control Request',
        message: `${payload.controllerName} is requesting full control of your desktop.`,
        detail: 'The controller can enable Focus Mode (blacking out your displays and locking local mouse/keyboard) during the session. You can exit Focus Mode and revoke control anytime with ' + PANIC_SHORTCUT + '.',
      });

      if (res.response === 0) {
        controlGuard.grant(payload.controllerId);
        return { decision: 'granted' as const };
      }

      controlGuard.deny(payload.controllerId);
      return { decision: 'denied' as const };
    } finally {
      isConsentPromptOpen = false;
    }
  });

  ipcMain.handle('control:revoke', async () => {
    await triggerPanicRevoke('host_revoked');
    return { ok: true };
  });

  ipcMain.handle('control:sync-revoked', async () => {
    await syncLocalRevokeOnly();
    return { ok: true };
  });

  ipcMain.handle('display:set-blackout', (_event, enabled: unknown) => {
    if (typeof enabled !== 'boolean') {
      return { ok: false, error: 'Invalid Focus Mode setting.' };
    }
    return focusMode.setEnabled(enabled);
  });

  ipcMain.handle('display:set-blackout-remote', (_event, payload: { enabled: unknown; controllerId: unknown }) => {
    const session = controlGuard.getSessionInfo();
    if (
      typeof payload?.enabled !== 'boolean' ||
      typeof payload.controllerId !== 'string' ||
      session.state !== 'granted' ||
      session.activeControllerId !== payload.controllerId
    ) {
      return { ok: false, error: 'Remote control is no longer active.' };
    }
    return focusMode.setEnabled(payload.enabled);
  });

  ipcMain.on('control:input', (_event, payload: { senderId: string; event: unknown }) => {
    const isMove =
      payload.event !== null &&
      typeof payload.event === 'object' &&
      (payload.event as { type?: unknown }).type === 'mouse_move';
    const tail = pendingInputs[pendingInputs.length - 1];
    if (
      isMove &&
      tail &&
      tail.senderId === payload.senderId &&
      tail.event !== null &&
      typeof tail.event === 'object' &&
      (tail.event as { type?: unknown }).type === 'mouse_move'
    ) {
      // Drop stale intermediate cursor positions under bursty WebRTC delivery
      tail.event = payload.event;
    } else {
      pendingInputs.push({ senderId: payload.senderId, event: payload.event });
    }
    void drainInputQueue();
  });

  ipcMain.handle(
    'file:start',
    async (_event, payload: { senderId: string; transferId: string; name: string; size: number }) => {
      await fileReceiver.startTransfer(payload);
      return { ok: true };
    },
  );

  ipcMain.handle(
    'file:chunk',
    async (_event, payload: { senderId: string; transferId: string; chunk: Uint8Array }) => {
      await fileReceiver.appendChunk(payload.senderId, payload.transferId, payload.chunk);
      return { ok: true };
    },
  );

  ipcMain.handle('file:end', async (_event, payload: { senderId: string; transferId: string }) => {
    return fileReceiver.finishTransfer(payload.senderId, payload.transferId);
  });

  ipcMain.handle('file:abort', async (_event, payload: { transferId: string }) => {
    await fileReceiver.abortTransfer(payload.transferId);
    return { ok: true };
  });

  ipcMain.handle('agent:platform-info', () => ({
    platform: process.platform,
    nativeInputActive: inputDriver.isNativeActive,
    panicShortcut: PANIC_SHORTCUT,
    displayPowerAvailable: focusMode.isAvailable,
  }));

  ipcMain.handle('agent:mac-permissions', () => getMacPermissions());

  ipcMain.handle('agent:request-mac-permissions', async () => {
    if (process.platform !== 'darwin') {
      return { accessibility: true, screenRecording: 'granted' as const };
    }
    const accessibility = systemPreferences.isTrustedAccessibilityClient(true);
    const screenRecording = systemPreferences.getMediaAccessStatus('screen');
    if (screenRecording !== 'granted') {
      await shell.openExternal('x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture');
    } else if (!accessibility) {
      await shell.openExternal('x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility');
    }
    return { accessibility, screenRecording };
  });

  ipcMain.handle('agent:restart', () => {
    app.relaunch();
    app.exit(0);
  });
});

app.on('will-quit', () => {
  focusMode?.restore();
  globalShortcut.unregisterAll();
  void inputDriver?.releaseAllKeys();
  windowManager?.destroy();
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    app.quit();
  }
});
