import fs from 'node:fs';
import path from 'node:path';
import { getBlock, type BlockPart, type Powers } from './blocks.js';
import { netPrefix, normalizeSpec, type WishSpec } from './spec.js';
import type { BBox, Cutout, Geometry, Placement, Point } from './geometry.js';
import { routeBoard, type Footprint, type RouterPad } from './router.js';
import { validateBlockComposition } from './validation.js';
import { writeJson } from './util.js';

type Part = Omit<BlockPart, 'prefix' | 'key'> & { id: string };
type Expanded = ReturnType<typeof expandSpec>;
type DesignPad = RouterPad & { num: string; angle: number; shape: string };
type Places = Record<string, Placement>;
type Frame = [number, number, number, number];

function fail(msg: string): never {
  throw Object.assign(new Error(msg), { code: 'COMPILE_FAILED' });
}

function mapNet(net: string, blockId: string) {
  if (typeof net !== 'string') return net;
  if (!net.startsWith('@')) return net;
  const prefix = netPrefix(blockId);
  return `${prefix}_${net.slice(1)}`;
}

export function expandSpec(input: unknown) {
  const spec = normalizeSpec(input);
  const composition = validateBlockComposition(spec);
  if (!composition.valid) {
    throw Object.assign(new Error(composition.errors.map(item => item.message).join('; ')), { code: 'DESIGN_INVALID' });
  }
  const counters: Record<string, number> = {};
  const nextRef = (prefix: string) => {
    if (!prefix) fail('part prefix is required');
    counters[prefix] = (counters[prefix] || 0) + 1;
    return `${prefix}${counters[prefix]}`;
  };
  const parts: Part[] = [];
  const blocks = [];
  const powers: Powers = {};
  const formulas: string[] = [];
  const lcscs = new Set<string>();

  for (const b of spec.blocks) {
    const def = getBlock(b.type);
    for (const key of Object.keys(b.params)) {
      if (!Object.hasOwn(def.params, key)) fail(`unknown parameter: ${b.id}.${key}`);
    }
    const params = { ...def.params, ...b.params };
    const built = def.build(params);
    const localToRef: Record<string, string> = {};
    const partRefs = [];
    for (const p of built.parts) {
      if (!p.lcsc) fail(`block ${b.id} part ${p.key} has no LCSC id`);
      const ref = nextRef(p.prefix);
      localToRef[p.key] = ref;
      partRefs.push(ref);
      lcscs.add(p.lcsc);
      const pins: Part['pins'] = {};
      for (const [pin, net] of Object.entries(p.pins)) pins[String(pin)] = mapNet(net, b.id);
      const out: Part = { id: ref, lcsc: p.lcsc, device: p.device, value: p.value, pins };
      if (p.polarity) out.polarity = p.polarity;
      parts.push(out);
    }
    for (const [net, style] of Object.entries(built.powers || {})) {
      if (powers[net] && powers[net] !== style) fail(`power net ${net} has conflicting styles`);
      powers[net] = style;
    }
    formulas.push(...(built.formulas || []));
    blocks.push({
      id: b.id,
      type: b.type,
      title: def.title,
      description: def.description,
      parts: partRefs,
      localToRef,
      pcbLayout: built.pcbLayout || {},
      origin: Array.isArray(b.origin) ? b.origin : null,
    });
  }
  return { spec, parts, blocks, powers, formulas, lcscs: [...lcscs] };
}

function rotate(x: number, y: number, deg: number): Point {
  const a = ((deg % 360) + 360) % 360;
  if (a === 0) return [x, y];
  if (a === 90) return [-y, x];
  if (a === 180) return [-x, -y];
  if (a === 270) return [y, -x];
  fail(`unsupported rotation ${deg} (use multiples of 90)`);
}

function rotateBBox(bbox: BBox, deg: number): BBox {
  const corners = [
    [bbox.x1, bbox.y1], [bbox.x2, bbox.y1], [bbox.x2, bbox.y2], [bbox.x1, bbox.y2],
  ].map(([x, y]) => rotate(x, y, deg));
  const xs = corners.map(c => c[0]), ys = corners.map(c => c[1]);
  return { x1: Math.min(...xs), y1: Math.min(...ys), x2: Math.max(...xs), y2: Math.max(...ys) };
}

function symbolBBox(geom: Geometry[string]): BBox {
  return geom.symbol.fullBBox || geom.symbol.bbox;
}

function footprintBBox(geom: Geometry[string]): BBox {
  return geom.footprint.bbox;
}

