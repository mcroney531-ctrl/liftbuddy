// What Week shows (model/week.js), against the schedule engine and its synthetic schedules.
import test from 'node:test';
import assert from 'node:assert/strict';
import { weekView, weekFrom, mondayOf } from '../../v2/js/model/week.js';
import { rangeLabel, parseRoute } from '../../v2/js/ui/screens.js';
import { make, R, MON, day, go, roll, log, rec, st } from './lib/sched.js';
const eq = assert.equal, same = assert.deepEqual;
const names = Object.fromEntries(Object.entries(R).map(([k, v]) => [v, k]));
const freeze = o => { if (o && typeof o === 'object' && !Object.isFrozen(o)) { Object.freeze(o); Object.values(o).forEach(freeze); } return o; };
const week = (d, today, from = mondayOf(today)) => weekView(freeze(d), { today, now: 5, from });
const line = v => v.days.map(d => (d.workouts.length ? d.workouts.map(w => `${w.name}:${w.status}`).join('+') : d.value)).join(' ');
const change = (d, store, f) => ({ ...d, [store]: d[store].map(f) });

test('Week: a miss shows once and the workout waits; what was logged shows its real state', () => {
  let d = roll(log(make(), MON, 'Push'), day(1)); d = roll(d, day(3)); // Push done; Tuesday and Wednesday nothing
  eq(line(week(d, day(3))), 'Push:complete Pull:missed none Pull:planned rest Legs:planned Push:planned');
  eq(week(d, day(3)).days[2].reason, 'repeat-miss');
  const partial = week(log(d, day(3), 'Pull', 1), day(3)).days[3].workouts[0]; same([partial.status, partial.done, partial.total], ['partial', 1, 2]);
  const ended = change(log(d, day(3), 'Pull', 1), 'sessions', s => ({ ...s, finishedAt: 9 })); eq(week(ended, day(3)).days[3].workouts[0].status, 'finished');
  eq(line(week(d, day(3), day(7))), 'Pull:planned rest Legs:planned Push:planned Pull:planned rest Legs:planned'); // next week starts from today, not from its own Monday
});
test('Week: a tab that can\'t save shows exactly what will be settled, and changes nothing', () => {
  for (const gap of [1, 2, 6, 7, 40]) for (const logs of [[], [[0, 'Push']], [[0, 'Push'], [1, 'Pull']]]) {
    let d = make(); for (const [n, r] of logs) d = log(d, day(n), r);
    same(week(d, day(gap)), week(roll(d, day(gap)), day(gap))); same(week(d, day(gap), MON), week(roll(d, day(gap)), day(gap), MON)); eq(st(d).lastRolloverDate, day(-1));
  }
});
test('Week: later changes to a settled day show; the day\'s record and past names don\'t change', () => {
  const settled = roll(log(make(), MON, 'Push', 1), day(1)); eq(week(settled, day(1)).days[0].workouts[0].status, 'partial');
  const full = { ...settled, entries: log(make(), MON, 'Push', 3).entries }; eq(week(full, day(1)).days[0].workouts[0].status, 'complete'); eq(rec(full, MON).outcome, 'partial');
  const undone = change(settled, 'entries', e => ({ ...e, deleted: true })); eq(week(undone, day(1)).days[0].workouts[0].status, 'missed');
  const late = log(roll(make(), day(1)), MON, 'Push'); eq(week(late, day(1)).days[0].workouts[0].status, 'complete'); eq(rec(late, MON).outcome, 'missed'); // logged afterwards
  const renamed = change(settled, 'routines', r => (r.id === R.Push ? { ...r, name: 'New name', colorId: 'blue' } : r)); same([week(renamed, day(1)).days[0].workouts[0].name, week(renamed, day(1)).days[0].workouts[0].colorId], ['Push', 'red']);
  const gone = change(roll(make(), day(1)), 'routines', r => ({ ...r, archived: true })); eq(week(gone, day(1)).days[0].workouts[0].name, 'Push');
});
test('Week: pins, skips, rest and workouts nobody planned', () => {
  let d = go(make(), MON, 'skip'); d = go(d, MON, 'assign', { date: day(2), value: R.Upper });
  eq(line(week(d, MON)), 'none Pull:planned Upper:planned Legs:planned Push:planned Pull:planned rest'); d = roll(d, day(1)); eq(week(d, day(1)).days[0].value, 'skipped');
  eq(line(week(log(d, MON, 'Legs'), day(1))).split(' ')[0], 'Legs:complete'); eq(line(week(log(log(make(), MON, 'Push'), MON, 'Legs', 1), MON)).split(' ')[0], 'Push:complete+Legs:partial');
  eq(line(week(log(make(), MON, 'Legs', 1, { deleted: true }), MON)).split(' ')[0], 'Push:planned'); // everything in it was undone
});
test('Week: no plan, days before the schedule began, and what v1 never recorded', () => {
  const none = make({ active: null }); eq(line(week(none, day(2))), 'none none none none none none none');
  eq(line(week(make({ today: day(3) }), day(3))), 'unknown unknown unknown Push:planned Pull:planned rest Legs:planned');
  const old = { ...make({ today: day(1) }), dayrecords: [{ id: '10000000-0000-4000-8000-000000000001', date: MON, planned: R.Push, source: 'manual', outcome: 'none', updatedAt: 1, deleted: false }] };
  eq(week(old, day(1)).days[0].workouts[0].status, 'untracked');
});
test('Week: one damaged workout is marked and the rest still show; days that can\'t be settled say so', () => {
  const bad = change(log(make(), MON, 'Push'), 'entries', e => ({ ...e, slotId: '90000000-0000-4000-8000-000000000001' })); eq(line(week(bad, MON)), 'Push:damaged Pull:planned rest Legs:planned Push:planned Pull:planned rest');
  const stuck = week(bad, day(2)); assert.match(stuck.problem, /no day was settled/); eq(stuck.days[1].value, 'unsettled'); eq(stuck.days[0].workouts[0].status, 'damaged');
  const orphan = roll(log(make(), MON, 'Push'), day(1)); eq(week({ ...orphan, sessions: [] }, day(1)).days[0].workouts[0].status, 'damaged'); // never "missed"
});
test('Week: dates, addresses and labels', () => {
  eq(weekFrom(undefined, day(3)), MON); eq(weekFrom(day(9), day(3)), day(7)); eq(weekFrom('9999-01-01', day(3)), MON); eq(mondayOf(day(6)), MON);
  eq(rangeLabel('2026-12-14', '2026-12-16'), 'Dec 14 – 20'); eq(rangeLabel('2026-11-30', '2026-12-16'), 'Nov 30 – Dec 6'); eq(rangeLabel('2026-12-28', '2026-12-16'), 'Dec 28, 2026 – Jan 3, 2027'); eq(rangeLabel('2027-01-04', '2026-12-16'), 'Jan 4 – 10, 2027');
  same(parseRoute(''), { name: 'week', date: undefined }); eq(parseRoute('#week/2026-12-14').date, '2026-12-14'); eq(parseRoute('#nope').name, 'week'); same(parseRoute('#day/2026-12-14/r'), { name: 'day', date: '2026-12-14', routineId: 'r' });
});
