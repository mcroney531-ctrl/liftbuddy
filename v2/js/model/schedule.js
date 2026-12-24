// The scheduling engine (SCHEDULING_SPEC). Pure and synchronous, so it runs inside one database transaction.
//
// `data` holds records in the stores' own shape:
//   { seqstate: [state], sequences, overrides, dayrecords, routines, exercises, sessions, entries }
// Nothing here changes its input. Every write returns only the records to put, and refusals are thrown as
// ScheduleError with a `code`, so a caller can't mistake one for a result.
import { addDays, isDateKey } from './dates.js';
import { validateDataset } from './dataset.js';
import { uuidv5Sync, NS } from './ids.js';

export const PREVIEW_DAYS = 14;

export class ScheduleError extends Error {
  constructor(code, message) { super(message); this.name = 'ScheduleError'; this.code = code; }
}
const no = (code, message) => { throw new ScheduleError(code, message); };

const live = r => !!r && !r.deleted;
const later = (a, b) => (a > b ? a : b);
const mod = (n, len) => ((n % len) + len) % len;
const isWorkout = v => v !== 'rest' && v !== 'none';
const stateOf = data => (data.seqstate || [])[0] || null;
const livePlan = (data, id) => (id ? (data.sequences || []).find(p => p.id === id && live(p)) || null : null);
const livePins = data => (data.overrides || []).filter(live);

/** The first date that is projected and can be changed (§1). */
export const scheduleDay = (data, today) => { const s = stateOf(data); return s ? later(today, addDays(s.lastRolloverDate, 1)) : today; };

// A pending activation whose plan is missing or deleted is never applied (§5.1).
const pendingOf = data => { const s = stateOf(data), a = s && s.pendingActivation; return a && livePlan(data, a.sequenceId) ? a : null; };

// Occurrences of `rev` that live pins took the place of. A pin of another revision consumes nothing (§2).
const consumedIn = (data, rev) => new Set(livePins(data).filter(o => o.consumes && o.consumes.rev === rev).map(o => o.consumes.n));
// Occurrences of the current numbering with a recorded miss → the day it was missed (I6). The history says which;
// an edit renumbers without touching history, so it carries the ones still ahead over in `carriedMisses`.
const missesOf = (data, s) => new Map([...(s.carriedMisses || []).map(m => [m.n, m.date]),
  ...(data.dayrecords || []).filter(r => live(r) && r.source === 'sequence' && r.outcome === 'missed' && r.rev === s.rev).map(r => [r.occurrence, r.date])]);
const nextFree = (n, used) => { while (used.has(n)) n++; return n; };

/* ---------------- projection (§3) ---------------- */

// Every date from the schedule day on. Always starts there, because that's the date the pointer belongs to.
function* walk(data, today) {
  const s = stateOf(data), a = pendingOf(data), pins = new Map(livePins(data).map(o => [o.date, o]));
  const enter = (id, rev, n) => ({ plan: livePlan(data, id), rev, n, used: consumedIn(data, rev) });
  let cur = s ? enter(s.sequenceId, s.rev, s.pointer) : { plan: null }, switched = false;
  for (let date = scheduleDay(data, today); ; date = addDays(date, 1)) {
    if (a && !switched && date >= a.effectiveDate) { cur = enter(a.sequenceId, a.rev, a.pointer); switched = true; }
    const pin = pins.get(date);
    if (pin) { yield { date, value: pin.value, source: 'manual', kind: pin.kind }; continue; }
    if (!cur.plan) { yield { date, value: 'none', source: 'none' }; continue; }
    cur.n = nextFree(cur.n, cur.used);
    yield { date, value: cur.plan.steps[mod(cur.n, cur.plan.steps.length)], source: 'sequence', rev: cur.rev, occurrence: cur.n };
    cur.n++;
  }
}

/** Planned days in [from, to]. Dates before the schedule day come from DayRecords, never from here. */
export function project(data, today, from, to) {
  const out = [];
  for (const d of walk(data, today)) { if (d.date > to) break; if (d.date >= from) out.push(d); }
  return out;
}
function dayAt(data, today, date) { for (const d of walk(data, today)) if (d.date === date) return d; }

