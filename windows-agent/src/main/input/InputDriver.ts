import type { MouseButton } from '@anydesk/shared';

export interface DisplayBounds {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface TargetDisplayInfo {
  displayId: string;
  bounds: DisplayBounds;
  scaleFactor: number;
}

export interface InputDriver {
  readonly isNativeActive: boolean;
  setTargetDisplay(display: TargetDisplayInfo): void;
  moveMouse(nx: number, ny: number): Promise<void>;
  mouseDown(button: MouseButton, nx: number, ny: number): Promise<void>;
  mouseUp(button: MouseButton, nx: number, ny: number): Promise<void>;
  scroll(deltaX: number, deltaY: number): Promise<void>;
  keyDown(code: string): Promise<void>;
  keyUp(code: string): Promise<void>;
  releaseAllKeys(): Promise<void>;
}
