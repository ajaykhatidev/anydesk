import { clamp01, type MouseButton } from '@anydesk/shared';
import type { DisplayBounds, InputDriver, TargetDisplayInfo } from './InputDriver';
import { mapBrowserCodeToWindowsVK } from './keyMap';

export type DipToPhysicalConverter = (point: { x: number; y: number }) => { x: number; y: number };

interface VirtualScreenMetrics {
  x: number;
  y: number;
  width: number;
  height: number;
}

interface Win32Api {
  sendMouseInput: (dx: number, dy: number, mouseData: number, dwFlags: number) => void;
  sendKeyInput: (vk: number, dwFlags: number) => void;
  getVirtualScreen: () => VirtualScreenMetrics;
}

const INPUT_MOUSE = 0;
const INPUT_KEYBOARD = 1;

const MOUSEEVENTF_MOVE = 0x0001;
const MOUSEEVENTF_LEFTDOWN = 0x0002;
const MOUSEEVENTF_LEFTUP = 0x0004;
const MOUSEEVENTF_RIGHTDOWN = 0x0008;
const MOUSEEVENTF_RIGHTUP = 0x0010;
const MOUSEEVENTF_MIDDLEDOWN = 0x0020;
const MOUSEEVENTF_MIDDLEUP = 0x0040;
const MOUSEEVENTF_WHEEL = 0x0800;
const MOUSEEVENTF_HWHEEL = 0x1000;
const MOUSEEVENTF_VIRTUALDESK = 0x4000;
const MOUSEEVENTF_ABSOLUTE = 0x8000;

const KEYEVENTF_EXTENDEDKEY = 0x0001;
const KEYEVENTF_KEYUP = 0x0002;

const SM_XVIRTUALSCREEN = 76;
const SM_YVIRTUALSCREEN = 77;
const SM_CXVIRTUALSCREEN = 78;
const SM_CYVIRTUALSCREEN = 79;

const WHEEL_DELTA = 120;
const TRACKPAD_SCROLL_GAIN = 2.2;
const MIN_WHEEL_UNIT_STEP = 30;
const WHEEL_IDLE_RESET_MS = 140;
export const REMOTE_INPUT_EXTRA_INFO = 0x414e5944;

function createWin32Api(): Win32Api | null {
  if (process.platform !== 'win32') {
    return null;
  }

  // Lazy load koffi only on Windows
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const koffi = require('koffi');
  const user32 = koffi.load('user32.dll');

  const MOUSEINPUT = koffi.struct('MOUSEINPUT', {
    dx: 'int32',
    dy: 'int32',
    mouseData: 'uint32',
    dwFlags: 'uint32',
    time: 'uint32',
    dwExtraInfo: 'uintptr_t',
  });

  const KEYBDINPUT = koffi.struct('KEYBDINPUT', {
    wVk: 'uint16',
    wScan: 'uint16',
    dwFlags: 'uint32',
    time: 'uint32',
    dwExtraInfo: 'uintptr_t',
  });

  const HARDWAREINPUT = koffi.struct('HARDWAREINPUT', {
    uMsg: 'uint32',
    wParamL: 'uint16',
    wParamH: 'uint16',
  });

  const INPUT_UNION = koffi.union('INPUT_UNION', {
    mi: MOUSEINPUT,
    ki: KEYBDINPUT,
    hi: HARDWAREINPUT,
  });

  const INPUT = koffi.struct('INPUT', {
    type: 'uint32',
    u: INPUT_UNION,
  });

  const SendInput = user32.func('uint32 __stdcall SendInput(uint32 cInputs, INPUT *pInputs, int cbSize)');
  const GetSystemMetrics = user32.func('int32 __stdcall GetSystemMetrics(int32 nIndex)');
  const inputSize = koffi.sizeof(INPUT);

  return {
    sendMouseInput(dx, dy, mouseData, dwFlags) {
      const input = {
        type: INPUT_MOUSE,
        u: {
          mi: {
            dx,
            dy,
            mouseData,
            dwFlags,
            time: 0,
            dwExtraInfo: REMOTE_INPUT_EXTRA_INFO,
          },
        },
      };
      SendInput(1, [input], inputSize);
    },
    sendKeyInput(vk, dwFlags) {
      const input = {
        type: INPUT_KEYBOARD,
        u: {
          ki: {
            wVk: vk,
            wScan: 0,
            dwFlags,
            time: 0,
            dwExtraInfo: REMOTE_INPUT_EXTRA_INFO,
          },
        },
      };
      SendInput(1, [input], inputSize);
    },
    getVirtualScreen() {
      return {
        x: GetSystemMetrics(SM_XVIRTUALSCREEN),
        y: GetSystemMetrics(SM_YVIRTUALSCREEN),
        width: Math.max(1, GetSystemMetrics(SM_CXVIRTUALSCREEN)),
        height: Math.max(1, GetSystemMetrics(SM_CYVIRTUALSCREEN)),
      };
    },
  };
}

