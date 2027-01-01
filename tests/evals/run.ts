import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { execFileSync, spawnSync } from 'node:child_process';
import { ROOT, isRecord, readJson, writeJson, sha256 } from '../../dist/util.js';
import { cases, inspectTurn, loadingCounts, miniCases, model, parseOptions, provider, skill, trigger } from './evidence.js';
import { order, pairReport } from './pairs.js';
import type { Case, Loading, Mode, Variant } from './evidence.js';

const options = parseOptions(process.argv.slice(2));
const source = options.dataset ? path.resolve(options.dataset) : path.join(ROOT, `tests/evals/${options.suite ?? 'cases'}.json`);
const bytes = fs.readFileSync(source);
const data: unknown = JSON.parse(bytes.toString('utf8'));
const suite = options.dataset ? miniCases(data) : cases(data, options.suite);
const selected = suite.filter(c => (options.ids.length ? options.ids.includes(c.id) : c.default) && !(options.group !== 'skill' && c.mode === 'manual'));
if (!selected.length || (options.ids.length && selected.length !== options.ids.length)) {
  throw Error('unknown case ID or no selectable cases');
}

const auth = readJson(path.join(os.homedir(), '.pi/agent/auth.json'));
const entry = isRecord(auth) ? auth[provider] : null;
if (!isRecord(entry) || entry.type !== 'api_key' || typeof entry.key !== 'string' || !entry.key) throw Error('Pi opencode-go API key required');
const key = entry.key;
const pi = fs.realpathSync(execFileSync('which', ['pi'], { encoding: 'utf8' }).trim());
if (!pi.endsWith('/dist/bundle/cli.js')) throw Error('Expected Pi Node installation');
const pkg = path.resolve(path.dirname(pi), '../..');
const resolver = fs.realpathSync('/etc/resolv.conf');
const root = options.dataset ? path.join(path.dirname(source), 'evaluations') : path.join(ROOT, 'artifacts');
fs.mkdirSync(root, { recursive: true });
const dir = fs.mkdtempSync(path.join(root, 'eval-'));
console.log(dir);

const docs = fs.readFileSync(path.join(ROOT, 'docs/blocks.md'));
const candidateContract = fs.readFileSync(path.join(ROOT, 'docs/candidate-contract.md'));
const candidateSkill = fs.readFileSync(path.join(ROOT, skill));
function readBaseline(input: string) {
  let file = path.resolve(ROOT, input);
  if (fs.statSync(file).isDirectory()) file = path.join(file, 'SKILL.md');
  if (!fs.statSync(file).isFile()) throw Error('baseline must be a SKILL.md file or directory');
  const data = fs.readFileSync(file);
  if (!data.toString('utf8').includes('name: wishboard')) throw Error('baseline is not the wishboard skill');
  return { file, sha256: sha256(data), data };
}
const baseline = options.group === 'skill' && options.baseline ? readBaseline(options.baseline) : null;
const inputsRoot = path.join(dir, 'inputs');

type VariantSpec = { name: Variant; work: string; inputs: Record<string, string>; skillSha256: string | null };
function prepareVariant(name: Variant, skillData: Buffer | null): VariantSpec {
  const work = path.join(inputsRoot, name);
  const inputs: Record<string, string> = {};
  const files: [string, Buffer][] = [['docs/blocks.md', docs], ['docs/candidate-contract.md', candidateContract]];
  if (skillData) files.push([skill, skillData]);
  for (const [file, data] of files) {
    const target = path.join(work, file);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, data);
    inputs[file] = sha256(data);
  }
  return { name, work, inputs, skillSha256: skillData ? sha256(skillData) : null };
}

const variants: VariantSpec[] = [];
if (options.group === 'control') {
  variants.push(prepareVariant('control', null));
} else {
  if (options.group === 'paired') variants.push(prepareVariant('control', null));
  if (baseline) variants.push(prepareVariant('baseline', baseline.data));
  variants.push(prepareVariant('candidate', candidateSkill));
}

