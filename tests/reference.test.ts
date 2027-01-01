import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { parseReferenceRecord } from '../dist/reference.js';
import { ROOT, readJson } from '../dist/util.js';

const BIN = path.join(ROOT, 'dist', 'cli.js');
const sample = readJson(path.join(ROOT, 'docs', 'references', 'tp4056-datasheet.json')) as Record<string, unknown>;
const base = {
  schemaVersion: '0.1',
  id: 'ref-test',
  title: 'Reference test',
  status: 'extracted',
  sources: [{ id: 'ds', publisher: 'Maker', title: 'Datasheet', url: 'https://example.test/ds.pdf', accessed: '2026-12-31' }],
  facts: [{ id: 'f1', text: 'pin 1 is GND', source: 'ds', locator: 'page 1' }],
  components: [{ ref: 'U1', type: 'IC', pins: { 1: 'GND', 2: 'VCC', 3: 'NC' } }],
  nets: { GND: ['U1.1'], VCC: ['U1.2'] },
  limitations: [],
  uncertainties: [],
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

test('reference record accepts cited facts and a consistent pin/net graph', () => {
  const record = parseReferenceRecord(base);
  assert.equal(record.id, 'ref-test');
  assert.equal(record.status, 'extracted');
  assert.equal(record.components?.[0].pins['3'], 'NC');
  assert.deepEqual(record.nets, { GND: ['U1.1'], VCC: ['U1.2'] });
  const sampleRecord = parseReferenceRecord(sample);
  assert.equal(sampleRecord.status, 'extracted');
  assert.equal(sampleRecord.facts.length, 6);
  assert.ok(sampleRecord.uncertainties.length > 0);
  const application = parseReferenceRecord(readJson(path.join(ROOT, 'docs', 'references', 'tp4056-typical-application.json')));
  assert.equal(application.status, 'checked');
  assert.equal(application.components?.length, 12);
  assert.equal(Object.keys(application.nets || {}).length, 9);
});

test('reference record rejects unsupported citations and malformed sources', () => {
  for (const bad of [
    { ...base, facts: [{ ...base.facts[0], source: 'missing' }] },
    { ...base, facts: [{ ...base.facts[0], locator: ' ' }] },
    { ...base, sources: [{ ...base.sources[0], url: 'ftp://example.test/ds.pdf' }] },
    { ...base, sources: [{ ...base.sources[0], accessed: 'yesterday' }] },
    { ...base, schemaVersion: '0.2' },
    { ...base, extra: true },
  ]) assert.throws(() => parseReferenceRecord(bad));
});

test('reference record rejects dangling, duplicate or inconsistent net graphs', () => {
  for (const bad of [
    { ...base, components: [{ ...base.components[0], ref: 'U1' }, { ...base.components[0], ref: 'U1' }] },
    { ...base, nets: { GND: ['U1.1', 'U2.1'], VCC: ['U1.2'] } },
    { ...base, nets: { GND: ['U1.1', 'U1.1'], VCC: ['U1.2'] } },
    { ...base, nets: { GND: ['U1.1', 'U1.2'], VCC: [] } },
    { ...base, nets: { GND: ['U1.1'], VCC: ['U1.2'] }, components: [{ ...base.components[0], pins: { 1: 'GND', 2: 'GND' } }] },
    { ...base, nets: { GND: ['U1.1'] } },
    { ...base, components: [{ ...base.components[0], pins: { 1: 'GND', 2: 'VCC', 3: 'NC' } }], nets: { GND: ['U1.1'], VCC: ['U1.2'], NC: ['U1.3'] } },
  ]) assert.throws(() => parseReferenceRecord(bad));
});

test('checked reference passes automatic validation without human review and may retain uncertainties', () => {
  const checked = { ...base, status: 'checked', uncertainties: ['NTC value not printed'] };
  const record = parseReferenceRecord(checked);
  assert.equal(record.status, 'checked');
  assert.deepEqual(record.uncertainties, ['NTC value not printed']);
  assert.equal(record.review, undefined);
  const noGraph: Record<string, unknown> = { ...base, status: 'checked' };
  delete noGraph.components;
  delete noGraph.nets;
  for (const bad of [
    noGraph,
    { ...checked, review: { reviewer: 'Engineer', reviewedAt: '2026-12-31' } },
  ]) assert.throws(() => parseReferenceRecord(bad));
});

test('reviewed reference requires a reviewer, date and no open uncertainties', () => {
  const reviewed = { ...base, status: 'reviewed', review: { reviewer: 'Engineer', reviewedAt: '2026-12-31' } };
  const ok = parseReferenceRecord(reviewed);
  assert.equal(ok.review?.reviewer, 'Engineer');
  for (const bad of [
    { ...reviewed, review: undefined },
    { ...reviewed, uncertainties: ['pin 3 still unclear'] },
    { ...base, review: { reviewer: 'Engineer', reviewedAt: '2026-12-31' } },
    { ...reviewed, review: { reviewer: 'Engineer', reviewedAt: '31/12/2026' } },
  ]) assert.throws(() => parseReferenceRecord(bad));
});

test('CLI reference validates the sample and reports invalid records', t => {
  const r = runCli(['reference', path.join(ROOT, 'docs', 'references', 'tp4056-datasheet.json')]);
  assert.equal(r.status, 0, r.stderr);
  assert.equal((JSON.parse(r.stdout) as { id: string }).id, 'tp4056-datasheet-2022');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wishboard-reference-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const bad = path.join(dir, 'bad.json');
  fs.writeFileSync(bad, JSON.stringify({ ...base, nets: { GND: ['U1.1', 'U9.1'] } }));
  const b = runCli(['reference', bad]);
  assert.equal(b.status, 1);
  assert.match(b.stderr, /unknown|missing|net/);
});
