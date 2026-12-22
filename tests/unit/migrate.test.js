// node --test tests/unit   (no dependencies)
import test from 'node:test';
import assert from 'node:assert/strict';
import { migrateV1, parseWeight, normalizeName } from '../../v2/js/migrate/v1-to-v2.js';
import { validateRecord } from '../../v2/js/model/validate.js';
import { project } from '../../v2/js/model/schedule.js';
import { v1Fixture } from '../fixtures/v1-synthetic.js';

const NOW = Date.UTC(2026, 11, 16, 15);
const run = (kv, today, decisions) => migrateV1(kv, { today, now: NOW, decisions });

test('synthetic v1 data migrates with every check passing', async () => {
  const f = v1Fixture();
  const m = await run(f.kv, f.today);
  assert.deepEqual(m.blockers, []);
  for (const c of m.report.checks) assert.ok(c.ok, `${c.name}: expected ${c.expected}, got ${c.actual}`);
  assert.equal(m.ok, true);
});

test('every migrated record passes its validator', async () => {
  const f = v1Fixture();
  const m = await run(f.kv, f.today);
  for (const [store, list] of Object.entries(m.records)) for (const r of list) assert.equal(validateRecord(store, r), null, `${store} ${JSON.stringify(r)}`);
});

test('deterministic: same input and decisions → identical records', async () => {
  const f = v1Fixture();
  const a = await run(f.kv, f.today), b = await run(f.kv, f.today);
  assert.deepEqual(a.records, b.records);
});

test('O4: Bonus (+) and Occasional (★) slots are optional; others required; ungrouped exercise gets its own slot', async () => {
  const f = v1Fixture();
  const { records } = await run(f.kv, f.today);
  const chest = records.routines.find(r => r.v1Id === 'chest');
  assert.deepEqual(chest.slots.map(s => [s.num, s.required]), [['01', true], ['02', true], ['+', false]]);
  const arms = records.routines.find(r => r.v1Id === 'arms');
  assert.deepEqual(arms.slots.map(s => [s.label, s.required]), [['Long Head', true], ['Hammer Curl', true], ['Occasional Only', false]]);
  assert.equal(chest.slots[0].exerciseIds.length, 2); // alternatives share one slot
  assert.deepEqual(records.routines.map(r => [r.v1Id, r.order]), [['chest', 0], ['chest-tri', 1], ['arms', 2], ['mx9k2', 3]]);
});

test('O8: same name across routines is proposed and merged by default; near-duplicates are proposed but never auto-merged', async () => {
  const f = v1Fixture();
  const m = await run(f.kv, f.today);
  const same = m.proposals.merges.find(p => p.kind === 'same-name' && p.names[0] === 'Barbell Bench Press');
  const sim = m.proposals.merges.find(p => p.kind === 'similar');
  assert.ok(same && same.accepted && same.default);
  assert.deepEqual(sim.names, ['Neutral Bar Overhead Ext.', 'Neutral Bar Overhead Extension']);
  assert.equal(sim.accepted, false);
  const names = m.records.exercises.map(e => e.name);
  assert.equal(names.filter(n => n === 'Barbell Bench Press').length, 1);
  assert.ok(names.includes('Neutral Bar Overhead Ext.') && names.includes('Neutral Bar Overhead Extension'));

  // owner accepts the near-duplicate and rejects the same-name merge
  const m2 = await run(f.kv, f.today, { merges: { [sim.id]: true, [same.id]: false } });
  const n2 = m2.records.exercises.map(e => e.name);
  assert.equal(n2.filter(n => n === 'Barbell Bench Press').length, 2);
  const tri = m2.records.exercises.find(e => e.name === 'Neutral Bar Overhead Extension' || e.aliases.includes('Neutral Bar Overhead Extension'));
  assert.ok(tri.aliases.length === 1);
  assert.ok(m2.ok);
});

test('O9 / R3: every old value kept as undated ImportedWeight with provenance; conflicts need an owner choice; no auto-highest', async () => {
  const f = v1Fixture();
  const m = await run(f.kv, f.today);
  const iw = m.records.importedWeights;
  assert.equal(iw.length, Object.keys(f.weights).length + Object.keys(f.lastsession).length);
  assert.ok(iw.every(w => w.origin === 'migration' && !('date' in w) && w.sourceKey && w.raw !== undefined));
  assert.equal(iw.find(w => w.sourceKey === 'arms:Neutral Bar Overhead Ext.').weight, null); // raw "BW+10" kept
  assert.equal(iw.find(w => w.sourceKey === 'chest:Chest Press Machine').weight, 100);
  assert.equal(iw.find(w => w.sourceKey === 'Orphan Lift').exerciseId, null);

  const bench = m.proposals.conflicts.find(c => c.exerciseName === 'Barbell Bench Press');
  assert.deepEqual(bench.options.map(o => o.weight).sort(), [135, 135, 145]);
  assert.equal(bench.chosen, null);
  assert.equal(m.ready, false, 'cannot commit until the owner picks');
  assert.ok(!iw.some(w => w.exerciseId === bench.exerciseId && w.selectedForCarryover), 'nothing auto-selected for a conflict');

  // single distinct value → selected automatically
  assert.ok(iw.find(w => w.sourceKey === 'arms:Hammer Curl').selectedForCarryover);

  const pick = bench.options.find(o => o.weight === 135 && o.sourceKind === 'lastsession').id;
  const m2 = await run(f.kv, f.today, { carryover: { [bench.exerciseId]: pick } });
  assert.equal(m2.ready, true);
  assert.deepEqual(m2.records.importedWeights.filter(w => w.selectedForCarryover && w.exerciseId === bench.exerciseId).map(w => w.id), [pick]);
});