function sandbox(work: string) {
  return ['--die-with-parent', '--unshare-pid', '--ro-bind', '/usr', '/usr', '--symlink', 'usr/lib', '/lib',
    '--symlink', 'usr/lib', '/lib64', '--symlink', 'usr/bin', '/bin', '--dev', '/dev', '--tmpfs', '/tmp',
    ...['/etc/ssl', '/etc/ca-certificates', '/etc/hosts', '/etc/nsswitch.conf', resolver].flatMap(f => ['--ro-bind', f, f]),
    ...(resolver === '/etc/resolv.conf' ? [] : ['--symlink', resolver, '/etc/resolv.conf']),
    '--ro-bind', process.execPath, '/opt/node', '--ro-bind', pkg, '/opt/pi', '--ro-bind', work, '/work', '--chdir', '/work'];
}
const cli = ['/opt/node', '/opt/pi/dist/bundle/cli.js'];
const env = { HOME: '/tmp/home', PATH: '/usr/bin', LANG: 'C.UTF-8' };
const thinking = 'low';
const version = execFileSync('bwrap', [...sandbox(variants[0].work), ...cli, '--version'], { env, encoding: 'utf8' }).trim();

const manifest = {
  schemaVersion: 2, dataset: options.dataset ? path.basename(path.dirname(source)) : options.suite ?? 'cases', started: new Date().toISOString(), group: options.group, provider, model, thinking, version,
  runs: options.runs, suite: sha256(bytes), selected: selected.map(c => c.id), tools: ['read'],
  candidateSkillSha256: options.group !== 'control' ? sha256(candidateSkill) : null,
  baseline: baseline ? { source: path.relative(ROOT, baseline.file), sha256: baseline.sha256 } : null,
  inputs: Object.fromEntries(variants.map(v => [v.name, v.inputs])),
};
writeJson(path.join(dir, 'manifest.json'), manifest);

type TurnResult = ReturnType<typeof inspectTurn> & { input: string };
type CaseRun = {
  variant: Variant; skillSha256: string | null; caseId: string; run: number; mode: Mode;
  turns: TurnResult[]; loading: Loading; failure?: string; readErrors: number; review: 'pending';
};

function runCase(spec: VariantSpec, c: Case, runNo: number): CaseRun {
  const mode: Mode = spec.name === 'control' ? 'control' : c.mode;
  const session = fs.mkdtempSync(path.join(dir, '.session-'));
  const turns: TurnResult[] = [];
  try {
    for (const [i, input] of c.turns.entries()) {
      const prompt = mode === 'manual' && !i ? `/skill:wishboard ${input}` : input;
      const args = [...sandbox(spec.work), '--bind', session, '/session', ...cli, '--offline', '--approve', '--no-extensions', '--no-mcp',
        '--no-context-files', '--no-prompt-templates', '--tools', 'read', '--mode', 'json', '--provider', provider,
        '--model', model, '--thinking', thinking, '--session', '/session/chat.jsonl', '-p', prompt];
      const r = spawnSync('bwrap', args, { env: { ...env, OPENCODE_API_KEY: key }, encoding: 'utf8', timeout: 90000, maxBuffer: 16 * 1024 * 1024 });
      let failure: string | undefined;
      if (r.error) failure = 'code' in r.error ? String(r.error.code) : 'spawn failed';
      else if (r.status !== 0) failure = `exit ${r.status}: ${r.stderr.replaceAll(key, '[redacted]').slice(0, 250)}`;
      const evidence = inspectTurn((r.stdout ?? '').replaceAll(key, '[redacted]'), failure);
      turns.push({ input, ...evidence });
      if (evidence.failure) break;
    }
  } finally {
    fs.rmSync(session, { force: true, recursive: true });
  }
  const first = turns[0]!;
  const loading = trigger(mode, first);
  const failure = turns.find(t => t.failure)?.failure;
  const readErrors = turns.flatMap(t => t.tools).filter(t => t.error === true).length;
  return { variant: spec.name, skillSha256: spec.skillSha256, caseId: c.id, run: runNo, mode, turns, loading, ...(failure ? { failure } : {}), readErrors, review: 'pending' };
}

type CaseSummary = {
  mode: Mode; check: string; runs: number; loading: Record<Loading, number>; requestFailures: number; readErrors: number;
  semantic: { reviewed: number; pending: number };
};
type VariantSummary = { skillSha256: string | null; cases: Record<string, CaseSummary> };

