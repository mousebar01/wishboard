// JavaScript snippets executed inside the official lceda-pro editor command
// space via `lceda-pro invoke`. They use only documented eda.* APIs.

const PRELUDE = `
async function waitReady() { try { await eda.dmt_Project.waitForReady(); } catch (e) {} }
async function poll(fn, ok, ms) {
  const end = Date.now() + (ms || 20000);
  let v;
  while (Date.now() < end) {
    try { v = await fn(); if (ok(v)) return v; } catch (e) {}
    await new Promise(r => setTimeout(r, 400));
  }
  return v;
}
function target(docs, uuid) {
  if (docs?.length !== 1 || docs[0].uuid !== uuid) throw new Error('unexpected document: ' + uuid);
  return docs[0];
}
function errMsg(e) { return String((e && e.message) || e); }
`;

export const PHASE1_PLACE_SCHEMATIC = `${PRELUDE}
const plan = __CLI__.args.plan;
const out = { placed: [], wires: [], flags: [], nc: { marked: [], failed: [] }, errors: [] };
await waitReady();
const schs = await poll(() => eda.dmt_Schematic.getAllSchematicsInfo(), v => Array.isArray(v) && v.length);
const pages = await poll(() => eda.dmt_Schematic.getAllSchematicPagesInfo(), v => Array.isArray(v) && v.length);
const sch = target(schs, plan.target.sch), page = target(pages, plan.target.sheet);
const projectId = sch.parentProjectUuid;
await eda.dmt_EditorControl.openDocument(page.uuid);
await new Promise(r => setTimeout(r, 900));
let sys = null;
for (let i = 0; i < 15 && !sys; i++) {
  try { sys = await eda.lib_LibrariesList.getSystemLibraryUuid(); } catch (e) {}
  if (!sys) await new Promise(r => setTimeout(r, 500));
}
if (!sys) { out.errors.push({ step: 'library', error: 'system library uuid unavailable' }); return out; }
for (const p of plan.parts) {
  let res = null;
  try {
    res = await eda.sch_SourcePrimitiveComponent.add({
      projectId, schematicName: sch.name, pageName: page.name,
      libraryUuid: sys, name: p.device, x: p.x, y: p.y, designator: p.id, rotation: p.rotation || 0
    });
  } catch (e) { res = { ok: false, error: { message: errMsg(e) } }; }
  if (!res || res.ok === false) {
    out.errors.push({ ref: p.id, step: 'add', error: res && (res.error && (res.error.message || JSON.stringify(res.error)) || JSON.stringify(res)) });
  } else {
    out.placed.push({ ref: p.id, primitiveId: res.value && res.value.primitiveId, designator: res.value && res.value.designator });
  }
}
for (const w of plan.wires) {
  try {
    const r = await eda.sch_SourcePrimitiveWire.add({ projectId, schematicName: sch.name, pageName: page.name, line: w.points, net: w.net });
    out.wires.push({ net: w.net, ok: !!(r && r.ok !== false) });
    if (!r || r.ok === false) out.errors.push({ step: 'wire', net: w.net, error: r && r.error && (r.error.message || JSON.stringify(r.error)) });
  } catch (e) { out.errors.push({ step: 'wire', net: w.net, error: errMsg(e) }); }
}
for (const f of plan.flags) {
  try {
    const type = f.kind === 'down' ? 'Ground' : 'Power';
    const r = await eda.sch_SourcePrimitiveComponent.addNetFlag({ projectId, schematicName: sch.name, pageName: page.name, type, net: f.net, x: f.at[0], y: f.at[1], rotation: 0 });
    out.flags.push({ net: f.net, ok: !!(r && r.ok !== false) });
    if (!r || r.ok === false) out.errors.push({ step: 'flag', net: f.net, error: r && r.error && (r.error.message || JSON.stringify(r.error)) });
  } catch (e) { out.errors.push({ step: 'flag', net: f.net, error: errMsg(e) }); }
}
// Mark no-connect pins through the document API when available.
const ncParts = (plan.parts || []).filter(p => p.ncPins && p.ncPins.length);
if (ncParts.length) {
  try {
    await new Promise(r => setTimeout(r, 700));
    const comps = await poll(() => eda.sch_PrimitiveComponent.getAll(), v => Array.isArray(v) && v.length, 12000);
    const byDesignator = new Map();
    for (const c of comps || []) {
      const d = typeof c.getState_Designator === 'function' ? c.getState_Designator() : c.designator;
      if (d) byDesignator.set(String(d), c);
    }
    for (const item of ncParts) {
      const comp = byDesignator.get(item.id);
      const id = comp && (typeof comp.getState_PrimitiveId === 'function' ? comp.getState_PrimitiveId() : comp.primitiveId);
      if (!id) { out.nc.failed.push({ ref: item.id, error: 'component not found' }); continue; }
      let pins = [];
      try { pins = await eda.sch_PrimitiveComponent.getAllPinsByPrimitiveId(id) || []; } catch (e) { pins = []; }
      for (const num of item.ncPins) {
        const pin = pins.find(p => String(p.pinNumber !== undefined ? p.pinNumber : (typeof p.getState_PinNumber === 'function' ? p.getState_PinNumber() : '')) === String(num));
        const pinId = pin && (pin.primitiveId || pin.id);
        if (!pinId) { out.nc.failed.push({ ref: item.id, pin: num, error: 'pin not found' }); continue; }
        try { await eda.sch_PrimitivePin.modify(pinId, { noConnected: true }); out.nc.marked.push({ ref: item.id, pin: num }); }
        catch (e) { out.nc.failed.push({ ref: item.id, pin: num, error: errMsg(e) }); }
      }
    }
  } catch (e) { out.nc.failed.push({ ref: '*', error: errMsg(e) }); }
}
await new Promise(r => setTimeout(r, 800));
await eda.sch_Document.waitForAllDocsConsistent({ timeoutMs: 15000 });
await new Promise(r => setTimeout(r, 500));
out.saved = (await eda.sch_Document.save()) === true;
return out;
`;