test('form checks: matched to exercises, cleared value kept explicitly, unmatched kept in meta', async () => {
  const f = v1Fixture();
  const m = await run(f.kv, f.today);
  const ex = n => m.records.exercises.find(e => e.name === n);
  assert.equal(ex('Incline DB Press').formCheckUrl, 'https://example.com/a');
  assert.equal(ex('Hammer Curl').formCheckUrl, '');
  assert.deepEqual(m.meta.unmatchedFormChecks, { 'Removed Exercise': 'https://example.com/z' });
});

test('schedule: past assignments → DayRecords, today+ → Overrides; deleted routines become open days; next 28 days match v1', async () => {
  const f = v1Fixture();
  const m = await run(f.kv, f.today);
  assert.deepEqual(m.records.dayrecords.map(d => d.date).sort(), ['2026-12-08', '2026-12-09', '2026-12-15']);
  assert.deepEqual(m.records.overrides.map(o => o.date).sort(), ['2026-12-18', '2026-12-23']);
  assert.equal(m.records.dayrecords.find(d => d.date === '2026-12-08').planned, 'none');
  assert.equal(m.records.dayrecords.find(d => d.date === '2026-12-08').v1Value, 'back-deleted');
  const seq = m.records.sequences[0];
  assert.equal(seq.steps[3], 'none'); // day 4 → deleted routine
  assert.equal(seq.steps[5], 'none'); // day 6 → empty
  assert.ok(m.report.checks.find(c => c.name.startsWith('Next 28 days')).ok);
});

test('a future manual assignment replaces that cycle day without shifting later days (§4.6)', async () => {
  const f = v1Fixture();
  const m = await run(f.kv, f.today);
  const st = m.records.seqstate[0], seq = m.records.sequences[0];
  const view = project({ fromDate: f.today, days: 14, seqState: st, sequence: seq, overridesByDate: new Map(m.records.overrides.map(o => [o.date, o.value])) });
  const rid = v => m.records.routines.find(r => r.v1Id === v).id;
  // Fri 2026-12-18 is overridden to chest; Sat 19 must still be cycle day 6 (open), Mon 21 cycle day 1 (chest)
  assert.equal(view.find(p => p.date === '2026-12-18').planned, rid('chest'));
  assert.equal(view.find(p => p.date === '2026-12-19').planned, 'none');
  assert.equal(view.find(p => p.date === '2026-12-21').planned, rid('chest'));
  assert.equal(view.find(p => p.date === '2026-12-22').planned, rid('arms'));
});

test('cycle mode off: no active sequence; overrides only', async () => {
  const f = v1Fixture();
  const kv = { ...f.kv, 'liftbuddy:settings': JSON.stringify({ cycleMode: false, defaultCycleId: 'cyc1' }) };
  const m = await run(kv, f.today);
  assert.deepEqual(m.records.seqstate.map(x => x.sequenceId), [null]); // schema 3: always one record, here with no active plan
  assert.equal(m.records.sequences.length, 1);
  assert.ok(m.ok);
});

test('unreadable or wrong-shape records block migration (nothing is guessed)', async () => {
  const f = v1Fixture();
  for (const [k, v] of [['liftbuddy:weights', '{bad json'], ['liftbuddy:routines', '{"chest":true}'], ['liftbuddy:week:2026-12-14', '[1,2]']]) {
    const m = await run({ ...f.kv, [k]: v }, f.today);
    assert.equal(m.ok, false, k);
    assert.ok(m.blockers.some(b => b.includes(k)), k);
  }
});

test('missing routines record with other v1 data is a blocker', async () => {
  const f = v1Fixture();
  const { 'liftbuddy:routines': _, ...kv } = f.kv;
  const m = await run(kv, f.today);
  assert.equal(m.ok, false);
});

test('parseWeight and normalizeName', () => {
  assert.equal(parseWeight('135'), 135);
  assert.equal(parseWeight('135.5 lbs'), 135.5);
  assert.equal(parseWeight('BW'), null);
  assert.equal(parseWeight('135/145'), null);
  assert.equal(normalizeName('Neutral Bar Overhead Ext.'), normalizeName('Neutral Bar Overhead Extension'));
});

test('v1.5 backup file: parsed to raw kv; wrong formats and count mismatches refused', async () => {
  const { parseV1Backup } = await import('../../v2/js/migrate/backup-file.js');
  const f = v1Fixture();
  const recs = Object.entries(f.kv).map(([key, value]) => ({ key, value }));
  const ok = parseV1Backup(JSON.stringify({ format: 'liftbuddy-backup', formatVersion: 1, recordCount: recs.length, records: recs }));
  assert.deepEqual(ok.kv, f.kv);
  assert.throws(() => parseV1Backup('{"format":"other"}'));
  assert.throws(() => parseV1Backup('not json'));
  assert.throws(() => parseV1Backup(JSON.stringify({ format: 'liftbuddy-backup', formatVersion: 1, recordCount: 99, records: recs })));
});
