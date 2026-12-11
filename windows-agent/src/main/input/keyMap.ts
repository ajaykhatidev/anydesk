export interface WindowsKeySpec {
  vk: number;
  extended?: boolean;
}

const KEY_CODE_MAP: Record<string, WindowsKeySpec> = {
  // Letters
  KeyA: { vk: 0x41 },
  KeyB: { vk: 0x42 },
  KeyC: { vk: 0x43 },
  KeyD: { vk: 0x44 },
  KeyE: { vk: 0x45 },
  KeyF: { vk: 0x46 },
  KeyG: { vk: 0x47 },
  KeyH: { vk: 0x48 },
  KeyI: { vk: 0x49 },
  KeyJ: { vk: 0x4a },
  KeyK: { vk: 0x4b },
  KeyL: { vk: 0x4c },
  KeyM: { vk: 0x4d },
  KeyN: { vk: 0x4e },
  KeyO: { vk: 0x4f },
  KeyP: { vk: 0x50 },
  KeyQ: { vk: 0x51 },
  KeyR: { vk: 0x52 },
  KeyS: { vk: 0x53 },
  KeyT: { vk: 0x54 },
  KeyU: { vk: 0x55 },
  KeyV: { vk: 0x56 },
  KeyW: { vk: 0x57 },
  KeyX: { vk: 0x58 },
  KeyY: { vk: 0x59 },
  KeyZ: { vk: 0x5a },

  // Top-row digits
  Digit0: { vk: 0x30 },
  Digit1: { vk: 0x31 },
  Digit2: { vk: 0x32 },
  Digit3: { vk: 0x33 },
  Digit4: { vk: 0x34 },
  Digit5: { vk: 0x35 },
  Digit6: { vk: 0x36 },
  Digit7: { vk: 0x37 },
  Digit8: { vk: 0x38 },
  Digit9: { vk: 0x39 },

  // Function keys
  F1: { vk: 0x70 },
  F2: { vk: 0x71 },
  F3: { vk: 0x72 },
  F4: { vk: 0x73 },
  F5: { vk: 0x74 },
  F6: { vk: 0x75 },
  F7: { vk: 0x76 },
  F8: { vk: 0x77 },
  F9: { vk: 0x78 },
  F10: { vk: 0x79 },
  F11: { vk: 0x7a },
  F12: { vk: 0x7b },

  // Control & whitespace
  Backspace: { vk: 0x08 },
  Tab: { vk: 0x09 },
  Enter: { vk: 0x0d },
  Escape: { vk: 0x1b },
  Space: { vk: 0x20 },
  CapsLock: { vk: 0x14 },
  PrintScreen: { vk: 0x2c, extended: true },
  ScrollLock: { vk: 0x91 },
  Pause: { vk: 0x13 },

  // Modifiers (distinguish left/right)
  ShiftLeft: { vk: 0xa0 },
  ShiftRight: { vk: 0xa1 },
  ControlLeft: { vk: 0xa2 },
  ControlRight: { vk: 0xa3, extended: true },
  AltLeft: { vk: 0xa4 },
  AltRight: { vk: 0xa5, extended: true },
  MetaLeft: { vk: 0x5b, extended: true },
  MetaRight: { vk: 0x5c, extended: true },
  ContextMenu: { vk: 0x5d, extended: true },

  // Navigation (extended keys on Windows)
  Insert: { vk: 0x2d, extended: true },
  Delete: { vk: 0x2e, extended: true },
  Home: { vk: 0x24, extended: true },
  End: { vk: 0x23, extended: true },
  PageUp: { vk: 0x21, extended: true },
  PageDown: { vk: 0x22, extended: true },
  ArrowLeft: { vk: 0x25, extended: true },
  ArrowUp: { vk: 0x26, extended: true },
  ArrowRight: { vk: 0x27, extended: true },
  ArrowDown: { vk: 0x28, extended: true },

  // Numpad
  NumLock: { vk: 0x90, extended: true },
  Numpad0: { vk: 0x60 },
  Numpad1: { vk: 0x61 },
  Numpad2: { vk: 0x62 },
  Numpad3: { vk: 0x63 },
  Numpad4: { vk: 0x64 },
  Numpad5: { vk: 0x65 },
  Numpad6: { vk: 0x66 },
  Numpad7: { vk: 0x67 },
  Numpad8: { vk: 0x68 },
  Numpad9: { vk: 0x69 },
  NumpadMultiply: { vk: 0x6a },
  NumpadAdd: { vk: 0x6b },
  NumpadSubtract: { vk: 0x6d },
  NumpadDecimal: { vk: 0x6e },
  NumpadDivide: { vk: 0x6f, extended: true },
  NumpadEnter: { vk: 0x0d, extended: true },

  // Punctuation / OEM (US layout)
  Semicolon: { vk: 0xba },
  Equal: { vk: 0xbb },
  Comma: { vk: 0xbc },
  Minus: { vk: 0xbd },
  Period: { vk: 0xbe },
  Slash: { vk: 0xbf },
  Backquote: { vk: 0xc0 },
  BracketLeft: { vk: 0xdb },
  Backslash: { vk: 0xdc },
  BracketRight: { vk: 0xdd },
  Quote: { vk: 0xde },
  IntlBackslash: { vk: 0xe2 },
};

export function mapBrowserCodeToWindowsVK(code: string): WindowsKeySpec | null {
  return KEY_CODE_MAP[code] ?? null;
}
