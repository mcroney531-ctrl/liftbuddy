// Whole-dataset integrity: migration and backup refusal paths (PR #4 review B1, B2, should-fix 3).
import test from 'node:test';
import assert from 'node:assert/strict';
import { migrateV1 } from '../../v2/js/migrate/v1-to-v2.js';
import { validateDataset } from '../../v2/js/model/dataset.js';
import { parseV1Backup, parseV2Backup, validateV2Backup } from '../../v2/js/migrate/backup-file.js';
import { v1Fixture } from '../fixtures/v1-synthetic.js';

const NOW = Date.UTC(2026, 11, 16, 15);
const run = (kv, today = '2026-12-16', decisions) => migrateV1(kv, { today, now: NOW, decisions });
const withRoutines = (routines, extra = {}) => ({ ...v1Fixture().kv, 'liftbuddy:routines': JSON.stringify(routines), ...extra });
const clone = x => structuredClone(x);

// A complete, valid v2 backup built from a real migration of the synthetic fixture.
async function validBackup() {
  const f = v1Fixture();
  let m = await run(f.kv, f.today);
  const carryover = Object.fromEntries(m.proposals.conflicts.map(c => [c.exerciseId, c.options[0].id]));
  m = await run(f.kv, f.today, { carryover });
  assert.equal(m.ready, true);
  return { format: 'liftbuddy-v2-backup', formatVersion: 1, exportedAt: 'x', stores: {
    ...clone(m.records), sessions: [], entries: [], drafts: [],
    backups: [{ id: 'v1-at-migration', format: 'liftbuddy-backup', formatVersion: 1, source: 'this device', at: NOW, records: Object.entries(f.kv).map(([key, value]) => ({ key, value })) }],
    meta: { ...m.meta, source: 'this device' } } };
}

test('B1: two v1 routines with the same id block migration (one would overwrite the other)', async () => {
  const r = v1Fixture().routines;
  const m = await run(withRoutines([...r, { ...r[0], name: 'Chest copy' }]));
  assert.equal(m.ok, false); assert.equal(m.ready, false);
  assert.ok(m.blockers.some(b => /share the id "chest"/.test(b)), m.blockers.join('\n'));
  assert.ok(m.report.checks.find(c => c.name === 'Routines').ok === false, 'routine count uses distinct destination ids');
});

test('B1: a whitespace-only exercise name blocks migration', async () => {
  const r = clone(v1Fixture().routines);
  r[2].exercises.push({ name: '   ', sets: 3, reps: 10, group: null });
  const m = await run(withRoutines(r));
  assert.equal(m.ready, false);
  assert.ok(m.blockers.some(b => /exercise with no name/.test(b)), m.blockers.join('\n'));
  assert.ok(m.blockers.some(b => /invalid record: exercises/.test(b)), 'final dataset validation also catches it');
});

test('B1: duplicate cycle ids block migration', async () => {
  const c = v1Fixture().cycles;
  const m = await run({ ...v1Fixture().kv, 'liftbuddy:cycles': JSON.stringify([...c, { ...c[0], name: 'Again' }]) });
  assert.equal(m.ready, false);
  assert.ok(m.blockers.some(b => /Two cycles share the id/.test(b)));
});

test('B1: a ready migration passes whole-dataset validation, and includes that as a check', async () => {
  const f = v1Fixture();
  const m = await run(f.kv, f.today);
  assert.deepEqual(validateDataset(m.records), []);
  assert.ok(m.report.checks.find(c => c.name === 'Every record valid, unique, and linked').ok);
});

