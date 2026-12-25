// Whole-dataset validation (TECHNICAL_ARCHITECTURE §8 rule 3, §9 step 4). Pure.
// Record-level checks are not enough: two valid records with the same id would
// silently replace each other on put(), and a valid slot can point at an exercise
// that doesn't exist. Migration, v2 restore and both commit paths run this before
// anything is written, and refuse the whole dataset on any problem.
import { validateRecord } from './validate.js';
import { isUuid, sessionId, SEQSTATE_ID } from './ids.js';

export const RECORD_STORES = ['exercises', 'routines', 'sequences', 'seqstate', 'overrides', 'dayrecords', 'importedWeights', 'sessions', 'entries'];

// The dataset schema this build writes. Schema 2 is upgraded (upgrade.js); anything newer is refused.
export const SCHEMA = 3;

const obj = v => v !== null && typeof v === 'object' && !Array.isArray(v);
const num = v => typeof v === 'number' && Number.isFinite(v);

// A validator must report malformed input, never throw on it.
export const safely = (label, f) => { try { return f(); } catch (e) { return [`${label}: malformed (${e && e.message || e})`]; } };

/** @returns string[] problems (empty = valid). `records` maps store → array. `onProblem(store, id, why)` gets each one too. */
export function validateDataset(records, opts) { return safely('records', () => checkDataset(records, opts)); }
function checkDataset(records, { requireAllStores = false, drafts = [], onProblem = () => {} } = {}) {
  const problems = [];
  const p = (s, id, why) => { problems.push(`${s}${id !== undefined ? ' ' + id : ''}: ${why}`); onProblem(s, id, why); };
  if (!obj(records)) return ['records: not an object'];
  for (const s of Object.keys(records)) if (!RECORD_STORES.includes(s)) p(s, undefined, 'unknown store');
  // Cross-record checks below see only records that passed their own validator.
  const valid = Object.fromEntries(RECORD_STORES.map(s => [s, []]));
  const list = s => valid[s];
  for (const s of RECORD_STORES) {
    if (records[s] === undefined) { if (requireAllStores) p(s, undefined, 'missing'); continue; }
    if (!Array.isArray(records[s])) { p(s, undefined, 'not a list'); continue; }
    const seen = new Set();
    for (const r of records[s]) {
      const why = validateRecord(s, r);
      if (why) { p(s, r && r.id, why); continue; }
      if (seen.has(r.id)) p(s, r.id, 'duplicate id (one record would replace the other)');
      seen.add(r.id); valid[s].push(r);
    }
  }
  // unique dates (the by_date indexes are unique: a duplicate would abort the write)
  for (const s of ['overrides', 'dayrecords']) {
    const seen = new Set();
    for (const r of list(s)) { if (r && seen.has(r.date)) p(s, r.id, `duplicate date ${r.date}`); r && seen.add(r.date); }
  }
  // references must resolve inside the dataset
  const ids = s => new Set(list(s).map(r => r && r.id));
  const ex = ids('exercises'), rt = ids('routines'), sq = ids('sequences'), ss = ids('sessions');
  const slotIds = new Set();
  for (const r of list('routines')) for (const sl of (r && Array.isArray(r.slots) ? r.slots : [])) {
    if (!sl) continue;
    if (slotIds.has(sl.id)) p('routines', r.id, `duplicate slot id ${sl.id}`);
    slotIds.add(sl.id);
    for (const e of sl.exerciseIds || []) if (!ex.has(e)) p('routines', r.id, `slot "${sl.label}" refers to a missing exercise ${e}`);
  }
  for (const s of list('sequences')) for (const st of (s && s.steps) || []) if (isUuid(st) && !rt.has(st)) p('sequences', s.id, `step refers to a missing routine ${st}`);
  if (list('seqstate').length !== 1) p('seqstate', undefined, `expected exactly one record, found ${list('seqstate').length}`);
  const plan = new Map(list('sequences').map(s => [s.id, s]));
  for (const s of list('seqstate')) {
    if (s.id !== SEQSTATE_ID) p('seqstate', s.id, `is not the one fixed SeqState id (${SEQSTATE_ID})`); // the upgrade ends with this check too
    if (s.deleted) p('seqstate', s.id, 'is deleted');
    for (const [id, what] of [[s.sequenceId, 'active plan'], [s.pendingActivation && s.pendingActivation.sequenceId, 'pending plan']])
      if (id && !sq.has(id)) p('seqstate', s.id, `${what}: refers to a missing sequence`);
      else if (id && plan.get(id).deleted) p('seqstate', s.id, `${what}: refers to a deleted sequence`);
    // An occurrence can be used up once. Pins of an older revision consume nothing (§2) but must still make sense.
    const used = new Set();
    for (const o of list('overrides')) {
      for (const f of ['consumes', 'pinnedOver']) if (o[f] && o[f].rev >= s.nextRev) p('overrides', o.id, `${f} has a revision that was never issued`);
      if (o.deleted || !o.consumes) continue;
      const k = `${o.consumes.rev}:${o.consumes.n}`;
      if (used.has(k)) p('overrides', o.id, `occurrence ${k} is used by two dates`);
      used.add(k);
    }
  }
  const missed = new Set(); // one missed record per occurrence, ever (SCHEDULING_SPEC I6)
  for (const d of list('dayrecords')) if (!d.deleted && d.source === 'sequence' && d.outcome === 'missed' && d.rev && Number.isInteger(d.occurrence)) {
    const k = `${d.rev}:${d.occurrence}`;
    if (missed.has(k)) p('dayrecords', d.id, `occurrence ${k} was already recorded as missed`);
    missed.add(k);
  }
  // A carried miss stands for one real missed day, recorded under an earlier numbering of the same plan (§7.2).
  // Without that it could hide a first miss, or show a day the workout was never missed on.
  for (const s of list('seqstate')) {
    const steps = s.sequenceId && plan.has(s.sequenceId) ? plan.get(s.sequenceId).steps : null, used = new Set();
    for (const { n, date } of s.carriedMisses || []) {
      const d = list('dayrecords').find(r => !r.deleted && r.date === date), bad = why => p('seqstate', s.id, `carried miss ${n} (${date}): ${why}`);
      if (!d || d.source !== 'sequence' || d.outcome !== 'missed' || date > s.lastRolloverDate) bad('no missed workout is recorded on that day');
      else if (!d.rev || d.rev >= s.rev || d.sequenceId !== s.sequenceId) bad('the day isn\'t from an earlier revision of the active plan');
      else if (!steps || d.planned !== steps[n % steps.length]) bad('the day had a different workout');
      if (used.has(date)) bad('the same day is carried twice');
      if (missed.has(`${s.rev}:${n}`)) bad('this revision already records a miss for it');
      used.add(date);
    }
  }
  const owner = new Map();
  for (const e of list('exercises')) for (const k of e.v1Keys) {
    if (owner.has(k)) p('exercises', e.id, `v1 key "${k}" belongs to two exercises`);
    owner.set(k, e.id);
  }
  const events = new Set();
  for (const w of list('importedWeights')) if (w.sourceEventId) {
    if (events.has(w.sourceEventId)) p('importedWeights', w.id, 'same source event imported twice');
    events.add(w.sourceEventId);
  }
  for (const o of list('overrides')) if (o && isUuid(o.value) && !rt.has(o.value)) p('overrides', o.id, 'refers to a missing routine');
  for (const d of list('dayrecords')) if (d && isUuid(d.planned) && !rt.has(d.planned)) p('dayrecords', d.id, 'refers to a missing routine');
  for (const w of list('importedWeights')) if (w && w.exerciseId !== null && !ex.has(w.exerciseId)) p('importedWeights', w.id, 'refers to a missing exercise');
  const sel = new Set();
  for (const w of list('importedWeights')) if (w && w.selectedForCarryover && w.exerciseId) {
    if (sel.has(w.exerciseId)) p('importedWeights', w.id, 'second starting weight selected for the same exercise');
    sel.add(w.exerciseId);
  }
  const perDay = new Set(), slotsOf = new Map();
  for (const s of list('sessions')) {
    if (!rt.has(s.routineId)) p('sessions', s.id, 'refers to a missing routine');
    const k = `${s.date}:${s.routineId}`;
    if (perDay.has(k)) p('sessions', s.id, `second session for the same routine on ${s.date}`);
    perDay.add(k);
    slotsOf.set(s.id, new Map(s.routineSnapshot.slots.map(x => [x.id, x.exerciseIds])));
    for (const sl of s.routineSnapshot.slots) for (const e of sl.exerciseIds) if (!ex.has(e)) p('sessions', s.id, `slot "${sl.label}" refers to a missing exercise ${e}`);
  }
  const en = new Map(list('entries').map(e => [e.id, e]));
  for (const e of list('entries')) {
    if (!e) continue;
    if (!ss.has(e.sessionId)) p('entries', e.id, 'refers to a missing session');
    else if (!slotsOf.get(e.sessionId).has(e.slotId)) p('entries', e.id, 'refers to a slot that its session doesn\'t have');
    else if (!slotsOf.get(e.sessionId).get(e.slotId).includes(e.exerciseId)) p('entries', e.id, 'has an exercise that wasn\'t a choice in its slot');
    const from = e.correctedFrom && en.get(e.correctedFrom);
    if (e.correctedFrom && !from) p('entries', e.id, 'corrects a missing entry');
    else if (from && (from.sessionId !== e.sessionId || from.slotId !== e.slotId)) p('entries', e.id, 'corrects an entry of another slot');
    if (!ex.has(e.exerciseId)) p('entries', e.id, 'refers to a missing exercise');
  }
  // drafts: a slot may be gone from the routine by now (dropped when the day opens, §5.1), the rest must resolve
  if (!Array.isArray(drafts)) p('drafts', undefined, 'not a list');
  else {
    const seen = new Set();
    for (const d of drafts) {
      const why = validateRecord('drafts', d);
      if (why) { p('drafts', d && d.id, why); continue; }
      if (seen.has(d.id)) p('drafts', d.id, 'duplicate id');
      seen.add(d.id);
      if (!rt.has(d.routineId)) p('drafts', d.id, 'refers to a missing routine');
      for (const s of Object.values(d.slots)) if (!ex.has(s.exerciseId)) p('drafts', d.id, 'refers to a missing exercise');
    }
  }
  return problems;
}

