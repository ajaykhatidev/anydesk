export interface VirtualDisplaySession {
  physicalDeviceName: string;
  virtualDeviceName: string;
  virtualWidth: number;
  virtualHeight: number;
  physicalMovedX: number;
  physicalMovedY: number;
  physicalWidth: number;
  physicalHeight: number;
}

export interface VirtualDisplayDiagnostics {
  available: boolean;
  lastError: string | null;
  devices: Array<{
    name: string;
    desc: string;
    attached: boolean;
    primary: boolean;
    isVirtual: boolean;
  }>;
}

export interface VirtualDisplayController {
  isAvailable(): boolean;
  getDiagnostics(): VirtualDisplayDiagnostics;
  activate(preferredWidth: number, preferredHeight: number): VirtualDisplaySession | null;
  restore(): boolean;
  clipCursorToPrimary(width: number, height: number): void;
  releaseCursorClip(): void;
  moveUserWindowsToPrimary(width: number, height: number, ownPid: number): void;
  restoreMovedWindows(): void;
}

interface EnumeratedDisplay {
  deviceName: string;
  deviceString: string;
  stateFlags: number;
  deviceId: string;
}

function readUtf16Z(buf: Buffer, byteOffset: number, maxChars: number): string {
  const slice = buf.subarray(byteOffset, byteOffset + maxChars * 2);
  const decoded = slice.toString('utf16le');
  const nul = decoded.indexOf('\0');
  return nul >= 0 ? decoded.slice(0, nul) : decoded;
}

export function isVirtualDisplayAdapter(deviceString: string, deviceId: string): boolean {
  const combined = `${deviceString} ${deviceId}`.toLowerCase();
  return (
    combined.includes('mttvdd') ||
    combined.includes('virtual display') ||
    combined.includes('iddsample') ||
    combined.includes('sudovda')
  );
}

export function createNoopVirtualDisplayController(): VirtualDisplayController {
  return {
    isAvailable: () => false,
    getDiagnostics: () => ({ available: false, lastError: null, devices: [] }),
    activate: () => null,
    restore: () => false,
    clipCursorToPrimary: () => undefined,
    releaseCursorClip: () => undefined,
    moveUserWindowsToPrimary: () => undefined,
    restoreMovedWindows: () => undefined,
  };
}

let cachedWin32VirtualDisplayController: VirtualDisplayController | null = null;

