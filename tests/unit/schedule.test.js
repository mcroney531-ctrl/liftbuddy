// The scheduling engine: named regressions RS1a–RS3h first, then S1–S18 and the spec's examples (SCHEDULING_SPEC §9, §12).
import test from 'node:test';
import assert from 'node:assert/strict';
import { act, project, nextStep, rollover, rolloverDue, scheduleDay, canUndo, defaultEffectiveDate, scheduleProblems, ticket } from '../../v2/js/model/schedule.js';
import { addDays } from '../../v2/js/model/dates.js';
import { readFileSync } from 'node:fs';
import { prepareV2Backup } from '../../v2/js/migrate/backup-file.js';
import { uuidv5, uuidv5Sync, NS } from '../../v2/js/model/ids.js';
import { make, plan, PLAN, PPRL, UL, R, MON, day, st, pinOn, rec, run, go, roll, log, view, past, refused, ctx } from './lib/sched.js';

const [TUE, WED, THU, FRI, SAT, SUN] = [1, 2, 3, 4, 5, 6].map(day);
const eq = assert.equal, same = assert.deepEqual;
const undoOf = (d, date) => ({ actionId: pinOn(d, date).actionId });
// Everything that must match between "all at once" and "day by day"; versions and timestamps count writes.
const bare = d => ({ s: { ...st(d), scheduleVersion: 0, updatedAt: 0 }, r: d.dayrecords.map(r => ({ ...r, updatedAt: 0 })), o: d.overrides });
const freeze = d => { const f = o => { if (o && typeof o === 'object' && !Object.isFrozen(o)) { Object.freeze(o); Object.values(o).forEach(f); } return o; }; return f(d); };

/* ---------------- RS1: activation at the boundary (E8) ---------------- */

const e8 = () => { let d = roll(log(make(), MON, 'Push'), TUE); d = log(d, TUE, 'Pull'); eq(defaultEffectiveDate(d, TUE), WED); return go(d, TUE, 'activate', { sequenceId: UL, row: 1 }); };

test('RS1a: Tuesday\'s preview of a Wednesday activation', () => {
  const d = e8();
  eq(st(d).pendingActivation.effectiveDate, WED);
  eq(view(d, TUE, 3), 'Pull·1 Lower·1 Upper·2'); eq(st(d).sequenceId, PPRL);
});
test('RS1b: Wednesday\'s boot activates the same day; Tuesday is frozen under the old plan', () => {
  const d = roll(e8(), WED);
  eq(past(d, TUE, 1), 'Pull:done'); eq(rec(d, TUE).sequenceId, PPRL);
  same([st(d).sequenceId, st(d).rev, st(d).pointer, st(d).pendingActivation], [UL, 2, 1, null]); eq(view(d, WED, 2), 'Lower·1 Upper·2');
});
test('RS1c: Wednesday\'s workout counts, whether or not the day was settled first', () => {
  const left = e8(); // the app stayed open past midnight
  eq(view(left, WED, 1), 'Lower·1');
  for (const d of [left, roll(left, WED)]) { const t = roll(log(d, WED, 'Lower'), THU); eq(past(t, TUE, 2), 'Pull:done Lower:done'); eq(view(t, THU, 1), 'Upper·2'); }
  // nothing to process, but today's activation is still due
  const s = roll(go(make(), MON, 'activate', { sequenceId: UL, row: 0, effectiveDate: TUE }), TUE);
  eq(st(s).sequenceId, UL); eq(rolloverDue(s, TUE), false);
});
test('RS1d: catching up across the boundary equals daily rollovers; nothing logged until Saturday', () => {
  for (const n of [1, 3, 30]) { let daily = e8(); for (let i = 2; i <= 1 + n; i++) daily = roll(daily, day(i)); same(bare(roll(e8(), day(1 + n))), bare(daily)); }
  const d = roll(e8(), SAT);
  eq(past(d, TUE, 4), 'Pull:done Lower:missed none:none none:none'); eq(view(d, SAT, 1), 'Lower·1');
});
test('RS1e: a pin made before the boundary uses the new plan\'s step; cancelling or replacing drops it', () => {
  const d = go(e8(), TUE, 'clear', { date: THU }), pinned = pinOn(d, THU);
  same(pinned.consumes, { rev: 2, n: 2 }); eq(view(d, TUE, 4), 'Pull·1 Lower·1 none* Lower·3');
  const cancelled = go(d, TUE, 'cancelActivation');
  eq(view(cancelled, TUE, 4), 'Pull·1 rest·2 none* Legs·3'); same(pinOn(cancelled, THU), pinned);
  const replaced = go(d, TUE, 'activate', { sequenceId: UL, row: 0, effectiveDate: WED });
  eq(st(replaced).pendingActivation.rev, 3); eq(view(replaced, TUE, 5), 'Pull·1 Upper·0 none* Lower·1 Upper·2');
});

/* ---------------- RS2: editing after history ---------------- */