function validatePartPins(expanded: Expanded, geometry: Geometry) {
  for (const p of expanded.parts) {
    const geom = geometry[p.lcsc];
    if (!geom) fail(`missing geometry for ${p.lcsc} (${p.device || 'part'})`);
    if (p.device !== geom.deviceName || geom.lcsc !== p.lcsc) {
      fail(`part ${p.id} (${p.lcsc}) device mismatch: block requests "${p.device}" but library resolved "${geom.deviceName}" (name-based placement would pick a different symbol)`);
    }
    const pads = geom.footprint?.pads;
    if (!Array.isArray(pads) || !Array.isArray(geom.footprint.cutouts)) fail(`incomplete footprint: ${p.id}`);
    for (const cut of geom.footprint.cutouts) {
      if (cut.kind !== 'circle' || ![cut.x, cut.y, cut.r].every(Number.isFinite) || cut.r <= 0) {
        fail(`invalid cutout: ${p.id}`);
      }
    }
    const numbers = new Set<string>();
    for (const pad of pads) {
      if (![pad.x, pad.y, pad.width, pad.height, pad.rotation].every(Number.isFinite) ||
          pad.width <= 0 || pad.height <= 0 || ![1, 2, 12].includes(pad.layer) || !Object.hasOwn(p.pins, pad.num)) {
        fail(`invalid pad geometry: ${p.id}.${pad.num}`);
      }
      numbers.add(String(pad.num));
    }
    for (const pin of Object.keys(p.pins)) {
      if (!numbers.has(pin)) fail(`missing pad: ${p.id}.${pin}`);
    }
    const pinNums = new Set(geom.symbol.pins.map(pin => String(pin.num)));
    for (const pin of geom.symbol.pins) {
      if (!(String(pin.num) in p.pins)) fail(`part ${p.id} (${p.device}) has no net mapping for pin ${pin.num} (${pin.name})`);
    }
    for (const key of Object.keys(p.pins)) {
      if (!pinNums.has(String(key))) fail(`part ${p.id} (${p.device}) maps unknown pin ${key}`);
    }
  }
}

function computeSchematicLayout(expanded: Expanded, geometry: Geometry) {
  const place: Places = {};
  const frames: Record<string, Frame> = {};
  const maxCols = 5;
  const hMargin = 140;
  const rowTopMargin = 70;
  const rowBottomMargin = 60;
  const blockGap = 110;
  let cursorY = 0;
  const snap10 = (v: number, up: boolean) => (up ? Math.ceil(v / 10) : Math.floor(v / 10)) * 10;

  expanded.blocks.forEach((block, bi) => {
    const refs = block.parts;
    const bboxes = refs.map(ref => {
      const part = expanded.parts.find(p => p.id === ref);
      if (!part) fail(`unknown part: ${ref}`);
      const b = symbolBBox(geometry[part.lcsc]);
      return { ref, bbox: b };
    });
    const maxW = Math.max(...bboxes.map(x => x.bbox.x2 - x.bbox.x1), 80);
    const maxH = Math.max(...bboxes.map(x => x.bbox.y2 - x.bbox.y1), 50);
    const cellW = Math.ceil((maxW + 2 * hMargin) / 10) * 10;
    const cellH = Math.ceil((maxH + rowTopMargin + rowBottomMargin + 40) / 10) * 10;
    const local: Record<string, Point> = {};
    let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
    bboxes.forEach(({ ref, bbox }, i) => {
      const col = i % maxCols;
      const row = Math.floor(i / maxCols);
      const cx = col * cellW;
      const cy = -row * cellH;
      local[ref] = [cx, cy];
      minX = Math.min(minX, cx + bbox.x1);
      maxX = Math.max(maxX, cx + bbox.x2);
      minY = Math.min(minY, cy + bbox.y1);
      maxY = Math.max(maxY, cy + bbox.y2);
    });
    const frame: Frame = [
      snap10(minX - hMargin, false), snap10(minY - rowBottomMargin, false),
      snap10(maxX + hMargin, true), snap10(maxY + rowTopMargin, true),
    ];
    const dy = cursorY - frame[3];
    for (const [ref, [x, y]] of Object.entries(local)) place[ref] = [x, y + dy, 0];
    frames[String(bi + 1)] = [frame[0], frame[1] + dy, frame[2], frame[3] + dy];
    cursorY = frame[1] + dy - blockGap;
  });

  const flatX = [...Object.values(place).map(p => p[0]), ...Object.values(frames).flatMap(f => [f[0], f[2]])];
  const flatY = [...Object.values(place).map(p => p[1]), ...Object.values(frames).flatMap(f => [f[1], f[3]])];
  const shiftX = 120 - Math.min(...flatX);
  const shiftY = 120 - Math.min(...flatY);
  for (const [ref, p] of Object.entries(place)) {
    place[ref] = [Math.round((p[0] + shiftX) / 10) * 10, Math.round((p[1] + shiftY) / 10) * 10, p[2]];
  }
  const round10 = (v: number) => Math.round(v / 10) * 10;
  for (const [k, [x1, y1, x2, y2]] of Object.entries(frames)) {
    frames[k] = [
      round10(x1 + shiftX), round10(y1 + shiftY),
      round10(x2 + shiftX), round10(y2 + shiftY),
    ];
  }
  return { place, frames };
}

