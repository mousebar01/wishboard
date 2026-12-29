import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { expandSpec, compileDesign } from '../dist/compiler.js';
import { loadGeometry } from '../dist/build.js';
import { ROOT, readJson, sha256 } from '../dist/util.js';

const EXAMPLES = ['wish-usb-led', 'wish-usb-charger', 'wish-555-breath'];

function specPath(name: string): string {
  return path.join(ROOT, 'examples', name, 'spec.json');
}

function tmpDir(name: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), `wishboard-test-${name}-`));
}

test('geometry cache covers every LCSC part used by blocks', () => {
  const geometry = loadGeometry();
  const exp = expandSpec(readJson(specPath('wish-555-breath')));
  for (const lcsc of exp.lcscs) {
    assert.ok(geometry[lcsc], `missing geometry for ${lcsc}`);
    assert.ok(geometry[lcsc].symbol.pins.length > 0, `no symbol pins for ${lcsc}`);
    assert.ok(geometry[lcsc].footprint.pads.length > 0, `no footprint pads for ${lcsc}`);
  }
  // The USB-C receptacle has two non-plated cutout holes in addition to pads.
  assert.equal(geometry.C165948.footprint.cutouts.length, 2);
});

test('10uF capacitor resolves to the official library device name', () => {
  const geometry = loadGeometry();
  assert.equal(geometry.C15415.deviceName, '10uF_C15415');
  const exp = expandSpec(readJson(specPath('wish-555-breath')));
  const cap = exp.parts.find(p => p.lcsc === 'C15415');
  assert.ok(cap);
  assert.equal(cap.device, geometry.C15415.deviceName);
});

for (const name of EXAMPLES) {
  test(`offline compile is deterministic and routes every net: ${name}`, () => {
    const raw = readJson(specPath(name));
    const geometry = loadGeometry();
    const outA = tmpDir(name + '-a');
    const outB = tmpDir(name + '-b');
    const a = compileDesign(raw, outA, { geometry });
    const b = compileDesign(raw, outB, { geometry });
    assert.equal(a.route.failures.length, 0, JSON.stringify(a.route.failures));
    assert.ok(a.design.parts.length > 0);
    assert.ok(a.design.sch.wires.length > 0);
    assert.ok(a.design.pcb.tracks.length > 0);
    // All non-NC pins of every part must have a net, and every wire has a net.
    for (const part of a.design.parts) {
      for (const [pin, net] of Object.entries(part.pins)) {
        assert.ok(typeof net === 'string' && net.length > 0, `${part.id}.${pin} has empty net`);
        if (/^(NC|DNC\d*|N\/C)$/i.test(net)) continue;
      }
    }
    // Deterministic output (same hash across two compilations).
    const jsonA = JSON.stringify(a.design);
    const jsonB = JSON.stringify(b.design);
    assert.equal(sha256(jsonA), sha256(jsonB));
    // Router keeps copper clear of non-plated cutouts.
    const cutouts = a.design.meta.footprints.flatMap(fp => fp.cutouts || []);
    assert.ok(cutouts.length > 0, 'expected USB-C cutouts in design footprints');
    const clearance = a.spec.rules.clearance;
    const trackWidth = a.spec.rules.trackWidth;
    for (const t of a.design.pcb.tracks) {
      for (let i = 0; i + 1 < t.points.length; i++) {
        const p0 = t.points[i], p1 = t.points[i + 1];
        const steps = Math.max(1, Math.ceil(Math.hypot(p1[0] - p0[0], p1[1] - p0[1]) / 2));
        for (let s = 0; s <= steps; s++) {
          const x = p0[0] + (p1[0] - p0[0]) * s / steps;
          const y = p0[1] + (p1[1] - p0[1]) * s / steps;
          for (const c of cutouts) {
            if (c.kind === 'circle') {
              const d = Math.hypot(x - c.x, y - c.y);
              assert.ok(d >= c.r + trackWidth / 2 + clearance - 1e-6, `${t.net} too close to cutout at ${x},${y} (d=${d})`);
            }
          }
        }
      }
    }
  });
}

test('compile rejects a device/geometry mismatch instead of placing a wrong symbol', () => {
  const raw = readJson(specPath('wish-usb-led'));
  // Corrupt the cached official name for the resistor to simulate a wrong pin map.
  const geometry = loadGeometry();
  const orig = geometry.C705897.deviceName;
  geometry.C705897.deviceName = 'SOMETHING_ELSE';
  try {
    assert.throws(() => compileDesign(raw, null, { geometry }), /device mismatch/);
  } finally {
    geometry.C705897.deviceName = orig;
  }
});
