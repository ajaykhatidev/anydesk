import { REMOTE_INPUT_USER_DATA } from './input/MacInputDriver';
import { REMOTE_INPUT_EXTRA_INFO } from './input/WindowsInputDriver';
import {
  createMacVirtualDisplayController,
  createNoopVirtualDisplayController,
  createWin32VirtualDisplayController,
  type VirtualDisplayController,
  type VirtualDisplaySession,
} from './virtualDisplay';

export interface OverlayShowOptions {
  excludePrimaryOrigin?: boolean;
  skipCaptureExclusion?: boolean;
  hideCursor?: boolean;
  explicitPhysicalRects?: Array<{ x: number; y: number; width: number; height: number }>;
}

export interface OverlayController {
  showAll(options?: OverlayShowOptions): void;
  hideAll(): void;
  raiseAll?(): void;
}

export interface InputBlocker {
  readonly isSupported: boolean;
  enable(onPanic: () => void): boolean;
  disable(): void;
}

const FOCUS_OVERLAY_MESSAGE = 'Boss is working';

export function buildMidnightRainOverlayDataUrl(label: string = FOCUS_OVERLAY_MESSAGE): string {
  const safeLabel = label.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  const html = `<!doctype html>
<html>
<head>
<meta charset="utf-8" />
<style>
  * { box-sizing: border-box; }
  html, body {
    margin: 0;
    width: 100%;
    height: 100%;
    overflow: hidden;
    background: #030712;
    cursor: none;
    user-select: none;
    -webkit-user-select: none;
  }
  canvas {
    display: block;
    width: 100%;
    height: 100%;
  }
  .footer-label {
    position: fixed;
    left: 0;
    right: 0;
    bottom: 28px;
    display: flex;
    justify-content: center;
    pointer-events: none;
  }
  .pill {
    padding: 8px 22px;
    border-radius: 9999px;
    background: rgba(3, 7, 18, 0.62);
    border: 1px solid rgba(148, 163, 184, 0.24);
    color: #e2e8f0;
    font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif;
    font-size: 16px;
    font-weight: 600;
    letter-spacing: 0.03em;
    backdrop-filter: blur(6px);
  }
</style>
</head>
<body>
  <canvas id="rain"></canvas>
  <div class="footer-label"><span class="pill">${safeLabel}</span></div>
  <script>
    const canvas = document.getElementById('rain');
    const ctx = canvas.getContext('2d');
    let W = window.innerWidth || 1280;
    let H = window.innerHeight || 720;
    let t = 0;

    function resize() {
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      W = Math.max(320, window.innerWidth || 1280);
      H = Math.max(240, window.innerHeight || 720);
      canvas.width = W * dpr;
      canvas.height = H * dpr;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    }
    window.addEventListener('resize', resize);
    resize();

    const colors = ['56,189,248', '244,63,94', '250,204,21', '16,185,129'];
    const bokeh = Array.from({ length: 18 }, (_, i) => ({
      x: Math.random(),
      y: 0.2 + Math.random() * 0.65,
      r: 28 + Math.random() * 48,
      p: i * 0.9,
      c: colors[i % colors.length]
    }));

    const drops = Array.from({ length: 160 }, () => ({
      x: Math.random() * (W + 120),
      y: Math.random() * H,
      l: 14 + Math.random() * 22,
      v: 7 + Math.random() * 6
    }));

    function draw() {
      t += 1;
      ctx.fillStyle = '#030712';
      ctx.fillRect(0, 0, W, H);

      for (let i = 0; i < bokeh.length; i++) {
        const b = bokeh[i];
        const bx = b.x * W + Math.sin(t * 0.008 + b.p) * 10;
        const by = b.y * H + Math.cos(t * 0.006 + b.p) * 6;
        const bg = ctx.createRadialGradient(bx, by, 2, bx, by, b.r);
        bg.addColorStop(0, 'rgba(' + b.c + ',0.20)');
        bg.addColorStop(1, 'rgba(' + b.c + ',0)');
        ctx.fillStyle = bg;
        ctx.beginPath();
        ctx.arc(bx, by, b.r, 0, Math.PI * 2);
        ctx.fill();
      }

      ctx.strokeStyle = 'rgba(186,230,253,0.40)';
      ctx.lineWidth = 1.1;
      for (let i = 0; i < drops.length; i++) {
        const d = drops[i];
        d.y += d.v;
        d.x -= 1.35;
        if (d.y > H) {
          d.y = -24;
          d.x = Math.random() * (W + 120);
        }
        ctx.beginPath();
        ctx.moveTo(d.x, d.y);
        ctx.lineTo(d.x - 3.2, d.y + d.l);
        ctx.stroke();
      }

      requestAnimationFrame(draw);
    }
    requestAnimationFrame(draw);
  </script>
</body>
</html>`;
  return `data:text/html;charset=utf-8,${encodeURIComponent(html)}`;
}

let cachedWin32OverlayController: OverlayController | null = null;
let cachedWindowsInputBlocker: InputBlocker | null = null;

