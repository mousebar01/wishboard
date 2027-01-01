import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { parseCandidateResult } from '../dist/candidate.js';
import { normalizeSpec } from '../dist/spec.js';
import { expandSpec } from '../dist/compiler.js';
import { ROOT, readJson } from '../dist/util.js';

const BIN = path.join(ROOT, 'dist', 'cli.js');
const sample = readJson(path.join(ROOT, 'examples', 'wish-usb-led', 'spec.json')) as Record<string, unknown>;
const candidateSpec = {
  ...sample,
  blocks: (sample.blocks as Record<string, unknown>[]).map(block => {
    const { origin: _origin, ...rest } = block;
    return rest;
  }),
};

function runCli(args: string[]) {
  try {
    return { status: 0, stdout: execFileSync(process.execPath, [BIN, ...args], {
      encoding: 'utf8', maxBuffer: 16 * 1024 * 1024, stdio: 'pipe', env: { ...process.env, PATH: '', LCEDA_PRO_CLI: '' },
    }), stderr: '' };
  } catch (error) {
    const e = error as { status?: number | null; stdout?: string | Buffer; stderr?: string | Buffer };
    return { status: typeof e.status === 'number' ? e.status : -1, stdout: String(e.stdout ?? ''), stderr: String(e.stderr ?? '') };
  }
}

test('candidate result normalizes and expands its WishSpec', () => {
  const raw = { schemaVersion: '0.1', kind: 'candidate', spec: candidateSpec, defaults: ['  1 kΩ 为功能块默认值；不是用户指定值。 '] };
  const result = parseCandidateResult(raw);
  assert.equal(result.kind, 'candidate');
  if (result.kind !== 'candidate') return;
  assert.deepEqual(result.spec, normalizeSpec(candidateSpec));
  assert.doesNotThrow(() => expandSpec(result.spec));
  assert.deepEqual(result.defaults, ['1 kΩ 为功能块默认值；不是用户指定值。']);
});

test('candidate rejects wrong schema, extra fields and unbuildable specs', () => {
  const base = { schemaVersion: '0.1', kind: 'candidate', spec: candidateSpec, defaults: [] };
  for (const bad of [
    { ...base, schemaVersion: '0.2' },
    { ...base, extra: true },
    { ...base, defaults: undefined },
    { ...base, defaults: [''] },
    { ...base, spec: { ...sample, blocks: [{ type: 'unknown-block' }] } },
    { ...base, spec: { ...sample, blocks: [{ type: 'usb-c-power', params: { unknownParam: 1 } }] } },
  ]) assert.throws(() => parseCandidateResult(bad), /candidate|schemaVersion|defaults|spec|block|parameter/);
});

test('candidate rejects coordinates and invalid or misplaced block parameters', () => {
  const base = { schemaVersion: '0.1', kind: 'candidate', defaults: [] };
  const withBlocks = (blocks: unknown[]) => ({
    ...base,
    spec: { name: 'candidate-check', wish: '测试候选限制', blocks },
  });
  assert.throws(() => parseCandidateResult(withBlocks([
    { type: 'usb-c-power' },
    { type: 'usb-led-indicator', origin: [950, 500] },
  ])), /origin/);
  assert.throws(() => parseCandidateResult(withBlocks([
    { type: 'usb-c-power' },
    { type: 'li-ion-charger', chargeCurrentMa: 100 },
  ])), /unknown block field/);
  for (const value of [[500], 500.1, '500']) {
    assert.throws(() => parseCandidateResult(withBlocks([
      { type: 'usb-c-power' },
      { type: 'li-ion-charger', params: { chargeCurrentMa: value } },
    ])), /chargeCurrentMa/);
  }
  assert.throws(() => parseCandidateResult(withBlocks([{ type: 'usb-led-indicator' }])), /requires/);
});

