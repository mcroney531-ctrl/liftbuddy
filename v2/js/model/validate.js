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
const int = (v, min = 0) => Number.isInteger(v) && v >= min;
const occ = v => obj(v) && int(v.rev, 1) && int(v.n);             // an occurrence: { rev, n }
const weightOk = v => num(v) && v >= 0;
const setsOk = v => Array.isArray(v) && v.every(s => obj(s) && opt(s.weight, weightOk));
const uniq = a => new Set(a).size === a.length;
export const PIN_KINDS = ['assign', 'move', 'swap', 'clear', 'skip', 'shift', 'migrated'];
const stepOk = s => s === 'rest' || s === 'none' || isUuid(s);

export const validators = {
  exercises: check(
    [r => str(r.name) && r.name.trim() !== '', 'name missing'],
    [r => opt(r.formCheckUrl, str), 'formCheckUrl not a string'],
    [r => typeof r.archived === 'boolean', 'archived missing'],
    [r => Array.isArray(r.v1Keys) && r.v1Keys.every(str) && uniq(r.v1Keys), 'bad v1Keys'],
  ),
  routines: check(
    [r => str(r.name), 'name missing'],
    [r => opt(r.v1Id, str), 'v1Id not a string'],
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
    [r => r.sequenceId === null || isUuid(r.sequenceId), 'bad sequenceId'], // null = no active plan
    [r => int(r.pointer), 'bad pointer'],
    [r => Array.isArray(r.consumedAhead) && r.consumedAhead.every(n => int(n)) && uniq(r.consumedAhead), 'bad consumedAhead'],
    [r => isDateKey(r.lastRolloverDate), 'bad lastRolloverDate'],
    [r => int(r.rev, 1) && int(r.nextRev, 1) && r.rev < r.nextRev, 'bad revision'],
    [r => r.missRecordedFor === null || int(r.missRecordedFor), 'bad missRecordedFor'],
    [r => opt(r.carriedMisses, l => Array.isArray(l) && l.every(m => obj(m) && int(m.n) && isDateKey(m.date)) && uniq(l.map(m => m.n))), 'bad carriedMisses'],
    [r => int(r.scheduleVersion, 1), 'bad scheduleVersion'],
    [r => r.pendingActivation === null || (obj(r.pendingActivation) && isUuid(r.pendingActivation.sequenceId) && int(r.pendingActivation.pointer)
      && int(r.pendingActivation.rev, 1) && r.pendingActivation.rev < r.nextRev && r.pendingActivation.rev !== r.rev
      && isDateKey(r.pendingActivation.effectiveDate)), 'bad pendingActivation'],
  ),
  overrides: check(
    [r => isDateKey(r.date), 'bad date'],
    [r => stepOk(r.value), 'bad value'],
    [r => r.consumes === null || occ(r.consumes), 'bad consumes'],
    [r => r.pinnedOver === null || occ(r.pinnedOver), 'bad pinnedOver'],
    [r => PIN_KINDS.includes(r.kind), 'bad kind'],
    [r => r.actionId === null || isUuid(r.actionId), 'bad actionId'],
    [r => r.actionSize === 1 || r.actionSize === 2, 'bad actionSize'],
    [r => r.prior === null || (obj(r.prior) && stepOk(r.prior.value) && PIN_KINDS.includes(r.prior.kind)), 'bad prior'],
  ),
  dayrecords: check(
    [r => isDateKey(r.date), 'bad date'],
    [r => stepOk(r.planned), 'bad planned'],
    [r => ['sequence', 'manual', 'none'].includes(r.source), 'bad source'],
    [r => ['done', 'partial', 'missed', 'rest', 'skipped', 'none'].includes(r.outcome), 'bad outcome'],
    [r => opt(r.sequenceId, isUuid) && opt(r.rev, v => int(v, 1)) && opt(r.occurrence, v => int(v)), 'bad audit fields'],
    [r => opt(r.reason, v => ['repeat-miss', 'open-step'].includes(v)), 'bad reason'],
  ),
  importedWeights: check(
    [r => r.exerciseId === null || isUuid(r.exerciseId), 'bad exerciseId'],
    [r => r.weight === null || num(r.weight), 'weight not a number'],
    [r => str(r.raw), 'raw missing'],
    [r => str(r.sourceKey) && ['weights', 'lastsession'].includes(r.sourceKind), 'bad provenance'],
    [r => ['migration', 'rollback'].includes(r.origin), 'bad origin'],
    [r => typeof r.selectedForCarryover === 'boolean', 'selectedForCarryover missing'],
    [r => r.origin === 'rollback' ? rollbackOk(r) : ['certainty', 'sourceEventId', 'observedAt', 'observedDate', 'window', 'resolution', 'resolvedAt', 'resolvedDate'].every(k => r[k] === undefined || r[k] === null),
      'bad rollback fields'],
  ),
  sessions: check(
    [r => isDateKey(r.date) && isUuid(r.routineId), 'bad date/routine'],
    [r => obj(r.routineSnapshot) && str(r.routineSnapshot.name) && opt(r.routineSnapshot.colorId, str) && Array.isArray(r.routineSnapshot.slots), 'bad snapshot'],
    [r => r.routineSnapshot.slots.every(s => obj(s) && isUuid(s.id) && opt(s.num, str) && str(s.label) && typeof s.required === 'boolean'
      && Array.isArray(s.exerciseIds) && s.exerciseIds.every(isUuid)) && uniq(r.routineSnapshot.slots.map(s => s.id)), 'bad snapshot slot'],
    [r => opt(r.finishedAt, num), 'bad finishedAt'],
  ),
  entries: check(
    [r => isUuid(r.sessionId) && isUuid(r.slotId) && isUuid(r.exerciseId), 'bad references'],
    [r => str(r.exerciseName), 'exerciseName missing'],
    [r => num(r.completedAt), 'completedAt missing'],
    [r => opt(r.weight, weightOk), 'bad weight'],
    [r => opt(r.sets, setsOk), 'bad sets'],
    [r => opt(r.correctedFrom, v => isUuid(v) && v !== r.id) && opt(r.correctedAt, num), 'bad correction fields'],
  ),
  // Device-local (O19): keyed by date:routineId, no deleted flag.
  drafts: r => {
    if (!obj(r) || !isDateKey(r.date) || !isUuid(r.routineId)) return 'bad date/routine';
    if (r.id !== `${r.date}:${r.routineId}`) return 'id does not match its date and routine';
    if (!num(r.updatedAt)) return 'updatedAt missing';
    if (!obj(r.slots) || !Object.entries(r.slots).every(([id, s]) => isUuid(id) && obj(s) && isUuid(s.exerciseId)
      && opt(s.weight, weightOk) && opt(s.sets, setsOk) && opt(s.pendingEntryId, isUuid))) return 'bad slot';
    return null;
  },
};

// ROLLBACK_SPEC §5–6: an exact observation has its real time; an uncertain one never pretends to.
function rollbackOk(r) {
  if (r.selectedForCarryover) return false; // that mark belongs to migration values (O9)
  if (r.certainty === 'exact') return isUuid(r.sourceEventId) && num(r.observedAt) && isDateKey(r.observedDate)
    && ['window', 'resolution', 'resolvedAt', 'resolvedDate'].every(k => r[k] === undefined || r[k] === null);
  if (r.certainty !== 'uncertain' || (r.sourceEventId ?? null) !== null || r.observedAt !== null || r.observedDate !== null) return false;
  if (!obj(r.window) || !opt(r.window.after, num) || !num(r.window.before)) return false;
  return (r.resolution ?? null) === null ? (r.resolvedAt ?? null) === null && (r.resolvedDate ?? null) === null
    : ['use', 'keep'].includes(r.resolution) && num(r.resolvedAt) && isDateKey(r.resolvedDate);
}

export function validateRecord(store, r) {
  const v = validators[store];
  if (!v) return null;
  try { return v(r); } catch (e) { return `malformed (${e && e.message || e})`; }
}
