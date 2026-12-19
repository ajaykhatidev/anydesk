import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { app, clipboard, desktopCapturer, dialog, globalShortcut, ipcMain, screen, session, shell, systemPreferences } from 'electron';
import type { InputDriver } from './input/InputDriver';
import { MacInputDriver } from './input/MacInputDriver';
import { WindowsInputDriver } from './input/WindowsInputDriver';
import { ControlGuard } from './security/controlGuard';
import { FileReceiver } from './files/fileReceiver';
import { setOsFileClipboard } from './files/winClipboard';
import { FocusModeManager } from './focusMode';
import { createWin32VirtualDisplayController } from './virtualDisplay';
import { WindowManager } from './windowManager';

const PANIC_SHORTCUT = 'CommandOrControl+Alt+Shift+X';

if (process.platform === 'win32') {
  // Windows.Graphics.Capture omits WDA_EXCLUDEFROMCAPTURE overlay windows instead of capturing them black
  app.commandLine.appendSwitch('enable-features', 'AllowWgcScreenCapturer');
}
// Expose real LAN IP ICE candidates instead of .local mDNS so same-Wi-Fi Direct P2P succeeds reliably
app.commandLine.appendSwitch('disable-features', 'WebRtcHideLocalIpsWithMdns');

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

function checkMacInputMonitoring(): boolean {
  if (process.platform !== 'darwin') return true;
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const koffi = require('koffi');
    const cg = koffi.load('/System/Library/Frameworks/CoreGraphics.framework/CoreGraphics');
    const CGPreflightListenEventAccess = cg.func('bool CGPreflightListenEventAccess()');
    return Boolean(CGPreflightListenEventAccess());
  } catch {
    return true;
  }
}

function requestMacInputMonitoring(): boolean {
  if (process.platform !== 'darwin') return true;
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const koffi = require('koffi');
    const cg = koffi.load('/System/Library/Frameworks/CoreGraphics.framework/CoreGraphics');
    const CGRequestListenEventAccess = cg.func('bool CGRequestListenEventAccess()');
    return Boolean(CGRequestListenEventAccess());
  } catch {
    return false;
  }
}

