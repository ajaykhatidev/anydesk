import test from 'node:test';
import assert from 'node:assert/strict';
import { ControlGuard } from '../src/main/security/controlGuard.js';
import { mapBrowserCodeToWindowsVK } from '../src/main/input/keyMap.js';
import { mapNormalizedToVirtualDesktop, WindowsInputDriver } from '../src/main/input/WindowsInputDriver.js';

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