function createWin32OverlayController(): OverlayController {
  if (cachedWin32OverlayController) return cachedWin32OverlayController;
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { screen } = require('electron') as typeof import('electron');
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const koffi = require('koffi');
  const user32 = koffi.load('user32.dll');
  const gdi32 = koffi.load('gdi32.dll');
  const kernel32 = koffi.load('kernel32.dll');

  const BLACK_BRUSH = 4;
  const TRANSPARENT = 1;
  const WM_PAINT = 0x000f;
  const DT_CENTER = 0x00000001;
  const DT_BOTTOM = 0x00000008;
  const DT_SINGLELINE = 0x00000020;

  const WS_POPUP = 0x80000000;
  const WS_EX_TOPMOST = 0x00000008;
  const WS_EX_TRANSPARENT = 0x00000020;
  const WS_EX_TOOLWINDOW = 0x00000080;
  const WS_EX_LAYERED = 0x00080000;
  const WS_EX_NOACTIVATE = 0x08000000;

  const LWA_ALPHA = 0x00000002;
  const SW_SHOWNA = 8;
  const SWP_NOSIZE = 0x0001;
  const SWP_NOMOVE = 0x0002;
  const SWP_NOACTIVATE = 0x0010;
  const SWP_SHOWWINDOW = 0x0040;
  const SWP_NOSENDCHANGING = 0x0400;
  const GW_HWNDPREV = 3;
  const WDA_EXCLUDEFROMCAPTURE = 0x00000011;
  const SM_CXCURSOR = 13;
  const SM_CYCURSOR = 14;
  const SPI_SETCURSORS = 0x0057;
  const WINEVENT_SKIPOWNPROCESS = 0x0002;
  const EVENT_SYSTEM_FOREGROUND = 0x0003;
  const EVENT_OBJECT_SHOW = 0x8002;
  const OBJID_WINDOW = 0;

  const SYSTEM_CURSOR_IDS = [
    32512, // OCR_NORMAL
    32513, // OCR_IBEAM
    32514, // OCR_WAIT
    32515, // OCR_CROSS
    32516, // OCR_UP
    32642, // OCR_SIZENWSE
    32643, // OCR_SIZENESW
    32644, // OCR_SIZEWE
    32645, // OCR_SIZENS
    32646, // OCR_SIZEALL
    32648, // OCR_NO
    32649, // OCR_HAND
    32650, // OCR_APPSTARTING
    32651, // OCR_HELP
  ];

  const RECT = koffi.struct('FOCUS_RECT', {
    left: 'int32',
    top: 'int32',
    right: 'int32',
    bottom: 'int32',
  });

  const PAINTSTRUCT = koffi.struct('FOCUS_PAINTSTRUCT', {
    hdc: 'void *',
    fErase: 'int32',
    rcPaint: RECT,
    fRestore: 'int32',
    fIncUpdate: 'int32',
    rgbReserved: koffi.array('uint8', 32),
  });

  const WndProcProto = koffi.proto(
    'intptr_t __stdcall FocusOverlayWndProc(void *hWnd, uint32 msg, uintptr_t wParam, intptr_t lParam)',
  );
  const WinEventProcProto = koffi.proto(
    'void __stdcall FocusWinEventProc(void *hWinEventHook, uint32 event, void *hwnd, int32 idObject, int32 idChild, uint32 idEventThread, uint32 dwmsEventTime)',
  );

  const WNDCLASSEXW = koffi.struct('FOCUS_WNDCLASSEXW', {
    cbSize: 'uint32',
    style: 'uint32',
    lpfnWndProc: koffi.pointer(WndProcProto),
    cbClsExtra: 'int32',
    cbWndExtra: 'int32',
    hInstance: 'void *',
    hIcon: 'void *',
    hCursor: 'void *',
    hbrBackground: 'void *',
    lpszMenuName: 'void *',
    lpszClassName: 'const char16 *',
    hIconSm: 'void *',
  });

  const GetModuleHandleW = kernel32.func('void * __stdcall GetModuleHandleW(const char16 *lpModuleName)');
  const GetStockObject = gdi32.func('void * __stdcall GetStockObject(int32 i)');
  const CreateFontW = gdi32.func(
    'void * __stdcall CreateFontW(int32 cHeight, int32 cWidth, int32 cEscapement, int32 cOrientation, int32 cWeight, uint32 bItalic, uint32 bUnderline, uint32 bStrikeOut, uint32 iCharSet, uint32 iOutPrecision, uint32 iClipPrecision, uint32 iQuality, uint32 iPitchAndFamily, const char16 *pszFaceName)',
  );
  const SelectObject = gdi32.func('void * __stdcall SelectObject(void *hdc, void *h)');
  const SetBkMode = gdi32.func('int32 __stdcall SetBkMode(void *hdc, int32 mode)');
  const SetTextColor = gdi32.func('uint32 __stdcall SetTextColor(void *hdc, uint32 color)');

  const DefWindowProcW = user32.func(
    'intptr_t __stdcall DefWindowProcW(void *hWnd, uint32 msg, uintptr_t wParam, intptr_t lParam)',
  );
  const RegisterClassExW = user32.func('uint16 __stdcall RegisterClassExW(FOCUS_WNDCLASSEXW *lpwcx)');
  const CreateWindowExW = user32.func(
    'void * __stdcall CreateWindowExW(uint32 dwExStyle, const char16 *lpClassName, const char16 *lpWindowName, uint32 dwStyle, int32 X, int32 Y, int32 nWidth, int32 nHeight, void *hWndParent, void *hMenu, void *hInstance, void *lpParam)',
  );
  const DestroyWindow = user32.func('bool __stdcall DestroyWindow(void *hWnd)');
  const ShowWindow = user32.func('bool __stdcall ShowWindow(void *hWnd, int32 nCmdShow)');
  const UpdateWindow = user32.func('bool __stdcall UpdateWindow(void *hWnd)');
  const InvalidateRect = user32.func('bool __stdcall InvalidateRect(void *hWnd, void *lpRect, bool bErase)');
  const BeginPaint = user32.func('void * __stdcall BeginPaint(void *hWnd, _Out_ FOCUS_PAINTSTRUCT *lpPaint)');
  const EndPaint = user32.func('bool __stdcall EndPaint(void *hWnd, FOCUS_PAINTSTRUCT *lpPaint)');
  const GetClientRect = user32.func('bool __stdcall GetClientRect(void *hWnd, _Out_ FOCUS_RECT *lpRect)');
  const FillRect = user32.func('int32 __stdcall FillRect(void *hDC, FOCUS_RECT *lprc, void *hbr)');
  const DrawTextW = user32.func(
    'int32 __stdcall DrawTextW(void *hdc, const char16 *lpchText, int32 cchText, FOCUS_RECT *lprc, uint32 format)',
  );
  const GetWindow = user32.func('void * __stdcall GetWindow(void *hWnd, uint32 uCmd)');
  const SetWindowPos = user32.func(
    'bool __stdcall SetWindowPos(void *hWnd, intptr_t hWndInsertAfter, int32 X, int32 Y, int32 cx, int32 cy, uint32 uFlags)',
  );
  const SetLayeredWindowAttributes = user32.func(
    'bool __stdcall SetLayeredWindowAttributes(void *hWnd, uint32 crKey, uint8 bAlpha, uint32 dwFlags)',
  );
  const SetWindowDisplayAffinity = user32.func(
    'bool __stdcall SetWindowDisplayAffinity(void *hWnd, uint32 dwAffinity)',
  );
  const GetSystemMetrics = user32.func('int32 __stdcall GetSystemMetrics(int32 nIndex)');
  const CreateCursor = user32.func(
    'void * __stdcall CreateCursor(void *hInst, int32 xHotSpot, int32 yHotSpot, int32 nWidth, int32 nHeight, const uint8 *pvANDPlane, const uint8 *pvXORPlane)',
  );
  const DestroyCursor = user32.func('bool __stdcall DestroyCursor(void *hCursor)');
  const CopyIcon = user32.func('void * __stdcall CopyIcon(void *hIcon)');
  const SetSystemCursor = user32.func('bool __stdcall SetSystemCursor(void *hcur, uint32 id)');
  const SystemParametersInfoW = user32.func(
    'bool __stdcall SystemParametersInfoW(uint32 uiAction, uint32 uiParam, void *pvParam, uint32 fWinIni)',
  );
  const SetWinEventHook = user32.func(
    'void * __stdcall SetWinEventHook(uint32 eventMin, uint32 eventMax, void *hmodWinEventProc, FocusWinEventProc *lpfnWinEventProc, uint32 idProcess, uint32 idThread, uint32 dwFlags)',
  );
  const UnhookWinEvent = user32.func('bool __stdcall UnhookWinEvent(void *hWinEventHook)');

  const CLASS_NAME = 'AnyDeskFocusOverlayClass';
  let classRegistered = false;
  let wndProcCb: unknown = null;
  let overlayFont: unknown = null;
  const blackBrush = GetStockObject(BLACK_BRUSH);
  const overlayHwnds: unknown[] = [];
  let keepTopTimer: NodeJS.Timeout | null = null;
  let winEventHookFg: unknown = null;
  let winEventHookObj: unknown = null;
  let winEventCb: unknown = null;
  let cursorHidden = false;

  const raiseAll = () => {
    for (const hwnd of overlayHwnds) {
      if (!GetWindow(hwnd, GW_HWNDPREV)) {
        continue;
      }
      SetWindowPos(hwnd, -1, 0, 0, 0, 0, SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE | SWP_NOSENDCHANGING);
    }
  };

  const hideSystemCursors = () => {
    const hInst = GetModuleHandleW(null);
    const cx = Math.max(16, GetSystemMetrics(SM_CXCURSOR) || 32);
    const cy = Math.max(16, GetSystemMetrics(SM_CYCURSOR) || 32);
    const byteLen = Math.ceil(cx / 8) * cy;
    const andPlane = Buffer.alloc(byteLen, 0xff);
    const xorPlane = Buffer.alloc(byteLen, 0x00);

    const blankCursor = CreateCursor(hInst, 0, 0, cx, cy, andPlane, xorPlane);
    if (!blankCursor) return;

    try {
      for (const id of SYSTEM_CURSOR_IDS) {
        const copy = CopyIcon(blankCursor);
        if (copy) {
          SetSystemCursor(copy, id);
        }
      }
      cursorHidden = true;
    } finally {
      DestroyCursor(blankCursor);
    }
  };

  const restoreSystemCursors = () => {
    if (!cursorHidden) return;
    SystemParametersInfoW(SPI_SETCURSORS, 0, null, 0);
    cursorHidden = false;
  };

  const ensureClass = () => {
    if (classRegistered) return;
    const hInst = GetModuleHandleW(null);
    overlayFont = CreateFontW(-24, 0, 0, 0, 600, 0, 0, 0, 1, 0, 0, 5, 0, 'Segoe UI');

    wndProcCb = koffi.register((hWnd: unknown, msg: number, wParam: number, lParam: number) => {
      if (msg === WM_PAINT) {
        const ps: Record<string, unknown> = {};
        const hdc = BeginPaint(hWnd, ps);
        if (hdc) {
          const rc = { left: 0, top: 0, right: 0, bottom: 0 };
          GetClientRect(hWnd, rc);
          FillRect(hdc, rc, blackBrush);
          rc.bottom = Math.max(0, rc.bottom - 34);
          SetBkMode(hdc, TRANSPARENT);
          SetTextColor(hdc, 0x00f0e8e2); // #e2e8f0 in BGR
          const prevFont = overlayFont ? SelectObject(hdc, overlayFont) : null;
          DrawTextW(hdc, FOCUS_OVERLAY_MESSAGE, -1, rc, DT_CENTER | DT_BOTTOM | DT_SINGLELINE);
          if (prevFont) SelectObject(hdc, prevFont);
          EndPaint(hWnd, ps);
        }
        return 0;
      }
      return DefWindowProcW(hWnd, msg, wParam, lParam);
    }, koffi.pointer(WndProcProto));

    const atom = RegisterClassExW({
      cbSize: koffi.sizeof(WNDCLASSEXW),
      style: 0x0003, // CS_HREDRAW | CS_VREDRAW
      lpfnWndProc: wndProcCb,
      cbClsExtra: 0,
      cbWndExtra: 0,
      hInstance: hInst,
      hIcon: null,
      hCursor: null,
      hbrBackground: blackBrush,
      lpszMenuName: null,
      lpszClassName: CLASS_NAME,
      hIconSm: null,
    });
    if (!atom) {
      throw new Error('Could not register Win32 Focus Mode overlay class.');
    }
    classRegistered = true;
  };

  let htmlOverlayCtrl: OverlayController | null = null;
  let usingHtmlVirtualOverlay = false;

  const hideAll = () => {
    if (usingHtmlVirtualOverlay && htmlOverlayCtrl) {
      htmlOverlayCtrl.hideAll();
      usingHtmlVirtualOverlay = false;
    }
    if (keepTopTimer) {
      clearInterval(keepTopTimer);
      keepTopTimer = null;
    }
    if (winEventHookFg) {
      UnhookWinEvent(winEventHookFg);
      winEventHookFg = null;
    }
    if (winEventHookObj) {
      UnhookWinEvent(winEventHookObj);
      winEventHookObj = null;
    }
    if (winEventCb) {
      koffi.unregister(winEventCb);
      winEventCb = null;
    }
    restoreSystemCursors();
    while (overlayHwnds.length > 0) {
      const hwnd = overlayHwnds.pop();
      if (hwnd) {
        DestroyWindow(hwnd);
      }
    }
  };

  const showAll = (options?: OverlayShowOptions) => {
    if (options?.skipCaptureExclusion) {
      if (!htmlOverlayCtrl) {
        htmlOverlayCtrl = createElectronOverlayController();
      }
      usingHtmlVirtualOverlay = true;
      htmlOverlayCtrl.showAll(options);
      return;
    }

    hideAll();
    ensureClass();

    const hInst = GetModuleHandleW(null);
    const exStyle = (WS_EX_TOPMOST | WS_EX_TRANSPARENT | WS_EX_TOOLWINDOW | WS_EX_LAYERED | WS_EX_NOACTIVATE) >>> 0;
    const style = WS_POPUP >>> 0;

    const targetRects: Array<{ x: number; y: number; width: number; height: number }> = [];
    if (options?.explicitPhysicalRects && options.explicitPhysicalRects.length > 0) {
      for (const rect of options.explicitPhysicalRects) {
        targetRects.push(rect);
      }
    } else {
      for (const display of screen.getAllDisplays()) {
        if (options?.excludePrimaryOrigin && display.bounds.x === 0 && display.bounds.y === 0) {
          continue;
        }
        targetRects.push(screen.dipToScreenRect(null, display.bounds));
      }
    }

    for (const phys of targetRects) {
      const hwnd = CreateWindowExW(
        exStyle,
        CLASS_NAME,
        'AnyDesk Focus Overlay',
        style,
        phys.x,
        phys.y,
        Math.max(1, phys.width),
        Math.max(1, phys.height),
        null,
        null,
        hInst,
        null,
      );
      if (!hwnd) {
        hideAll();
        throw new Error('Could not create Win32 Focus Mode overlay window.');
      }

      overlayHwnds.push(hwnd);
      SetLayeredWindowAttributes(hwnd, 0, 255, LWA_ALPHA);
      if (!options?.skipCaptureExclusion && !SetWindowDisplayAffinity(hwnd, WDA_EXCLUDEFROMCAPTURE)) {
        hideAll();
        throw new Error('Focus Mode requires Windows 10 (version 2004+) or Windows 11.');
      }

      ShowWindow(hwnd, SW_SHOWNA);
      InvalidateRect(hwnd, null, true);
      UpdateWindow(hwnd);
      SetWindowPos(hwnd, -1, phys.x, phys.y, Math.max(1, phys.width), Math.max(1, phys.height), SWP_NOACTIVATE | SWP_SHOWWINDOW);

      if (!options?.skipCaptureExclusion && !SetWindowDisplayAffinity(hwnd, WDA_EXCLUDEFROMCAPTURE)) {
        hideAll();
        throw new Error('Focus Mode requires Windows 10 (version 2004+) or Windows 11.');
      }
    }

    if (options?.hideCursor !== false) {
      hideSystemCursors();
    }

    winEventCb = koffi.register(
      (_hook: unknown, event: number, _hwnd: unknown, idObject: number) => {
        if (event === EVENT_OBJECT_SHOW && idObject !== OBJID_WINDOW) {
          return;
        }
        raiseAll();
      },
      koffi.pointer(WinEventProcProto),
    );
    winEventHookFg = SetWinEventHook(
      EVENT_SYSTEM_FOREGROUND,
      EVENT_SYSTEM_FOREGROUND,
      null,
      winEventCb,
      0,
      0,
      WINEVENT_SKIPOWNPROCESS,
    );
    winEventHookObj = SetWinEventHook(
      EVENT_OBJECT_SHOW,
      EVENT_OBJECT_SHOW,
      null,
      winEventCb,
      0,
      0,
      WINEVENT_SKIPOWNPROCESS,
    );

    keepTopTimer = setInterval(raiseAll, 400);
  };

  cachedWin32OverlayController = {
    showAll,
    hideAll,
    raiseAll: () => {
      if (usingHtmlVirtualOverlay) {
        htmlOverlayCtrl?.raiseAll?.();
      } else {
        raiseAll();
      }
    },
  };
  return cachedWin32OverlayController;
}

