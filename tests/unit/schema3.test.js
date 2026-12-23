// Schema 3: the 2 → 3 upgrade, whole-dataset rules, and backups (SCHEDULING_SPEC §10, ROLLBACK_SPEC §6).
// tests/fixtures/schema2-backups.json is what the merged Phase 2 code (35480d9) produced from the synthetic
// v1 fixture: `cycle` (active plan + pins), `noCycle` (no SeqState, pins), `noCycleNoPins` (no SeqState, no pins).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { upgradeToV3 } from '../../v2/js/model/upgrade.js';
import { validateDataset, RECORD_STORES, sessionIdProblems } from '../../v2/js/model/dataset.js';
import { validateRecord } from '../../v2/js/model/validate.js';
import { prepareV2Backup, parseV2Backup, validateV2Backup } from '../../v2/js/migrate/backup-file.js';
import { project } from '../../v2/js/model/schedule.js';
import { uuidv5, NS, SEQSTATE_ID, sessionId } from '../../v2/js/model/ids.js';
import { addDays, dayDiff } from '../../v2/js/model/dates.js';

const P2 = JSON.parse(readFileSync(new URL('../fixtures/schema2-backups.json', import.meta.url), 'utf8'));
const clone = x => structuredClone(x);
const up = name => { const r = upgradeToV3(clone(P2[name].stores)); assert.deepEqual(r.problems, []); return r; };
const view = (st, from, days = 28) => project({ fromDate: from, days, seqState: st.seqstate[0], sequence: st.sequences.find(s => s.id === (st.seqstate[0] || {}).sequenceId),
  overridesByDate: new Map(st.overrides.map(o => [o.date, o.value])) });
const U = n => `${String(n).padStart(8, '0')}-1111-4111-8111-111111111111`;

test('the fixed SeqState id is the one Phase 2 derived', async () => {
  assert.equal(SEQSTATE_ID, await uuidv5(NS.migrate, 'seqstate:active'));
  assert.equal(P2.cycle.stores.seqstate[0].id, SEQSTATE_ID);
});

test('the SeqState id is enforced by the schema 2 upgrade and by schema 3 validation', async () => {
  const wrong = /seqstate .*fixed SeqState id/, only = (problems, what) => { assert.equal(problems.length, 1, what); assert.match(problems[0], wrong, what); };
  for (const id of [U(1), SEQSTATE_ID.toUpperCase()]) { // both are valid UUIDs
    const s2 = clone(P2.cycle); s2.stores.seqstate[0].id = id;
    only(upgradeToV3(s2.stores).problems, 'schema 2 upgrade');
    only(validateV2Backup(s2), 'schema 2 backup');
    for (const name of ['cycle', 'noCycle']) { // with and without an active plan
      const { stores } = up(name); stores.seqstate[0].id = id;
      only(validateDataset(Object.fromEntries(RECORD_STORES.map(s => [s, stores[s]]))), `schema 3 dataset, ${name}`);
    }
    const s3 = clone(await full()); s3.stores.seqstate[0].id = id;
    only(validateV2Backup(s3), 'schema 3 backup');
  }
});

test('dayDiff counts calendar days across daylight-saving changes', () => {
  for (const d of ['2026-03-07', '2026-10-31', '2026-12-31']) for (const n of [-40, -1, 0, 1, 2, 30]) assert.equal(dayDiff(d, addDays(d, n)), n);
});

test('RS4a: no SeqState becomes one record with no active plan; pins consume nothing', () => {
  for (const name of ['noCycle', 'noCycleNoPins']) {
    const { stores } = up(name);
    assert.equal(stores.seqstate.length, 1);
    const s = stores.seqstate[0];
    assert.equal(s.sequenceId, null); assert.equal(s.lastRolloverDate, '2026-12-15');
    assert.deepEqual([s.rev, s.nextRev, s.pointer, s.consumedAhead, s.pendingActivation, s.missRecordedFor, s.scheduleVersion], [1, 2, 0, [], null, null, 1]);
    assert.ok(stores.overrides.every(o => o.kind === 'migrated' && o.consumes === null && o.pinnedOver === null && o.actionId === null && o.prior === null));
    assert.deepEqual(view(stores, '2026-12-16'), view({ ...P2[name].stores }, '2026-12-16'));
  }
  assert.ok(up('noCycle').stores.overrides.length > 0);
});

