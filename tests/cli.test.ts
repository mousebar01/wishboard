import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { ROOT } from '../dist/util.js';

const BIN = path.join(ROOT, 'dist', 'cli.js');

function runCli(args: string[], opts: { cwd?: string } = {}): { status: number; stdout: string; stderr: string } {
  try {
    return { status: 0, stdout: execFileSync(process.execPath, [BIN, ...args], {
      encoding: 'utf8', maxBuffer: 16 * 1024 * 1024, stdio: 'pipe',
      env: { ...process.env, PATH: '', LCEDA_PRO_CLI: '' }, ...opts,
    }), stderr: '' };
  } catch (error) {
    const e = error as { status?: number | null; stdout?: string | Buffer; stderr?: string | Buffer };
    return { status: typeof e.status === 'number' ? e.status : -1, stdout: String(e.stdout ?? ''), stderr: String(e.stderr ?? '') };
  }
}

test('CLI --help lists core commands and supported blocks', () => {
  const r = runCli(['--help']);
  assert.equal(r.status, 0);
  for (const word of ['demo', 'compile', 'build', 'inspect', 'lib refresh', 'usb-led-indicator']) {
    assert.match(r.stdout, new RegExp(word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
  }
});

test('CLI rejects invalid arguments before reading specs or starting live work', () => {
  for (const args of [
    ['compile', 'missing.json', '--out'], ['build', 'missing.json', '--out', '--live'],
    ['compile', 'missing.json', '--out', ''], ['compile', 'missing.json', '--live'],
    ['inspect', 'missing.json', '--out', 'x'], ['inspect', 'missing.json', '--json'],
    ['demo', '--spec', '--live'], ['demo', '--live', '--live'],
    ['demo', '--out', 'x', '--out', 'y'], ['demo', 'spec.json', '--live'],
    ['build', 'missing.json', 'extra'], ['lib', 'refresh', 'extra'], ['lib', 'refresh', '--live'],
  ]) {
    const r = runCli(args);
    assert.equal(r.status, 2, `${args.join(' ')}: ${r.stderr}`);
    assert.match(r.stderr, /参数/);
  }
});

test('CLI demo defaults to offline compilation outside the repo', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wishboard-demo-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const r = runCli(['demo', '--out', 'offline'], { cwd: dir });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /demo offline/);
  assert.ok(fs.existsSync(path.join(dir, 'offline', 'design.json')));
});

test('CLI inspect prints expanded parts, nets and formulas', () => {
  const r = runCli(['inspect', path.join(ROOT, 'examples', 'wish-555-breath', 'spec.json')]);
  assert.equal(r.status, 0, r.stderr);
  const info = JSON.parse(r.stdout) as { parts: unknown[]; nets: Record<string, string[]>; formulas: unknown[] };
  assert.equal(info.parts.length, 19);
  assert.ok(info.nets.VBAT.includes('U1.5'));
  assert.ok(info.formulas.length >= 3);
});

test('CLI compile succeeds for all three example specs (offline)', () => {
  for (const name of ['wish-usb-led', 'wish-usb-charger', 'wish-555-breath']) {
    const out = fs.mkdtempSync(path.join(os.tmpdir(), 'wishboard-compile-'));
    const r = runCli(['compile', path.join(ROOT, 'examples', name, 'spec.json'), '--out', out]);
    assert.equal(r.status, 0, `${name}: ${r.stderr || r.stdout}`);
    assert.match(r.stdout, /compiled /);
    assert.ok(fs.existsSync(path.join(out, 'design.json')));
    assert.ok(fs.existsSync(path.join(out, 'route-report.json')));
  }
});