function createElectronOverlayController(): OverlayController {
  // Lazy-require electron so unit tests run cleanly in plain Node.js
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { BrowserWindow, screen } = require('electron') as typeof import('electron');
  const overlays: Electron.BrowserWindow[] = [];
  let displayListenerBound = false;
  let winKeepTopTimer: NodeJS.Timeout | null = null;

  const pinMacOverlayAboveSpaces = (win: Electron.BrowserWindow) => {
    if (process.platform !== 'darwin') return;
    try {
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const koffi = require('koffi');
      const objc = koffi.load('/usr/lib/libobjc.A.dylib');
      const cg = koffi.load('/System/Library/Frameworks/CoreGraphics.framework/CoreGraphics');
      const sel = objc.func('void *sel_registerName(const char *str)');
      const msgGetPtr = objc.func('objc_msgSend', 'uintptr_t', ['uintptr_t', 'void *']);
      const msgSetU64 = objc.func('objc_msgSend', 'void', ['uintptr_t', 'void *', 'uint64']);
      const msgSetI64 = objc.func('objc_msgSend', 'void', ['uintptr_t', 'void *', 'int64']);
      const CGShieldingWindowLevel = cg.func('int32 CGShieldingWindowLevel()');

      const handleBuf = win.getNativeWindowHandle();
      const nsView = koffi.decode(handleBuf, 'uintptr_t');
      if (!nsView) return;
      const nsWindow = msgGetPtr(nsView, sel('window'));
      if (!nsWindow) return;

      // CanJoinAllSpaces (1) | Stationary (16) | IgnoresCycle (64) | FullScreenAuxiliary (256)
      // Stationary prevents macOS Space-switch animation from flashing the desktop underneath.
      const msgSetBool = objc.func('objc_msgSend', 'void', ['uintptr_t', 'void *', 'bool']);
      const msgVoid = objc.func('objc_msgSend', 'void', ['uintptr_t', 'void *']);
      msgSetBool(nsWindow, sel('setHidesOnDeactivate:'), false);
      msgSetU64(nsWindow, sel('setCollectionBehavior:'), 1 | 16 | 64 | 256);
      msgSetI64(nsWindow, sel('setLevel:'), Number(CGShieldingWindowLevel()));
      msgVoid(nsWindow, sel('orderFrontRegardless'));
    } catch {
      // Fallback safely to Electron's screen-saver level
    }
  };

  const applyWin32NoActivateTopmost = (win: Electron.BrowserWindow) => {
    if (process.platform !== 'win32' || win.isDestroyed()) return;
    try {
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const koffi = require('koffi');
      const user32 = koffi.load('user32.dll');
      const GetWindowLongPtrW = user32.func('uintptr_t __stdcall GetWindowLongPtrW(uintptr_t hWnd, int32 nIndex)');
      const SetWindowLongPtrW = user32.func(
        'uintptr_t __stdcall SetWindowLongPtrW(uintptr_t hWnd, int32 nIndex, uintptr_t dwNewLong)',
      );
      const SetWindowPos = user32.func(
        'bool __stdcall SetWindowPos(uintptr_t hWnd, intptr_t hWndInsertAfter, int32 X, int32 Y, int32 cx, int32 cy, uint32 uFlags)',
      );
      const hwnd = koffi.decode(win.getNativeWindowHandle(), 'uintptr_t');
      if (!hwnd) return;
      const exStyle = BigInt(GetWindowLongPtrW(hwnd, -20));
      const desired = exStyle | 0x08000000n | 0x00000080n | 0x00000020n | 0x00000008n;
      SetWindowLongPtrW(hwnd, -20, desired);
      SetWindowPos(hwnd, -1, 0, 0, 0, 0, 0x0001 | 0x0002 | 0x0010 | 0x0400);
    } catch {
      // Best-effort Win32 topmost reinforcement
    }
  };

  const resolveDipRects = (options?: OverlayShowOptions): Electron.Rectangle[] => {
    if (options?.explicitPhysicalRects && options.explicitPhysicalRects.length > 0) {
      if (process.platform === 'win32') {
        return options.explicitPhysicalRects.map((rect) => screen.screenToDipRect(null, rect));
      }
      return options.explicitPhysicalRects;
    }
    const out: Electron.Rectangle[] = [];
    for (const display of screen.getAllDisplays()) {
      if (options?.excludePrimaryOrigin && display.bounds.x === 0 && display.bounds.y === 0) {
        continue;
      }
      out.push(display.bounds);
    }
    return out;
  };

  const raiseAll = () => {
    for (const win of overlays) {
      if (!win || win.isDestroyed()) continue;
      if (process.platform === 'win32') {
        applyWin32NoActivateTopmost(win);
      } else {
        pinMacOverlayAboveSpaces(win);
      }
    }
  };

  const syncOverlayBounds = () => {
    const displays = screen.getAllDisplays();
    for (let i = 0; i < overlays.length && i < displays.length; i += 1) {
      const win = overlays[i];
      if (win && !win.isDestroyed()) {
        win.setBounds(displays[i].bounds);
      }
    }
  };

  const hideAll = () => {
    if (winKeepTopTimer) {
      clearInterval(winKeepTopTimer);
      winKeepTopTimer = null;
    }
    if (displayListenerBound) {
      screen.removeListener('display-metrics-changed', syncOverlayBounds);
      screen.removeListener('display-added', syncOverlayBounds);
      screen.removeListener('display-removed', syncOverlayBounds);
      displayListenerBound = false;
    }
    while (overlays.length > 0) {
      const win = overlays.pop();
      if (win && !win.isDestroyed()) {
        win.destroy();
      }
    }
  };

  const showAll = (options?: OverlayShowOptions) => {
    const rects = resolveDipRects(options);
    if (overlays.length > 0 && overlays.length === rects.length && overlays.every((w) => !w.isDestroyed())) {
      for (let i = 0; i < overlays.length; i += 1) {
        overlays[i].setBounds(rects[i]);
      }
      raiseAll();
      return;
    }

    hideAll();
    const dataUrl = buildMidnightRainOverlayDataUrl(FOCUS_OVERLAY_MESSAGE);

    for (const bounds of rects) {
      const win = new BrowserWindow({
        x: bounds.x,
        y: bounds.y,
        width: Math.max(1, bounds.width),
        height: Math.max(1, bounds.height),
        frame: false,
        transparent: false,
        backgroundColor: '#030712',
        hasShadow: false,
        roundedCorners: false,
        enableLargerThanScreen: true,
        resizable: false,
        movable: false,
        minimizable: false,
        maximizable: false,
        focusable: false,
        skipTaskbar: true,
        alwaysOnTop: true,
        show: false,
        webPreferences: {
          contextIsolation: true,
          nodeIntegration: false,
        },
      });

      win.setBounds(bounds);
      win.setAlwaysOnTop(true, 'screen-saver', 100);
      win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
      win.setIgnoreMouseEvents(true);
      if (!options?.skipCaptureExclusion) {
        win.setContentProtection(true);
      }
      void win.loadURL(dataUrl);
      win.showInactive();
      // Re-apply level, Stationary behavior, and orderFrontRegardless AFTER showInactive so launching apps cannot flash on top
      pinMacOverlayAboveSpaces(win);
      applyWin32NoActivateTopmost(win);
      overlays.push(win);
    }

    winKeepTopTimer = setInterval(raiseAll, process.platform === 'darwin' ? 150 : 500);

    if (!displayListenerBound && !options?.excludePrimaryOrigin) {
      screen.on('display-metrics-changed', syncOverlayBounds);
      screen.on('display-added', syncOverlayBounds);
      screen.on('display-removed', syncOverlayBounds);
      displayListenerBound = true;
    }
  };

  return { showAll, hideAll, raiseAll };
}

