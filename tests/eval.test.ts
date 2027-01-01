import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { ROOT, readJson } from '../dist/util.js';
import { cases, inspectTurn, loadingCounts, miniCases, model, parseOptions, provider, skill, trigger } from './evals/evidence.js';
import { order, pairReport } from './evals/pairs.js';
import type { Observation } from './evals/pairs.js';
import { summarizeReview } from './evals/review.js';

test('snapshot reviews keep hard failures separate from preferences and require evidence', () => {
  const suite = cases([{ id: 'R1', mode: 'auto', turns: ['hello'], check: 'guide' }]);
  const turn = { input: 'hello', discovered: true, expanded: false, readSkill: true };
  const a: Observation = { variant: 'candidate', caseId: 'R1', run: 1, loading: 'pass', turns: [turn] };
  const b: Observation = { ...a, variant: 'baseline', loading: 'fail', turns: [{ ...turn, readSkill: false }] };
  const report = pairReport(suite, 1, [b, a], 'baseline');
  const [candidate, baseline] = report.rows[0].sides;
  assert.equal(baseline.loading, 'fail');
  assert.equal(baseline.variant, 'baseline');
  candidate.correctness = { status: 'fail', evidence: 'invented battery' };
  candidate.interaction = { status: 'pass', evidence: 'concise' };
  baseline.engineering = { status: 'na', evidence: 'text only' };
  const summary = summarizeReview(report);
  assert.equal(summary.sides[0].correctness.fail, 1);
  assert.equal(summary.sides[0].interaction.pass, 1);
  assert.equal(summary.sides[1].engineering.na, 1);
  assert.equal(summary.sides[1].correctness.pending, 1);
  assert.throws(() => summarizeReview({ ...report, schemaVersion: 1 }));
  candidate.correctness.evidence = ' ';
  assert.throws(() => summarizeReview(report), /missing evidence/);
  assert.equal(pairReport(suite, 1, [a, { ...b, failure: 'timeout' }], 'baseline').complete, 0);
  const manual = { ...a, loading: 'manual' as const, turns: [{ ...turn, expanded: true }] };
  const result = pairReport([{ ...suite[0], mode: 'manual' }], 1, [manual, { ...manual, variant: 'baseline' }], 'baseline');
  assert.equal(result.rows[0].trigger, 'manual');
});

const file = `/work/${skill}`;
const system = { type: 'message_end', message: { role: 'system', sections: [`<location>${file}</location>`] } };
const answer = { type: 'message_end', message: { role: 'assistant', provider, model, stopReason: 'stop', content: [{ type: 'text', text: '草案' }] } };
const end = { type: 'agent_end', willRetry: false };
const log = (...events: unknown[]) => events.map(e => JSON.stringify(e)).join('\n');
function read(id: string, file: string, error: boolean) {
  return [
    { type: 'tool_execution_start', toolName: 'read', toolCallId: id, args: { path: file } },
    { type: 'tool_execution_end', toolCallId: id, isError: error },
  ];
}

test('evaluation fixtures reject empty, duplicate and unsafe cases', () => {
  const rows = cases(readJson(path.join(ROOT, 'tests/evals/cases.json')));
  assert.equal(rows.filter(c => c.default).length, 19);
  assert.deepEqual(rows.filter(c => !c.default).map(c => c.id).sort(), ['B1b', 'C1b']);
  for (const bad of [[], [null], [rows[0], rows[0]], [{ ...rows[0], turns: [] }], [{ ...rows[0], turns: ['/skill:wishboard'] }]]) {
    assert.throws(() => cases(bad));
  }
});

test('run options reject unsafe repeats and invalid baselines', () => {
  assert.deepEqual(parseOptions(['skill', 'D1', 'D2']), { group: 'skill', runs: 1, ids: ['D1', 'D2'] });
  assert.deepEqual(parseOptions(['skill', '--runs', '3', '--baseline', 'old/SKILL.md', 'D1']),
    { group: 'skill', runs: 3, baseline: 'old/SKILL.md', ids: ['D1'] });
  for (const args of [['skill', '--runs', '0'], ['skill', '--runs', '11'], ['skill', '--runs', 'x'], ['skill', '--baseline'],
    ['skill', '--baseline', 'a', 'D1', 'D1'], ['control', '--baseline', 'a'], ['skill', '--unknown']]) {
    assert.throws(() => parseOptions(args));
  }
});

test('external datasets require a single explicit JSON source', () => {
  const args = ['paired', '--dataset', 'example.json'];
  assert.equal(parseOptions(args).dataset, 'example.json');
  for (const extra of [['--dataset', 'second.json'], ['--suite', 'realistic']]) {
    assert.throws(() => parseOptions([...args, ...extra]));
  }
  assert.throws(() => parseOptions(['paired', '--dataset']));
  assert.throws(() => parseOptions(['paired', '--suite', 'realistic', '--dataset', 'a.json']));
});

