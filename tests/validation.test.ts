import test from 'node:test';
import assert from 'node:assert/strict';
import { listCapabilities } from '../dist/blocks.js';
import { validateDesign } from '../dist/validation.js';
import { ROOT, readJson } from '../dist/util.js';

function specWith(blocks: unknown[]) {
  return { name: 'validation-demo', wish: '测试组合校验', blocks };
}

test('three example designs satisfy block composition with experimental warnings', () => {
  for (const name of ['wish-usb-led', 'wish-usb-charger', 'wish-555-breath']) {
    const report = validateDesign(readJson(`${ROOT}/examples/${name}/spec.json`));
    assert.equal(report.valid, true, JSON.stringify(report.errors));
    assert.deepEqual(report.errors, []);
    assert.ok(report.warnings.some(item => item.code === 'BLOCK_EXPERIMENTAL'));
  }
});

test('missing power or battery providers block composition before layout', () => {
  const indicators = validateDesign(specWith([{ type: 'usb-led-indicator' }]));
  assert.equal(indicators.valid, false);
  assert.ok(indicators.errors.some(item => item.code === 'INTERFACE_REQUIRED_MISSING' && item.net === 'VBUS'));

  const chargers = validateDesign(specWith([{ type: 'li-ion-charger' }]));
  assert.equal(chargers.valid, false);
  assert.ok(chargers.errors.some(item => item.code === 'INTERFACE_REQUIRED_MISSING' && item.net === 'VBUS'));

  const timers = validateDesign(specWith([
    { type: 'usb-c-power' },
    { type: 'ne555-astable-led' },
  ]));
  assert.equal(timers.valid, false);
  assert.ok(timers.errors.some(item => item.code === 'INTERFACE_REQUIRED_MISSING' && item.net === 'VBAT'));
});

test('multiple declared power sources and instance limits are rejected', () => {
  const report = validateDesign(specWith([{ type: 'usb-c-power' }, { type: 'usb-c-power' }]));
  assert.equal(report.valid, false);
  assert.ok(report.errors.some(item => item.code === 'BLOCK_LIMIT_EXCEEDED'));
  assert.ok(report.errors.some(item => item.code === 'INTERFACE_PROVIDER_CONFLICT' && item.net === 'VBUS'));
});

test('review enforcement is explicit and capabilities expose interfaces', () => {
  const spec = readJson(`${ROOT}/examples/wish-usb-led/spec.json`);
  const report = validateDesign(spec, { requireReviewed: true });
  assert.equal(report.valid, false);
  assert.ok(report.errors.every(item => item.code === 'BLOCK_NOT_REVIEWED'));

  const capabilities = listCapabilities();
  const indicator = capabilities.find(item => item.type === 'usb-led-indicator');
  assert.ok(indicator);
  assert.equal(indicator.status, 'experimental');
  assert.deepEqual(indicator.interfaces.requires, [{ net: 'VBUS', kind: 'power', voltage: 5 }]);
});

test('strict validation rejects misplaced and malformed charge current values', () => {
  const base = [{ type: 'usb-c-power' }, { type: 'li-ion-charger' }];
  const misplaced = validateDesign({ ...specWith([{ type: 'usb-c-power' }, { type: 'li-ion-charger', chargeCurrentMa: 100 }]) });
  assert.equal(misplaced.valid, false);
  assert.ok(misplaced.errors.some(item => item.code === 'SPEC_INVALID' && /unknown block field/.test(item.message)));

  for (const value of [100, 500.1, '500', [500]]) {
    const blocks = base.map(block => block.type === 'li-ion-charger' ? { ...block, params: { chargeCurrentMa: value } } : block);
    const report = validateDesign(specWith(blocks));
    assert.equal(report.valid, false, `value ${JSON.stringify(value)}`);
    assert.ok(report.errors.some(item => item.code === 'INVALID_PARAMETER'));
  }
});
