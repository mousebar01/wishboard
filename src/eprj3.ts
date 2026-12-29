// WishBoard's own .eprj3 skeleton writer and official lceda-pro CLI driver.
// It uses only the official competition CLI API, not a third-party helper project.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, execFileSync } from 'node:child_process';
import crypto from 'node:crypto';

export function findCli() {
  const env = process.env.LCEDA_PRO_CLI;
  if (env) return env;
  const pathDirs = (process.env.PATH || '').split(path.delimiter).filter(Boolean);
  for (const dir of pathDirs) {
    const p = path.join(dir, 'lceda-pro');
    try { fs.accessSync(p, fs.constants.X_OK); return p; } catch (e) { /* keep looking */ }
  }
  throw new Error('lceda-pro CLI not found (expected lceda-pro on PATH; set LCEDA_PRO_CLI)');
}

type CliOptions = { timeout?: number };
type SessionId = string | number;

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function parseEnvelope(stdout: string, stderr: string, status: number, args: string[]) {
  const text = (stdout || '').trim();
  const lines = text.split(/\r?\n/).filter(Boolean);
  for (let i = lines.length - 1; i >= 0; i--) {
    try {
      const obj: unknown = JSON.parse(lines[i]);
      if (isRecord(obj) && 'ok' in obj) return obj;
    } catch (e) { /* try previous line */ }
  }
  throw new Error(`lceda-pro ${args.join(' ')} returned no JSON envelope (exit ${status}): ${(stderr || text).slice(0, 600)}`);
}

export function runCli(args: string[], opts: CliOptions = {}): unknown {
  const bin = findCli();
  let stdout = '', stderr = '', status = 0;
  try {
    stdout = execFileSync(bin, args, {
      encoding: 'utf8', timeout: opts.timeout || 120000, maxBuffer: 128 * 1024 * 1024,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
  } catch (e) {
    if (!isRecord(e)) throw e;
    status = typeof e.status === 'number' ? e.status : -1;
    stdout = (e.stdout || '').toString();
    stderr = (e.stderr || '').toString();
    if (!stdout.trim()) throw new Error(`lceda-pro ${args[0] || ''} failed (exit ${status}): ${stderr.slice(0, 800)}`);
  }
  const env = parseEnvelope(stdout, stderr, status, args);
  if (status !== 0 || env.ok !== true) {
    const error = env.error;
    const msg = error && ((isRecord(error) && error.message) || JSON.stringify(error));
    const err = new Error(`lceda-pro ${args[0] || ''}: ${msg}`);
    throw Object.assign(err, { code: isRecord(error) ? error.code : undefined });
  }
  return env.value;
}

export function ensureServer() {
  const bin = findCli();
  const doctor = () => {
    try {
      const result = runCli(['doctor'], { timeout: 20000 });
      return isRecord(result) && !!result.connected;
    } catch { return false; }
  };
  if (doctor()) return true;
  const child = spawn(bin, ['--owner'], { stdio: 'ignore', detached: true });
  child.unref();
  const start = Date.now();
  while (Date.now() - start < 90000) {
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 1000);
    if (doctor()) return true;
  }
  throw new Error('lceda-pro CLI server did not become ready (lceda-pro doctor disconnected)');
}

export function projectIndex(projectDir: string) {
  const abs = path.resolve(projectDir);
  try {
    if (fs.statSync(abs).isDirectory()) {
      const hit = fs.readdirSync(abs).find(f => /\.(eprj3|eprj2|eprj|elib)$/i.test(f));
      if (hit) return path.join(abs, hit);
    }
  } catch (e) { /* fall through */ }
  return abs;
}

function openSession(args: string[], opts: CliOptions, failure: string) {
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const res = runCli(['open', ...args, '--headless', 'true'], { timeout: opts.timeout || 120000 });
      if (!isRecord(res)) continue;
      const { sessionId, mode } = res;
      if (!sessionId || (typeof sessionId !== 'string' && typeof sessionId !== 'number')) continue;
      // Wait for the project to load before the first invoke.
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 1000);
      return { sessionId, mode: typeof mode === 'string' ? mode : undefined };
    } catch (e) {
      if (attempt === 2) throw e;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 1500);
    }
  }
  throw new Error(failure);
}

export function openProject(projectDir: string, opts: CliOptions = {}) {
  ensureServer();
  const index = projectIndex(projectDir);
  const { sessionId, mode } = openSession(['--path', index], opts, `could not open project ${index}`);
  return { sessionId, index, mode };
}

export function openBlank(opts: CliOptions = {}) {
  ensureServer();
  return openSession([], opts, 'could not open a blank editor session');
}

export function closeSession(sessionId: SessionId | null | undefined) {
  if (!sessionId) return;
  runCli(['session', 'close', '--session', String(sessionId), '--destroy', 'true'], { timeout: 30000 });
}

export function invoke(sessionId: SessionId, code: string, args?: unknown, opts: CliOptions = {}): unknown {
  const file = path.join(os.tmpdir(), `wishboard-invoke-${process.pid}-${Date.now()}-${crypto.randomBytes(3).toString('hex')}.js`);
  fs.writeFileSync(file, `'use strict';\n${code}\n`, 'utf8');
  const timeout = opts.timeout || 300000;
  const cliArgs = ['invoke', '--session', String(sessionId), '--code-file', file, '--timeout', String(timeout)];
  if (args !== undefined) cliArgs.push('--args', JSON.stringify(args));
  try {
    return runCli(cliArgs, { timeout: timeout + 30000 });
  } finally {
    try { fs.unlinkSync(file); } catch (e) { /* ignore */ }
  }
}