/** Plan's "Next step", and the date of the miss it's still carrying (§6.8), or null with no active plan. */
export function nextStep(data, today) {
  const s = stateOf(data), a = pendingOf(data), base = scheduleDay(data, today);
  const due = a && base >= a.effectiveDate;
  const at = due ? a : s, plan = at && livePlan(data, at.sequenceId);
  if (!plan) return null;
  const occurrence = nextFree(at.pointer, consumedIn(data, at.rev)), row = mod(occurrence, plan.steps.length);
  let date = null, pins = livePins(data).length; // it's on the first unpinned date, unless another plan starts before then
  for (const d of walk(data, today)) { if (d.rev === at.rev && d.occurrence === occurrence) { date = d.date; break; } if (d.source !== 'manual' || pins-- <= 0) break; }
  const missedOn = (!due && missesOf(data, s).get(occurrence)) || null;
  return { sequenceId: plan.id, rev: at.rev, occurrence, row, of: plan.steps.length, value: plan.steps[row], date, missedOn };
}

/* ---------------- rollover (§5) ---------------- */

const activate = (s, a) => ({ ...s, sequenceId: a.sequenceId, rev: a.rev, pointer: a.pointer, carriedMisses: [], pendingActivation: null });

/** Whether past days, or an activation that starts today, still have to be settled. */
export function rolloverDue(data, today) {
  const s = stateOf(data), a = pendingOf(data);
  return !!s && (addDays(s.lastRolloverDate, 1) < today || !!(a && today >= a.effectiveDate));
}

// 'done' | 'partial' when the routine was logged that day, otherwise null.
function logged(data, date, routineId) {
  const s = (data.sessions || []).find(x => live(x) && x.date === date && x.routineId === routineId);
  const slots = new Set(s ? (data.entries || []).filter(e => live(e) && e.sessionId === s.id).map(e => e.slotId) : []);
  if (!slots.size) return null;
  return s.routineSnapshot.slots.every(x => !x.required || slots.has(x.id)) ? 'done' : 'partial';
}

/** Problems in the logged workouts that decide what a day becomes ([] = none): shape, ids and every reference. */
export function loggingProblems({ routines, exercises, sessions = [], entries = [] }) {
  return [...validateDataset({ routines, exercises, sessions, entries }).filter(p => /^(sessions|entries|records)\b/.test(p)),
    ...sessions.filter(s => s && s.id !== uuidv5Sync(NS.session, `${s.date}:${s.routineId}`)).map(s => `sessions ${s.id}: id doesn't match its date and routine`)];
}

/** Settles every day before `today`, then today's activation. Refuses damaged logging data. @returns a result, or null when nothing is due. */
export function rollover(data, { today, now }) {
  if (!rolloverDue(data, today)) return null;
  const wrong = loggingProblems(data);
  if (wrong.length) no('damaged', 'The logged workouts have a problem, so no day was settled:\n' + wrong.slice(0, 10).join('\n'));
  let s = stateOf(data);
  const a = pendingOf(data), pins = new Map(livePins(data).map(o => [o.date, o])), records = [];
  const old = new Map((data.dayrecords || []).map(r => [r.date, r]));
  let plan = livePlan(data, s.sequenceId), used = consumedIn(data, s.rev), misses = missesOf(data, s);
  const settle = date => {
    if (!s.pendingActivation || !a || date < a.effectiveDate) return;
    s = activate(s, a); plan = livePlan(data, s.sequenceId); used = consumedIn(data, s.rev); misses = new Map();
  };
  for (let date = addDays(s.lastRolloverDate, 1); date < today; date = addDays(date, 1)) {
    settle(date);
    if (live(old.get(date))) no('damaged', `${date} already has a record, but the schedule hasn't passed it.`);
    const pin = pins.get(date), day = (planned, outcome, source, extra) => records.push({ id: old.has(date) ? old.get(date).id : uuidv5Sync(NS.migrate, 'day:' + date), date, planned, source, outcome, ...extra, updatedAt: now, deleted: false });
    if (pin) {
      if (pin.value === 'rest') day('rest', 'rest', 'manual');
      else if (pin.value === 'none') day('none', pin.kind === 'skip' ? 'skipped' : 'none', 'manual');
      else day(pin.value, logged(data, date, pin.value) || 'missed', 'manual');
    } else if (!plan) day('none', 'none', 'none');
    else {
      const n = nextFree(s.pointer, used), step = plan.steps[mod(n, plan.steps.length)], audit = { sequenceId: plan.id, rev: s.rev, occurrence: n };
      const outcome = isWorkout(step) ? logged(data, date, step) : null;
      if (step === 'rest') day('rest', 'rest', 'sequence', audit);
      else if (step === 'none') day('none', 'none', 'sequence', { ...audit, reason: 'open-step' });
      else if (outcome) day(step, outcome, 'sequence', audit);
      else if (!misses.has(n)) { day(step, 'missed', 'sequence', audit); misses.set(n, date); }
      else day('none', 'none', 'sequence', { ...audit, reason: 'repeat-miss' });
      if (!isWorkout(step) || outcome) s = { ...s, pointer: n + 1 }; // a miss holds
    }
    s = { ...s, lastRolloverDate: date };
  }
  settle(today);
  return finish(data, { state: s, dayrecords: records }, { today, now });
}