const E9ROWS = [{ from: 3, step: R.Legs }, { from: 1, step: R.Pull }, { from: 0, step: R.Push }, { from: 2, step: 'rest' }];
function e9() {
  let d = go(make(), MON, 'clear', { date: TUE });
  for (let i = 0; i < 10; i++) { d = roll(d, day(i)); const p = project(d, day(i), day(i), day(i))[0]; const name = Object.keys(R).find(k => R[k] === p.value); if (name) d = log(d, day(i), name); }
  return go(roll(d, day(10)), day(10), 'clear', { date: day(13) });
}
test('RS2a: an edit after three rounds with one spent and one upcoming step (E9)', () => {
  const d = e9(), [spent, up] = [pinOn(d, TUE), pinOn(d, day(13))];
  eq(st(d).pointer, 10); same(spent.consumes, { rev: 1, n: 1 }); same(up.consumes, { rev: 1, n: 13 });
  const r = run(d, day(10), 'editPlan', { sequenceId: PPRL, rows: E9ROWS }), e = r.data;
  same([st(e).rev, st(e).pointer, st(e).consumedAhead], [2, 3, [5]]);
  same(pinOn(e, day(13)).consumes, { rev: 2, n: 5 }); same(pinOn(e, TUE), spent);
  eq(view(e, day(10)), 'rest·3 Legs·4 Push·6 none* rest·7 Legs·8 Pull·9');
  eq(r.needsPreview, true); same(r.after, project(e, day(10), day(10), day(23)));
});
test('RS2b: a past pin whose step is still ahead is remapped, not lost', () => {
  // Mon missed holds Push·0; Tue was cleared and used up Pull·1; on Wednesday the pointer is still 0.
  const d = roll(go(make(), MON, 'clear', { date: TUE }), WED);
  eq(view(d, WED, 3), 'Push·0 rest·2 Legs·3');
  const e = go(d, WED, 'editPlan', { sequenceId: PPRL, rows: [{ from: 1, step: R.Pull }, { from: 0, step: R.Push }, { from: 2, step: 'rest' }, { from: 3, step: R.Legs }] });
  same(pinOn(e, TUE).consumes, { rev: 2, n: 4 }); same(pinOn(e, TUE).pinnedOver, { rev: 1, n: 1 });
  eq(view(e, WED, 6), 'Push·1 rest·2 Legs·3 Push·5 rest·6 Legs·7'); eq(st(e).missRecordedFor, 1);
});
test('RS2c: edit, run, edit, switch away and back: no old use comes back, and the audit fields never change', () => {
  let d = e9(); const audit = x => x.overrides.map(o => o.pinnedOver), first = audit(d);
  d = go(d, day(10), 'editPlan', { sequenceId: PPRL, rows: E9ROWS });
  d = roll(d, day(16));
  d = go(d, day(16), 'editPlan', { sequenceId: PPRL, rows: [2, 3, 0, 1].map(from => ({ from, step: d.sequences.find(p => p.id === PPRL).steps[from] })) });
  d = roll(go(d, day(16), 'activate', { sequenceId: UL, row: 0, effectiveDate: day(16) }), day(20));
  d = go(d, day(20), 'activate', { sequenceId: PPRL, row: 0, effectiveDate: day(20) });
  same(audit(d), first); eq(st(d).rev, 5);
  eq(view(d, day(20), 8), 'Push·0 rest·1 Legs·2 Pull·3 Push·4 rest·5 Legs·6 Pull·7');
});

/* ---------------- RS3: states and stale screens ---------------- */