function createPlatformOverlayController(): OverlayController {
  if (process.platform === 'win32') return createWin32OverlayController();
  return createElectronOverlayController();
}

function createWindowsInputBlocker(): InputBlocker {
  if (cachedWindowsInputBlocker) return cachedWindowsInputBlocker;
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const koffi = require('koffi');
  const user32 = koffi.load('user32.dll');
  const kernel32 = koffi.load('kernel32.dll');

  const WH_KEYBOARD_LL = 13;
  const WH_MOUSE_LL = 14;
  const WM_KEYDOWN = 0x0100;
  const WM_KEYUP = 0x0101;
  const WM_SYSKEYDOWN = 0x0104;
  const WM_SYSKEYUP = 0x0105;
  const LLMHF_INJECTED = 0x01;
  const LLKHF_INJECTED = 0x10;

  const POINT = koffi.struct('FOCUS_POINT', {
    x: 'int32',
    y: 'int32',
  });

  const MSLLHOOKSTRUCT = koffi.struct('FOCUS_MSLLHOOKSTRUCT', {
    pt: POINT,
    mouseData: 'uint32',
    flags: 'uint32',
    time: 'uint32',
    dwExtraInfo: 'uintptr_t',
  });

  const KBDLLHOOKSTRUCT = koffi.struct('FOCUS_KBDLLHOOKSTRUCT', {
    vkCode: 'uint32',
    scanCode: 'uint32',
    flags: 'uint32',
    time: 'uint32',
    dwExtraInfo: 'uintptr_t',
  });

  const LowLevelHookProc = koffi.proto(
    'intptr_t __stdcall FocusLowLevelHookProc(int32 nCode, uintptr_t wParam, void *lParam)',
  );

  const SetWindowsHookExW = user32.func(
    'void * __stdcall SetWindowsHookExW(int32 idHook, FocusLowLevelHookProc *lpfn, void *hmod, uint32 dwThreadId)',
  );
  const UnhookWindowsHookEx = user32.func('bool __stdcall UnhookWindowsHookEx(void *hhk)');
  const CallNextHookEx = user32.func(
    'intptr_t __stdcall CallNextHookEx(void *hhk, int32 nCode, uintptr_t wParam, void *lParam)',
  );
  const GetModuleHandleW = kernel32.func('void * __stdcall GetModuleHandleW(const char16 *lpModuleName)');

  const MODIFIER_VKS = new Set([0x10, 0x11, 0x12, 0xa0, 0xa1, 0xa2, 0xa3, 0xa4, 0xa5]);
  const heldModifiers = new Set<number>();

  let mouseHook: unknown = null;
  let keyboardHook: unknown = null;
  let mouseCb: unknown = null;
  let keyboardCb: unknown = null;

  const disable = () => {
    if (mouseHook) {
      UnhookWindowsHookEx(mouseHook);
      mouseHook = null;
    }
    if (keyboardHook) {
      UnhookWindowsHookEx(keyboardHook);
      keyboardHook = null;
    }
    if (mouseCb) {
      koffi.unregister(mouseCb);
      mouseCb = null;
    }
    if (keyboardCb) {
      koffi.unregister(keyboardCb);
      keyboardCb = null;
    }
    heldModifiers.clear();
  };

  const enable = (onPanic: () => void): boolean => {
    disable();
    const hMod = GetModuleHandleW(null);

    mouseCb = koffi.register((nCode: number, wParam: number, lParam: unknown) => {
      if (nCode < 0) return CallNextHookEx(null, nCode, wParam, lParam);
      const info = koffi.decode(lParam, MSLLHOOKSTRUCT) as { flags: number; dwExtraInfo: number | bigint };
      const isRemote = (info.flags & LLMHF_INJECTED) !== 0 && Number(info.dwExtraInfo) === REMOTE_INPUT_EXTRA_INFO;
      if (isRemote) return CallNextHookEx(null, nCode, wParam, lParam);
      return 1;
    }, koffi.pointer(LowLevelHookProc));

    keyboardCb = koffi.register((nCode: number, wParam: number, lParam: unknown) => {
      if (nCode < 0) return CallNextHookEx(null, nCode, wParam, lParam);
      const info = koffi.decode(lParam, KBDLLHOOKSTRUCT) as {
        vkCode: number;
        flags: number;
        dwExtraInfo: number | bigint;
      };
      const isRemote = (info.flags & LLKHF_INJECTED) !== 0 && Number(info.dwExtraInfo) === REMOTE_INPUT_EXTRA_INFO;
      if (isRemote) return CallNextHookEx(null, nCode, wParam, lParam);

      const isDown = wParam === WM_KEYDOWN || wParam === WM_SYSKEYDOWN;
      const isUp = wParam === WM_KEYUP || wParam === WM_SYSKEYUP;

      if (MODIFIER_VKS.has(info.vkCode)) {
        if (isDown) heldModifiers.add(info.vkCode);
        else if (isUp) heldModifiers.delete(info.vkCode);
      } else if (isDown && info.vkCode === 0x58) {
        const hasCtrl = heldModifiers.has(0x11) || heldModifiers.has(0xa2) || heldModifiers.has(0xa3);
        const hasAlt = heldModifiers.has(0x12) || heldModifiers.has(0xa4) || heldModifiers.has(0xa5);
        const hasShift = heldModifiers.has(0x10) || heldModifiers.has(0xa0) || heldModifiers.has(0xa1);
        if (hasCtrl && hasAlt && hasShift) {
          heldModifiers.clear();
          setImmediate(onPanic);
        }
      }

      return 1;
    }, koffi.pointer(LowLevelHookProc));

    mouseHook = SetWindowsHookExW(WH_MOUSE_LL, mouseCb, hMod, 0);
    keyboardHook = SetWindowsHookExW(WH_KEYBOARD_LL, keyboardCb, hMod, 0);

    if (!mouseHook || !keyboardHook) {
      disable();
      return false;
    }
    return true;
  };

  cachedWindowsInputBlocker = { isSupported: true, enable, disable };
  return cachedWindowsInputBlocker;
}

