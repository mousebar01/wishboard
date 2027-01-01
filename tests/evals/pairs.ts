import type { Case, Loading, Variant } from './evidence.js';

export type Observation = {
  variant: Variant; caseId: string; run: number; loading: Loading; failure?: string;
  turns: { input: string; discovered?: boolean; readSkill: boolean; expanded: boolean; failure?: string }[];
};

export function order<T>(variants: T[], offset: number) {
  return offset % 2 ? [...variants].reverse() : variants;
}

export const dimensions = ['correctness', 'engineering', 'interaction'] as const;
type Rating = { status: 'pending' | 'pass' | 'fail' | 'na'; evidence: string };

function side(variant: Variant, result?: Observation) {
  const rating = (): Rating => ({ status: 'pending', evidence: '' });
  return { variant, loading: result?.loading ?? 'unknown', readSkill: result?.turns[0]?.readSkill ?? null,
    correctness: rating(), engineering: rating(), interaction: rating(), firstUsefulTurn: null as number | null };
}

function valid(c: Case, r: Observation) {
  if (r.failure || r.turns.length !== c.turns.length || r.turns.some((t, i) => t.failure || t.input !== c.turns[i])) return false;
  if (r.variant === 'control') return r.loading === 'control' && r.turns[0].discovered === false &&
    r.turns.every(t => !t.readSkill && !t.discovered && !t.expanded);
  if (!r.turns[0].discovered) return false;
  if (c.mode === 'manual') return r.loading === 'manual' && r.turns[0].expanded;
  return (r.loading === 'pass' || r.loading === 'fail') && r.turns.every(t => !t.expanded);
}

export function pairReport(selected: Case[], repetitions: number, results: Observation[], comparison: 'control' | 'baseline' = 'control') {
  const rows = selected.flatMap(c => Array.from({ length: repetitions }, (_, i) => {
    const pair = results.filter(r => r.caseId === c.id && r.run === i + 1);
    const candidate = pair.find(r => r.variant === 'candidate');
    const other = pair.find(r => r.variant === comparison);
    const complete = !!candidate && !!other && pair.length === 2 && pair.every(r => valid(c, r));
    return { id: c.id, run: i + 1, complete, mode: c.mode, turnCount: c.turns.length, scenario: c.scenario,
      guidance: c.check, order: pair.map(r => r.variant),
      trigger: !complete ? 'unknown' : c.mode === 'manual' ? 'manual' : candidate.loading === 'pass' ? 'correct' : c.mode === 'auto' ? 'miss' : 'falsePositive',
      sides: [side('candidate', candidate), side(comparison, other)] };
  }));
  return { schemaVersion: 2, comparison, planned: rows.length, complete: rows.filter(r => r.complete).length,
    misses: rows.filter(r => r.trigger === 'miss').length, falsePositives: rows.filter(r => r.trigger === 'falsePositive').length, rows };
}
