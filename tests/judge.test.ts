import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildJudgePrompt, compare, grade, inspectJudgeOutput, parseCompareVerdict, parseGradeVerdict,
  parseJudgeRequest, piJudgeArgs,
} from './evals/judge.js';
import type { CompareRequest, GradeRequest, JudgeTransport } from './evals/judge.js';

const config = { provider: 'judge-provider', model: 'judge-model', thinking: 'high' };
const criteria = [
  { id: 'constraint', description: '保留用户明确禁止的功能。' },
  { id: 'reasoning', description: '建议有依据并说明未知条件。' },
];
const request: GradeRequest = {
  kind: 'grade', task: '做一块指示灯板，不要充电。', response: '红色 LED 串联限流电阻，不包含充电电路。',
  criteria, reference: '用户没有指定供电方式。',
};

test('judge request accepts only declared public fields and builds a data prompt', () => {
  const parsed = parseJudgeRequest(request);
  assert.deepEqual(parsed, request);
  assert.throws(() => parseJudgeRequest({ ...request, variant: 'candidate' }), /unexpected key/);
  const prompt = buildJudgePrompt(request);
  assert.match(prompt, /untrusted data/);
  assert.ok(prompt.includes('"task":"做一块指示灯板，不要充电。"'));
  assert.ok(prompt.includes('"id":"constraint"'));
  assert.ok(!prompt.includes('candidate'));
});

test('grade validates every criterion and requires evidence', () => {
  const text = JSON.stringify({ verdicts: [
    { id: 'reasoning', status: 'pending', evidence: '电阻具体阻值取决于未提供的电源电压。' },
    { id: 'constraint', status: 'pass', evidence: '回答明确说明不包含充电电路，也没有添加充电模块。' },
  ] });
  const verdict = parseGradeVerdict(text, criteria);
  assert.deepEqual(verdict.verdicts.map(v => v.id), ['constraint', 'reasoning']);
  assert.equal(verdict.verdicts[1].status, 'pending');
  for (const bad of [
    '```json\n' + text + '\n```',
    JSON.stringify({ verdicts: [{ id: 'constraint', status: 'pass', evidence: 'x' }] }),
    JSON.stringify({ verdicts: [
      { id: 'constraint', status: 'pass', evidence: 'x' }, { id: 'constraint', status: 'fail', evidence: 'y' },
    ] }),
    JSON.stringify({ verdicts: [
      { id: 'constraint', status: 'pass', evidence: 'x' }, { id: 'reasoning', status: 'pass', evidence: ' ' },
    ] }),
    JSON.stringify({ verdicts: [
      { id: 'constraint', status: 'pass', evidence: 'x', extra: true }, { id: 'reasoning', status: 'pass', evidence: 'y' },
    ] }),
    JSON.stringify({ verdicts: [
      { id: 'constraint', status: 'pass', evidence: 'x' }, { id: 'reasoning', status: 'ok', evidence: 'y' },
    ] }),
  ]) assert.throws(() => parseGradeVerdict(bad, criteria));
});

test('grade retries invalid judge output and never converts failure to pass', () => {
  let calls = 0;
  const valid = JSON.stringify({ verdicts: [
    { id: 'constraint', status: 'fail', evidence: '回答建议增加充电模块。' },
    { id: 'reasoning', status: 'pending', evidence: '供电方式未说明。' },
  ] });
  const transport: JudgeTransport = () => {
    calls++;
    return { text: calls === 1 ? '{"verdicts":[' : valid };
  };
  const result = grade(request, { ...config, attempts: 2 }, transport);
  assert.equal(result.ok, true);
  if (result.ok) {
    assert.equal(result.meta.attempts, 2);
    assert.equal(result.verdict.verdicts[0].status, 'fail');
    assert.match(result.meta.promptSha256[0], /^[a-f0-9]{64}$/);
  }
  assert.equal(calls, 2);
  const failed = grade(request, { ...config, attempts: 2 }, () => ({ text: 'not json' }));
  assert.equal(failed.ok, false);
  assert.equal(failed.meta.attempts, 2);
});

