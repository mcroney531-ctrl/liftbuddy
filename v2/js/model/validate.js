// Record shape checks (TECHNICAL_ARCHITECTURE §3, §8 rule 3). Each validator
// returns null when valid, or a short reason string. Invalid records are
// quarantined by the loader, never overwritten.
import { isUuid } from './ids.js';
import { isDateKey } from './dates.js';

const obj = v => v !== null && typeof v === 'object' && !Array.isArray(v);
const str = v => typeof v === 'string';
const num = v => typeof v === 'number' && Number.isFinite(v);
const opt = (v, f) => v === undefined || v === null || f(v);

function base(r) {
  if (!obj(r)) return 'not an object';
  if (!isUuid(r.id)) return 'id is not a uuid';
  if (!num(r.updatedAt)) return 'updatedAt missing';
  if (typeof r.deleted !== 'boolean') return 'deleted flag missing';
  return null;
}
const check = (...rules) => r => { const b = base(r); if (b) return b; for (const [ok, why] of rules) if (!ok(r)) return why; return null; };
const stepOk = s => s === 'rest' || s === 'none' || isUuid(s);

export const validators = {
  exercises: check(
    [r => str(r.name) && r.name.trim() !== '', 'name missing'],
    [r => opt(r.formCheckUrl, str), 'formCheckUrl not a string'],
    [r => typeof r.archived === 'boolean', 'archived missing'],
  ),
  routines: check(
    [r => str(r.name), 'name missing'],
    [r => str(r.v1Id), 'v1Id missing'],
    [r => Array.isArray(r.slots), 'slots not an array'],
    [r => r.slots.every(s => obj(s) && isUuid(s.id) && str(s.label) && typeof s.required === 'boolean'
      && Array.isArray(s.exerciseIds) && s.exerciseIds.every(isUuid)), 'bad slot'],
    [r => typeof r.archived === 'boolean', 'archived missing'],
    [r => Number.isInteger(r.order), 'order missing'],
  ),
  sequences: check(
    [r => str(r.name), 'name missing'],
    [r => Array.isArray(r.steps) && r.steps.length > 0 && r.steps.every(stepOk), 'bad steps'],
  ),
  seqstate: check(
    [r => isUuid(r.sequenceId), 'sequenceId missing'],
    [r => Number.isInteger(r.pointer), 'pointer not an integer'],
    [r => Array.isArray(r.consumedAhead) && r.consumedAhead.every(Number.isInteger), 'bad consumedAhead'],
    [r => isDateKey(r.lastRolloverDate), 'bad lastRolloverDate'],
  ),
  overrides: check(
    [r => isDateKey(r.date), 'bad date'],
    [r => stepOk(r.value), 'bad value'],
  ),
  dayrecords: check(
    [r => isDateKey(r.date), 'bad date'],
    [r => stepOk(r.planned), 'bad planned'],
    [r => ['sequence', 'manual'].includes(r.source), 'bad source'],
    [r => ['done', 'partial', 'missed', 'rest', 'skipped', 'none'].includes(r.outcome), 'bad outcome'],
  ),
  importedWeights: check(
    [r => r.exerciseId === null || isUuid(r.exerciseId), 'bad exerciseId'],
    [r => r.weight === null || num(r.weight), 'weight not a number'],
    [r => str(r.raw), 'raw missing'],
    [r => str(r.sourceKey) && ['weights', 'lastsession'].includes(r.sourceKind), 'bad provenance'],
    [r => ['migration', 'rollback'].includes(r.origin), 'bad origin'],
    [r => typeof r.selectedForCarryover === 'boolean', 'selectedForCarryover missing'],
  ),
  sessions: check(
    [r => isDateKey(r.date) && str(r.routineId), 'bad date/routine'],
    [r => obj(r.routineSnapshot) && Array.isArray(r.routineSnapshot.slots), 'bad snapshot'],
  ),
  entries: check(
    [r => isUuid(r.sessionId) && isUuid(r.slotId) && isUuid(r.exerciseId), 'bad references'],
    [r => num(r.completedAt), 'completedAt missing'],
    [r => opt(r.weight, num), 'weight not a number'],
  ),
};

export function validateRecord(store, r) {
  const v = validators[store];
  if (!v) return null;
  try { return v(r); } catch (e) { return `malformed (${e && e.message || e})`; }
}
