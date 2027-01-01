import path from 'node:path';
import { isRecord } from '../../dist/util.js';

export const provider = 'opencode-go';
export const model = 'deepseek-v4.1-flash';
export const skill = '.agents/skills/wishboard/SKILL.md';
export type Mode = 'auto' | 'skip' | 'manual' | 'control';
export type Group = 'skill' | 'control' | 'paired';
export type Variant = 'candidate' | 'baseline' | 'control';
export type Loading = 'pass' | 'fail' | 'unknown' | 'manual' | 'control';
type Scenario = { family: string; post: number; facet: string; need: number; checks: string[] };
export type Case = { scenario?: Scenario; id: string; turns: string[]; mode: Exclude<Mode, 'control'>; check: string; default: boolean };
export type EvalOptions = { group: Group; suite?: 'realistic'; dataset?: string; runs: number; baseline?: string; ids: string[] };

export function parseOptions(argv: string[]): EvalOptions {
  const [group, ...rest] = argv;
  if (group !== 'skill' && group !== 'control' && group !== 'paired') throw Error('Usage: eval:pi -- skill|control|paired [--suite realistic | --dataset scenarios.json] [--runs N] [--baseline SKILL.md] [case IDs]');
  let runs = 1;
  let realistic = false;
  let dataset: string | undefined;
  let baseline: string | undefined;
  const ids: string[] = [];
  for (let i = 0; i < rest.length; i++) {
    const arg = rest[i];
    if (arg === '--dataset') {
      if (dataset || realistic || !rest[i + 1]?.endsWith('.json') || rest[i + 1].startsWith('-')) throw Error('expected --dataset scenarios.json');
      dataset = rest[++i];
    } else if (arg === '--suite') {
      if (dataset || realistic || rest[++i] !== 'realistic') throw Error('expected --suite realistic');
      realistic = true;
    } else if (arg === '--runs') {
      const value = rest[++i];
      if (!value || !/^[1-9]\d*$/.test(value) || Number(value) > 10) throw Error('--runs requires an integer from 1 to 10');
      runs = Number(value);
    } else if (arg === '--baseline') {
      const value = rest[++i];
      if (!value || value.startsWith('-')) throw Error('--baseline requires a SKILL.md path or directory');
      baseline = value;
    } else if (arg.startsWith('-')) {
      throw Error(`unknown option: ${arg}`);
    } else ids.push(arg);
  }
  if (group !== 'skill' && baseline) throw Error('--baseline only applies to skill runs');
  if (new Set(ids).size !== ids.length) throw Error('duplicate case ID');
  return { group, ...(dataset ? { dataset } : {}), ...(realistic ? { suite: 'realistic' as const } : {}), runs, ...(baseline ? { baseline } : {}), ids };
}

export function loadingCounts(results: { loading: Loading }[]) {
  const counts: Record<Loading, number> = { pass: 0, fail: 0, unknown: 0, manual: 0, control: 0 };
  for (const result of results) counts[result.loading]++;
  return counts;
}

export function cases(raw: unknown, suite?: 'realistic'): Case[] {
  const ids = new Set<string>();
  if (!Array.isArray(raw) || !raw.length) throw Error('empty suite');
  return raw.map((row: unknown) => {
    if (!isRecord(row) || typeof row.id !== 'string' || !/^[A-Z][0-9]+[a-z]?$/.test(row.id) || ids.has(row.id) ||
        !Array.isArray(row.turns) || !row.turns.length || !row.turns.every((x: unknown) => typeof x === 'string' && x.trim() && !/^\s*[-/@]/.test(x)) ||
        (row.mode !== 'auto' && row.mode !== 'skip' && row.mode !== 'manual') || typeof row.check !== 'string' || !row.check.trim() ||
        (row.default !== undefined && typeof row.default !== 'boolean')) throw Error('invalid case');
    if (suite === 'realistic') {
      const source = row.source === 'synthetic' || (row.source === 'public-rewrite' &&
        typeof row.url === 'string' && /^https:\/\/[^/]+\//.test(row.url) &&
        typeof row.accessed === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(row.accessed) &&
        typeof row.adaptation === 'string' && row.adaptation.trim());
      if (!source || !Array.isArray(row.tags) || !row.tags.length || !row.tags.every(t => typeof t === 'string' && t.trim())) throw Error('missing provenance');
    }
    ids.add(row.id);
    return { id: row.id, mode: row.mode, check: row.check, default: row.default !== false, turns: row.turns };
  });
}

