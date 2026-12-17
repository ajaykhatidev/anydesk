import { clamp01, type MouseButton } from '@anydesk/shared';
import type { DisplayBounds, InputDriver, TargetDisplayInfo } from './InputDriver';
import { mapBrowserCodeToMacVK } from './macKeyMap';

interface MacQuartzApi {
  postMouseEvent: (mouseType: number, x: number, y: number, mouseButton: number, flags: number) => void;
  postScrollEvent: (deltaY: number, deltaX: number) => void;
  postKeyboardEvent: (vk: number, keyDown: boolean, flags: number) => void;
}

const kCGHIDEventTap = 0;

// CGEventType constants
const kCGEventLeftMouseDown = 1;
const kCGEventLeftMouseUp = 2;
const kCGEventRightMouseDown = 3;
const kCGEventRightMouseUp = 4;
const kCGEventMouseMoved = 5;
const kCGEventLeftMouseDragged = 6;
const kCGEventRightMouseDragged = 7;
const kCGEventOtherMouseDown = 25;
const kCGEventOtherMouseUp = 26;
const kCGEventOtherMouseDragged = 27;

// CGMouseButton constants
const kCGMouseButtonLeft = 0;
const kCGMouseButtonRight = 1;
const kCGMouseButtonCenter = 2;

const kCGScrollEventUnitPixel = 0;
const kCGEventSourceUserData = 42;
export const REMOTE_INPUT_USER_DATA = 0x414e5944;

function createMacQuartzApi(): MacQuartzApi | null {
  if (process.platform !== 'darwin') {
    return null;
  }

  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const koffi = require('koffi');
  const cg = koffi.load('/System/Library/Frameworks/CoreGraphics.framework/CoreGraphics');

  const CGPoint = koffi.struct('CGPoint', {
    x: 'double',
    y: 'double',
  });

  const CGEventCreateMouseEvent = cg.func(
    'void *CGEventCreateMouseEvent(void *source, uint32 mouseType, CGPoint mouseCursorPosition, uint32 mouseButton)',
  );
  const CGEventCreateScrollWheelEvent = cg.func(
    'void *CGEventCreateScrollWheelEvent(void *source, uint32 units, uint32 wheelCount, int32 wheel1, int32 wheel2)',
  );
  const CGEventCreateKeyboardEvent = cg.func(
    'void *CGEventCreateKeyboardEvent(void *source, uint16 virtualKey, bool keyDown)',
  );
  const CGEventSetFlags = cg.func('void CGEventSetFlags(void *event, uint64 flags)');
  const CGEventSetIntegerValueField = cg.func(
    'void CGEventSetIntegerValueField(void *event, uint32 field, int64 value)',
  );
  const CGEventPost = cg.func('void CGEventPost(uint32 tap, void *event)');
  const CFRelease = cg.func('void CFRelease(void *cf)');

  return {
    postMouseEvent(mouseType, x, y, mouseButton, flags) {
      const ev = CGEventCreateMouseEvent(null, mouseType, { x, y }, mouseButton);
      if (!ev) return;
      CGEventSetIntegerValueField(ev, kCGEventSourceUserData, REMOTE_INPUT_USER_DATA);
      if (flags !== 0) {
        CGEventSetFlags(ev, flags);
      }
      CGEventPost(kCGHIDEventTap, ev);
      CFRelease(ev);
    },
    postScrollEvent(deltaY, deltaX) {
      const ev = CGEventCreateScrollWheelEvent(null, kCGScrollEventUnitPixel, 2, deltaY, deltaX);
      if (!ev) return;
      CGEventSetIntegerValueField(ev, kCGEventSourceUserData, REMOTE_INPUT_USER_DATA);
      CGEventPost(kCGHIDEventTap, ev);
      CFRelease(ev);
    },
    postKeyboardEvent(vk, keyDown, flags) {
      const ev = CGEventCreateKeyboardEvent(null, vk, keyDown);
      if (!ev) return;
      CGEventSetIntegerValueField(ev, kCGEventSourceUserData, REMOTE_INPUT_USER_DATA);
      CGEventSetFlags(ev, flags);
      CGEventPost(kCGHIDEventTap, ev);
      CFRelease(ev);
    },
  };
}

/**
 * Apple Quartz mouse coordinates operate in global logical display points (DIP),
 * matching Electron's `display.bounds` across Retina and multi-display setups.
 */
export function mapNormalizedToMacPoint(
  nx: number,
  ny: number,
  displayBounds: DisplayBounds,
): { x: number; y: number } {
  return {
    x: displayBounds.x + clamp01(nx) * displayBounds.width,
    y: displayBounds.y + clamp01(ny) * displayBounds.height,
  };
}