/* ---------------- results ---------------- */

const byId = (list, changed) => { const m = new Map((list || []).map(r => [r.id, r])); for (const r of changed) m.set(r.id, r); return [...m.values()]; };

// Every write goes through here: consumedAhead and missRecordedFor are derived again (§2) and scheduleVersion moves on. The version
// also moves for a plan that isn't in use, so a draft or activation prepared from its old steps can't be saved.
function finish(data, { state = stateOf(data), overrides = [], dayrecords = [], sequences = [] }, { today, now }, info = {}) {
  const next = { ...data, overrides: byId(data.overrides, overrides), dayrecords: byId(data.dayrecords, dayrecords), sequences: byId(data.sequences, sequences) };
  const seqstate = { ...state, scheduleVersion: state.scheduleVersion + 1, updatedAt: now,
    consumedAhead: [...consumedIn(next, state.rev)].filter(n => n >= state.pointer).sort((x, y) => x - y) };
  const pending = nextFree(state.pointer, consumedIn(next, state.rev));
  seqstate.missRecordedFor = livePlan(next, state.sequenceId) && missesOf(next, state).has(pending) ? pending : null;
  seqstate.carriedMisses = (state.carriedMisses || []).filter(m => m.n >= state.pointer);
  next.seqstate = [seqstate];
  return { changes: { seqstate: [seqstate], overrides, dayrecords, sequences }, data: next, ...info };
}

// What an action does to dates it doesn't name, by full identity: value, source, revision and occurrence (two days of
// Push aren't the same Push). The first day after every pin and the plan boundary is unpinned on both sides, so a
// rotation that runs differently from there on differs on that day already. `changedDates` covers exactly that far:
// enough to know whether anything changes, not a list of every later date that does.
function effect(before, after, today, named) {
  const base = scheduleDay(before, today), a = [before, after].map(d => pendingOf(d)).filter(Boolean).map(x => x.effectiveDate);
  const last = [...livePins(before), ...livePins(after)].map(o => o.date).concat(a, addDays(base, PREVIEW_DAYS - 1)).reduce(later);
  const [x, y] = [before, after].map(d => project(d, today, base, addDays(last, 1)));
  const changedDates = x.filter((d, i) => !named.includes(d.date) && ['value', 'source', 'rev', 'occurrence'].some(f => d[f] !== y[i][f])).map(d => d.date);
  return { changedDates, before: x.slice(0, PREVIEW_DAYS), after: y.slice(0, PREVIEW_DAYS) };
}

/* ---------------- pins (§3.2, §6) ---------------- */

function pin(data, day, value, kind, { actionId, actionSize = 1, consume = true, now }) {
  const old = (data.overrides || []).find(o => o.date === day.date), set = { value, kind, actionId, actionSize, updatedAt: now, deleted: false };
  if (live(old)) return { ...old, ...set, prior: { value: old.value, kind: old.kind } }; // keeps what it consumes
  const over = day.source === 'sequence' ? { rev: day.rev, n: day.occurrence } : null;
  return { id: old ? old.id : uuidv5Sync(NS.migrate, 'override:' + day.date), date: day.date, consumes: consume ? over : null, pinnedOver: over && { ...over }, prior: null, ...set };
}

