import { app, desktopCapturer, dialog, globalShortcut, ipcMain, screen } from 'electron';
import { WindowsInputDriver } from './input/WindowsInputDriver';
import { ControlGuard } from './security/controlGuard';
import { WindowManager } from './windowManager';

const PANIC_SHORTCUT = 'CommandOrControl+Alt+Shift+X';

let windowManager: WindowManager;
let inputDriver: WindowsInputDriver;
let controlGuard: ControlGuard;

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

async function triggerPanicRevoke(reason: string): Promise<void> {
  const revokedControllerId = await controlGuard.revoke();
  windowManager.hideKillSwitchPill();
  windowManager.updateTrayMenu(false);
  const win = windowManager.getMainWindow();
  win?.webContents.send('control:revoked-by-host', {
    revokedControllerId,
    reason,
  });
}

app.whenReady().then(() => {
  inputDriver = new WindowsInputDriver((pt) => screen.dipToScreenPoint(pt));

  windowManager = new WindowManager(() => {
    void triggerPanicRevoke('tray_or_pill');
  });

  controlGuard = new ControlGuard(inputDriver, (session) => {
    const active = session.state === 'granted';
    windowManager.updateTrayMenu(active);
    if (active) {
      windowManager.showKillSwitchPill();
    } else {
      windowManager.hideKillSwitchPill();
    }
    windowManager.getMainWindow()?.webContents.send('control:state-changed', session);
  });

  windowManager.createMainWindow();
  windowManager.createTray();

  globalShortcut.register(PANIC_SHORTCUT, () => {
    void triggerPanicRevoke('panic_shortcut');
  });

  ipcMain.handle('screen:list-sources', async () => {
    return listScreenSources();
  });

  ipcMain.handle('screen:select-display', (_event, display: { displayId: string; bounds: { x: number; y: number; width: number; height: number }; scaleFactor: number }) => {
    inputDriver.setTargetDisplay(display);
    return { ok: true };
  });

  ipcMain.handle('control:request-received', async (_event, payload: { controllerId: string; controllerName: string }) => {
    const accepted = controlGuard.registerIncomingRequest(payload.controllerId, payload.controllerName);
    if (!accepted) {
      return { decision: 'busy' as const };
    }

    const win = windowManager.getMainWindow();
    if (win) {
      win.show();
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
      detail: `You can revoke control anytime by pressing ${PANIC_SHORTCUT} or clicking Stop on the floating bar.`,
    });

    if (res.response === 0) {
      controlGuard.grant(payload.controllerId);
      return { decision: 'granted' as const };
    }

    controlGuard.deny(payload.controllerId);
    return { decision: 'denied' as const };
  });

  ipcMain.handle('control:revoke', async () => {
    await triggerPanicRevoke('host_revoked');
    return { ok: true };
  });

  ipcMain.on('control:input', (_event, payload: { senderId: string; event: unknown }) => {
    void controlGuard.handleInput(payload.senderId, payload.event);
  });

  ipcMain.handle('agent:platform-info', () => ({
    platform: process.platform,
    nativeInputActive: inputDriver.isNativeActive,
    panicShortcut: PANIC_SHORTCUT,
  }));
});

app.on('will-quit', () => {
  globalShortcut.unregisterAll();
  void inputDriver?.releaseAllKeys();
  windowManager?.destroy();
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    app.quit();
  }
});
