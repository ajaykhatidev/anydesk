export interface MacKeySpec {
  vk: number;
  modifierFlag?: number;
}

// Apple Carbon / Quartz Virtual Keycodes (kVK_ANSI_* & function/modifier keys)
export const kCGEventFlagMaskAlphaShift = 0x00010000;
export const kCGEventFlagMaskShift = 0x00020000;
export const kCGEventFlagMaskControl = 0x00040000;
export const kCGEventFlagMaskAlternate = 0x00080000;
export const kCGEventFlagMaskCommand = 0x00100000;

const MAC_KEY_CODE_MAP: Record<string, MacKeySpec> = {
  // Letters
  KeyA: { vk: 0x00 },
  KeyS: { vk: 0x01 },
  KeyD: { vk: 0x02 },
  KeyF: { vk: 0x03 },
  KeyH: { vk: 0x04 },
  KeyG: { vk: 0x05 },
  KeyZ: { vk: 0x06 },
  KeyX: { vk: 0x07 },
  KeyC: { vk: 0x08 },
  KeyV: { vk: 0x09 },
  KeyB: { vk: 0x0b },
  KeyQ: { vk: 0x0c },
  KeyW: { vk: 0x0d },
  KeyE: { vk: 0x0e },
  KeyR: { vk: 0x0f },
  KeyY: { vk: 0x10 },
  KeyT: { vk: 0x11 },
  KeyO: { vk: 0x1f },
  KeyU: { vk: 0x20 },
  KeyI: { vk: 0x22 },
  KeyP: { vk: 0x23 },
  KeyL: { vk: 0x25 },
  KeyJ: { vk: 0x26 },
  KeyK: { vk: 0x28 },
  KeyN: { vk: 0x2d },
  KeyM: { vk: 0x2e },

  // Digits
  Digit1: { vk: 0x12 },
  Digit2: { vk: 0x13 },
  Digit3: { vk: 0x14 },
  Digit4: { vk: 0x15 },
  Digit6: { vk: 0x16 },
  Digit5: { vk: 0x17 },
  Digit9: { vk: 0x19 },
  Digit7: { vk: 0x1a },
  Digit8: { vk: 0x1c },
  Digit0: { vk: 0x1d },

  // Punctuation / ANSI symbols
  Equal: { vk: 0x18 },
  Minus: { vk: 0x1b },
  BracketRight: { vk: 0x1e },
  BracketLeft: { vk: 0x21 },
  Quote: { vk: 0x27 },
  Semicolon: { vk: 0x29 },
  Backslash: { vk: 0x2a },
  Comma: { vk: 0x2b },
  Slash: { vk: 0x2c },
  Period: { vk: 0x2f },
  Backquote: { vk: 0x32 },

  // Control & whitespace
  Enter: { vk: 0x24 },
  Tab: { vk: 0x30 },
  Space: { vk: 0x31 },
  Backspace: { vk: 0x33 },
  Escape: { vk: 0x35 },
  Delete: { vk: 0x75 },
  Insert: { vk: 0x72 }, // Help / Insert

  // Modifiers
  MetaLeft: { vk: 0x37, modifierFlag: kCGEventFlagMaskCommand },
  MetaRight: { vk: 0x36, modifierFlag: kCGEventFlagMaskCommand },
  ShiftLeft: { vk: 0x38, modifierFlag: kCGEventFlagMaskShift },
  ShiftRight: { vk: 0x3c, modifierFlag: kCGEventFlagMaskShift },
  CapsLock: { vk: 0x39, modifierFlag: kCGEventFlagMaskAlphaShift },
  AltLeft: { vk: 0x3a, modifierFlag: kCGEventFlagMaskAlternate },
  AltRight: { vk: 0x3d, modifierFlag: kCGEventFlagMaskAlternate },
  ControlLeft: { vk: 0x3b, modifierFlag: kCGEventFlagMaskControl },
  ControlRight: { vk: 0x3e, modifierFlag: kCGEventFlagMaskControl },

  // Navigation
  Home: { vk: 0x73 },
  PageUp: { vk: 0x74 },
  End: { vk: 0x77 },
  PageDown: { vk: 0x79 },
  ArrowLeft: { vk: 0x7b },
  ArrowRight: { vk: 0x7c },
  ArrowDown: { vk: 0x7d },
  ArrowUp: { vk: 0x7e },

  // Function keys
  F1: { vk: 0x7a },
  F2: { vk: 0x78 },
  F3: { vk: 0x63 },
  F4: { vk: 0x76 },
  F5: { vk: 0x60 },
  F6: { vk: 0x61 },
  F7: { vk: 0x62 },
  F8: { vk: 0x64 },
  F9: { vk: 0x65 },
  F10: { vk: 0x6d },
  F11: { vk: 0x67 },
  F12: { vk: 0x6f },

  // Numpad
  NumpadDecimal: { vk: 0x41 },
  NumpadMultiply: { vk: 0x43 },
  NumpadAdd: { vk: 0x45 },
  NumLock: { vk: 0x47 },
  NumpadDivide: { vk: 0x4b },
  NumpadEnter: { vk: 0x4c },
  NumpadSubtract: { vk: 0x4e },
  Numpad0: { vk: 0x52 },
  Numpad1: { vk: 0x53 },
  Numpad2: { vk: 0x54 },
  Numpad3: { vk: 0x55 },
  Numpad4: { vk: 0x56 },
  Numpad5: { vk: 0x57 },
  Numpad6: { vk: 0x58 },
  Numpad7: { vk: 0x59 },
  Numpad8: { vk: 0x5b },
  Numpad9: { vk: 0x5c },
};

export function mapBrowserCodeToMacVK(code: string): MacKeySpec | null {
  return MAC_KEY_CODE_MAP[code] ?? null;
}
