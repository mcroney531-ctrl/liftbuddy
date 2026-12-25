// Logging a workout: drafts, ✓, Add another, Correct, undo, Finish, and what Day shows (TECHNICAL_ARCHITECTURE §5, §5.1).
import test from 'node:test';
import assert from 'node:assert/strict';
import * as S from '../../v2/js/model/session.js';
import { rollover } from '../../v2/js/model/schedule.js';
import { NS, uuidv5Sync } from '../../v2/js/model/ids.js';
import { make, done, go, run, ctx, apply, last, entry, view, slotOf, refused, migrated, freeze, id, X, PUSH, UPPER, s1, s2, s3, u1, D, TODAY } from './lib/logbook.js';
import * as sched from './lib/sched.js';

const eq = assert.equal, same = assert.deepEqual;
const on = (n, o) => ({ date: D(n), routineId: PUSH, ...o }), tap = (slotId, exerciseId, weight, o) => on(20, { slotId, exerciseId, weight, ...o });
const edit = (d, f) => { const c = structuredClone(d); f(c); return c; };
const status = (d, n = 20, today) => view(d, n, PUSH, today).status;

test('weight input: 0 to 2,000, two decimals, or blank (O11, Q-H)', () => {
  for (const [t, w] of [['', null], ['  ', null], ['0', 0], ['135', 135], [' 72.5 ', 72.5], ['.25', 0.25], ['45.', 45], ['2000', 2000], ['0072', 72]]) eq(S.parseWeight(t), w, t);
  for (const t of ['-5', '2000.01', '1.234', '1,5', '1e3', 'abc', '.', '5 lb', 'Infinity', '1.2.3']) refused(() => S.parseWeight(t), 'weight');
});
test('weight steps: ±5 from the field, or from the previous weight, or 0; never past the limits', () => {
  for (const [args, w] of [[[135, null, 1], 140], [[135, 200, -1], 130], [[null, 135, 1], 140], [[null, 135, -1], 130], [[null, null, 1], 5], [[null, null, -1], 0], [[3, null, -1], 0], [[0, 135, 1], 5],
    [[0.56, null, 1], 5.56], [[72.55, null, 1], 77.55], [[0.1, null, 1], 5.1], [[1998, null, 1], 2000], [[2500, null, 1], 2500], [[2500, null, -1], 2000]]) eq(S.stepWeight(...args), w, String(args));
});
test('a stored weight outside the limits is kept, shown and can be logged unchanged; a new one can\'t be entered', () => {
  const d = { ...make(), importedWeights: [migrated(1, X.bench, 2500), migrated(2, X.fly, 72.125)] };
  eq(slotOf(d, 20, PUSH, s1).current.weight, 2500); const a = done(d, 20, PUSH, s1, X.bench, 2500); eq(last(a, X.bench), 2500);
  eq(last(done(d, 20, PUSH, s2, X.fly, 72.125), X.fly), 72.125); eq(last(go(a, 'correctEntry', on(20, { seen: entry(a, s1), weight: 100 })), X.bench), 100);
  for (const w of [2501, 72.125, -5, NaN, '135', Infinity]) for (const f of ['prepareEntry', 'saveDraft']) refused(() => run(d, f, tap(s1, X.bench, w)), 'weight');
  refused(() => run(d, 'saveDraft', tap(s1, X.bench, undefined, { sets: [{ weight: 100 }, { weight: 3000 }] })), 'weight');
  refused(() => run(a, 'correctEntry', on(20, { seen: entry(a, s1), weight: 2600 })), 'weight'); refused(() => run(d, 'commitEntry', tap(s1, X.bench, 2501, { entryId: id('e', 1) })), 'weight');
});
test('opening a day writes nothing; the first ✓ creates the session, with its snapshot and no old targets', () => {
  const d = make(); eq(status(d), 'planned'); eq(status(d, 10), 'missed');
  const a = done(d, 20, PUSH, s1, X.bench, 135), [s] = a.sessions; eq(a.sessions.length, 1); eq(s.id, uuidv5Sync(NS.session, `${TODAY}:${PUSH}`)); same(a.drafts, []);
  same(s.routineSnapshot.slots[0], { id: s1, num: '1', label: 'Press', required: true, exerciseIds: [X.bench, X.incline] }); same([s.routineSnapshot.name, s.routineSnapshot.colorId], ['Push', 'red']);
  const e = entry(a, s1); same([e.exerciseName, e.weight, e.sessionId], ['bench', 135, s.id]);
  const b = done(a, 20, PUSH, s2, X.fly, 30); eq(b.sessions.length, 1); same(b.sessions[0].routineSnapshot, s.routineSnapshot);
});
test('status and progress: only required slots count, each once; a bonus never adds to it', () => {
  let d = done(make(), 20, PUSH, s3, X.dip, null); eq(status(d), 'partial'); same(view(d, 20, PUSH).progress, { done: 0, total: 2 });
  d = done(d, 20, PUSH, s1, X.bench, 135); d = done(d, 20, PUSH, s1, X.incline, 50, { add: true }); same(view(d, 20, PUSH).progress, { done: 1, total: 2 }); eq(status(d), 'partial');
  d = done(d, 20, PUSH, s2, X.fly, 30); eq(status(d), 'complete'); eq(status(d, 20, D(28)), 'complete');
  d = done(d, 20, PUSH, s3, X.dip, 10, { add: true }); same(view(d, 20, PUSH).progress, { done: 2, total: 2 }); eq(d.sessions.length, 1);
  eq(status(go(d, 'undoEntry', on(20, { seen: entry(d, s2) }))), 'partial');
});
test('Finish: ends a partial workout early; reopened by clearing it, or by undoing everything', () => {
  const fin = (d, finished = true) => run(d, 'finishSession', on(20, { finished }));
  refused(() => fin(make()), 'empty'); let d = done(make(), 20, PUSH, s1, X.bench, 135); const f = fin(d).data; eq(status(f), 'finished'); eq(status(done(f, 20, PUSH, s3, X.dip, 10)), 'finished'); // a bonus afterwards doesn't reopen it
  eq(fin(f).changes, null); eq(fin(d, false).changes, null);
  eq(status(fin(f, false).data), 'partial'); assert.ok(!('finishedAt' in fin(f, false).data.sessions[0]));
  const c = done(f, 20, PUSH, s2, X.fly, 30); eq(status(c), 'complete'); eq(fin(done(d, 20, PUSH, s2, X.fly, 30)).changes, null);
  const none = go(f, 'undoEntry', on(20, { seen: entry(f, s1) })); eq(status(none), 'planned'); eq(status(done(none, 20, PUSH, s1, X.bench, 135)), 'partial'); refused(() => fin(none), 'empty');
});
test('✓ tried again: the same action keeps its entry id, through a failure or a reload, and is saved once', () => {
  const args = tap(s1, X.bench, 135), p = run(make(), 'prepareEntry', args); same(p.data.entries, []); eq(p.data.drafts[0].slots[s1].pendingEntryId, p.entryId); eq(slotOf(p.data, 20, PUSH, s1).current.unsaved, true);
  const again = run(p.data, 'prepareEntry', args); eq(again.entryId, p.entryId); eq(again.changes, null);
  const typed = go(p.data, 'saveDraft', args); eq(typed.drafts[0].slots[s1].pendingEntryId, p.entryId); eq(go(p.data, 'saveDraft', { ...args, weight: 136 }).drafts[0].slots[s1].pendingEntryId, undefined);
  const other = run(p.data, 'prepareEntry', { ...args, weight: 140 }); assert.notEqual(other.entryId, p.entryId); // a new action
  const a = go(p.data, 'commitEntry', { ...args, entryId: p.entryId }), r = run(a, 'commitEntry', { ...args, entryId: p.entryId }); eq(r.changes, null); eq(r.entry.id, p.entryId); eq(a.entries.length, 1);
  refused(() => run(a, 'commitEntry', { ...args, weight: 140, entryId: p.entryId }), 'stale'); // not saved, so it doesn't say so
  const undone = go(a, 'undoEntry', on(20, { seen: entry(a, s1) })); refused(() => run(undone, 'commitEntry', { ...args, entryId: p.entryId }), 'stale'); // an old retry can't bring it back
  const redo = done(undone, 20, PUSH, s1, X.bench, 135); eq(redo.entries.length, 2); eq(redo.entries.filter(e => !e.deleted).length, 1);
});
test('a slot is completed once; a second performance needs Add another, and overwrites nothing', () => {
  const a = done(make(), 20, PUSH, s1, X.bench, 135); for (const f of ['prepareEntry', 'saveDraft']) refused(() => run(a, f, tap(s1, X.bench, 140)), 'covered');
  refused(() => run(a, 'commitEntry', tap(s1, X.incline, 50, { entryId: id('e', 900000) })), 'covered'); refused(() => run(make(), 'prepareEntry', tap(s1, X.bench, 135, { add: id('e', 1) })), 'stale'); refused(() => run(make(), 'startAdd', tap(s1, X.bench)), 'stale');
  const b = done(a, 20, PUSH, s1, X.bench, 135, { add: true }); eq(b.entries.length, 2); same(b.entries[0], a.entries[0]);
  same(slotOf(b, 20, PUSH, s1).entries.map(e => e.weight), [135, 135]); eq(slotOf(b, 20, PUSH, s1).current, null);
});
test('Add another: its draft shows on the covered slot, and only its own action can change or cancel it', () => {
  let d = done(make(), 20, PUSH, s1, X.bench, 135); const started = run(d, 'startAdd', tap(s1, X.incline)), { add } = started; d = go(started.data, 'saveDraft', tap(s1, X.incline, 50, { add }));
  const more = run(d, 'startAdd', tap(s1, X.bench)); same([more.add, more.changes, more.seen.weight], [add, null, 50]); // the open one is continued
  const s = slotOf(d, 20, PUSH, s1); eq(s.entries.length, 1); same([s.current.exerciseId, s.current.weight, s.current.action], [X.incline, 50, add]);
  same(go(d, 'dropDraft', on(20, { slotId: s1, add })).drafts, []); eq(run(d, 'dropDraft', on(20, { slotId: s1, add: id('e', 1) })).changes, null); eq(run(d, 'dropDraft', on(20, { slotId: s1 })).changes, null);
});
test('PR9-L1: only the action the draft still holds is saved; anything newer stays', () => {
  const p = run(make(), 'prepareEntry', tap(s1, X.bench, 100)), commit = d => run(d, 'commitEntry', tap(s1, X.bench, 100, { entryId: p.entryId })), left = (d, w) => { const c = freeze(d); refused(() => commit(c), 'stale'); eq(slotOf(c, 20, PUSH, s1).current.weight, w); };
  left(go(p.data, 'saveDraft', tap(s1, X.bench, 120)), 120); left(go(p.data, 'saveDraft', tap(s1, X.incline, 100)), 100); left(go(p.data, 'saveDraft', tap(s1, X.bench)), null); left(go(p.data, 'dropDraft', on(20, { slotId: s1 })), null); // cancelled
  const q = run(p.data, 'prepareEntry', tap(s1, X.bench, 120)); left(q.data, 120); eq(go(q.data, 'commitEntry', tap(s1, X.bench, 120, { entryId: q.entryId })).entries[0].weight, 120); // a newer action isn't harmed
  refused(() => run(make(), 'commitEntry', tap(s1, X.bench, 100, { entryId: id('e', 5) })), 'stale'); refused(() => run(p.data, 'commitEntry', tap(s1, X.bench, 105, { entryId: p.entryId })), 'stale'); // never prepared
  eq(commit(go(p.data, 'saveDraft', tap(s2, X.fly, 30))).data.drafts[0].slots[s2].weight, 30); // another slot's draft doesn't matter, and stays
  // the same for an addition
  const a = run(done(make(), 20, PUSH, s1, X.bench, 135), 'startAdd', tap(s1, X.incline)), args = tap(s1, X.incline, 50, { add: a.add }), r = run(a.data, 'prepareEntry', args), save = d => run(d, 'commitEntry', { ...args, entryId: r.entryId }); eq(r.entryId, a.add);
  const typed = go(r.data, 'saveDraft', { ...args, weight: 55 }); refused(() => save(typed), 'stale'); eq(slotOf(typed, 20, PUSH, s1).current.weight, 55); refused(() => save(go(r.data, 'dropDraft', on(20, { slotId: s1, add: a.add }))), 'stale'); eq(save(r.data).data.entries.length, 2);
});
test('PR9 round 2: ✓ on an outdated screen is refused, and the newer draft stays', () => {
  const shown = slotOf(make(), 20, PUSH, s1).seen; eq(shown, null); const newer = run(make(), 'saveDraft', tap(s1, X.bench, 120)); refused(() => run(newer.data, 'prepareEntry', tap(s1, X.bench, 100, { seen: shown })), 'stale'); eq(slotOf(newer.data, 20, PUSH, s1).current.weight, 120);
  same(newer.seen, slotOf(newer.data, 20, PUSH, s1).seen); assert.ok(run(newer.data, 'prepareEntry', tap(s1, X.bench, 125, { seen: newer.seen })).entryId); // its own last draft, with a number typed since
  refused(() => run(go(newer.data, 'dropDraft', on(20, { slotId: s1 })), 'prepareEntry', tap(s1, X.bench, 120, { seen: newer.seen })), 'stale'); refused(() => run(go(newer.data, 'saveDraft', tap(s1, X.incline, 120)), 'prepareEntry', tap(s1, X.bench, 120, { seen: newer.seen })), 'stale');
  const p = run(newer.data, 'prepareEntry', tap(s1, X.bench, 120, { seen: newer.seen })); eq(run(p.data, 'prepareEntry', tap(s1, X.bench, 120, { seen: newer.seen })).entryId, p.entryId); refused(() => run(p.data, 'prepareEntry', tap(s1, X.bench, 100, { seen: shown })), 'stale'); // the same action again; a different one
  assert.ok(run(go(newer.data, 'saveDraft', tap(s2, X.fly, 30)), 'prepareEntry', tap(s1, X.bench, 120, { seen: newer.seen })).entryId); assert.throws(() => S.prepareEntry(make(), tap(s1, X.bench, 1), ctx()), TypeError);
  const a = run(done(make(), 20, PUSH, s1, X.bench, 135), 'startAdd', tap(s1, X.incline)), typed = go(a.data, 'saveDraft', tap(s1, X.incline, 55, { add: a.add })); refused(() => run(typed, 'prepareEntry', tap(s1, X.incline, 50, { add: a.add, seen: a.seen })), 'stale'); eq(slotOf(typed, 20, PUSH, s1).current.weight, 55);
});
test('PR9 round 2: entries whose session is gone are never adopted by a new one', () => {
  const full = done(done(make(), 20, PUSH, s1, X.bench, 200), 10, PUSH, s1, X.bench, 70);
  for (const deleted of [false, true]) {
    const d = freeze({ ...full, sessions: full.sessions.filter(s => s.date !== TODAY), entries: full.entries.map((e, i) => (i ? e : { ...e, deleted })) }), args = tap(s2, X.fly, 30, { seen: null });
    refused(() => view(d, 20, PUSH), 'damaged'); refused(() => S.prepareEntry(d, args, ctx()), 'damaged'); refused(() => S.commitEntry(d, { ...args, entryId: id('e', 5) }, ctx()), 'damaged'); refused(() => S.saveDraft(d, args, ctx()), 'damaged');
    eq(last(d, X.bench), 70); eq(view(d, 19, PUSH).slots[0].current.weight, 70); assert.ok(S.prepareEntry(d, { ...args, date: D(19) }, ctx()).entryId); assert.ok(S.prepareEntry(d, { date: TODAY, routineId: UPPER, slotId: id('c', 12), exerciseId: X.row, weight: 5, seen: null }, ctx()).entryId);
  }
});
test('PR9-L2: a late repeat of an addition is the same one; a new addition is new, even with identical values', () => {
  const base = done(make(), 20, PUSH, s1, X.bench, 135), a = run(base, 'startAdd', tap(s1, X.bench)), args = tap(s1, X.bench, 135, { add: a.add }), one = done(a.data, 20, PUSH, s1, X.bench, 135, { add: a.add }); eq(one.entries.length, 2);
  const again = run(one, 'prepareEntry', args); eq(again.changes, null); eq(again.entryId, a.add); const r = run(one, 'commitEntry', { ...args, entryId: again.entryId }); eq(r.changes, null); eq(r.entry.id, a.add); // however late, it says it's saved
  const b = run(one, 'startAdd', tap(s1, X.bench)); assert.notEqual(b.add, a.add); eq(run(b.data, 'prepareEntry', args).changes, null); eq(slotOf(b.data, 20, PUSH, s1).current.action, b.add); // the old tab doesn't touch the new form
  refused(() => run(b.data, 'saveDraft', args), 'stale'); const two = done(b.data, 20, PUSH, s1, X.bench, 135, { add: b.add }); same(two.entries.map(e => e.weight), [135, 135, 135]); eq(new Set(two.entries.map(e => e.id)).size, 3);
  refused(() => run(one, 'saveDraft', { ...args, weight: 140 }), 'stale'); same(one.drafts, []); // a late keystroke doesn't open a new form
  refused(() => run(one, 'prepareEntry', { ...args, weight: 140 }), 'stale'); const undone = go(one, 'undoEntry', on(20, { seen: one.entries[1] })); refused(() => run(undone, 'prepareEntry', args), 'stale'); // undone stays undone
});
test('drafts: kept per slot, own weight per exercise, and blank is kept as blank (L31)', () => {
  let d = done(done(make(), 10, PUSH, s1, X.bench, 135), 11, PUSH, s1, X.incline, 50); eq(slotOf(d, 20, PUSH, s1).current.exerciseId, X.incline);
  d = go(d, 'saveDraft', tap(s1, X.incline, 60)); d = go(d, 'saveDraft', tap(s2, X.fly, 30)); same(slotOf(d, 20, PUSH, s1).current, { exerciseId: X.incline, weight: 60, typed: true, unsaved: false });
  d = go(d, 'saveDraft', tap(s1, X.bench)); same(slotOf(d, 20, PUSH, s1).current, { exerciseId: X.bench, weight: 135, typed: false, unsaved: false }); eq(slotOf(d, 20, PUSH, s2).current.weight, 30);
  same(slotOf(d, 20, PUSH, s1).alternatives.map(a => a.last.weight), [135, 50]); eq(slotOf(go(d, 'saveDraft', tap(s1, X.bench, null)), 20, PUSH, s1).current.weight, null);
  eq(d.sessions.length, 2); eq(last(d, X.fly), null); // no session, no history
});
test('preselection: draft, then the last completed choice if it\'s available, then the first available (O6)', () => {
  let d = make(); eq(slotOf(d, 20, PUSH, s1).current.exerciseId, X.bench); d = done(d, 10, PUSH, s1, X.incline, 50); eq(slotOf(d, 20, PUSH, s1).current.exerciseId, X.incline);
  const gone = edit(d, c => { c.exercises[1].archived = true; }); eq(slotOf(gone, 20, PUSH, s1).current.exerciseId, X.bench); eq(slotOf(edit(d, c => { c.routines[0].slots[0].exerciseIds = [X.bench]; }), 20, PUSH, s1).current.exerciseId, X.bench);
  eq(slotOf(edit(gone, c => { c.exercises[0].archived = true; }), 20, PUSH, s1).current, null); eq(slotOf(edit(gone, c => { c.exercises[0].archived = true; }), 10, PUSH, s1).entries.length, 1);
});
test('a workout keeps the template it started with; without a session it follows the routine', () => {
  const change = c => { const [a, b] = c.routines[0].slots; c.routines[0].slots = [{ ...b, exerciseIds: [X.fly] }, { ...a, id: id('c', 9), exerciseIds: [X.dip] }]; c.routines[0].name = 'New'; c.exercises[0].name = 'renamed'; };
  let d = done(make(), 20, PUSH, s1, X.bench, 135); d = go(d, 'saveDraft', tap(s2, X.incline, 55)); const later = edit(d, change), v = view(later, 20, PUSH);
  same([v.name, v.slots.map(s => s.id)], ['Push', [s1, s2, s3]]); eq(v.slots[1].current.weight, 55); eq(v.staleDraft, false); eq(v.slots[0].entries[0].exerciseName, 'bench'); eq(done(later, 20, PUSH, s2, X.incline, 55).entries.length, 2);
  // no session: a slot that's gone and an exercise that isn't a choice any more lose their draft; the rest stays
  let p = go(make(), 'saveDraft', tap(s1, X.bench, 135)); p = go(p, 'saveDraft', tap(s2, X.incline, 55)); const w = edit(p, change), n = view(w, 20, PUSH); eq(n.staleDraft, true); same(n.slots.map(s => s.current.exerciseId), [X.fly, X.dip]);
  same(go(w, 'dropDraft', on(20)).drafts, []); refused(() => run(w, 'prepareEntry', tap(s1, X.bench, 135)), 'slot'); refused(() => run(w, 'prepareEntry', tap(s2, X.incline, 55)), 'alternative');
  const half = edit(p, c => { c.routines[0].slots[0].exerciseIds = [X.dip]; }); same(Object.keys(go(half, 'dropDraft', on(20)).drafts[0].slots), [s2]);
});
test('Correct, same exercise: changed in place, and it doesn\'t become more recent', () => {
  let d = done(make(), 10, PUSH, s1, X.bench, 135); d = done(d, 14, PUSH, s1, X.bench, 145); const seen = d.entries[0], r = run(d, 'correctEntry', on(10, { seen, weight: 130 }));
  same([r.entry.id, r.entry.weight, r.entry.completedAt], [seen.id, 130, seen.completedAt]); assert.ok(r.entry.correctedAt > seen.completedAt); eq(last(r.data, X.bench), 145); eq(r.data.entries.length, 2);
  eq(run(d, 'correctEntry', on(10, { seen, weight: 135 })).changes, null); eq(last(go(d, 'correctEntry', on(14, { seen: d.entries[1], weight: 150 })), X.bench), 150);
  const sets = [{ weight: 100 }, { weight: 110 }], per = run(d, 'correctEntry', on(14, { seen: d.entries[1], sets })).entry; same(per.sets, sets); assert.ok(!('weight' in per));
});
test('Correct, another exercise: a new entry in the same place in time; one already logged there stays', () => {
  let d = done(make(), 20, PUSH, s1, X.bench, 135); d = done(d, 20, PUSH, s1, X.incline, 50, { add: true }); const seen = d.entries[0], args = on(20, { seen, exerciseId: X.incline, weight: 60 }), r = run(d, 'correctEntry', args, { newId: id('e', 900100) });
  eq(r.data.entries.find(e => e.id === seen.id).deleted, true); same([r.entry.correctedFrom, r.entry.completedAt, r.entry.exerciseName], [seen.id, seen.completedAt, 'incline']); same(r.data.entries[1], d.entries[1]); eq(r.data.entries.length, 3);
  eq(last(r.data, X.bench), null); eq(last(r.data, X.incline), 50); // the other one was logged later
  eq(run(r.data, 'correctEntry', args, { newId: id('e', 900100) }).changes, null); refused(() => run(r.data, 'correctEntry', args), 'stale'); refused(() => run(d, 'correctEntry', { ...args, exerciseId: X.fly }), 'alternative');
});
test('a correction or undo of an entry that changed since is refused', () => {
  const d = done(make(), 20, PUSH, s1, X.bench, 135), seen = entry(d, s1), b = go(d, 'correctEntry', on(20, { seen, weight: 140 }));
  refused(() => run(b, 'correctEntry', on(20, { seen, weight: 150 })), 'stale'); refused(() => run(b, 'undoEntry', on(20, { seen })), 'stale'); const u = go(b, 'undoEntry', on(20, { seen: entry(b, s1) })); refused(() => run(u, 'undoEntry', on(20, { seen: u.entries[0] })), 'stale');
});
test('undo: the entry stays as deleted and its values are back in the draft', () => {
  const d = done(make(), 20, PUSH, s1, X.incline, 50), u = go(d, 'undoEntry', on(20, { seen: entry(d, s1) })); eq(u.entries[0].deleted, true); eq(u.sessions.length, 1);
  same(slotOf(u, 20, PUSH, s1).current, { exerciseId: X.incline, weight: 50, typed: true, unsaved: false }); eq(status(u), 'planned');
  const two = done(d, 20, PUSH, s1, X.bench, 135, { add: true }), one = go(two, 'undoEntry', on(20, { seen: entry(two, s1, X.incline) })); same(one.drafts, []); eq(slotOf(one, 20, PUSH, s1).current, null); // still covered
});
test('days to come can\'t be logged, but a started workout can always go on; past days can be filled in', () => {
  refused(() => run(make(), 'prepareEntry', { ...tap(s1, X.bench, 1), date: D(21) }), 'future'); refused(() => run(make(), 'commitEntry', { ...tap(s1, X.bench, 1), date: D(21), entryId: id('e', 1) }), 'future');
  const d = done(make(), 21, PUSH, s1, X.bench, 135, { today: D(21) }); eq(done(d, 21, PUSH, s2, X.fly, 30).entries.length, 2); // the clock went back a day
  eq(done(make(), 2, PUSH, s1, X.bench, 135).sessions[0].date, D(2)); eq(done(d, 21, PUSH, s2, X.fly, 30, { today: D(22) }).sessions.length, 1); // past midnight
});
test('damaged records of this workout refuse it; damage elsewhere doesn\'t block logging', () => {
  const d = done(make(), 20, PUSH, s1, X.bench, 135);
  for (const f of [c => { c.entries[0].slotId = id('c', 99); }, c => { c.entries[0].weight = 'x'; }, c => { c.sessions[0].id = c.entries[0].sessionId = PUSH; }, c => { c.sessions.push({ ...c.sessions[0], id: PUSH }); }, c => { delete c.sessions[0].routineSnapshot; }, c => { c.sessions[0].deleted = true; }]) {
    const c = freeze(edit(d, f)); refused(() => S.prepareEntry(c, tap(s2, X.fly, 30, { seen: null }), ctx()), 'damaged'); refused(() => S.commitEntry(c, tap(s2, X.fly, 30, { entryId: id('e', 1) }), ctx()), 'damaged'); refused(() => view(c, 20, PUSH), 'damaged');
  }
  const past = edit(done(d, 10, PUSH, s2, X.fly, 25), c => { c.entries[1].weight = 'x'; }), v = view(past, 20, PUSH); eq(v.skipped.length, 1); assert.ok(S.prepareEntry(freeze(past), tap(s2, X.fly, 30, { seen: null }), ctx()).entryId);
  refused(() => view({ ...make(), routines: [] }, 20, PUSH), 'missing');
});
test('an unreadable draft is copied aside and doesn\'t block logging', () => {
  const bad = { id: `${TODAY}:${PUSH}`, date: TODAY, routineId: PUSH, slots: 'x', updatedAt: 1 }, d = { ...make(), drafts: [bad] }; eq(view(d, 20, PUSH).staleDraft, true);
  const p = S.prepareEntry(d, tap(s1, X.bench, 135, { seen: null }), ctx()); same(p.changes.quarantine[0].record, bad); same(done(d, 20, PUSH, s1, X.bench, 135).drafts, []);
});
test('G2: only drafts nobody can still want are cleaned up, whatever their date', () => {
  const now = 1e12, long = now - 15 * 864e5, draft = (n, slot = {}, updatedAt = long) => ({ id: `${D(n)}:${PUSH}`, date: D(n), routineId: PUSH, slots: { [s1]: { exerciseId: X.bench, weight: 50, ...slot } }, updatedAt });
  const gone = (drafts, d = make()) => S.oldDrafts({ ...d, drafts }, { today: TODAY, now });
  same(gone([draft(5), draft(6), draft(20), draft(30), { id: 'x' }]), [draft(5).id]); // only browsed, and more than 14 days back
  same(gone([draft(1, { pendingEntryId: id('e', 1) })]), []); // a ✓ or an addition that never finished saving
  same(gone([draft(1, {}, now - 13 * 864e5)]), []); // an old day, being filled in now
  const partial = done(make(), 1, PUSH, s1, X.bench, 50), typed = { ...draft(1), slots: { [s2]: { exerciseId: X.fly, weight: 30 } } }; same(gone([typed], partial), []); // started, not finished
  const full = done(partial, 1, PUSH, s2, X.fly, 30), bonus = { ...draft(1), slots: { [s3]: { exerciseId: X.dip } } }; same(gone([bonus], full), [bonus.id]);
  same(gone([typed], go(partial, 'finishSession', { ...on(1), finished: true })), [typed.id]);
  const undone = go(partial, 'undoEntry', { ...on(1), seen: entry(partial, s1) }); same(gone([draft(1)], undone), []); // Undo put its values there
  same(gone([typed], { ...partial, sessions: [] }), []); same(gone([typed], { ...full, sessions: full.sessions.map(s => ({ ...s, routineSnapshot: {} })) }), []); // damaged: nothing goes
});
test('PR10-B2: a damaged workout keeps its draft, whatever is wrong with it; unrelated abandoned drafts still go', () => {
  const now = 1e12, draft = (n, r, slots) => ({ id: `${D(n)}:${r}`, date: D(n), routineId: r, slots, updatedAt: 1 });
  const mine = draft(1, PUSH, { [s3]: { exerciseId: X.dip, weight: 5 } }), other = draft(2, UPPER, { [u1]: { exerciseId: X.bench, weight: 5 } });
  const full = done(done(make(), 1, PUSH, s1, X.bench, 50), 1, PUSH, s2, X.fly, 30), gone = d => S.oldDrafts({ ...d, drafts: [mine, other] }, { today: TODAY, now });
  same(gone(full), [mine.id, other.id]);
  const first = f => ({ ...full, entries: full.entries.map((e, i) => (i ? e : f(e))) }), session = f => ({ ...full, sessions: full.sessions.map(f) }), wrong = id('9', 9);
  const damage = {
    'weight is text': first(e => ({ ...e, weight: '50' })), 'entry id': first(e => ({ ...e, id: 'x' })), 'no completedAt': first(({ completedAt: _, ...e }) => e), 'slot': first(e => ({ ...e, slotId: wrong })),
    'exercise of another slot': first(e => ({ ...e, exerciseId: X.dip })), 'exercise is gone': { ...full, exercises: full.exercises.filter(x => x.id !== X.fly) }, 'lineage': first(e => ({ ...e, correctedFrom: wrong })),
    'entry of no session': first(e => ({ ...e, sessionId: wrong })), 'entry without a session id': first(({ sessionId: _, ...e }) => e), 'a stray extra entry': { ...full, entries: [...full.entries, { ...full.entries[0], id: wrong, weight: '50' }] },
    'an extra entry of no session': { ...full, entries: [...full.entries, { ...full.entries[0], id: wrong, sessionId: wrong }] }, 'every link is lost': { ...full, sessions: [], entries: full.entries.map(e => ({ ...e, sessionId: wrong })) },
    'wrong session id': { ...session(s => ({ ...s, id: wrong })), entries: full.entries.map(e => ({ ...e, sessionId: wrong })) }, 'session date': session(s => ({ ...s, date: 'x' })), 'session of another routine': session(s => ({ ...s, routineId: UPPER })),
    'two sessions': { ...full, sessions: [...full.sessions, { ...full.sessions[0], id: wrong }] }, 'session is gone': { ...full, sessions: [] }, 'deleted session': session(s => ({ ...s, deleted: true })), 'routine is gone': { ...full, routines: full.routines.filter(r => r.id !== PUSH) },
  };
  for (const [what, d] of Object.entries(damage)) same(gone(d), [other.id], what);
});
test('PR10-B2: an unstarted draft stays if its routine or exercise is missing or malformed; ordinary edits don\'t keep it', () => {
  const now = 1e12, draft = (n, r, slot, exerciseId) => ({ id: `${D(n)}:${r}`, date: D(n), routineId: r, slots: { [slot]: { exerciseId, weight: 5 } }, updatedAt: 1 });
  const mine = draft(1, PUSH, s2, X.fly), other = draft(2, UPPER, u1, X.bench), gone = d => S.oldDrafts({ ...d, drafts: [mine, other] }, { today: TODAY, now }), d0 = make();
  const push = f => ({ ...d0, routines: d0.routines.map(r => (r.id === PUSH ? f(r) : r)) }), fly = f => ({ ...d0, exercises: d0.exercises.map(e => (e.id === X.fly ? f(e) : e)) }), slots = f => push(r => ({ ...r, slots: f(r.slots) }));
  const without = slots(l => l.map(s => ({ ...s, exerciseIds: s.exerciseIds.filter(e => e !== X.fly) })));
  const damage = {
    'routine is missing': { ...d0, routines: d0.routines.filter(r => r.id !== PUSH) }, 'exercise is missing': { ...d0, exercises: d0.exercises.filter(e => e.id !== X.fly) },
    'exercise is missing and the routine no longer lists it': { ...without, exercises: d0.exercises.filter(e => e.id !== X.fly) }, 'another exercise of the routine is missing': { ...d0, exercises: d0.exercises.filter(e => e.id !== X.dip) },
    'routine has no slots list': push(({ slots: _, ...r }) => r), 'a slot is null': slots(l => [null, ...l]), 'routine name': push(r => ({ ...r, name: 5 })), 'exercise name': fly(e => ({ ...e, name: '' })), 'exercise malformed, not listed': { ...without, exercises: fly(e => ({ ...e, archived: 'no' })).exercises },
    'two routines with one id': { ...d0, routines: [...d0.routines, d0.routines[0]] },
  };
  for (const [what, d] of Object.entries(damage)) same(gone(d), [other.id], what);
  const edits = { nothing: d0, 'slot removed': slots(l => l.filter(s => s.id !== s2)), 'choice removed': without, 'all slots removed': slots(() => []), 'routine renamed and archived': push(r => ({ ...r, name: 'New', archived: true })), 'routine deleted in the app': push(r => ({ ...r, deleted: true })), 'exercise archived': fly(e => ({ ...e, archived: true })), 'exercise deleted in the app': fly(e => ({ ...e, deleted: true })) };
  for (const [what, d] of Object.entries(edits)) same(gone(d), [mine.id, other.id], what);
});
test('the scheduling engine and the status agree on done and partial', () => {
  for (const n of [0, 1, 2, 3]) { let d = sched.make(); const r = d.routines[0], args = i => ({ date: sched.MON, routineId: r.id, slotId: r.slots[i].id, exerciseId: r.slots[i].exerciseIds[0], weight: 5, entryId: id('e', 910000 + i) });
    for (let i = 0; i < n; i++) { const c = ctx({ today: sched.MON, newId: args(i).entryId }), { drafts } = S.prepareEntry(d, { ...args(i), seen: null }, c).changes, { sessions, entries } = S.commitEntry({ ...d, drafts }, args(i), c).changes; d = { ...d, sessions, entries: [...d.entries, ...entries] }; }
    const day = rollover(d, sched.ctx(sched.day(1))).data.dayrecords[0], s = S.sessionStatus(d.sessions[0], d.entries, { date: sched.MON, today: sched.day(1) }); eq(day.outcome, { missed: 'missed', partial: 'partial', complete: 'done' }[s]); eq(s, ['missed', 'partial', 'complete', 'complete'][n]); }
});
