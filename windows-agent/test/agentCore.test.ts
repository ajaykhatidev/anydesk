import test from 'node:test';
import assert from 'node:assert/strict';
import { classifyIceStats } from '@anydesk/shared';
import { ControlGuard } from '../src/main/security/controlGuard.js';
import { mapBrowserCodeToWindowsVK } from '../src/main/input/keyMap.js';
import { mapBrowserCodeToMacVK, kCGEventFlagMaskCommand } from '../src/main/input/macKeyMap.js';
import { MacInputDriver, mapNormalizedToMacPoint, REMOTE_INPUT_USER_DATA } from '../src/main/input/MacInputDriver.js';
import { mapNormalizedToVirtualDesktop, REMOTE_INPUT_EXTRA_INFO, WindowsInputDriver } from '../src/main/input/WindowsInputDriver.js';
import { buildMidnightRainOverlayDataUrl, FocusModeManager } from '../src/main/focusMode.js';
import { createNoopVirtualDisplayController, isVirtualAdapterPath, isVirtualDisplayAdapter } from '../src/main/virtualDisplay.js';

test('ControlGuard blocks input until consent is granted and matches controllerId', async () => {
  const actions: string[] = [];
  const driver = new WindowsInputDriver(
    (pt) => pt,
    {
      sendMouseInput: (dx, dy, _data, flags) => actions.push(`mouse:${dx},${dy},${flags}`),
      sendKeyInput: (vk, flags) => actions.push(`key:${vk},${flags}`),
      getVirtualScreen: () => ({ x: 0, y: 0, width: 1920, height: 1080 }),
    },
  );
  const guard = new ControlGuard(driver);

  // Blocked while idle
  assert.equal(await guard.handleInput('ctrl-1', { type: 'mouse_move', x: 0.5, y: 0.5 }), false);
  assert.equal(actions.length, 0);

  // Pending still blocks
  guard.registerIncomingRequest('ctrl-1', 'Mac');
  assert.equal(await guard.handleInput('ctrl-1', { type: 'mouse_move', x: 0.5, y: 0.5 }), false);

  // Grant allows ctrl-1 only
  assert.equal(guard.grant('ctrl-1'), true);
  assert.equal(await guard.handleInput('ctrl-2', { type: 'mouse_move', x: 0.5, y: 0.5 }), false);
  assert.equal(await guard.handleInput('ctrl-1', { type: 'key_down', code: 'ControlLeft', key: 'Control' }), true);
  assert.deepEqual(driver.getPressedKeysSnapshot(), ['ControlLeft']);

  // Revoke releases stuck keys
  await guard.revoke();
  assert.deepEqual(driver.getPressedKeysSnapshot(), []);
  assert.equal(await guard.handleInput('ctrl-1', { type: 'mouse_move', x: 0.5, y: 0.5 }), false);

  // Re-request and grant after revoke works cleanly
  assert.equal(guard.registerIncomingRequest('ctrl-1', 'Mac'), true);
  assert.equal(guard.grant('ctrl-1'), true);
  assert.equal(await guard.handleInput('ctrl-1', { type: 'mouse_move', x: 0.2, y: 0.2 }), true);
});

test('mapNormalizedToVirtualDesktop handles mixed-DPI secondary monitor bounds', () => {
  // Primary monitor: 1920x1080 at 100% DPI (phys 0..1920)
  // Secondary monitor to the right: DIP x=1920..3200 (width 1280 at 150% DPI -> phys 1920..3840)
  const dipToPhys = (pt: { x: number; y: number }) => {
    if (pt.x >= 1920) {
      return { x: 1920 + (pt.x - 1920) * 1.5, y: pt.y * 1.5 };
    }
    return pt;
  };
  const virtualScreen = { x: 0, y: 0, width: 3840, height: 1080 };
  const mapped = mapNormalizedToVirtualDesktop(
    0.5,
    0.5,
    { x: 1920, y: 0, width: 1280, height: 720 },
    dipToPhys,
    virtualScreen,
  );
  // Center of secondary monitor physical width (1920 + 1920/2) = 2880
  assert.equal(mapped.physicalX, 2880);
  assert.equal(mapped.physicalY, 540);
});