let cachedMacInputBlocker: InputBlocker | null = null;

function createMacInputBlocker(): InputBlocker {
  if (cachedMacInputBlocker) return cachedMacInputBlocker;
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const koffi = require('koffi');
  const cg = koffi.load('/System/Library/Frameworks/CoreGraphics.framework/CoreGraphics');
  const cf = koffi.load('/System/Library/Frameworks/CoreFoundation.framework/CoreFoundation');
  const lib = koffi.load('/usr/lib/libSystem.B.dylib');

  const kCGHIDEventTap = 0;
  const kCGSessionEventTap = 1;
  const kCGHeadInsertEventTap = 0;
  const kCGEventTapOptionDefault = 0;
  const kCGEventSourceUserData = 42;
  const kCGKeyboardEventKeycode = 9;
  const kCGEventKeyDown = 10;
  const kCGEventTapDisabledByTimeout = 0xfffffffe;
  const kCGEventTapDisabledByUserInput = 0xffffffff;
  const kCFStringEncodingUTF8 = 0x08000100;

  const EVENT_MASK =
    (1n << 1n) | // leftMouseDown
    (1n << 2n) | // leftMouseUp
    (1n << 3n) | // rightMouseDown
    (1n << 4n) | // rightMouseUp
    (1n << 5n) | // mouseMoved
    (1n << 6n) | // leftMouseDragged
    (1n << 7n) | // rightMouseDragged
    (1n << 10n) | // keyDown
    (1n << 11n) | // keyUp
    (1n << 12n) | // flagsChanged
    (1n << 14n) | // NX_SYSDEFINED (media/brightness/fn keys)
    (1n << 18n) | // directTouch / trackpad gesture start
    (1n << 19n) | // beginGesture
    (1n << 20n) | // endGesture
    (1n << 22n) | // scrollWheel
    (1n << 25n) | // otherMouseDown
    (1n << 26n) | // otherMouseUp
    (1n << 27n) | // otherMouseDragged
    (1n << 29n) | // NSEventTypeGesture
    (1n << 30n) | // Magnify
    (1n << 31n); // Swipe

  const CGEventTapCallBack = koffi.proto(
    'void *FocusCGEventTapCallBack(void *proxy, uint32 type, void *event, void *userInfo)',
  );

  const CGEventTapCreate = cg.func(
    'void *CGEventTapCreate(uint32 tap, uint32 place, uint32 options, uint64 eventsOfInterest, FocusCGEventTapCallBack *callback, void *userInfo)',
  );
  const CGEventTapEnable = cg.func('void CGEventTapEnable(void *tap, bool enable)');
  const CGEventGetIntegerValueField = cg.func('int64 CGEventGetIntegerValueField(void *event, uint32 field)');
  const CGEventGetFlags = cg.func('uint64 CGEventGetFlags(void *event)');
  const CGMainDisplayID = cg.func('uint32 CGMainDisplayID()');
  const CGCursorIsVisible = cg.func('bool CGCursorIsVisible()');
  const CGDisplayHideCursor = cg.func('int32 CGDisplayHideCursor(uint32 display)');
  const CGDisplayShowCursor = cg.func('int32 CGDisplayShowCursor(uint32 display)');
  const CGAssociateMouseAndMouseCursorPosition = cg.func(
    'int32 CGAssociateMouseAndMouseCursorPosition(bool connected)',
  );
  const CGSMainConnectionID = cg.func('int32 CGSMainConnectionID()');
  const CGSSetConnectionProperty = cg.func(
    'int32 CGSSetConnectionProperty(int32 cid, int32 targetCid, void *key, void *value)',
  );

  const CFMachPortCreateRunLoopSource = cf.func(
    'void *CFMachPortCreateRunLoopSource(void *allocator, void *port, int64 order)',
  );
  const CFMachPortInvalidate = cf.func('void CFMachPortInvalidate(void *port)');
  const CFRunLoopGetMain = cf.func('void *CFRunLoopGetMain()');
  const CFRunLoopAddSource = cf.func('void CFRunLoopAddSource(void *rl, void *source, void *mode)');
  const CFRunLoopRemoveSource = cf.func('void CFRunLoopRemoveSource(void *rl, void *source, void *mode)');
  const CFStringCreateWithCString = cf.func(
    'void *CFStringCreateWithCString(void *alloc, const char *cStr, uint32 encoding)',
  );
  const CFDataCreate = cf.func('void *CFDataCreate(void *allocator, const uint8 *bytes, int64 length)');
  const CFPropertyListCreateWithData = cf.func(
    'void *CFPropertyListCreateWithData(void *allocator, void *data, int64 length, uint64 options, void *format, void *error)',
  );
  const CFRelease = cf.func('void CFRelease(void *cf)');
  const dlsym = lib.func('void *dlsym(intptr_t handle, const char *symbol)');

  const resolveCommonModesRef = (): { mode: unknown; owned: boolean } => {
    try {
      const sym = dlsym(-2, 'kCFRunLoopCommonModes');
      if (sym) {
        const ref = koffi.decode(sym, 'void *');
        if (ref) return { mode: ref, owned: false };
      }
    } catch {
      // Fall back to explicit default mode string below
    }
    return {
      mode: CFStringCreateWithCString(null, 'kCFRunLoopDefaultMode', kCFStringEncodingUTF8),
      owned: true,
    };
  };

  let tapPort: unknown = null;
  let runLoopSource: unknown = null;
  let modeRef: unknown = null;
  let ownsModeRef = false;
  let tapCb: unknown = null;
  let watchdogTimer: NodeJS.Timeout | null = null;
  let cursorLocked = false;

  const enforceCursorHidden = () => {
    const mainDisplay = CGMainDisplayID();
    CGAssociateMouseAndMouseCursorPosition(false);
    if (CGCursorIsVisible()) {
      CGDisplayHideCursor(mainDisplay);
    }
  };

  const setCursorLocked = (locked: boolean) => {
    const mainDisplay = CGMainDisplayID();
    if (locked && !cursorLocked) {
      try {
        const plist = Buffer.from('<plist version="1.0"><true/></plist>');
        const data = CFDataCreate(null, plist, plist.length);
        const boolTrue = data ? CFPropertyListCreateWithData(null, data, 0, 0, null, null) : null;
        const key = CFStringCreateWithCString(null, 'SetsCursorInBackground', kCFStringEncodingUTF8);
        if (key && boolTrue) {
          const cid = CGSMainConnectionID();
          CGSSetConnectionProperty(cid, cid, key, boolTrue);
        }
        if (key) CFRelease(key);
        if (boolTrue) CFRelease(boolTrue);
        if (data) CFRelease(data);
      } catch {
        // Best-effort background cursor hiding
      }
      enforceCursorHidden();
      cursorLocked = true;
    } else if (!locked && cursorLocked) {
      CGAssociateMouseAndMouseCursorPosition(true);
      for (let i = 0; i < 16 && !CGCursorIsVisible(); i += 1) {
        CGDisplayShowCursor(mainDisplay);
      }
      cursorLocked = false;
    }
  };

  const disable = () => {
    if (watchdogTimer) {
      clearInterval(watchdogTimer);
      watchdogTimer = null;
    }
    setCursorLocked(false);
    if (tapPort) {
      CGEventTapEnable(tapPort, false);
    }
    if (runLoopSource && modeRef) {
      CFRunLoopRemoveSource(CFRunLoopGetMain(), runLoopSource, modeRef);
      CFRelease(runLoopSource);
      runLoopSource = null;
    }
    if (tapPort) {
      CFMachPortInvalidate(tapPort);
      CFRelease(tapPort);
      tapPort = null;
    }
    if (modeRef && ownsModeRef) {
      CFRelease(modeRef);
    }
    modeRef = null;
    ownsModeRef = false;
    if (tapCb) {
      koffi.unregister(tapCb);
      tapCb = null;
    }
  };

  const enable = (onPanic: () => void): boolean => {
    disable();

    tapCb = koffi.register((_proxy: unknown, type: number, event: unknown) => {
      if (type === kCGEventTapDisabledByTimeout || type === kCGEventTapDisabledByUserInput) {
        if (tapPort) CGEventTapEnable(tapPort, true);
        return event;
      }

      const userData = Number(CGEventGetIntegerValueField(event, kCGEventSourceUserData));
      if (userData === REMOTE_INPUT_USER_DATA) {
        return event;
      }

      if (type === kCGEventKeyDown) {
        const keycode = Number(CGEventGetIntegerValueField(event, kCGKeyboardEventKeycode));
        const flags = Number(CGEventGetFlags(event));
        const hasCmdOrCtrl = (flags & 0x100000) !== 0 || (flags & 0x40000) !== 0;
        const hasAlt = (flags & 0x80000) !== 0;
        const hasShift = (flags & 0x20000) !== 0;
        // kVK_ANSI_X = 7
        if (keycode === 7 && hasCmdOrCtrl && hasAlt && hasShift) {
          setImmediate(onPanic);
        }
      }

      return null;
    }, koffi.pointer(CGEventTapCallBack));

    // Try HID tap first; fall back to Session tap so Accessibility alone works even without Input Monitoring
    tapPort = CGEventTapCreate(
      kCGHIDEventTap,
      kCGHeadInsertEventTap,
      kCGEventTapOptionDefault,
      EVENT_MASK,
      tapCb,
      null,
    );
    if (!tapPort) {
      tapPort = CGEventTapCreate(
        kCGSessionEventTap,
        kCGHeadInsertEventTap,
        kCGEventTapOptionDefault,
        EVENT_MASK,
        tapCb,
        null,
      );
    }
    if (!tapPort) {
      disable();
      return false;
    }

    runLoopSource = CFMachPortCreateRunLoopSource(null, tapPort, 0);
    const resolvedMode = resolveCommonModesRef();
    modeRef = resolvedMode.mode;
    ownsModeRef = resolvedMode.owned;
    if (!runLoopSource || !modeRef) {
      disable();
      return false;
    }

    CFRunLoopAddSource(CFRunLoopGetMain(), runLoopSource, modeRef);
    CGEventTapEnable(tapPort, true);
    setCursorLocked(true);
    // Re-hide cursor every 100ms because macOS WindowServer resets cursor visibility on Space/app focus changes
    watchdogTimer = setInterval(() => {
      if (tapPort) CGEventTapEnable(tapPort, true);
      if (cursorLocked) enforceCursorHidden();
    }, 100);
    return true;
  };

  cachedMacInputBlocker = { isSupported: true, enable, disable };
  return cachedMacInputBlocker;
}

