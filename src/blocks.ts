// Curated, evidence-backed functional blocks for WishBoard v0.1.
// Every component is a real official system-library device pinned by LCSC id.
// Net names starting with "@" are block-local and prefixed by the compiler.

import type { Placement } from './geometry.js';

export const SYSTEM_PARTS = {
  res_5k1:   { lcsc: 'C269696', device: 'RMC06035.1K5%N', value: '5.1k' },
  res_2k4:   { lcsc: 'C267272', device: 'R0603RXX242XJ10LTS', value: '2.4k' },
  res_1k:    { lcsc: 'C705897', device: 'RT0603CRD071KL', value: '1k' },
  res_100k:  { lcsc: 'C6668830', device: 'RT0603LRC07100KL', value: '100k' },
  cap_10u:   { lcsc: 'C15415', device: '10uF_C15415', value: '10uF' },
  cap_100n:  { lcsc: 'C153795', device: 'VJ0603Y104JXXCW1BC', value: '100nF' },
  cap_10n:   { lcsc: 'C83057', device: '0603B103K500', value: '10nF' },
  cap_100u:  { lcsc: 'C2981461', device: 'KNE2100UF16V149EC0054', value: '100uF' },
  led_red:   { lcsc: 'C9900005314', device: '红色LED', value: 'RED' },
  usb_c:     { lcsc: 'C165948', device: 'TYPE-C-31-M-12', value: 'USB-C 16P' },
  hdr_2p:    { lcsc: 'C9900010030', device: 'HEAD2', value: 'BAT 3.7V' },
  tp4056:    { lcsc: 'C9900002169', device: 'TP4056', value: 'TP4056/500mA' },
  ne555:     { lcsc: 'C504549', device: 'NE555', value: 'NE555' },
};

type LibraryKey = keyof typeof SYSTEM_PARTS;
type PartOptions = { value?: string; polarity?: Record<string, '+' | '-'> };
export type BlockPart = ReturnType<typeof part>;
export type Powers = Record<string, 'up' | 'down'>;

export type BlockMaturity = 'experimental' | 'reviewed' | 'eda-verified' | 'hardware-tested';
export type BlockInterface = {
  net: string;
  kind: 'power' | 'battery';
  voltage?: number;
};
export type BlockReview = {
  status: BlockMaturity;
  referenceId: string;
  limitations: string[];
};
export type BlockConstraints = {
  maxInstances?: number;
};
export type BlockDefinition = {
  title: string;
  description: string;
  params: Record<string, unknown>;
  interfaces: {
    requires: BlockInterface[];
    provides: BlockInterface[];
  };
  constraints: BlockConstraints;
  review: BlockReview;
  build(params: Record<string, unknown>): {
    parts: BlockPart[];
    powers: Powers;
    formulas: string[];
    pcbLayout: Record<string, Placement>;
  };
};

function part(key: string, prefix: string, lib: LibraryKey, pins: Record<string, string>, extra: PartOptions = {}) {
  const p = SYSTEM_PARTS[lib];
  if (!p) throw new Error(`unknown system part ${lib}`);
  return { key, prefix, lcsc: p.lcsc, device: p.device, value: extra.value || p.value, pins, ...extra };
}

function res(key: string, lib: LibraryKey, netA: string, netB: string, extra: PartOptions = {}) {
  return part(key, 'R', lib, { 1: netA, 2: netB }, extra);
}

function cap(key: string, lib: LibraryKey, netA: string, netB: string, extra: PartOptions = {}) {
  return part(key, 'C', lib, { 1: netA, 2: netB }, extra);
}

