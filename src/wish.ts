// Deterministic wish text -> WishSpec mapper for the v0.1 block library.
// It is a small rule-based planner (not an LLM): agents may also produce a
// WishSpec JSON directly, and the compiler/validator remains the authority.
import { normalizeSpec, SPEC_VERSION, type BlockSpec } from './spec.js';

const PRESETS = {
  full: {
    board: { width: 2800, height: 1700, layers: 2 },
    origins: { usb_c: [280, 900], charger: [1200, 1100], breath: [2050, 1100] },
  },
  charger: {
    board: { width: 2200, height: 1400, layers: 2 },
    origins: { usb_c: [350, 700], charger: [1200, 1000] },
  },
  led: {
    board: { width: 1600, height: 1000, layers: 2 },
    origins: { usb_c: [350, 500], led: [950, 500] },
  },
  usb: {
    board: { width: 1200, height: 800, layers: 2 },
    origins: { usb_c: [400, 400] },
  },
};

function detect(wish: string) {
  const t = String(wish || '');
  const has555 = /555/.test(t);
  const hasBreath = /呼吸/.test(t);
  const hasLed = /led|指示灯|灯/i.test(t);
  const hasBattery = /锂电|锂离子|电池|18650|li-?ion|battery/i.test(t);
  const hasCharger = /充电|charger|tp4056/i.test(t);
  const hasUsbC = /type-?c|typec|usb-?c|usb\s*c/i.test(t);
  return { has555, hasBreath, hasLed, hasBattery, hasCharger, hasUsbC };
}

/** Plan block list from a wish sentence. Returns { blocks, preset, detected }. */
export function planFromWish(wish: string) {
  const d = detect(wish);
  let types: string[];
  let preset: keyof typeof PRESETS;
  if (d.has555 || d.hasBreath) {
    types = ['usb-c-power', 'li-ion-charger', 'ne555-astable-led'];
    preset = 'full';
  } else if (d.hasBattery || d.hasCharger) {
    types = ['usb-c-power', 'li-ion-charger'];
    preset = 'charger';
  } else if (d.hasLed) {
    types = ['usb-c-power', 'usb-led-indicator'];
    preset = 'led';
  } else if (d.hasUsbC) {
    types = ['usb-c-power'];
    preset = 'usb';
  } else {
    const err = new Error('无法从愿望中识别受支持的功能特征（支持: USB-C 供电 / 锂电池充电 / 555 呼吸灯 / LED 指示灯）');
    throw Object.assign(err, { code: 'WISH_UNSUPPORTED' });
  }
  return { types, preset, detected: d };
}

function defaultTitle(wish: string) {
  return String(wish).trim().replace(/[。.!！]+$/, '');
}

export function specFromWish(wish: string, opts: { name?: string; title?: string } = {}) {
  const { types, preset } = planFromWish(wish);
  const p = PRESETS[preset];
  const name = opts.name || 'wish-' + (preset === 'full' ? '555-breath' : preset === 'charger' ? 'usb-charger' : preset === 'led' ? 'usb-led' : 'usb-power');
  const origins: Record<string, number[]> = p.origins;
  const blocks = types.map(type => {
    const id = type.replace(/[^a-zA-Z0-9]+/g, '_');
    const originKey = type === 'usb-c-power' ? 'usb_c' : type === 'li-ion-charger' ? 'charger' : type === 'ne555-astable-led' ? 'breath' : 'led';
    const block: { id: string; type: string; origin: number[]; params?: BlockSpec['params'] } = { id: id === 'usb_c_power' ? 'usb_c' : id, type, origin: origins[originKey] };
    if (type === 'usb-c-power') block.params = { bulkCap: '10uF', ccResistor: '5.1k' };
    if (type === 'li-ion-charger') block.params = { chargeCurrentMa: 500, batCap: '10uF' };
    if (type === 'ne555-astable-led') block.params = {
      r1: '100k', r2: '100k', cTiming: '10uF', ledSeries: '1k',
      smoothCap: '100uF', ctrlCap: '10nF', decoupling: '100nF',
    };
    if (type === 'usb-led-indicator') block.params = { ledSeries: '1k' };
    return block;
  });
  const functions = [];
  if (types.includes('usb-c-power')) functions.push('type-c-5v-input');
  if (types.includes('li-ion-charger')) functions.push('1s-li-ion-charge');
  if (types.includes('ne555-astable-led')) functions.push('555-breath-led');
  if (types.includes('usb-led-indicator')) functions.push('5v-led-indicator');
  const spec = {
    schemaVersion: SPEC_VERSION,
    name,
    title: opts.title || defaultTitle(wish),
    wish: String(wish).trim(),
    requirements: {
      power: types.includes('li-ion-charger') ? { input: 'USB-C 5V', battery: '1S Li-ion 3.7V', chargeCurrentMa: 500 } : { input: 'USB-C 5V' },
      functions,
      mechanical: { widthMm: +(p.board.width * 0.0254).toFixed(1), heightMm: +(p.board.height * 0.0254).toFixed(1), layers: 2 },
    },
    board: { ...p.board },
    rules: { clearance: 8, trackWidth: 10, edgeClearance: 12, minDrill: 12, minRing: 4, minAngle: 45 },
    blocks,
    locks: [
      { id: 'usb-edge', kind: 'interface', target: 'USB-C receptacle on left edge', rule: 'keep receptacle orientation/edge unless user asks to change enclosure' },
      { id: 'board-outline', kind: 'mechanical', target: 'board outline', rule: 'changes to the outline require explicit user request' },
    ],
    acceptance: [
      'All required nets routed, local checks and official client DRC 0 errors',
      'Saved and reopened project matches generated design (components, pad nets, vias, netlist)',
    ],
  };
  return normalizeSpec(spec);
}