// Keep only evidence needed for review, not model reasoning, system prompts or file contents.
export function inspectTurn(jsonl: string, failure?: string) {
  const tools: { id: string; name: string; file: string; error?: boolean }[] = [];
  let discovered: boolean | undefined, expanded = false, complete = false, reply = '', stopped = false;
  for (const line of jsonl.split('\n')) {
    if (!line.trim()) continue;
    let e;
    try { e = JSON.parse(line); } catch { failure ??= 'invalid JSONL'; continue; }
    if (!isRecord(e)) { failure ??= 'invalid event'; continue; }
    if (e.type === 'agent_end') complete = e.willRetry === false;
    if (e.type === 'tool_execution_start') {
      if (e.toolName !== 'read' || typeof e.toolCallId !== 'string' || !isRecord(e.args) || typeof e.args.path !== 'string') {
        failure ??= 'unexpected tool'; continue;
      }
      tools.push({ id: e.toolCallId, name: e.toolName, file: path.posix.resolve('/work', e.args.path) });
    }
    if (e.type === 'tool_execution_end') {
      const call = tools.find(t => t.id === e.toolCallId && t.error === undefined);
      if (!call || typeof e.isError !== 'boolean') failure ??= 'invalid tool result';
      else call.error = e.isError;
    }
    if (e.type !== 'message_end' || !isRecord(e.message)) continue;
    const m = e.message;
    if (m.role === 'system') discovered = JSON.stringify(m).includes(`<location>/work/${skill}</location>`);
    if (m.role === 'user') expanded = JSON.stringify(m.content).includes(`/work/${skill}`) && JSON.stringify(m.content).includes('WishBoard 需求助手');
    if (m.role === 'assistant') {
      if (m.provider !== provider || m.model !== model) failure ??= 'model mismatch';
      stopped = m.stopReason === 'stop';
      reply = Array.isArray(m.content) ? m.content.filter(isRecord).filter(c => c.type === 'text' && typeof c.text === 'string').map(c => c.text).join('').trim() : '';
      if (m.stopReason === 'error') failure ??= String(m.errorMessage || 'model error').slice(0, 250);
    }
  }
  if (!complete || !stopped || !reply || tools.some(t => t.error === undefined)) failure ??= 'incomplete evidence';
  const readSkill = tools.some(t => t.file === `/work/${skill}` && t.error === false);
  return { discovered, expanded, readSkill, tools, reply, failure };
}

export function trigger(mode: Mode, first: ReturnType<typeof inspectTurn>): Loading {
  if (first.failure || first.discovered === undefined) return 'unknown';
  if (mode === 'control') return !first.discovered && !first.expanded && !first.readSkill ? 'control' : 'fail';
  if (!first.discovered) return 'fail';
  if (mode === 'manual') return first.expanded ? 'manual' : 'unknown';
  if (first.expanded) return 'fail';
  return (mode === 'auto') === first.readSkill ? 'pass' : 'fail';
}

export function miniCases(raw: unknown): Case[] {
  if (!Array.isArray(raw)) throw Error('expected Mini families');
  const families = new Set<string>();
  const labels: Scenario[] = [];
  const rows = raw.flatMap((f: unknown) => {
    if (!isRecord(f) || typeof f.family !== 'string' || !f.family.trim() || families.has(f.family) ||
        typeof f.post !== 'number' || !Number.isSafeInteger(f.post) || f.post <= 0 || !Array.isArray(f.turns) ||
        !Array.isArray(f.variants) || !f.variants.length) throw Error('invalid Mini family');
    const { family, post, turns } = f;
    families.add(family);
    return f.variants.map((v: unknown) => {
      if (!isRecord(v) || typeof v.load !== 'boolean' || typeof v.facet !== 'string' || !v.facet.trim() ||
          typeof v.need !== 'number' || !Number.isInteger(v.need) || v.need < 1 || v.need > 4 ||
          !Array.isArray(v.check) || !v.check.length || !v.check.every(c => typeof c === 'string' && c.trim())) throw Error('invalid Mini variant');
      labels.push({ family, post, facet: v.facet, need: v.need, checks: v.check });
      return { id: v.id, turns: [...turns, v.append], mode: v.load ? 'auto' : 'skip', check: v.check.join('；') };
    });
  });
  return cases(rows).map((c, i) => ({ ...c, scenario: labels[i] }));
}
