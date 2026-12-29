// Deterministic two-layer Manhattan grid router for WishBoard.
// Routes every multi-pad net with A* on a 10 mil grid, allowing vias
// (26/12 mil) between TOP and BOTTOM. AABB-based obstacle inflation is
// deliberately conservative; the official local DRC remains the verifier.

import type { Cutout, Point } from './geometry.js';

type Box = { x1: number; y1: number; x2: number; y2: number };
export type Obstacle = Cutout | ({ kind: 'rect' } & Box);
export type RouterPad = {
  boardAt: Point;
  num: string | number;
  width: number;
  height: number;
  layer: number;
  angle?: number;
  net: string;
};
export type Footprint = { ref: string; pads: RouterPad[]; cutouts: Obstacle[] };
type RouteOptions = {
  board: { width: number; height: number };
  footprints: Footprint[];
  rules?: Partial<{ trackWidth: number; clearance: number; edgeClearance: number }>;
  netOrder?: string[] | null;
  layerBias?: Record<string, number>;
};
type HeapEntry = [priority: number, state: number];
type EscapeDebug = { reason?: string };
type PlacedPad = RouterPad & { ref: string; layers: number[]; box: ReturnType<typeof padAabb> };

const PITCH = 10;
const VIA_DIAMETER = 26;
const VIA_DRILL = 12;

function fail(msg: string): never {
  throw Object.assign(new Error(msg), { code: 'ROUTE_FAILED' });
}

class MinHeap {
  private readonly a: HeapEntry[] = [];
  get size() { return this.a.length; }
  push(item: HeapEntry) {
    const a = this.a; let i = a.length; a.push(item);
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (a[p][0] <= item[0]) break;
      a[i] = a[p]; i = p;
    }
    a[i] = item;
  }
  pop() {
    const a = this.a; const top = a[0]; const last = a.pop();
    if (a.length && last) {
      let i = 0;
      while (true) {
        let c = 2 * i + 1;
        if (c >= a.length) break;
        if (c + 1 < a.length && a[c + 1][0] < a[c][0]) c++;
        if (a[c][0] >= last[0]) break;
        a[i] = a[c]; i = c;
      }
      a[i] = last;
    }
    return top;
  }
}

function simplify(points: Point[]) {
  const out: Point[] = [];
  for (const p of points) {
    if (out.length && out[out.length - 1][0] === p[0] && out[out.length - 1][1] === p[1]) continue;
    out.push([p[0], p[1]]);
  }
  const res: Point[] = [];
  for (const p of out) {
    while (res.length >= 2) {
      const a = res[res.length - 2], b = res[res.length - 1];
      const cross = (b[0] - a[0]) * (p[1] - b[1]) - (b[1] - a[1]) * (p[0] - b[0]);
      if (cross !== 0) break;
      // same line: only pop if continuing in the same direction (or overlapping)
      res.pop();
    }
    res.push(p);
  }
  return res;
}

function padAabb(pad: RouterPad) {
  const angle = ((pad.angle || 0) % 180 + 180) % 180;
  const rad = angle * Math.PI / 180;
  const c = Math.abs(Math.cos(rad)), s = Math.abs(Math.sin(rad));
  const w = pad.width || 0, h = pad.height || 0;
  const hx = c * w / 2 + s * h / 2;
  const hy = s * w / 2 + c * h / 2;
  const [x, y] = pad.boardAt;
  return { x1: x - hx, y1: y - hy, x2: x + hx, y2: y + hy, cx: x, cy: y };
}

function padLayerSet(pad: RouterPad) {
  const l = pad.layer;
  if (l === 1) return [0];
  if (l === 2) return [1];
  return [0, 1]; // through-hole / multi-layer
}

