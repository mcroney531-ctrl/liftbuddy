// Phase 2's projection exactly as merged in 35480d9: the reference for "nothing changes after the upgrade" (RS4b).
// The app no longer uses it.
import { addDays } from '../../../v2/js/model/dates.js';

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