export const PHASE2_PCB_WRITE = `${PRELUDE}
const plan = __CLI__.args.plan;
const out = { imported: false, placed: [], missing: [], tracks: { created: 0, errors: [] }, vias: { created: 0, errors: [] } };
await waitReady();
const schs = await poll(() => eda.dmt_Schematic.getAllSchematicsInfo(), v => Array.isArray(v) && v.length);
const pages = await poll(() => eda.dmt_Schematic.getAllSchematicPagesInfo(), v => Array.isArray(v) && v.length);
const pcbs = await poll(() => eda.dmt_Pcb.getAllPcbsInfo(), v => Array.isArray(v) && v.length);
const sch = target(schs, plan.target.sch), page = target(pages, plan.target.sheet), pcb = target(pcbs, plan.target.pcb);
const projectId = sch.parentProjectUuid;
await eda.dmt_EditorControl.openDocument(page.uuid);
await new Promise(r => setTimeout(r, 1000));
await eda.dmt_EditorControl.openDocument(pcb.uuid);
await new Promise(r => setTimeout(r, 1200));
try { out.imported = await eda.pcb_Document.importChanges(sch.uuid, true); }
catch (e) { out.importError = errMsg(e); }
const wanted = new Set(plan.parts.map(p => p.id));
let comps = [];
for (let i = 0; i < 40; i++) {
  try { comps = await eda.pcb_PrimitiveComponent.getAll() || []; } catch (e) { comps = []; }
  const have = new Set(comps.map(c => typeof c.getState_Designator === 'function' ? String(c.getState_Designator() || '') : '').filter(Boolean));
  if ([...wanted].every(r => have.has(r))) break;
  await new Promise(r => setTimeout(r, 500));
}
const byRef = new Map();
for (const c of comps) {
  const d = typeof c.getState_Designator === 'function' ? c.getState_Designator() : null;
  if (d) byRef.set(String(d), c);
}
for (const p of plan.parts) {
  const c = byRef.get(p.id);
  if (!c) { out.missing.push(p.id); continue; }
  const id = typeof c.getState_PrimitiveId === 'function' ? c.getState_PrimitiveId() : c.primitiveId;
  try {
    await eda.pcb_PrimitiveComponent.modify(id, { x: p.x, y: p.y, rotation: p.rotation || 0 });
    out.placed.push(p.id);
  } catch (e) { out.missing.push(p.id + ':' + errMsg(e)); }
}
await new Promise(r => setTimeout(r, 500));
// Board outline (BOARD_OUTLINE = 11) must be a polyline.
try {
  const poly = eda.pcb_MathPolygon.createPolygon(['R', 0, 0, plan.board.width, plan.board.height, 0, 0]);
  const outline = await eda.pcb_PrimitivePolyline.create('', 11, poly, 10, false);
  out.outline = !!(outline && (typeof outline.getState_PrimitiveId === 'function' ? outline.getState_PrimitiveId() : true));
} catch (e) { out.outlineError = errMsg(e); }
for (const t of plan.tracks) {
  for (let i = 0; i + 1 < t.points.length; i++) {
    const a = t.points[i], b = t.points[i + 1];
    if (Math.abs(a[0] - b[0]) < 1e-7 && Math.abs(a[1] - b[1]) < 1e-7) continue;
    try {
      const line = await eda.pcb_PrimitiveLine.create(t.net, t.layer, a[0], a[1], b[0], b[1], t.width);
      if (line && (typeof line.getState_PrimitiveId === 'function' ? line.getState_PrimitiveId() : true)) out.tracks.created++;
      else out.tracks.errors.push({ net: t.net, from: a, to: b, error: 'no primitive returned' });
    } catch (e) { out.tracks.errors.push({ net: t.net, from: a, to: b, error: errMsg(e) }); }
  }
}
for (const v of plan.vias) {
  try {
    const via = await eda.pcb_PrimitiveVia.create(v.net, v.at[0], v.at[1], v.drill, v.diameter);
    if (via && (typeof via.getState_PrimitiveId === 'function' ? via.getState_PrimitiveId() : true)) out.vias.created++;
    else out.vias.errors.push({ net: v.net, at: v.at, error: 'no primitive returned' });
  } catch (e) { out.vias.errors.push({ net: v.net, at: v.at, error: errMsg(e) }); }
}
await new Promise(r => setTimeout(r, 900));
out.pcbSaved = (await eda.pcb_Document.save()) === true;
return out;
`;

