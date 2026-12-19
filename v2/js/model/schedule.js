// Projection of planned workouts (TECHNICAL_ARCHITECTURE §4.6). Pure.
// Phase 2 needs this only to prove migration preserves what v1 shows; the
// rollover/progression rules and the §4.6 Phase 3 gate items are not built yet.
import { addDays } from './dates.js';

// overridesByDate: Map(date -> value) where value is routineId | 'rest' | 'none'
// returns [{ date, planned, source: 'manual'|'sequence'|'none', occurrence? }]
export function project({ fromDate, days, seqState = null, sequence = null, overridesByDate = new Map() }) {
  const out = [];
  const consumed = new Set(seqState ? seqState.consumedAhead || [] : []);
  let n = seqState ? seqState.pointer : 0;
  const len = sequence && sequence.steps ? sequence.steps.length : 0;
  for (let i = 0; i < days; i++) {
    const date = addDays(fromDate, i);
    if (overridesByDate.has(date)) { out.push({ date, planned: overridesByDate.get(date), source: 'manual' }); continue; }
    if (!seqState || !len) { out.push({ date, planned: 'none', source: 'none' }); continue; }
    while (consumed.has(n)) n++;
    out.push({ date, planned: sequence.steps[((n % len) + len) % len], source: 'sequence', occurrence: n });
    n++;
  }
  return out;
}
