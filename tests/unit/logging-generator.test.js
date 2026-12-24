// Random logging sequences over three weeks, checked against a plain list of what was actually lifted. The list knows
// nothing about sessions, snapshots or drafts. LB_SEED=n runs one seed.
import test from 'node:test';
import assert from 'node:assert/strict';
import * as S from '../../v2/js/model/session.js';
import { recall } from '../../v2/js/model/carryover.js';
import { make, apply, freeze, fresh, ctx, view, X, PUSH, UPPER, D, TODAY } from './lib/logbook.js';

const random = seed => () => { seed = (seed + 0x6d2b79f5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
const stats = {};

function scenario(seed) {
  const rand = random(seed), int = n => Math.floor(rand() * n), pick = a => a[int(a.length)];
  let d = freeze(make()), lifted = [], fails = [], adds = []; // lifted: { id, day, at, routine, slot, exercise, w (number, null or list) }
  const number = w => (Array.isArray(w) ? w.filter(x => x !== null).at(-1) ?? null : w);
  const newest = list => list.reduce((a, b) => (!a || b.day > a.day || (b.day === a.day && (b.at > a.at || (b.at === a.at && b.id > a.id))) ? b : a), null);
  const amount = () => (rand() < 0.15 ? null : rand() < 0.15 ? [int(80) * 5, rand() < 0.4 ? null : int(80) * 5] : int(400) * 5);
  const arg = w => (Array.isArray(w) ? { sets: w.map(weight => ({ weight })) } : { weight: w });
  for (let i = 0; i < 40; i++) {
    const what = `seed ${seed} step ${i}`, date = D(17 + int(4)), routineId = pick([PUSH, UPPER]), at = { date, routineId }, before = d, slots = view(d, Number(date.slice(8)), routineId).slots, slot = pick(slots);
    const exerciseId = pick(slot.alternatives).exerciseId, w = amount(), here = lifted.filter(l => l.day === date && l.routine === routineId), inSlot = here.filter(l => l.slot === slot.id);
    let op = pick(['done', 'done', 'done', 'add', 'draft', 'fail', 'retry', 'correct', 'swap', 'undo', 'finish', 'template', 'late', 'again']), changes = null;
    try {
      if (['done', 'add', 'fail', 'late'].includes(op)) {
        let add; if (op === 'add' || (op !== 'done' && inSlot.length)) { const a = S.startAdd(d, { ...at, slotId: slot.id, exerciseId }, ctx()); d = apply(d, a.changes); add = a.add; }
        const args = { ...at, slotId: slot.id, exerciseId, ...arg(w), add }, p = S.prepareEntry(d, fresh(d, args), ctx());
        d = apply(d, p.changes); if (op === 'fail') { fails.push({ args, w, entryId: p.entryId }); assert.equal(d.entries, before.entries); } // the entry was never written
        else if (op === 'late') { // and a tap from a screen that never saw the newer one
          { const x = apply(d, S.saveDraft(d, { ...args, sets: undefined, weight: 1 }, ctx()).changes); assert.throws(() => S.prepareEntry(x, { ...fresh(d, args), weight: 2, sets: undefined }, ctx()), { code: 'stale' }, what); }
          // cancelled, or something newer typed, before the save got through: refused, and the newer draft stays
          d = apply(d, (rand() < 0.5 ? S.dropDraft(d, { ...at, slotId: slot.id, add }, ctx()) : S.saveDraft(d, { ...args, sets: undefined, weight: 1 }, ctx())).changes); const drafts = d.drafts;
          assert.throws(() => S.commitEntry(d, { ...args, entryId: p.entryId }, ctx()), { code: 'stale' }, what); assert.equal(d.drafts, drafts);
        } else { if (add) adds.push({ args, id: p.entryId }); const c = ctx(); ({ changes } = S.commitEntry(d, { ...args, entryId: p.entryId }, c)); lifted.push({ id: p.entryId, day: date, at: c.now, routine: routineId, slot: slot.id, exercise: exerciseId, w }); }
      } else if (op === 'again') { // a stale tab repeats an addition that went through: never a second entry, whatever happened since
        const a = pick(adds); if (!a) continue; const e = d.entries.find(x => x.id === a.id); assert.ok(e, what); assert.equal(S.prepareEntry(d, { ...a.args, seen: null }, ctx()).changes, null, what); assert.equal(S.commitEntry(d, { ...a.args, entryId: a.id }, ctx()).changes, null, what); assert.ok(!e.deleted, what);
      } else if (op === 'retry') { // whatever was logged in between, it ends up saved once or not at all
        const f = pick(fails); if (!f) continue; const p = S.prepareEntry(d, fresh(d, f.args), ctx()); d = apply(d, p.changes); const c = ctx(), r = S.commitEntry(d, { ...f.args, entryId: p.entryId }, c); ({ changes } = r);
        if (lifted.some(l => l.id === p.entryId)) assert.equal(changes, null, what); else lifted.push({ id: p.entryId, day: f.args.date, at: c.now, routine: f.args.routineId, slot: f.args.slotId, exercise: f.args.exerciseId, w: f.w });
        const twice = S.commitEntry(apply(d, changes), { ...f.args, entryId: p.entryId }, ctx()); assert.equal(twice.changes, null);
      } else if (op === 'draft') ({ changes } = S.saveDraft(d, { ...at, slotId: slot.id, exerciseId, ...(rand() < 0.5 ? arg(w) : {}), add: (slot.current || {}).action }, ctx()));
      else if (op === 'correct' || op === 'swap' || op === 'undo') {
        const l = pick(here); if (!l) continue; const seen = d.entries.find(e => e.id === l.id);
        if (op === 'undo') { ({ changes } = S.undoEntry(d, { ...at, seen }, ctx())); lifted = lifted.filter(x => x !== l); }
        else { const c = ctx(), other = op === 'swap' ? pick(slots.find(s => s.id === l.slot).alternatives).exerciseId : l.exercise; const r = S.correctEntry(d, { ...at, seen, exerciseId: other, ...arg(w) }, c); ({ changes } = r); Object.assign(l, { id: r.entry.id, exercise: other, w }); }
      } else if (op === 'finish') ({ changes } = S.finishSession(d, { ...at, finished: rand() < 0.6 }, ctx()));
      else { const r = pick(d.routines), s = pick(r.slots), order = [...s.exerciseIds].reverse(); d = freeze({ ...d, routines: d.routines.map(x => (x === r ? { ...r, slots: r.slots.map(y => (y === s ? { ...s, required: !s.required, exerciseIds: order } : y)) } : x)) }); }
      d = apply(d, changes); stats[op] = (stats[op] || 0) + 1;
    } catch (e) { if (e.name !== 'LogError') throw e; assert.ok(['covered', 'stale', 'empty'].includes(e.code), `${what}: ${e.message}`); if (op === 'done') assert.ok(inSlot.length, what); if (!['fail', 'retry', 'late'].includes(op)) assert.equal(d.entries, before.entries, what); stats.refused = (stats.refused || 0) + 1; }
    // exactly what was lifted is on record, once each
    const kept = d.entries.filter(e => !e.deleted); assert.deepEqual(kept.map(e => e.id).sort(), lifted.map(l => l.id).sort(), what);
    for (const l of lifted) { const e = kept.find(x => x.id === l.id), s = d.sessions.find(x => x.id === e.sessionId); assert.deepEqual([s.date, s.routineId, e.slotId, e.exerciseId, e.completedAt, e.sets ? e.sets.map(x => x.weight) : e.weight], [l.day, l.routine, l.slot, l.exercise, l.at, l.w], what); }
    // memory
    const m = recall(d); assert.deepEqual(m.skipped, []);
    for (const ex of Object.values(X)) { const best = newest(lifted.filter(l => l.exercise === ex && number(l.w) !== null)), got = m.lastWeight(ex); assert.equal(got && got.weight, best && number(best.w), `${what}: last weight`); }
    for (const r of d.routines) for (const s of r.slots) assert.equal(m.lastExercise(r.id, s.id), (newest(lifted.filter(l => l.routine === r.id && l.slot === s.id)) || { exercise: null }).exercise, `${what}: movement memory`);
    // nothing else moved: older entries stay in place, snapshots never change, and other workouts keep every record
    for (const e of before.entries) { const now = d.entries.find(x => x.id === e.id); assert.ok(now, `${what}: an entry is gone`); if (e.deleted) assert.equal(now, e, what); }
    for (const s of before.sessions) { const now = d.sessions.find(x => x.id === s.id); assert.deepEqual(now.routineSnapshot, s.routineSnapshot, what); if (op !== 'retry' && (s.date !== date || s.routineId !== routineId)) { assert.equal(now, s, what); for (const e of before.entries.filter(x => x.sessionId === s.id)) assert.equal(d.entries.find(x => x.id === e.id), e, what); } }
    // status, from the list and the template the workout started with
    const session = d.sessions.find(s => s.date === date && s.routineId === routineId), mine = lifted.filter(l => l.day === date && l.routine === routineId), v = view(d, Number(date.slice(8)), routineId);
    const all = session && session.routineSnapshot.slots.filter(s => s.required).every(s => mine.some(l => l.slot === s.id));
    assert.equal(v.status, !mine.length ? (date < TODAY ? 'missed' : 'planned') : all ? 'complete' : session.finishedAt ? 'finished' : 'partial', what); assert.ok(v.progress.done <= v.progress.total, what);
  }
}
test('800 random logging sequences match a plain list of what was lifted', () => {
  if (process.env.LB_SEED) return scenario(Number(process.env.LB_SEED));
  for (let seed = 1; seed <= 800; seed++) scenario(seed);
  if (process.env.LB_STATS) console.log(JSON.stringify(stats));
  for (const op of ['done', 'add', 'draft', 'fail', 'retry', 'correct', 'swap', 'undo', 'finish', 'template', 'late', 'again']) assert.ok(stats[op] >= 200, `${op} ran only ${stats[op]} times`);
});
