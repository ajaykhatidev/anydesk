import { BrowserWindow, screen } from 'electron';

/** Covers each physical display without suspending it or locking Windows. */
export class DisplayPower {
  private readonly available: boolean;
  private overlays: BrowserWindow[] = [];

  constructor() {
    this.available = process.platform === 'win32';
  }

  get isAvailable(): boolean {
    return this.available;
  }

  setBlackout(enabled: boolean): { ok: boolean; error?: string } {
    if (!this.available) {
      return { ok: false, error: 'Display blackout is only available on Windows.' };
    }

    if (!enabled) {
      this.restore();
      return { ok: true };
    }

    // Recreate the covers so newly connected or rearranged displays are included.
    this.restore();
    try {
      this.overlays = screen.getAllDisplays().map(({ bounds }) => {
        const overlay = new BrowserWindow({
          x: bounds.x,
          y: bounds.y,
          width: bounds.width,
          height: bounds.height,
          frame: false,
          show: false,
          focusable: false,
          skipTaskbar: true,
          resizable: false,
          movable: false,
          minimizable: false,
          maximizable: false,
          closable: false,
          backgroundColor: '#000000',
          webPreferences: { backgroundThrottling: false },
        });
        overlay.setMenuBarVisibility(false);
        overlay.setAlwaysOnTop(true, 'screen-saver');
        overlay.setIgnoreMouseEvents(true);
        overlay.setBounds(bounds);
        overlay.showInactive();
        return overlay;
      });
      return { ok: true };
    } catch (error) {
      this.restore();
      return {
        ok: false,
        error: error instanceof Error ? error.message : 'Could not cover the display.',
      };
    }
  }

  restore(): void {
    for (const overlay of this.overlays) {
      if (!overlay.isDestroyed()) overlay.close();
    }
    this.overlays = [];
  }
}