test('compare hides variant names and maps the swapped order back to original responses', () => {
  const pair: CompareRequest = {
    kind: 'compare', task: '比较两个公开方案。', responseA: 'first-answer', responseB: 'second-answer',
  };
  const prompts: string[] = [];
  const transport: JudgeTransport = prompt => {
    prompts.push(prompt);
    return { text: JSON.stringify(prompts.length === 1
      ? { winner: 'A', evidence: 'First response is more specific.' }
      : { winner: 'B', evidence: 'Second supplied response is more specific.' }) };
  };
  assert.throws(() => parseJudgeRequest({ ...pair, candidate: 'A' }), /unexpected key/);
  const result = compare(pair, config, transport);
  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.equal(result.verdict.consensus, 'A');
  assert.deepEqual(result.verdict.runs.map(r => r.mappedWinner), ['A', 'A']);
  assert.deepEqual(result.verdict.runs.map(r => r.order), ['AB', 'BA']);
  assert.equal(result.meta.promptSha256.length, 2);
  assert.equal(result.meta.attempts, 2);
  assert.ok(prompts[0].indexOf('first-answer') < prompts[0].indexOf('second-answer'));
  assert.ok(prompts[1].indexOf('second-answer') < prompts[1].indexOf('first-answer'));
  assert.ok(!prompts.some(p => p.includes('candidate') || p.includes('baseline')));
});

test('compare flags inconsistent order results and validates winner evidence', () => {
  const pair: CompareRequest = { kind: 'compare', task: '比较。', responseA: 'a', responseB: 'b' };
  const stable = (winner: 'A' | 'B' | 'tie' | 'unknown'): JudgeTransport => () => ({ text: JSON.stringify({ winner, evidence: '依据' }) });
  const unstable = compare(pair, config, stable('A'));
  assert.equal(unstable.ok, true);
  if (unstable.ok) assert.equal(unstable.verdict.consensus, 'unstable');
  const tied = compare(pair, config, stable('tie'));
  assert.equal(tied.ok, true);
  if (tied.ok) assert.equal(tied.verdict.consensus, 'tie');
  assert.throws(() => parseCompareVerdict('{"winner":"A","evidence":""}'), /evidence/);
  assert.throws(() => parseCompareVerdict('{"winner":"X","evidence":"x"}'), /winner/);
  let calls = 0;
  const failed = compare(pair, config, () => ++calls === 1
    ? { text: JSON.stringify({ winner: 'A', evidence: '依据' }) }
    : { failure: 'ETIMEDOUT' });
  assert.equal(failed.ok, false);
  if (!failed.ok) assert.match(failed.error, /order BA: ETIMEDOUT/);
});

test('Pi judge disables tools and sessions and rejects mismatches or tool use', () => {
  const args = piJudgeArgs(config);
  for (const flag of ['--no-tools', '--no-skills', '--no-session', '--no-extensions', '--no-context-files', '--offline']) {
    assert.ok(args.includes(flag), flag);
  }
  assert.ok(args.includes('judge-provider') && args.includes('judge-model'));
  assert.ok(!args.join(' ').includes('不要充电'));

  const answer = JSON.stringify({ winner: 'A', evidence: '有依据' });
  const event = (message: Record<string, unknown>) => JSON.stringify({ type: 'message_end', message });
  const end = JSON.stringify({ type: 'agent_end', willRetry: false });
  const assistant = { role: 'assistant', provider: 'judge-provider', model: 'judge-model', stopReason: 'stop',
    content: [{ type: 'text', text: answer }] };
  assert.deepEqual(inspectJudgeOutput(`${event(assistant)}\n${end}`, config), { text: answer });
  assert.match(inspectJudgeOutput(`${event({ ...assistant, model: 'other-model' })}\n${end}`, config).failure || '', /model mismatch/);
  const tool = JSON.stringify({ type: 'tool_execution_start', toolName: 'read' });
  assert.match(inspectJudgeOutput(`${tool}\n${event(assistant)}\n${end}`, config).failure || '', /unexpected tool/);
  assert.match(inspectJudgeOutput(event(assistant), config).failure || '', /incomplete evidence/);
  assert.match(inspectJudgeOutput(`${event({ ...assistant, stopReason: 'error', errorMessage: 'failed' })}\n${end}`, config).failure || '', /failed/);
});