const checkDate = (data, today, date) => {
  if (!isDateKey(date)) no('bad-date', 'That isn\'t a date.');
  if (date < scheduleDay(data, today)) no('past', 'Past days can\'t be changed.');
};
const checkRoutine = (data, id) => {
  const r = (data.routines || []).find(x => x.id === id && live(x));
  if (!r) no('no-routine', 'That workout doesn\'t exist.');
  if (r.archived) no('archived', 'Archived workouts can\'t be added. Restore it first.');
};
const twoDates = (data, today, a, b) => {
  for (const d of [a, b]) checkDate(data, today, d);
  if (a === b) no('same-date', 'Choose two different days.');
  return [dayAt(data, today, a), dayAt(data, today, b)];
};
// The live pins of an action, if all of them are still there and none has passed (§6.7).
function actionPins(data, today, actionId) {
  const list = actionId ? livePins(data).filter(o => o.actionId === actionId) : [];
  return list.length && list.length === list[0].actionSize && list.every(o => o.date >= scheduleDay(data, today)) ? list : null;
}
/** Whether "Undo" can be offered for this pin. */
export const canUndo = (data, today, o) => live(o) && !!actionPins(data, today, o.actionId);

/** The default start for an activation: tomorrow once something is logged today, otherwise today (§7.1). */
export function defaultEffectiveDate(data, today) {
  const ids = new Set((data.sessions || []).filter(s => live(s) && s.date === today).map(s => s.id));
  return (data.entries || []).some(e => live(e) && ids.has(e.sessionId)) ? addDays(today, 1) : today;
}

/* ---------------- editing a plan in use (§7.2) ---------------- */

// `at` = { rev, pointer } of the numbering being replaced. `index` = old row → new row, for rows that survive.
function renumber(data, at, len, index, newLen, startRow) {
  const used = consumedIn(data, at.rev), pending = nextFree(at.pointer, used);
  let anchor = null;
  if (index.size) { anchor = pending; while (used.has(anchor) || !index.has(mod(anchor, len))) anchor++; }
  else if (!(Number.isInteger(startRow) && startRow >= 0 && startRow < newLen)) no('needs-start', 'None of the old steps are left. Choose which step comes next.');
  const pointer = anchor === null ? startRow : index.get(mod(anchor, len));
  const to = n => { // the k-th use of a row from the anchor becomes the k-th use of that row from the new pointer
    const row = mod(n, len);
    if (anchor === null || n < anchor || !index.has(row)) return null;
    const k = Math.floor((n - anchor - mod(row - anchor, len)) / len);
    return pointer + mod(index.get(row) - pointer, newLen) + k * newLen;
  };
  return { pointer, to };
}

/* ---------------- actions ---------------- */

