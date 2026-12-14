interface DisplayPowerApi {
  setMonitorPower: (powerState: number) => void;
}

const HWND_BROADCAST = 0xffff;
const WM_SYSCOMMAND = 0x0112;
const SC_MONITORPOWER = 0xf170;
const MONITOR_OFF = 2;
const MONITOR_ON = -1;

export class DisplayPower {
  private readonly api: DisplayPowerApi | null;
  private isOff = false;

  constructor() {
    if (process.platform !== 'win32') {
      this.api = null;
      return;
    }

    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const koffi = require('koffi');
    const user32 = koffi.load('user32.dll');
    const sendMessage = user32.func(
      'intptr_t __stdcall SendMessageW(uintptr_t hWnd, uint32 Msg, uintptr_t wParam, intptr_t lParam)',
    );
    this.api = {
      setMonitorPower: (powerState) => {
        sendMessage(HWND_BROADCAST, WM_SYSCOMMAND, SC_MONITORPOWER, powerState);
      },
    };
  }

  get isAvailable(): boolean {
    return this.api !== null;
  }

  setBlackout(enabled: boolean): { ok: boolean; error?: string } {
    if (!this.api) {
      return { ok: false, error: 'Display blackout is only available on Windows.' };
    }

    try {
      this.api.setMonitorPower(enabled ? MONITOR_OFF : MONITOR_ON);
      this.isOff = enabled;
      return { ok: true };
    } catch (error) {
      return {
        ok: false,
        error: error instanceof Error ? error.message : 'Could not change display power.',
      };
    }
  }

  restore(): void {
    if (this.api && this.isOff) {
      this.api.setMonitorPower(MONITOR_ON);
      this.isOff = false;
    }
  }
}
