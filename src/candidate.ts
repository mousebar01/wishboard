import { expandSpec } from './compiler.js';
import { normalizeSpec, type WishSpec } from './spec.js';
import { isRecord } from './util.js';

export const CANDIDATE_VERSION = '0.1';

export type CandidateResult =
  | { schemaVersion: typeof CANDIDATE_VERSION; kind: 'candidate'; spec: WishSpec; defaults: string[] }
  | { schemaVersion: typeof CANDIDATE_VERSION; kind: 'clarify'; question: string }
  | { schemaVersion: typeof CANDIDATE_VERSION; kind: 'unsupported'; reasons: string[] };

function fail(message: string): never {
  throw Object.assign(new Error(message), { code: 'CANDIDATE_INVALID' });
}

function keys(raw: Record<string, unknown>, allowed: string[], required: string[]) {
  for (const key of Object.keys(raw)) if (!allowed.includes(key)) fail(`unexpected candidate field: ${key}`);
  for (const key of required) if (!Object.hasOwn(raw, key)) fail(`missing candidate field: ${key}`);
}

function strings(value: unknown, field: string, allowEmpty = false): string[] {
  if (!Array.isArray(value) || (!allowEmpty && value.length === 0)) fail(`${field} must be a${allowEmpty ? 'n' : ' non-empty'} array`);
  return value.map((item, i) => {
    if (typeof item !== 'string' || !item.trim()) fail(`${field}[${i}] must be a non-empty string`);
    return item.trim();
  });
}

/** Validate a machine-readable result from the demand Skill before it reaches the engine. */
export function parseCandidateResult(raw: unknown): CandidateResult {
  if (!isRecord(raw)) fail('candidate result must be a JSON object');
  if (raw.schemaVersion !== CANDIDATE_VERSION) fail('unsupported candidate schemaVersion');
  if (raw.kind === 'candidate') {
    keys(raw, ['schemaVersion', 'kind', 'spec', 'defaults'], ['schemaVersion', 'kind', 'spec', 'defaults']);
    const defaults = strings(raw.defaults, 'defaults', true);
    let spec: WishSpec;
    try {
      spec = normalizeSpec(raw.spec, { allowOrigin: false });
      expandSpec(spec);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      fail(`candidate spec is not buildable: ${message}`);
    }
    return { schemaVersion: CANDIDATE_VERSION, kind: 'candidate', spec, defaults };
  }
  if (raw.kind === 'clarify') {
    keys(raw, ['schemaVersion', 'kind', 'question'], ['schemaVersion', 'kind', 'question']);
    if (typeof raw.question !== 'string' || !raw.question.trim()) fail('clarify.question must be a non-empty string');
    return { schemaVersion: CANDIDATE_VERSION, kind: 'clarify', question: raw.question.trim() };
  }
  if (raw.kind === 'unsupported') {
    keys(raw, ['schemaVersion', 'kind', 'reasons'], ['schemaVersion', 'kind', 'reasons']);
    return { schemaVersion: CANDIDATE_VERSION, kind: 'unsupported', reasons: strings(raw.reasons, 'reasons') };
  }
  return fail('candidate kind must be candidate, clarify or unsupported');
}