function createPlatformInputBlocker(): InputBlocker {
  if (process.platform === 'win32') return createWindowsInputBlocker();
  if (process.platform === 'darwin') return createMacInputBlocker();
  return {
    isSupported: false,
    enable: () => false,
    disable: () => undefined,
  };
}

function createPlatformVirtualDisplayController(): VirtualDisplayController {
  if (process.platform === 'win32') return createWin32VirtualDisplayController();
  if (process.platform === 'darwin') return createMacVirtualDisplayController();
  return createNoopVirtualDisplayController();
}

export class FocusModeManager {
  private enabled = false;
  private virtualSession: VirtualDisplaySession | null = null;
  private readonly overlay: OverlayController;
  private readonly inputBlocker: InputBlocker;
  private readonly virtualDisplay: VirtualDisplayController;

  constructor(
    private readonly onPanicExit: () => void,
    overlay?: OverlayController,
    inputBlocker?: InputBlocker,
    virtualDisplay?: VirtualDisplayController,
  ) {
    this.overlay = overlay ?? createPlatformOverlayController();
    this.inputBlocker = inputBlocker ?? createPlatformInputBlocker();
    this.virtualDisplay = virtualDisplay ?? createPlatformVirtualDisplayController();
  }

  get isAvailable(): boolean {
    return this.inputBlocker.isSupported;
  }