test('validateDataset: duplicate ids, broken references, duplicate dates, two starting weights', async () => {
  const f = v1Fixture();
  const base = (await run(f.kv, f.today)).records;
  const cases = {
    'duplicate id': r => r.exercises.push(clone(r.exercises[0])),
    'missing exercise': r => r.routines[0].slots[0].exerciseIds.push('00000000-0000-4000-8000-000000000000'),
    'missing routine': r => r.sequences[0].steps[0] = '00000000-0000-4000-8000-000000000001',
    'missing sequence': r => r.seqstate[0].sequenceId = '00000000-0000-4000-8000-000000000002',
    'duplicate date': r => r.overrides.push({ ...clone(r.overrides[0]), id: '00000000-0000-4000-8000-000000000003' }),
    'second starting weight': r => { const ws = r.importedWeights.filter(w => w.exerciseId === r.importedWeights[0].exerciseId && w.weight !== null); ws.forEach(w => { w.selectedForCarryover = true; }); },
  };
  for (const [name, mutate] of Object.entries(cases)) {
    const r = clone(base); mutate(r);
    assert.ok(validateDataset(r).length > 0, `${name} should be refused`);
  }
});

test('should-fix 3: an unticked merge cannot happen anyway through another ticked merge', async () => {
  const routines = [
    { id: 'a', name: 'A', exercises: [{ name: 'Cable Overhead Extension', sets: 3, reps: 12 }] },
    { id: 'b', name: 'B', exercises: [{ name: 'Cable Overhead Extension', sets: 3, reps: 12 }] },
    { id: 'c', name: 'C', exercises: [{ name: 'Cable Overhead Ext.', sets: 3, reps: 12 }] },
  ];
  const kv = { 'liftbuddy:routines': JSON.stringify(routines) };
  const first = await run(kv);
  const same = first.proposals.merges.find(p => p.kind === 'same-name');
  const sim = first.proposals.merges.find(p => p.kind === 'similar');
  assert.ok(same && sim);
  // owner keeps A/B apart, but accepts the look-alike: that would join A and B through C
  const m = await run(kv, undefined, { merges: { [same.id]: false, [sim.id]: true } });
  assert.equal(m.ready, false);
  assert.ok(m.proposals.merges.find(p => p.id === same.id).contradicted);
  assert.equal(m.report.contradictions, 1);
  // resolving it either way makes it ready again
  assert.equal((await run(kv, undefined, { merges: { [same.id]: true, [sim.id]: true } })).ready, true);
  assert.equal((await run(kv, undefined, { merges: { [same.id]: false, [sim.id]: false } })).ready, true);
  // the preview's merge groups show what will actually be joined
  const g = (await run(kv, undefined, { merges: { [same.id]: true, [sim.id]: true } })).report.exerciseGroups;
  assert.deepEqual(g[0].members.map(x => x.routine), ['A', 'B', 'C']);
});

test('nit 3: each alternative keeps its own v1 sets×reps (hidden legacy metadata)', async () => {
  const r = clone(v1Fixture().routines);
  r[0].exercises[1].reps = 8; // Chest Press Machine differs from the slot's first exercise
  const m = await run(withRoutines(r));
  const slot = m.records.routines.find(x => x.v1Id === 'chest').slots[0];
  const legacy = Object.values(slot.legacyTargets);
  assert.deepEqual(legacy, [{ sets: 3, reps: 12 }, { sets: 3, reps: 8 }]);
});

test('B2: a v1 backup listing the same key twice is refused', () => {
  const file = { format: 'liftbuddy-backup', formatVersion: 1, recordCount: 2, records: [{ key: 'liftbuddy:weights', value: '{}' }, { key: 'liftbuddy:weights', value: '{"x":"1"}' }] };
  assert.throws(() => parseV1Backup(JSON.stringify(file)), /twice/);
});

test('B2: a valid v2 backup passes and survives a text round trip', async () => {
  const b = await validBackup();
  assert.deepEqual(validateV2Backup(b), []);
  assert.deepEqual(parseV2Backup(JSON.stringify(b)), b);
});

