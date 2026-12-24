// What the app remembers: each exercise's last weight and each slot's last exercise (TECHNICAL_ARCHITECTURE §6, §6.1;
// ROLLBACK_SPEC §5.3–5.4). Pure, and worked out from the records on every read, never stored: a correction, an undone
// entry or a backfill needs no follow-up.
import { validateRecord } from './validate.js';

const num = v => typeof v === 'number' && Number.isFinite(v);
const cmp = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

/** The one order for everything called "most recent": workout date, then time, then the observation's id. */
export const compareOrder = (a, b) => cmp(a.date, b.date) || cmp(a.time, b.time) || cmp(a.observationId, b.observationId);

/** The weight an entry carries forward: its last set, in entered order, with a number (O5). null = none, so it's skipped (O11). */
export function entryWeight(e) {
  if (e.sets && e.sets.length) { const s = e.sets.filter(x => num(x.weight)).at(-1); return s ? s.weight : null; }
  return num(e.weight) ? e.weight : null;
}

/**
 * Reads the history once. `skipped` lists records that couldn't be used, so a screen can say so.
 * lastWeight(exerciseId) → null, or { weight, source, id, date, sets?, chosenOn?, window? }
 *   source: 'entry' | 'rollback' (dated) | 'chosen' (a "date unknown" weight the owner picked) | 'uncertain' | 'migration'
 *   date: the workout's date. null when it isn't known; the day of a choice is only ever `chosenOn` (§5.3).
 * lastExercise(routineId, slotId) → exerciseId or null
 * unresolved(exerciseId) → "date unknown" weights still waiting for the owner's choice
 */
export function recall({ sessions = [], entries = [], importedWeights = [] }) {
  const skipped = [], weights = new Map(), slots = new Map(), waiting = new Map(), migrated = new Map();
  const usable = (store, list) => list.filter(r => { const why = validateRecord(store, r); if (why) skipped.push({ store, id: r && r.id, why }); return !why; });
  const offer = (map, key, item) => { const had = map.get(key); if (!had || compareOrder(item, had) > 0) map.set(key, item); };
  const byId = new Map(usable('sessions', sessions).map(s => [s.id, s]));
  for (const e of usable('entries', entries)) {
    if (e.deleted) continue;
    const s = byId.get(e.sessionId);
    if (!s) skipped.push({ store: 'entries', id: e.id, why: 'its session is missing' });
    if (!s || s.deleted) continue;
    const at = { date: s.date, time: e.completedAt, observationId: e.id }, weight = entryWeight(e);
    offer(slots, `${s.routineId}:${e.slotId}`, { ...at, exerciseId: e.exerciseId });
    if (weight !== null) offer(weights, e.exerciseId, { ...at, out: { weight, source: 'entry', id: e.id, date: s.date, ...(e.sets && e.sets.length ? { sets: e.sets } : {}) } });
  }
  for (const w of usable('importedWeights', importedWeights)) {
    if (w.deleted || !w.exerciseId || !num(w.weight)) continue;
    const base = { weight: w.weight, id: w.id };
    if (w.origin === 'migration') { if (w.selectedForCarryover) migrated.set(w.exerciseId, { ...base, source: 'migration', date: null }); }
    else if (w.certainty === 'exact') offer(weights, w.exerciseId, { date: w.observedDate, time: w.observedAt, observationId: w.sourceEventId, out: { ...base, source: 'rollback', date: w.observedDate } });
    else if (w.resolution === 'use') offer(weights, w.exerciseId, { date: w.resolvedDate, time: w.resolvedAt, observationId: w.id, out: { ...base, source: 'chosen', date: null, chosenOn: w.resolvedDate, window: w.window } });
    else if (w.resolution !== 'keep') waiting.set(w.exerciseId, [...(waiting.get(w.exerciseId) || []), w]);
  }
  return {
    skipped,
    unresolved: id => waiting.get(id) || [],
    lastExercise: (routineId, slotId) => { const x = slots.get(`${routineId}:${slotId}`); return x ? x.exerciseId : null; },
    lastWeight(id) {
      if (weights.has(id)) return weights.get(id).out;
      const open = waiting.get(id) || []; // no dated weight: these count only if they agree, and still outrank the migrated one
      if (open.length && open.every(w => w.weight === open[0].weight)) return { weight: open[0].weight, source: 'uncertain', id: open[0].id, date: null, window: open[0].window };
      return migrated.get(id) || null;
    },
  };
}

/** The owner's answer for a "date unknown" weight (Q-R3): 'use' or 'keep' (the other one). It can be changed later. */
export function resolveUncertain(w, choice, { today, now }) {
  if (choice !== 'use' && choice !== 'keep') throw new TypeError('choice is "use" or "keep"');
  if (w.origin !== 'rollback' || w.certainty !== 'uncertain' || w.deleted) throw new TypeError('only a weight with an unknown date has a choice');
  return { ...w, resolution: choice, resolvedAt: now, resolvedDate: today, updatedAt: now };
}
