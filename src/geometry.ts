import { isRecord } from './util.js';

export type Point = [x: number, y: number];
export type Placement = [x: number, y: number, rotation: number];
export type BBox = { x1: number; y1: number; x2: number; y2: number };
export type Cutout = { kind: 'circle'; x: number; y: number; r: number };

type Pin = { num: string; name: string; x: number; y: number; side: string };
type Pad = {
  num: string; x: number; y: number; width: number; height: number;
  rotation: number; layer: 1 | 2 | 12; shape: string;
};
export interface GeometryEntry {
  lcsc: string;
  deviceName: string;
  symbol: { bbox: BBox; fullBBox: BBox; pins: Pin[] };
  footprint: { bbox: BBox; pads: Pad[]; cutouts: Cutout[] };
}
export type Geometry = Record<string, GeometryEntry>;

function isBox(b: unknown): b is BBox {
  return isRecord(b) && typeof b.x1 === 'number' && typeof b.x2 === 'number' &&
    typeof b.y1 === 'number' && typeof b.y2 === 'number' &&
    [b.x1, b.x2, b.y1, b.y2].every(Number.isFinite) && b.x1 <= b.x2 && b.y1 <= b.y2;
}

function isEntry(value: unknown): value is GeometryEntry {
  if (!isRecord(value) || typeof value.lcsc !== 'string' || typeof value.deviceName !== 'string' || !value.deviceName) return false;
  const { symbol, footprint } = value;
  return isRecord(symbol) && isBox(symbol.bbox) && isBox(symbol.fullBBox) &&
    Array.isArray(symbol.pins) && symbol.pins.length > 0 && symbol.pins.every((pin: unknown) =>
      isRecord(pin) && typeof pin.num === 'string' && typeof pin.name === 'string' &&
      typeof pin.side === 'string' && Number.isFinite(pin.x) && Number.isFinite(pin.y)) &&
    isRecord(footprint) && isBox(footprint.bbox) && Array.isArray(footprint.pads) && footprint.pads.length > 0 &&
    footprint.pads.every((pad: unknown) => isRecord(pad) && typeof pad.num === 'string' &&
      typeof pad.shape === 'string' && (pad.layer === 1 || pad.layer === 2 || pad.layer === 12) &&
      [pad.x, pad.y, pad.width, pad.height, pad.rotation].every(Number.isFinite) &&
      typeof pad.width === 'number' && pad.width > 0 && typeof pad.height === 'number' && pad.height > 0) &&
    Array.isArray(footprint.cutouts) && footprint.cutouts.every((cut: unknown) => isRecord(cut) &&
      cut.kind === 'circle' && [cut.x, cut.y, cut.r].every(Number.isFinite) && typeof cut.r === 'number' && cut.r > 0);
}

export function parseGeometry(raw: unknown): Geometry {
  if (!isRecord(raw) || !Object.keys(raw).length) throw new Error('empty geometry cache');
  const entries: Geometry = {};
  for (const [id, entry] of Object.entries(raw)) {
    if (!/^C\d+$/.test(id) || !isEntry(entry) || entry.lcsc !== id) throw new Error(`invalid geometry for ${id}`);
    entries[id] = entry;
  }
  return entries;
}