function computePcbLayout(expanded: Expanded, geometry: Geometry) {
  const partByRef = new Map(expanded.parts.map(p => [p.id, p]));
  const { spec, blocks } = expanded;
  const board = spec.board;
  const placed: Places = {};
  const blockInfo: { id: string; origin: Point; bbox: Frame }[] = [];
  let cursorX = 140;
  let rowTop = board.height - 140;
  let rowHeight = 0;

  for (const block of blocks) {
    const entries = [];
    for (const [key, ref] of Object.entries(block.localToRef)) {
      const part = partByRef.get(ref);
      if (!part) fail(`unknown part: ${ref}`);
      const geom = geometry[part.lcsc];
      const hint = block.pcbLayout[key] || [0, 0, 0];
      const [dx, dy, rot] = hint;
      const rb = rotateBBox(footprintBBox(geom), rot);
      entries.push({ ref, localX: dx, localY: dy, rot, bbox: rb });
    }
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (const e of entries) {
      minX = Math.min(minX, e.localX + e.bbox.x1);
      minY = Math.min(minY, e.localY + e.bbox.y1);
      maxX = Math.max(maxX, e.localX + e.bbox.x2);
      maxY = Math.max(maxY, e.localY + e.bbox.y2);
    }
    const w = maxX - minX, h = maxY - minY;
    let origin: Point;
    if (block.origin) {
      origin = [block.origin[0], block.origin[1]];
    } else {
      if (cursorX > 140 && cursorX - minX + maxX > board.width - 140) {
        cursorX = 140;
        rowTop -= rowHeight + 160;
        rowHeight = 0;
      }
      const ox = cursorX - minX;
      const oy = rowTop - maxY;
      origin = [ox, oy];
      cursorX += w + 160;
      rowHeight = Math.max(rowHeight, h);
    }
    const worldMinX = origin[0] + minX, worldMaxX = origin[0] + maxX;
    const worldMinY = origin[1] + minY, worldMaxY = origin[1] + maxY;
    if (worldMinX < 20 || worldMinY < 20 || worldMaxX > board.width - 20 || worldMaxY > board.height - 20) {
      fail(`block "${block.id}" placed outside board: [${worldMinX.toFixed(1)},${worldMinY.toFixed(1)}]-[${worldMaxX.toFixed(1)},${worldMaxY.toFixed(1)}] vs board ${board.width}x${board.height}`);
    }
    for (const e of entries) {
      placed[e.ref] = [
        Math.round((origin[0] + e.localX) / 10) * 10,
        Math.round((origin[1] + e.localY) / 10) * 10,
        e.rot,
      ];
    }
    blockInfo.push({ id: block.id, origin, bbox: [worldMinX, worldMinY, worldMaxX, worldMaxY] });
  }
  return { place: placed, blockInfo };
}

function generateSchematicWiring(expanded: Expanded, geometry: Geometry, schPlace: Places, powers: Powers) {
  const wires: { net: string; points: Point[]; label: boolean }[] = [];
  const flags: { net: string; at: Point; kind: Powers[string] }[] = [];
  const stubLen = 60;
  for (const part of expanded.parts) {
    const geom = geometry[part.lcsc];
    if (!geom) fail(`missing geometry for ${part.lcsc}`);
    const [px, py] = schPlace[part.id];
    for (const pin of geom.symbol.pins) {
      const net = part.pins[String(pin.num)];
      if (!net || /^(NC|DNC\d*|N\/C)$/i.test(net)) continue;
      const x = px + pin.x;
      const y = py + pin.y;
      let dx = 0, dy = 0;
      const side = (pin.side || '').toLowerCase();
      if (side === 'left') dx = -1;
      else if (side === 'right') dx = 1;
      else if (side === 'top') dy = 1;
      else if (side === 'bottom') dy = -1;
      else if (Math.abs(pin.x) > 1e-6) dx = pin.x > 0 ? 1 : -1;
      else if (Math.abs(pin.y) > 1e-6) dy = pin.y > 0 ? 1 : -1;
      else dx = 1;
      const end: Point = [x + dx * stubLen, y + dy * stubLen];
      const isPower = Object.prototype.hasOwnProperty.call(powers, net);
      wires.push({ net, points: [[x, y], end], label: !isPower });
      if (isPower) flags.push({ net, at: end, kind: powers[net] === 'down' ? 'down' : 'up' });
    }
  }
  return { wires, flags };
}