export class MacInputDriver implements InputDriver {
  private targetDisplay: TargetDisplayInfo = {
    displayId: 'default',
    bounds: { x: 0, y: 0, width: 1440, height: 900 },
    scaleFactor: 2,
  };
  private readonly pressedKeys = new Set<string>();
  private readonly pressedButtons = new Set<MouseButton>();
  private readonly quartz: MacQuartzApi | null;
  private lastNormalized = { x: 0.5, y: 0.5 };

  constructor(customQuartz?: MacQuartzApi | null) {
    this.quartz = customQuartz !== undefined ? customQuartz : createMacQuartzApi();
  }

  get isNativeActive(): boolean {
    return this.quartz !== null;
  }

  getPressedKeysSnapshot(): string[] {
    return Array.from(this.pressedKeys);
  }

  setTargetDisplay(display: TargetDisplayInfo): void {
    this.targetDisplay = display;
  }

  private getActiveModifierMask(): number {
    let mask = 0;
    for (const code of this.pressedKeys) {
      const spec = mapBrowserCodeToMacVK(code);
      if (spec?.modifierFlag) {
        mask |= spec.modifierFlag;
      }
    }
    return mask;
  }

  private toPoint(nx: number, ny: number): { x: number; y: number } {
    this.lastNormalized = { x: clamp01(nx), y: clamp01(ny) };
    return mapNormalizedToMacPoint(nx, ny, this.targetDisplay.bounds);
  }

  async moveMouse(nx: number, ny: number): Promise<void> {
    const pt = this.toPoint(nx, ny);
    let mouseType = kCGEventMouseMoved;
    let mouseButton = kCGMouseButtonLeft;

    if (this.pressedButtons.has('left')) {
      mouseType = kCGEventLeftMouseDragged;
      mouseButton = kCGMouseButtonLeft;
    } else if (this.pressedButtons.has('right')) {
      mouseType = kCGEventRightMouseDragged;
      mouseButton = kCGMouseButtonRight;
    } else if (this.pressedButtons.has('middle')) {
      mouseType = kCGEventOtherMouseDragged;
      mouseButton = kCGMouseButtonCenter;
    }

    this.quartz?.postMouseEvent(mouseType, pt.x, pt.y, mouseButton, this.getActiveModifierMask());
  }

  async mouseDown(button: MouseButton, nx: number, ny: number): Promise<void> {
    const pt = this.toPoint(nx, ny);
    this.pressedButtons.add(button);

    const mouseType =
      button === 'left'
        ? kCGEventLeftMouseDown
        : button === 'right'
          ? kCGEventRightMouseDown
          : kCGEventOtherMouseDown;
    const mouseButton =
      button === 'left'
        ? kCGMouseButtonLeft
        : button === 'right'
          ? kCGMouseButtonRight
          : kCGMouseButtonCenter;

    this.quartz?.postMouseEvent(mouseType, pt.x, pt.y, mouseButton, this.getActiveModifierMask());
  }

  async mouseUp(button: MouseButton, nx: number, ny: number): Promise<void> {
    const pt = this.toPoint(nx, ny);
    this.pressedButtons.delete(button);

    const mouseType =
      button === 'left'
        ? kCGEventLeftMouseUp
        : button === 'right'
          ? kCGEventRightMouseUp
          : kCGEventOtherMouseUp;
    const mouseButton =
      button === 'left'
        ? kCGMouseButtonLeft
        : button === 'right'
          ? kCGMouseButtonRight
          : kCGMouseButtonCenter;

    this.quartz?.postMouseEvent(mouseType, pt.x, pt.y, mouseButton, this.getActiveModifierMask());
  }

  async scroll(deltaX: number, deltaY: number): Promise<void> {
    if (!this.quartz) return;
    // Invert browser deltaY/deltaX so positive browser scroll-down scrolls macOS content down
    const py = Math.round(-deltaY);
    const px = Math.round(-deltaX);
    if (py !== 0 || px !== 0) {
      this.quartz.postScrollEvent(py, px);
    }
  }

  async keyDown(code: string): Promise<void> {
    const spec = mapBrowserCodeToMacVK(code);
    if (!spec) return;
    this.pressedKeys.add(code);
    this.quartz?.postKeyboardEvent(spec.vk, true, this.getActiveModifierMask());
  }

  async keyUp(code: string): Promise<void> {
    const spec = mapBrowserCodeToMacVK(code);
    this.pressedKeys.delete(code);
    if (!spec) return;
    this.quartz?.postKeyboardEvent(spec.vk, false, this.getActiveModifierMask());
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
