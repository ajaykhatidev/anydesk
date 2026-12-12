import { isValidRemoteInputEvent, type ControlState, type RemoteInputEvent } from '@anydesk/shared';
import type { InputDriver } from '../input/InputDriver';

export interface ControlSessionInfo {
  state: ControlState;
  activeControllerId: string | null;
  pendingControllerId: string | null;
  pendingControllerName: string | null;
}

export class ControlGuard {
  private state: ControlState = 'idle';
  private activeControllerId: string | null = null;
  private pendingControllerId: string | null = null;
  private pendingControllerName: string | null = null;

  constructor(
    private readonly driver: InputDriver,
    private readonly onStateChange?: (info: ControlSessionInfo) => void,
    private readonly onClipboardSet?: (text: string) => void | Promise<void>,
  ) {}

  getSessionInfo(): ControlSessionInfo {
    return {
      state: this.state,
      activeControllerId: this.activeControllerId,
      pendingControllerId: this.pendingControllerId,
      pendingControllerName: this.pendingControllerName,
    };
  }

  registerIncomingRequest(controllerId: string, controllerName: string): boolean {
    if (this.state === 'granted' && this.activeControllerId !== controllerId) {
      return false;
    }
    this.state = 'pending';
    this.pendingControllerId = controllerId;
    this.pendingControllerName = controllerName;
    this.emitState();
    return true;
  }

  grant(controllerId: string): boolean {
    if (this.pendingControllerId && this.pendingControllerId !== controllerId) {
      return false;
    }
    this.state = 'granted';
    this.activeControllerId = controllerId;
    this.pendingControllerId = null;
    this.pendingControllerName = null;
    this.emitState();
    return true;
  }

  deny(controllerId: string): void {
    if (this.pendingControllerId === controllerId) {
      this.pendingControllerId = null;
      this.pendingControllerName = null;
      this.state = this.activeControllerId ? 'granted' : 'idle';
      this.emitState();
    }
  }

  async revoke(): Promise<string | null> {
    const previous = this.activeControllerId ?? this.pendingControllerId;
    this.state = 'idle';
    this.activeControllerId = null;
    this.pendingControllerId = null;
    this.pendingControllerName = null;
    await this.driver.releaseAllKeys();
    this.emitState();
    return previous;
  }

  async handleInput(senderId: string, rawEvent: unknown): Promise<boolean> {
    if (this.state !== 'granted' || !this.activeControllerId || senderId !== this.activeControllerId) {
      return false;
    }
    if (!isValidRemoteInputEvent(rawEvent)) {
      return false;
    }

    await this.dispatchEvent(rawEvent);
    return true;
  }

  private async dispatchEvent(event: RemoteInputEvent): Promise<void> {
    switch (event.type) {
      case 'mouse_move':
        await this.driver.moveMouse(event.x, event.y);
        break;
      case 'mouse_down':
        await this.driver.mouseDown(event.button, event.x, event.y);
        break;
      case 'mouse_up':
        await this.driver.mouseUp(event.button, event.x, event.y);
        break;
      case 'mouse_wheel':
        await this.driver.scroll(event.deltaX, event.deltaY);
        break;
      case 'key_down':
        await this.driver.keyDown(event.code);
        break;
      case 'key_up':
        await this.driver.keyUp(event.code);
        break;
      case 'release_all_keys':
        await this.driver.releaseAllKeys();
        break;
      case 'clipboard_set':
        await this.onClipboardSet?.(event.text);
        break;
    }
  }

  private emitState(): void {
    this.onStateChange?.(this.getSessionInfo());
  }
}
