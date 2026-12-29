import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeSpec, DEFAULT_BOARD } from '../dist/spec.js';
import { planFromWish, specFromWish } from '../dist/wish.js';

test('normalizeSpec applies defaults and keeps explicit blocks', () => {
  const spec = normalizeSpec({
    name: 'demo',
    wish: 'demo wish',
    blocks: [{ type: 'usb-c-power' }],
  });
  assert.equal(spec.schemaVersion, '0.1');
  assert.deepEqual(spec.board, DEFAULT_BOARD);
  assert.equal(spec.blocks[0].id, 'usb_c_power_1');
  assert.equal(spec.rules.clearance, 8);
});

test('normalizeSpec rejects invalid specs', () => {
  assert.throws(() => normalizeSpec({ name: 'x', wish: 'y', blocks: [] }), /blocks must be a non-empty array/);
  assert.throws(() => normalizeSpec({ name: 'x', wish: 'y', blocks: [{ type: 'usb-c-power' }], board: { width: 0, height: 10, layers: 2 } }), /board\.width/);
  assert.throws(() => normalizeSpec({ name: 'x', wish: 'y', blocks: [{ type: 'usb-c-power' }], board: { width: 10, height: 10, layers: 4 } }), /only 2-layer/);
  assert.throws(() => normalizeSpec({ name: 'x', wish: 'y', blocks: [{ id: 'a', type: 'usb-c-power' }, { id: 'a', type: 'usb-led-indicator' }] }), /duplicate block id/);
});

test('planFromWish maps supported wishes to the block library', () => {
  assert.deepEqual(planFromWish('锂电池供电的 555 呼吸灯板，要能 Type-C 充电').types, ['usb-c-power', 'li-ion-charger', 'ne555-astable-led']);
  assert.deepEqual(planFromWish('Type-C 给单节锂电池充电的 TP4056 充电板').types, ['usb-c-power', 'li-ion-charger']);
  assert.deepEqual(planFromWish('USB-C 供电的红色 LED 指示灯板').types, ['usb-c-power', 'usb-led-indicator']);
  assert.throws(() => planFromWish('做一个会飞的机器人'), (e: unknown) => e instanceof Error && 'code' in e && e.code === 'WISH_UNSUPPORTED');
});

test('specFromWish emits a normalized spec with origins and acceptance', () => {
  const spec = specFromWish('锂电池供电的 555 呼吸灯板，要能 Type-C 充电');
  assert.equal(spec.name, 'wish-555-breath');
  assert.equal(spec.blocks.length, 3);
  assert.ok(spec.blocks.every(b => Array.isArray(b.origin) && b.origin.length === 2));
  assert.ok(spec.locks.length >= 1);
  assert.ok(spec.acceptance.length >= 1);
  // round-trip through normalizeSpec
  assert.doesNotThrow(() => normalizeSpec(spec));
});