function getMacPermissions() {
  if (process.platform !== 'darwin') {
    return { accessibility: true, screenRecording: 'granted' as const, inputMonitoring: true };
  }
  return {
    accessibility: systemPreferences.isTrustedAccessibilityClient(false),
    screenRecording: systemPreferences.getMediaAccessStatus('screen'),
    inputMonitoring: checkMacInputMonitoring(),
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

async function switchCaptureToPrimaryDisplay(previousPrimaryId: string): Promise<void> {
  let targetDisplay = screen.getPrimaryDisplay();
  let matchedSource: Electron.DesktopCapturerSource | undefined;

  for (let attempt = 0; attempt < 18; attempt += 1) {
    targetDisplay = screen.getPrimaryDisplay();
    const sources = await desktopCapturer.getSources({
      types: ['screen'],
      thumbnailSize: { width: 1, height: 1 },
    });
    const sourceForPrimary = sources.find((s) => s.display_id === String(targetDisplay.id));
    if (sourceForPrimary && (String(targetDisplay.id) !== previousPrimaryId || attempt >= 10)) {
      matchedSource = sourceForPrimary;
      break;
    }
    await new Promise((resolve) => setTimeout(resolve, 120));
  }

  if (!matchedSource) {
    const sources = await desktopCapturer.getSources({
      types: ['screen'],
      thumbnailSize: { width: 1, height: 1 },
    });
    matchedSource = sources.find((s) => s.display_id === String(targetDisplay.id)) ?? sources[0];
  }

  inputDriver.setTargetDisplay({
    displayId: String(targetDisplay.id),
    bounds: targetDisplay.bounds,
    scaleFactor: targetDisplay.scaleFactor,
  });

  if (matchedSource) {
    activeCaptureSourceId = matchedSource.id;
    windowManager.getMainWindow()?.webContents.send('screen:capture-switch', {
      sourceId: matchedSource.id,
      displayId: String(targetDisplay.id),
      bounds: targetDisplay.bounds,
      scaleFactor: targetDisplay.scaleFactor,
    });
  }
}

async function applyFocusModeToggle(enabled: boolean): Promise<{
  ok: boolean;
  error?: string;
  mode?: 'virtual' | 'overlay';
  vddError?: string;
}> {
  const wasVirtual = focusMode.isVirtualDisplayActive;
  const previousPrimaryId = String(screen.getPrimaryDisplay().id);
  const res = await focusMode.setEnabledAsync(enabled);

  if (enabled && res.ok && focusMode.isVirtualDisplayActive) {
    await switchCaptureToPrimaryDisplay(previousPrimaryId);
    focusMode.refreshPhysicalOverlays();
  } else if (!enabled && wasVirtual) {
    await switchCaptureToPrimaryDisplay(previousPrimaryId);
  }

  const diag = focusMode.getVirtualDisplayDiagnostics();
  let vddError = diag.lastError ?? undefined;
  if (enabled && res.ok && !focusMode.isVirtualDisplayActive && !vddError) {
    vddError = diag.available
      ? 'Virtual Display activation fell back to overlay.'
      : `Virtual Display Driver not detected (${diag.devices.map((d) => d.desc || d.name).join(', ') || 'none'})`;
  }

  return {
    ...res,
    mode: enabled ? (focusMode.isVirtualDisplayActive ? 'virtual' : 'overlay') : undefined,
    vddError,
  };
}

async function syncLocalRevokeOnly(): Promise<void> {
  const wasVirtual = focusMode?.isVirtualDisplayActive ?? false;
  const previousPrimaryId = String(screen.getPrimaryDisplay().id);
  focusMode?.restore();
  if (wasVirtual) {
    await switchCaptureToPrimaryDisplay(previousPrimaryId);
  }
  await controlGuard.revoke();
  await fileReceiver?.abortAll();
  windowManager.hideKillSwitchPill();
  windowManager.updateTrayMenu(false);
}

async function triggerPanicRevoke(reason: string): Promise<void> {
  const wasVirtual = focusMode?.isVirtualDisplayActive ?? false;
  const previousPrimaryId = String(screen.getPrimaryDisplay().id);
  focusMode?.restore();
  if (wasVirtual) {
    await switchCaptureToPrimaryDisplay(previousPrimaryId);
  }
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
  // Recover physical display if a previous session crashed while Virtual Display Focus Mode was active
  createWin32VirtualDisplayController().restore();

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

  ipcMain.handle('display:set-blackout', async (_event, enabled: unknown) => {
    if (typeof enabled !== 'boolean') {
      return { ok: false, error: 'Invalid Focus Mode setting.' };
    }
    return applyFocusModeToggle(enabled);
  });

  ipcMain.handle('display:set-blackout-remote', async (_event, payload: { enabled: unknown; controllerId: unknown }) => {
    const session = controlGuard.getSessionInfo();
    if (
      typeof payload?.enabled !== 'boolean' ||
      typeof payload.controllerId !== 'string' ||
      session.state !== 'granted' ||
      session.activeControllerId !== payload.controllerId
    ) {
      return { ok: false, error: 'Remote control is no longer active.' };
    }
    return applyFocusModeToggle(payload.enabled);
  });

  ipcMain.on('control:input', (_event, payload: { senderId: string; event: unknown }) => {
    const incoming = payload.event;
    const incomingType =
      incoming !== null && typeof incoming === 'object' ? (incoming as { type?: unknown }).type : undefined;
    const tail = pendingInputs[pendingInputs.length - 1];
    const tailType =
      tail && tail.event !== null && typeof tail.event === 'object'
        ? (tail.event as { type?: unknown }).type
        : undefined;

    if (tail && tail.senderId === payload.senderId && incomingType === 'mouse_move' && tailType === 'mouse_move') {
      // Drop stale intermediate cursor positions under bursty WebRTC delivery
      tail.event = incoming;
    } else if (
      tail &&
      tail.senderId === payload.senderId &&
      incomingType === 'mouse_wheel' &&
      tailType === 'mouse_wheel'
    ) {
      // Combine rapid trackpad wheel bursts into one SendInput scroll to cut WH_MOUSE_LL hook overhead
      const prevWheel = tail.event as { type: 'mouse_wheel'; deltaX: number; deltaY: number };
      const nextWheel = incoming as { type: 'mouse_wheel'; deltaX: number; deltaY: number };
      tail.event = {
        type: 'mouse_wheel',
        deltaX: prevWheel.deltaX + nextWheel.deltaX,
        deltaY: prevWheel.deltaY + nextWheel.deltaY,
      };
    } else {
      pendingInputs.push({ senderId: payload.senderId, event: incoming });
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
    virtualDisplay: focusMode.getVirtualDisplayDiagnostics(),
  }));

  ipcMain.handle('agent:install-vdd', async () => {
    if (process.platform !== 'win32') {
      return { ok: false, error: 'Virtual Display Driver is Windows-only.' };
    }
    const vddScript = path.join(process.resourcesPath, 'vdd', 'install-vdd.ps1');
    const nefconExe = path.join(process.resourcesPath, 'vdd', 'nefconw.exe');
    if (!fs.existsSync(vddScript) || !fs.existsSync(nefconExe)) {
      return {
        ok: false,
        error: 'Driver files are not bundled in Portable mode. Please install AnyDesk-Windows-Agent-Setup.exe.',
      };
    }

    const escaped = vddScript.replace(/'/g, "''");
    const psCmd = `Start-Process powershell.exe -Verb RunAs -Wait -WindowStyle Hidden -ArgumentList '-NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File "${escaped}"'`;

    return await new Promise<{ ok: boolean; error?: string; virtualDisplay?: ReturnType<FocusModeManager['getVirtualDisplayDiagnostics']> }>((resolve) => {
      execFile('powershell.exe', ['-NoProfile', '-Command', psCmd], { timeout: 90_000 }, (err) => {
        const diagnostics = focusMode.getVirtualDisplayDiagnostics();
        if (err) {
          resolve({ ok: false, error: err.message, virtualDisplay: diagnostics });
          return;
        }
        resolve({
          ok: diagnostics.available,
          error: diagnostics.available ? undefined : 'Installer finished, but Virtual Display adapter was not detected yet.',
          virtualDisplay: diagnostics,
        });
      });
    });
  });

  ipcMain.handle('agent:mac-permissions', () => getMacPermissions());

  ipcMain.handle('agent:request-mac-permissions', async () => {
    if (process.platform !== 'darwin') {
      return { accessibility: true, screenRecording: 'granted' as const, inputMonitoring: true };
    }
    const accessibility = systemPreferences.isTrustedAccessibilityClient(true);
    const screenRecording = systemPreferences.getMediaAccessStatus('screen');
    const inputMonitoring = checkMacInputMonitoring() || requestMacInputMonitoring();
    if (screenRecording !== 'granted') {
      await shell.openExternal('x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture');
    } else if (!accessibility) {
      await shell.openExternal('x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility');
    } else if (!inputMonitoring) {
      await shell.openExternal('x-apple.systempreferences:com.apple.preference.security?Privacy_ListenEvent');
    }
    return { accessibility, screenRecording, inputMonitoring };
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