test('RS4a: with no SeqState, the rollover date stays between the last day record and the first pin', () => {
  const st = clone(P2.noCycle.stores);
  st.meta.migratedFrom.at += 5 * 864e5; // the device's clock or zone puts the migration after the first pin
  const r = upgradeToV3(st);
  assert.deepEqual(r.problems, []);
  assert.equal(r.stores.seqstate[0].lastRolloverDate, '2026-12-17'); // first pin is the 18th
  st.overrides[0].date = '2026-12-15'; // the same day as a day record: impossible in Phase 2 data
  assert.ok(upgradeToV3(st).problems.some(p => /on or after a planned day/.test(p)));
});

test('RS4b: pins get the occurrence Phase 2 recorded; the next 28 days are unchanged', () => {
  const { stores } = up('cycle'), before = P2.cycle.stores;
  assert.deepEqual(stores.overrides.map(o => o.consumes.n).sort((a, b) => a - b), [...before.seqstate[0].consumedAhead].sort((a, b) => a - b));
  assert.ok(stores.overrides.every(o => o.consumes.rev === 1 && JSON.stringify(o.consumes) === JSON.stringify(o.pinnedOver)));
  assert.deepEqual(view(stores, '2026-12-16'), view(before, '2026-12-16'));
  // nothing Phase 2 stored is lost or changed, only added to
  for (const s of RECORD_STORES) if (s !== 'seqstate') for (const old of before[s]) assert.deepEqual({ ...stores[s].find(x => x.id === old.id), ...old }, stores[s].find(x => x.id === old.id), s);
  assert.deepEqual(stores.sequences, before.sequences); // `none` steps included
  assert.deepEqual(stores.backups, before.backups);
});

test('RS4c (logic): a consumedAhead that disagrees with the pins stops the upgrade', () => {
  for (const f of [s => s.consumedAhead.pop(), s => { s.consumedAhead[0]++; }, s => s.consumedAhead.push(99)]) {
    const st = clone(P2.cycle.stores); f(st.seqstate[0]);
    assert.ok(upgradeToV3(st).problems.some(p => /consumedAhead/.test(p)));
  }
});

test('the upgrade never changes its input, and is repeatable', () => {
  const st = clone(P2.cycle.stores), copy = clone(st);
  const a = upgradeToV3(st), b = upgradeToV3(st);
  assert.deepEqual(st, copy); assert.deepEqual(a, b);
  assert.ok(upgradeToV3(a.stores).problems.length, 'schema 3 is not upgraded twice');
});

test('v1Keys: from linked weights, then from the v1 snapshot; exact v1 spelling', () => {
  const { stores } = up('cycle'), ex = n => stores.exercises.find(e => e.name === n);
  assert.deepEqual(ex('Barbell Bench Press').v1Keys, ['chest-tri:Barbell Bench Press', 'chest:Barbell Bench Press']); // merged (O8)
  assert.deepEqual(ex('Plate Front Raise').v1Keys, ['arms:Plate Front Raise']);                                       // never had a weight
  const st = clone(P2.cycle.stores), rec = st.backups[0].records.find(r => r.key === 'liftbuddy:routines');
  rec.value = rec.value.replace('"Plate Front Raise"', '"Plate Front Raise "'); // v1 keys use the name as typed
  assert.deepEqual(upgradeToV3(st).stores.exercises.find(e => e.name === 'Plate Front Raise').v1Keys, ['arms:Plate Front Raise ']);
});

