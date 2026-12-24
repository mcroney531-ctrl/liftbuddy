// Synthetic workouts for the logging tests. Push and Upper share the bench press; slot 3 of each routine is a bonus.
import assert from 'node:assert/strict';
import * as S from '../../../v2/js/model/session.js';
import { recall } from '../../../v2/js/model/carryover.js';
import { validateDataset } from '../../../v2/js/model/dataset.js';
import { SEQSTATE_ID } from '../../../v2/js/model/ids.js';

export const id = (k, n) => `${k}0000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const base = { updatedAt: 1, deleted: false };
export const X = { bench: id('d', 1), incline: id('d', 2), fly: id('d', 3), row: id('d', 4), dip: id('d', 5) };
export const PUSH = id('a', 1), UPPER = id('a', 2), s1 = id('c', 1), s2 = id('c', 2), s3 = id('c', 3), u1 = id('c', 11), u2 = id('c', 12);
export const D = n => `2026-12-${String(n).padStart(2, '0')}`, TODAY = D(20);
const slot = (sid, label, required, ...exerciseIds) => ({ id: sid, num: '1', label, note: 'n', required, exerciseIds, targetSets: 3, targetReps: 12 });
const routine = (rid, name, order, ...slots) => ({ id: rid, name, colorId: 'red', order, archived: false, slots, ...base });

export const make = () => ({
  exercises: Object.entries(X).map(([name, eid]) => ({ id: eid, name, archived: false, v1Keys: [], ...base })),
  routines: [routine(PUSH, 'Push', 0, slot(s1, 'Press', true, X.bench, X.incline), slot(s2, 'Chest', true, X.fly, X.incline), slot(s3, 'Bonus', false, X.dip)),
    routine(UPPER, 'Upper', 1, slot(u1, 'Press', true, X.incline, X.bench), slot(u2, 'Back', true, X.row))],
  sessions: [], entries: [], drafts: [], importedWeights: [],
});
export const freeze = o => { if (o && typeof o === 'object' && !Object.isFrozen(o)) { Object.freeze(o); Object.values(o).forEach(freeze); } return o; };
let clock = 1000, serial = 0;
export const ctx = (extra = {}) => ({ today: TODAY, now: ++clock, newId: id('e', ++serial), ...extra });

// Applies `changes` the way db.js does: new sessions and entries are added, and an id that's taken is an error.
export function apply(d, changes) {
  if (!changes) return d;
  const out = { ...d, quarantine: [...(d.quarantine || []), ...(changes.quarantine || [])] };
  for (const s of ['sessions', 'entries', 'drafts']) if ((changes[s] || []).length) { const m = new Map(d[s].map(r => [r.id, r])); for (const r of changes[s] || []) m.set(r.id, r); out[s] = [...m.values()]; }
  out.drafts = out.drafts.filter(x => !(changes.removeDrafts || []).includes(x.id));
  assert.ok(Object.keys(changes).every(k => ['sessions', 'entries', 'drafts', 'removeDrafts', 'quarantine'].includes(k)));
  return sound(out);
}
export function sound(d) {
  const problems = validateDataset({ exercises: d.exercises, routines: d.routines, sessions: d.sessions, entries: d.entries, importedWeights: d.importedWeights,
    seqstate: [{ id: SEQSTATE_ID, sequenceId: null, rev: 1, nextRev: 2, pointer: 0, consumedAhead: [], lastRolloverDate: D(1), missRecordedFor: null, pendingActivation: null, scheduleVersion: 1, ...base }] }, { drafts: d.drafts });
  assert.deepEqual(problems, []); return freeze(d);
}
/** ✓ on an up-to-date screen, unless the test says what was `seen`. */
export const fresh = (d, args) => (args.seen !== undefined ? args : { ...args, seen: ((d.drafts.find(x => x.id === `${args.date}:${args.routineId}`) || {}).slots || {})[args.slotId] ?? null });
export const run = (d, f, args, c) => { const r = S[f](freeze(d), f === 'prepareEntry' ? fresh(d, args) : args, ctx(c)); return { ...r, data: apply(d, r.changes) }; };
export const go = (d, f, args, c) => run(d, f, args, c).data;
const at = (n, routineId) => ({ date: D(n), routineId });
/** Logs one exercise, all steps. `add: true` = a new addition; an id = that addition again. */
export function done(d, n, routineId, slotId, exerciseId, weight, { add, sets, ...c } = {}) {
  if (add === true) { const r = run(d, 'startAdd', { ...at(n, routineId), slotId, exerciseId }, c); d = r.data; add = r.add; }
  const args = { ...at(n, routineId), slotId, exerciseId, weight, sets, add }, p = S.prepareEntry(freeze(d), fresh(d, args), ctx(c)), prepared = apply(d, p.changes);
  return go(prepared, 'commitEntry', { ...args, entryId: p.entryId }, c);
}
export const entry = (d, slotId, exerciseId) => d.entries.filter(e => !e.deleted && e.slotId === slotId && (!exerciseId || e.exerciseId === exerciseId)).at(-1);
export const last = (d, ex) => { const l = recall(d).lastWeight(ex); return l && l.weight; };
export const view = (d, n, routineId, today = TODAY) => S.dayView(d, { ...at(n, routineId), today });
export const slotOf = (d, n, routineId, slotId) => view(d, n, routineId).slots.find(s => s.id === slotId);
export const refused = (f, code) => assert.throws(f, e => e.name === 'LogError' && e.code === code, `expected a refusal: ${code}`);

const imported = (n, exerciseId, weight, o) => ({ id: id('f', n), exerciseId, weight, raw: String(weight), sourceKey: 'push:x', sourceKind: 'lastsession', selectedForCarryover: false, importedAt: 1, ...base, ...o });
export const migrated = (n, ex, weight, selected = true) => imported(n, ex, weight, { origin: 'migration', selectedForCarryover: selected });
export const exact = (n, ex, weight, date, time, event = id('9', n)) => imported(n, ex, weight, { origin: 'rollback', certainty: 'exact', sourceEventId: event, observedAt: time, observedDate: date });
export const unsure = (n, ex, weight, o) => imported(n, ex, weight, { origin: 'rollback', certainty: 'uncertain', observedAt: null, observedDate: null, window: { after: 1, before: 2 }, ...o });
