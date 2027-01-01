#!/usr/bin/env node
import path from 'node:path';
import fs from 'node:fs';
import { compileDesign, expandSpec } from './compiler.js';
import { listCapabilities } from './blocks.js';
import { normalizeSpec, SPEC_VERSION } from './spec.js';
import { validateDesign } from './validation.js';
import { buildFromSpec, loadGeometry } from './build.js';
import { refreshLibrary } from './library.js';
import { parseCandidateResult } from './candidate.js';
import { parseReferenceRecord } from './reference.js';
import { ROOT, readJson } from './util.js';

const HELP = `wishboard — 许愿式硬件开发 CLI

用法:
  wishboard compile <spec.json> [--out <dir>]
      将 WishSpec 编译为显式设计数据 design.json（原理图 + PCB + 走线），离线验证
  wishboard build <spec.json> [--out <dir>]
      编译并通过官方 lceda-pro CLI 在 .eprj3 工程中落盘、保存、重开回读、DRC/网表验收
  wishboard inspect <spec.json>
      校验 WishSpec 并打印展开后的器件/网络摘要
  wishboard candidate <result.json> [--out <spec.json>]
      校验候选结果契约；candidate 通过时可写出规范化 WishSpec，clarify/unsupported 只输出结果
  wishboard capabilities [--json]
      列出当前功能块、默认参数、接口和审核状态
  wishboard validate <spec.json> [--json] [--require-reviewed]
      检查结构、参数和功能块组合（不布局、不启动 EDA）
  wishboard reference <record.json>
      校验机器可读参考记录（来源、事实定位、元件网络和审核状态）
  wishboard lib refresh
      通过官方库 API 重新解析系统库器件并刷新 src/geometry-cache.json
  wishboard demo [--spec <spec.json>] [--out <dir>] [--live]
      演示最小闭环（默认离线编译，--live 走官方客户端全链路）
  wishboard --help

当前支持的功能块:
  usb-c-power, li-ion-charger, ne555-astable-led, usb-led-indicator
`;

function parseArgs(argv: string[]) {
  const args = [...argv];
  const cmd = args.shift() ?? '';
  const flags: { live?: boolean; out?: string; spec?: string; json?: boolean; requireReviewed?: boolean } = {};
  const pos: string[] = [];
  const seen = new Set<string>();
  const allowed = new Map([
    ['compile', ['--out']],
    ['candidate', ['--out']],
    ['build', ['--out']],
    ['capabilities', ['--json']],
    ['validate', ['--json', '--require-reviewed']],
    ['demo', ['--spec', '--out', '--live']],
  ]).get(cmd) ?? [];
  while (args.length) {
    const a = args.shift() ?? '';
    if (!a.startsWith('-')) {
      if (!a.trim() || pos.length || !['compile', 'build', 'inspect', 'candidate', 'reference', 'lib', 'validate'].includes(cmd)) {
        throw new Error(`无效位置参数: ${a}`);
      }
      pos.push(a);
      continue;
    }
    if (!allowed.includes(a)) throw new Error(`${cmd} 不支持参数: ${a}`);
    if (seen.has(a)) throw new Error(`重复参数: ${a}`);
    seen.add(a);
    if (a === '--live') flags.live = true;
    else if (a === '--json') flags.json = true;
    else if (a === '--require-reviewed') flags.requireReviewed = true;
    else {
      const value = args.shift();
      if (!value?.trim() || value.startsWith('-')) throw new Error(`${a} 缺少参数值`);
      const key = a.slice(2);
      if (key === 'spec' || key === 'out') flags[key] = value;
    }
  }
  return { cmd, flags, pos };
}

function defaultOut(specFile: string) {
  const root = path.resolve(path.dirname(specFile), 'out');
  fs.mkdirSync(root, { recursive: true });
  return fs.mkdtempSync(path.join(root, 'run-'));
}