  get isEnabled(): boolean {
    return this.enabled;
  }

  get isVirtualDisplayActive(): boolean {
    return this.virtualSession !== null;
  }

  getVirtualDisplayDiagnostics() {
    return this.virtualDisplay.getDiagnostics();
  }

  setEnabled(enabled: boolean): { ok: boolean; error?: string } {
    if (!enabled) {
      this.restore();
      return { ok: true };
    }
    if (this.enabled) {
      return { ok: true };
    }
    if (!this.inputBlocker.isSupported) {
      return { ok: false, error: 'Focus Mode is only supported on Windows and macOS.' };
    }

    try {
      const session = this.virtualDisplay.isAvailable() ? this.virtualDisplay.activate(0, 0) : null;
      return this.finishEnableWithSession(session);
    } catch (error) {
      this.restore();
      return {
        ok: false,
        error: error instanceof Error ? error.message : 'Could not enable Focus Mode.',
      };
    }
  }

  async setEnabledAsync(enabled: boolean): Promise<{ ok: boolean; error?: string }> {
    if (!enabled) {
      this.restore();
      return { ok: true };
    }
    if (this.enabled) {
      return { ok: true };
    }
    if (!this.inputBlocker.isSupported) {
      return { ok: false, error: 'Focus Mode is only supported on Windows and macOS.' };
    }

    try {
      let session: VirtualDisplaySession | null = null;
      if (this.virtualDisplay.isAvailable()) {
        session = this.virtualDisplay.activateAsync
          ? await this.virtualDisplay.activateAsync(0, 0)
          : this.virtualDisplay.activate(0, 0);
      }
      return this.finishEnableWithSession(session);
    } catch (error) {
      this.restore();
      return {
        ok: false,
        error: error instanceof Error ? error.message : 'Could not enable Focus Mode.',
      };
    }
  }

