import fs from 'node:fs';
import path from 'node:path';
import { expandSpec, compileDesign } from './compiler.js';
import { createSkeleton, openProject, closeSession, invoke, validateFile } from './eprj3.js';
import { PHASE1_PLACE_SCHEMATIC, PHASE2_PCB_WRITE, PHASE3_VERIFY_RELOAD } from './client-scripts.js';
import { ROOT, readJson, writeJson, sha256, isRecord } from './util.js';
import { parseGeometry, type Geometry } from './geometry.js';
import { compareReadback, flattenDrc, summarizeSchDrc, isNC } from './readback.js';
export { compareReadback, flattenDrc, summarizeSchDrc } from './readback.js';

export function loadGeometry() {
  return parseGeometry(readJson(path.join(ROOT, 'src', 'geometry-cache.json')));
}

interface SchematicResult {
  placed: unknown[];
  wires: { ok: boolean }[];
  errors: unknown[];
  nc: { failed: unknown[] };
  saved?: boolean;
}
interface PcbResult {
  imported: boolean;
  missing: string[];
  tracks: { created: number; errors: unknown[] };
  vias: { created: number; errors: unknown[] };
  outline?: boolean;
  pcbSaved: boolean;
}
interface ReloadResult {
  opened: boolean;
  docs?: unknown;
  components: unknown[];
  tracks: { count: number; lengthByNetLayer: Record<string, unknown> };
  vias: { count: number; byNet: Record<string, unknown> };
  outline: { count: number };
  checks: {
    pcbDrc?: unknown;
    schDrc?: unknown;
    pcbDrcError?: string;
    schDrcError?: string;
    netlistError?: string;
    netlistFile?: { name: string; size: number; text: string } | null;
  };
  errors: unknown[];
}

