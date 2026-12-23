// Schema 2 → 3 (SCHEDULING_SPEC §10, ROLLBACK_SPEC §6). Pure and synchronous, so the same function
// runs in the read-only preflight, inside the database's versionchange transaction, on a fresh v1
// migration, and on a schema-2 backup. It never changes its input and never guesses: anything it
// can't derive is reported, and a contradiction is a problem that stops the upgrade.
import { addDays, dayDiff, toKey } from './dates.js';
import { validateDataset, validateMeta, RECORD_STORES, SCHEMA } from './dataset.js';
import { SEQSTATE_ID } from './ids.js';

const V1_SNAPSHOT_ID = 'v1-at-migration', V1_ROUTINES = 'liftbuddy:routines';
const live = r => r && !r.deleted;
const sorted = a => [...a].sort((x, y) => x - y);

/**
 * @param stores  { ...record stores, drafts, backups, meta } at schema 2
 * @param today   the migration's local date, when known; otherwise it comes from meta.migratedFrom.at
 * @returns { problems, stores, report }; `stores` is only usable when `problems` is empty
 */
export function upgradeToV3(stores, opts = {}) {
  try { return upgrade(stores, opts); }
  catch (e) { return { problems: [`upgrade: malformed data (${e && e.message || e})`], stores: null, report: null }; }
}
function upgrade(input, { today } = {}) {
  const problems = [], report = { unmatchedWeights: 0, unmappedKeys: [] };
  if (!input.meta || input.meta.schemaVersion !== 2) return { problems: ['meta: not schema 2'], stores: null, report };
  const out = { ...input, ...Object.fromEntries(RECORD_STORES.map(s => [s, input[s] || []])), drafts: input.drafts || [], backups: input.backups || [] };
  const at = input.meta.migratedFrom && input.meta.migratedFrom.at;

  // ---------- schedule ----------
  if (out.seqstate.length > 1) problems.push('seqstate: more than one record');
  const old = out.seqstate[0] || null;
  let state;
  if (old) state = { ...old, rev: 1, nextRev: 2, missRecordedFor: null, pendingActivation: null, scheduleVersion: 1 };
  else {
    // Cycle Mode was off, or its default cycle no longer existed: valid, just no active plan.
    let last = addDays(today || toKey(new Date(at)), -1);
    const lastRecord = out.dayrecords.filter(live).map(d => d.date).sort().at(-1);
    const firstPin = out.overrides.filter(live).map(o => o.date).sort()[0];
    if (lastRecord && last < lastRecord) last = lastRecord;
    if (firstPin && last >= firstPin) last = addDays(firstPin, -1);
    if (lastRecord && last < lastRecord) problems.push(`schedule: a day record (${lastRecord}) is on or after a planned day (${firstPin})`);
    state = { id: SEQSTATE_ID, sequenceId: null, pointer: 0, consumedAhead: [], lastRolloverDate: last,
      rev: 1, nextRev: 2, missRecordedFor: null, pendingActivation: null, scheduleVersion: 1, updatedAt: at, deleted: false };
  }
  out.seqstate = [state];
  out.overrides = out.overrides.map(o => {
    const occ = old && live(o) ? { rev: 1, n: old.pointer + dayDiff(addDays(old.lastRolloverDate, 1), o.date) } : null;
    return { ...o, consumes: occ, pinnedOver: occ && { ...occ }, kind: 'migrated', actionId: null, actionSize: 1, prior: null };
  });
  if (old) {
    // Phase 2 wrote both from one formula and never edits either, so a difference means damage.
    const derived = sorted(out.overrides.filter(o => o.consumes).map(o => o.consumes.n));
    if (JSON.stringify(derived) !== JSON.stringify(sorted(old.consumedAhead || [])))
      problems.push(`seqstate: consumedAhead [${old.consumedAhead}] doesn't match the planned days [${derived}]`);
  }

  // ---------- Exercise.v1Keys ----------
  const byKey = new Map(), exIds = new Set(out.exercises.map(e => e.id));
  for (const w of out.importedWeights) {
    if (w.exerciseId === null) { report.unmatchedWeights++; continue; } // valid: kept as it is, never linked by guessing
    if (!exIds.has(w.exerciseId)) { problems.push(`importedWeights: "${w.sourceKey}" is linked to an exercise that doesn't exist`); continue; }
    if (byKey.has(w.sourceKey) && byKey.get(w.sourceKey) !== w.exerciseId) problems.push(`importedWeights: "${w.sourceKey}" is linked to two different exercises`);
    byKey.set(w.sourceKey, w.exerciseId);
  }
  const snapshot = out.backups.find(b => b.id === V1_SNAPSHOT_ID);
  if (!snapshot) problems.push('backups: the v1 snapshot taken at migration is missing');
  const raw = snapshot && snapshot.records.find(r => r.key === V1_ROUTINES);
  for (const r of raw ? JSON.parse(raw.value) : []) for (const e of r.exercises || []) {
    const key = `${r.id}:${e.name}`, name = e.name.trim();
    if (byKey.has(key)) continue;
    const routines = out.routines.filter(x => x.v1Id === r.id);
    const inSlots = new Set(routines.flatMap(x => x.slots.flatMap(s => s.exerciseIds)));
    const found = out.exercises.filter(x => inSlots.has(x.id) && (x.name === name || (x.aliases || []).includes(name)));
    if (found.length === 1) byKey.set(key, found[0].id); else if (!report.unmappedKeys.includes(key)) report.unmappedKeys.push(key);
  }
  const keysOf = new Map();
  for (const [k, ex] of byKey) { if (!keysOf.has(ex)) keysOf.set(ex, []); keysOf.get(ex).push(k); }
  out.exercises = out.exercises.map(e => ({ ...e, v1Keys: (keysOf.get(e.id) || []).sort() }));

  out.meta = { ...input.meta, schemaVersion: SCHEMA };
  problems.push(...validateDataset(Object.fromEntries(RECORD_STORES.map(s => [s, out[s]])), { drafts: out.drafts }), ...validateMeta(out.meta));
  return { problems, stores: out, report };
}
