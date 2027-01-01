import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeSpec, DEFAULT_BOARD } from '../dist/spec.js';
import { ROOT, readJson } from '../dist/util.js';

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
  assert.throws(() => normalizeSpec({ name: 'x', wish: 'y', blocks: [{ type: 'usb-c-power' }], typo: true }), /unknown WishSpec field/);
  assert.throws(() => normalizeSpec({ name: 'x', wish: 'y', blocks: [{ type: 'usb-c-power' }], board: { width: 10, height: 10, layers: 2, depht: 4 } }), /unknown board field/);
  assert.throws(() => normalizeSpec({ name: 'x', wish: 'y', blocks: [{ type: 'li-ion-charger', chargeCurrentMa: 100 }] }), /unknown block field/);
});

test('example specs preserve explicit blocks, origins and constraints', () => {
  const examples = {
    'wish-usb-led': ['usb-c-power', 'usb-led-indicator'],
    'wish-usb-charger': ['usb-c-power', 'li-ion-charger'],
    'wish-555-breath': ['usb-c-power', 'li-ion-charger', 'ne555-astable-led'],
  };
  for (const [name, types] of Object.entries(examples)) {
    const spec = normalizeSpec(readJson(`${ROOT}/examples/${name}/spec.json`));
    assert.equal(spec.name, name);
    assert.deepEqual(spec.blocks.map(b => b.type), types);
    assert.ok(spec.blocks.every(b => b.origin?.length === 2));
    assert.ok(spec.locks.length && spec.acceptance.length);
    assert.deepEqual(normalizeSpec(spec), spec);
  }
});