test('RS3a: open steps pass with the day (E11), can be the next step, and can be edited', () => {
  const make2 = () => make({ plans: [plan(PPRL, 'Push', 'none')] });
  const d = roll(log(make2(), MON, 'Push'), WED);
  eq(past(d, MON, 2), 'Push:done none:none'); eq(rec(d, TUE).reason, 'open-step'); eq(view(d, WED, 2), 'Push·2 none·3');
  const t = roll(log(make2(), MON, 'Push'), TUE);
  same([nextStep(t, TUE).value, nextStep(t, TUE).occurrence], ['none', 1]); refused(() => go(t, TUE, 'skip'), 'nothing-to-skip');
  const e = go(t, TUE, 'editPlan', { sequenceId: PPRL, rows: [{ from: 1, step: 'none' }, { from: 0, step: R.Push }, { from: null, step: R.Legs }] });
  eq(view(e, TUE, 4), 'none·0 Push·1 Legs·2 none·3');
  eq(view(go(t, TUE, 'editPlan', { sequenceId: PPRL, rows: [{ from: 0, step: R.Push }, { from: 1, step: R.Pull }] }), TUE, 2), 'Pull·1 Push·2');
  for (const rows of [[{ from: 0, step: 'none' }], [{ from: 0, step: R.Push }, { from: null, step: 'none' }]]) refused(() => go(t, TUE, 'editPlan', { sequenceId: PPRL, rows }), 'bad-steps');
});
test('RS3b: no active plan: every action, rollover, then an activation', () => {
  let d = make({ active: null });
  eq(view(d, MON, 3), '- - -'); eq(nextStep(d, MON), null);
  refused(() => go(d, MON, 'skip'), 'no-plan'); refused(() => go(d, MON, 'shift', { date: MON }), 'no-plan');
  d = go(d, MON, 'assign', { date: MON, value: R.Push }); d = go(d, MON, 'assign', { date: TUE, value: R.Pull });
  d = go(d, MON, 'move', { from: TUE, to: THU }); eq(pinOn(d, THU).kind, 'move'); eq(view(d, MON, 4), 'Push* none* - Pull*');
  d = go(d, MON, 'swap', { a: MON, b: THU }); d = go(d, MON, 'clear', { date: WED });
  eq(view(d, MON, 5), 'Pull* none* none* Push* -'); assert.ok(d.overrides.every(o => o.consumes === null && o.pinnedOver === null));
  refused(() => go(d, MON, 'move', { from: FRI, to: SAT }), 'nothing-there');
  d = roll(log(d, MON, 'Pull', 1), SAT); eq(past(d, MON, 5), 'Pull:partial none:none none:none Push:missed none:none'); eq(rec(d, FRI).source, 'none');
  eq(view(go(d, SAT, 'activate', { sequenceId: UL, row: 1, effectiveDate: SAT }), SAT, 2), 'Lower·1 Upper·2');
});
test('RS3c: a week 1, 4 or 52 weeks ahead is the same week in one long projection', () => {
  let d = go(e8(), TUE, 'clear', { date: day(9) }); d = go(d, TUE, 'shift', { date: day(30) });
  const long = project(d, TUE, TUE, day(400));
  for (const w of [1, 4, 52]) { const a = day(7 * w), b = day(7 * w + 6); same(project(d, TUE, a, b), long.filter(x => x.date >= a && x.date <= b)); eq(project(d, TUE, a, b).length, 7); }
});
test('RS3d: the plan that is waiting to start can be edited and renamed, not deleted; the active plan can be restarted', () => {
  const d = go(e8(), TUE, 'clear', { date: THU });
  const renamed = go(d, TUE, 'editPlan', { sequenceId: UL, name: ' New ' });
  same([st(renamed).nextRev, st(renamed).pendingActivation], [st(d).nextRev, st(d).pendingActivation]); eq(renamed.sequences.find(p => p.id === UL).name, 'New');
  refused(() => go(d, TUE, 'deletePlan', { sequenceId: UL }), 'plan-in-use'); refused(() => go(d, TUE, 'deletePlan', { sequenceId: PPRL }), 'plan-in-use');
  const e = go(d, TUE, 'editPlan', { sequenceId: UL, rows: [{ from: 1, step: R.Lower }, { from: null, step: 'rest' }, { from: 0, step: R.Upper }] });
  same(st(e).pendingActivation, { sequenceId: UL, rev: 3, pointer: 0, effectiveDate: WED }); same(pinOn(e, THU).consumes, { rev: 3, n: 2 });
  eq(view(e, TUE, 6), 'Pull·1 Lower·0 none* rest·1 Lower·3 rest·4'); eq(st(e).rev, 1);
  const re = go(e8(), TUE, 'activate', { sequenceId: PPRL, row: 3, effectiveDate: WED });
  eq(view(re, TUE, 3), 'Pull·1 Legs·3 Push·4');
  const both = go(re, TUE, 'editPlan', { sequenceId: PPRL, rows: [3, 2, 1, 0].map(from => ({ from, step: re.sequences[0].steps[from] })) });
  eq(view(both, TUE, 3), 'Pull·2 Legs·0 rest·1'); same([st(both).rev, st(both).pendingActivation.rev, st(both).nextRev], [4, 5, 6]);
});
test('a waiting plan that is missing or deleted (damaged data) is never applied', () => {
  for (const f of [p => ({ ...p, deleted: true }), null]) {
    const d = e8(); d.sequences = d.sequences.flatMap(p => (p.id !== UL ? [p] : f ? [f(p)] : []));
    eq(view(d, TUE, 2), 'Pull·1 rest·2'); assert.ok(scheduleProblems(d).length); const r = rollover(d, ctx(WED)).data; eq(st(r).sequenceId, PPRL); eq(st(r).pendingActivation.sequenceId, UL);
  }
});
test('RS3e: once one side of a Move or Swap changes or passes, Undo is gone; Revert affects one date (E10)', () => {
  const d = go(make(), MON, 'move', { from: THU, to: SAT }), id = undoOf(d, THU);
  eq(view(d, MON), 'Push·0 Pull·1 rest·2 Pull* Push·4 Legs* rest·6'); // E3
  const e10 = go(d, MON, 'assign', { date: SAT, value: R.Push });
  refused(() => go(e10, MON, 'undo', id), 'no-undo'); eq(canUndo(e10, MON, pinOn(e10, THU)), false);
  const r = run(e10, MON, 'revert', { date: THU }); eq(view(r.data, MON), 'Push·0 Pull·1 rest·2 Legs·3 Push·4 Push* rest·6'); eq(r.otherDate, null);
  eq(run(d, MON, 'revert', { date: THU }).otherDate, SAT);
  for (const [name, args] of [['clear', { date: THU }], ['revert', { date: SAT }]]) refused(() => go(go(d, MON, name, args), MON, 'undo', id), 'no-undo');
  refused(() => go(roll(d, FRI), FRI, 'undo', id), 'no-undo');
  assert.ok(canUndo(d, MON, pinOn(d, SAT))); eq(view(go(d, MON, 'undo', id), MON), view(make(), MON));
});
test('RS3f: undoing a Move onto a cleared date brings the Clear back (E4)', () => {
  const cleared = go(make(), MON, 'clear', { date: FRI }), d = go(cleared, MON, 'move', { from: THU, to: FRI });
  eq(view(d, MON), 'Push·0 Pull·1 rest·2 none* Legs* Pull·5 rest·6');
  const u = go(d, MON, 'undo', undoOf(d, FRI));
  eq(view(u, MON), 'Push·0 Pull·1 rest·2 Legs·3 none* Pull·5 rest·6');
  same([pinOn(u, FRI).kind, pinOn(u, FRI).consumes, pinOn(u, FRI).prior], ['clear', { rev: 1, n: 4 }, null]);
});
test('RS3h: one level of Undo, and an undone change never revives an earlier one', () => {
  let d = go(go(make(), MON, 'clear', { date: FRI }), MON, 'move', { from: THU, to: FRI });
  const clearId = undoOf(go(make(), MON, 'clear', { date: FRI }), FRI);
  const u = freeze(go(d, MON, 'undo', undoOf(d, FRI)));
  eq(pinOn(u, FRI).actionId, null); eq(canUndo(u, MON, pinOn(u, FRI)), false);
  refused(() => go(u, MON, 'undo', { actionId: null }), 'no-undo'); refused(() => go(u, MON, 'undo', clearId), 'no-undo');
  eq(view(go(u, MON, 'revert', { date: FRI }), MON), view(make(), MON));
  d = go(make(), MON, 'move', { from: THU, to: SAT }); const moveId = undoOf(d, THU);
  d = go(d, MON, 'assign', { date: SAT, value: R.Upper }); d = go(d, MON, 'undo', undoOf(d, SAT));
  eq(view(d, MON), 'Push·0 Pull·1 rest·2 Pull* Push·4 Legs* rest·6'); refused(() => go(d, MON, 'undo', moveId), 'no-undo');
});
test('RS3g: a screen built before another action, a rollover or midnight can\'t save', () => {
  const d = freeze(make()), seen = ticket(d, MON), save = (x, today) => act(x, 'clear', { date: FRI }, ctx(today, { expect: seen }));
  assert.ok(save(d, MON));
  refused(() => save(go(d, MON, 'clear', { date: SAT }), MON), 'stale');
  refused(() => save(roll(d, TUE), TUE), 'stale'); refused(() => save(d, TUE), 'stale');
  refused(() => act(d, 'clear', { date: FRI }, ctx(TUE)), 'stale'); // yesterday isn't settled yet
  refused(() => save(go(d, MON, 'editPlan', { sequenceId: UL, name: 'x' }), MON), 'stale');
});