test('mapBrowserCodeToWindowsVK maps standard and extended keys', () => {
  assert.deepEqual(mapBrowserCodeToWindowsVK('KeyA'), { vk: 0x41 });
  assert.deepEqual(mapBrowserCodeToWindowsVK('ArrowUp'), { vk: 0x26, extended: true });
  assert.equal(mapBrowserCodeToWindowsVK('UnknownKeyXYZ'), null);
});

test('MacInputDriver maps logical coordinates, drag events, and Cmd modifier flags', async () => {
  const events: Array<{ kind: string; args: number[] }> = [];
  const driver = new MacInputDriver({
    postMouseEvent: (type, x, y, btn, flags) => events.push({ kind: 'mouse', args: [type, x, y, btn, flags] }),
    postScrollEvent: (dy, dx) => events.push({ kind: 'scroll', args: [dy, dx] }),
    postKeyboardEvent: (vk, down, flags) => events.push({ kind: 'key', args: [vk, down ? 1 : 0, flags] }),
  });

  driver.setTargetDisplay({
    displayId: 'mac-2',
    bounds: { x: 1440, y: 0, width: 1920, height: 1080 },
    scaleFactor: 2,
  });

  assert.deepEqual(mapNormalizedToMacPoint(0.5, 0.5, { x: 1440, y: 0, width: 1920, height: 1080 }), {
    x: 2400,
    y: 540,
  });

  // Left mouse down + move sends kCGEventLeftMouseDragged (6), not kCGEventMouseMoved (5)
  await driver.mouseDown('left', 0.25, 0.25);
  await driver.moveMouse(0.5, 0.5);
  assert.equal(events[0].args[0], 1);
  assert.equal(events[1].args[0], 6);

  // Cmd + C tracks modifier mask and releaseAllKeys clears keys and held mouse buttons
  await driver.keyDown('MetaLeft');
  await driver.keyDown('KeyC');
  assert.equal(events[3].args[0], mapBrowserCodeToMacVK('KeyC')?.vk);
  assert.equal(events[3].args[2], kCGEventFlagMaskCommand);

  await driver.releaseAllKeys();
  assert.deepEqual(driver.getPressedKeysSnapshot(), []);
});

test('FocusModeManager enables overlay + input blocker and restores cleanly on failure or disable', () => {
  const trace: string[] = [];
  let panicCount = 0;

  const focus = new FocusModeManager(
    () => {
      panicCount += 1;
    },
    {
      showAll: () => trace.push('overlay:show'),
      hideAll: () => trace.push('overlay:hide'),
    },
    {
      isSupported: true,
      enable: (onPanic) => {
        trace.push('input:lock');
        assert.equal(typeof onPanic, 'function');
        return true;
      },
      disable: () => trace.push('input:unlock'),
    },
    createNoopVirtualDisplayController(),
  );

  assert.equal(focus.isAvailable, true);
  assert.deepEqual(focus.setEnabled(true), { ok: true });
  assert.equal(focus.isEnabled, true);
  assert.deepEqual(trace, ['overlay:show', 'input:lock']);

  // Restore unlocks input BEFORE hiding black overlay
  focus.restore();
  assert.equal(focus.isEnabled, false);
  assert.deepEqual(trace, ['overlay:show', 'input:lock', 'input:unlock', 'overlay:hide']);

  // Failure to lock local input rolls back overlay
  const rollbackTrace: string[] = [];
  const failingFocus = new FocusModeManager(
    () => undefined,
    {
      showAll: () => rollbackTrace.push('overlay:show'),
      hideAll: () => rollbackTrace.push('overlay:hide'),
    },
    {
      isSupported: true,
      enable: () => false,
      disable: () => rollbackTrace.push('input:unlock'),
    },
    createNoopVirtualDisplayController(),
  );
  const res = failingFocus.setEnabled(true);
  assert.equal(res.ok, false);
  assert.equal(failingFocus.isEnabled, false);
  assert.deepEqual(rollbackTrace, ['overlay:show', 'overlay:hide']);
  assert.equal(panicCount, 0);
  assert.equal(REMOTE_INPUT_EXTRA_INFO, REMOTE_INPUT_USER_DATA);
});

