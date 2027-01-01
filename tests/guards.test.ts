import test from 'node:test';
import assert from 'node:assert/strict';
import { compileDesign, expandSpec } from '../dist/compiler.js';
import { loadGeometry } from '../dist/build.js';
import { routeBoard, type Footprint, type Obstacle, type RouterPad } from '../dist/router.js';
import { normalizeSpec } from '../dist/spec.js';
import { ROOT, readJson } from '../dist/util.js';

const spec = normalizeSpec(readJson(`${ROOT}/examples/wish-usb-led/spec.json`));

test('block IDs cannot alias local nets after normalization', () => {
  const blocks = ['front-a', 'FRONT_A'].map(id => ({ type: 'usb-c-power', id }));
  assert.throws(() => expandSpec({ ...spec, blocks }), /prefix collision/);
});

test('invalid constraints are not silently replaced by defaults', () => {
  for (const override of [{ schemaVersion: '2' }, { locks: {} }, { rules: { clearance: -1 } },
    { rules: { minDrill: 30 } }, { rules: { trackWidht: 8 } }]) {
    assert.throws(() => expandSpec({ ...spec, ...override }), { code: 'SPEC_INVALID' });
  }
  for (const override of [{ origin: [100] }, { params: { ccResistr: '1k' } }]) {
    assert.throws(() => expandSpec({ ...spec, blocks: [{ ...spec.blocks[0], ...override }] }), /origin|parameter/);
  }
});

test('missing pads and malformed cutouts block compilation', () => {
  const geometry = loadGeometry();
  const fp = geometry.C165948.footprint;
  fp.pads.pop();
  assert.throws(() => compileDesign(spec, null, { geometry }), /missing pad/);
  Object.assign(fp.cutouts[0], { r: null });
  assert.throws(() => compileDesign(spec, null, { geometry }), /invalid cutout/);
});

test('two unreachable pads do not count as one failure', () => {
  const pads: RouterPad[] = [100, 450, 800].map((x, i) => ({ num: i + 1, boardAt: [x, 200], width: 20, height: 20, net: 'A', layer: 1 }));
  const cutouts: Obstacle[] = [250, 650].map(x => ({ kind: 'rect' as const, x1: x, x2: x + 20, y1: 0, y2: 400 }));
  const footprints: Footprint[] = [{ ref: 'J1', pads, cutouts }];
  const result = routeBoard({ board: { width: 900, height: 400 }, footprints });
  assert.equal(result.failures.length, 2);
  assert.deepEqual(result.netStats.A, { pads: 3, routed: 1 });
});