// Each returns { state?, overrides?, sequences?, named?, preview?, ... } to be finished by act().
const actions = {
  assign(data, { date, value }, c) {
    checkDate(data, c.today, date);
    if (value !== 'rest') checkRoutine(data, value);
    const day = dayAt(data, c.today, date);
    // Q-A: the step this date held is used up, and the confirmation says so.
    return { overrides: [pin(data, day, value, 'assign', c)], named: [date], usesUp: day.source === 'sequence' ? { value: day.value, rev: day.rev, n: day.occurrence } : null };
  },
  move(data, { from, to }, c) {
    const [a, b] = twoDates(data, c.today, from, to);
    if (a.value === 'none') no('nothing-there', 'There\'s nothing planned on that day to move.');
    if (b.source === 'sequence') return actions.swap(data, { a: from, b: to }, c);
    return { overrides: [pin(data, b, a.value, 'move', { ...c, actionSize: 2 }), pin(data, a, 'none', 'move', { ...c, actionSize: 2 })], named: [from, to] };
  },
  swap(data, { a, b }, c) {
    const [x, y] = twoDates(data, c.today, a, b);
    return { overrides: [pin(data, x, y.value, 'swap', { ...c, actionSize: 2 }), pin(data, y, x.value, 'swap', { ...c, actionSize: 2 })], named: [a, b] };
  },
  clear(data, { date }, c) {
    checkDate(data, c.today, date);
    return { overrides: [pin(data, dayAt(data, c.today, date), 'none', 'clear', c)], named: [date] };
  },
  skip(data, _, c) {
    const next = nextStep(data, c.today);
    if (!next) no('no-plan', 'There\'s no active plan.');
    if (!isWorkout(next.value) || !next.date) no('nothing-to-skip', 'The next step isn\'t a workout that can be skipped.');
    return { overrides: [pin(data, dayAt(data, c.today, next.date), 'none', 'skip', c)], named: [next.date] };
  },
  shift(data, { date }, c) {
    checkDate(data, c.today, date);
    if (!livePlan(data, stateOf(data).sequenceId)) no('no-plan', 'There\'s no active plan.');
    const taken = new Set(livePins(data).map(o => o.date));
    while (taken.has(date)) date = addDays(date, 1);
    return { overrides: [pin(data, dayAt(data, c.today, date), 'rest', 'shift', { ...c, consume: false })], named: [date], preview: true };
  },
  undo(data, { actionId }, c) {
    const pins = actionPins(data, c.today, actionId);
    if (!pins) no('no-undo', 'That change can\'t be undone any more.');
    return { named: pins.map(o => o.date), overrides: pins.map(o => o.prior
      ? { ...o, value: o.prior.value, kind: o.prior.kind, actionId: null, actionSize: 1, prior: null, updatedAt: c.now }
      : { ...o, deleted: true, updatedAt: c.now }) };
  },
  revert(data, { date }, c) {
    checkDate(data, c.today, date);
    const o = livePins(data).find(x => x.date === date);
    if (!o) no('not-pinned', 'That day already follows the plan.');
    const other = o.actionId && livePins(data).find(x => x.actionId === o.actionId && x.date !== date);
    return { overrides: [{ ...o, deleted: true, updatedAt: c.now }], named: [date], otherDate: other ? other.date : null }; // the other date isn't changed
  },
  activate(data, { sequenceId, row, effectiveDate }, c) {
    if (effectiveDate == null) { // the default depends on what's logged today, which doesn't move scheduleVersion
      effectiveDate = defaultEffectiveDate(data, c.today);
      if (c.expect && c.expect.defaultStart !== effectiveDate) no('stale', 'Your schedule changed. Check it again.');
    }
    const plan = livePlan(data, sequenceId), s = stateOf(data);
    if (!plan) no('no-such-plan', 'That plan doesn\'t exist.');
    if (!Number.isInteger(row) || row < 0 || row >= plan.steps.length) no('bad-row', 'Choose a step to start on.');
    if (effectiveDate !== c.today && effectiveDate !== addDays(c.today, 1)) no('bad-date', 'A plan starts today or tomorrow.');
    const a = { sequenceId, rev: s.nextRev, pointer: row, effectiveDate }, state = { ...s, nextRev: s.nextRev + 1, pendingActivation: a };
    return { state: effectiveDate === c.today ? activate(state, a) : state, preview: true };
  },
  cancelActivation(data, _, c) {
    if (!stateOf(data).pendingActivation) no('nothing-pending', 'No plan is waiting to start.');
    return { state: { ...stateOf(data), pendingActivation: null }, preview: true };
  },
  // rows: [{ from: old row index | null, step }]. `from` keeps a row's identity when it's moved or replaced.
  editPlan(data, { sequenceId, name, rows, startRow }, c) {
    const plan = livePlan(data, sequenceId), s = stateOf(data);
    if (!plan) no('no-such-plan', 'That plan doesn\'t exist.');
    if (name !== undefined && (typeof name !== 'string' || !name.trim())) no('bad-name', 'A plan needs a name.');
    const renamed = { ...plan, ...(name === undefined ? {} : { name: name.trim() }), updatedAt: c.now };
    if (rows === undefined) return { sequences: [renamed] };
    if (!Array.isArray(rows) || !rows.length) no('bad-steps', 'A plan needs at least one step.');
    const index = new Map(), len = plan.steps.length;
    rows.forEach(({ from, step }, i) => {
      if (from !== null) {
        if (!Number.isInteger(from) || from < 0 || from >= len || index.has(from)) no('bad-steps', 'The steps don\'t match the saved plan.');
        index.set(from, i);
      }
      if (step === 'rest' || (from !== null && plan.steps[from] === step)) return; // rest, or as it was: an archived or open step may stay
      if (step === 'none') no('bad-steps', 'Open steps can\'t be added.');
      checkRoutine(data, step);
    });
    const steps = rows.map(r => r.step), saved = { ...renamed, steps };
    const same = steps.length === len && rows.every((r, i) => r.from === i && r.step === plan.steps[i]);
    const active = s.sequenceId === plan.id, pending = !!s.pendingActivation && s.pendingActivation.sequenceId === plan.id;
    if (same || !(active || pending)) return { sequences: [saved] };
    let state = { ...s };
    const pins = new Map();
    const move = at => {
      const r = renumber(data, at, len, index, steps.length, startRow), rev = state.nextRev;
      state.nextRev++;
      for (const o of livePins(data)) if (o.consumes && o.consumes.rev === at.rev && o.consumes.n >= at.pointer) { // the rest are spent
        const n = r.to(o.consumes.n);
        pins.set(o.id, { ...o, consumes: n === null ? null : { rev, n }, updatedAt: c.now });
      }
      return { ...r, rev };
    };
    if (active) {
      const r = move(s), stays = n => n >= s.pointer && index.has(mod(n, len)) && steps[index.get(mod(n, len))] === plan.steps[mod(n, len)];
      state = { ...state, rev: r.rev, pointer: r.pointer, // a miss follows its workout, unless another one took the row's place
        carriedMisses: [...missesOf(data, s)].filter(([n]) => stays(n)).map(([n, date]) => ({ n: r.to(n), date })).filter(m => m.n !== null) };
    }
    if (pending) { const r = move(s.pendingActivation); state = { ...state, pendingActivation: { ...s.pendingActivation, rev: r.rev, pointer: r.pointer } }; }
    return { state, overrides: [...pins.values()], sequences: [saved], preview: true };
  },
  deletePlan(data, { sequenceId }, c) {
    const plan = livePlan(data, sequenceId), s = stateOf(data);
    if (!plan) no('no-such-plan', 'That plan doesn\'t exist.');
    if (s.sequenceId === plan.id) no('plan-in-use', 'The active plan can\'t be deleted.');
    if (s.pendingActivation && s.pendingActivation.sequenceId === plan.id) no('plan-in-use', 'This plan is waiting to start. Cancel that first.');
    return { sequences: [{ ...plan, deleted: true, updatedAt: c.now }] };
  },
  restorePlan(data, { sequenceId }, c) {
    const plan = data.sequences.find(p => p.id === sequenceId && p.deleted);
    if (!plan) no('no-such-plan', 'There\'s no deleted plan to restore.');
    return { sequences: [{ ...plan, deleted: false, updatedAt: c.now }] };
  },
};
export const ACTIONS = Object.keys(actions);