test('FocusModeManager uses Virtual Display mode when available and restores topology cleanly', () => {
  const trace: string[] = [];
  assert.equal(isVirtualDisplayAdapter('Virtual Display Driver', 'Root\\MttVDD'), true);
  assert.equal(isVirtualDisplayAdapter('Intel(R) UHD Graphics', 'PCI\\VEN_8086'), false);

  const focus = new FocusModeManager(
    () => undefined,
    {
      showAll: (opts) => trace.push(`overlay:show:${opts?.excludePrimaryOrigin ? 'phys-only' : 'all'}`),
      hideAll: () => trace.push('overlay:hide'),
    },
    {
      isSupported: true,
      enable: () => {
        trace.push('input:lock');
        return true;
      },
      disable: () => trace.push('input:unlock'),
    },
    {
      ...createNoopVirtualDisplayController(),
      isAvailable: () => true,
      activate: () => {
        trace.push('vdd:activate');
        return {
          physicalDeviceName: '\\\\.\\DISPLAY1',
          virtualDeviceName: '\\\\.\\DISPLAY2',
          virtualWidth: 1920,
          virtualHeight: 1080,
          physicalMovedX: 1920,
          physicalMovedY: 0,
          physicalWidth: 1920,
          physicalHeight: 1080,
        };
      },
      restore: () => {
        trace.push('vdd:restore');
        return true;
      },
      clipCursorToPrimary: (w, h) => trace.push(`clip:${w}x${h}`),
      releaseCursorClip: () => trace.push('clip:release'),
      moveUserWindowsToPrimary: () => trace.push('windows:move'),
      restoreMovedWindows: () => trace.push('windows:restore'),
    },
  );

  const res = focus.setEnabled(true);
  assert.deepEqual(res, { ok: true });
  assert.equal(focus.isVirtualDisplayActive, true);
  assert.deepEqual(trace, [
    'vdd:activate',
    'overlay:show:phys-only',
    'windows:move',
    'clip:1920x1080',
    'input:lock',
  ]);

  focus.restore();
  assert.equal(focus.isEnabled, false);
  assert.equal(focus.isVirtualDisplayActive, false);
  assert.deepEqual(trace, [
    'vdd:activate',
    'overlay:show:phys-only',
    'windows:move',
    'clip:1920x1080',
    'input:lock',
    'input:unlock',
    'clip:release',
    'overlay:hide',
    'windows:restore',
    'vdd:restore',
  ]);
});

test('FocusModeManager setEnabledAsync uses activateAsync when provided and cleans up on restore', async () => {
  const trace: string[] = [];
  const focus = new FocusModeManager(
    () => undefined,
    {
      showAll: (opts) => trace.push(`overlay:show:${opts?.excludePrimaryOrigin ? 'phys-only' : 'all'}`),
      hideAll: () => trace.push('overlay:hide'),
    },
    {
      isSupported: true,
      enable: () => {
        trace.push('input:lock');
        return true;
      },
      disable: () => trace.push('input:unlock'),
    },
    {
      ...createNoopVirtualDisplayController(),
      isAvailable: () => true,
      activate: () => {
        throw new Error('sync activate should not run when activateAsync is provided');
      },
      activateAsync: async () => {
        await new Promise((r) => setTimeout(r, 10));
        trace.push('vdd:activateAsync');
        return {
          physicalDeviceName: 'display:1',
          virtualDeviceName: 'display:5',
          virtualWidth: 1440,
          virtualHeight: 900,
          physicalMovedX: 1440,
          physicalMovedY: 0,
          physicalWidth: 1440,
          physicalHeight: 900,
        };
      },
      restore: () => {
        trace.push('vdd:restore');
        return true;
      },
      moveUserWindowsToPrimary: () => trace.push('windows:move'),
      restoreMovedWindows: () => trace.push('windows:restore'),
    },
  );

  const res = await focus.setEnabledAsync(true);
  assert.deepEqual(res, { ok: true });
  assert.equal(focus.isVirtualDisplayActive, true);
  assert.deepEqual(trace, ['vdd:activateAsync', 'overlay:show:phys-only', 'windows:move', 'input:lock']);

  await focus.setEnabledAsync(false);
  assert.equal(focus.isEnabled, false);
  assert.equal(focus.isVirtualDisplayActive, false);
  assert.deepEqual(trace.slice(-4), ['input:unlock', 'overlay:hide', 'windows:restore', 'vdd:restore']);
});