test('RS4d: unmatched weights are kept and counted; ambiguous names get no key; a contradiction stops it', () => {
  const r = up('cycle'), before = P2.cycle.stores;
  const orphan = before.importedWeights.find(w => w.sourceKey === 'Orphan Lift');
  assert.equal(orphan.exerciseId, null);
  assert.deepEqual(r.stores.importedWeights.find(w => w.id === orphan.id), orphan);
  assert.equal(r.report.unmatchedWeights, 1);
  assert.ok(!r.stores.exercises.some(e => e.v1Keys.includes('Orphan Lift')));

  const two = clone(before), chest = two.routines.find(x => x.v1Id === 'chest'), arms = two.exercises.find(e => e.name === 'Hammer Curl');
  arms.aliases = ['Flat DB / Plate Pullover']; chest.slots[0].exerciseIds.push(arms.id); // two candidates for one name
  const amb = upgradeToV3(two);
  assert.deepEqual(amb.problems, []);
  assert.deepEqual(amb.report.unmappedKeys, ['chest:Flat DB / Plate Pullover']);

  const conflict = clone(before), linked = conflict.importedWeights.filter(w => w.sourceKey === 'chest:Barbell Bench Press');
  assert.equal(linked.length, 2);
  linked[1].exerciseId = conflict.exercises.find(e => e.name === 'Hammer Curl').id;
  assert.ok(upgradeToV3(conflict).problems.some(p => /linked to two different exercises/.test(p)));
  linked[1].exerciseId = U(9);
  assert.ok(upgradeToV3(conflict).problems.some(p => /doesn't exist/.test(p)));
});

test('damaged schema-2 data is reported, never thrown, and never half-upgraded', () => {
  for (const f of [s => { s.meta = null; }, s => { s.overrides = [null]; }, s => { s.backups = []; }, s => { s.exercises[0].name = ''; }, s => { s.seqstate.push({ ...s.seqstate[0], id: U(1) }); },
    s => { s.backups[0].records.find(r => r.key === 'liftbuddy:routines').value = '{'; }]) {
    const st = clone(P2.cycle.stores); f(st);
    let r; assert.doesNotThrow(() => { r = upgradeToV3(st); });
    assert.ok(r.problems.length > 0, f.toString());
  }
});

// A schema-3 dataset with logged workouts, a draft and rollback evidence.
async function full() {
  const { stores } = up('cycle'), routine = stores.routines.find(r => r.v1Id === 'chest'), slot = routine.slots[0], [a, b] = slot.exerciseIds;
  const base = { updatedAt: 5, deleted: false }, sid = await sessionId('2026-12-16', routine.id);
  stores.sessions.push({ id: sid, date: '2026-12-16', routineId: routine.id, ...base,
    routineSnapshot: { name: routine.name, colorId: routine.colorId, slots: routine.slots.map(({ id, num, label, required, exerciseIds }) => ({ id, num, label, required, exerciseIds })) } });
  stores.entries.push({ id: U(20), sessionId: sid, slotId: slot.id, exerciseId: a, exerciseName: 'x', weight: 135, completedAt: 1, updatedAt: 5, deleted: true },
    { id: U(21), sessionId: sid, slotId: slot.id, exerciseId: b, exerciseName: 'y', sets: [{ weight: 100 }, {}], completedAt: 1, correctedFrom: U(20), correctedAt: 2, ...base },
    { id: U(22), sessionId: sid, slotId: slot.id, exerciseId: a, exerciseName: 'x', completedAt: 3, ...base }); // no weight: bodyweight (O11)
  const day = '2026-12-17';
  stores.drafts.push({ id: `${day}:${routine.id}`, date: day, routineId: routine.id, updatedAt: 6, slots: { [slot.id]: { exerciseId: a, weight: 137.5, pendingEntryId: U(23) } } });
  const iw = { exerciseId: a, weight: 140, raw: '140', sourceKey: 'chest:Barbell Bench Press', sourceKind: 'lastsession', origin: 'rollback', selectedForCarryover: false, ...base };
  stores.importedWeights.push({ ...iw, id: U(30), certainty: 'exact', sourceEventId: U(40), observedAt: 7, observedDate: '2026-12-18' },
    { ...iw, id: U(31), certainty: 'uncertain', observedAt: null, observedDate: null, window: { after: 1, before: 9 }, resolution: 'use', resolvedAt: 10, resolvedDate: '2026-12-20' });
  const journal = { format: 1, journalId: U(50), nextSeq: 2, events: [{ seq: 0, id: U(40), type: 'completed', at: 7, localDate: '2026-12-18', key: 'chest:Barbell Bench Press', value: '140' }] };
  stores.backups.push({ id: `v16-journal:${U(50)}`, at: 8, raw: JSON.stringify(journal) },
    { id: 'v1-changes', changes: [{ id: U(31), key: 'chest:Barbell Bench Press', kind: 'lastsession', before: '135', after: '140', window: { after: 1, before: 9 } }] });
  return { format: 'liftbuddy-v2-backup', formatVersion: 1, exportedAt: 'x', stores };
}

test('S20: schema 3 with sessions, entries, drafts and rollback evidence round-trips', async () => {
  const b = await full();
  assert.deepEqual(validateV2Backup(b), []);
  assert.deepEqual(parseV2Backup(JSON.stringify(b)), b);
  assert.deepEqual(await sessionIdProblems(b.stores.sessions), []);
  assert.equal((await sessionIdProblems([{ ...b.stores.sessions[0], id: U(1) }])).length, 1);
});

test('S19: every schema-2 backup is upgraded in memory and accepted', () => {
  for (const name of Object.keys(P2)) {
    const { problems, backup } = prepareV2Backup(clone(P2[name]));
    assert.deepEqual(problems, []); assert.equal(backup.stores.meta.schemaVersion, 3);
    assert.deepEqual(parseV2Backup(JSON.stringify(P2[name])), parseV2Backup(JSON.stringify(backup)));
  }
});

test('schema 3 rules: each broken field or relation is refused', async () => {
  const good = await full(), st = b => b.stores, S = b => st(b).seqstate[0], pin = b => st(b).overrides[0];
  const cases = {
    'newer schema': b => { st(b).meta.schemaVersion = 4; },
    'no SeqState': b => { st(b).seqstate = []; },
    'two SeqStates': b => st(b).seqstate.push({ ...clone(S(b)), id: U(1) }),
    'rev not below nextRev': b => { S(b).rev = S(b).nextRev; },
    'negative pointer': b => { S(b).pointer = -1; },
    'pending plan missing': b => { S(b).nextRev = 3; S(b).pendingActivation = { sequenceId: U(1), rev: 2, pointer: 0, effectiveDate: '2026-12-20' }; },
    'pending plan deleted': b => { const q = { ...clone(st(b).sequences[0]), id: U(2), deleted: true }; st(b).sequences.push(q); S(b).nextRev = 3; S(b).pendingActivation = { sequenceId: q.id, rev: 2, pointer: 0, effectiveDate: '2026-12-20' }; },
    'pending revision never issued': b => { S(b).pendingActivation = { sequenceId: S(b).sequenceId, rev: 2, pointer: 0, effectiveDate: '2026-12-20' }; },
    'occurrence used twice': b => { st(b).overrides[1].consumes = clone(pin(b).consumes); },
    'consumption of a revision never issued': b => { pin(b).consumes.rev = 7; },
    'unknown pin kind': b => { pin(b).kind = 'other'; },
    'pin size 3': b => { pin(b).actionSize = 3; },
    'bad prior': b => { pin(b).prior = { value: 'rest' }; },
    'v1 key on two exercises': b => st(b).exercises[1].v1Keys.push(...st(b).exercises[0].v1Keys),
    'v1Keys missing': b => { delete st(b).exercises[0].v1Keys; },
    'second session for a routine and date': b => st(b).sessions.push({ ...clone(st(b).sessions[0]), id: U(3) }),
    'snapshot without a name': b => { delete st(b).sessions[0].routineSnapshot.name; },
    'snapshot with a null slot': b => { st(b).sessions[0].routineSnapshot.slots.push(null); },
    'entry in a slot the session does not have': b => { st(b).entries[0].slotId = U(4); },
    'entry with bad sets': b => { st(b).entries[1].sets = 'x'; },
    'entry with a negative weight': b => { st(b).entries[0].weight = -5; },
    'correction of a missing entry': b => { st(b).entries[1].correctedFrom = U(5); },
    'draft under the wrong id': b => { st(b).drafts[0].id = 'x'; },
    'draft with a missing exercise': b => { Object.values(st(b).drafts[0].slots)[0].exerciseId = U(6); },
    'exact weight without its event': b => { delete st(b).importedWeights.at(-2).sourceEventId; },
    'same event imported twice': b => st(b).importedWeights.push({ ...clone(st(b).importedWeights.at(-2)), id: U(7) }),
    'uncertain weight claiming a workout date': b => { st(b).importedWeights.at(-1).observedDate = '2026-12-20'; },
    'choice without its time': b => { st(b).importedWeights.at(-1).resolvedAt = null; },
    'migration weight claiming a time': b => { st(b).importedWeights[0].observedAt = 1; },
    'journal stored under another id': b => { st(b).backups[1].id = `v16-journal:${U(8)}`; },
    'journal with events out of order': b => { const s = st(b).backups[1], j = JSON.parse(s.raw); j.events.push(j.events[0]); s.raw = JSON.stringify(j); },
    'unreadable journal': b => { st(b).backups[1].raw = '{'; },
    'malformed v1 change': b => { st(b).backups[2].changes[0].kind = 'other'; },
  };
  for (const [name, f] of Object.entries(cases)) { const b = clone(good); f(b); assert.ok(validateV2Backup(b).length > 0, `${name} should be refused`); }
});

test('a routine made in v2 needs no v1Id; a pin of an older revision may repeat a number', async () => {
  const b = await full(), s = b.stores;
  delete s.routines.at(-1).v1Id; s.seqstate[0].rev = 2; s.seqstate[0].nextRev = 3;
  s.overrides[1].consumes = { rev: 2, n: s.overrides[0].consumes.n };
  assert.deepEqual(validateDataset(Object.fromEntries(RECORD_STORES.map(k => [k, s[k]])), { requireAllStores: true, drafts: s.drafts }), []);
  assert.equal(validateRecord('routines', s.routines.at(-1)), null);
});