const summaries: Partial<Record<Variant, VariantSummary>> = {};
let aborted: string | undefined;
const results: CaseRun[] = [];
const paired = options.group === 'paired';
outer: for (const [index, c] of selected.entries()) {
  for (let runNo = 1; runNo <= options.runs; runNo++) {
    const sequence = paired ? order(variants, index + runNo - 1) : variants;
    for (const spec of sequence) {
      const result = runCase(spec, c, runNo);
      results.push(result);
      writeJson(path.join(dir, 'runs', spec.name, c.id, `run-${runNo}.json`), result);
      console.log(`${spec.name} ${c.id} ${runNo}/${options.runs}: loading=${result.loading} readErrors=${result.readErrors}${result.failure ? ` failure=${result.failure}` : ''}`);
      if ((result.failure && !/ECONNRESET|ETIMEDOUT/.test(result.failure)) || (!result.failure && paired && (result.loading === 'unknown' || result.turns[0].discovered !== (spec.name === 'candidate')))) {
        aborted = `${spec.name}/${c.id}/run-${runNo}: ${result.failure ?? 'invalid discovery evidence'}`;
        break outer;
      }
    }
  }
}
for (const spec of variants) {
  const caseSummaries: Record<string, CaseSummary> = {};
  for (const c of selected) {
    const caseRuns = results.filter(r => r.variant === spec.name && r.caseId === c.id);
    const mode: Mode = spec.name === 'control' ? 'control' : c.mode;
    caseSummaries[c.id] = {
      mode, check: c.check, runs: caseRuns.length, loading: loadingCounts(caseRuns),
      requestFailures: caseRuns.filter(r => r.failure).length,
      readErrors: caseRuns.reduce((n, r) => n + r.readErrors, 0),
      semantic: { reviewed: 0, pending: caseRuns.length },
    };
  }
  summaries[spec.name] = { skillSha256: spec.skillSha256, cases: caseSummaries };
}

const gateFailures: string[] = [];
if (paired || baseline) {
  const report = pairReport(selected, options.runs, results, baseline ? 'baseline' : 'control');
  writeJson(path.join(dir, 'review.json'), report);
  if (report.complete !== report.planned) gateFailures.push('incomplete pairs');
}
if (aborted) gateFailures.push(`aborted: ${aborted}`);
for (const spec of variants) {
  const summary = summaries[spec.name];
  if (!summary) { gateFailures.push(`${spec.name}: missing results`); continue; }
  for (const c of selected) {
    const row = summary.cases[c.id];
    if (!row) { gateFailures.push(`${spec.name}/${c.id}: missing results`); continue; }
    if (row.runs !== options.runs) gateFailures.push(`${spec.name}/${c.id}: missing repetitions`);
    if (row.requestFailures) gateFailures.push(`${spec.name}/${c.id}: request or evidence failure`);
    if (spec.name === 'baseline') continue;
    const expected: Loading = spec.name === 'control' ? 'control' : c.mode === 'manual' ? 'manual' : 'pass';
    if (row.loading[expected] !== row.runs) gateFailures.push(`${spec.name}/${c.id}: expected ${expected} in ${row.runs} run(s), got ${JSON.stringify(row.loading)}`);
    if (spec.name !== 'control' && row.readErrors) gateFailures.push(`${spec.name}/${c.id}: ${row.readErrors} read error(s)`);
  }
}
const summary = {
  schemaVersion: 2, started: manifest.started, finished: new Date().toISOString(), group: options.group,
  provider, model, thinking, version, runs: options.runs, suite: manifest.suite, selected: manifest.selected,
  candidateSkillSha256: manifest.candidateSkillSha256, baseline: manifest.baseline, variants: summaries,
  gate: { passed: gateFailures.length === 0, failures: gateFailures },
};
writeJson(path.join(dir, 'summary.json'), summary);
console.log(`summary=${path.join(dir, 'summary.json')} gate=${summary.gate.passed ? 'passed' : 'failed'}`);
if (gateFailures.length) {
  for (const failure of gateFailures) console.error(failure);
  process.exitCode = 1;
}