/* ---------------- S1–S9: projection and rollover ---------------- */

test('S1: any plan length, with repeated routines', () => {
  for (const steps of [['Push'], ['Push', 'Pull', 'rest', 'Legs'], ['Push', 'Pull', 'Push', 'rest', 'Push', 'Legs', 'rest'], ['Push', 'Pull', 'Legs', 'rest', 'Push', 'Pull', 'Legs', 'rest', 'rest']]) {
    const d = make({ plans: [plan(PPRL, ...steps)] });
    eq(view(d, MON, 20), Array.from({ length: 20 }, (_, i) => `${steps[i % steps.length]}·${i}`).join(' '));
  }
});
test('S2 (E1): one miss is recorded, then open days, and the workout waits', () => {
  const d = roll(log(make(), MON, 'Push'), FRI);
  eq(past(d, MON, 4), 'Push:done Pull:missed none:none none:none'); eq(rec(d, WED).reason, 'repeat-miss'); eq(view(d, FRI, 2), 'Pull·1 rest·2');
  same(nextStep(d, FRI), { sequenceId: PPRL, rev: 1, occurrence: 1, row: 1, of: 4, value: R.Pull, date: FRI, missedOn: TUE });
  eq(nextStep(roll(log(d, FRI, 'Pull'), SAT), SAT).missedOn, null);
});
test('S3 (E2): partly done counts as used; correcting it later doesn\'t move the schedule', () => {
  let d = roll(log(make(), MON, 'Push'), TUE); d = roll(log(d, TUE, 'Pull', 1), WED);
  eq(past(d, TUE, 1), 'Pull:partial'); eq(view(d, WED, 1), 'rest·2');
  const more = { ...d, entries: d.entries.map(e => ({ ...e, deleted: true })) };
  eq(view(more, WED), view(d, WED)); eq(rolloverDue(more, WED), false);
  eq(past(roll(log(make(), MON, 'Push', 2), TUE), MON, 1), 'Push:done'); // bonus isn't required
  eq(past(roll(log(make(), MON, 'Push', 3, { deleted: true }), TUE), MON, 1), 'Push:missed'); // only removed entries
  eq(past(roll(log(make(), MON, 'Legs'), TUE), MON, 1), 'Push:missed'); // another routine doesn't count
});
test('S4: rest and an unplanned day off are different', () => {
  let d = roll(log(make(), MON, 'Push'), TUE); d = roll(log(d, TUE, 'Pull'), THU);
  eq(past(d, WED, 1), 'rest:rest'); eq(view(d, THU, 1), 'Legs·3');
  d = roll(go(make(), MON, 'clear', { date: MON }), TUE); eq(past(d, MON, 1), 'none:none'); eq(view(d, TUE, 1), 'Pull·1');
});
test('S5: hand-placed days: done, missed, rest, skipped and cleared, and none of them holds the rotation', () => {
  let d = make();
  for (const [date, value] of [[MON, R.Legs], [TUE, R.Upper], [WED, 'rest']]) d = go(d, MON, 'assign', { date, value });
  d = go(go(d, MON, 'skip'), MON, 'clear', { date: FRI });
  eq(view(d, MON), 'Legs* Upper* rest* none* none* Pull·5 rest·6');
  d = roll(log(d, MON, 'Legs'), SAT); eq(past(d, MON, 5), 'Legs:done Upper:missed rest:rest none:skipped none:none'); eq(st(d).missRecordedFor, null); eq(view(d, SAT, 1), 'Pull·5');
});
test('S6: gaps of 1 to 400 days equal daily rollovers; a second rollover does nothing', () => {
  const start = go(go(make({ plans: [plan(PPRL, 'Push', 'none', 'rest', 'Legs'), plan(UL, 'Upper', 'Lower')] }), MON, 'move', { from: THU, to: day(8) }), MON, 'shift', { date: day(5) });
  let daily = start;
  for (let i = 1; i <= 400; i++) { daily = roll(daily, day(i)); if ([1, 2, 7, 31, 400].includes(i)) { const once = roll(start, day(i)); same(bare(once), bare(daily)); eq(rollover(once, ctx(day(i))), null); eq(once.dayrecords.length, i); } }
});
test('S7: the clock or time zone moves back: settled days stay, and projection starts after them', () => {
  const d = roll(log(make(), MON, 'Push'), THU);
  eq(rollover(d, ctx(TUE)), null); eq(scheduleDay(d, TUE), THU); eq(project(d, TUE, TUE, WED).length, 0); eq(view(d, TUE, 2, THU), view(d, THU, 2));
  refused(() => go(d, TUE, 'clear', { date: WED }), 'past'); eq(view(go(d, TUE, 'clear', { date: THU }), THU, 2), 'none* rest·2');
});
test('S8: a day that already has a record is never overwritten', () => {
  const d = make(); d.dayrecords.push({ id: R.Push, date: MON, planned: 'rest', source: 'manual', outcome: 'rest', updatedAt: 1, deleted: false });
  refused(() => rollover(d, ctx(TUE)), 'damaged');
});
test('S9 (E6): a move, then a done day and a missed one', () => {
  const d = go(make(), MON, 'move', { from: THU, to: SAT }), t = roll(log(d, MON, 'Push'), WED);
  eq(past(t, MON, 2), 'Push:done Pull:missed'); eq(view(t, WED, 5), 'Pull·1 Pull* rest·2 Legs* Push·4');
});