test('B2: malformed v2 backups are refused whole', async () => {
  const good = await validBackup();
  const cases = {
    'duplicate exercise ids': b => b.stores.exercises.push(clone(b.stores.exercises[0])),
    'malformed draft': b => b.stores.drafts.push({ nope: true }),
    'meta with only schemaVersion': b => { b.stores.meta = { schemaVersion: 2 }; },
    'missing store': b => { delete b.stores.entries; },
    'unknown store': b => { b.stores.extra = []; },
    'broken reference': b => { b.stores.importedWeights[0].exerciseId = '00000000-0000-4000-8000-000000000009'; },
    'snapshot with a duplicate key': b => b.stores.backups[0].records.push(clone(b.stores.backups[0].records[0])),
    'snapshot value not a string': b => { b.stores.backups[0].records[0].value = 5; },
    'newer format version': b => { b.formatVersion = 2; },
    'invalid record': b => { b.stores.routines[0].order = 'first'; },
  };
  for (const [name, mutate] of Object.entries(cases)) {
    const b = clone(good); mutate(b);
    assert.ok(validateV2Backup(b).length > 0, `${name} should be refused`);
    assert.throws(() => parseV2Backup(JSON.stringify(b)), /nothing was written|isn't supported/, name);
  }
});

// ---------- review round 2, finding 1 ----------
// Phase 2 refused every session and entry. Schema 3 validates them (tests/unit/schema3.test.js), and these two stay refused.
test('R2-1: malformed sessions and entries are refused (GPT reproductions)', async () => {
  const good = await validBackup();
  const sid = '31111111-1111-4111-8111-111111111111';
  const session = { id: sid, date: '2026-12-10', routineId: good.stores.routines[0].id, routineSnapshot: { slots: [null] }, updatedAt: 1, deleted: false };
  const entry = { id: '41111111-1111-4111-8111-111111111111', sessionId: sid, slotId: '51111111-1111-4111-8111-111111111111', exerciseId: good.stores.exercises[0].id, completedAt: 1, sets: 'not a list', updatedAt: 1, deleted: false };
  const a = clone(good); a.stores.sessions.push(session);
  const b = clone(good); b.stores.sessions.push({ ...session, routineSnapshot: { slots: [] } }); b.stores.entries.push(entry);
  for (const x of [a, b]) {
    assert.ok(validateV2Backup(x).some(p => /^(sessions|entries) .*(bad snapshot|bad sets|missing)/.test(p)), JSON.stringify(validateV2Backup(x)));
    assert.throws(() => parseV2Backup(JSON.stringify(x)), /nothing was written/);
  }
});

test('R2-1: a migrated backup must carry its complete v1 snapshot', async () => {
  const good = await validBackup();
  const empty = clone(good); empty.stores.backups = [];
  assert.ok(validateV2Backup(empty).some(p => /snapshot taken at migration is missing/.test(p)));
  const short = clone(good); short.stores.backups[0].records.pop();
  assert.ok(validateV2Backup(short).some(p => /snapshot has \d+ records but the migration recorded/.test(p)));
  const extra = clone(good); extra.stores.backups.push({ ...clone(good.stores.backups[0]), id: 'other' });
  assert.ok(validateV2Backup(extra).some(p => /unknown backup record/.test(p)));
});

test('R2-1: malformed nested fields anywhere in a backup are reported, never thrown', async () => {
  const good = await validBackup();
  const paths = [];
  const walk = (v, path) => {
    if (path.length) paths.push(path);
    if (path[1] === 'backups' && path.length >= 4) return; // snapshot records: one sample is enough
    if (v && typeof v === 'object') for (const k of Object.keys(v)) walk(v[k], [...path, k]);
  };
  walk(good, []);
  const bad = [null, 5, 'x', [], {}, [null]];
  let tried = 0;
  for (const path of paths) for (const val of bad) {
    const b = clone(good);
    let o = b; for (const k of path.slice(0, -1)) o = o[k];
    if (JSON.stringify(o[path.at(-1)]) === JSON.stringify(val)) continue;
    o[path.at(-1)] = val; tried++;
    let res;
    assert.doesNotThrow(() => { res = validateV2Backup(b); }, path.join('.'));
    assert.ok(Array.isArray(res), path.join('.'));
  }
  assert.ok(tried > 1000, `only ${tried} mutations`);
});