export const BLOCK_LIBRARY: Record<string, BlockDefinition> = {
  'usb-c-power': {
    title: 'USB-C 5V Power Input',
    description: 'USB-C 16P power-only input with 5.1k CC pulldowns and VBUS bulk capacitor.',
    params: { bulkCap: '10uF', ccResistor: '5.1k' },
    interfaces: { requires: [], provides: [{ net: 'VBUS', kind: 'power', voltage: 5 }] },
    constraints: { maxInstances: 1 },
    review: {
      status: 'experimental',
      referenceId: 'usb-c-power',
      limitations: ['USB-IF 条款和独立 ESD 参考块仍待确认。'],
    },
    build(params) {
      if (params.ccResistor !== '5.1k') throw new Error('usb-c-power: ccResistor only supports 5.1k in v0.1');
      if (params.bulkCap !== '10uF') throw new Error('usb-c-power: bulkCap only supports 10uF in v0.1');
      return {
        parts: [
          part('usb', 'J', 'usb_c', {
            A1B12: 'GND', A4B9: 'VBUS', B8: 'NC', A5: '@CC1', B7: 'NC', A6: 'NC',
            A7: 'NC', B6: 'NC', A8: 'NC', B5: '@CC2', B4A9: 'VBUS', B1A12: 'GND',
            1: 'NC', 2: 'NC', 3: 'NC', 4: 'NC',
          }),
          res('cc1', 'res_5k1', '@CC1', 'GND'),
          res('cc2', 'res_5k1', '@CC2', 'GND'),
          cap('bulk', 'cap_10u', 'VBUS', 'GND'),
        ],
        powers: { VBUS: 'up', GND: 'down' },
        formulas: ['USB-C CC1/CC2 each pulled to GND with 5.1k (sink advertisement)'],
        pcbLayout: {
          usb: [0, 0, 270],
          cc1: [380, 150, 0],
          cc2: [380, 50, 0],
          bulk: [380, -140, 0],
        },
      };
    },
  },

  'li-ion-charger': {
    title: 'Single-Cell Li-ion Charger',
    description: 'TP4056 linear 1S Li-ion charger from 5V VBUS, with charge-status LED and battery connector.',
    params: { chargeCurrentMa: 500, batCap: '10uF' },
    interfaces: {
      requires: [{ net: 'VBUS', kind: 'power', voltage: 5 }],
      provides: [{ net: 'VBAT', kind: 'battery' }],
    },
    constraints: { maxInstances: 1 },
    review: {
      status: 'experimental',
      referenceId: 'li-ion-charger',
      limitations: ['NTC、电池保护和完整安全边界尚未关闭。'],
    },
    build(params) {
      if (params.chargeCurrentMa !== 500) throw new Error('li-ion-charger: v0.1 supports chargeCurrentMa=500 (number) only (2.4k PROG)');
      if (params.batCap !== '10uF') throw new Error('li-ion-charger: batCap only supports 10uF in v0.1');
      const ma = 500;
      return {
        parts: [
          part('ic', 'U', 'tp4056', {
            1: 'GND', 2: '@PROG', 3: 'GND', 4: 'VBUS', 5: 'VBAT',
            6: 'NC', 7: '@CHRG', 8: 'VBUS', 9: 'GND',
          }, { value: `TP4056/${ma}mA` }),
          res('prog', 'res_2k4', '@PROG', 'GND'),
          res('ledR', 'res_1k', 'VBUS', '@LED_CHG_A'),
          // System LED 红色LED: pin 1 = K (cathode), pin 2 = A (anode)
          part('led', 'D', 'led_red', { 1: '@CHRG', 2: '@LED_CHG_A' }, {
            polarity: { 1: '-', 2: '+' },
          }),
          cap('batCap', 'cap_10u', 'VBAT', 'GND'),
          part('batConn', 'J', 'hdr_2p', { 1: 'VBAT', 2: 'GND' }),
        ],
        powers: { GND: 'down', VBAT: 'up' },
        formulas: [
          `TP4056 PROG resistor 2.4k => Icharge ≈ ${ma} mA (Ibat = 1200/Rprog)`,
          'CHRG pin sinks current through status LED when charging',
        ],
        pcbLayout: {
          ic: [0, 0, 0],
          prog: [-300, -280, 0],
          ledR: [-320, 230, 0],
          led: [-510, 230, 0],
          batCap: [300, -270, 0],
          batConn: [540, 0, 0],
        },
      };
    },
  },

  'usb-led-indicator': {
    title: 'USB-C 5V LED Indicator',
    description: 'Always-on 5V power indicator: VBUS through a 1k resistor into a red LED.',
    params: { ledSeries: '1k' },
    interfaces: { requires: [{ net: 'VBUS', kind: 'power', voltage: 5 }], provides: [] },
    constraints: {},
    review: {
      status: 'experimental',
      referenceId: 'usb-led-indicator',
      limitations: ['LED、电阻具体规格和极性数据待补。'],
    },
    build(params) {
      if (params.ledSeries !== '1k') throw new Error('usb-led-indicator: v0.1 supports ledSeries=1k only');
      return {
        parts: [
          res('ledR', 'res_1k', 'VBUS', '@LED_A'),
          // System LED: pin 1 = K, pin 2 = A
          part('led', 'D', 'led_red', { 1: 'GND', 2: '@LED_A' }, { polarity: { 1: '-', 2: '+' } }),
        ],
        powers: { GND: 'down' },
        formulas: ['I_LED ≈ (VBUS - Vf) / R ≈ (5 - 1.9) / 1k ≈ 3.1 mA'],
        pcbLayout: { ledR: [0, 0, 0], led: [220, 0, 0] },
      };
    },
  },

  'ne555-astable-led': {
    title: 'NE555 Astable Breathing LED',
    description: 'NE555 astable oscillator driving an LED through an RC-smoothed output.',
    params: {
      r1: '100k', r2: '100k', cTiming: '10uF', ledSeries: '1k',
      smoothCap: '100uF', ctrlCap: '10nF', decoupling: '100nF',
    },
    interfaces: { requires: [{ net: 'VBAT', kind: 'battery' }], provides: [] },
    constraints: {},
    review: {
      status: 'experimental',
      referenceId: 'ne555-astable-led',
      limitations: ['器件供电范围、输出能力和实际呼吸效果尚未验证。'],
    },
    build(params) {
      const requireEq = (key: string, val: string) => {
        if (params[key] !== val) throw new Error(`ne555-astable-led: v0.1 supports ${key}=${val} only`);
      };
      requireEq('r1', '100k'); requireEq('r2', '100k'); requireEq('cTiming', '10uF');
      requireEq('ledSeries', '1k'); requireEq('smoothCap', '100uF');
      requireEq('ctrlCap', '10nF'); requireEq('decoupling', '100nF');
      return {
        parts: [
          part('ic', 'U', 'ne555', {
            1: 'GND', 2: '@TIMER', 3: '@OUT', 4: 'VBAT',
            5: '@CONT', 6: '@TIMER', 7: '@DISCH', 8: 'VBAT',
          }),
          res('rA', 'res_100k', 'VBAT', '@DISCH'),
          res('rB', 'res_100k', '@DISCH', '@TIMER'),
          cap('cTiming', 'cap_10u', '@TIMER', 'GND'),
          cap('cCtrl', 'cap_10n', '@CONT', 'GND'),
          cap('cDec', 'cap_100n', 'VBAT', 'GND'),
          res('ledR', 'res_1k', '@OUT', '@LED_A'),
          // System LED: pin 1 = K, pin 2 = A
          part('led', 'D', 'led_red', { 1: 'GND', 2: '@LED_A' }, {
            polarity: { 1: '-', 2: '+' },
          }),
          // 100uF radial electrolytic: pin 1 = +, pin 2 = -
          cap('cSmooth', 'cap_100u', '@LED_A', 'GND', { polarity: { 1: '+', 2: '-' } }),
        ],
        powers: { GND: 'down', VBAT: 'up' },
        formulas: [
          'Astable frequency ≈ 1.44 / ((R1 + 2*R2) * C)',
          'Duty cycle ≈ (R1 + R2) / (R1 + 2*R2)',
          'RC smoothing on LED node produces gradual fade (breathing)',
        ],
        pcbLayout: {
          ic: [0, 0, 0],
          rA: [-250, 300, 0],
          rB: [50, 320, 0],
          cTiming: [310, 300, 0],
          cCtrl: [-330, -260, 0],
          cDec: [-150, -320, 0],
          ledR: [250, -260, 0],
          led: [480, -260, 0],
          cSmooth: [320, -450, 0],
        },
      };
    },
  },
};

export function getBlock(type: string) {
  const b = BLOCK_LIBRARY[type];
  if (!b) throw new Error(`Unsupported block type: ${type}. Supported: ${Object.keys(BLOCK_LIBRARY).join(', ')}`);
  return b;
}

export function listCapabilities() {
  return Object.entries(BLOCK_LIBRARY).map(([type, def]) => ({
    type,
    title: def.title,
    description: def.description,
    status: def.review.status,
    referenceId: def.review.referenceId,
    limitations: [...def.review.limitations],
    interfaces: {
      requires: def.interfaces.requires.map(item => ({ ...item })),
      provides: def.interfaces.provides.map(item => ({ ...item })),
    },
    constraints: { ...def.constraints },
    defaults: { ...def.params },
  }));
}