/* ---------------- S10–S14: actions ---------------- */

test('S10: replacing a planned workout uses up its step, and says so; today with a workout logged is fine', () => {
  const d = freeze(log(make(), MON, 'Push')), r = run(d, MON, 'assign', { date: MON, value: R.Legs });
  same(r.usesUp, { value: R.Push, rev: 1, n: 0 }); eq(r.needsPreview, false); eq(view(r.data, MON, 3), 'Legs* Pull·1 rest·2');
  same([r.data.sessions, r.data.entries], [d.sessions, d.entries]);
  eq(run(r.data, MON, 'assign', { date: MON, value: 'rest' }).usesUp, null);
  const a = { ...d, routines: d.routines.map(x => (x.id === R.Old ? { ...x, archived: true } : x)) };
  refused(() => go(a, MON, 'assign', { date: TUE, value: R.Old }), 'archived'); refused(() => go(d, MON, 'assign', { date: TUE, value: 'none' }), 'no-routine'); refused(() => go(d, MON, 'assign', { date: 'x', value: 'rest' }), 'bad-date');
});
test('S11: moving onto and from hand-placed days; undoing puts every date back', () => {
  let d = go(go(make(), MON, 'assign', { date: TUE, value: R.Upper }), MON, 'assign', { date: FRI, value: R.Lower });
  const before = view(d, MON), m = go(d, MON, 'move', { from: TUE, to: FRI });
  eq(view(m, MON), 'Push·0 none* rest·2 Legs·3 Upper* Pull·5 rest·6'); eq(view(go(m, MON, 'undo', undoOf(m, TUE)), MON), before);
  refused(() => go(d, MON, 'move', { from: TUE, to: TUE }), 'same-date'); refused(() => go(d, MON, 'swap', { a: TUE, b: addDays(MON, -1) }), 'past');
  const w = go(d, MON, 'move', { from: TUE, to: WED }); eq(view(w, MON), 'Push·0 rest* Upper* Legs·3 Lower* Pull·5 rest·6'); // onto a rotation day: a swap
});
test('S12 (E7): Skip: the pending workout, after pins, and one that was missed', () => {
  const d = go(make(), MON, 'skip'); eq(view(d, MON, 3), 'none* Pull·1 rest·2'); eq(view(go(d, MON, 'undo', undoOf(d, MON)), MON, 2), 'Push·0 Pull·1');
  const p = go(go(make(), MON, 'assign', { date: MON, value: R.Upper }), MON, 'skip'); eq(view(p, MON, 3), 'Upper* none* rest·2');
  const m = go(roll(make(), WED), WED, 'skip'); eq(view(m, WED, 2), 'none* Pull·1'); eq(past(roll(m, THU), MON, 3), 'Push:missed none:none none:skipped');
  // the pending workout never comes up when another plan starts first
  refused(() => go(go(go(make(), MON, 'clear', { date: MON }), MON, 'activate', { sequenceId: UL, row: 0, effectiveDate: TUE }), MON, 'skip'), 'nothing-to-skip');
});
test('S13 (E5): Shift moves later days by one, around pins, and always shows a preview', () => {
  const r = run(make(), MON, 'shift', { date: TUE }); eq(view(r.data, MON), 'Push·0 rest* Pull·1 rest·2 Legs·3 Push·4 Pull·5'); eq(r.needsPreview, true); eq(r.before.length, 14);
  eq(pinOn(r.data, TUE).consumes, null); assert.ok(r.changedDates.includes(WED) && !r.changedDates.includes(TUE));
  const pins = go(go(make(), MON, 'assign', { date: TUE, value: R.Upper }), MON, 'assign', { date: THU, value: R.Lower });
  eq(view(go(pins, MON, 'shift', { date: TUE }), MON), 'Push·0 Upper* rest* Lower* rest·2 Push·4 Pull·5');
  eq(view(go(r.data, MON, 'undo', undoOf(r.data, TUE)), MON), view(make(), MON));
});
test('S14: a later Undo or Revert that changes other days asks for a preview first', () => {
  const d = go(make(), MON, 'clear', { date: TUE }), now = run(d, MON, 'undo', undoOf(d, TUE)); eq(now.needsPreview, false); eq(view(now.data, MON), view(make(), MON));
  const s = go(make(), MON, 'clear', { date: THU }), t = roll(s, TUE); // Push was missed, so Thursday's Legs would come back elsewhere
  eq(view(t, TUE, 5), 'Push·0 Pull·1 none* rest·2 Push·4');
  const r = run(t, TUE, 'revert', { date: THU }); eq(view(r.data, TUE, 5), 'Push·0 Pull·1 rest·2 Legs·3 Push·4'); eq(r.needsPreview, true); same(r.changedDates.slice(0, 1), [FRI]);
  refused(() => go(make(), MON, 'revert', { date: THU }), 'not-pinned');
});
test('a change that only shows up well after the last pin still asks for a preview (generator seed 149)', () => {
  // The day right after the pin is Push either way; the difference comes a day later.
  let d = roll(go(make({ plans: [plan(PPRL, 'Push', 'Push', 'Pull')] }), MON, 'clear', { date: day(16) }), FRI), r = run(d, FRI, 'revert', { date: day(16) });
  const at = (x, n) => project(x, FRI, day(n), day(n))[0].value; eq(at(d, 17), at(r.data, 17)); eq(r.needsPreview, true); eq(r.changedDates[0], day(17));
  // Nothing logged for 45 days, and three pins already used up the next three Pulls: the first difference is 36 days on.
  d = make({ plans: [plan(PPRL, ...Array(9).fill('Push'), 'Pull')] });
  for (const n of [9, 19, 29, 45]) d = go(d, MON, 'clear', { date: day(n) });
  d = roll(d, day(45)); r = run(d, day(45), 'revert', { date: day(45) });
  eq(r.needsPreview, true); eq(r.changedDates[0], day(46));
});
test('re-pinning a day whose pin was reverted starts afresh', () => {
  let d = go(go(make(), MON, 'clear', { date: TUE }), MON, 'revert', { date: TUE }); const old = d.overrides[0];
  d = go(roll(d, TUE), TUE, 'assign', { date: TUE, value: R.Legs });
  same([d.overrides.length, d.overrides[0].id, d.overrides[0].prior, d.overrides[0].consumes], [1, old.id, null, { rev: 1, n: 0 }]);
});

