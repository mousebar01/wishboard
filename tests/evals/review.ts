import { pathToFileURL } from 'node:url';
import { isRecord, readJson } from '../../dist/util.js';
import { dimensions } from './pairs.js';

function counts() {
  return { pass: 0, fail: 0, pending: 0, na: 0 };
}

export function summarizeReview(data: unknown) {
  if (!isRecord(data) || data.schemaVersion !== 2 || (data.comparison !== 'baseline' && data.comparison !== 'control') ||
      !Array.isArray(data.rows) || !data.rows.length || data.rows.length !== data.planned) throw Error('expected complete review v2 file');
  const seen = new Set<string>();
  const sides = ['candidate', data.comparison].map(variant => ({ variant, correctness: counts(), engineering: counts(), interaction: counts() }));
  let incomplete = 0;
  for (const row of data.rows) {
    if (!isRecord(row) || typeof row.id !== 'string' || !row.id || typeof row.run !== 'number' || !Number.isInteger(row.run) || row.run < 1 ||
        typeof row.complete !== 'boolean' || !Array.isArray(row.sides) || row.sides.length !== 2 ||
        typeof row.turnCount !== 'number' || !Number.isInteger(row.turnCount) || row.turnCount < 1) throw Error('invalid review row');
    const key = `${row.id}/${row.run}`;
    if (seen.has(key)) throw Error(`duplicate pair: ${key}`);
    seen.add(key);
    if (!row.complete) { incomplete++; continue; }
    for (const [i, totals] of sides.entries()) {
      const side: unknown = row.sides[i];
      if (!isRecord(side) || side.variant !== totals.variant) throw Error(`wrong variant: ${key}`);
      const turn = side.firstUsefulTurn;
      if (turn !== null && (typeof turn !== 'number' || !Number.isInteger(turn) || turn < 1 || turn > row.turnCount)) throw Error(`invalid firstUsefulTurn: ${key}`);
      for (const dimension of dimensions) {
        const rating = side[dimension];
        if (!isRecord(rating)) throw Error(`missing ${dimension}: ${key}`);
        const { status, evidence } = rating;
        if (status !== 'pending' && status !== 'pass' && status !== 'fail' && status !== 'na') throw Error(`invalid ${dimension}: ${key}`);
        if (typeof evidence !== 'string' || (status !== 'pending' && !evidence.trim())) throw Error(`missing evidence: ${key}/${totals.variant}/${dimension}`);
        totals[dimension][status]++;
      }
    }
  }
  if (data.complete !== seen.size - incomplete) throw Error('inconsistent pair count');
  return { planned: seen.size, complete: seen.size - incomplete, incomplete, sides };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  if (process.argv.length !== 3) throw Error('usage: node dist-tests/evals/review.js <review.json>');
  console.log(JSON.stringify(summarizeReview(readJson(process.argv[2])), null, 2));
}
