// v1 → v2 migration (TECHNICAL_ARCHITECTURE §9; PRODUCT_DECISIONS O4, O8, O9, O16; R3).
//
// Pure: takes the raw v1 key/value strings (exactly as stored in liftbuddy-db,
// or as listed in a v1.5 backup file) and returns the v2 records plus a
// validation report. It never touches storage. db.js commits the result in one
// transaction, and only when report.ok and every owner decision is made.
//
// Ids are UUIDv5 derived from v1 identifiers, so the same v1 data and the
// same decisions always produce the same v2 records.
import { NS, uuidv5 } from '../model/ids.js';
import { addDays, isDateKey, weekdayIndex } from '../model/dates.js';
import { project } from '../model/schedule.js';
import { validateDataset, validateMeta, expectedCounts } from '../model/dataset.js';
import { upgradeToV3 } from '../model/upgrade.js';

const K = {
  routines: 'liftbuddy:routines', cycles: 'liftbuddy:cycles', settings: 'liftbuddy:settings',
  weights: 'liftbuddy:weights', lastsession: 'liftbuddy:lastsession', formchecks: 'liftbuddy:formchecks',
};
const WEEK_PREFIX = 'liftbuddy:week:';
const OPTIONAL_SLOT_NUMS = ['+', '★']; // O4: Bonus and Occasional-only slots are optional
const PROJECTION_DAYS = 28;

const obj = v => v !== null && typeof v === 'object' && !Array.isArray(v);
const id = name => uuidv5(NS.migrate, name);

// ---------- similarity for O8 proposals (never auto-merged) ----------
const ABBREV = { ext: 'extension', db: 'dumbbell', bb: 'barbell', kb: 'kettlebell', alt: 'alternating', inc: 'incline', dec: 'decline', ohp: 'overhead press' };
export function normalizeName(n) {
  return n.toLowerCase().replace(/&/g, ' and ').replace(/[^a-z0-9 ]+/g, ' ').split(/\s+/).filter(Boolean)
    .map(t => ABBREV[t] || t).join(' ');
}
function lev(a, b) {
  const d = Array.from({ length: a.length + 1 }, (_, i) => [i]);
  for (let j = 1; j <= b.length; j++) d[0][j] = j;
  for (let i = 1; i <= a.length; i++) for (let j = 1; j <= b.length; j++)
    d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
  return d[a.length][b.length];
}
function similar(a, b) {
  const na = normalizeName(a), nb = normalizeName(b);
  if (na === nb) return 'same name after normalizing abbreviations and punctuation';
  if (Math.min(na.length, nb.length) >= 8 && lev(na, nb) <= 2) return 'nearly identical spelling';
  return null;
}