test('clarify and unsupported results are strict alternatives', () => {
  assert.deepEqual(parseCandidateResult({ schemaVersion: '0.1', kind: 'clarify', question: ' 用哪种供电？ ' }),
    { schemaVersion: '0.1', kind: 'clarify', question: '用哪种供电？' });
  assert.deepEqual(parseCandidateResult({ schemaVersion: '0.1', kind: 'unsupported', reasons: [' 当前只支持 500 mA。 '] }),
    { schemaVersion: '0.1', kind: 'unsupported', reasons: ['当前只支持 500 mA。'] });
  for (const bad of [
    { schemaVersion: '0.1', kind: 'clarify', question: '', spec: sample },
    { schemaVersion: '0.1', kind: 'clarify', question: 'x', spec: sample },
    { schemaVersion: '0.1', kind: 'unsupported', reasons: [] },
    { schemaVersion: '0.1', kind: 'unsupported', reasons: ['ok'], spec: sample },
  ]) assert.throws(() => parseCandidateResult(bad));
});

test('CLI candidate validates, writes a normalized spec and can feed offline compile', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wishboard-candidate-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const input = path.join(dir, 'result.json');
  fs.writeFileSync(input, JSON.stringify({ schemaVersion: '0.1', kind: 'candidate', spec: candidateSpec, defaults: [] }));
  const specFile = path.join(dir, 'spec.json');
  const r = runCli(['candidate', input, '--out', specFile]);
  assert.equal(r.status, 0, r.stderr);
  assert.equal((JSON.parse(r.stdout) as { kind: string }).kind, 'candidate');
  assert.deepEqual(JSON.parse(fs.readFileSync(specFile, 'utf8')), normalizeSpec(candidateSpec));
  const out = path.join(dir, 'out');
  const c = runCli(['compile', specFile, '--out', out]);
  assert.equal(c.status, 0, c.stderr);
  assert.ok(fs.existsSync(path.join(out, 'design.json')));
  const existing = path.join(dir, 'existing.json');
  fs.writeFileSync(existing, 'keep');
  const again = runCli(['candidate', input, '--out', existing]);
  assert.equal(again.status, 1);
  assert.equal(fs.readFileSync(existing, 'utf8'), 'keep');
});

test('checked-in USB LED candidate validates and produces offline design with report', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wishboard-candidate-example-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const input = path.join(ROOT, 'examples', 'wish-usb-led', 'candidate.json');
  const specFile = path.join(dir, 'spec.json');
  const c = runCli(['candidate', input, '--out', specFile]);
  assert.equal(c.status, 0, c.stderr);
  const out = path.join(dir, 'out');
  const compiled = runCli(['compile', specFile, '--out', out]);
  assert.equal(compiled.status, 0, compiled.stderr);
  const validation = JSON.parse(fs.readFileSync(path.join(out, 'validation-report.json'), 'utf8')) as { valid: boolean; warnings: { code: string }[] };
  assert.equal(validation.valid, true);
  assert.ok(validation.warnings.some(item => item.code === 'BLOCK_EXPERIMENTAL'));
  assert.ok(fs.existsSync(path.join(out, 'design.json')));
});

test('CLI candidate keeps clarify/unsupported as results and rejects invalid input', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wishboard-candidate-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const clarify = path.join(dir, 'clarify.json');
  fs.writeFileSync(clarify, JSON.stringify({ schemaVersion: '0.1', kind: 'clarify', question: '供电是多少？' }));
  const r = runCli(['candidate', clarify]);
  assert.equal(r.status, 0, r.stderr);
  assert.equal((JSON.parse(r.stdout) as { kind: string }).kind, 'clarify');
  const out = path.join(dir, 'spec.json');
  assert.equal(runCli(['candidate', clarify, '--out', out]).status, 1);
  assert.ok(!fs.existsSync(out));
  const bad = path.join(dir, 'bad.json');
  fs.writeFileSync(bad, JSON.stringify({ schemaVersion: '0.1', kind: 'candidate', spec: sample }));
  const badRun = runCli(['candidate', bad]);
  assert.equal(badRun.status, 1);
  assert.match(badRun.stderr, /defaults/);
});