export function validateFile(file: string): unknown {
  return runCli(['format', 'validate', '--file', file], { timeout: 60000 });
}

const hex = (n = 16) => crypto.randomBytes(Math.ceil(n / 2)).toString('hex').slice(0, n);

/** Write our own minimal, format-valid .eprj3 folder skeleton. */
export function createSkeleton(projectDir: string, name: string) {
  const dir = path.resolve(projectDir);
  if (!name || /[/\\]/.test(name)) throw new Error('invalid project name');
  fs.mkdirSync(path.dirname(dir), { recursive: true });
  fs.mkdirSync(dir);
  fs.mkdirSync(path.join(dir, 'sch', 'Schematic1'), { recursive: true });
  fs.mkdirSync(path.join(dir, 'pcb'), { recursive: true });
  const now = Date.now();
  const stamp = new Date(now).toISOString().replace('T', ' ').slice(0, 19);
  const board = hex(), sch = hex(), sheet = hex(), pcb = hex(), owner = hex(32);
  const index = {
    name,
    owner_uuid: owner,
    creator_uuid: owner,
    created_at: stamp,
    updated_at: stamp,
    modifier_uuid: owner,
    content: '',
    archive: false,
    cbb_project: 0,
    thumb: '',
    ticket: 1,
    g_ticket: 1,
    boards: [],
    block_symbol_attrs_groups: {},
    default_sheet: '',
    branch_uuid: '',
    pcb_count: 1,
    format: 'folder',
    profile: {
      boards: { [board]: { uuid: board, title: 'Board1', zIndex: 1 } },
      schematics: { [sch]: { uuid: sch, name: 'Schematic1', board, source: '', version: String(now), updateTime: now } },
      sheets: { [sheet]: { uuid: sheet, title: 'P1', schematic_uuid: sch, zIndex: 1, source: '', version: String(now), updateTime: now } },
      pcbs: { [pcb]: { uuid: pcb, title: 'PCB1', board, parent_uuid: '', source: '', version: String(now), updateTime: now } },
      panels: {},
      blockSymbols: {},
      owner: { uuid: owner },
      simSchematics: {},
      simulations: {},
    },
    config: { defaultSheet: '', settings: {} },
  };
  const indexPath = path.join(dir, `${name}.eprj3`);
  fs.writeFileSync(indexPath, JSON.stringify(index, null, 2), 'utf8');
  fs.writeFileSync(path.join(dir, 'sch', 'Schematic1', 'Schematic1.ecfg'),
    `{"type":"DOCHEAD"}||{"docType":"SCH","client":"${hex()}","uuid":"${sch}","updateTime":${now},"version":"${now}","editVersion":"2.3.0","user":{}}|\n` +
    `{"type":"META","ticket":1,"id":"META"}||{"title":"Schematic1","source":"","board":"${board}","zIndex":null}|\n`, 'utf8');
  fs.writeFileSync(path.join(dir, 'sch', 'Schematic1', 'Schematic1.evar'), '', 'utf8');
  fs.writeFileSync(path.join(dir, 'sch', 'Schematic1', 'P1.esch2'),
    `{"type":"DOCHEAD"}||{"docType":"SCH_PAGE","client":"${hex()}","uuid":"${sheet}","updateTime":${now},"version":"${now}","editVersion":"2.3.0","user":{}}|\n` +
    `{"type":"CANVAS","ticket":1,"id":"CANVAS"}||{"originX":0,"originY":0,"yAxisDirection":"up"}|\n` +
    `{"type":"META","ticket":1,"id":"META"}||{"title":"P1","schematic":"${sch}","source":"","zIndex":1}|\n`, 'utf8');
  fs.writeFileSync(path.join(dir, 'pcb', 'PCB1.epcb2'),
    `{"type":"DOCHEAD"}||{"docType":"PCB","client":"${hex()}","uuid":"${pcb}","updateTime":${now},"version":"${now}","editVersion":"2.3.0","user":{}}|\n` +
    `{"type":"CANVAS","ticket":1,"id":"CANVAS"}||{"originX":0,"originY":0,"unit":"mil","gridXSize":5,"gridYSize":5,"snapXSize":5,"snapYSize":5,"altSnapXSize":1,"altSnapYSize":1,"gridType":"GRID","multiGridType":"NONE","multiGridRatio":5,"highlightValue":0.5,"layerBrightness":"NORMAL"}|\n` +
    `{"type":"META","ticket":1,"id":"META"}||{"title":"PCB1","parent":"","source":"","board":"${board}","zIndex":null}|\n`, 'utf8');
  return {
    dir, indexPath, name, board, sch, sheet, pcb,
    files: {
      ecfg: path.join(dir, 'sch', 'Schematic1', 'Schematic1.ecfg'),
      page: path.join(dir, 'sch', 'Schematic1', 'P1.esch2'),
      evar: path.join(dir, 'sch', 'Schematic1', 'Schematic1.evar'),
      pcb: path.join(dir, 'pcb', 'PCB1.epcb2'),
    },
  };
}