/** What a screen must hand back when it saves what it showed (§6.0). */
export const ticket = (data, today) => ({ scheduleVersion: stateOf(data).scheduleVersion, today, defaultStart: defaultEffectiveDate(data, today) });

/**
 * Computes one action from the records as they are now. The same call makes the preview and the save.
 * @param c { today, now, actionId, expect } `expect` is the ticket the owner's screen was built from.
 * @returns { changes, data, changedDates, before, after, needsPreview, ... }
 */
export function act(data, name, args, c) {
  if (!Object.hasOwn(actions, name)) throw new TypeError('unknown schedule action: ' + name);
  const s = stateOf(data);
  if (c.expect && (c.expect.scheduleVersion !== s.scheduleVersion || c.expect.today !== c.today) || rolloverDue(data, c.today))
    no('stale', 'Your schedule changed. Check it again.');
  const { state, overrides, sequences, named = [], preview = false, ...info } = actions[name](data, args || {}, c);
  const r = finish(data, { state, overrides, sequences }, c, info);
  Object.assign(r, effect(data, r.data, c.today, named));
  r.needsPreview = preview || r.changedDates.length > 0;
  return r;
}

/** Problems in the schedule's own records ([] = none). Checked before and after every write. */
export function scheduleProblems({ routines, sequences, seqstate, overrides, dayrecords }) {
  return validateDataset({ routines, sequences, seqstate, overrides, dayrecords }).filter(p => /^(sequences|seqstate|overrides|dayrecords|records)\b/.test(p));
}