async function main() {
  let parsed;
  try { parsed = parseArgs(process.argv.slice(2)); }
  catch (err) { console.error(err instanceof Error ? err.message : String(err)); return 2; }
  const { cmd, flags, pos } = parsed;
  if (!cmd || cmd === '--help' || cmd === '-h' || cmd === 'help') { console.log(HELP); return 0; }
  if (cmd === 'lib' && pos[0] === 'refresh') {
    const r = refreshLibrary();
    console.log(`library refreshed: ${r.count} parts → ${r.cachePath}${Object.keys(r.cutouts).length ? ` (cutouts: ${JSON.stringify(r.cutouts)})` : ''}`);
    return 0;
  }
  if (cmd === 'capabilities') {
    const blocks = listCapabilities();
    if (flags.json) console.log(JSON.stringify({ schemaVersion: SPEC_VERSION, blocks }, null, 2));
    else for (const block of blocks) console.log(`${block.type} [${block.status}] — ${block.description}`);
    return 0;
  }
  if (cmd === 'validate') {
    if (!pos[0]) { console.error('缺少 <spec.json>'); return 2; }
    const report = validateDesign(readJson(path.resolve(pos[0])), { requireReviewed: flags.requireReviewed });
    if (flags.json) console.log(JSON.stringify(report, null, 2));
    else {
      const name = report.spec?.name ?? pos[0];
      console.log(`validate ${name}: ${report.valid ? 'passed' : 'failed'} (${report.errors.length} errors, ${report.warnings.length} warnings)`);
      for (const item of report.errors) console.error(`ERROR [${item.code}] ${item.message}`);
      for (const item of report.warnings) console.warn(`WARN [${item.code}] ${item.message}`);
    }
    return report.valid ? 0 : 1;
  }
  if (cmd === 'demo') {
    const geometry = loadGeometry();
    const specFile = flags.spec ? path.resolve(flags.spec) : path.join(ROOT, 'examples/wish-usb-led/spec.json');
    const outDir = path.resolve(flags.out || defaultOut(specFile));
    if (flags.live) {
      const { report } = buildFromSpec(specFile, outDir, { geometry });
      console.log(`demo live: status=${report.status} level=${report.verification.level} report=${path.join(outDir, 'build-report.json')}`);
      return report.status === 'passed' ? 0 : 1;
    }
    const r = compileDesign(readJson(specFile), outDir, { geometry });
    console.log(`demo offline: ${outDir} — ${r.design.parts.length} parts, ${r.design.sch.wires.length} wires, ${r.design.pcb.tracks.length} tracks, ${r.design.pcb.vias.length} vias, route failures=${r.route.failures.length}`);
    return r.route.failures.length ? 1 : 0;
  }
  if (cmd === 'candidate') {
    if (!pos[0]) { console.error('缺少 <result.json>'); return 2; }
    const file = path.resolve(pos[0]);
    try {
      const result = parseCandidateResult(readJson(file));
      if (flags.out) {
        if (result.kind !== 'candidate') {
          console.error('只有 candidate 可以写出 WishSpec');
          return 1;
        }
        const target = path.resolve(flags.out);
        fs.mkdirSync(path.dirname(target), { recursive: true });
        fs.writeFileSync(target, JSON.stringify(result.spec, null, 2) + '\n', { flag: 'wx' });
      }
      console.log(JSON.stringify(result, null, 2));
      return 0;
    } catch (error) {
      console.error(error instanceof Error ? error.message : String(error));
      return 1;
    }
  }
  if (cmd === 'reference') {
    if (!pos[0]) { console.error('缺少 <record.json>'); return 2; }
    try {
      console.log(JSON.stringify(parseReferenceRecord(readJson(path.resolve(pos[0]))), null, 2));
      return 0;
    } catch (error) {
      console.error(error instanceof Error ? error.message : String(error));
      return 1;
    }
  }
  if (!['compile', 'build', 'inspect'].includes(cmd)) {
    console.error(`未知命令: ${cmd}\n\n${HELP}`); return 2;
  }
  if (!pos[0]) { console.error('缺少 <spec.json>'); return 2; }
  const specFile = path.resolve(pos[0]);
  const raw = readJson(specFile);
  const spec = normalizeSpec(raw);
  if (cmd === 'inspect') {
    const ex = expandSpec(raw);
    const nets = new Map<string, string[]>();
    for (const p of ex.parts) for (const [pin, net] of Object.entries(p.pins)) {
      if (/^(NC|DNC\d*|N\/C)$/i.test(net)) continue;
      if (!nets.has(net)) nets.set(net, []);
      nets.get(net)?.push(`${p.id}.${pin}`);
    }
    console.log(JSON.stringify({
      name: spec.name, title: spec.title, wish: spec.wish,
      board: spec.board, blocks: spec.blocks,
      parts: ex.parts.map(p => ({ id: p.id, lcsc: p.lcsc, device: p.device, value: p.value, pins: p.pins })),
      nets: Object.fromEntries(nets.entries()),
      formulas: ex.formulas,
    }, null, 2));
    return 0;
  }

  const geometry = loadGeometry();
  const outDir = path.resolve(flags.out || defaultOut(specFile));
  if (cmd === 'compile') {
    const r = compileDesign(raw, outDir, { geometry });
    console.log(`compiled ${spec.name}: ${r.design.parts.length} parts, ${r.design.sch.wires.length} wires, ${r.design.pcb.tracks.length} tracks, ${r.design.pcb.vias.length} vias → ${path.join(outDir, 'design.json')}`);
    if (r.route.failures.length) {
      console.error(`routing failures: ${JSON.stringify(r.route.failures)}`);
      return 1;
    }
    return 0;
  }

  if (cmd === 'build') {
    const { report } = buildFromSpec(specFile, outDir, { geometry });
    const p2 = report.stages.pcb;
    const p3 = report.stages.reload;
    console.log(`built ${spec.name}: status=${report.status} (${report.verification.level}) parts=${report.stages.schematic.placed.length} wires=${report.stages.schematic.wires.filter(w=>w.ok).length} tracks=${p2.tracks.created} vias=${p2.vias.created} pcbDrcErrors=${report.checks.pcbDrc.count} schDrcErrors=${report.checks.schDrc.errors} schDrcWarnings=${report.checks.schDrc.warnings}`);
    if (report.failedStages.length) {
      console.error(`failed stages: ${report.failedStages.join(', ')}`);
      console.error(JSON.stringify({
        schematicErrors: report.stages.schematic.errors.slice(0, 5),
        missing: p2.missing.slice(0, 5),
        trackErrors: p2.tracks.errors.slice(0, 5),
        viaErrors: p2.vias.errors.slice(0, 5),
        pcbDrc: report.checks.pcbDrc.items.slice(0, 3),
        schDrc: report.checks.schDrc.items.slice(0, 3),
        readback: report.readback ? {
          components: report.readback.components.mismatches.slice(0, 5),
          tracks: report.readback.tracks.mismatches.slice(0, 5),
          vias: report.readback.vias.mismatches.slice(0, 5),
          netlist: report.readback.netlist.mismatches.slice(0, 5),
        } : null,
        reloadErrors: p3 && p3.errors,
        pcbDrcError: p3 && p3.checks && p3.checks.pcbDrcError,
        schDrcError: p3 && p3.checks && p3.checks.schDrcError,
        netlistError: p3 && p3.checks && p3.checks.netlistError,
      }, null, 2));
      return 1;
    }
    console.log(`project: ${report.projectDir}`);
    console.log(`report: ${path.join(outDir, 'build-report.json')}`);
    return 0;
  }
  return 0;
}

main().then(code => { process.exitCode = code; }).catch(err => {
  console.error(err && err.stack || String(err));
  process.exitCode = 1;
});
