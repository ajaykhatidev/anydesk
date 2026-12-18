import test from 'node:test';
import assert from 'node:assert/strict';
import {
  clientPointToNormalized,
  computeRenderedVideoRect,
  normalizeWheelDeltas,
} from '../src/lib/videoCoords.js';
import { translateKeyForHost, translateKeyForWindows } from '../src/lib/keyTranslate.js';
import { detectVisitorOs } from '../src/lib/platform.js';

test('computeRenderedVideoRect removes top/bottom letterbox bars accurately', () => {
  // 16:10 viewport (1600x1000) displaying 16:9 stream (1920x1080) -> height should be 900, top offset 50
  const rendered = computeRenderedVideoRect(
    { left: 0, top: 0, width: 1600, height: 1000 },
    1920,
    1080,
  );
  assert.equal(rendered.left, 0);
  assert.equal(rendered.top, 50);
  assert.equal(rendered.width, 1600);
  assert.equal(rendered.height, 900);

  // Clicking top black bar (y=20) should report inside: false
  const barClick = clientPointToNormalized(800, 20, rendered);
  assert.equal(barClick.inside, false);
  assert.equal(barClick.y, 0);

  // Clicking exact center (x=800, y=500) -> (0.5, 0.5)
  const centerClick = clientPointToNormalized(800, 500, rendered);
  assert.equal(centerClick.inside, true);
  assert.equal(centerClick.x, 0.5);
  assert.equal(centerClick.y, 0.5);
});

test('normalizeWheelDeltas scales line and page scroll modes and preserves gentle deltas', () => {
  assert.deepEqual(normalizeWheelDeltas(0, 3, 1), { deltaX: 0, deltaY: 96 });
  assert.deepEqual(normalizeWheelDeltas(0, -1, 2), { deltaX: 0, deltaY: -400 });
  assert.deepEqual(normalizeWheelDeltas(0, 0.4, 0), { deltaX: 0, deltaY: 0.4 });
  assert.deepEqual(normalizeWheelDeltas(-0, 0, 0), { deltaX: 0, deltaY: 0 });
});

test('translateKeyForWindows maps Mac Cmd to Ctrl when enabled', () => {
  assert.deepEqual(translateKeyForWindows('MetaLeft', 'Meta', true), {
    code: 'ControlLeft',
    key: 'Control',
  });
  assert.deepEqual(translateKeyForWindows('MetaLeft', 'Meta', false), {
    code: 'MetaLeft',
    key: 'Meta',
  });
});

test('translateKeyForHost maps Ctrl to Mac Cmd when targeting darwin host', () => {
  assert.deepEqual(translateKeyForHost('ControlLeft', 'Control', true, 'darwin'), {
    code: 'MetaLeft',
    key: 'Meta',
  });
  assert.deepEqual(translateKeyForHost('MetaLeft', 'Meta', false, 'darwin'), {
    code: 'MetaLeft',
    key: 'Meta',
  });
});

test('detectVisitorOs distinguishes mac, windows, and other platforms', () => {
  assert.equal(detectVisitorOs('MacIntel', 'Mozilla/5.0 (Macintosh; Intel Mac OS X)'), 'mac');
  assert.equal(detectVisitorOs('Win32', 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)'), 'windows');
  assert.equal(detectVisitorOs('Linux x86_64', 'Mozilla/5.0 (X11; Linux x86_64)'), 'other');
});
