// Synthetic schedules for the engine's tests. Dates follow SCHEDULING_SPEC §9: Monday 2027-01-04 is day 0.
import assert from 'node:assert/strict';
import { act, rollover, project, scheduleProblems, ticket } from '../../../v2/js/model/schedule.js';
import { addDays } from '../../../v2/js/model/dates.js';
import { SEQSTATE_ID, uuidv5Sync, NS } from '../../../v2/js/model/ids.js';

export const id = (kind, n) => `${kind}0000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
export const MON = '2027-01-04', day = n => addDays(MON, n);
const NAMES = ['Push', 'Pull', 'Legs', 'Upper', 'Lower', 'Old'];
export const R = Object.fromEntries(NAMES.map((n, i) => [n, id('a', i + 1)]));
const nameOf = Object.fromEntries(Object.entries(R).map(([k, v]) => [v, k]));
const base = { updatedAt: 1, deleted: false };
export const PLAN = n => id('b', n), PPRL = PLAN(1), UL = PLAN(2);
const val = v => R[v] || v;
export const plan = (pid, ...steps) => ({ id: pid, name: 'Plan ' + pid.slice(-1), steps: steps.map(val), order: 0, ...base });

// `active` = plan id or null. Every routine has two required slots and a bonus one.
export function make({ plans = [plan(PPRL, 'Push', 'Pull', 'rest', 'Legs'), plan(UL, 'Upper', 'Lower')], active = PPRL, pointer = 0, today = MON } = {}) {
  return {
    routines: NAMES.map((name, i) => ({ id: R[name], name, colorId: 'red', order: i, archived: false, ...base,
      slots: [1, 2, 3].map(k => ({ id: id('c', i * 10 + k), num: '1', label: 's', note: '', required: k < 3, exerciseIds: [id('d', 1)] })) })),
    exercises: [{ id: id('d', 1), name: 'x', archived: false, v1Keys: [], ...base }],
    sequences: plans, overrides: [], dayrecords: [], sessions: [], entries: [],
    seqstate: [{ id: SEQSTATE_ID, sequenceId: active, rev: 1, nextRev: 2, pointer, consumedAhead: [], lastRolloverDate: addDays(today, -1), missRecordedFor: null, pendingActivation: null, scheduleVersion: 1, ...base }],
  };
}
export const st = d => d.seqstate[0];
export const pinOn = (d, date) => d.overrides.find(o => o.date === date && !o.deleted);
export const rec = (d, date) => d.dayrecords.find(r => r.date === date);

let serial = 0;
export const newId = () => id('e', ++serial);
export const ctx = (today, extra) => ({ today, now: 1000 + ++serial, actionId: newId(), ...extra });
export const sound = d => { assert.deepEqual(scheduleProblems(d), []); return d; };
export const run = (d, today, name, args) => { const seen = ticket(d, today), r = act(d, name, args, ctx(today, { expect: seen })); sound(r.data); return r; };
export const go = (d, today, name, args) => run(d, today, name, args).data;
export const roll = (d, today) => { const r = rollover(d, ctx(today)); return r ? sound(r.data) : d; };

// Logs `slots` of the routine's slots (all three by default).
export function log(d, date, routine, slots = 3, { deleted = false } = {}) {
  const r = d.routines.find(x => x.id === R[routine]), sid = uuidv5Sync(NS.session, `${date}:${R[routine]}`);
  return { ...d, sessions: [...d.sessions, { id: sid, date, routineId: r.id, routineSnapshot: { name: r.name, colorId: 'red', slots: r.slots }, ...base }],
    entries: [...d.entries, ...r.slots.slice(0, slots).map(s => ({ id: newId(), sessionId: sid, slotId: s.id, exerciseId: id('d', 1), exerciseName: 'x', completedAt: 5, ...base, deleted }))] };
}
// 'Push·0' from the rotation, 'Push*' for a pin, '-' with no plan. Same notation as the spec's tables.
export const show = p => (p.source === 'manual' ? `${nameOf[p.value] || p.value}*` : p.source === 'none' ? '-' : `${nameOf[p.value] || p.value}·${p.occurrence}`);
export const view = (d, today, n = 7, from = today) => project(d, today, from, addDays(from, n - 1)).map(show).join(' ');
export const past = (d, from, n) => Array.from({ length: n }, (_, i) => { const r = rec(d, addDays(from, i)); return r ? `${nameOf[r.planned] || r.planned}:${r.outcome}` : '?'; }).join(' ');
export const refused = (f, code) => assert.throws(f, e => e.name === 'ScheduleError' && e.code === code, `expected a refusal: ${code}`);