// "135", "135.5", "135 lb", "135lbs" → number; anything else → null (kept as raw text)
export function parseWeight(raw) {
  const m = /^\s*(\d+(?:\.\d+)?)\s*(?:lbs?|#)?\s*$/i.exec(String(raw));
  return m ? Number(m[1]) : null;
}

function parseKv(kv, blockers, notes) {
  const parsed = {}, weeks = [];
  for (const [key, raw] of Object.entries(kv)) {
    const isWeek = key.startsWith(WEEK_PREFIX);
    if (!isWeek && !Object.values(K).includes(key)) { notes.push(`Ignored a record that isn't LiftBuddy v1 data: ${key}`); continue; }
    let v;
    try { v = JSON.parse(raw); } catch { blockers.push(`${key} is unreadable (not valid JSON). Fix or remove it before migrating.`); continue; }
    if (isWeek) weeks.push([key, v]); else parsed[key] = v;
  }
  const shape = (key, ok, what) => { if (key in parsed && !ok(parsed[key])) { blockers.push(`${key} has an unexpected format (${what}).`); delete parsed[key]; } };
  shape(K.routines, v => Array.isArray(v) && v.every(r => obj(r) && typeof r.id === 'string' && r.id !== '' && typeof r.name === 'string'
    && (r.exercises === undefined || (Array.isArray(r.exercises) && r.exercises.every(e => obj(e) && typeof e.name === 'string' && (e.group == null || obj(e.group)))))), 'expected a list of routines');
  shape(K.cycles, v => Array.isArray(v) && v.every(c => obj(c) && typeof c.id === 'string' && c.id !== '' && obj(c.days)), 'expected a list of cycles');
  // Identity: two source records with one id would become one v2 record, and one would be lost.
  const dupes = (list, what) => {
    const seen = new Set();
    for (const x of list || []) { if (seen.has(x.id)) blockers.push(`Two ${what} share the id "${x.id}", so one would overwrite the other. Fix the v1 data before migrating.`); seen.add(x.id); }
  };
  dupes(parsed[K.routines], 'routines'); dupes(parsed[K.cycles], 'cycles');
  for (const r of parsed[K.routines] || []) for (const e of r.exercises || [])
    if (e.name.trim() === '') blockers.push(`Routine "${r.name}" has an exercise with no name. Name or remove it in v1 before migrating.`);
  for (const k of [K.settings, K.weights, K.lastsession, K.formchecks]) shape(k, obj, 'expected an object');
  for (const [key, v] of weeks) {
    if (!obj(v) || !Object.entries(v).every(([d, a]) => isDateKey(d) && typeof a === 'string'))
      blockers.push(`${key} has an unexpected format (expected dates mapped to workouts).`);
  }
  return { parsed, weeks: weeks.filter(([, v]) => obj(v)) };
}

/**
 * @param kv       { [key]: rawString } from liftbuddy-db
 * @param opts     { today: 'YYYY-MM-DD', now: epochMs, decisions?: { merges?: {[proposalId]: bool}, carryover?: {[exerciseId]: importedWeightId} } }
 * @returns        { ok, ready, blockers, notes, proposals: { merges, conflicts }, records, meta, report }
 */
export async function migrateV1(kv, { today, now, decisions = {} }) {
  const blockers = [], notes = [];
  const { parsed, weeks } = parseKv(kv, blockers, notes);
  const v1Routines = parsed[K.routines] || [];
  if (!(K.routines in parsed) && !blockers.some(b => b.startsWith(K.routines)) && Object.keys(kv).some(k => k.startsWith('liftbuddy:')))
    blockers.push(`${K.routines} is missing, so exercises and weights can't be matched to routines.`);
  const base = { updatedAt: now, deleted: false };
  const mergeDecisions = decisions.merges || {};

  // ---------- exercises: occurrences, O8 proposals, union by accepted proposals ----------
  const occ = new Map(); // nodeKey -> { routineV1Id, name, order }
  const nodeKey = (r, n) => `${r}\u0000${n}`;
  v1Routines.forEach(r => (r.exercises || []).forEach(e => {
    const name = e.name.trim(), k = nodeKey(r.id, name);
    if (!occ.has(k)) occ.set(k, { routineV1Id: r.id, name, order: occ.size });
  }));
  const byName = new Map(); // name -> [nodeKey]
  for (const [k, o] of occ) { if (!byName.has(o.name)) byName.set(o.name, []); byName.get(o.name).push(k); }

  const proposals = [];
  for (const [name, keys] of byName) if (keys.length > 1) {
    const pid = await id(`merge:same:${name}`);
    proposals.push({ id: pid, kind: 'same-name', names: [name], routines: keys.map(k => occ.get(k).routineV1Id), reason: 'same name in more than one routine', default: true, accepted: mergeDecisions[pid] ?? true });
  }
  const names = [...byName.keys()];
  for (let i = 0; i < names.length; i++) for (let j = i + 1; j < names.length; j++) {
    const why = similar(names[i], names[j]);
    if (!why) continue;
    const pair = [names[i], names[j]].sort();
    const pid = await id(`merge:similar:${pair[0]}\u0000${pair[1]}`);
    proposals.push({ id: pid, kind: 'similar', names: pair, reason: why, default: false, accepted: mergeDecisions[pid] === true });
  }

  const parent = new Map([...occ.keys()].map(k => [k, k]));
  const find = k => { while (parent.get(k) !== k) { parent.set(k, parent.get(parent.get(k))); k = parent.get(k); } return k; };
  const union = (a, b) => { const ra = find(a), rb = find(b); if (ra !== rb) { const [x, y] = occ.get(ra).order < occ.get(rb).order ? [ra, rb] : [rb, ra]; parent.set(y, x); } };
  for (const p of proposals) if (p.accepted) {
    const keys = p.names.flatMap(n => byName.get(n) || []);
    keys.slice(1).forEach(k => union(keys[0], k));
  }
  const groups = new Map(); // root -> [nodeKey]
  for (const k of occ.keys()) { const r = find(k); if (!groups.has(r)) groups.set(r, []); groups.get(r).push(k); }
  // A merge the owner left unticked must not happen anyway through other ticked merges (A⇄C, C⇄B ⇒ A⇄B).
  const contradictions = [];
  for (const p of proposals) if (!p.accepted) {
    const keys = p.names.flatMap(n => byName.get(n) || []);
    const joined = p.kind === 'same-name'
      ? new Set(keys.map(find)).size < keys.length
      : (byName.get(p.names[0]) || []).some(a => (byName.get(p.names[1]) || []).some(b => find(a) === find(b)));
    if (joined) { p.contradicted = true; contradictions.push({ proposalId: p.id, names: p.names }); }
  }

  const exercises = [], exByNode = new Map();
  for (const [root, keys] of groups) {
    keys.sort((a, b) => occ.get(a).order - occ.get(b).order);
    const name = occ.get(root).name;
    const aliases = [...new Set(keys.map(k => occ.get(k).name))].filter(n => n !== name);
    const ex = { id: await id('exercise:' + keys.join('\u0001')), name, aliases, archived: false, ...base };
    exercises.push(ex);
    keys.forEach(k => exByNode.set(k, ex));
  }
  const exByAnyName = name => exercises.filter(e => e.name === name || e.aliases.includes(name));

  // ---------- routines and slots (O4 required flags) ----------
  const routines = [], routineIdMap = new Map();
  let v1ExerciseEntries = 0, mappedEntries = 0;
  for (const r of v1Routines) {
    const rid = await id('routine:' + r.id);
    routineIdMap.set(r.id, rid);
    const slots = [], slotByKey = new Map();
    for (const e of r.exercises || []) {
      v1ExerciseEntries++;
      const name = e.name.trim(), g = e.group;
      const key = g ? `g:${g.num ?? ''}|${g.label ?? ''}` : `x:${name}`;
      let s = slotByKey.get(key);
      if (!s) {
        const num = g ? String(g.num ?? '') : '';
        s = { id: await id(`slot:${r.id}:${key}`), num, label: g ? String(g.label ?? '') : name, note: g ? String(g.note ?? '') : '',
          required: !OPTIONAL_SLOT_NUMS.includes(num), exerciseIds: [] };
        if (Number.isFinite(e.sets)) s.targetSets = e.sets;
        if (Number.isFinite(e.reps)) s.targetReps = e.reps;
        slotByKey.set(key, s); slots.push(s);
      } else if ((Number.isFinite(e.sets) && s.targetSets !== e.sets) || (Number.isFinite(e.reps) && s.targetReps !== e.reps)) {
        notes.push(`${r.name} › ${s.label}: alternatives have different sets×reps; the slot keeps ${s.targetSets ?? '–'}×${s.targetReps ?? '–'} from its first exercise.`);
      }
      const ex = exByNode.get(nodeKey(r.id, name));
      if (ex) {
        mappedEntries++; if (!s.exerciseIds.includes(ex.id)) s.exerciseIds.push(ex.id);
        // keep each alternative's own v1 sets×reps (not shown in v2 UI; preserved for the design checkpoint)
        if (Number.isFinite(e.sets) || Number.isFinite(e.reps)) (s.legacyTargets ||= {})[ex.id] = { sets: Number.isFinite(e.sets) ? e.sets : null, reps: Number.isFinite(e.reps) ? e.reps : null };
      }
    }
    routines.push({ id: rid, v1Id: r.id, name: r.name, colorId: r.colorId ?? null, order: routines.length, slots, archived: false, ...base });
  }
  const mapRoutineRef = (v, where) => {
    if (v === 'rest') return 'rest';
    if (v == null || v === '') return 'none';
    if (routineIdMap.has(v)) return routineIdMap.get(v);
    notes.push(`${where} referred to a routine that no longer exists (${v}); kept as an open day.`);
    return 'none';
  };

  // ---------- form checks → exercise.formCheckUrl (D5: explicit empty values kept) ----------
  const fc = parsed[K.formchecks] || {}, unmatchedFormChecks = {};
  let fcMatched = 0;
  for (const [name, url] of Object.entries(fc)) {
    const targets = exByAnyName(name.trim());
    if (!targets.length) { unmatchedFormChecks[name] = url; continue; }
    fcMatched++;
    for (const ex of targets) {
      if (ex.formCheckUrl !== undefined && ex.formCheckUrl !== url) notes.push(`${ex.name}: two form-check links after merging; kept the first.`);
      else ex.formCheckUrl = typeof url === 'string' ? url : String(url);
    }
  }

  // ---------- weights + last session → ImportedWeight (R3, O9) ----------
  const routineIdsLongestFirst = v1Routines.map(r => r.id).sort((a, b) => b.length - a.length);
  const importedWeights = [];
  for (const kind of ['weights', 'lastsession']) {
    for (const [key, raw] of Object.entries(parsed[K[kind]] || {})) {
      const rv1 = routineIdsLongestFirst.find(rid => key.startsWith(rid + ':')) ?? null;
      const name = (rv1 ? key.slice(rv1.length + 1) : key).trim();
      const ex = rv1 ? exByNode.get(nodeKey(rv1, name)) : exByAnyName(name)[0];
      const rawStr = typeof raw === 'string' ? raw : JSON.stringify(raw);
      if (!ex) notes.push(`${kind} "${key}" doesn't match any exercise; kept as an unlinked imported value.`);
      importedWeights.push({
        id: await id(`iw:${kind}:${key}`), exerciseId: ex ? ex.id : null, exerciseName: name, routineV1Id: rv1,
        weight: parseWeight(rawStr), raw: rawStr, sourceKey: key, sourceKind: kind,
        origin: 'migration', selectedForCarryover: false, importedAt: now, ...base,
      });
    }
  }
  // O9: one distinct numeric value → selected automatically; conflicting values → owner chooses.
  const carryDecisions = decisions.carryover || {}, conflicts = [];
  const byEx = new Map();
  importedWeights.filter(w => w.exerciseId && w.weight !== null).forEach(w => { if (!byEx.has(w.exerciseId)) byEx.set(w.exerciseId, []); byEx.get(w.exerciseId).push(w); });
  for (const [exId, list] of byEx) {
    const distinct = [...new Set(list.map(w => w.weight))];
    if (distinct.length === 1) {
      (list.find(w => w.sourceKind === 'weights') || list[0]).selectedForCarryover = true;
    } else {
      const pick = carryDecisions[exId];
      const chosen = list.find(w => w.id === pick);
      if (chosen) chosen.selectedForCarryover = true;
      conflicts.push({ exerciseId: exId, exerciseName: exercises.find(e => e.id === exId).name, options: list.map(w => ({ id: w.id, weight: w.weight, raw: w.raw, sourceKey: w.sourceKey, sourceKind: w.sourceKind })), chosen: chosen ? chosen.id : null });
    }
  }

  // ---------- cycles → sequences; settings → SeqState ----------
  const sequences = [], seqByV1 = new Map();
  for (const c of parsed[K.cycles] || []) {
    const steps = [];
    for (let d = 1; d <= 7; d++) steps.push(mapRoutineRef(c.days[String(d)], `Cycle "${c.name}" day ${d}`));
    const s = { id: await id('sequence:' + c.id), v1Id: c.id, name: String(c.name ?? 'Cycle'), order: sequences.length, steps, ...base };
    sequences.push(s); seqByV1.set(c.id, s);
  }
  const settings = parsed[K.settings] || {};
  const activeSeq = settings.cycleMode && settings.defaultCycleId ? seqByV1.get(settings.defaultCycleId) : null;
  if (settings.cycleMode && settings.defaultCycleId && !activeSeq) notes.push('Cycle mode was on, but its default cycle no longer exists; no active sequence was created.');

  // ---------- week assignments → DayRecords (past) / Overrides (today and later) ----------
  const dayrecords = [], overrides = [], seenDates = new Map();
  let assignmentEntries = 0;
  weeks.sort(([a], [b]) => a.localeCompare(b));
  for (const [key, week] of weeks) {
    for (const [date, v] of Object.entries(week)) {
      assignmentEntries++;
      if (seenDates.has(date)) { notes.push(`${date} is assigned in two week records (${seenDates.get(date)}, ${key}); kept the later one.`); }
      seenDates.set(date, key);
      const value = mapRoutineRef(v, `The assignment on ${date}`);
      if (date < today) {
        const rec = { id: await id('day:' + date), date, planned: value, source: 'manual', outcome: 'none', v1Value: v, ...base };
        const i = dayrecords.findIndex(x => x.date === date); if (i >= 0) dayrecords.splice(i, 1);
        dayrecords.push(rec);
      } else {
        const rec = { id: await id('override:' + date), date, value, v1Value: v, ...base };
        const i = overrides.findIndex(x => x.date === date); if (i >= 0) overrides.splice(i, 1);
        overrides.push(rec);
      }
    }
  }
  const duplicateDates = assignmentEntries - (dayrecords.length + overrides.length);

  let seqstate = []; // schema 2 here; the shared upgrade below writes schema 3
  if (activeSeq) {
    // v1's cycle is weekday-fixed (Day 1 = Monday). Pointer = today's weekday, so today projects
    // the same day v1 shows. A v1 manual assignment *replaced* that date's cycle day, so each
    // future override consumes the occurrence it covers (§4.6) — nothing after it shifts.
    const pointer = weekdayIndex(today);
    const dayOffset = d => Math.round((new Date(d + 'T12:00') - new Date(today + 'T12:00')) / 864e5);
    seqstate = [{ id: await id('seqstate:active'), sequenceId: activeSeq.id, pointer,
      consumedAhead: overrides.map(o => pointer + dayOffset(o.date)).sort((a, b) => a - b),
      lastRolloverDate: addDays(today, -1), ...base }];
  }

  const v2meta = { schemaVersion: 2, migratedFrom: { database: 'liftbuddy-db', at: now, sourceRecords: Object.keys(kv).length }, unmatchedFormChecks, v1Settings: settings };
  const v2records = { exercises, routines, sequences, seqstate, overrides, dayrecords, importedWeights };
  // Same function as an existing schema-2 database goes through, so there's one set of schema-3 rules.
  const up = upgradeToV3({ ...v2records, drafts: [], meta: v2meta, backups: [{ id: 'v1-at-migration', records: Object.entries(kv).map(([key, value]) => ({ key, value })) }] }, { today });
  const meta = up.stores ? up.stores.meta : v2meta;
  const records = Object.fromEntries(Object.keys(v2records).map(s => [s, up.stores ? up.stores[s] : v2records[s]]));

  // ---------- validation report (§9 step 4): any mismatch blocks the commit ----------
  const checks = [];
  const chk = (name, expected, actual) => checks.push({ name, expected, actual, ok: expected === actual });
  const distinct = (list, f = x => x.id) => new Set(list.map(f)).size;
  chk('Routines', v1Routines.length, distinct(routines));
  chk('Exercise entries placed in a slot', v1ExerciseEntries, mappedEntries);
  chk('Saved weights kept', Object.keys(parsed[K.weights] || {}).length, distinct(importedWeights.filter(w => w.sourceKind === 'weights')));
  chk('Last-session values kept', Object.keys(parsed[K.lastsession] || {}).length, distinct(importedWeights.filter(w => w.sourceKind === 'lastsession')));
  chk('Form-check links kept (matched + unmatched)', Object.keys(fc).length, fcMatched + Object.keys(unmatchedFormChecks).length);
  chk('Cycles', (parsed[K.cycles] || []).length, distinct(sequences));
  chk('Assigned dates kept', assignmentEntries - duplicateDates, distinct([...dayrecords, ...overrides], r => r.date));

  // The next 28 days must look exactly as v1 shows them.
  const cycleV1 = settings.cycleMode ? (parsed[K.cycles] || []).find(c => c.id === settings.defaultCycleId) : null;
  const assigned = new Map(); weeks.forEach(([, w]) => Object.entries(w).forEach(([d, v]) => assigned.set(d, v)));
  const v2view = project({ fromDate: today, days: PROJECTION_DAYS, seqState: records.seqstate[0] || null, sequence: activeSeq, overridesByDate: new Map(records.overrides.map(o => [o.date, o.value])) });
  const mismatches = v2view.filter(p => {
    const v1 = assigned.get(p.date) || (cycleV1 ? cycleV1.days[String(weekdayIndex(p.date) + 1)] : null);
    const expect = v1 === 'rest' ? 'rest' : (v1 && routineIdMap.get(v1)) || 'none';
    return expect !== p.planned;
  });
  chk(`Next ${PROJECTION_DAYS} days match v1`, 0, mismatches.length);

  // The final dataset must be valid as a whole: every record, unique ids, every reference resolves.
  // If unreadable input stopped the upgrade itself, the blockers above already say why.
  const invalid = !up.stores ? (blockers.length ? [] : up.problems) : [...new Set([...up.problems, ...validateDataset(records), ...validateMeta(meta)])];
  chk('Every record valid, unique, and linked', 0, invalid.length);
  if (invalid.length) blockers.push(...invalid.slice(0, 20).map(x => `Would create an invalid record: ${x}`));
  const unresolved = conflicts.filter(c => !c.chosen).length;
  const ok = blockers.length === 0 && checks.every(c => c.ok);
  // What the owner is agreeing to: resulting exercise groups (merges) by v1 routine.
  const routineName = new Map(v1Routines.map(r => [r.id, r.name]));
  const exerciseGroups = [...groups.values()].filter(keys => keys.length > 1).map(keys => {
    const e = exByNode.get(keys[0]);
    return { exerciseId: e.id, name: e.name, aliases: e.aliases, members: keys.map(k => ({ name: occ.get(k).name, routine: routineName.get(occ.get(k).routineV1Id) })) };
  });
  return {
    ok, ready: ok && unresolved === 0 && contradictions.length === 0, blockers, notes,
    proposals: { merges: proposals, conflicts, contradictions },
    records, meta,
    report: { checks, unresolvedConflicts: unresolved, contradictions: contradictions.length, exerciseGroups, counts: expectedCounts(records) },
  };
}
