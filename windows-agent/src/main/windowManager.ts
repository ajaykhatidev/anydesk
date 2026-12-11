import path from 'node:path';
import { app, BrowserWindow, Menu, nativeImage, screen, Tray } from 'electron';

export class WindowManager {
  private mainWindow: BrowserWindow | null = null;
  private pillWindow: BrowserWindow | null = null;
  private tray: Tray | null = null;

  constructor(private readonly onRevokeRequested: () => void) {}

  createMainWindow(): BrowserWindow {
    if (this.mainWindow && !this.mainWindow.isDestroyed()) {
      this.mainWindow.show();
      this.mainWindow.focus();
      return this.mainWindow;
    }

    const win = new BrowserWindow({
      width: 900,
      height: 680,
      minWidth: 720,
      minHeight: 540,
      title: 'AnyDesk Windows Agent',
      backgroundColor: '#0b0f17',
      webPreferences: {
        preload: path.join(__dirname, 'preload.cjs'),
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: false,
      },
    });

    const devUrl = process.env.VITE_DEV_SERVER_URL;
    if (devUrl) {
      void win.loadURL(devUrl);
    } else {
      void win.loadFile(path.join(__dirname, '../dist-renderer/index.html'));
    }

    win.on('closed', () => {
      this.mainWindow = null;
      this.hideKillSwitchPill();
    });

    this.mainWindow = win;
    return win;
  }

  getMainWindow(): BrowserWindow | null {
    return this.mainWindow && !this.mainWindow.isDestroyed() ? this.mainWindow : null;
  }

  showKillSwitchPill(): void {
    if (this.pillWindow && !this.pillWindow.isDestroyed()) {
      this.pillWindow.showInactive();
      return;
    }

    const primary = screen.getPrimaryDisplay();
    const width = 360;
    const height = 46;
    const x = Math.round(primary.workArea.x + (primary.workArea.width - width) / 2);
    const y = primary.workArea.y + 12;

    const pill = new BrowserWindow({
      width,
      height,
      x,
      y,
      frame: false,
      resizable: false,
      movable: true,
      minimizable: false,
      maximizable: false,
      skipTaskbar: true,
      alwaysOnTop: true,
      focusable: false,
      transparent: false,
      backgroundColor: '#111827',
      webPreferences: {
        preload: path.join(__dirname, 'preload.cjs'),
        contextIsolation: true,
        nodeIntegration: false,
      },
    });

    pill.setAlwaysOnTop(true, 'screen-saver');
    const html = `<!doctype html>
<html>
<body style="margin:0;display:flex;align-items:center;justify-content:space-between;padding:0 12px;height:46px;background:#111827;color:#f8fafc;border:1px solid #ef4444;font-family:Segoe UI,Inter,sans-serif;font-size:12px;-webkit-app-region:drag;">
  <span style="display:flex;align-items:center;gap:8px;font-weight:600;">
    <span style="width:8px;height:8px;border-radius:999px;background:#ef4444;display:inline-block;"></span>
    Remote Control Active (Ctrl+Alt+Shift+X)
  </span>
  <button id="stop" style="-webkit-app-region:no-drag;background:#dc2626;color:#fff;border:none;border-radius:6px;padding:5px 10px;font-weight:600;cursor:pointer;">Stop</button>
  <script>
    document.getElementById('stop').addEventListener('click', () => {
      window.agentApi?.revokeControl();
    });
  </script>
</body>
</html>`;
    void pill.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(html)}`);

    pill.on('closed', () => {
      this.pillWindow = null;
    });
    this.pillWindow = pill;
  }

  hideKillSwitchPill(): void {
    if (this.pillWindow && !this.pillWindow.isDestroyed()) {
      this.pillWindow.close();
    }
    this.pillWindow = null;
  }

  createTray(): void {
    if (this.tray) return;
    // 1x1 transparent/colored PNG data URL so Tray works cleanly without external asset files
    const icon = nativeImage.createFromDataURL(
      'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAABAAAAAQCAQAAAC1+jfqAAAAEUlEQVR42mP8z8AARQyjBAwAAIsRAQ9R+N2KAAAAAElFTkSuQmCC',
    );
    this.tray = new Tray(icon);
    this.tray.setToolTip('AnyDesk Windows Agent');
    this.updateTrayMenu(false);
  }

  updateTrayMenu(controlActive: boolean): void {
    if (!this.tray) return;
    const menu = Menu.buildFromTemplate([
      {
        label: 'Show Agent Window',
        click: () => this.createMainWindow(),
      },
      {
        label: 'Revoke Remote Control (Ctrl+Alt+Shift+X)',
        enabled: controlActive,
        click: () => this.onRevokeRequested(),
      },
      { type: 'separator' },
      {
        label: 'Quit',
        click: () => app.quit(),
      },
    ]);
    this.tray.setContextMenu(menu);
  }

  destroy(): void {
    this.hideKillSwitchPill();
    this.tray?.destroy();
    this.tray = null;
  }
}