/* ---------------- S15–S18: plans ---------------- */

test('S15: activation today or tomorrow; pins stay and the new plan flows around them', () => {
  const d = go(make(), MON, 'assign', { date: WED, value: R.Push });
  eq(defaultEffectiveDate(d, MON), MON); eq(defaultEffectiveDate(log(d, MON, 'Push', 1), MON), TUE); eq(defaultEffectiveDate(log(d, MON, 'Push', 1, { deleted: true }), MON), MON);
  const a = go(d, MON, 'activate', { sequenceId: UL, row: 1 }); eq(view(a, MON, 5), 'Lower·1 Upper·2 Push* Lower·3 Upper·4'); eq(st(a).pendingActivation, null);
  for (const [args, code] of [[{ row: 2 }, 'bad-row'], [{ row: 0, effectiveDate: WED }, 'bad-date'], [{ row: 0, sequenceId: PLAN(9) }, 'no-such-plan']]) refused(() => go(d, MON, 'activate', { sequenceId: UL, ...args }), code);
  refused(() => go(d, MON, 'cancelActivation'), 'nothing-pending');
});
test('S16: edits keep the next step by its row, even among repeated routines', () => {
  const d = make({ plans: [plan(PPRL, 'Push', 'Pull', 'Push', 'Legs')], pointer: 6 }), rows = d.sequences[0].steps.map((step, from) => ({ from, step }));
  const edit = (r, extra) => run(d, MON, 'editPlan', { sequenceId: PPRL, rows: r, ...extra });
  eq(view(edit([rows[2], rows[3], rows[0], rows[1]]).data, MON, 4), 'Push·0 Legs·1 Push·2 Pull·3'); // reorder
  eq(view(edit([...rows.slice(0, 2), { from: 2, step: R.Upper }, rows[3]]).data, MON, 2), 'Upper·2 Legs·3'); // replace the pending row
  eq(view(edit([{ from: null, step: 'rest' }, ...rows]).data, MON, 3), 'Push·3 Legs·4 rest·5'); // insert
  eq(view(edit([rows[0], rows[1], rows[3]]).data, MON, 2), 'Legs·2 Push·3'); // remove the pending row: the next one takes over
  const none = [{ from: null, step: R.Upper }, { from: null, step: R.Lower }];
  refused(() => edit(none), 'needs-start'); eq(view(edit(none, { startRow: 1 }).data, MON, 2), 'Lower·1 Upper·2');
  for (const bad of [[], [rows[0], rows[0]], [{ from: 9, step: 'rest' }], [{ from: 0, step: PLAN(9) }]]) assert.throws(() => edit(bad), { name: 'ScheduleError' });
  const untouched = edit(rows, { name: 'Renamed' }); same([st(untouched.data).rev, st(untouched.data).pointer, untouched.needsPreview], [1, 6, false]);
  eq(st(edit([rows[2], rows[3], rows[0], rows[1]]).data).missRecordedFor, null); // nothing was missed
  const missed = roll(d, TUE), keep = go(missed, TUE, 'editPlan', { sequenceId: PPRL, rows: [rows[2], rows[3], rows[0], rows[1]] }); eq(st(keep).missRecordedFor, 0);
  eq(st(go(missed, TUE, 'editPlan', { sequenceId: PPRL, rows: [...rows.slice(0, 2), { from: 2, step: R.Upper }, rows[3]] })).missRecordedFor, null);
  eq(st(go(missed, TUE, 'editPlan', { sequenceId: PPRL, rows: [rows[0], rows[1], rows[3]] })).missRecordedFor, null);
});
test('S17: archiving a routine changes no date, and it stays where it already was', () => {
  const d = go(make(), MON, 'assign', { date: SAT, value: R.Push }), a = { ...d, routines: d.routines.map(r => (r.id === R.Push ? { ...r, archived: true } : r)) };
  eq(view(a, MON, 30), view(d, MON, 30)); eq(past(roll(log(a, MON, 'Push'), TUE), MON, 1), 'Push:done');
  const rows = a.sequences[0].steps.map((step, from) => ({ from, step }));
  assert.ok(go(a, MON, 'editPlan', { sequenceId: PPRL, rows: [...rows].reverse() })); refused(() => go(a, MON, 'editPlan', { sequenceId: PPRL, rows: [...rows, { from: null, step: R.Push }] }), 'archived');
});
test('S18: deleting and restoring a plan that isn\'t in use changes no date', () => {
  const d = make(), x = go(d, MON, 'deletePlan', { sequenceId: UL }); eq(view(x, MON, 30), view(d, MON, 30)); refused(() => go(x, MON, 'activate', { sequenceId: UL, row: 0 }), 'no-such-plan');
  const r = go(x, MON, 'restorePlan', { sequenceId: UL }); same(r.sequences[1].steps, d.sequences[1].steps); eq(st(r).sequenceId, PPRL); refused(() => go(r, MON, 'restorePlan', { sequenceId: UL }), 'no-such-plan');
});

