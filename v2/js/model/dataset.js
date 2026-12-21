// Whole-dataset validation (TECHNICAL_ARCHITECTURE §8 rule 3, §9 step 4). Pure.
// Record-level checks are not enough: two valid records with the same id would
// silently replace each other on put(), and a valid slot can point at an exercise
// that doesn't exist. Migration, v2 restore and both commit paths run this before
// anything is written, and refuse the whole dataset on any problem.
import { validateRecord } from './validate.js';
import { isUuid } from './ids.js';

export const RECORD_STORES = ['exercises', 'routines', 'sequences', 'seqstate', 'overrides', 'dayrecords', 'importedWeights', 'sessions', 'entries'];

const obj = v => v !== null && typeof v === 'object' && !Array.isArray(v);
const num = v => typeof v === 'number' && Number.isFinite(v);

// A validator must report malformed input, never throw on it.
export const safely = (label, f) => { try { return f(); } catch (e) { return [`${label}: malformed (${e && e.message || e})`]; } };

/** @returns string[] problems (empty = valid). `records` maps store → array. */
export function validateDataset(records, opts) { return safely('records', () => checkDataset(records, opts)); }
function checkDataset(records, { requireAllStores = false } = {}) {
  const problems = [];
  const p = (s, id, why) => problems.push(`${s}${id !== undefined ? ' ' + id : ''}: ${why}`);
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
  if (list('seqstate').length > 1) p('seqstate', undefined, 'more than one active sequence state');
  for (const s of list('seqstate')) if (s && !sq.has(s.sequenceId)) p('seqstate', s.id, 'refers to a missing sequence');
  for (const o of list('overrides')) if (o && isUuid(o.value) && !rt.has(o.value)) p('overrides', o.id, 'refers to a missing routine');
  for (const d of list('dayrecords')) if (d && isUuid(d.planned) && !rt.has(d.planned)) p('dayrecords', d.id, 'refers to a missing routine');
  for (const w of list('importedWeights')) if (w && w.exerciseId !== null && !ex.has(w.exerciseId)) p('importedWeights', w.id, 'refers to a missing exercise');
  const sel = new Set();
  for (const w of list('importedWeights')) if (w && w.selectedForCarryover && w.exerciseId) {
    if (sel.has(w.exerciseId)) p('importedWeights', w.id, 'second starting weight selected for the same exercise');
    sel.add(w.exerciseId);
  }
  for (const s of list('sessions')) if (s && !rt.has(s.routineId)) p('sessions', s.id, 'refers to a missing routine');
  for (const e of list('entries')) {
    if (!e) continue;
    if (!ss.has(e.sessionId)) p('entries', e.id, 'refers to a missing session');
    if (!ex.has(e.exerciseId)) p('entries', e.id, 'refers to a missing exercise');
  }
  return problems;
}

/** meta record written by migration (and carried in v2 backups). @returns string[] problems */
export function validateMeta(m) { return safely('meta', () => checkMeta(m)); }
function checkMeta(m) {
  if (!obj(m)) return ['meta: missing'];
  const out = [];
  if (m.schemaVersion !== 2) out.push('meta: schemaVersion is not 2');
  const f = m.migratedFrom;
  if (!obj(f) || typeof f.database !== 'string' || !num(f.at) || !Number.isInteger(f.sourceRecords)) out.push('meta: migratedFrom missing or incomplete');
  if (!obj(m.unmatchedFormChecks)) out.push('meta: unmatchedFormChecks missing');
  if (!obj(m.v1Settings)) out.push('meta: v1Settings missing');
  if (m.source !== undefined && typeof m.source !== 'string') out.push('meta: source not a string');
  return out;
}

/** Expected count per store after a write (= distinct ids). */
export const expectedCounts = records => Object.fromEntries(RECORD_STORES.map(s => [s, new Set((records[s] || []).map(r => r.id)).size]));