function absoluteFootprints(expanded: Expanded, geometry: Geometry, pcbPlace: Places) {
  return expanded.parts.map(part => {
    const geom = geometry[part.lcsc];
    const [px, py, rot] = pcbPlace[part.id];
    const pads = geom.footprint.pads.map<DesignPad>(pad => {
      const [rx, ry] = rotate(pad.x, pad.y, rot);
      const net = part.pins[String(pad.num)] || '';
      return {
        num: String(pad.num),
        net: /^(NC|DNC\d*|N\/C)$/i.test(net) ? '' : net,
        boardAt: [px + rx, py + ry],
        width: pad.width,
        height: pad.height,
        layer: pad.layer,
        angle: (pad.rotation || 0) + rot,
        shape: pad.shape || 'RECT',
      };
    });
    const cutouts = (geom.footprint.cutouts || []).map<Cutout>(c => {
      const [rx, ry] = rotate(c.x, c.y, rot);
      return { kind: 'circle', x: px + rx, y: py + ry, r: c.r };
    });
    return { ref: part.id, bbox: rotateBBox(footprintBBox(geom), rot), layers: geom.footprint.pads.map(p => p.layer), pads, cutouts } satisfies Footprint & { bbox: BBox; layers: number[] };
  });
}

export function compileDesign(inputSpec: unknown, outDir: string | null, opts: { geometry: Geometry }) {
  const expanded = expandSpec(inputSpec);
  const { spec, parts, blocks, powers } = expanded;
  const validation = validateBlockComposition(expanded.spec);
  const geometry = opts?.geometry;
  if (!geometry) fail('compileDesign: geometry map is required (from official library resolution or cache)');
  validatePartPins(expanded, geometry);

  const schLayout = computeSchematicLayout(expanded, geometry);
  const pcbLayout = computePcbLayout(expanded, geometry);
  const { wires, flags } = generateSchematicWiring(expanded, geometry, schLayout.place, powers);
  const footprints = absoluteFootprints(expanded, geometry, pcbLayout.place);
  const routed = routeBoard({ board: spec.board, footprints, rules: spec.rules });
  const bomMap = new Map<string, Pick<Part, 'lcsc' | 'device' | 'value'> & { refs: string[] }>();
  for (const p of parts) {
    const key = `${p.lcsc}|${p.value || ''}|${p.device || ''}`;
    const row = bomMap.get(key);
    if (row) row.refs.push(p.id);
    else bomMap.set(key, { lcsc: p.lcsc, device: p.device, value: p.value || '', refs: [p.id] });
  }
  const bom = [...bomMap.values()].map(row => ({
    designators: row.refs.join(' '),
    quantity: row.refs.length,
    value: row.value,
    device: row.device,
    lcsc: row.lcsc,
  }));

  const design = {
    name: spec.name,
    title: spec.title,
    wish: spec.wish,
    board: { width: spec.board.width, height: spec.board.height, layers: spec.board.layers },
    rules: spec.rules,
    powers,
    blocks: blocks.map(b => ({ id: b.id, title: b.title, description: b.description, parts: b.parts })),
    parts,
    sch: { place: schLayout.place, wires, flags, frames: schLayout.frames },
    pcb: { place: pcbLayout.place, tracks: routed.tracks, vias: routed.vias },
    bom,
    meta: {
      schemaVersion: spec.schemaVersion,
      requirements: spec.requirements,
      formulas: expanded.formulas,
      acceptance: spec.acceptance,
      locks: spec.locks,
      blockLayout: pcbLayout.blockInfo,
      footprints,
    },
  };
  if (outDir) {
    if (fs.existsSync(outDir) && fs.readdirSync(outDir).length) throw new Error('输出目录非空，请指定新目录：' + outDir);
    fs.mkdirSync(outDir, { recursive: true });
    writeJson(path.join(outDir, 'design.json'), design);
    writeJson(path.join(outDir, 'route-report.json'), {
      netStats: routed.netStats,
      failures: routed.failures,
      tracks: routed.tracks.length,
      vias: routed.vias.length,
    });
    writeJson(path.join(outDir, 'validation-report.json'), validation);
    const csv = [
      'Designators,Quantity,Value,Device,LCSC',
      ...bom.map(r => [r.designators, r.quantity, r.value, r.device, r.lcsc].map(v => /[",\n]/.test(String(v)) ? `"${String(v).replace(/"/g, '""')}"` : String(v)).join(',')),
    ].join('\n') + '\n';
    fs.writeFileSync(path.join(outDir, 'bom.csv'), csv, 'utf8');
  }
  return { spec, expanded, design, route: routed, geometry, validation };
}