/* ---------------- PR #8 review ---------------- */

// Mon: Push missed. Then Pull is missed on Tuesday while Push sits under Wednesday's Clear, which is then reverted.
function twiceDue() {
  let d = roll(make(), TUE); d = go(d, TUE, 'shift', { date: TUE }); d = go(d, TUE, 'clear', { date: WED }); d = go(d, TUE, 'revert', { date: TUE });
  eq(view(d, TUE, 2), 'Pull·1 none*'); return go(roll(d, WED), WED, 'revert', { date: WED });
}
const ROWS = PLAN4 => PLAN4.map(from => ({ from, step: [R.Push, R.Pull, 'rest', R.Legs][from] }));
test('PR8-S1: an occurrence is recorded as missed once, whatever is missed in between (I6)', () => {
  const d = twiceDue(); eq(view(d, WED, 2), 'Push·0 Pull·1');
  eq(nextStep(d, WED).missedOn, MON); eq(st(d).missRecordedFor, 0); // its own miss, not Tuesday's
  const t = roll(d, THU); eq(past(t, MON, 3), 'Push:missed Pull:missed none:none'); eq(rec(t, WED).reason, 'repeat-miss');
  const u = roll(log(t, THU, 'Push'), FRI); eq(nextStep(u, FRI).missedOn, TUE); eq(past(roll(u, SAT), FRI, 1), 'none:none'); // Pull's own miss still counts
});
test('PR8-S1: a recorded miss follows its workout through one edit after another', () => {
  let d = go(twiceDue(), WED, 'editPlan', { sequenceId: PPRL, rows: ROWS([3, 1, 0, 2]) });
  eq(view(d, WED, 4), 'Push·2 rest·3 Legs·4 Pull·5'); same(st(d).carriedMisses, [{ n: 2, date: MON }, { n: 5, date: TUE }]);
  const steps = d.sequences[0].steps; d = go(d, WED, 'editPlan', { sequenceId: PPRL, rows: [2, 3, 1, 0].map(from => ({ from, step: steps[from] })) });
  eq(view(d, WED, 4), 'Push·0 rest·1 Pull·2 Legs·3'); eq(nextStep(d, WED).missedOn, MON);
  d = roll(d, THU); eq(past(d, WED, 1), 'none:none'); d = roll(log(d, THU, 'Push'), SAT); eq(nextStep(d, SAT).missedOn, TUE); eq(past(roll(d, SUN), SAT, 1), 'none:none');
  // another workout in that row, or a new activation, is a new occurrence and can be missed
  const other = go(twiceDue(), WED, 'editPlan', { sequenceId: PPRL, rows: [{ from: 0, step: R.Upper }, ...ROWS([1, 2, 3])] }); eq(nextStep(other, WED).missedOn, null); eq(past(roll(other, THU), WED, 1), 'Upper:missed');
  const again = go(twiceDue(), WED, 'activate', { sequenceId: PPRL, row: 0, effectiveDate: WED }); eq(nextStep(again, WED).missedOn, null); eq(past(roll(again, THU), WED, 1), 'Push:missed');
});
test('PR8: a carried miss must stand for a real missed day', () => {
  const fake = make(); st(fake).carriedMisses = [{ n: 0, date: '2026-12-30' }]; // the review's reproduction
  assert.ok(scheduleProblems(fake).some(p => /no missed workout is recorded/.test(p)));
  const good = go(twiceDue(), WED, 'editPlan', { sequenceId: PPRL, rows: ROWS([3, 1, 0, 2]) }); // Legs, Pull, Push, rest
  same(st(good).carriedMisses, [{ n: 2, date: MON }, { n: 5, date: TUE }]); same(scheduleProblems(good), []);
  const day0 = d => rec(d, MON), cases = {
    'no record that day': [d => { st(d).carriedMisses[0].date = addDays(MON, -5); }, /no missed workout/],
    'the record was removed': [d => { day0(d).deleted = true; }, /no missed workout/],
    'the workout was done': [d => { day0(d).outcome = 'done'; }, /no missed workout/],
    'a hand-placed workout': [d => { day0(d).source = 'manual'; }, /no missed workout/],
    'a day that isn\'t settled yet': [d => { day0(d).date = st(d).carriedMisses[0].date = FRI; }, /no missed workout/],
    'another workout': [d => { st(d).carriedMisses[0].n = 0; }, /a different workout/],
    'another plan': [d => { day0(d).sequenceId = UL; }, /earlier revision of the active plan/],
    'the current revision': [d => { day0(d).rev = st(d).rev; }, /earlier revision of the active plan/],
    'a revision still to come': [d => { day0(d).rev = 9; }, /earlier revision of the active plan/],
    'a record without its revision': [d => { delete day0(d).rev; }, /earlier revision of the active plan/],
    'no active plan': [d => { st(d).sequenceId = null; }, /earlier revision of the active plan/],
    'one day carried twice': [d => st(d).carriedMisses.push({ n: 6, date: MON }), /carried twice/],
    'already missed in this revision': [d => d.dayrecords.push({ ...day0(d), id: R.Push, date: addDays(MON, -1), rev: st(d).rev, occurrence: 2 }), /already records a miss/],
  };
  for (const [name, [f, why]] of Object.entries(cases)) { const d = structuredClone(good); f(d); assert.ok(scheduleProblems(d).some(p => why.test(p)), `${name}: ${scheduleProblems(d)}`); }
});
test('PR8: carried misses survive a backup and more edits, and still count', () => {
  const file = JSON.parse(readFileSync(new URL('../fixtures/schema2-backups.json', import.meta.url), 'utf8')).cycle;
  const restore = d => { const r = prepareV2Backup(JSON.parse(JSON.stringify({ ...file, stores: d }))); same(r.problems, []); return r.backup.stores; };
  const T = '2026-12-22', reversed = d => ({ sequenceId: st(d).sequenceId, rows: d.sequences.find(p => p.id === st(d).sequenceId).steps.map((step, from) => ({ from, step })).reverse() });
  let d = roll(restore(file.stores), T), missedOn = nextStep(d, T).missedOn; eq(missedOn, '2026-12-21');
  for (let i = 0; i < 3; i++) { d = restore(go(d, T, 'editPlan', reversed(d))); eq(st(d).carriedMisses.length, 1); eq(nextStep(d, T).missedOn, missedOn); }
  const t = roll(d, '2026-12-23'); eq(rec(t, T).reason, 'repeat-miss');
  const fake = structuredClone(d); st(fake).carriedMisses[0].date = '2026-12-20'; assert.ok(prepareV2Backup({ ...file, stores: fake }).problems.length);
});
test('PR8-S1: two missed records for one occurrence make a dataset invalid', () => {
  const d = roll(make(), TUE); assert.deepEqual(scheduleProblems(d), []);
  d.dayrecords.push({ ...d.dayrecords[0], id: R.Push, date: TUE }); assert.ok(scheduleProblems(d).some(p => /already recorded as missed/.test(p)));
});
test('PR8-S2: logging a workout between the preview and the save makes a default start stale', () => {
  const d = make(), args = { sequenceId: UL, row: 0 }, seen = ticket(d, MON), save = (x, a) => act(x, 'activate', a, ctx(MON, { expect: seen })).data;
  eq(st(save(d, args)).sequenceId, UL); // nothing changed: starts today, as shown
  const l = log(d, MON, 'Push', 1); refused(() => save(l, args), 'stale');
  eq(st(save(l, { ...args, effectiveDate: MON })).sequenceId, UL); // a day the owner chose is kept
  const gone = { ...l, entries: l.entries.map(e => ({ ...e, deleted: true })) }; refused(() => act(gone, 'activate', args, ctx(MON, { expect: ticket(l, MON) })), 'stale');
  refused(() => act(d, 'activate', args, ctx(MON, { expect: { scheduleVersion: seen.scheduleVersion, today: MON } })), 'stale');
});
test('PR8-S3: a change of occurrence behind the same workout name still asks for a preview', () => {
  let d = make({ plans: [plan(PPRL, 'Push')] }); d = go(go(d, MON, 'clear', { date: MON }), MON, 'clear', { date: WED });
  d = roll(d, WED); const r = run(d, WED, 'revert', { date: WED });
  eq(r.before[1].value, r.after[1].value); same([r.before[1].occurrence, r.after[1].occurrence], [1, 2]);
  eq(r.needsPreview, true); eq(r.changedDates[0], THU);
});
test('PR8-S4: damaged logging data settles nothing', () => {
  const good = freeze(log(make(), MON, 'Push', 1)); eq(past(roll(good, TUE), MON, 1), 'Push:partial');
  const cases = {
    'a slot the session doesn\'t have': d => { d.entries[0].slotId = d.routines[1].slots[0].id; },
    'an entry of a missing session': d => { d.entries[0].sessionId = R.Push; },
    'an entry of a missing exercise': d => { d.entries[0].exerciseId = R.Push; },
    'two sessions for one routine and day': d => { d.sessions.push({ ...d.sessions[0], id: R.Push }); },
    'a session under the wrong id': d => { d.sessions[0].id = d.entries[0].sessionId = R.Push; },
    'a session of a missing routine': d => { d.sessions[0].routineId = PLAN(9); },
    'a malformed entry': d => { d.entries[0].completedAt = 'x'; },
  };
  for (const [name, f] of Object.entries(cases)) { const d = structuredClone(good); f(d); freeze(d); assert.throws(() => rollover(d, ctx(TUE)), { code: 'damaged' }, name); }
});
test('uuidv5Sync gives the same ids as the browser\'s hash', async () => {
  for (const s of ['', 'day:2027-01-04', 'é✓', ...[39, 40, 47, 48, 103, 104, 200].map(n => 'x'.repeat(n))]) eq(uuidv5Sync(NS.migrate, s), await uuidv5(NS.migrate, s));
});