export function createWin32VirtualDisplayController(): VirtualDisplayController {
  if (process.platform !== 'win32') {
    return createNoopVirtualDisplayController();
  }
  if (cachedWin32VirtualDisplayController) {
    return cachedWin32VirtualDisplayController;
  }

  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const koffi = require('koffi');
  const user32 = koffi.load('user32.dll');

  const DISPLAY_DEVICE_ATTACHED_TO_DESKTOP = 0x00000001;
  const DISPLAY_DEVICE_PRIMARY_DEVICE = 0x00000004;
  const ENUM_CURRENT_SETTINGS = 0xffffffff;
  const ENUM_REGISTRY_SETTINGS = 0xfffffffe;
  const CDS_UPDATEREGISTRY = 0x00000001;
  const CDS_SET_PRIMARY = 0x00000010;
  const CDS_NORESET = 0x10000000;
  const DISP_CHANGE_SUCCESSFUL = 0;

  const DM_POSITION = 0x00000020;
  const DM_BITSPERPEL = 0x00040000;
  const DM_PELSWIDTH = 0x00080000;
  const DM_PELSHEIGHT = 0x00100000;
  const DM_DISPLAYFREQUENCY = 0x00400000;

  const DEVMODE_BYTES = 220;
  const DISPLAY_DEVICE_BYTES = 840;

  const GWL_EXSTYLE = -20;
  const WS_EX_TOOLWINDOW = 0x00000080;
  const SWP_NOZORDER = 0x0004;
  const SWP_NOACTIVATE = 0x0010;
  const SWP_ASYNCWINDOWPOS = 0x4000;

  const RECT = koffi.struct('VDD_RECT', {
    left: 'int32',
    top: 'int32',
    right: 'int32',
    bottom: 'int32',
  });

  const EnumWindowsProc = koffi.proto('bool __stdcall VddEnumWindowsProc(void *hwnd, intptr_t lParam)');

  const EnumDisplayDevicesW = user32.func(
    'bool __stdcall EnumDisplayDevicesW(const char16 *lpDevice, uint32 iDevNum, void *lpDisplayDevice, uint32 dwFlags)',
  );
  const EnumDisplaySettingsW = user32.func(
    'bool __stdcall EnumDisplaySettingsW(const char16 *lpszDeviceName, uint32 iModeNum, void *lpDevMode)',
  );
  const ChangeDisplaySettingsExW = user32.func(
    'int32 __stdcall ChangeDisplaySettingsExW(const char16 *lpszDeviceName, void *lpDevMode, void *hwnd, uint32 dwflags, void *lParam)',
  );
  const ClipCursor = user32.func('bool __stdcall ClipCursor(VDD_RECT *lpRect)');
  const EnumWindows = user32.func('bool __stdcall EnumWindows(VddEnumWindowsProc *lpEnumFunc, intptr_t lParam)');
  const IsWindowVisible = user32.func('bool __stdcall IsWindowVisible(void *hWnd)');
  const IsIconic = user32.func('bool __stdcall IsIconic(void *hWnd)');
  const GetWindowRect = user32.func('bool __stdcall GetWindowRect(void *hWnd, _Out_ VDD_RECT *lpRect)');
  const GetWindowLongW = user32.func('int32 __stdcall GetWindowLongW(void *hWnd, int32 nIndex)');
  const GetWindowThreadProcessId = user32.func(
    'uint32 __stdcall GetWindowThreadProcessId(void *hWnd, _Out_ uint32 *lpdwProcessId)',
  );
  const SetWindowPos = user32.func(
    'bool __stdcall SetWindowPos(void *hWnd, intptr_t hWndInsertAfter, int32 X, int32 Y, int32 cx, int32 cy, uint32 uFlags)',
  );

  let activeSession: VirtualDisplaySession | null = null;
  let lastError: string | null = null;
  const movedWindows: Array<{ hwnd: unknown; left: number; top: number; width: number; height: number }> = [];

  const listDisplayDevices = (): EnumeratedDisplay[] => {
    const out: EnumeratedDisplay[] = [];
    const dd = Buffer.alloc(DISPLAY_DEVICE_BYTES);
    for (let i = 0; i < 32; i += 1) {
      dd.fill(0);
      dd.writeUInt32LE(DISPLAY_DEVICE_BYTES, 0);
      if (!EnumDisplayDevicesW(null, i, dd, 0)) break;
      const deviceName = readUtf16Z(dd, 4, 32);
      const deviceString = readUtf16Z(dd, 68, 128);
      const stateFlags = dd.readUInt32LE(324);
      const deviceId = readUtf16Z(dd, 328, 128);
      if (deviceName) {
        out.push({ deviceName, deviceString, stateFlags, deviceId });
      }
    }
    return out;
  };

  const readCurrentDevMode = (deviceName: string): Buffer | null => {
    const dm = Buffer.alloc(DEVMODE_BYTES);
    dm.writeUInt16LE(DEVMODE_BYTES, 68);
    if (!EnumDisplaySettingsW(deviceName, ENUM_CURRENT_SETTINGS >>> 0, dm)) {
      return null;
    }
    return dm;
  };

  const pickModeForVirtual = (deviceName: string, targetW: number, targetH: number): Buffer => {
    let exactMatch: Buffer | null = null;
    let bestFallback: Buffer | null = null;
    let bestArea = 0;
    const probe = Buffer.alloc(DEVMODE_BYTES);

    for (let idx = 0; idx < 256; idx += 1) {
      probe.fill(0);
      probe.writeUInt16LE(DEVMODE_BYTES, 68);
      if (!EnumDisplaySettingsW(deviceName, idx, probe)) break;
      const w = probe.readUInt32LE(172);
      const h = probe.readUInt32LE(176);
      const bpp = probe.readUInt32LE(168);
      const freq = probe.readUInt32LE(184);
      if (bpp < 32 || w <= 0 || h <= 0) continue;

      if (w === targetW && h === targetH) {
        if (!exactMatch || (freq <= 60 && freq > exactMatch.readUInt32LE(184))) {
          exactMatch = Buffer.from(probe);
        }
      }

      const area = w * h;
      if (area > bestArea && w <= Math.max(targetW, 1920) && h <= Math.max(targetH, 1080) && freq <= 60) {
        bestArea = area;
        bestFallback = Buffer.from(probe);
      } else if (!bestFallback) {
        bestFallback = Buffer.from(probe);
      }
    }

    if (exactMatch ?? bestFallback) {
      return (exactMatch ?? bestFallback)!;
    }

    // Fallback: try registry mode or synthesize standard 1920x1080@60Hz (or physical size) when detached
    probe.fill(0);
    probe.writeUInt16LE(DEVMODE_BYTES, 68);
    if (
      EnumDisplaySettingsW(deviceName, ENUM_REGISTRY_SETTINGS >>> 0, probe) &&
      probe.readUInt32LE(172) > 0 &&
      probe.readUInt32LE(176) > 0
    ) {
      return Buffer.from(probe);
    }

    const synthetic = Buffer.alloc(DEVMODE_BYTES);
    synthetic.writeUInt16LE(DEVMODE_BYTES, 68);
    synthetic.writeUInt32LE(32, 168);
    synthetic.writeUInt32LE(targetW > 0 ? targetW : 1920, 172);
    synthetic.writeUInt32LE(targetH > 0 ? targetH : 1080, 176);
    synthetic.writeUInt32LE(60, 184);
    return synthetic;
  };

  const isAvailable = (): boolean => {
    return listDisplayDevices().some((d) => isVirtualDisplayAdapter(d.deviceString, d.deviceId));
  };

  const getDiagnostics = (): VirtualDisplayDiagnostics => {
    const devices = listDisplayDevices().map((d) => ({
      name: d.deviceName,
      desc: d.deviceString || d.deviceId,
      attached: (d.stateFlags & DISPLAY_DEVICE_ATTACHED_TO_DESKTOP) !== 0,
      primary: (d.stateFlags & DISPLAY_DEVICE_PRIMARY_DEVICE) !== 0,
      isVirtual: isVirtualDisplayAdapter(d.deviceString, d.deviceId),
    }));
    return {
      available: devices.some((d) => d.isVirtual),
      lastError,
      devices,
    };
  };

  const restore = (): boolean => {
    const devices = listDisplayDevices();
    const virtualDev =
      (activeSession
        ? devices.find((d) => d.deviceName === activeSession!.virtualDeviceName)
        : undefined) ?? devices.find((d) => isVirtualDisplayAdapter(d.deviceString, d.deviceId));
    const physicalDev =
      (activeSession
        ? devices.find((d) => d.deviceName === activeSession!.physicalDeviceName)
        : undefined) ??
      devices.find(
        (d) =>
          (d.stateFlags & DISPLAY_DEVICE_ATTACHED_TO_DESKTOP) !== 0 &&
          !isVirtualDisplayAdapter(d.deviceString, d.deviceId),
      );

    if (!virtualDev || !physicalDev) {
      activeSession = null;
      return false;
    }

    const virtualAttached = (virtualDev.stateFlags & DISPLAY_DEVICE_ATTACHED_TO_DESKTOP) !== 0;
    const physicalPrimary = (physicalDev.stateFlags & DISPLAY_DEVICE_PRIMARY_DEVICE) !== 0;
    if (!virtualAttached && physicalPrimary) {
      activeSession = null;
      return true;
    }

    const physMode = readCurrentDevMode(physicalDev.deviceName);
    if (physMode) {
      physMode.writeUInt32LE(DM_POSITION, 72);
      physMode.writeInt32LE(0, 76);
      physMode.writeInt32LE(0, 80);
      ChangeDisplaySettingsExW(
        physicalDev.deviceName,
        physMode,
        null,
        (CDS_SET_PRIMARY | CDS_UPDATEREGISTRY | CDS_NORESET) >>> 0,
        null,
      );
    }

    const detachMode = Buffer.alloc(DEVMODE_BYTES);
    detachMode.writeUInt16LE(DEVMODE_BYTES, 68);
    detachMode.writeUInt32LE(DM_POSITION | DM_PELSWIDTH | DM_PELSHEIGHT, 72);
    detachMode.writeInt32LE(0, 76);
    detachMode.writeInt32LE(0, 80);
    detachMode.writeUInt32LE(0, 172);
    detachMode.writeUInt32LE(0, 176);
    ChangeDisplaySettingsExW(
      virtualDev.deviceName,
      detachMode,
      null,
      (CDS_UPDATEREGISTRY | CDS_NORESET) >>> 0,
      null,
    );

    const commitRes = ChangeDisplaySettingsExW(null, null, null, 0, null);
    activeSession = null;
    return commitRes === DISP_CHANGE_SUCCESSFUL;
  };

  const activate = (preferredWidth: number, preferredHeight: number): VirtualDisplaySession | null => {
    lastError = null;
    const devices = listDisplayDevices();
    const virtualDev = devices.find((d) => isVirtualDisplayAdapter(d.deviceString, d.deviceId));
    const physicalDev =
      devices.find(
        (d) =>
          (d.stateFlags & DISPLAY_DEVICE_ATTACHED_TO_DESKTOP) !== 0 &&
          (d.stateFlags & DISPLAY_DEVICE_PRIMARY_DEVICE) !== 0 &&
          !isVirtualDisplayAdapter(d.deviceString, d.deviceId),
      ) ??
      devices.find(
        (d) =>
          (d.stateFlags & DISPLAY_DEVICE_ATTACHED_TO_DESKTOP) !== 0 &&
          !isVirtualDisplayAdapter(d.deviceString, d.deviceId),
      );

    if (!virtualDev) {
      const names = devices.map((d) => `${d.deviceName}:${d.deviceString || d.deviceId}`).join('; ');
      lastError = `No Virtual Display adapter found (${names || 'none'}).`;
      return null;
    }
    if (!physicalDev) {
      lastError = 'No attached physical display found.';
      return null;
    }

    const physMode = readCurrentDevMode(physicalDev.deviceName);
    if (!physMode) {
      lastError = `Could not read current mode of ${physicalDev.deviceName}.`;
      return null;
    }

    const physW = physMode.readUInt32LE(172);
    const physH = physMode.readUInt32LE(176);
    const targetW = preferredWidth > 0 ? preferredWidth : physW;
    const targetH = preferredHeight > 0 ? preferredHeight : physH;
    const virtMode = pickModeForVirtual(virtualDev.deviceName, targetW, targetH);
    const virtW = virtMode.readUInt32LE(172);
    const virtH = virtMode.readUInt32LE(176);

    // Step 1: If virtual monitor is detached, attach it in Extend mode first before promoting to Primary
    const wasAttached = (virtualDev.stateFlags & DISPLAY_DEVICE_ATTACHED_TO_DESKTOP) !== 0;
    if (!wasAttached) {
      const attachMode = Buffer.from(virtMode);
      attachMode.writeUInt32LE(
        DM_POSITION | DM_PELSWIDTH | DM_PELSHEIGHT | DM_BITSPERPEL | DM_DISPLAYFREQUENCY,
        72,
      );
      attachMode.writeInt32LE(physW, 76);
      attachMode.writeInt32LE(0, 80);

      const stageAttach = ChangeDisplaySettingsExW(
        virtualDev.deviceName,
        attachMode,
        null,
        (CDS_UPDATEREGISTRY | CDS_NORESET) >>> 0,
        null,
      );
      const commitAttach = ChangeDisplaySettingsExW(null, null, null, 0, null);
      if (stageAttach !== DISP_CHANGE_SUCCESSFUL || commitAttach !== DISP_CHANGE_SUCCESSFUL) {
        lastError = `Failed attaching detached virtual display (stage=${stageAttach}, commit=${commitAttach}).`;
        restore();
        return null;
      }

      // Let DWM finish attaching the indirect display before promoting it to Primary
      const waitArr = new Int32Array(new SharedArrayBuffer(4));
      for (let attempt = 0; attempt < 6; attempt += 1) {
        const refreshed = listDisplayDevices().find((d) => d.deviceName === virtualDev.deviceName);
        if (refreshed && (refreshed.stateFlags & DISPLAY_DEVICE_ATTACHED_TO_DESKTOP) !== 0) {
          break;
        }
        Atomics.wait(waitArr, 0, 0, 40);
      }
    }

    // Step 2: Set virtual display as Primary at (0, 0) and move physical display to (virtW, 0)
    const activeVirtMode = readCurrentDevMode(virtualDev.deviceName) ?? Buffer.from(virtMode);
    activeVirtMode.writeUInt32LE(DM_POSITION | DM_PELSWIDTH | DM_PELSHEIGHT, 72);
    activeVirtMode.writeInt32LE(0, 76);
    activeVirtMode.writeInt32LE(0, 80);

    const stageVirt = ChangeDisplaySettingsExW(
      virtualDev.deviceName,
      activeVirtMode,
      null,
      (CDS_SET_PRIMARY | CDS_UPDATEREGISTRY | CDS_NORESET) >>> 0,
      null,
    );
    if (stageVirt !== DISP_CHANGE_SUCCESSFUL) {
      lastError = `Failed setting virtual display as primary (code=${stageVirt}).`;
      restore();
      return null;
    }

    const activePhysMode = readCurrentDevMode(physicalDev.deviceName) ?? Buffer.from(physMode);
    activePhysMode.writeUInt32LE(DM_POSITION, 72);
    activePhysMode.writeInt32LE(virtW, 76);
    activePhysMode.writeInt32LE(0, 80);

    const stagePhys = ChangeDisplaySettingsExW(
      physicalDev.deviceName,
      activePhysMode,
      null,
      (CDS_UPDATEREGISTRY | CDS_NORESET) >>> 0,
      null,
    );
    if (stagePhys !== DISP_CHANGE_SUCCESSFUL) {
      lastError = `Failed moving physical display (code=${stagePhys}).`;
      restore();
      return null;
    }

    const commitRes = ChangeDisplaySettingsExW(null, null, null, 0, null);
    if (commitRes !== DISP_CHANGE_SUCCESSFUL) {
      lastError = `Failed committing virtual display topology (code=${commitRes}).`;
      restore();
      return null;
    }

    const updatedVirtual = listDisplayDevices().find((d) => d.deviceName === virtualDev.deviceName);
    if (
      !updatedVirtual ||
      (updatedVirtual.stateFlags & DISPLAY_DEVICE_ATTACHED_TO_DESKTOP) === 0 ||
      (updatedVirtual.stateFlags & DISPLAY_DEVICE_PRIMARY_DEVICE) === 0
    ) {
      lastError = 'Virtual display did not become primary after ChangeDisplaySettingsExW.';
      restore();
      return null;
    }

    activeSession = {
      physicalDeviceName: physicalDev.deviceName,
      virtualDeviceName: virtualDev.deviceName,
      virtualWidth: virtW,
      virtualHeight: virtH,
      physicalMovedX: virtW,
      physicalMovedY: 0,
      physicalWidth: physW,
      physicalHeight: physH,
    };
    return activeSession;
  };

  const clipCursorToPrimary = (width: number, height: number): void => {
    if (width <= 0 || height <= 0) return;
    ClipCursor({ left: 0, top: 0, right: width, bottom: height });
  };

  const releaseCursorClip = (): void => {
    ClipCursor(null);
  };

  const moveUserWindowsToPrimary = (width: number, height: number, ownPid: number): void => {
    movedWindows.length = 0;
    const pidOut = [0];
    const cb = koffi.register((hwnd: unknown) => {
      if (!IsWindowVisible(hwnd) || IsIconic(hwnd)) return true;
      GetWindowThreadProcessId(hwnd, pidOut);
      if (pidOut[0] === ownPid) return true;

      const exStyle = GetWindowLongW(hwnd, GWL_EXSTYLE);
      if ((exStyle & WS_EX_TOOLWINDOW) !== 0) return true;

      const rc = { left: 0, top: 0, right: 0, bottom: 0 };
      if (!GetWindowRect(hwnd, rc)) return true;

      const w = rc.right - rc.left;
      const h = rc.bottom - rc.top;
      if (w < 80 || h < 80) return true;

      const centerX = rc.left + w / 2;
      const centerY = rc.top + h / 2;
      if (centerX >= 0 && centerX < width && centerY >= 0 && centerY < height) {
        return true;
      }

      const clampedW = Math.min(w, width);
      const clampedH = Math.min(h, height);
      const newX = Math.max(0, Math.min(width - clampedW, rc.left >= width ? rc.left - width : 0));
      const newY = Math.max(0, Math.min(height - clampedH, rc.top));

      movedWindows.push({ hwnd, left: rc.left, top: rc.top, width: w, height: h });
      SetWindowPos(
        hwnd,
        0,
        newX,
        newY,
        clampedW,
        clampedH,
        (SWP_NOZORDER | SWP_NOACTIVATE | SWP_ASYNCWINDOWPOS) >>> 0,
      );
      return true;
    }, koffi.pointer(EnumWindowsProc));

    try {
      EnumWindows(cb, 0);
    } finally {
      koffi.unregister(cb);
    }
  };

  const restoreMovedWindows = (): void => {
    while (movedWindows.length > 0) {
      const item = movedWindows.pop();
      if (!item) continue;
      SetWindowPos(
        item.hwnd,
        0,
        item.left,
        item.top,
        item.width,
        item.height,
        (SWP_NOZORDER | SWP_NOACTIVATE | SWP_ASYNCWINDOWPOS) >>> 0,
      );
    }
  };

  cachedWin32VirtualDisplayController = {
    isAvailable,
    getDiagnostics,
    activate,
    restore,
    clipCursorToPrimary,
    releaseCursorClip,
    moveUserWindowsToPrimary,
    restoreMovedWindows,
  };
  return cachedWin32VirtualDisplayController;
}
