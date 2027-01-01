import type { Point } from './geometry.js';
import { isRecord } from './util.js';

export interface BlockSpec {
  id: string;
  type: string;
  params: Record<string, unknown>;
  origin?: Point;
}

export type WishSpec = ReturnType<typeof normalizeSpec>;

export const SPEC_VERSION = '0.1';

export const DEFAULT_BOARD = { width: 2600, height: 1700, layers: 2 };
export const DEFAULT_RULES = {
  clearance: 8,
  trackWidth: 10,
  edgeClearance: 12,
  minDrill: 12,
  minRing: 4,
  minAngle: 45,
};

function fail(msg: string): never {
  throw Object.assign(new Error(msg), { code: 'SPEC_INVALID' });
}

export function netPrefix(id: string) {
  return id.toUpperCase().replace(/[^A-Z0-9]+/g, '_');
}

export function normalizeSpec(raw: unknown, options: { allowOrigin?: boolean } = {}) {
  if (!isRecord(raw)) fail('WishSpec must be a JSON object');
  const topLevelKeys = ['schemaVersion', 'name', 'title', 'wish', 'requirements', 'board', 'rules', 'blocks', 'locks', 'acceptance'];
  for (const key of Object.keys(raw)) if (!topLevelKeys.includes(key)) fail(`unknown WishSpec field: ${key}`);
  if (!raw.name || typeof raw.name !== 'string') fail('WishSpec.name is required');
  if (/[/\\]/.test(raw.name) || !raw.name.trim()) fail('invalid project name');
  if (!raw.wish || typeof raw.wish !== 'string') fail('WishSpec.wish is required');
  if (!Array.isArray(raw.blocks) || raw.blocks.length === 0) fail('WishSpec.blocks must be a non-empty array');

  if (raw.schemaVersion !== undefined && raw.schemaVersion !== SPEC_VERSION) fail('unsupported WishSpec.schemaVersion');
  if (raw.title !== undefined && typeof raw.title !== 'string') fail('WishSpec.title must be a string');
  if (raw.board !== undefined && !isRecord(raw.board)) fail('WishSpec.board must be an object');
  if (isRecord(raw.board)) {
    for (const key of Object.keys(raw.board)) {
      if (!['width', 'height', 'layers'].includes(key)) fail(`unknown board field: ${key}`);
    }
  }
  if (raw.rules !== undefined && !isRecord(raw.rules)) fail('WishSpec.rules must be an object');
  if (raw.requirements !== undefined && !isRecord(raw.requirements)) fail('WishSpec.requirements must be an object');
  if (raw.locks !== undefined && !Array.isArray(raw.locks)) fail('WishSpec.locks must be an array');
  if (raw.acceptance !== undefined && !Array.isArray(raw.acceptance)) fail('WishSpec.acceptance must be an array');
  const rules = { ...DEFAULT_RULES, ...raw.rules };
  for (const [key, value] of Object.entries(rules)) {
    if (!Object.hasOwn(DEFAULT_RULES, key)) fail(`unknown rule: ${key}`);
    if (!Number.isFinite(value) || value <= 0) fail(`rules.${key} must be positive`);
    if ((key === 'minDrill' || key === 'minRing' || key === 'minAngle') && value !== DEFAULT_RULES[key]) {
      fail(`rules.${key} is fixed at ${DEFAULT_RULES[key]} in v0.1`);
    }
  }
  const board = { ...DEFAULT_BOARD, ...(raw.board || {}) };
  for (const k of ['width', 'height'] as const) {
    if (!Number.isFinite(board[k]) || board[k] <= 0) fail(`WishSpec.board.${k} must be a positive number (mil)`);
  }
  if (board.layers !== 2) fail('WishSpec.board.layers: only 2-layer boards are supported in v0.1');

  const seenIds = new Set<string>();
  const prefixes = new Set<string>();
  const blocks = raw.blocks.map((b: unknown, i): BlockSpec => {
    if (!isRecord(b)) fail(`WishSpec.blocks[${i}] must be an object`);
    if (!b.type || typeof b.type !== 'string') fail(`WishSpec.blocks[${i}].type is required`);
    const id = b.id === undefined ? `${b.type.replace(/[^a-zA-Z0-9]+/g, '_')}_${i + 1}` : b.id;
    if (typeof id !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9_-]*$/.test(id)) fail(`invalid block id at index ${i}`);
    if (seenIds.has(id)) fail(`duplicate block id: ${id}`);
    seenIds.add(id);
    const prefix = netPrefix(id);
    if (prefixes.has(prefix)) fail(`local net prefix collision: ${id}`);
    prefixes.add(prefix);
    for (const key of Object.keys(b)) if (!['id', 'type', 'params', 'origin'].includes(key)) fail(`${id}.unknown block field: ${key}`);
    if (b.params !== undefined && !isRecord(b.params)) fail(`${id}.params must be an object`);
    if (b.origin !== undefined && options.allowOrigin === false) fail(`${id}.origin is not allowed in candidate specs`);
    if (b.origin !== undefined && !(Array.isArray(b.origin) && b.origin.length === 2 && b.origin.every(Number.isFinite))) {
      fail(`${id}.origin must be [x, y] in mil`);
    }
    const out: BlockSpec = { id, type: b.type, params: { ...b.params } };
    if (b.origin) out.origin = [b.origin[0], b.origin[1]];
    return out;
  });

  return {
    schemaVersion: raw.schemaVersion || SPEC_VERSION,
    name: raw.name,
    title: raw.title || raw.name,
    wish: raw.wish,
    requirements: raw.requirements ?? {},
    board,
    rules,
    blocks,
    locks: raw.locks ?? [],
    acceptance: raw.acceptance ?? [],
  };
}

export function validateSpecFile(raw: unknown) {
  const errors = [];
  try { normalizeSpec(raw); } catch (e) { errors.push(e instanceof Error ? e.message : String(e)); }
  return { valid: errors.length === 0, errors };
}