function isCount(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

function checkSchematic(value: unknown): asserts value is SchematicResult {
  if (!isRecord(value) || !Array.isArray(value.placed) || !Array.isArray(value.wires) ||
      !value.wires.every((wire: unknown) => isRecord(wire) && typeof wire.ok === 'boolean') ||
      !Array.isArray(value.errors) || !isRecord(value.nc) || !Array.isArray(value.nc.failed) ||
      (value.saved !== undefined && typeof value.saved !== 'boolean')) {
    throw new Error('invalid schematic write result');
  }
}

function checkPcb(value: unknown): asserts value is PcbResult {
  const counts = (v: unknown) => isRecord(v) && isCount(v.created) && Array.isArray(v.errors);
  if (!isRecord(value) || typeof value.imported !== 'boolean' || !Array.isArray(value.missing) ||
      !value.missing.every((item: unknown) => typeof item === 'string') ||
      !counts(value.tracks) || !counts(value.vias) || typeof value.pcbSaved !== 'boolean' ||
      (value.outline !== undefined && typeof value.outline !== 'boolean')) {
    throw new Error('invalid PCB write result');
  }
}

function checkReload(value: unknown): asserts value is ReloadResult {
  if (!isRecord(value) || typeof value.opened !== 'boolean' || !Array.isArray(value.components) ||
      !isRecord(value.tracks) || !isCount(value.tracks.count) || !isRecord(value.tracks.lengthByNetLayer) ||
      !isRecord(value.vias) || !isCount(value.vias.count) || !isRecord(value.vias.byNet) ||
      !isRecord(value.outline) || !isCount(value.outline.count) || !Array.isArray(value.errors) ||
      !isRecord(value.checks)) throw new Error('invalid reload result');
  const { pcbDrcError, schDrcError, netlistError, netlistFile } = value.checks;
  if ([pcbDrcError, schDrcError, netlistError].some(e => e !== undefined && typeof e !== 'string') ||
      (netlistFile != null && (!isRecord(netlistFile) || typeof netlistFile.name !== 'string' ||
        !isCount(netlistFile.size) || typeof netlistFile.text !== 'string'))) {
    throw new Error('invalid reload checks');
  }
}

function message(error: unknown) {
  return String(isRecord(error) && error.message || error);
}

function validateFiles(files: { ecfg: string; page: string; pcb: string }) {
  const results: Record<string, { ok: boolean; error: number | string; warning?: number }> = {};
  for (const key of ['ecfg', 'page', 'pcb'] as const) {
    try {
      const v = validateFile(files[key]);
      if (!isRecord(v) || typeof v.ok !== 'boolean' || !isRecord(v.summary) ||
          !isCount(v.summary.error) || !isCount(v.summary.warning)) throw new Error('invalid format validation result');
      results[key] = { ok: v.ok, error: v.summary.error, warning: v.summary.warning };
    } catch (e) {
      results[key] = { ok: false, error: message(e) };
    }
  }
  return results;
}

function finalizeReport<T extends object>(body: T, outDir: string) {
  const integrity = {
    algorithm: 'sha256',
    digest: sha256(JSON.stringify(body)),
    note: 'content digest over report JSON excluding this field; not a cryptographic signature',
  };
  const report = { ...body, integrity };
  writeJson(path.join(outDir, 'build-report.json'), report);
  return report;
}

export function buildFromSpec(specFile: string, outDir: string, opts: { geometry?: Geometry; phaseTimeout?: number } = {}) {
  if (fs.existsSync(outDir) && fs.readdirSync(outDir).length) {
    throw new Error('构建目录非空，请用 --out 指定新目录：' + outDir);
  }
  const raw = readJson(specFile);
  const expanded = expandSpec(raw);
  const geometry = opts.geometry || loadGeometry();
  const missing = expanded.lcscs.filter(id => !geometry[id]);
  if (missing.length) {
    throw new Error(`missing system-library geometry for: ${missing.join(', ')} (run: wishboard lib refresh)`);
  }
  const compiled = compileDesign(raw, outDir, { geometry });
  const { design, route } = compiled;
  if (route.failures.length) {
    const failed = {
      name: design.name,
      status: 'failed',
      stage: 'routing',
      failedStages: ['routing'],
      route: { tracks: route.tracks.length, vias: route.vias.length, failures: route.failures },
      verification: { level: 'source-only', liveVerified: false },
    };
    finalizeReport(failed, outDir);
    throw new Error(`routing incomplete: ${JSON.stringify(route.failures)}`);
  }

  const projectDir = path.join(outDir, 'project');
  const skeleton = createSkeleton(projectDir, design.name);
  const base = {
    name: design.name,
    wish: design.wish,
    projectDir,
    skeleton: { indexPath: skeleton.indexPath, board: skeleton.board, sch: skeleton.sch, sheet: skeleton.sheet, pcb: skeleton.pcb },
    route: { tracks: route.tracks.length, vias: route.vias.length, failures: route.failures },
    formatValidate: { skeleton: validateFiles(skeleton.files), afterWrite: {} },
    stages: {},
    checks: {},
    readback: null,
  };

  if (Object.values(base.formatValidate.skeleton).some(v => v.ok !== true || v.error !== 0)) {
    finalizeReport({ ...base, status: 'failed', failedStages: ['skeleton-format'],
      verification: { level: 'source-only', liveVerified: false } }, outDir);
    throw new Error('skeleton format validation failed');
  }
  const target = { sch: skeleton.sch, sheet: skeleton.sheet, pcb: skeleton.pcb };
  let p1: SchematicResult;
  let p2: PcbResult;
  let session = null;
  try {
    const open = openProject(skeleton.dir);
    session = open.sessionId;
    const partPlan = design.parts.map(p => {
      const geom = geometry[p.lcsc];
      const place = design.sch.place[p.id];
      const ncPins = geom.symbol.pins
        .filter(pin => isNC(p.pins[String(pin.num)]))
        .map(pin => String(pin.num));
      return { id: p.id, device: p.device || geom.deviceName, x: place[0], y: place[1], rotation: place[2] || 0, ncPins };
    });
    const schematic = invoke(session, PHASE1_PLACE_SCHEMATIC, {
      plan: {
        target,
        parts: partPlan,
        wires: design.sch.wires.map(w => ({ net: w.net, points: w.points })),
        flags: design.sch.flags.map(f => ({ net: f.net, at: f.at, kind: f.kind })),
      },
    }, { timeout: opts.phaseTimeout || 480000 });
    checkSchematic(schematic);
    p1 = schematic;
    closeSession(session);
    session = null;
    if (p1.errors.length || p1.nc.failed.length || p1.saved !== true) {
      finalizeReport({ ...base, stages: { schematic: p1 }, status: 'failed', failedStages: ['schematic'],
        verification: { level: 'offline-verified', liveVerified: false } }, outDir);
      throw new Error(`schematic write failed: ${JSON.stringify({ errors: p1.errors.slice(0, 5), saved: p1.saved })}`);
    }

    const open2 = openProject(skeleton.dir);
    session = open2.sessionId;
    const pcbParts = design.parts.map(p => {
      const [x, y, rotation] = design.pcb.place[p.id];
      return { id: p.id, x, y, rotation: rotation || 0 };
    });
    const pcb = invoke(session, PHASE2_PCB_WRITE, {
      plan: {
        target,
        board: design.board,
        parts: pcbParts,
        tracks: design.pcb.tracks,
        vias: design.pcb.vias,
      },
    }, { timeout: opts.phaseTimeout || 480000 });
    checkPcb(pcb);
    p2 = pcb;
    closeSession(session);
    session = null;
  } finally {
    if (session) closeSession(session);
  }

  let p3: ReloadResult;
  let reloadError = null;
  if (p2.pcbSaved === true) {
    let s3 = null;
    try {
      const open3 = openProject(skeleton.dir);
      s3 = open3.sessionId;
      const result = invoke(s3, PHASE3_VERIFY_RELOAD, { plan: { target, expectedParts: design.parts.length } }, { timeout: opts.phaseTimeout || 480000 });
      checkReload(result);
      p3 = result;
    } catch (e) {
      reloadError = message(e);
      p3 = { opened: false, components: [], tracks: { count: 0, lengthByNetLayer: {} }, vias: { count: 0, byNet: {} }, outline: { count: 0 }, checks: {}, errors: [{ step: 'reload', error: reloadError }] };
    } finally {
      if (s3) closeSession(s3);
    }
  } else {
    p3 = { opened: false, components: [], tracks: { count: 0, lengthByNetLayer: {} }, vias: { count: 0, byNet: {} }, outline: { count: 0 }, checks: {}, errors: [{ step: 'reload', error: 'pcb not saved' }] };
  }

  writeJson(path.join(outDir, 'reload.json'), p3);
  const reloadDigest = sha256(JSON.stringify(p3));
  if (p3.checks?.netlistFile?.text) fs.writeFileSync(path.join(outDir, 'netlist.enet'), p3.checks.netlistFile.text);
  const reload = {
    opened: p3.opened,
    docs: p3.docs || null,
    componentCount: (p3.components || []).length,
    tracks: { count: p3.tracks?.count || 0, byNetLayer: Object.keys(p3.tracks?.lengthByNetLayer || {}).length },
    vias: { count: p3.vias?.count || 0, byNet: p3.vias?.byNet || {} },
    outline: p3.outline || { count: 0 },
    errors: p3.errors || [],
    checks: {
      pcbDrcError: p3.checks?.pcbDrcError || null,
      schDrcError: p3.checks?.schDrcError || null,
      netlistError: p3.checks?.netlistError || null,
      netlistFile: p3.checks?.netlistFile ? { name: p3.checks.netlistFile.name, size: p3.checks.netlistFile.size } : null,
    },
  };

  const pcbDrc = flattenDrc(p3.checks ? p3.checks.pcbDrc : undefined);
  if (p3.checks && p3.checks.pcbDrcError) {
    pcbDrc.pass = false;
    pcbDrc.error = p3.checks.pcbDrcError;
  }
  const schDrc = summarizeSchDrc(p3.checks ? p3.checks.schDrc : undefined);
  if (p3.checks && p3.checks.schDrcError) {
    schDrc.pass = false;
    schDrc.error = p3.checks.schDrcError;
  }
  const readback = compareReadback(design, p3);
  const checks = { pcbDrc, schDrc, netlist: readback.netlist };

  // Post-save format validation is informational: the client itself writes
  // records that the format validator flags (known client noise).
  base.formatValidate.afterWrite = validateFiles(skeleton.files);

  const failedStage = [];
  if (Object.values(base.formatValidate.skeleton).some(v => !v.ok)) failedStage.push('skeleton-format');
  if (!p2.imported) failedStage.push('pcb-import');
  if (p2.missing.length) failedStage.push('pcb-placement');
  if (p2.tracks.errors.length) failedStage.push('pcb-tracks');
  if (p2.vias.errors.length) failedStage.push('pcb-vias');
  if (p2.outline !== true) failedStage.push('pcb-outline');
  if (p2.pcbSaved !== true) failedStage.push('pcb-save');
  const reloaded = !reloadError && p3.opened === true && Array.isArray(p3.errors) && !p3.errors.length;
  if (!reloaded) failedStage.push('reload-readback');
  if (!readback.components.pass) failedStage.push('readback-components');
  if (!readback.tracks.pass) failedStage.push('readback-tracks');
  if (!readback.vias.pass) failedStage.push('readback-vias');
  if (!readback.outline.pass) failedStage.push('readback-outline');
  if (!readback.netlist.pass) failedStage.push('readback-netlist');
  if (!pcbDrc.pass) failedStage.push('pcb-drc');
  if (!schDrc.pass) failedStage.push('sch-drc');

  const verification = {
    level: failedStage.length ? 'offline-verified' : 'live-verified',
    liveVerified: failedStage.length === 0,
    sourceOnly: { designCompiled: true, routeComplete: route.failures.length === 0 },
    offline: {
      skeletonFormatValid: Object.values(base.formatValidate.skeleton).every(v => v.ok),
      routeComplete: route.failures.length === 0,
      routes: { tracks: route.tracks.length, vias: route.vias.length },
    },
    live: {
      schematicSaved: p1.saved === true,
      pcbSaved: p2.pcbSaved === true,
      reloaded,
      readbackPass: reloaded && readback.components.pass && readback.tracks.pass && readback.vias.pass && readback.outline.pass && readback.netlist.pass,
      pcbDrcPass: pcbDrc.pass,
      schDrcPass: schDrc.pass,
      schDrcWarnings: schDrc.warnings,
    },
  };
  const report = finalizeReport({
    ...base,
    stages: { schematic: p1, pcb: p2, reload },
    checks,
    readback,
    reloadDigest,
    failedStages: failedStage,
    status: failedStage.length ? 'failed' : 'passed',
    verification,
  }, outDir);
  return { report, compiled, skeleton };
}