  private finishEnableWithSession(session: VirtualDisplaySession | null): { ok: boolean; error?: string } {
    this.virtualSession = session;

    if (session) {
      this.overlay.showAll({
        excludePrimaryOrigin: true,
        skipCaptureExclusion: true,
        hideCursor: false,
        explicitPhysicalRects: [
          {
            x: session.physicalMovedX,
            y: session.physicalMovedY,
            width: session.physicalWidth,
            height: session.physicalHeight,
          },
        ],
      });
      this.virtualDisplay.moveUserWindowsToPrimary(session.virtualWidth, session.virtualHeight, process.pid);
      this.virtualDisplay.clipCursorToPrimary(session.virtualWidth, session.virtualHeight);
    } else {
      this.overlay.showAll();
    }

    const locked = this.inputBlocker.enable(this.onPanicExit);
    if (!locked) {
      this.cleanupDisplayResources();
      return {
        ok: false,
        error:
          process.platform === 'darwin'
            ? 'Could not lock local input (ensure Accessibility permission is granted).'
            : 'Could not lock local mouse and keyboard.',
      };
    }
    this.enabled = true;
    return { ok: true };
  }

  private cleanupDisplayResources(): void {
    this.virtualDisplay.releaseCursorClip();
    this.overlay.hideAll();
    if (this.virtualSession) {
      this.virtualDisplay.restoreMovedWindows();
      this.virtualDisplay.restore();
      this.virtualSession = null;
    }
    this.enabled = false;
  }

  restore(): void {
    try {
      this.inputBlocker.disable();
    } finally {
      this.cleanupDisplayResources();
    }
  }

  raiseOverlays(): void {
    if (this.enabled) {
      this.overlay.raiseAll?.();
    }
  }

  refreshPhysicalOverlays(): void {
    if (!this.enabled || !this.virtualSession) return;
    this.overlay.showAll({
      excludePrimaryOrigin: true,
      skipCaptureExclusion: true,
      hideCursor: false,
    });
  }
}
