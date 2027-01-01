import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { compareReadback, flattenDrc, summarizeSchDrc } from '../dist/build.js';
import { PHASE3_VERIFY_RELOAD } from '../dist/client-scripts.js';
import { createSkeleton } from '../dist/eprj3.js';
import { ROOT } from '../dist/util.js';

test('verbose DRC: missing or malformed evidence is not a clean result', () => {
  for (const value of [undefined, null, true, false, {}, [null], [{ name: 'Connection Error', list: [] }]]) {
    assert.equal(flattenDrc(value).pass, false);
    assert.equal(flattenDrc(value).count, null);
  }
  assert.equal(flattenDrc([]).pass, true);
  const result = flattenDrc([{ name: 'Connection Error', list: [
    { name: 'GND', list: [{ globalIndex: 'a' }, { globalIndex: 'b' }] },
  ] }]);
  assert.equal(result.pass, false);
  assert.equal(result.count, 2);
  assert.equal(result.items[0].path, 'Connection Error / GND');
});

test('schematic warnings require valid evidence and do not hide errors', () => {
  const warning = { type: 'warn', rule: 'ATTRMATCHCODE' };
  assert.equal(summarizeSchDrc([warning]).pass, true);
  for (const bad of [{}, { type: 'warn' }, { ...warning, list: null }, { type: 'error' }]) {
    assert.equal(summarizeSchDrc([warning, bad]).pass, false);
  }
});

test('readback distinguishes empty evidence from missing, invalid or duplicated data', () => {
  const design = { parts: [{ id: 'U1', pins: { 1: 'NC' } }], pcb: { place: { U1: [0, 0] }, tracks: [], vias: [] } } as unknown as Parameters<typeof compareReadback>[0];
  const component = { ref: 'U1', x: 0, y: 0, rotation: 0, pads: [{ num: '1', net: '' }] };
  const entry = { props: { Designator: 'U1' }, pinInfoMap: { 1: { net: '' } } };
  const checks = (components: Record<string, unknown>) => ({ netlistFile: { text: JSON.stringify({ components }) } });
  const valid = { components: [component], checks: checks({ a: entry }), tracks: { count: 0, lengthByNetLayer: {} }, vias: { count: 0, byNet: {} }, outline: { count: 1 } };
  const read = (patch: Record<string, unknown>) => compareReadback(design, { ...valid, ...patch });
  for (const row of Object.values(read({}))) assert.equal(row.pass, true);
  assert.equal(read({ components: [component, component] }).components.pass, false);
  assert.equal(read({ components: [{ ...component, pads: [{ num: '1' }] }] }).components.pass, false);
  assert.equal(read({ checks: checks({ a: entry, b: entry }) }).netlist.pass, false);
  assert.equal(read({ checks: checks({ a: entry, b: { props: { Designator: 'R9' }, pinInfoMap: {} } }) }).netlist.pass, false);
  assert.equal(read({ checks: checks({ a: { ...entry, pinInfoMap: { 1: { net: '' }, 2: { net: 'GND' } } } }) }).netlist.pass, false);
  assert.equal(read({ checks: checks({ a: { ...entry, pinInfoMap: { 1: {} } } }) }).netlist.pass, false);
  for (const key of ['tracks', 'vias'] as const) {
    assert.equal(read({ [key]: undefined })[key].pass, false);
    assert.equal(read({ [key]: { ...valid[key], count: 1 } })[key].pass, false);
  }
  assert.equal(read({ outline: { count: '1' } }).outline.pass, false);
  assert.equal(read({ tracks: { count: 1, lengthByNetLayer: { '|1': { count: 1, length: 8 } } } }).tracks.pass, false);
});

test('reload script rejects invalid primitive reads before coercion', async () => {
  const doc = () => [{ uuid: 'doc' }];
  const eda = {
    dmt_Schematic: { getAllSchematicsInfo: doc, getAllSchematicPagesInfo: doc }, dmt_Pcb: { getAllPcbsInfo: doc },
    dmt_EditorControl: { openDocument: async () => {} },
    pcb_PrimitiveComponent: { getAll: () => [{ designator: 'U1', pads: [{ net: '' }] }], getAllPinsByPrimitiveId: () => { throw Error('unavailable'); } },
    pcb_PrimitiveLine: { getAll: () => [{ netName: 'GND', startX: null, startY: 0, endX: 1, endY: 0 }] },
    pcb_PrimitiveVia: { getAll: () => '' }, pcb_PrimitivePolyline: { getAll: () => [] },
  };
  const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor as
    new (...source: string[]) => (...values: unknown[]) => Promise<{ errors: { step?: string }[] }>;
  const run = new AsyncFunction('eda', '__CLI__', 'setTimeout', PHASE3_VERIFY_RELOAD);
  const result = await run(eda, { args: { plan: { target: { sch: 'doc', sheet: 'doc', pcb: 'doc' } } } }, (fn: () => void) => fn());
  assert.deepEqual(result.errors.map(e => e.step), ['pads', 'tracks', 'vias']);
});

test('existing project and report survive repeat compile/build', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wishboard-guard-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const skeleton = createSkeleton(path.join(dir, 'project'), 'first');
  const initial = fs.readFileSync(skeleton.indexPath, 'utf8');
  assert.throws(() => createSkeleton(skeleton.dir, 'second'), { code: 'EEXIST' });
  for (const cmd of ['compile', 'build']) {
    const r = spawnSync(process.execPath, ['dist/cli.js', cmd, 'examples/wish-usb-led/spec.json', '--out', dir], { cwd: ROOT, encoding: 'utf8' });
    assert.equal(r.status, 1);
    assert.match(r.stderr, /目录非空/);
    assert.equal(fs.readFileSync(skeleton.indexPath, 'utf8'), initial);
    assert.deepEqual(fs.readdirSync(dir), ['project']);
  }
});

test('unknown case cannot produce a passing empty suite', () => {
  const r = spawnSync(process.execPath, ['dist-tests/run-cases.js', '--offline', '--only', 'missing'], { cwd: ROOT });
  assert.equal(r.status, 2);
});
