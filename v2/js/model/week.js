// What the Week screen shows (L29, SCHEDULING_SPEC §3, §5, §8). Pure: it reads the schedule and the logged workouts, and
// decides nothing the engine hasn't. Settled days come from their DayRecord, today and later from the projection, and
// what was done from the entries, so a later correction shows here too.
import { addDays, dayDiff, weekdayIndex } from './dates.js';
import { project, rollover, rolloverDue, scheduleDay, loggingProblems } from './schedule.js';
import { sessionStatus, progress, workoutId } from './session.js';

export const mondayOf = date => addDays(date, -weekdayIndex(date));
const live = r => !!r && !r.deleted;
const OUTCOME = { done: 'complete', partial: 'partial', missed: 'missed' };

/**
 * `data` = the schedule, plus every session and entry from the last settled day through this week.
 * @returns { today, from, problem, days: [{ date, value, reason, workouts }] }
 *   value: 'rest' | 'none' | 'skipped' | 'unknown' (before this schedule began) | 'unsettled' | a routine id
 *   workouts: the planned one first, then anything else logged that day: { routineId, name, colorId, status, done, total }
 *   status: planned | partial | complete | finished | missed | untracked (v1 kept no record) | damaged
 *   problem: why past days couldn't be settled, or null. Days the schedule hasn't passed are then 'unsettled'.
 */
export function weekView(data, { today, now, from }) {
  let d = data, problem = null;
  // A tab that can't save still shows the schedule as it will be settled.
  try { if (rolloverDue(d, today)) d = rollover(d, { today, now }).data; } catch (e) { if (e.code !== 'damaged') throw e; problem = e.message; }
  const to = addDays(from, 6), routines = new Map(d.routines.map(r => [r.id, r])), records = new Map(d.dayrecords.filter(live).map(r => [r.date, r]));
  const start = scheduleDay(d, today), ahead = new Map((to >= start ? project(d, today, from, to) : []).map(x => [x.date, x]));

  const workout = (date, routineId, record) => {
    const id = workoutId(date, routineId), sessions = d.sessions.filter(s => s && s.date === date && s.routineId === routineId), session = sessions[0];
    const ids = new Set([id, ...sessions.map(s => s.id)]), entries = d.entries.filter(e => e && ids.has(e.sessionId)), r = routines.get(routineId);
    const own = { routineId, name: (r && r.name) || 'Deleted workout', colorId: r && r.colorId };
    if (loggingProblems({ routines: d.routines, exercises: d.exercises, sessions, entries }).length) return { ...own, status: 'damaged' };
    if (!live(session)) return { ...own, status: record ? OUTCOME[record.outcome] || 'untracked' : date < today ? 'unsettled' : 'planned' };
    const { name, colorId, slots } = session.routineSnapshot;
    return { routineId, name, colorId, status: sessionStatus(session, entries, { date, today }), ...progress(slots, entries) };
  };
  const days = Array.from({ length: 7 }, (_, i) => {
    const date = addDays(from, i), record = records.get(date), next = ahead.get(date), planned = record ? record.planned : next ? next.value : date > d.seqstate[0].lastRolloverDate ? 'unsettled' : 'unknown';
    const value = record && record.outcome === 'skipped' ? 'skipped' : planned;
    const main = ['rest', 'none', 'skipped', 'unknown', 'unsettled'].includes(value) ? [] : [workout(date, value, record)];
    const others = [...new Set(d.sessions.filter(s => s && s.date === date && s.routineId !== planned).map(s => s.routineId))].map(id => workout(date, id, null))
      .filter(w => !['planned', 'missed', 'unsettled'].includes(w.status)); // nothing is logged in it
    return { date, value, reason: (record && record.reason) || null, workouts: [...main, ...others] };
  });
  return { today, from, problem, days };
}

/** The week in the address, as its Monday. Anything unreadable, or years away, is this week. */
export const weekFrom = (date, today) => mondayOf(date && Math.abs(dayDiff(today, date)) <= 3660 ? date : today);
