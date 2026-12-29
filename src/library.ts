// Resolve WishBoard system-library parts through the official lceda-pro API and
// persist a deterministic geometry cache (symbol pins, footprint pads, cutouts).
import fs from 'node:fs';
import path from 'node:path';
import { SYSTEM_PARTS } from './blocks.js';
import { closeSession, invoke, openBlank } from './eprj3.js';
import { parseGeometry } from './geometry.js';
import { ROOT } from './util.js';

export const GEOMETRY_CACHE = path.join(ROOT, 'src', 'geometry-cache.json');

const REFRESH_SCRIPT = `
async function waitLib() {
  for (let i = 0; i < 120; i++) {
    try {
      const sys = await eda.lib_LibrariesList.getSystemLibraryUuid();
      if (sys) return sys;
    } catch (e) {}
    await new Promise(r => setTimeout(r, 500));
  }
  return null;
}
function bbox(b) {
  if (!b) return null;
  return { x1: b.minX, y1: b.minY, x2: b.maxX, y2: b.maxY };
}
function parseCutouts(src) {
  const out = [];
  if (!src || !src.trim()) throw new Error('footprint source unavailable');
  for (const line of String(src).split(/\\r?\\n/)) {
    const bar = line.indexOf('||');
    if (!line.trim()) continue;
    if (bar < 0) throw new Error('invalid footprint record');
    let head, tail;
    try {
      head = JSON.parse(line.slice(0, bar));
      tail = JSON.parse(line.slice(bar + 2).replace(/\\|\\s*$/, ''));
    } catch (e) { throw new Error('malformed footprint record'); }
    // Non-plated holes / cutouts live on the multi-layer (12) as FILL shapes.
    if (head.type !== 'FILL' || tail.layerId !== 12) continue;
    if (!Array.isArray(tail.path) || !tail.path.length) throw new Error('missing cutout path');
    for (const item of tail.path) {
      if (!Array.isArray(item) || !item.length) throw new Error('missing cutout geometry');
      if (item[0] === 'CIRCLE' && item.length >= 4) {
        out.push({ kind: 'circle', x: item[1], y: item[2], r: item[3] });
      } else throw new Error('unsupported cutout shape');
    }
  }
  return out;
}
function padLayer(layerIds) {
  if (Array.isArray(layerIds)) {
    if (layerIds.length === 1 && [1, 2, 12].includes(layerIds[0])) return layerIds[0];
    if (layerIds.includes(1) && layerIds.includes(2)) return 12;
  }
  throw new Error('unknown pad layer');
}
const sys = await waitLib();
if (!sys) return { error: 'system library unavailable' };
const out = {};
for (const lcsc of __CLI__.args.lcscIds) {
  try {
    const raw = await eda.lib_Device.getByLcscIds(lcsc, sys);
    const dev = Array.isArray(raw) ? raw[0] : raw;
    if (!dev) { out[lcsc] = { error: 'not found in system library' }; continue; }
    const sym = await eda.lib_Symbol.getGeometry(dev.symbolUuid, sys);
    const fp = await eda.lib_Footprint.getGeometry(dev.footprintUuid, sys);
    const src = await eda.lib_Footprint.getDocumentSource(dev.footprintUuid, sys);
    if (!sym) { out[lcsc] = { error: 'symbol geometry unavailable' }; continue; }
    if (!fp) { out[lcsc] = { error: 'footprint geometry unavailable' }; continue; }
    out[lcsc] = {
      lcsc,
      deviceName: dev.name,
      uuid: dev.uuid,
      symbolName: dev.symbolName || dev.name,
      footprintName: dev.footprintName || dev.name,
      symbol: {
        uuid: dev.symbolUuid,
        libraryUuid: sys,
        bbox: bbox(sym.fullBBox),
        fullBBox: bbox(sym.fullBBox),
        bodyBBox: bbox(sym.bodyBBox),
        pins: (sym.pins || []).map(p => ({
          num: String(p.pinNumber),
          name: p.pinName,
          x: p.x,
          y: p.y,
          rotation: p.rotation,
          side: String(p.side || '').toLowerCase(),
          length: p.length,
          direction: p.direction,
        })),
      },
      footprint: {
        uuid: dev.footprintUuid,
        libraryUuid: sys,
        bbox: bbox(fp.fullBBox),
        bodyBBox: bbox(fp.bodyBBox),
        pads: (fp.pads || []).map(p => ({
          num: String(p.padNumber),
          padId: p.padId,
          x: p.x,
          y: p.y,
          width: p.width,
          height: p.height,
          rotation: p.rotation,
          shape: p.shape,
          layer: padLayer(p.layerIds),
          layerIds: p.layerIds,
          plated: p.plated,
          holeType: p.holeType || null,
          holeDiameter: p.holeDiameter || null,
        })),
        cutouts: parseCutouts(src),
      },
    };
  } catch (e) {
    out[lcsc] = { error: String((e && e.message) || e) };
  }
}
return out;
`;

export function collectLcscIds() {
  return [...new Set(Object.values(SYSTEM_PARTS).map(p => p.lcsc).filter(Boolean))].sort();
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

export function refreshLibrary({ timeout = 300000 } = {}) {
  const ids = collectLcscIds();
  const open = openBlank();
  const session = open.sessionId;
  let raw: unknown;
  try {
    raw = invoke(session, REFRESH_SCRIPT, { lcscIds: ids }, { timeout });
  } finally {
    closeSession(session);
  }
  if (!isRecord(raw)) throw new Error(`library refresh failed: ${raw}`);
  if (raw.error) throw new Error(`library refresh failed: ${raw.error}`);
  const entries: Record<string, unknown> = {};
  const problems: string[] = [];
  for (const id of ids) {
    const entry = raw[id];
    if (!isRecord(entry)) problems.push(`${id}: missing`);
    else if (entry.error) problems.push(`${id}: ${entry.error}`);
    else entries[id] = entry;
  }
  if (problems.length) throw new Error(`library refresh incomplete:\n${problems.join('\n')}`);
  const cache = parseGeometry(entries);
  fs.mkdirSync(path.dirname(GEOMETRY_CACHE), { recursive: true });
  const tmp = `${GEOMETRY_CACHE}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(cache, null, 2) + '\n', 'utf8');
  fs.renameSync(tmp, GEOMETRY_CACHE);
  const cutouts: Record<string, number> = {};
  for (const id of ids) {
    const count = cache[id].footprint.cutouts.length;
    if (count) cutouts[id] = count;
  }
  return { cachePath: GEOMETRY_CACHE, count: ids.length, cutouts };
}
