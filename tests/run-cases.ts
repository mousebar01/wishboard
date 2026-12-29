#!/usr/bin/env node
// Runs the three runnable examples.
//   node dist-tests/run-cases.js --offline   compile each WishSpec (no client needed)
//   node dist-tests/run-cases.js --live      full build: write .eprj3, save, reopen, DRC, netlist
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { ROOT, readJson, writeJson, sha256 } from '../dist/util.js';

type RunResult =
  | { ok: true; out: string }
  | { ok: false; out: string; err: string; status: number | null };

type CaseEntry = {
  name: string;
  specSha256: string;
  status: 'failed' | 'passed';
  exitCode?: number | null;
  files?: Record<string, string>;
};

type Design = {
  parts: unknown[];
  sch: { wires: unknown[] };
  pcb: { tracks: unknown[]; vias: unknown[] };
  bom: { quantity: number }[];
};
type Route = { failures: unknown[] };
type Report = {
  status: string;
  verification?: { level?: string; liveVerified?: boolean };
  stages: { schematic: { placed: unknown[]; wires: unknown[] } };
  checks: {
    pcbDrc: { pass: boolean; count: number | null };
    schDrc: { pass: boolean; errors: number | null; warnings: number | null };
  };
  readback?: {
    components: { pass: boolean };
    tracks: { pass: boolean };
    vias: { pass: boolean };
    outline: { pass: boolean };
    netlist: { pass: boolean };
  };
};

const CASES = [
  { name: 'wish-usb-led', parts: 6, wires: 16 },
  { name: 'wish-usb-charger', parts: 10, wires: 30 },
  { name: 'wish-555-breath', parts: 19, wires: 54 },
];
const BIN = path.join(ROOT, 'dist', 'cli.js');
const args = process.argv.slice(2);
const live = args.includes('--live');
const onlyIdx = args.indexOf('--only');
const only = args[onlyIdx + 1];
const selected = CASES.filter(c => onlyIdx < 0 || c.name === only);
if (new Set(args).size !== args.length || !selected.length || (live && args.includes('--offline')) ||
    args.some((arg, i) => !['--only', '--offline', '--live'].includes(arg) && (onlyIdx < 0 || i !== onlyIdx + 1))) {
  console.error('Usage: run-cases.js [--offline | --live] [--only <case>]');
  process.exit(2);
}
const root = path.join(ROOT, 'artifacts');
fs.mkdirSync(root, { recursive: true });
const runDir = fs.mkdtempSync(path.join(root, live ? 'live-' : 'offline-'));
console.log(`Outputs: ${runDir}`);

function run(cliArgs: string[]): RunResult {
  try {
    return { ok: true, out: execFileSync(process.execPath, [BIN, ...cliArgs], { encoding: 'utf8', maxBuffer: 128 * 1024 * 1024 }) };
  } catch (error) {
    const e = error as { stdout?: string | Buffer; stderr?: string | Buffer; status?: number | null };
    return {
      ok: false,
      out: String(e.stdout ?? ''),
      err: String(e.stderr ?? ''),
      status: typeof e.status === 'number' ? e.status : null,
    };
  }
}

const manifest = {
  mode: live ? 'live' : 'offline', startedAt: new Date().toISOString(), node: process.version,
  command: ['node', 'dist-tests/run-cases.js', ...args],
  inputs: {} as Record<string, string>, cases: [] as CaseEntry[],
};
for (const dir of ['src', 'tests', 'dist', 'dist-tests']) {
  for (const name of fs.readdirSync(path.join(ROOT, dir)).sort()) {
    if (!/\.(mjs|ts|js|json)$/.test(name)) continue;
    const file = path.join(dir, name);
    manifest.inputs[file] = sha256(fs.readFileSync(path.join(ROOT, file)));
  }
}
for (const file of ['tsconfig.json', 'tsconfig.tests.json', 'package.json', 'package-lock.json']) {
  if (fs.existsSync(path.join(ROOT, file))) manifest.inputs[file] = sha256(fs.readFileSync(path.join(ROOT, file)));
}
let failed = 0;
console.log(`WishBoard cases (${live ? 'live' : 'offline'}):`);
for (const c of selected) {
  const spec = path.join(ROOT, 'examples', c.name, 'spec.json');
  const outDir = path.join(runDir, c.name);
  const entry: CaseEntry = { name: c.name, specSha256: sha256(fs.readFileSync(spec)), status: 'failed' };
  manifest.cases.push(entry);
  if (live) {
    const r = run(['build', spec, '--out', outDir]);
    if (!r.ok) {
      entry.exitCode = r.status;
      failed++;
      console.log(`FAIL ${c.name}: exit ${r.status}\n${(r.err || r.out).slice(0, 1200)}`);
      continue;
    }
    const report = readJson(path.join(outDir, 'build-report.json')) as Report;
    const readbackPass = report.readback?.components.pass && report.readback?.tracks.pass &&
      report.readback?.vias.pass && report.readback?.outline.pass && report.readback?.netlist.pass;
    const ok = report.stages.schematic.placed.length === c.parts && report.stages.schematic.wires.length === c.wires &&
      report.status === 'passed' && report.verification?.liveVerified === true &&
      report.checks.pcbDrc.pass === true && report.checks.schDrc.pass === true && readbackPass === true;
    entry.status = ok ? 'passed' : 'failed';
    if (!ok) failed++;
    console.log(`${ok ? 'PASS' : 'FAIL'} ${c.name}: verification=${report.verification?.level} parts=${report.stages.schematic.placed.length} ` +
      `pcbDrc=${report.checks.pcbDrc.count} schDrc=${report.checks.schDrc.errors} warn=${report.checks.schDrc.warnings} ` +
      `readback=${readbackPass}`);
  } else {
    const r = run(['compile', spec, '--out', outDir]);
    if (!r.ok) {
      entry.exitCode = r.status;
      failed++;
      console.log(`FAIL ${c.name}: exit ${r.status}\n${(r.err || r.out).slice(0, 1200)}`);
      continue;
    }
    const design = readJson(path.join(outDir, 'design.json')) as Design;
    const route = readJson(path.join(outDir, 'route-report.json')) as Route;
    const ok = design.parts.length === c.parts && design.sch.wires.length === c.wires &&
      route.failures.length === 0 && design.bom.reduce((n, row) => n + row.quantity, 0) === c.parts;
    entry.status = ok ? 'passed' : 'failed';
    if (!ok) failed++;
    console.log(`${ok ? 'PASS' : 'FAIL'} ${c.name}: parts=${design.parts.length} wires=${design.sch.wires.length} ` +
      `tracks=${design.pcb.tracks.length} vias=${design.pcb.vias.length} routeFailures=${route.failures.length}`);
  }
}
for (const entry of manifest.cases) {
  entry.files = {};
  for (const name of ['design.json', 'route-report.json', 'bom.csv', 'reload.json', 'netlist.enet', 'build-report.json']) {
    const file = path.join(runDir, entry.name, name);
    if (fs.existsSync(file)) entry.files[name] = sha256(fs.readFileSync(file));
  }
}
writeJson(path.join(runDir, 'manifest.json'), manifest);
console.log(failed ? `${failed} case(s) failed` : 'all cases passed');
process.exitCode = failed ? 1 : 0;