test('Mini variants share the prefix but never expose grading fields as turns', () => {
  const v = { id: 'X1', append: 'first', facet: 'secret', need: 3, load: true, check: ['private'] };
  const f = { family: 'example', turns: ['start'], post: 1, variants: [v, { ...v, id: 'X2', append: 'second', load: false }] };
  const rows = miniCases([f]);
  assert.deepEqual(rows.map(x => x.turns), [['start', 'first'], ['start', 'second']]);
  assert.deepEqual(rows.map(x => x.mode), ['auto', 'skip']);
  assert.equal(pairReport(rows, 1, []).rows[0].scenario?.need, 3);
  for (const patch of [{ need: 0 }, { need: 1.5 }, { need: 5 }, { load: 'true' }, { check: [] }, { append: '/skill:other' }]) {
    assert.throws(() => miniCases([{ ...f, variants: [{ ...v, ...patch }] }]));
  }
  assert.throws(() => miniCases([f, f]));
  assert.throws(() => miniCases([{ ...f, variants: [v, v] }]));
});

test('realistic suite is opt-in, source-labelled and independent of the diagnostic set', () => {
  assert.deepEqual(parseOptions(['paired', '--suite', 'realistic', 'R4']), { group: 'paired', suite: 'realistic', runs: 1, ids: ['R4'] });
  assert.throws(() => parseOptions(['paired', '--baseline', 'old']));
  assert.throws(() => parseOptions(['paired', '--suite', '../private']));
  const raw = readJson(path.join(ROOT, 'tests/evals/realistic.json'));
  const rows = cases(raw, 'realistic');
  assert.deepEqual(rows.map(c => c.id), ['R4', 'R5']);
  assert.ok(Array.isArray(raw) && raw.every(c => c.source === 'public-rewrite'));
  assert.throws(() => cases([{ ...rows[0], tags: ['x'], source: 'public-rewrite' }], 'realistic'));
});

test('paired comparison excludes missing, mismatched or contaminated observations', () => {
  const suite = cases([{ id: 'R1', mode: 'skip', turns: ['hello'], check: 'skip' }]);
  const turn = { input: 'hello', discovered: false, expanded: false, readSkill: false };
  const control: Observation = { variant: 'control', caseId: 'R1', run: 1, loading: 'control', turns: [turn] };
  const candidate: Observation = { ...control, variant: 'candidate', loading: 'fail', turns: [{ ...turn, discovered: true, readSkill: true }] };
  const pair = [control, candidate];
  assert.deepEqual(order(pair, 1), [candidate, control]);
  assert.deepEqual(order(pair, 0), [control, candidate]);
  const report = pairReport(suite, 2, pair);
  assert.equal(report.complete, 1);
  assert.equal(report.falsePositives, 1);
  assert.equal(report.rows[1].complete, false);
  const summary = summarizeReview(report);
  assert.equal(summary.incomplete, 1);
  assert.equal(summary.sides[0].correctness.pending, 1);
  assert.equal(summary.sides[1].variant, 'control');
  for (const patch of [{ discovered: true }, { input: 'different' }, { readSkill: true }, { failure: 'timeout' }]) {
    assert.equal(pairReport(suite, 1, [candidate, { ...control, turns: [{ ...turn, ...patch }] }]).complete, 0);
  }
});

test('run summaries count observed loading without turning unknowns into passes', () => {
  assert.deepEqual(loadingCounts([{ loading: 'pass' }, { loading: 'pass' }, { loading: 'fail' }]),
    { pass: 2, fail: 1, unknown: 0, manual: 0, control: 0 });
});

test('Pi discovery is separate from loading; failed reference reads survive recovery', () => {
  const turn = inspectTurn(log(system, ...read('a', file, false), ...read('b', 'wrong', true), ...read('c', 'docs/blocks.md', false), answer, end));
  assert.equal(trigger('auto', turn), 'pass');
  assert.deepEqual(turn.tools.map(t => t.error), [false, true, false]);
  assert.equal(trigger('skip', turn), 'fail');
  assert.equal(trigger('skip', inspectTurn(log(system, answer, end))), 'pass');
  assert.equal(trigger('control', inspectTurn(log({ type: 'message_end', message: { role: 'system', content: 'plain' } }, answer, end))), 'control');
});

test('manual expansion is not an automatic trigger', () => {
  const user = { type: 'message_end', message: { role: 'user', content: `${file} WishBoard 需求助手` } };
  const result = inspectTurn(log(system, user, answer, end));
  assert.equal(trigger('manual', result), 'manual');
  assert.equal(trigger('auto', result), 'fail');
});

test('incomplete runs, timeouts and model changes cannot count as correct skips', () => {
  for (const result of [inspectTurn(''), inspectTurn('!'), inspectTurn(log(system, answer)), inspectTurn(log(answer, end)),
    inspectTurn(log(system, answer, end), 'ETIMEDOUT'), inspectTurn(log(system, read('a', file, false)[0], answer, end)),
    inspectTurn(log(system, { ...answer, message: { ...answer.message, model: 'other' } }, end))]) {
    assert.equal(trigger('skip', result), 'unknown');
  }
});
