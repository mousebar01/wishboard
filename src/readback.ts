import { isRecord } from './util.js';
import type { compileDesign } from './compiler.js';

type Design = ReturnType<typeof compileDesign>['design'];
export type Fields = Record<string, unknown>;
export type DrcItem = Fields & { path: string };
export interface DrcResult {
  pass: boolean;
  count: number | null;
  items: DrcItem[];
  error?: string;
}
export interface NetlistResult {
  parsed: boolean;
  pass: boolean;
  mismatches: Fields[];
  missingComponents: string[];
  file?: { name: unknown; size: unknown };
  error?: unknown;
}

function fields(value: unknown): Fields {
  return isRecord(value) ? value : {};
}
function list(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

const NC_RE = /^(NC|DNC\d*|N\/C)$/i;
export const isNC = (net: unknown) => !net || NC_RE.test(String(net));

/** Recursively flatten official client DRC grouped output into leaf violation records. */
export function flattenDrc(result: unknown): DrcResult {
  if (!Array.isArray(result)) return { pass: false, count: null, items: [], error: 'missing verbose DRC result' };
  let incomplete = false;
  const items: DrcItem[] = [];
  const walk = (node: unknown, trail: string[]) => {
    if (!isRecord(node)) { incomplete = true; return; }
    if ('list' in node) {
      if (!Array.isArray(node.list) || !node.list.length || typeof node.name !== 'string' || !node.name.trim()) { incomplete = true; return; }
      const next = [...trail, node.name];
      for (const child of node.list) walk(child, next);
      return;
    }
    if (!Object.keys(node).length || (node.type === 'warn' && (typeof node.rule !== 'string' || !node.rule.trim()))) incomplete = true;
    items.push({ ...node, path: trail.join(' / ') });
  };
  for (const node of result) walk(node, []);
  if (incomplete) return { pass: false, count: null, items, error: 'incomplete DRC group' };
  return { pass: items.length === 0, count: items.length, items };
}

export function summarizeSchDrc(result: unknown): DrcResult & {
  errors: number | null; warnings: number | null; errorItems: DrcItem[]; warningItems: DrcItem[];
} {
  const flat = flattenDrc(result);
  if (flat.error) return { ...flat, errors: null, warnings: null, errorItems: [], warningItems: [] };
  const warningItems = flat.items.filter(it => it.type === 'warn');
  const errorItems = flat.items.filter(it => it.type !== 'warn');
  return {
    pass: errorItems.length === 0,
    count: flat.count,
    errors: errorItems.length,
    warnings: warningItems.length,
    errorItems,
    warningItems,
    items: flat.items,
  };
}

function normRotation(deg: unknown) {
  let r = Number(deg) || 0;
  r = ((r % 360) + 360) % 360;
  if (Math.abs(r - 360) < 1e-6) r = 0;
  return Math.round(r * 1000) / 1000;
}

function trackLengthsFromDesign(design: Design) {
  const out: Record<string, number> = {};
  for (const t of design.pcb.tracks || []) {
    let len = 0;
    for (let i = 0; i + 1 < t.points.length; i++) {
      const a = t.points[i], b = t.points[i + 1];
      len += Math.hypot(b[0] - a[0], b[1] - a[1]);
    }
    const key = `${t.net}|${t.layer}`;
    out[key] = (out[key] || 0) + len;
  }
  return out;
}

function expectedPins(part: Design['parts'][number]) {
  const out: Record<string, string> = {};
  for (const [pin, net] of Object.entries(part.pins || {})) out[String(pin)] = isNC(net) ? '' : String(net);
  return out;
}

export function compareReadback(design: Design, rawReload: unknown) {
  const reload = fields(rawReload);
  const tracks = fields(reload.tracks);
  const vias = fields(reload.vias);
  const outlineCount = fields(reload.outline).count;
  const checks = fields(reload.checks);
  // --- components: identity, placement, pad nets ---
  const actualByRef = new Map<string, Fields>();
  const compMismatches = [];
  for (const component of list(reload.components)) {
    const c = fields(component);
    if (typeof c.ref !== 'string' || !c.ref.trim() || actualByRef.has(c.ref)) {
      compMismatches.push({ ref: c.ref, error: 'missing or duplicate designator' });
      continue;
    }
    actualByRef.set(c.ref, c);
  }
  for (const part of design.parts) {
    const exp = design.pcb.place[part.id];
    const got = actualByRef.get(part.id);
    if (!got) { compMismatches.push({ ref: part.id, error: 'component missing after reload' }); continue; }
    if (![got.x, got.y, got.rotation].every(Number.isFinite)) compMismatches.push({ ref: part.id, error: 'missing placement data' });
    if (Math.abs(Number(got.x) - exp[0]) > 0.05 || Math.abs(Number(got.y) - exp[1]) > 0.05) {
      compMismatches.push({ ref: part.id, error: 'position mismatch', expected: [exp[0], exp[1]], actual: [got.x, got.y] });
    }
    if (Math.abs(normRotation(got.rotation) - normRotation(exp[2] || 0)) > 0.01) {
      compMismatches.push({ ref: part.id, error: 'rotation mismatch', expected: exp[2] || 0, actual: got.rotation });
    }
    const pads = new Map<string, string>();
    for (const pad of list(got.pads)) {
      const p = fields(pad);
      const pin = String(p.num ?? '');
      if (!pin || typeof p.net !== 'string' || (pads.has(pin) && pads.get(pin) !== p.net)) {
        compMismatches.push({ ref: part.id, pin, error: 'invalid or conflicting pad data' });
        continue;
      }
      pads.set(pin, p.net);
    }
    const expPins = expectedPins(part);
    for (const [pin, expNet] of Object.entries(expPins)) {
      if (!pads.has(pin)) { compMismatches.push({ ref: part.id, pin, error: 'pad missing' }); continue; }
      const actNet = pads.get(pin);
      if (actNet !== expNet) compMismatches.push({ ref: part.id, pin, error: 'pad net mismatch', expected: expNet, actual: actNet });
    }
    for (const [pin, net] of pads) {
      if (net && !(pin in expPins)) compMismatches.push({ ref: part.id, pin, error: 'unexpected net on pad', net });
    }
  }
  const extraComponents = [...actualByRef.keys()].filter(ref => !design.parts.some(p => p.id === ref));

  // --- tracks: per net+layer total copper length ---
  const expTracks = trackLengthsFromDesign(design);
  const actTracks: Record<string, number> = {};
  const trackMismatches = [];
  const rows = tracks.lengthByNetLayer;
  let trackCount = 0;
  for (const [key, row] of Object.entries(fields(rows))) {
    if (!key.split('|')[0].trim() || !isRecord(row) ||
        typeof row.count !== 'number' || !Number.isSafeInteger(row.count) || row.count <= 0 ||
        typeof row.length !== 'number' || !Number.isFinite(row.length) || row.length <= 0) {
      trackMismatches.push({ key, error: 'invalid track data' });
      continue;
    }
    trackCount += row.count;
    actTracks[key] = row.length;
  }
  if (!isRecord(rows) || trackCount !== tracks.count) trackMismatches.push({ error: 'missing or inconsistent track summary' });
  const trackKeys = new Set([...Object.keys(expTracks), ...Object.keys(actTracks)]);
  for (const key of [...trackKeys].sort()) {
    const exp = expTracks[key] || 0;
    const act = actTracks[key];
    // The official client absorbs track stubs that fall completely inside a pad; allow a
    // small per-key delta. Official DRC connectivity remains authoritative.
    const tol = Math.max(1.5, Math.abs(exp) * 0.005);
    if (!Number.isFinite(act) || !(key in expTracks) || Math.abs(exp - act) > tol) trackMismatches.push({ key, expected: Math.round(exp * 1000) / 1000, actual: Math.round(act * 1000) / 1000 });
  }

  // --- vias: per-net count ---
  const expVias: Record<string, number> = {};
  for (const v of design.pcb.vias || []) expVias[v.net] = (expVias[v.net] || 0) + 1;
  const actVias = isRecord(vias.byNet) ? vias.byNet : null;
  const viaMismatches = [];
  if (!actVias || vias.count !== (design.pcb.vias || []).length) viaMismatches.push({ error: 'missing or inconsistent via summary' });
  for (const net of new Set([...Object.keys(expVias), ...Object.keys(actVias || {})])) {
    const exp = expVias[net] || 0, act = actVias?.[net];
    if (!net.trim() || !exp || exp !== act) viaMismatches.push({ net, expected: exp, actual: act });
  }

  // --- netlist: every design pin's net matches the exported JLCEDA netlist ---
  const netlist: NetlistResult = { parsed: false, pass: false, mismatches: [], missingComponents: [] };
  const file = fields(checks.netlistFile);
  if (!checks.netlistError && typeof file.text === 'string' && file.text) {
    let raw: unknown;
    try { raw = JSON.parse(file.text); } catch (e) { netlist.error = 'netlist JSON parse failed'; }
    if (isRecord(raw)) {
      netlist.parsed = true;
      netlist.file = { name: file.name, size: file.size };
      const byDesignator = new Map<string, Fields>();
      for (const value of Object.values(fields(raw.components))) {
        const comp = fields(value);
        const des = fields(comp.props).Designator;
        if (typeof des !== 'string' || !des.trim() || byDesignator.has(des)) {
          netlist.mismatches.push({ ref: des, error: 'missing or duplicate designator' });
          continue;
        }
        byDesignator.set(des, comp);
      }
      const expectedRefs = new Set(design.parts.map(part => part.id));
      for (const part of design.parts) {
        const comp = byDesignator.get(part.id);
        if (!comp) { netlist.missingComponents.push(part.id); continue; }
        const pins = fields(comp.pinInfoMap);
        const expPins = expectedPins(part);
        for (const [pin, expNet] of Object.entries(expPins)) {
          const row = pins[pin];
          if (!isRecord(row)) { netlist.mismatches.push({ ref: part.id, pin, error: 'pin missing from netlist', expected: expNet }); continue; }
          const actNet = row.net;
          if (actNet !== expNet) netlist.mismatches.push({ ref: part.id, pin, expected: expNet, actual: actNet });
        }
        for (const [pin, row] of Object.entries(pins)) {
          if (!Object.hasOwn(expPins, pin)) {
            netlist.mismatches.push({ ref: part.id, pin, error: 'unexpected pin in netlist', actual: isRecord(row) ? row.net : row });
          }
        }
      }
      for (const ref of byDesignator.keys()) {
        if (!expectedRefs.has(ref)) netlist.mismatches.push({ ref, error: 'unexpected component in netlist' });
      }
      netlist.pass = netlist.mismatches.length === 0 && netlist.missingComponents.length === 0;
    }
  } else {
    netlist.error = checks.netlistError || 'netlist unavailable';
  }

  return {
    components: {
      pass: compMismatches.length === 0 && extraComponents.length === 0,
      expected: design.parts.length,
      actual: actualByRef.size,
      mismatches: compMismatches,
      extraComponents,
    },
    tracks: {
      pass: trackMismatches.length === 0,
      note: 'tolerance allows sub-pad stub absorption; DRC connectivity is authoritative',
      expectedLengthByNetLayer: expTracks,
      actualLengthByNetLayer: actTracks,
      mismatches: trackMismatches,
    },
    vias: {
      pass: viaMismatches.length === 0,
      expectedByNet: expVias,
      actualByNet: actVias,
      mismatches: viaMismatches,
    },
    outline: {
      pass: typeof outlineCount === 'number' && Number.isSafeInteger(outlineCount) && outlineCount > 0,
      boardOutlinePrimitives: outlineCount ?? null,
    },
    netlist,
  };
}