function physicalPointToVirtualDesktop(
  physicalX: number,
  physicalY: number,
  virtualScreen: VirtualScreenMetrics,
): { absX: number; absY: number } {
  const vw = Math.max(1, virtualScreen.width);
  const vh = Math.max(1, virtualScreen.height);
  const absX = Math.round(((physicalX - virtualScreen.x) * 65535) / Math.max(1, vw - 1));
  const absY = Math.round(((physicalY - virtualScreen.y) * 65535) / Math.max(1, vh - 1));
  return {
    absX: Math.max(0, Math.min(65535, absX)),
    absY: Math.max(0, Math.min(65535, absY)),
  };
}

/**
 * Maps normalized [0,1] coordinates within a display's DIP bounds to physical pixels
 * using Electron's `screen.dipToScreenPoint` (fixes mixed-DPI multi-monitor offset bugs),
 * then normalizes to Win32 virtual desktop absolute coordinates [0..65535].
 */
export function mapNormalizedToVirtualDesktop(
  nx: number,
  ny: number,
  displayBounds: DisplayBounds,
  dipToPhysical: DipToPhysicalConverter,
  virtualScreen: VirtualScreenMetrics,
): { absX: number; absY: number; physicalX: number; physicalY: number } {
  const clampedX = clamp01(nx);
  const clampedY = clamp01(ny);

  // Convert display corners from DIP to physical screen coordinates so mixed-DPI monitors align accurately.
  const topLeft = dipToPhysical({ x: displayBounds.x, y: displayBounds.y });
  const bottomRight = dipToPhysical({
    x: displayBounds.x + displayBounds.width,
    y: displayBounds.y + displayBounds.height,
  });

  const physWidth = Math.max(1, bottomRight.x - topLeft.x);
  const physHeight = Math.max(1, bottomRight.y - topLeft.y);

  const physicalX = topLeft.x + clampedX * physWidth;
  const physicalY = topLeft.y + clampedY * physHeight;
  const { absX, absY } = physicalPointToVirtualDesktop(physicalX, physicalY, virtualScreen);

  return {
    absX,
    absY,
    physicalX: Math.round(physicalX),
    physicalY: Math.round(physicalY),
  };
}

export class WindowsInputDriver implements InputDriver {
  private targetDisplay: TargetDisplayInfo = {
    displayId: 'default',
    bounds: { x: 0, y: 0, width: 1920, height: 1080 },
    scaleFactor: 1,
  };
  private readonly pressedKeys = new Set<string>();
  private readonly pressedButtons = new Set<MouseButton>();
  private readonly win32: Win32Api | null;
  private lastNormalized = { x: 0.5, y: 0.5 };
  private wheelRemainderY = 0;
  private wheelRemainderX = 0;
  private lastWheelAt = 0;
  private cachedMetrics: {
    topLeftX: number;
    topLeftY: number;
    physWidth: number;
    physHeight: number;
    virtualScreen: VirtualScreenMetrics;
    expiresAt: number;
  } | null = null;

  constructor(private readonly dipToPhysical: DipToPhysicalConverter = (pt) => pt, customWin32?: Win32Api | null) {
    this.win32 = customWin32 !== undefined ? customWin32 : createWin32Api();
  }

  get isNativeActive(): boolean {
    return this.win32 !== null;
  }

  getPressedKeysSnapshot(): string[] {
    return Array.from(this.pressedKeys);
  }

  setTargetDisplay(display: TargetDisplayInfo): void {
    this.targetDisplay = display;
    this.cachedMetrics = null;
  }

  private getAbsCoords(nx: number, ny: number): { absX: number; absY: number } {
    const clampedX = clamp01(nx);
    const clampedY = clamp01(ny);
    this.lastNormalized = { x: clampedX, y: clampedY };

    const now = Date.now();
    if (!this.cachedMetrics || now >= this.cachedMetrics.expiresAt) {
      const bounds = this.targetDisplay.bounds;
      const virtualScreen = this.win32?.getVirtualScreen() ?? {
        x: bounds.x,
        y: bounds.y,
        width: Math.round(bounds.width * this.targetDisplay.scaleFactor),
        height: Math.round(bounds.height * this.targetDisplay.scaleFactor),
      };
      const topLeft = this.dipToPhysical({ x: bounds.x, y: bounds.y });
      const bottomRight = this.dipToPhysical({
        x: bounds.x + bounds.width,
        y: bounds.y + bounds.height,
      });
      this.cachedMetrics = {
        topLeftX: topLeft.x,
        topLeftY: topLeft.y,
        physWidth: Math.max(1, bottomRight.x - topLeft.x),
        physHeight: Math.max(1, bottomRight.y - topLeft.y),
        virtualScreen,
        expiresAt: now + 1000,
      };
    }

    const { topLeftX, topLeftY, physWidth, physHeight, virtualScreen } = this.cachedMetrics;
    return physicalPointToVirtualDesktop(
      topLeftX + clampedX * physWidth,
      topLeftY + clampedY * physHeight,
      virtualScreen,
    );
  }

  async moveMouse(nx: number, ny: number): Promise<void> {
    const { absX, absY } = this.getAbsCoords(nx, ny);
    this.win32?.sendMouseInput(absX, absY, 0, MOUSEEVENTF_MOVE | MOUSEEVENTF_ABSOLUTE | MOUSEEVENTF_VIRTUALDESK);
  }