test('classifyIceStats distinguishes direct P2P vs TURN relay candidate pairs', () => {
  assert.equal(
    classifyIceStats([
      { type: 'transport', selectedCandidatePairId: 'pair-1' },
      { type: 'candidate-pair', id: 'pair-1', localCandidateId: 'c1', remoteCandidateId: 'c2' },
      { type: 'local-candidate', id: 'c1', candidateType: 'srflx' },
      { type: 'remote-candidate', id: 'c2', candidateType: 'host' },
    ]),
    'direct',
  );

  assert.equal(
    classifyIceStats([
      { type: 'candidate-pair', id: 'pair-2', nominated: true, localCandidateId: 'c3', remoteCandidateId: 'c4' },
      { type: 'local-candidate', id: 'c3', candidateType: 'relay' },
      { type: 'remote-candidate', id: 'c4', candidateType: 'srflx' },
    ]),
    'relay',
  );
});

test('isVirtualAdapterPath detects virtual CCD adapter paths without false positives', () => {
  assert.equal(isVirtualAdapterPath('\\\\?\\ROOT#DISPLAY#0000#{1ca05180-a699-450a-9a0c-de4fbe3ddd89}'), true);
  assert.equal(isVirtualAdapterPath('\\\\?\\ROOT#MTTVDD#0000#{1ca05180-a699-450a-9a0c-de4fbe3ddd89}'), true);
  assert.equal(isVirtualAdapterPath('\\\\?\\PCI#VEN_8086&DEV_9B41&SUBSYS_09EC1028&REV_02#3&11583659&0&10'), false);
});

test('WindowsInputDriver accumulates gentle scroll deltas, filters diagonal noise, and scales cleanly', async () => {
  const wheelCalls: Array<{ mouseData: number; dwFlags: number }> = [];
  const driver = new WindowsInputDriver((pt) => pt, {
    sendMouseInput: (_dx, _dy, mouseData, dwFlags) => wheelCalls.push({ mouseData, dwFlags }),
    sendKeyInput: () => undefined,
    getVirtualScreen: () => ({ x: 0, y: 0, width: 1920, height: 1080 }),
  });

  // Gentle 6px deltas with accidental 1px horizontal noise: filters horizontal HWHEEL and flushes >= 30 step (-31)
  await driver.scroll(1, 6);
  await driver.scroll(-1, 6);
  assert.equal(wheelCalls.length, 1);
  assert.equal(wheelCalls[0].mouseData | 0, -31);
  assert.equal(wheelCalls[0].dwFlags, 0x0800);

  // Standard 100px scroll with 2.2x gain (plus -0.68 remainder) => -264 Win32 wheel units
  wheelCalls.length = 0;
  await driver.scroll(0, 100);
  assert.deepEqual(
    wheelCalls.map((c) => c.mouseData | 0),
    [-264],
  );
});

test('buildMidnightRainOverlayDataUrl renders Midnight Rain canvas with Boss is working label only', () => {
  const url = buildMidnightRainOverlayDataUrl();
  assert.ok(url.startsWith('data:text/html;charset=utf-8,'));
  const html = decodeURIComponent(url.slice('data:text/html;charset=utf-8,'.length));
  assert.ok(html.includes('<canvas id="rain">'));
  assert.ok(html.includes('Boss is working'));
  assert.ok(!html.includes('do not touch me'));
});
