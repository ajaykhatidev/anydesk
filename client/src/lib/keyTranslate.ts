export interface TranslatedKey {
  code: string;
  key: string;
}

const PREVENT_DEFAULT_CODES = new Set([
  'Tab',
  'Space',
  'Backspace',
  'ArrowUp',
  'ArrowDown',
  'ArrowLeft',
  'ArrowRight',
  'Home',
  'End',
  'PageUp',
  'PageDown',
  'Insert',
  'Delete',
  'ContextMenu',
  'F1',
  'F3',
  'F5',
  'F6',
  'F7',
  'F10',
  'F11',
  'F12',
]);

export function isMacClient(): boolean {
  if (typeof navigator === 'undefined') return false;
  return /Mac|iPhone|iPad|iPod/i.test(navigator.platform || navigator.userAgent);
}

export function translateKeyForHost(
  code: string,
  key: string,
  mapCmdCtrl: boolean,
  hostPlatform?: string,
): TranslatedKey {
  if (mapCmdCtrl) {
    if (hostPlatform === 'darwin') {
      if (code === 'ControlLeft') return { code: 'MetaLeft', key: 'Meta' };
      if (code === 'ControlRight') return { code: 'MetaRight', key: 'Meta' };
    } else {
      if (code === 'MetaLeft') return { code: 'ControlLeft', key: 'Control' };
      if (code === 'MetaRight') return { code: 'ControlRight', key: 'Control' };
    }
  }
  return { code, key };
}

export function translateKeyForWindows(
  code: string,
  key: string,
  mapMacCmdToCtrl: boolean,
): TranslatedKey {
  return translateKeyForHost(code, key, mapMacCmdToCtrl, 'win32');
}

export function shouldPreventBrowserDefault(code: string, ctrlOrMeta: boolean): boolean {
  if (PREVENT_DEFAULT_CODES.has(code)) return true;
  if (ctrlOrMeta && ['KeyA', 'KeyC', 'KeyV', 'KeyX', 'KeyZ', 'KeyY', 'KeyF', 'KeyS', 'KeyP', 'KeyR', 'KeyL'].includes(code)) {
    return true;
  }
  return false;
}