export const PHASE3_VERIFY_RELOAD = `${PRELUDE}
const plan = __CLI__.args.plan;
const out = {
  opened: false, docs: {},
  components: [],
  tracks: { count: 0, lengthByNetLayer: {} },
  vias: { count: 0, byNet: {} },
  outline: { count: 0 },
  checks: {},
  errors: [],
};
await waitReady();
const schs = await poll(() => eda.dmt_Schematic.getAllSchematicsInfo(), v => Array.isArray(v) && v.length);
const pages = await poll(() => eda.dmt_Schematic.getAllSchematicPagesInfo(), v => Array.isArray(v) && v.length);
const pcbs = await poll(() => eda.dmt_Pcb.getAllPcbsInfo(), v => Array.isArray(v) && v.length);
if (!schs || !schs.length || !pages || !pages.length || !pcbs || !pcbs.length) {
  out.errors.push({ step: 'reload', error: 'documents not available after reopen' });
  return out;
}
const sch = target(schs, plan.target.sch), page = target(pages, plan.target.sheet), pcb = target(pcbs, plan.target.pcb);
out.opened = true;
out.docs = { ids: [sch.uuid, page.uuid, pcb.uuid], schematic: sch.name, page: page.name, pcb: pcb.name };
await eda.dmt_EditorControl.openDocument(pcb.uuid).catch((e) => out.errors.push({ step: 'open-pcb', error: errMsg(e) }));
await new Promise(r => setTimeout(r, 1500));
let comps = [];
for (let i = 0; i < 30; i++) {
  try { comps = await eda.pcb_PrimitiveComponent.getAll() || []; } catch (e) { comps = []; }
  if (comps.length >= (plan.expectedParts || 0)) break;
  await new Promise(r => setTimeout(r, 500));
}
for (const c of comps) {
  const ref = typeof c.getState_Designator === 'function' ? c.getState_Designator() : c.designator;
  const id = typeof c.getState_PrimitiveId === 'function' ? c.getState_PrimitiveId() : c.primitiveId;
  let pads = [];
  try { pads = await eda.pcb_PrimitiveComponent.getAllPinsByPrimitiveId(id); }
  catch (e) { out.errors.push({ step: 'pads', ref, error: errMsg(e) }); }
  out.components.push({
    ref,
    x: typeof c.getState_X === 'function' ? c.getState_X() : c.x,
    y: typeof c.getState_Y === 'function' ? c.getState_Y() : c.y,
    rotation: typeof c.getState_Rotation === 'function' ? c.getState_Rotation() : c.rotation,
    pads: (pads || []).map(p => ({
      num: String((typeof p.getState_PadNumber === 'function' ? p.getState_PadNumber() : p.padNumber) || ''),
      net: typeof p.getState_Net === 'function' ? p.getState_Net() : p.net,
    })),
  });
}
try {
  const lines = await eda.pcb_PrimitiveLine.getAll();
  if (!Array.isArray(lines)) throw new Error('invalid track list');
  for (const l of lines) {
    const net = typeof l.getState_Net === 'function' ? l.getState_Net() : l.netName;
    const layer = typeof l.getState_Layer === 'function' ? l.getState_Layer() : l.layerId;
    const sx = typeof l.getState_StartX === 'function' ? l.getState_StartX() : l.startX;
    const sy = typeof l.getState_StartY === 'function' ? l.getState_StartY() : l.startY;
    const ex = typeof l.getState_EndX === 'function' ? l.getState_EndX() : l.endX;
    const ey = typeof l.getState_EndY === 'function' ? l.getState_EndY() : l.endY;
    if (typeof net !== 'string' || !net.trim() || ![sx, sy, ex, ey].every(Number.isFinite)) throw new Error('invalid track data');
    const key = net + '|' + layer;
    const row = out.tracks.lengthByNetLayer[key] || (out.tracks.lengthByNetLayer[key] = { count: 0, length: 0 });
    row.count += 1;
    row.length += Math.hypot(ex - sx, ey - sy);
    out.tracks.count += 1;
  }
} catch (e) { out.errors.push({ step: 'tracks', error: errMsg(e) }); }
try {
  const vias = await eda.pcb_PrimitiveVia.getAll();
  if (!Array.isArray(vias)) throw new Error('invalid via list');
  for (const v of vias) {
    const net = typeof v.getState_Net === 'function' ? v.getState_Net() : v.netName;
    if (typeof net !== 'string' || !net.trim()) throw new Error('invalid via net');
    out.vias.count += 1;
    out.vias.byNet[net] = (out.vias.byNet[net] || 0) + 1;
  }
} catch (e) { out.errors.push({ step: 'vias', error: errMsg(e) }); }
try {
  const polys = await eda.pcb_PrimitivePolyline.getAll() || [];
  for (const p of polys) {
    const layer = typeof p.getState_Layer === 'function' ? p.getState_Layer() : (p.layerId !== undefined ? p.layerId : p.layer);
    if (Number(layer) === 11) out.outline.count += 1;
  }
} catch (e) { out.errors.push({ step: 'outline', error: errMsg(e) }); }
try { out.checks.pcbDrc = await eda.pcb_Drc.check(true, false, true); }
catch (e) { out.checks.pcbDrcError = errMsg(e); }
await eda.dmt_EditorControl.openDocument(page.uuid);
await new Promise(r => setTimeout(r, 1500));
try { out.checks.schDrc = await eda.sch_Drc.check(true, false, true); }
catch (e) { out.checks.schDrcError = errMsg(e); }
try {
  const f = await eda.sch_ManufactureData.getNetlistFile('wishboard-netlist', 'JLCEDA');
  out.checks.netlistFile = f ? { name: f.name, size: f.size, text: await f.text() } : null;
} catch (e) { out.checks.netlistError = errMsg(e); }
return out;
`;