/** Session ids are derived from date + routine, so a retry can't create a second one (§5.1). Async: hashing. */
export async function sessionIdProblems(sessions) {
  const out = [];
  for (const s of sessions || []) if (s.id !== await sessionId(s.date, s.routineId)) out.push(`sessions ${s.id}: id doesn't match its date and routine`);
  return out;
}

/** meta record written by migration (and carried in v2 backups). @returns string[] problems */
export function validateMeta(m) { return safely('meta', () => checkMeta(m)); }
function checkMeta(m) {
  if (!obj(m)) return ['meta: missing'];
  const out = [];
  if (m.schemaVersion !== SCHEMA) out.push(m.schemaVersion > SCHEMA ? `meta: made by a newer version of LiftBuddy (schema ${m.schemaVersion})` : `meta: schemaVersion is not ${SCHEMA}`);
  const f = m.migratedFrom;
  if (!obj(f) || typeof f.database !== 'string' || !num(f.at) || !Number.isInteger(f.sourceRecords)) out.push('meta: migratedFrom missing or incomplete');
  if (!obj(m.unmatchedFormChecks)) out.push('meta: unmatchedFormChecks missing');
  if (!obj(m.v1Settings)) out.push('meta: v1Settings missing');
  if (m.source !== undefined && typeof m.source !== 'string') out.push('meta: source not a string');
  return out;
}

/** Expected count per store after a write (= distinct ids). */
export const expectedCounts = records => Object.fromEntries(RECORD_STORES.map(s => [s, new Set((records[s] || []).map(r => r.id)).size]));
