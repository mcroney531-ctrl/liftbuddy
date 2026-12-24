// Last weight and movement memory (TECHNICAL_ARCHITECTURE §6, §6.1; ROLLBACK_SPEC §5.3–5.4, RR3b, RR3e).
import test from 'node:test';
import assert from 'node:assert/strict';
import { recall, resolveUncertain, compareOrder } from '../../v2/js/model/carryover.js';
import { make, done, go, last, entry, migrated, exact, unsure, id, X, PUSH, UPPER, s1, s2, u1, D, TODAY } from './lib/logbook.js';

const eq = assert.equal, same = assert.deepEqual;
const memory = (d, slot = s1, routine = PUSH) => recall(d).lastExercise(routine, slot);
const withImports = (d, ...importedWeights) => ({ ...d, importedWeights });

test('last weight: the latest workout date wins, across routines; a backfill typed later doesn\'t', () => {
  let d = done(make(), 10, PUSH, s1, X.bench, 135); eq(last(d, X.bench), 135); eq(last(d, X.fly), null);
  d = done(d, 14, UPPER, u1, X.bench, 145); eq(last(d, X.bench), 145);
  d = done(d, 12, PUSH, s1, X.bench, 200); eq(last(d, X.bench), 145);
  same(recall(d).lastWeight(X.bench), { weight: 145, source: 'entry', id: entry(d, u1).id, date: D(14) });
});
test('last weight: same day by time; same time by id, whatever order the records are stored in', () => {
  let d = done(make(), 10, PUSH, s1, X.incline, 50, { now: 5 }); d = done(d, 10, PUSH, s2, X.incline, 60, { now: 4 }); eq(last(d, X.incline), 50);
  let t = done(make(), 10, PUSH, s1, X.incline, 50, { now: 5, newId: id('e', 900002) }); t = done(t, 10, PUSH, s2, X.incline, 60, { now: 5, newId: id('e', 900001) });
  eq(last(t, X.incline), 50); eq(last({ ...t, entries: [...t.entries].reverse() }, X.incline), 50);
  eq(compareOrder({ date: D(2), time: 1, observationId: 'a' }, { date: D(1), time: 9, observationId: 'z' }), 1);
});
test('last weight: a blank one never replaces a number, but it does count as the last movement (O11)', () => {
  let d = done(make(), 10, PUSH, s1, X.bench, 135); d = done(d, 14, PUSH, s1, X.bench, null); eq(last(d, X.bench), 135);
  d = done(d, 15, PUSH, s1, X.incline, null); eq(last(d, X.incline), null); eq(memory(d), X.incline);
  eq(last(done(d, 16, PUSH, s1, X.bench, 0), X.bench), 0); // zero is a weight
});
test('last weight, per set: the last set with a number, not the heaviest (O5)', () => {
  const sets = (...w) => ({ sets: w.map(weight => ({ weight })) });
  let d = done(make(), 10, PUSH, s1, X.bench, undefined, sets(135, 155, 145)); eq(last(d, X.bench), 145); same(recall(d).lastWeight(X.bench).sets, sets(135, 155, 145).sets);
  d = done(d, 11, PUSH, s1, X.bench, undefined, sets(95, null)); eq(last(d, X.bench), 95);
  d = done(d, 12, PUSH, s1, X.bench, undefined, sets(null, null)); eq(last(d, X.bench), 95);
});
test('drafts, undone and corrected-away entries, and records that can\'t be read never count', () => {
  let d = done(make(), 10, PUSH, s1, X.bench, 135); d = go(d, 'saveDraft', { date: D(12), routineId: PUSH, slotId: s1, exerciseId: X.incline, weight: 80 });
  eq(last(d, X.incline), null); eq(memory(d), X.bench);
  d = done(d, 14, PUSH, s1, X.bench, 150); d = go(d, 'undoEntry', { date: D(14), routineId: PUSH, seen: entry(d, s1) }); eq(last(d, X.bench), 135);
  const bad = { ...d, entries: [...d.entries, { ...d.entries[0], id: id('e', 900009), weight: 'x' }, { ...d.entries[0], id: id('e', 900008), sessionId: id('e', 1), completedAt: 9e9 }] };
  eq(last(bad, X.bench), 135); same(recall(bad).skipped.map(x => x.why), ['bad weight', 'refers to a missing session']);
});
test('movement memory: per slot and routine, by the same order; a correction or an undo changes it back', () => {
  let d = done(make(), 10, PUSH, s1, X.incline, 60); eq(memory(d), X.incline); eq(memory(d, s2), null); eq(memory(d, u1, UPPER), null);
  d = done(d, 8, PUSH, s1, X.bench, 135); eq(memory(d), X.incline); // a backfill
  d = done(d, 12, PUSH, s1, X.bench, 135); eq(memory(d), X.bench);
  const wrong = go(d, 'correctEntry', { date: D(12), routineId: PUSH, seen: entry(d, s1), exerciseId: X.incline, weight: 65 }); eq(memory(wrong), X.incline); eq(last(wrong, X.bench), 135); eq(last(wrong, X.incline), 65);
  eq(memory(go(d, 'undoEntry', { date: D(12), routineId: PUSH, seen: entry(d, s1) })), X.incline);
});
test('migrated weights: only the selected one, only until there\'s a dated weight, with no date', () => {
  const d = withImports(make(), migrated(1, X.bench, 135), migrated(2, X.bench, 225, false), migrated(3, X.fly, 30, false)); eq(last(d, X.bench), 135); eq(last(d, X.fly), null);
  same(recall(d).lastWeight(X.bench), { weight: 135, source: 'migration', id: id('f', 1), date: null }); eq(last(done(d, 1, PUSH, s1, X.bench, 95), X.bench), 95);
});
test('RR3b: a rollback weight keeps its real date, so a late import can\'t beat a newer workout', () => {
  const d = done(make(), 14, PUSH, s1, X.bench, 145, { now: 500 });
  eq(last(withImports(d, exact(1, X.bench, 200, D(13), 900)), X.bench), 145); eq(last(withImports(d, exact(1, X.bench, 150, D(15), 100)), X.bench), 150);
  eq(last(withImports(d, exact(1, X.bench, 150, D(14), 501)), X.bench), 150); eq(last(withImports(d, exact(1, X.bench, 150, D(14), 499)), X.bench), 145);
});
test('one order: an import compares by its event\'s id, never by its own (§5.4)', () => {
  const low = id('1', 1), high = id('8', 1); // stored under ids that sort the other way round
  eq(last(withImports(make(), exact(1, X.bench, 100, D(5), 7, high), exact(2, X.bench, 200, D(5), 7, low)), X.bench), 100);
  eq(last(withImports(make(), exact(1, X.bench, 100, D(5), 7, low), exact(2, X.bench, 200, D(5), 7, high)), X.bench), 200);
});
test('RR3e: weights with an unknown date', () => {
  const old = migrated(1, X.bench, 135), a = unsure(2, X.bench, 145), b = unsure(3, X.bench, 155), dated = done(make(), 14, PUSH, s1, X.bench, 140);
  eq(last(withImports(dated, a), X.bench), 140); eq(recall(withImports(dated, a)).unresolved(X.bench).length, 1); // never by itself
  same(recall(withImports(make(), old, a)).lastWeight(X.bench), { weight: 145, source: 'uncertain', id: a.id, date: null, window: a.window });
  eq(last(withImports(make(), old, a, unsure(3, X.bench, 145)), X.bench), 145); eq(last(withImports(make(), old, a, b), X.bench), 135); // they disagree
  eq(last(withImports(make(), a, b), X.bench), null);
});
test('RR3e: Use, Keep, changing the choice, and what a later workout does', () => {
  const a = unsure(2, X.bench, 145), dated = done(make(), 14, PUSH, s1, X.bench, 140), at = { today: TODAY, now: 1e6 };
  const use = resolveUncertain(a, 'use', at), d = withImports(dated, use);
  same(recall(d).lastWeight(X.bench), { weight: 145, source: 'chosen', id: a.id, date: null, chosenOn: TODAY, window: a.window }); // never a workout date
  same([use.observedAt, use.observedDate], [null, null]); eq(recall(d).unresolved(X.bench).length, 0); eq(memory(d), X.bench);
  eq(last(done(d, 21, PUSH, s1, X.bench, 150, { today: D(21) }), X.bench), 150); eq(last(done(d, 18, PUSH, s1, X.bench, 130), X.bench), 145); // newer, then backfilled
  const keep = resolveUncertain(use, 'keep', { ...at, now: 2e6 }); eq(last(withImports(dated, keep), X.bench), 140); eq(last(withImports(make(), migrated(1, X.bench, 135), keep), X.bench), 135);
  eq(last(withImports(dated, resolveUncertain(keep, 'use', at)), X.bench), 145);
  assert.throws(() => resolveUncertain(a, 'maybe', at), TypeError); assert.throws(() => resolveUncertain(migrated(1, X.bench, 1), 'use', at), TypeError);
});
test('PR9-L4: the same observation is equal, whatever its times say (§5.4)', () => {
  const a = { date: D(1), time: 1, observationId: 'a' }; eq(compareOrder(a, { date: D(9), time: 9, observationId: 'a' }), 0); eq(compareOrder({ date: D(9), time: 9, observationId: 'a' }, a), 0); eq(compareOrder(a, { ...a, observationId: 'b' }), -1);
});
test('PR9-L3: history that doesn\'t hold together is left out and reported, and the rest still counts', () => {
  const good = done(done(make(), 10, PUSH, s1, X.incline, 50), 14, PUSH, s1, X.bench, 145), e = d => d.entries[1], s = d => d.sessions[1], no = id('e', 900050);
  eq(recall(good).skipped.length, 0);
  const cases = { // [damage, the ids it takes out]
    'a slot the session doesn\'t have': [d => { e(d).slotId = id('c', 99); }, d => [e(d).id]],
    'an exercise that wasn\'t a choice there': [d => { e(d).exerciseId = X.row; }, d => [e(d).id]],
    'a missing exercise': [d => { e(d).exerciseId = no; }, d => [e(d).id]],
    'a missing session': [d => { e(d).sessionId = no; }, d => [e(d).id]],
    'corrects a missing entry': [d => { e(d).correctedFrom = no; }, d => [e(d).id]],
    'corrects another workout\'s entry': [d => { e(d).correctedFrom = d.entries[0].id; }, d => [e(d).id]],
    'a session under the wrong id': [d => { s(d).id = e(d).sessionId = no; }, d => [s(d).id, e(d).id]],
    'a session moved to another date': [d => { s(d).date = D(19); }, d => [s(d).id, e(d).id]],
    'a session of a missing routine': [d => { s(d).routineId = no; }, d => [s(d).id, e(d).id]],
    'a session with a broken snapshot': [d => { s(d).routineSnapshot.slots[1].exerciseIds = [no]; }, d => [s(d).id, e(d).id]],
  };
  for (const [name, [f, out]] of Object.entries(cases)) for (const flip of [false, true]) {
    const d = structuredClone(good); f(d); const gone = out(d).sort(); if (flip) { d.entries.reverse(); d.sessions.reverse(); }
    same([last(d, X.bench), last(d, X.incline), last(d, X.row), memory(d)], [null, 50, null, X.incline], name); same(recall(d).skipped.map(x => x.id).sort(), gone, name);
  }
  for (const first of [true, false]) { // an extra session for the same day can't replace the real one, or take it down
    const d = structuredClone(good), extra = { ...s(d), id: no }, fake = { ...e(d), id: id('e', 900051), sessionId: no, weight: 500, completedAt: 9e9 };
    d.sessions = first ? [extra, ...d.sessions] : [...d.sessions, extra]; d.entries = first ? [fake, ...d.entries] : [...d.entries, fake]; eq(last(d, X.bench), 145); same(recall(d).skipped.map(x => x.id).sort(), [no, fake.id].sort());
  }
});
test('PR9-L3: imported weights that contradict each other, or belong to nothing, are left out', () => {
  const d = done(make(), 14, PUSH, s1, X.bench, 145), ev = id('9', 7), pair = [exact(1, X.bench, 200, D(15), 1, ev), exact(2, X.bench, 300, D(16), 1, ev)];
  for (const l of [pair, [...pair].reverse()]) { const x = withImports(d, ...l); eq(last(x, X.bench), 145); eq(recall(x).skipped.length, 2); }
  eq(recall(withImports(d, exact(1, id('d', 99), 200, D(15), 1))).skipped.length, 1);
  const two = [migrated(1, X.fly, 30), migrated(2, X.fly, 40)]; for (const l of [two, [...two].reverse()]) { eq(last(withImports(d, ...l), X.fly), null); eq(recall(withImports(d, ...l)).skipped.length, 2); }
});
test('imported weights: unmatched, non-numeric and removed ones never count', () => {
  eq(last(withImports(make(), exact(1, null, 100, D(5), 7), { ...exact(2, X.bench, null, D(6), 7) }, { ...exact(3, X.bench, 90, D(7), 7), deleted: true }), X.bench), null);
});