export function routeBoard({ board, footprints, rules = {}, netOrder = null, layerBias = {} }: RouteOptions) {
  const W = board.width, H = board.height;
  const trackWidth = rules.trackWidth || 10;
  const clearance = rules.clearance || 10;
  const edge = rules.edgeClearance || 12;
  const pitch = PITCH;
  const nx = Math.floor(W / pitch) + 1;
  const ny = Math.floor(H / pitch) + 1;
  const cells = nx * ny;
  if (cells > 1_000_000) fail('routing grid exceeds 1,000,000 cells per layer');
  const minI = Math.max(0, Math.ceil((edge + trackWidth / 2 + 2) / pitch));
  const maxI = Math.min(nx - 1, Math.floor((W - edge - trackWidth / 2 - 2) / pitch));
  const minJ = Math.max(0, Math.ceil((edge + trackWidth / 2 + 2) / pitch));
  const maxJ = Math.min(ny - 1, Math.floor((H - edge - trackWidth / 2 - 2) / pitch));
  if (maxI <= minI || maxJ <= minJ) fail('board too small for routing grid');
  const viaEdge = edge + VIA_DIAMETER / 2 + 8;
  const viaMinI = Math.ceil(viaEdge / pitch), viaMaxI = Math.floor((W - viaEdge) / pitch);
  const viaMinJ = Math.ceil(viaEdge / pitch), viaMaxJ = Math.floor((H - viaEdge) / pitch);

  const idx = (i: number, j: number) => j * nx + i;
  const inBounds = (i: number, j: number) => i >= minI && i <= maxI && j >= minJ && j <= maxJ;

  // Collect pads by net.
  const allPads: PlacedPad[] = [];
  for (const fp of footprints || []) {
    for (const p of fp.pads || []) {
      const net = p.net || '';
      const layers = padLayerSet(p);
      const box = padAabb(p);
      const isNC = !net || /^(NC|DNC\d*|N\/C)$/i.test(net);
      allPads.push({ ...p, net: isNC ? '__NC__' : net, layers, box, ref: fp.ref });
    }
  }
  // Non-plated holes / cutouts from footprints are obstacles on every layer.
  const cutouts: Obstacle[] = [];
  for (const fp of footprints || []) for (const c of fp.cutouts || []) cutouts.push(c);
  const cutInflate = trackWidth / 2 + clearance + 2;
  const cutViaInflate = VIA_DIAMETER / 2 + clearance + 2;
  const cutBlock = [new Uint8Array(cells), new Uint8Array(cells)];
  const cutViaBlock = new Uint8Array(cells);
  if (cutouts.length) {
    const markCutout = (c: Obstacle, inflate: number, mark: (id: number) => void) => {
      if (c.kind === 'circle') {
        const rad = c.r + inflate;
        const i1 = Math.max(0, Math.floor((c.x - rad) / pitch)), i2 = Math.min(nx - 1, Math.ceil((c.x + rad) / pitch));
        const j1 = Math.max(0, Math.floor((c.y - rad) / pitch)), j2 = Math.min(ny - 1, Math.ceil((c.y + rad) / pitch));
        for (let j = j1; j <= j2; j++) for (let i = i1; i <= i2; i++) {
          const dx = i * pitch - c.x, dy = j * pitch - c.y;
          if (dx * dx + dy * dy <= rad * rad) mark(idx(i, j));
        }
      } else {
        const i1 = Math.max(0, Math.ceil((c.x1 - inflate) / pitch)), i2 = Math.min(nx - 1, Math.floor((c.x2 + inflate) / pitch));
        const j1 = Math.max(0, Math.ceil((c.y1 - inflate) / pitch)), j2 = Math.min(ny - 1, Math.floor((c.y2 + inflate) / pitch));
        for (let j = j1; j <= j2; j++) for (let i = i1; i <= i2; i++) mark(idx(i, j));
      }
    };
    for (const c of cutouts) {
      // Extra half-grid safety keeps A* segments (which connect cell centres) clear.
      const safe = cutInflate + pitch / 2;
      markCutout(c, safe, (id) => { cutBlock[0][id] = 1; cutBlock[1][id] = 1; });
      markCutout(c, cutViaInflate + pitch / 2, (id) => { cutViaBlock[id] = 1; });
    }
  }
  const hitsCutout = (layer: number, x: number, y: number) => {
    for (const c of cutouts) {
      if (c.kind === 'circle') {
        const dx = x - c.x, dy = y - c.y, rad = c.r + cutInflate;
        if (dx * dx + dy * dy <= rad * rad) return true;
      } else if (x >= c.x1 - cutInflate && x <= c.x2 + cutInflate && y >= c.y1 - cutInflate && y <= c.y2 + cutInflate) {
        return true;
      }
    }
    return false;
  };

  const netPads = new Map<string, PlacedPad[]>();
  for (const p of allPads) {
    if (p.net === '__NC__') continue;
    const group = netPads.get(p.net);
    if (group) group.push(p);
    else netPads.set(p.net, [p]);
  }
  const multiNets = [...netPads.entries()].filter(([, ps]) => ps.length >= 2).map(([n]) => n);
  if (multiNets.length > 30) fail(`too many nets for the 30-bit occupancy mask (${multiNets.length})`);
  const bitOf = new Map<string, number>();
  multiNets.forEach((n, i) => bitOf.set(n, (1 << i) >>> 0));

  // Occupancy bitmasks per layer: bits of nets that already own copper near a cell.
  const occ = [new Uint32Array(cells), new Uint32Array(cells)];
  const viaBlock = new Uint32Array(cells); // other-net via keepout (both layers)

  const markRadius = (layer: number, i: number, j: number, r: number, bit: number) => {
    const arr = occ[layer];
    for (let dj = -r; dj <= r; dj++) {
      const jj = j + dj; if (jj < 0 || jj >= ny) continue;
      for (let di = -r; di <= r; di++) {
        const ii = i + di; if (ii < 0 || ii >= nx) continue;
        arr[idx(ii, jj)] |= bit;
      }
    }
  };

  // Build per-net pad obstacle grids on demand (other-net pads only).
  const padBlockCache = new Map<string, Uint8Array[]>();
  function padBlocks(net: string) {
    const cached = padBlockCache.get(net);
    if (cached) return cached;
    const blocks = [new Uint8Array(cells), new Uint8Array(cells)];
    const inflate = trackWidth / 2 + clearance + 2;
    for (const p of allPads) {
      if (p.net === net) continue;
      const b = p.box;
      const x1 = b.x1 - inflate, y1 = b.y1 - inflate, x2 = b.x2 + inflate, y2 = b.y2 + inflate;
      const i1 = Math.max(0, Math.ceil(x1 / pitch)), i2 = Math.min(nx - 1, Math.floor(x2 / pitch));
      const j1 = Math.max(0, Math.ceil(y1 / pitch)), j2 = Math.min(ny - 1, Math.floor(y2 / pitch));
      for (const layer of p.layers) {
        const arr = blocks[layer];
        for (let j = j1; j <= j2; j++) for (let i = i1; i <= i2; i++) arr[idx(i, j)] = 1;
      }
    }
    padBlockCache.set(net, blocks);
    return blocks;
  }

  // Also block vias near other-net pads using a wider margin.
  const viaPadCache = new Map<string, Uint8Array>();
  function viaPadBlocks(net: string) {
    const cached = viaPadCache.get(net);
    if (cached) return cached;
    const arr = new Uint8Array(cells);
    const inflate = VIA_DIAMETER / 2 + clearance + 2;
    for (const p of allPads) {
      if (p.net === net) continue;
      const b = p.box;
      const x1 = b.x1 - inflate, y1 = b.y1 - inflate, x2 = b.x2 + inflate, y2 = b.y2 + inflate;
      const i1 = Math.max(0, Math.ceil(x1 / pitch)), i2 = Math.min(nx - 1, Math.floor(x2 / pitch));
      const j1 = Math.max(0, Math.ceil(y1 / pitch)), j2 = Math.min(ny - 1, Math.floor(y2 / pitch));
      for (let j = j1; j <= j2; j++) for (let i = i1; i <= i2; i++) arr[idx(i, j)] = 1;
    }
    viaPadCache.set(net, arr);
    return arr;
  }

  const order = netOrder || (() => {
    const list = [...multiNets];
    const span = (n: string) => {
      const ps = netPads.get(n) ?? [];
      let minx = Infinity, maxx = -Infinity, miny = Infinity, maxy = -Infinity;
      for (const p of ps) { minx = Math.min(minx, p.boardAt[0]); maxx = Math.max(maxx, p.boardAt[0]); miny = Math.min(miny, p.boardAt[1]); maxy = Math.max(maxy, p.boardAt[1]); }
      return (maxx - minx) + (maxy - miny);
    };
    return list.filter(n => n !== 'GND').sort((a, b) => span(b) - span(a) || a.localeCompare(b)).concat(list.includes('GND') ? ['GND'] : []);
  })();

  const tracks: { net: string; layer: number; width: number; points: Point[] }[] = [];
  const vias: { net: string; at: Point; diameter: number; drill: number }[] = [];
  const netStats: Record<string, { pads: number; routed: number }> = {};
  const failures = [];

  for (const net of order) {
    const bit = bitOf.get(net);
    if (bit === undefined) continue;
    if (process.env.WISHBOARD_DEBUG) console.error('[route]', net);
    const pads = netPads.get(net);
    if (!pads || pads.length < 2) continue;
    const otherBits = (0xffffffff ^ bit) >>> 0;
    const blocks = padBlocks(net);
    const viaBlocks = viaPadBlocks(net);
    const bias = layerBias[net] || 0; // 0 top, 1 bottom

    const passable = (layer: number, i: number, j: number, allowSameNet = true) => {
      if (!inBounds(i, j)) return false;
      const id = idx(i, j);
      if (cutBlock[layer][id]) return false;
      if (blocks[layer][id]) return false;
      const m = occ[layer][id] & otherBits;
      if (m) return false;
      return true;
    };
    const canVia = (i: number, j: number) => {
      if (i < viaMinI || i > viaMaxI || j < viaMinJ || j > viaMaxJ) return false;
      const id = idx(i, j);
      if (cutViaBlock[id]) return false;
      if (viaBlocks[id]) return false;
      if (!passable(0, i, j) || !passable(1, i, j)) return false;
      // keep existing tracks away from a new via (radius 3 cells = 30 mil)
      for (let dj = -3; dj <= 3; dj++) {
        const jj = j + dj; if (jj < minJ - 3 || jj > maxJ + 3) continue;
        for (let di = -3; di <= 3; di++) {
          const ii = i + di; if (ii < 0 || ii >= nx || jj < 0 || jj >= ny) continue;
          const id2 = idx(ii, jj);
          if (occ[0][id2] & otherBits) return false;
          if (occ[1][id2] & otherBits) return false;
        }
      }
      if (viaBlock[id] & otherBits) return false;
      return true;
    };

    // Escape search: connect each pad centre to a nearby grid node with an
    // L-shaped stub that is itself clear of other-net pads and existing copper.
    // Tight footprints (USB-C) need escapes further than the nearest grid cell.
    const margin = trackWidth / 2 + clearance + 0.1;
    const otherPadBoxes: (Box & { layers: number[] })[] = [];
    for (const p of allPads) {
      if (p.net === net) continue;
      otherPadBoxes.push({
        layers: p.layers,
        x1: p.box.x1 - margin, y1: p.box.y1 - margin,
        x2: p.box.x2 + margin, y2: p.box.y2 + margin,
      });
    }
    const segHitsBox = (a: Point, b: Point, box: Box) => {
      const minx = Math.min(a[0], b[0]), maxx = Math.max(a[0], b[0]);
      const miny = Math.min(a[1], b[1]), maxy = Math.max(a[1], b[1]);
      if (maxx < box.x1 || minx > box.x2 || maxy < box.y1 || miny > box.y2) return false;
      if (Math.abs(a[0] - b[0]) < 1e-9) return a[0] >= box.x1 && a[0] <= box.x2 && maxy >= box.y1 && miny <= box.y2;
      if (Math.abs(a[1] - b[1]) < 1e-9) return a[1] >= box.y1 && a[1] <= box.y2 && maxx >= box.x1 && minx <= box.x2;
      return true;
    };
    const pathClear = (pts: Point[], layer: number, dbg: EscapeDebug | null, ownBox: Box) => {
      const lim = edge + trackWidth / 2 + 2;
      for (let k = 0; k + 1 < pts.length; k++) {
        const a = pts[k], b = pts[k + 1];
        for (const box of otherPadBoxes) {
          if (!box.layers.includes(layer)) continue;
          if (segHitsBox(a, b, box)) { if (dbg) dbg.reason = 'padBox'; return false; }
        }
        const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
        const steps = Math.max(1, Math.ceil(len / 5));
        for (let st = 0; st <= steps; st++) {
          const x = a[0] + (b[0] - a[0]) * st / steps;
          const y = a[1] + (b[1] - a[1]) * st / steps;
          if (x < lim || y < lim || x > W - lim || y > H - lim) { if (dbg) dbg.reason = 'edge'; return false; }
          if (hitsCutout(layer, x, y)) { if (dbg) dbg.reason = 'cutout'; return false; }
          const ii = Math.round(x / pitch), jj = Math.round(y / pitch);
          if (ii < 0 || jj < 0 || ii >= nx || jj >= ny) return false;
          const inOwn = ownBox && x >= ownBox.x1 && x <= ownBox.x2 && y >= ownBox.y1 && y <= ownBox.y2;
          if (!inOwn) {
            const id = idx(ii, jj);
            if (occ[layer][id] & otherBits) { if (dbg) dbg.reason = 'occ'; return false; }
            if (viaBlock[id] & otherBits) { if (dbg) dbg.reason = 'via'; return false; }
          }
        }
      }
      return true;
    };
    const lPaths = (cx: number, cy: number, gx: number, gy: number) => [
      simplify([[cx, cy], [gx, cy], [gx, gy]]),
      simplify([[cx, cy], [cx, gy], [gx, gy]]),
    ];

    const padInfos = pads.map((p) => {
      const [px, py] = p.boardAt;
      const ci = Math.round(px / pitch), cj = Math.round(py / pitch);
      const maxR = 16;
      const cands = [];
      for (let dj = -maxR; dj <= maxR; dj++) {
        for (let di = -maxR; di <= maxR; di++) {
          const i = ci + di, j = cj + dj;
          if (!inBounds(i, j)) continue;
          const okLayers = p.layers.filter(l => passable(l, i, j));
          if (!okLayers.length) continue;
          const gx = i * pitch, gy = j * pitch;
          cands.push({ i, j, layers: okLayers, gx, gy, dist: Math.hypot(gx - px, gy - py) });
        }
      }
      cands.sort((a, b) => a.dist - b.dist);
      let tried = 0;
      for (const c of cands) {
        tried += 1;
        const escapePaths: Record<number, Point[]> = {};
        const layers = [];
        for (const l of c.layers) {
          for (const pts of lPaths(px, py, c.gx, c.gy)) {
            if (pathClear(pts, l, null, p.box)) { escapePaths[l] = pts; layers.push(l); break; }
          }
        }
        if (layers.length) {
          return { i: c.i, j: c.j, layers, escapePaths, pad: p, cx: px, cy: py, escapeX: c.gx, escapeY: c.gy };
        }
      }
      if (process.env.WISHBOARD_DEBUG) {
        const c0 = cands[0];
        for (const l of (c0 ? c0.layers : [])) {
          for (const pts of lPaths(px, py, c0.gx, c0.gy)) {
            const dbg: EscapeDebug = {};
            const ok = pathClear(pts, l, dbg, p.box);
            console.error('[escape-debug]', p.ref, p.num, 'cand', c0.i, c0.j, 'layer', l, 'pts', JSON.stringify(pts), 'ok', ok, 'reason', dbg.reason, 'occ208,121', occ[0][idx(208,121)], 'occ207,121', occ[0][idx(207,121)], 'via', viaBlock[idx(207,121)], 'bits', JSON.stringify([...bitOf.entries()]));
          }
        }
      }
      fail(`no free grid escape near pad ${p.ref}.${p.num} (net ${net}) at ${p.boardAt.map(v=>v.toFixed(1)).join(',')} (passable candidates: ${cands.length}, tried ${tried})`);
    });

    const treeStates = new Set<number>();
    const treeEdgesByLayer = [[], []]; // branch polylines already emitted
    let connectedPads = [];
    const addTrack = (layer: number, points: Point[]) => {
      const pts = simplify(points);
      if (pts.length < 2) return;
      tracks.push({ net, layer: layer + 1, width: trackWidth, points: pts });
    };

    // Start from pad 0 (largest pad / connector pad could be smarter; choose nearest to centroid).
    let cx0 = 0, cy0 = 0;
    for (const p of pads) { cx0 += p.boardAt[0]; cy0 += p.boardAt[1]; }
    cx0 /= pads.length; cy0 /= pads.length;
    padInfos.sort((a, b) => Math.hypot(a.cx - cx0, a.cy - cy0) - Math.hypot(b.cx - cx0, b.cy - cy0));
    const first = padInfos[0];
    const markPolyline = (layer: number, pts: Point[]) => {
      for (let k = 0; k + 1 < pts.length; k++) {
        const a = pts[k], b = pts[k + 1];
        const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
        const steps = Math.max(1, Math.ceil(len / 5));
        for (let st = 0; st <= steps; st++) {
          const x = a[0] + (b[0] - a[0]) * st / steps;
          const y = a[1] + (b[1] - a[1]) * st / steps;
          markRadius(layer, Math.round(x / pitch), Math.round(y / pitch), 1, bit);
        }
      }
    };
    for (const layer of first.layers) {
      treeStates.add(layer * cells + idx(first.i, first.j));
      addTrack(layer, first.escapePaths[layer]);
      markPolyline(layer, first.escapePaths[layer]);
    }
    connectedPads.push(first.pad);
    const remaining = padInfos.slice(1);

    while (remaining.length) {
      // choose next pad closest to current tree (Manhattan to any connected pad centre)
      let bestK = 0, bestD = Infinity;
      for (let k = 0; k < remaining.length; k++) {
        const rp = remaining[k];
        let d = Infinity;
        for (const cp of connectedPads) {
          const dd = Math.abs(rp.cx - cp.boardAt[0]) + Math.abs(rp.cy - cp.boardAt[1]);
          if (dd < d) d = dd;
        }
        if (d < bestD) { bestD = d; bestK = k; }
      }
      const target = remaining.splice(bestK, 1)[0];
      const targetStates = new Map<number, number>();
      for (const layer of target.layers) {
        const sid = layer * cells + idx(target.i, target.j);
        targetStates.set(sid, layer);
      }

      const N = 2 * cells;
      const parent = new Int32Array(N).fill(-1);
      const dist = new Float64Array(N).fill(Infinity);
      const heap = new MinHeap();
      const h = (i: number, j: number) => (Math.abs(i - target.i) + Math.abs(j - target.j)) * pitch;
      for (const sid of treeStates) {
        if (dist[sid] === 0) continue;
        dist[sid] = 0;
        const i = sid % cells % nx, j = Math.floor((sid % cells) / nx);
        heap.push([h(i, j), sid]);
      }
      let found = -1;
      while (heap.size) {
        const [f, sid] = heap.pop();
        const layer = Math.floor(sid / cells);
        const cell = sid % cells;
        const i = cell % nx, j = Math.floor(cell / nx);
        if (f > dist[sid] + h(i, j) + 1e-9) continue;
        if (targetStates.has(sid)) { found = sid; break; }
        const d0 = dist[sid];
        for (const [di, dj] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
          const ii = i + di, jj = j + dj;
          if (!passable(layer, ii, jj)) continue;
          const nid = layer * cells + idx(ii, jj);
          const step = pitch * (layer === bias ? 1 : 1 + bias);
          const nd = d0 + step;
          if (nd < dist[nid]) {
            dist[nid] = nd; parent[nid] = sid;
            heap.push([nd + h(ii, jj), nid]);
          }
        }
        if (canVia(i, j)) {
          const other = 1 - layer;
          const nid = other * cells + idx(i, j);
          const nd = d0 + 60 + (other === bias ? -2 : 2);
          if (nd < dist[nid]) {
            dist[nid] = nd; parent[nid] = sid;
            heap.push([nd + h(i, j), nid]);
          }
        }
      }
      if (found < 0) {
        failures.push({ net, pad: `${target.pad.ref}.${target.pad.num}`, reason: 'no path on grid' });
        continue;
      }
      // Reconstruct path states.
      const path = [];
      let cur = found;
      while (cur >= 0) { path.push(cur); if (parent[cur] === -2 || parent[cur] === -1) break; cur = parent[cur]; }
      path.reverse();
      const startState = path[0];
      const states = path;
      // Split into per-layer runs; record vias at layer changes.
      let runLayer = Math.floor(states[0] / cells);
      let runPoints: Point[] = [];
      const flushRun = () => {
        if (runPoints.length >= 2) addTrack(runLayer, simplify(runPoints));
        runPoints = [];
      };
      for (let k = 0; k < states.length; k++) {
        const s = states[k];
        const layer = Math.floor(s / cells);
        const cell = s % cells;
        const i = cell % nx, j = Math.floor(cell / nx);
        const x = i * pitch, y = j * pitch;
        if (layer !== runLayer) {
          // via at previous coordinate
          const prev = states[k - 1];
          const pcell = prev % cells;
          const pi = pcell % nx, pj = Math.floor(pcell / nx);
          vias.push({ net, at: [pi * pitch, pj * pitch], diameter: VIA_DIAMETER, drill: VIA_DRILL });
          flushRun();
          runLayer = layer;
          runPoints.push([pi * pitch, pj * pitch]);
          runPoints.push([x, y]);
        } else {
          runPoints.push([x, y]);
        }
      }
      // append target pad stub (escape -> pad centre)
      const stub = target.escapePaths[runLayer].slice().reverse();
      runPoints.push(...stub);
      markPolyline(runLayer, target.escapePaths[runLayer]);
      flushRun();

      // Mark occupancy along new path (radius 1 = 10 mil) and vias (radius 3).
      for (let k = 0; k + 1 < states.length; k++) {
        const s = states[k], s2 = states[k + 1];
        const layer = Math.floor(s / cells);
        if (Math.floor(s2 / cells) !== layer) continue;
        const cell = s % cells;
        const i = cell % nx, j = Math.floor(cell / nx);
        markRadius(layer, i, j, 1, bit);
      }
      for (let k = 0; k < states.length; k++) {
        const s = states[k];
        const layer = Math.floor(s / cells);
        const cell = s % cells;
        const i = cell % nx, j = Math.floor(cell / nx);
        treeStates.add(s);
        markRadius(layer, i, j, 1, bit);
      }
      for (let k = 0; k + 1 < states.length; k++) {
        const a = states[k], b = states[k + 1];
        if (Math.floor(a / cells) === Math.floor(b / cells)) continue;
        const cell = a % cells; const i = cell % nx, j = Math.floor(cell / nx);
        markRadius(0, i, j, 3, bit);
        markRadius(1, i, j, 3, bit);
        viaBlock[idx(i, j)] |= bit;
      }
      connectedPads.push(target.pad);
    }
    netStats[net] = { pads: pads.length, routed: connectedPads.length };
  }

  return { tracks, vias, netStats, failures };
}