  async mouseDown(button: MouseButton, nx: number, ny: number): Promise<void> {
    const { absX, absY } = this.getAbsCoords(nx, ny);
    this.pressedButtons.add(button);
    const downFlag =
      button === 'left'
        ? MOUSEEVENTF_LEFTDOWN
        : button === 'right'
          ? MOUSEEVENTF_RIGHTDOWN
          : MOUSEEVENTF_MIDDLEDOWN;

    this.win32?.sendMouseInput(
      absX,
      absY,
      0,
      MOUSEEVENTF_MOVE | MOUSEEVENTF_ABSOLUTE | MOUSEEVENTF_VIRTUALDESK | downFlag,
    );
  }

  async mouseUp(button: MouseButton, nx: number, ny: number): Promise<void> {
    const { absX, absY } = this.getAbsCoords(nx, ny);
    this.pressedButtons.delete(button);
    const upFlag =
      button === 'left'
        ? MOUSEEVENTF_LEFTUP
        : button === 'right'
          ? MOUSEEVENTF_RIGHTUP
          : MOUSEEVENTF_MIDDLEUP;

    this.win32?.sendMouseInput(
      absX,
      absY,
      0,
      MOUSEEVENTF_MOVE | MOUSEEVENTF_ABSOLUTE | MOUSEEVENTF_VIRTUALDESK | upFlag,
    );
  }

  async scroll(deltaX: number, deltaY: number): Promise<void> {
    if (!this.win32) return;
    const now = Date.now();
    if (now - this.lastWheelAt > WHEEL_IDLE_RESET_MS) {
      this.wheelRemainderY = 0;
      this.wheelRemainderX = 0;
    }
    this.lastWheelAt = now;

    // Suppress accidental diagonal cross-axis trackpad noise so vertical scroll never stalls
    const absX = Math.abs(deltaX);
    const absY = Math.abs(deltaY);
    const effectiveY = absX > absY * 1.5 ? 0 : deltaY;
    const effectiveX = absY > absX * 1.5 ? 0 : deltaX;

    // Browser deltaY > 0 scrolls down; Win32 MOUSEEVENTF_WHEEL negative scrolls down.
    // Flush crisp quarter-notch+ steps (MIN_WHEEL_UNIT_STEP = 30) and reset on direction flip to stop tail creep.
    if (effectiveY !== 0) {
      const deltaUnitsY = (-effectiveY * TRACKPAD_SCROLL_GAIN * WHEEL_DELTA) / 100;
      if (this.wheelRemainderY !== 0 && Math.sign(this.wheelRemainderY) !== Math.sign(deltaUnitsY)) {
        this.wheelRemainderY = 0;
      }
      const scaledY = deltaUnitsY + this.wheelRemainderY;
      if (Math.abs(scaledY) >= MIN_WHEEL_UNIT_STEP) {
        const wheelAmount = Math.trunc(scaledY);
        this.wheelRemainderY = scaledY - wheelAmount;
        this.win32.sendMouseInput(0, 0, wheelAmount >>> 0, MOUSEEVENTF_WHEEL);
      } else {
        this.wheelRemainderY = scaledY;
      }
    }

    if (effectiveX !== 0) {
      const deltaUnitsX = (effectiveX * TRACKPAD_SCROLL_GAIN * WHEEL_DELTA) / 100;
      if (this.wheelRemainderX !== 0 && Math.sign(this.wheelRemainderX) !== Math.sign(deltaUnitsX)) {
        this.wheelRemainderX = 0;
      }
      const scaledX = deltaUnitsX + this.wheelRemainderX;
      if (Math.abs(scaledX) >= MIN_WHEEL_UNIT_STEP) {
        const hWheelAmount = Math.trunc(scaledX);
        this.wheelRemainderX = scaledX - hWheelAmount;
        this.win32.sendMouseInput(0, 0, hWheelAmount >>> 0, MOUSEEVENTF_HWHEEL);
      } else {
        this.wheelRemainderX = scaledX;
      }
    }
  }

  async keyDown(code: string): Promise<void> {
    const spec = mapBrowserCodeToWindowsVK(code);
    if (!spec) return;
    this.pressedKeys.add(code);
    const flags = spec.extended ? KEYEVENTF_EXTENDEDKEY : 0;
    this.win32?.sendKeyInput(spec.vk, flags);
  }

  async keyUp(code: string): Promise<void> {
    const spec = mapBrowserCodeToWindowsVK(code);
    this.pressedKeys.delete(code);
    if (!spec) return;
    const flags = KEYEVENTF_KEYUP | (spec.extended ? KEYEVENTF_EXTENDEDKEY : 0);
    this.win32?.sendKeyInput(spec.vk, flags);
  }

  async releaseAllKeys(): Promise<void> {
    const keys = Array.from(this.pressedKeys);
    for (const code of keys) {
      await this.keyUp(code);
    }
    const buttons = Array.from(this.pressedButtons);
    for (const btn of buttons) {
      await this.mouseUp(btn, this.lastNormalized.x, this.lastNormalized.y);
    }
  }
}
